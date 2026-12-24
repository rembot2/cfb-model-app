import fs from 'node:fs';
import path from 'node:path';
import { CfbdClient } from '../lib/data/cfbd';

const CACHE_DIR = path.join(process.cwd(), '.cache', 'cfbd');
const PHASE3_DIR = path.join(CACHE_DIR, 'phase3');

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

function writeJson(file: string, data: unknown) {
  const full = path.join(PHASE3_DIR, file);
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

function normState(s: unknown): string {
  return String(s || '').trim().toUpperCase();
}

async function main() {
  loadEnvLocal();
  if (!process.env.CFBD_API_KEY) {
    throw new Error('CFBD_API_KEY is required in .env.local');
  }

  const cfbd = new CfbdClient();
  const report: Record<string, any> = {
    rosters: {},
    playerPpa: {},
    playerUsage: {},
    playerDefStats: {},
    returningProduction: {},
    advancedSeasonStats: {},
    recruiting: {},
    lines2026: {},
    matchRates: {}
  };

  // 1. Recruiting players (2017–2026)
  console.log('Fetching 2017–2026 recruiting player ratings...');
  const recruitById = new Map<string, number>();
  const recruitByNameState = new Map<string, number>();
  const recruitByName = new Map<string, number[]>();

  for (const yr of [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
    const rows = await cfbd.getRecruitingPlayers(yr);
    const slim = rows
      .filter((r: any) => r.rating != null && Number.isFinite(Number(r.rating)))
      .map((r: any) => ({
        id: r.id != null ? String(r.id) : null,
        year: yr,
        name: String(r.name || ''),
        position: String(r.position || ''),
        state: String(r.stateProvince || r.state || ''),
        rating: Number(r.rating),
        stars: r.stars ?? null
      }));
    writeJson(`recruiting-${yr}.json`, slim);
    report.recruiting[yr] = slim.length;

    for (const r of slim) {
      if (r.id) recruitById.set(r.id, r.rating);
      const nk = normName(r.name);
      if (nk) {
        if (r.state) {
          const k = `${nk}|${normState(r.state)}`;
          if (!recruitByNameState.has(k) || r.rating > recruitByNameState.get(k)!) {
            recruitByNameState.set(k, r.rating);
          }
        }
        if (!recruitByName.has(nk)) recruitByName.set(nk, []);
        recruitByName.get(nk)!.push(r.rating);
      }
    }
  }
  console.log(`Recruiting indexed: ${recruitById.size} unique recruitIds`);

  // 2. FBS teams by season (2021–2026) to filter rosters/stats cleanly
  const fbsBySeason = new Map<number, Set<string>>();
  for (const yr of [2021, 2022, 2023, 2024, 2025, 2026]) {
    const t = await cfbd.getTeams(yr);
    fbsBySeason.set(yr, new Set(t.map((x: any) => String(x.school || '').trim()).filter(Boolean)));
  }

  // 3. Rosters (2022–2026)
  console.log('Fetching 2022–2026 FBS rosters...');
  const rostersBySeason = new Map<number, any[]>();
  for (const yr of [2022, 2023, 2024, 2025, 2026]) {
    const fbs = fbsBySeason.get(yr)!;
    const raw = await cfbd.getRoster(yr);
    const slim = raw
      .filter((r: any) => fbs.has(String(r.team || '').trim()))
      .map((r: any) => ({
        cfbd_id: r.id != null ? String(r.id) : null,
        season: yr,
        team: String(r.team || '').trim(),
        name: `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim(),
        position: String(r.position || '').trim(),
        year: r.year != null ? Number(r.year) : null,
        height: r.height ?? null,
        weight: r.weight ?? null,
        home_state: r.homeState ? String(r.homeState).trim() : null,
        recruit_ids: Array.isArray(r.recruitIds) ? r.recruitIds.map(String) : [],
        join_key: `${normName(`${r.firstName || ''} ${r.lastName || ''}`)}|${String(r.team || '').trim().toLowerCase()}|${yr}`
      }));
    writeJson(`roster-${yr}.json`, slim);
    rostersBySeason.set(yr, slim);
    report.rosters[yr] = slim.length;
  }

  // 4. Player PPA, Usage, Defensive Stats, Returning Production, Advanced Team Season Stats (2021–2025; returning prod 2022–2026)
  const ppaIdsBySeason = new Map<number, Set<string>>();
  const ppaNameTeamBySeason = new Map<number, Set<string>>();

  for (const yr of [2021, 2022, 2023, 2024, 2025]) {
    console.log(`Fetching ${yr} player PPA, usage, defensive stats, advanced team stats...`);
    const fbs = fbsBySeason.get(yr)!;
    const [ppaRaw, usageRaw, defRaw, advRaw] = await Promise.all([
      cfbd.getPlayerPpaSeason(yr),
      cfbd.getPlayerUsageSeason(yr),
      cfbd.getPlayerSeasonStats(yr, 'defensive'),
      cfbd.getAdvancedSeasonStats(yr)
    ]);

    const ppa = ppaRaw
      .filter((r: any) => fbs.has(String(r.team || '').trim()))
      .map((r: any) => ({
        season: yr,
        cfbd_id: r.id != null ? String(r.id) : null,
        name: String(r.name || ''),
        position: String(r.position || ''),
        team: String(r.team || '').trim(),
        countable_plays: Number(r.countablePlays) || 0,
        avg_all: r.averagePPA?.all != null ? Number(r.averagePPA.all) : null,
        avg_pass: r.averagePPA?.pass != null ? Number(r.averagePPA.pass) : null,
        avg_rush: r.averagePPA?.rush != null ? Number(r.averagePPA.rush) : null,
        tot_all: r.totalPPA?.all != null ? Number(r.totalPPA.all) : null
      }));
    writeJson(`player-ppa-${yr}.json`, ppa);
    report.playerPpa[yr] = ppa.length;

    const idSet = new Set<string>();
    const ntSet = new Set<string>();
    for (const p of ppa) {
      if (p.cfbd_id) idSet.add(p.cfbd_id);
      ntSet.add(`${normName(p.name)}|${p.team.toLowerCase()}`);
    }
    ppaIdsBySeason.set(yr, idSet);
    ppaNameTeamBySeason.set(yr, ntSet);

    const usage = usageRaw
      .filter((r: any) => fbs.has(String(r.team || '').trim()))
      .map((r: any) => ({
        season: yr,
        cfbd_id: r.id != null ? String(r.id) : null,
        name: String(r.name || ''),
        position: String(r.position || ''),
        team: String(r.team || '').trim(),
        overall: r.usage?.overall != null ? Number(r.usage.overall) : 0,
        pass: r.usage?.pass != null ? Number(r.usage.pass) : 0,
        rush: r.usage?.rush != null ? Number(r.usage.rush) : 0
      }));
    writeJson(`player-usage-${yr}.json`, usage);
    report.playerUsage[yr] = usage.length;

    // Aggregate defensive havoc counting stats per player (TFL, SACKS, PD, QB HUR, INT)
    const defMap = new Map<string, { season: number; cfbd_id: string | null; name: string; team: string; tfl: number; sacks: number; pd: number; hur: number; tot: number }>();
    for (const r of defRaw) {
      const team = String(r.team || '').trim();
      if (!fbs.has(team)) continue;
      const pid = r.playerId != null ? String(r.playerId) : null;
      const name = String(r.player || '');
      const key = pid || `${normName(name)}|${team}`;
      if (!defMap.has(key)) {
        defMap.set(key, { season: yr, cfbd_id: pid, name, team, tfl: 0, sacks: 0, pd: 0, hur: 0, tot: 0 });
      }
      const rec = defMap.get(key)!;
      const st = String(r.statType || '').toUpperCase();
      const val = Number(r.stat) || 0;
      if (st === 'TFL') rec.tfl += val;
      else if (st === 'SACKS') rec.sacks += val;
      else if (st === 'PD') rec.pd += val;
      else if (st === 'QB HUR') rec.hur += val;
      else if (st === 'TOT') rec.tot += val;
    }
    const defAgg = [...defMap.values()];
    writeJson(`player-def-${yr}.json`, defAgg);
    report.playerDefStats[yr] = defAgg.length;

    const adv = advRaw
      .filter((r: any) => fbs.has(String(r.team || '').trim()))
      .map((r: any) => ({
        season: yr,
        team: String(r.team || '').trim(),
        off_line_yards: r.offense?.lineYards != null ? Number(r.offense.lineYards) : null,
        off_stuff_rate: r.offense?.stuffRate != null ? Number(r.offense.stuffRate) : null,
        off_power_success: r.offense?.powerSuccess != null ? Number(r.offense.powerSuccess) : null,
        off_havoc_total: r.offense?.havoc?.total != null ? Number(r.offense.havoc.total) : null,
        def_line_yards: r.defense?.lineYards != null ? Number(r.defense.lineYards) : null,
        def_stuff_rate: r.defense?.stuffRate != null ? Number(r.defense.stuffRate) : null,
        def_power_success: r.defense?.powerSuccess != null ? Number(r.defense.powerSuccess) : null,
        def_havoc_front7: r.defense?.havoc?.frontSeven != null ? Number(r.defense.havoc.frontSeven) : null,
        def_havoc_db: r.defense?.havoc?.db != null ? Number(r.defense.havoc.db) : null,
        def_havoc_total: r.defense?.havoc?.total != null ? Number(r.defense.havoc.total) : null
      }));
    writeJson(`adv-season-${yr}.json`, adv);
    report.advancedSeasonStats[yr] = adv.length;
  }

  // 5. Returning production (2022–2026)
  console.log('Fetching 2022–2026 returning production...');
  for (const yr of [2022, 2023, 2024, 2025, 2026]) {
    const raw = await cfbd.getReturningProduction(yr);
    const slim = raw.map((r: any) => ({
      season: yr,
      team: String(r.team || '').trim(),
      percent_ppa: r.percentPPA != null ? Number(r.percentPPA) : null,
      percent_passing_ppa: r.percentPassingPPA != null ? Number(r.percentPassingPPA) : null,
      percent_rushing_ppa: r.percentRushingPPA != null ? Number(r.percentRushingPPA) : null,
      usage: r.usage != null ? Number(r.usage) : null,
      off_ppa: r.totalPassingPPA != null && r.totalRushingPPA != null ? Number(r.totalPassingPPA) + Number(r.totalRushingPPA) : null,
      // Keep clean fields matching team continuity
      percent_receiving_ppa: r.percentReceivingPPA != null ? Number(r.percentReceivingPPA) : null
    }));
    writeJson(`returning-${yr}.json`, slim);
    report.returningProduction[yr] = slim.length;
  }

  // 6. 2026 Vegas betting lines (regular + postseason)
  console.log('Fetching 2026 Vegas betting lines...');
  const [regLines26, postLines26] = await Promise.all([
    cfbd.getBettingLines(2026, 'regular'),
    cfbd.getBettingLines(2026, 'postseason')
  ]);
  const pickSpread = (lines: any[]) => {
    for (const prov of ['consensus', 'Bovada', 'DraftKings', 'ESPN Bet', 'Caesars']) {
      const found = lines.find((l) => String(l?.provider || '').toLowerCase() === prov.toLowerCase() && Number.isFinite(Number(l.spread)));
      if (found) return Number(found.spread);
    }
    const anyLine = lines.find((l) => l?.spread != null && Number.isFinite(Number(l.spread)));
    return anyLine ? Number(anyLine.spread) : null;
  };
  const lines2026: Array<{ season: number; season_type: string; week: number; home_team: string; away_team: string; spread: number }> = [];
  for (const [stype, arr] of [['regular', regLines26], ['postseason', postLines26]] as const) {
    for (const g of arr) {
      if (!g.homeTeam || !g.awayTeam || !Array.isArray(g.lines)) continue;
      const sp = pickSpread(g.lines);
      if (sp === null) continue;
      lines2026.push({ season: 2026, season_type: stype, week: Number(g.week), home_team: g.homeTeam, away_team: g.awayTeam, spread: sp });
    }
  }
  writeJson('lines-2026.json', lines2026);
  report.lines2026 = { regularRaw: regLines26.length, postRaw: postLines26.length, usableLines: lines2026.length };

  // 7. Compute roster match rates against prior player_ppa ([S-3, S-1]) and recruiting priors
  for (const yr of [2022, 2023, 2024, 2025, 2026]) {
    const roster = rostersBySeason.get(yr)!;
    const priorYears = [yr - 3, yr - 2, yr - 1].filter((y) => ppaIdsBySeason.has(y));
    let matchedPpa = 0;
    let matchedRecruitId = 0;
    let matchedRecruitFallback = 0;
    let skillTotal = 0;
    let skillMatchedPpa = 0;

    for (const p of roster) {
      const isSkill = ['QB', 'RB', 'HB', 'FB', 'WR', 'TE'].includes(String(p.position).toUpperCase());
      if (isSkill) skillTotal++;

      const hasPpa = priorYears.some((py) => p.cfbd_id && ppaIdsBySeason.get(py)!.has(p.cfbd_id));
      if (hasPpa) {
        matchedPpa++;
        if (isSkill) skillMatchedPpa++;
      }

      let hasRecId = false;
      for (const rid of p.recruit_ids) {
        if (recruitById.has(rid)) { hasRecId = true; break; }
      }
      if (hasRecId) {
        matchedRecruitId++;
      } else {
        const nk = normName(p.name);
        const st = normState(p.home_state);
        if (st && recruitByNameState.has(`${nk}|${st}`)) matchedRecruitFallback++;
      }
    }

    const total = roster.length || 1;
    const totalRec = matchedRecruitId + matchedRecruitFallback;
    report.matchRates[yr] = {
      rosterPlayers: roster.length,
      priorPpaMatched: matchedPpa,
      priorPpaPct: Math.round((matchedPpa / total) * 1000) / 10,
      skillPriorPpaPct: skillTotal ? Math.round((skillMatchedPpa / skillTotal) * 1000) / 10 : 0,
      recruitIdMatched: matchedRecruitId,
      recruitFallbackMatched: matchedRecruitFallback,
      recruitTotalPct: Math.round((totalRec / total) * 1000) / 10,
      replacementFallbackPct: Math.round(((roster.length - totalRec) / total) * 1000) / 10
    };
  }

  writeJson('phase3_manifest.json', {
    fetchedAt: new Date().toISOString(),
    ...report
  });
  console.log('\nPhase 3 CFBD backfill complete!');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
