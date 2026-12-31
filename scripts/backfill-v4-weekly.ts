/**
 * Phase 7 — Weekly CFBD Game-by-Game & Play-by-Play Cache Backfill (`2021–2026`).
 *
 * Strictly fetches by (year, seasonType, week) — NEVER loops per-team or per-gameId!
 * Aggregates /plays in streaming fashion into compact per-(season, week, team, athlete) metrics
 * under `.cache/cfbd/v4_weekly/` so historical weeks are never fetched twice.
 *
 * Endpoints fetched per (year, seasonType, week):
 *   1. /games/players?year=Y&week=W&seasonType=ST&classification=fbs
 *   2. /ppa/players/games?year=Y&week=W&seasonType=ST
 *   3. /stats/player/success/game?year=Y&week=W&seasonType=ST&excludeGarbageTime=true
 *   4. /plays?year=Y&week=W&seasonType=ST&classification=fbs
 *
 * Note: /wepa/players/* returns HTTP 401 on CFBD Free Tier (Patreon Tier 1+ required);
 * skipped gracefully in favor of direct /plays EPA + /ppa/players/games + /stats/player/success/game.
 */

import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, '.cache', 'cfbd', 'v4_weekly');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');

export type WeeklyPlayerRow = {
  season: number;
  week: number;
  season_type: 'regular' | 'postseason';
  game_id: number;
  team: string;
  opponent: string;
  cfbd_id: string | null;
  name: string;
  // Box score passing
  pass_comp: number;
  pass_att: number;
  pass_yds: number;
  pass_td: number;
  pass_int: number;
  // Box score rushing
  rush_car: number;
  rush_yds: number;
  rush_td: number;
  // Box score receiving
  rec: number;
  rec_yds: number;
  rec_td: number;
  // Box score returns
  pr_yds: number;
  pr_td: number;
  kr_yds: number;
  kr_td: number;
  // Box score defense
  def_tot: number;
  def_solo: number;
  def_sacks: number;
  def_tfl: number;
  def_pd: number;
  def_hur: number;
  def_int: number;
  def_td: number;
  // Game-level PPA (from /ppa/players/games)
  ppa_all: number | null;
  ppa_pass: number | null;
  ppa_rush: number | null;
  // Non-garbage-time success (from /stats/player/success/game or /plays fallback)
  ngt_pass_plays: number;
  ngt_pass_succ: number;
  ngt_rush_plays: number;
  ngt_rush_succ: number;
  // Play-by-play offense aggregates
  pbp_targets: number;
  pbp_expl_rec_20: number;
  pbp_expl_rush_10: number;
  pbp_expl_rush_20: number;
  pbp_money_conv: number;
  pbp_sacks_taken: number;
  pbp_off_epa_ngt: number;
  pbp_off_plays_ngt: number;
  // Play-by-play defense aggregates
  pbp_def_inv: number;
  pbp_def_stops: number;
  pbp_def_run_stops: number;
  pbp_def_epa: number;
  pbp_money_stops: number;
  pbp_money_pressures: number;
  pbp_pbu: number;
  pbp_int: number;
  // Exact presence marker
  pos_hint: string | null;
};

type WeeklyCacheFile = {
  season: number;
  season_type: 'regular' | 'postseason';
  week: number;
  games: number;
  players: WeeklyPlayerRow[];
};

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  const p = path.join(REPO, '.env.local');
  if (fs.existsSync(p)) {
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

function norm(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lastToken(n: string): string {
  const parts = norm(n).split(' ').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

function firstInitial(n: string): string {
  const parts = norm(n).split(' ').filter(Boolean);
  return parts[0]?.[0] ?? '';
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function parseCompAtt(stat: unknown): [number, number] {
  const m = String(stat ?? '').match(/(\d+)\s*\/\s*(\d+)/);
  if (!m) return [0, 0];
  return [Number(m[1]) || 0, Number(m[2]) || 0];
}

function isGarbageTime(period: number, offScore: number, defScore: number): boolean {
  const diff = Math.abs((offScore || 0) - (defScore || 0));
  if (period === 2 && diff > 38) return true;
  if (period === 3 && diff > 28) return true;
  if (period >= 4 && diff > 22) return true;
  return false;
}

function isSuccessPlay(down: number, distance: number, yardsGained: number): boolean {
  if (!Number.isFinite(down) || !Number.isFinite(distance) || distance <= 0) return false;
  if (down === 1) return yardsGained >= distance * 0.5;
  if (down === 2) return yardsGained >= distance * 0.7;
  return yardsGained >= distance;
}

function emptyRow(
  season: number,
  week: number,
  season_type: 'regular' | 'postseason',
  game_id: number,
  team: string,
  opponent: string,
  cfbd_id: string | null,
  name: string
): WeeklyPlayerRow {
  return {
    season, week, season_type, game_id, team, opponent, cfbd_id, name,
    pass_comp: 0, pass_att: 0, pass_yds: 0, pass_td: 0, pass_int: 0,
    rush_car: 0, rush_yds: 0, rush_td: 0,
    rec: 0, rec_yds: 0, rec_td: 0,
    pr_yds: 0, pr_td: 0, kr_yds: 0, kr_td: 0,
    def_tot: 0, def_solo: 0, def_sacks: 0, def_tfl: 0, def_pd: 0, def_hur: 0, def_int: 0, def_td: 0,
    ppa_all: null, ppa_pass: null, ppa_rush: null,
    ngt_pass_plays: 0, ngt_pass_succ: 0, ngt_rush_plays: 0, ngt_rush_succ: 0,
    pbp_targets: 0, pbp_expl_rec_20: 0, pbp_expl_rush_10: 0, pbp_expl_rush_20: 0,
    pbp_money_conv: 0, pbp_sacks_taken: 0, pbp_off_epa_ngt: 0, pbp_off_plays_ngt: 0,
    pbp_def_inv: 0, pbp_def_stops: 0, pbp_def_run_stops: 0, pbp_def_epa: 0,
    pbp_money_stops: 0, pbp_money_pressures: 0, pbp_pbu: 0, pbp_int: 0,
    pos_hint: null
  };
}

let totalCallsMade = 0;

async function cfbdGet(url: string, apiKey: string): Promise<any[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    totalCallsMade += 1;
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
    });
    if (resp.status === 429) {
      await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      console.warn(`  WARN HTTP ${resp.status} for ${url}: ${txt.slice(0, 120)}`);
      return [];
    }
    const data = await resp.json();
    return Array.isArray(data) ? data : [];
  }
  return [];
}

/**
 * Matches a free-text player name snippet (e.g. "Caden Fordham", "A.Williams Jr.", "Fordham,Caden", "#5 A.Williams Jr.")
 * against the known box-score athletes for (gameId, team).
 */
function buildTeamRosterMatcher(athletes: WeeklyPlayerRow[]) {
  const byExact = new Map<string, WeeklyPlayerRow>();
  const byLastInit = new Map<string, WeeklyPlayerRow[]>();
  const byLast = new Map<string, WeeklyPlayerRow[]>();

  for (const a of athletes) {
    const n = norm(a.name);
    if (n) byExact.set(n, a);
    const ln = lastToken(a.name);
    const fi = firstInitial(a.name);
    if (ln) {
      if (!byLast.has(ln)) byLast.set(ln, []);
      byLast.get(ln)!.push(a);
      if (fi) {
        const k = `${ln}|${fi}`;
        if (!byLastInit.has(k)) byLastInit.set(k, []);
        byLastInit.get(k)!.push(a);
      }
    }
  }

  return (raw: string): WeeklyPlayerRow | null => {
    let s = raw.trim().replace(/^#\d+\s+/, '').replace(/\.$/, '').trim();
    if (!s || s.length < 2) return null;
    // Handle "Last,First" format
    if (s.includes(',')) {
      const [lnRaw, fnRaw] = s.split(',');
      const ln = lastToken(lnRaw || '');
      const fi = firstInitial(fnRaw || '');
      const hits = byLastInit.get(`${ln}|${fi}`);
      if (hits?.length === 1) return hits[0];
      if (hits?.length) return hits[0];
      const lHits = byLast.get(ln);
      if (lHits?.length === 1) return lHits[0];
      return null;
    }
    // Handle "A.Williams Jr." format
    const initMatch = s.match(/^([A-Za-z])\.?\s*([A-Za-z'-]+)/);
    if (initMatch && s.length < 28 && /^[A-Za-z]\./.test(s)) {
      const fi = initMatch[1].toLowerCase();
      const ln = lastToken(initMatch[2]);
      const hits = byLastInit.get(`${ln}|${fi}`);
      if (hits?.length) return hits[0];
    }
    const exact = byExact.get(norm(s));
    if (exact) return exact;
    const ln = lastToken(s);
    const fi = firstInitial(s);
    if (ln && fi) {
      const hits = byLastInit.get(`${ln}|${fi}`);
      if (hits?.length === 1) return hits[0];
    }
    if (ln) {
      const lHits = byLast.get(ln);
      if (lHits?.length === 1) return lHits[0];
    }
    return null;
  };
}

function extractParenDefenders(text: string): string[] {
  // Matches trailing/inline parentheses containing players like "(#2 D.Walker; #5 A.Williams Jr.)" or "(Okunlola,Samuel)"
  const matches = [...text.matchAll(/\(([^)]{3,90})\)/g)];
  const out: string[] = [];
  for (const m of matches) {
    const inner = m[1].trim();
    if (/^\d{1,2}:\d{2}$/.test(inner)) continue; // skip clock "(14:16)"
    if (/penalty|original play|review|fumble/i.test(inner)) continue;
    for (const part of inner.split(/[;,/]\s*(?=#|[A-Z])|;\s*/)) {
      const cleaned = part.trim().replace(/^#\d+\s+/, '').trim();
      if (cleaned && /^[A-Z]/.test(cleaned) && !/^\d/.test(cleaned)) {
        out.push(cleaned);
      }
    }
  }
  return out;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

async function processWeek(
  season: number,
  seasonType: 'regular' | 'postseason',
  week: number,
  apiKey: string
): Promise<WeeklyCacheFile | null> {
  const outPath = path.join(OUT_DIR, `${season}_${seasonType}_w${week}.json`);
  if (fs.existsSync(outPath)) {
    return null; // already cached
  }

  const base = 'https://api.collegefootballdata.com';
  const [gpGames, ppaRows, sucRows, plays] = await Promise.all([
    cfbdGet(`${base}/games/players?year=${season}&week=${week}&seasonType=${seasonType}&classification=fbs`, apiKey),
    cfbdGet(`${base}/ppa/players/games?year=${season}&week=${week}&seasonType=${seasonType}`, apiKey),
    cfbdGet(`${base}/stats/player/success/game?year=${season}&week=${week}&seasonType=${seasonType}&excludeGarbageTime=true`, apiKey),
    cfbdGet(`${base}/plays?year=${season}&week=${week}&seasonType=${seasonType}&classification=fbs`, apiKey)
  ]);

  if (!gpGames.length && !plays.length) {
    const empty: WeeklyCacheFile = { season, season_type: seasonType, week, games: 0, players: [] };
    fs.writeFileSync(outPath, JSON.stringify(empty));
    return empty;
  }

  const rowByKey = new Map<string, WeeklyPlayerRow>();
  const rowByGameTeamId = new Map<string, WeeklyPlayerRow>();
  const rowByGameTeamName = new Map<string, WeeklyPlayerRow>();
  const gameTeamAthletes = new Map<string, WeeklyPlayerRow[]>();

  const getOrCreate = (
    gameId: number,
    team: string,
    opponent: string,
    cfbdId: string | null,
    name: string
  ): WeeklyPlayerRow => {
    const idClean = cfbdId && cfbdId !== '0' && cfbdId !== '-1' ? String(cfbdId) : null;
    if (idClean) {
      const k = `${gameId}|${team}|id:${idClean}`;
      const hit = rowByGameTeamId.get(k);
      if (hit) return hit;
    }
    const nk = norm(name);
    if (nk) {
      const k = `${gameId}|${team}|n:${nk}`;
      const hit = rowByGameTeamName.get(k);
      if (hit) {
        if (idClean && !hit.cfbd_id) {
          hit.cfbd_id = idClean;
          rowByGameTeamId.set(`${gameId}|${team}|id:${idClean}`, hit);
        }
        return hit;
      }
    }
    const key = idClean ? `${gameId}|${team}|id:${idClean}` : `${gameId}|${team}|n:${nk}`;
    const row = emptyRow(season, week, seasonType, gameId, team, opponent, idClean, name);
    rowByKey.set(key, row);
    if (idClean) rowByGameTeamId.set(`${gameId}|${team}|id:${idClean}`, row);
    if (nk) rowByGameTeamName.set(`${gameId}|${team}|n:${nk}`, row);
    const gt = `${gameId}|${team}`;
    if (!gameTeamAthletes.has(gt)) gameTeamAthletes.set(gt, []);
    gameTeamAthletes.get(gt)!.push(row);
    return row;
  };

  // 1. Parse /games/players box scores
  for (const g of gpGames) {
    const gid = Number(g.id);
    if (!Number.isFinite(gid) || !Array.isArray(g.teams) || g.teams.length < 2) continue;
    const t0 = String(g.teams[0]?.team ?? '');
    const t1 = String(g.teams[1]?.team ?? '');

    for (let ti = 0; ti < g.teams.length; ti++) {
      const teamObj = g.teams[ti];
      const team = String(teamObj.team ?? '');
      const opp = ti === 0 ? t1 : t0;
      if (!team) continue;

      for (const cat of teamObj.categories || []) {
        const cName = String(cat.name ?? '').toLowerCase();
        for (const ty of cat.types || []) {
          const tName = String(ty.name ?? '').toUpperCase();
          for (const ath of ty.athletes || []) {
            const aid = ath.id != null ? String(ath.id) : null;
            const aname = String(ath.name ?? '').trim();
            if (!aname) continue;
            const row = getOrCreate(gid, team, opp, aid, aname);
            const stat = ath.stat;

            if (cName === 'passing') {
              if (tName === 'C/ATT') { const [c, a] = parseCompAtt(stat); row.pass_comp += c; row.pass_att += a; }
              else if (tName === 'YDS') row.pass_yds += num(stat);
              else if (tName === 'TD') row.pass_td += num(stat);
              else if (tName === 'INT') row.pass_int += num(stat);
            } else if (cName === 'rushing') {
              if (tName === 'CAR') row.rush_car += num(stat);
              else if (tName === 'YDS') row.rush_yds += num(stat);
              else if (tName === 'TD') row.rush_td += num(stat);
            } else if (cName === 'receiving') {
              if (tName === 'REC') row.rec += num(stat);
              else if (tName === 'YDS') row.rec_yds += num(stat);
              else if (tName === 'TD') row.rec_td += num(stat);
            } else if (cName === 'puntreturns') {
              if (tName === 'YDS') row.pr_yds += num(stat);
              else if (tName === 'TD') row.pr_td += num(stat);
            } else if (cName === 'kickreturns') {
              if (tName === 'YDS') row.kr_yds += num(stat);
              else if (tName === 'TD') row.kr_td += num(stat);
            } else if (cName === 'defensive') {
              if (tName === 'TOT') row.def_tot += num(stat);
              else if (tName === 'SOLO') row.def_solo += num(stat);
              else if (tName === 'SACKS') row.def_sacks += num(stat);
              else if (tName === 'TFL') row.def_tfl += num(stat);
              else if (tName === 'PD') row.def_pd += num(stat);
              else if (tName === 'QB HUR') row.def_hur += num(stat);
              else if (tName === 'TD') row.def_td += num(stat);
            } else if (cName === 'interceptions') {
              if (tName === 'INT') row.def_int += num(stat);
              else if (tName === 'TD') row.def_td += num(stat);
            }
          }
        }
      }
    }
  }

  // 2. Merge /ppa/players/games
  for (const p of ppaRows) {
    const gid = Number(p.gameId);
    const team = String(p.team ?? '');
    const opp = String(p.opponent ?? '');
    const name = String(p.name ?? '').trim();
    if (!Number.isFinite(gid) || !team || !name) continue;
    // Only enrich games in our FBS box scores so we keep files compact
    if (!gameTeamAthletes.has(`${gid}|${team}`)) continue;
    const row = getOrCreate(gid, team, opp, p.id != null ? String(p.id) : null, name);
    if (p.position && !row.pos_hint) row.pos_hint = String(p.position);
    if (p.averagePPA) {
      if (p.averagePPA.all != null && Number.isFinite(Number(p.averagePPA.all))) row.ppa_all = round3(Number(p.averagePPA.all));
      if (p.averagePPA.pass != null && Number.isFinite(Number(p.averagePPA.pass))) row.ppa_pass = round3(Number(p.averagePPA.pass));
      if (p.averagePPA.rush != null && Number.isFinite(Number(p.averagePPA.rush))) row.ppa_rush = round3(Number(p.averagePPA.rush));
    }
  }

  // 3. Merge /stats/player/success/game (non-garbage-time)
  let hasSuccessFeed = false;
  for (const s of sucRows) {
    const gid = Number(s.gameId);
    const team = String(s.team ?? '');
    const opp = String(s.opponent ?? '');
    const name = String(s.name ?? '').trim();
    if (!Number.isFinite(gid) || !team || !name) continue;
    if (!gameTeamAthletes.has(`${gid}|${team}`)) continue;
    hasSuccessFeed = true;
    const row = getOrCreate(gid, team, opp, s.id != null ? String(s.id) : null, name);
    if (s.position && !row.pos_hint) row.pos_hint = String(s.position);
    if (s.passing) {
      row.ngt_pass_plays += num(s.passing.plays);
      row.ngt_pass_succ += num(s.passing.successes);
    }
    if (s.rushing) {
      row.ngt_rush_plays += num(s.rushing.plays);
      row.ngt_rush_succ += num(s.rushing.successes);
    }
  }

  // 4. Stream-parse /plays into compact per-(game, team, player) PBP metrics
  const matchers = new Map<string, (raw: string) => WeeklyPlayerRow | null>();
  const getMatcher = (gid: number, team: string) => {
    const k = `${gid}|${team}`;
    let m = matchers.get(k);
    if (!m) {
      m = buildTeamRosterMatcher(gameTeamAthletes.get(k) || []);
      matchers.set(k, m);
    }
    return m;
  };

  for (const pl of plays) {
    const gid = Number(pl.gameId);
    const offTeam = String(pl.offense ?? '');
    const defTeam = String(pl.defense ?? '');
    const pt = String(pl.playType ?? '');
    const txt = String(pl.playText ?? '');
    if (!Number.isFinite(gid) || !txt || !offTeam || !defTeam) continue;
    if (/timeout|kickoff$|end of|end period|uncategorized/i.test(pt)) continue;

    // Strip review override text if overturned ("Original Play:")
    const cleanTxt = txt.replace(/\(Original Play:[\s\S]*$/i, '').trim();
    const down = Number(pl.down);
    const dist = Number(pl.distance);
    const yg = Number(pl.yardsGained ?? 0);
    const ppa = pl.ppa != null && Number.isFinite(Number(pl.ppa)) ? Number(pl.ppa) : null;
    const period = Number(pl.period ?? 1);
    const ngt = !isGarbageTime(period, Number(pl.offenseScore ?? 0), Number(pl.defenseScore ?? 0));
    const isMoneyDown = down === 3 || down === 4;
    const isPass = /pass|sack|interception/i.test(pt);
    const isRush = /^rush/i.test(pt) || pt === 'Rushing Touchdown';
    const isSack = pt === 'Sack' || /sacked/i.test(cleanTxt);
    const isPbu = /broken up|pass def/i.test(cleanTxt);
    const isInt = /intercept/i.test(pt) || /intercepted/i.test(cleanTxt);
    const success = isSuccessPlay(down, dist, yg);
    const isStop = (isPass || isRush) && !success && !/penalty/i.test(pt);

    const offMatch = getMatcher(gid, offTeam);
    const defMatch = getMatcher(gid, defTeam);

    // --- OFFENSE PARSING ---
    if (isPass) {
      // ESPN Touchdown format: "Jeremiah Smith 25 Yd pass from Julian Sayin (Kick)"
      const mPassTd = cleanTxt.match(/^(?:\([^)]*\)\s*)?(?:#\d+\s+)?([A-Za-z][A-Za-z'.\- ]{1,28}?)\s+(\d+)\s*(?:yd|yds|yards)\s+pass\s+from\s+(?:#\d+\s+)?([A-Za-z][A-Za-z'.\- ]{1,28}?)(?:\s*\(|\s+for|\s*$)/i);
      if (mPassTd) {
        const tdYds = Number(mPassTd[2]) || yg;
        const target = offMatch(mPassTd[1]);
        const passer = offMatch(mPassTd[3]);
        if (passer && ngt) {
          if (ppa !== null) { passer.pbp_off_epa_ngt += ppa; passer.pbp_off_plays_ngt += 1; }
          if (isMoneyDown) passer.pbp_money_conv += 1;
          if (!hasSuccessFeed) { passer.ngt_pass_plays += 1; passer.ngt_pass_succ += 1; }
        }
        if (target) {
          target.pbp_targets += 1;
          if (tdYds >= 20) target.pbp_expl_rec_20 += 1;
          if (isMoneyDown) target.pbp_money_conv += 1;
          if (ngt && ppa !== null) { target.pbp_off_epa_ngt += ppa; target.pbp_off_plays_ngt += 1; }
        }
      } else {
        // Passer
        const mPass = cleanTxt.match(/^(?:\([^)]*\)\s*)?(?:No Huddle-|Shotgun |Wildcat |\#\d+\s+)*([A-Za-z][A-Za-z'.\- ]{1,30}?)\s+(?:pass|sacked)/i);
        const passer = mPass ? offMatch(mPass[1]) : null;
        if (passer && ngt) {
          if (ppa !== null) { passer.pbp_off_epa_ngt += ppa; passer.pbp_off_plays_ngt += 1; }
          if (isMoneyDown && success) passer.pbp_money_conv += 1;
          if (isSack) passer.pbp_sacks_taken += 1;
          if (!hasSuccessFeed && !isSack) {
            passer.ngt_pass_plays += 1;
            if (success) passer.ngt_pass_succ += 1;
          }
        }
        // Target / receiver (also handles EOL for "pass incomplete to X")
        const mRec = cleanTxt.match(/(?:complete|incomplete)[^.]*?\bto\s+(?:#\d+\s+)?([A-Za-z][A-Za-z'.\- ]{1,28}?)(?:\s+(?:for|thrown|caught|at|on|broken|out|to|1st|,|\()|$)/i);
        const target = mRec ? offMatch(mRec[1]) : null;
        if (target) {
          target.pbp_targets += 1;
          if (/complete|touchdown/i.test(pt) && pt !== 'Pass Incompletion') {
            if (yg >= 20) target.pbp_expl_rec_20 += 1;
            if (isMoneyDown && success) target.pbp_money_conv += 1;
            if (ngt && ppa !== null) { target.pbp_off_epa_ngt += ppa; target.pbp_off_plays_ngt += 1; }
          }
        }
      }
    } else if (isRush) {
      // ESPN Touchdown format: "TreVeyon Henderson 42 Yd Run (Kick)"
      const mRushTd = cleanTxt.match(/^(?:\([^)]*\)\s*)?(?:#\d+\s+)?([A-Za-z][A-Za-z'.\- ]{1,28}?)\s+(\d+)\s*(?:yd|yds|yards)\s+(?:run|rush)(?:\s*\(|\s*$)/i);
      const tdYds = mRushTd ? (Number(mRushTd[2]) || yg) : yg;
      const mRush = !mRushTd
        ? cleanTxt.match(/^(?:\([^)]*\)\s*)?(?:No Huddle-|Shotgun |Wildcat |\#\d+\s+)*([A-Za-z][A-Za-z'.\- ]{1,30}?)\s+(?:run|rush)/i)
        : null;
      const rusher = mRushTd ? offMatch(mRushTd[1]) : (mRush ? offMatch(mRush[1]) : null);
      if (rusher) {
        if (tdYds >= 10) rusher.pbp_expl_rush_10 += 1;
        if (tdYds >= 20) rusher.pbp_expl_rush_20 += 1;
        if (isMoneyDown && success) rusher.pbp_money_conv += 1;
        if (ngt) {
          if (ppa !== null) { rusher.pbp_off_epa_ngt += ppa; rusher.pbp_off_plays_ngt += 1; }
          if (!hasSuccessFeed) {
            rusher.ngt_rush_plays += 1;
            if (success) rusher.ngt_rush_succ += 1;
          }
        }
      }
    }

    // --- DEFENSE PARSING ---
    if (!gameTeamAthletes.has(`${gid}|${defTeam}`)) continue;
    const defCredit = new Set<WeeklyPlayerRow>();

    // Broken up by X
    const mPbu = cleanTxt.match(/broken up by\s+(?:#\d+\s+)?([A-Za-z][A-Za-z'.,\- ]{1,28}?)(?:\s+(?:at|for|on|PENALTY|,|\.|\()|$)/i);
    if (mPbu) {
      const d = defMatch(mPbu[1]);
      if (d) { defCredit.add(d); d.pbp_pbu += 1; if (isMoneyDown) d.pbp_money_pressures += 1; }
    }
    // Sacked by X
    const mSack = cleanTxt.match(/sacked by\s+(?:#\d+\s+)?([A-Za-z][A-Za-z'.,\- ]{1,28}?)(?:\s+(?:for|at|and|,|\.|\()|$)/i);
    if (mSack) {
      const d = defMatch(mSack[1]);
      if (d) { defCredit.add(d); if (isMoneyDown) d.pbp_money_pressures += 1; }
    }
    // Intercepted by X
    const mInt = cleanTxt.match(/intercepted(?:\s+by)?\s+(?:#\d+\s+)?([A-Za-z][A-Za-z'.,\- ]{1,28}?)(?:\s+(?:return|at|for|,|\.|\()|$)/i);
    if (mInt) {
      const d = defMatch(mInt[1]);
      if (d) { defCredit.add(d); d.pbp_int += 1; if (isMoneyDown) d.pbp_money_pressures += 1; }
    }
    // Parenthetical defenders "(#2 D.Walker; #5 A.Williams Jr.)" or "(Okunlola,Samuel)"
    for (const rawName of extractParenDefenders(cleanTxt)) {
      const d = defMatch(rawName);
      if (d) defCredit.add(d);
    }

    if (defCredit.size > 0) {
      const share = 1 / defCredit.size;
      const defEpaShare = ppa !== null && ngt ? (-ppa) * share : 0;
      for (const d of defCredit) {
        d.pbp_def_inv += 1;
        if (isStop || isSack || isInt || isPbu) {
          d.pbp_def_stops += share;
          if (isRush) d.pbp_def_run_stops += share;
          if (isMoneyDown) d.pbp_money_stops += share;
          if (isMoneyDown && isSack) d.pbp_money_pressures += share;
        }
        if (defEpaShare !== 0 && (isStop || isSack || isInt || isPbu || ppa! < 0)) {
          d.pbp_def_epa += defEpaShare;
        }
      }
    }
  }

  // Round floats cleanly to keep cache JSON small
  const players: WeeklyPlayerRow[] = [];
  for (const r of rowByKey.values()) {
    r.pbp_def_stops = round3(r.pbp_def_stops);
    r.pbp_def_run_stops = round3(r.pbp_def_run_stops);
    r.pbp_def_epa = round3(r.pbp_def_epa);
    r.pbp_money_stops = round3(r.pbp_money_stops);
    r.pbp_money_pressures = round3(r.pbp_money_pressures);
    r.pbp_off_epa_ngt = round3(r.pbp_off_epa_ngt);
    players.push(r);
  }

  const payload: WeeklyCacheFile = {
    season,
    season_type: seasonType,
    week,
    games: gpGames.length,
    players
  };
  fs.writeFileSync(outPath, JSON.stringify(payload));
  return payload;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const env = loadEnvLocal();
  const apiKey = env.CFBD_API_KEY;
  if (!apiKey) throw new Error('Missing CFBD_API_KEY');

  const args = process.argv.slice(2);
  const seasons = args.length
    ? args.map(Number).filter(Number.isFinite)
    : [2021, 2022, 2023, 2024, 2025, 2026];

  const manifest: Record<string, { games: number; players: number }> = fs.existsSync(MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
    : {};

  console.log(`Backfilling v4 weekly CFBD cache for seasons: ${seasons.join(', ')}...`);
  for (const season of seasons) {
    const t0 = Date.now();
    let sGames = 0;
    let sRows = 0;
    let fetchedWeeks = 0;

    for (let wk = 1; wk <= 15; wk++) {
      const res = await processWeek(season, 'regular', wk, apiKey);
      if (res) {
        fetchedWeeks += 1;
        sGames += res.games;
        sRows += res.players.length;
        manifest[`${season}_regular_w${wk}`] = { games: res.games, players: res.players.length };
      }
    }
    const post = await processWeek(season, 'postseason', 1, apiKey);
    if (post) {
      fetchedWeeks += 1;
      sGames += post.games;
      sRows += post.players.length;
      manifest[`${season}_postseason_w1`] = { games: post.games, players: post.players.length };
    }
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
    console.log(`  Season ${season}: fetched=${fetchedWeeks} weeks, games=${sGames}, player-game rows=${sRows}, elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s, apiCalls=${totalCallsMade}`);
  }

  console.log(`DONE! Total CFBD API calls used this run: ${totalCallsMade}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
