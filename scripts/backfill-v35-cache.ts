import fs from 'node:fs';
import path from 'node:path';
import { CfbdClient } from '../lib/data/cfbd';

const P3_DIR = path.join(process.cwd(), '.cache', 'cfbd', 'phase3');

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[k]) process.env[k] = v;
  }
}

function writeJson(file: string, data: unknown) {
  const full = path.join(P3_DIR, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data));
}

function normName(name: unknown): string {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  loadEnvLocal();
  if (!process.env.CFBD_API_KEY) throw new Error('CFBD_API_KEY is required in .env.local');
  const cfbd = new CfbdClient();

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // 1. FBS teams + conference mapping (2021–2026)
  console.log('Fetching 2021–2026 FBS conference metadata...');
  const fbsBySeason = new Map<number, Set<string>>();
  for (const yr of [2021, 2022, 2023, 2024, 2025, 2026]) {
    const p = path.join(P3_DIR, `teams-conf-${yr}.json`);
    const slim = fs.existsSync(p)
      ? JSON.parse(fs.readFileSync(p, 'utf8'))
      : (await cfbd.getTeams(yr)).map((t: any) => ({
          school: String(t.school || '').trim(),
          conference: t.conference ? String(t.conference).trim() : 'Independent'
        })).filter((t: any) => t.school);
    if (!fs.existsSync(p)) writeJson(`teams-conf-${yr}.json`, slim);
    fbsBySeason.set(yr, new Set(slim.map((t: any) => t.school)));
  }

  // 2. 2021 FBS roster (needed for 2022 OL continuity + 2022 earned-starter/transfer checks)
  const r21Path = path.join(P3_DIR, 'roster-2021.json');
  if (!fs.existsSync(r21Path)) {
    console.log('Fetching 2021 FBS roster...');
    const fbs21 = fbsBySeason.get(2021)!;
    const raw21 = await cfbd.getRoster(2021);
    const slim21 = raw21
      .filter((r: any) => fbs21.has(String(r.team || '').trim()))
      .map((r: any) => ({
        cfbd_id: r.id != null ? String(r.id) : null,
        season: 2021,
        team: String(r.team || '').trim(),
        name: `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim(),
        position: String(r.position || '').trim(),
        year: r.year != null ? Number(r.year) : null,
        home_state: r.homeState ? String(r.homeState).trim() : null,
        recruit_ids: Array.isArray(r.recruitIds) ? r.recruitIds.map(String) : [],
        join_key: `${normName(`${r.firstName || ''} ${r.lastName || ''}`)}|${String(r.team || '').trim().toLowerCase()}|2021`
      }));
    writeJson('roster-2021.json', slim21);
    console.log(`Saved roster-2021.json (${slim21.length} players)`);
  }

  // 3. 2021–2025 player season counting stats (passing, rushing, receiving, defensive + interceptions)
  // Fetch sequentially to avoid CFBD per-endpoint concurrency 429s.
  const fetchWithRetry = async (label: string, fn: () => Promise<any[]>) => {
    const waits = [3000, 6000, 10000, 15000, 20000];
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      try {
        const res = await fn();
        await sleep(600);
        return res;
      } catch (err: any) {
        const msg = String(err?.message || '');
        if (attempt === waits.length || (!msg.includes('429') && !msg.includes('502') && !msg.includes('503'))) throw err;
        console.log(`  ${msg.slice(0, 80)} on ${label}, retrying in ${waits[attempt]}ms...`);
        await sleep(waits[attempt]);
      }
    }
    return [];
  };

  const summary: Record<string, any> = {};
  for (const yr of [2021, 2022, 2023, 2024, 2025]) {
    const passFile = path.join(P3_DIR, `player-passing-${yr}.json`);
    const rushFile = path.join(P3_DIR, `player-rushing-${yr}.json`);
    const recFile = path.join(P3_DIR, `player-receiving-${yr}.json`);
    const defFile = path.join(P3_DIR, `player-def-full-${yr}.json`);
    const teamFile = path.join(P3_DIR, `team-season-stats-${yr}.json`);
    if (fs.existsSync(passFile) && fs.existsSync(rushFile) && fs.existsSync(recFile) && fs.existsSync(defFile) && fs.existsSync(teamFile)) {
      console.log(`Skipping ${yr} (already cached).`);
      continue;
    }
    console.log(`Fetching ${yr} passing, rushing, receiving, defensive, interceptions & team season stats...`);
    const fbs = fbsBySeason.get(yr)!;
    const agg = (rows: any[], mapField: (st: string, val: number, obj: any) => void, init: () => any) => {
      const m = new Map<string, any>();
      for (const r of rows) {
        const team = String(r.team || '').trim();
        if (!fbs.has(team)) continue;
        const pid = r.playerId != null ? String(r.playerId) : null;
        const name = String(r.player || '').trim();
        const key = pid ? `id:${pid}:${team}` : `n:${normName(name)}:${team}`;
        if (!m.has(key)) m.set(key, { season: yr, cfbd_id: pid, name, team, ...init() });
        const obj = m.get(key)!;
        const st = String(r.statType || '').toUpperCase().trim();
        const val = Number(r.stat) || 0;
        mapField(st, val, obj);
      }
      return [...m.values()];
    };

    let passing: any[];
    if (fs.existsSync(passFile)) {
      passing = JSON.parse(fs.readFileSync(passFile, 'utf8'));
    } else {
      const passRaw = await fetchWithRetry(`${yr} passing`, () => cfbd.getPlayerSeasonStats(yr, 'passing'));
      passing = agg(passRaw, (st, v, o) => {
        if (st === 'ATT') o.att += v;
        else if (st === 'COMPLETIONS' || st === 'COMP') o.comp += v;
        else if (st === 'YDS') o.yds += v;
        else if (st === 'TD') o.td += v;
        else if (st === 'INT') o.int += v;
      }, () => ({ att: 0, comp: 0, yds: 0, td: 0, int: 0 }));
      writeJson(`player-passing-${yr}.json`, passing);
      console.log(`  saved player-passing-${yr}.json (${passing.length})`);
    }

    let rushing: any[];
    if (fs.existsSync(rushFile)) {
      rushing = JSON.parse(fs.readFileSync(rushFile, 'utf8'));
    } else {
      const rushRaw = await fetchWithRetry(`${yr} rushing`, () => cfbd.getPlayerSeasonStats(yr, 'rushing'));
      rushing = agg(rushRaw, (st, v, o) => {
        if (st === 'CAR') o.car += v;
        else if (st === 'YDS') o.yds += v;
        else if (st === 'TD') o.td += v;
      }, () => ({ car: 0, yds: 0, td: 0 }));
      writeJson(`player-rushing-${yr}.json`, rushing);
      console.log(`  saved player-rushing-${yr}.json (${rushing.length})`);
    }

    let receiving: any[];
    if (fs.existsSync(recFile)) {
      receiving = JSON.parse(fs.readFileSync(recFile, 'utf8'));
    } else {
      const recRaw = await fetchWithRetry(`${yr} receiving`, () => cfbd.getPlayerSeasonStats(yr, 'receiving'));
      receiving = agg(recRaw, (st, v, o) => {
        if (st === 'REC') o.rec += v;
        else if (st === 'YDS') o.yds += v;
        else if (st === 'TD') o.td += v;
      }, () => ({ rec: 0, yds: 0, td: 0 }));
      writeJson(`player-receiving-${yr}.json`, receiving);
      console.log(`  saved player-receiving-${yr}.json (${receiving.length})`);
    }

    let defensive: any[];
    if (fs.existsSync(defFile)) {
      defensive = JSON.parse(fs.readFileSync(defFile, 'utf8'));
    } else {
      const defRaw = await fetchWithRetry(`${yr} defensive`, () => cfbd.getPlayerSeasonStats(yr, 'defensive'));
      const intRaw = await fetchWithRetry(`${yr} interceptions`, () => cfbd.getPlayerSeasonStats(yr, 'interceptions'));
      const defMap = new Map<string, any>();
      for (const r of defRaw) {
        const team = String(r.team || '').trim();
        if (!fbs.has(team)) continue;
        const pid = r.playerId != null ? String(r.playerId) : null;
        const name = String(r.player || '').trim();
        const key = pid ? `id:${pid}:${team}` : `n:${normName(name)}:${team}`;
        if (!defMap.has(key)) defMap.set(key, { season: yr, cfbd_id: pid, name, team, tot: 0, solo: 0, tfl: 0, sacks: 0, hur: 0, pd: 0, int: 0 });
        const o = defMap.get(key)!;
        const st = String(r.statType || '').toUpperCase().trim();
        const val = Number(r.stat) || 0;
        if (st === 'TOT') o.tot += val;
        else if (st === 'SOLO') o.solo += val;
        else if (st === 'TFL') o.tfl += val;
        else if (st === 'SACKS' || st === 'SACK') o.sacks += val;
        else if (st === 'QB HUR' || st === 'HUR') o.hur += val;
        else if (st === 'PD') o.pd += val;
      }
      for (const r of intRaw) {
        const team = String(r.team || '').trim();
        if (!fbs.has(team)) continue;
        const pid = r.playerId != null ? String(r.playerId) : null;
        const name = String(r.player || '').trim();
        const key = pid ? `id:${pid}:${team}` : `n:${normName(name)}:${team}`;
        if (!defMap.has(key)) defMap.set(key, { season: yr, cfbd_id: pid, name, team, tot: 0, solo: 0, tfl: 0, sacks: 0, hur: 0, pd: 0, int: 0 });
        const o = defMap.get(key)!;
        if (String(r.statType || '').toUpperCase().trim() === 'INT') o.int += Number(r.stat) || 0;
      }
      defensive = [...defMap.values()];
      writeJson(`player-def-full-${yr}.json`, defensive);
      console.log(`  saved player-def-full-${yr}.json (${defensive.length}, withInt=${defensive.filter((d) => d.int > 0).length})`);
    }

    let teamStats: any[];
    if (fs.existsSync(teamFile)) {
      teamStats = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
    } else {
      const teamRaw = await fetchWithRetry(`${yr} team`, () => cfbd.getTeamSeasonStats(yr));
      const teamMap = new Map<string, any>();
      for (const r of teamRaw) {
        const team = String(r.team || '').trim();
        if (!fbs.has(team)) continue;
        if (!teamMap.has(team)) teamMap.set(team, { season: yr, team });
        const o = teamMap.get(team)!;
        const v = Number(r.statValue);
        if (!Number.isFinite(v)) continue;
        o[String(r.statName)] = v;
      }
      teamStats = [...teamMap.values()].map((o) => ({
        season: yr,
        team: o.team,
        games: o.games ?? 12,
        passAttempts: o.passAttempts ?? 0,
        passCompletions: o.passCompletions ?? 0,
        netPassingYards: o.netPassingYards ?? 0,
        rushingAttempts: o.rushingAttempts ?? 0,
        rushingYards: o.rushingYards ?? 0,
        totalYards: o.totalYards ?? 0,
        sacks: o.sacks ?? 0,
        tacklesForLoss: o.tacklesForLoss ?? 0,
        sacksAllowed: o.sacksOpponent ?? null,
        offPlays: (o.passAttempts ?? 0) + (o.rushingAttempts ?? 0)
      }));
      writeJson(`team-season-stats-${yr}.json`, teamStats);
      console.log(`  saved team-season-stats-${yr}.json (${teamStats.length}, hasSacksAllowed=${teamStats.filter((t) => t.sacksAllowed != null).length})`);
    }

    summary[yr] = {
      passing: passing.length,
      rushing: rushing.length,
      receiving: receiving.length,
      defensive: defensive.length,
      withInt: defensive.filter((d) => d.int > 0).length,
      teamStats: teamStats.length,
      hasSacksAllowed: teamStats.filter((t) => t.sacksAllowed != null).length
    };
  }

  // Also grab per-game team box scores sacks allowed? Check summary first!
  console.log('\nv3.5 CFBD cache complete!');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => { console.error(err); process.exit(1); });
