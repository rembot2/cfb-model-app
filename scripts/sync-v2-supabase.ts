/**
 * Phase 6 v2 Production Sync — Full 9-Position Depth Charts, CLV Opening/Closing Lines,
 * Transfer Portal, and Bulk Supabase Upload via SUPABASE_SERVICE_ROLE_KEY.
 *
 * Strictly uses local Node/TS + Supabase JS client (NEVER streams bulk SQL through MCP).
 * Pulls base schedule/stats directly from live Supabase (zero dependency on old scratch files),
 * fetches & caches CFBD /lines (with spreadOpen) for 2022–2026 and /player/portal for 2026–2027,
 * verifies Gate 1 parity, and upserts all v2 tables cleanly.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { calculateTeamRatings, type RawTeamGameStat } from '../lib/model/ratings';
import { fitWeightedRidge, type RidgeObservation } from '../lib/model/ridge';
import {
  computeCoachSeasonResiduals,
  buildCombinedUnitCoachVot,
  isServiceAcademy,
  type CoachStaffAssignment,
  type CoachSeasonResidual,
  type TeamSeasonPerformance
} from '../lib/model/coach-vot';
import {
  computePlayerRatingsThroughWeek,
  type PlayerEngineSeasonContext,
  type V4PlayerEngineResult,
  type V4RosterPlayer,
  type V4WeeklyPlayerGame
} from '../lib/model/player-engine';
import { computeGameClv } from '../lib/model/clv';
import {
  calculateMatchupAdvantages,
  formatModelSpread,
  formatSignedSpread,
  gradeModelVsVegas
} from '../lib/model/predict';
import { buildMlFeaturesFromRatings, predictMlGame, ML_MODEL_METADATA } from '../lib/model/ml-predict';
import { round2, roundToHalf } from '../lib/model/math';
import { toDisplayTeamRating } from '../lib/model/team-display-scale';
import type { Rating } from '../lib/model/types';

const REPO = process.cwd();
const CFBD_DIR = path.join(REPO, '.cache', 'cfbd');
const P3_DIR = path.join(CFBD_DIR, 'phase3');
const P6_DIR = path.join(CFBD_DIR, 'phase6');
const WIKI_PATH = path.join(REPO, '.cache', 'wiki', 'coordinators_2019_2026.json');
const V4_WEEKLY_DIR = path.join(CFBD_DIR, 'v4_weekly');

function loadWeeklySeason(season: number): V4WeeklyPlayerGame[] {
  const out: V4WeeklyPlayerGame[] = [];
  if (!fs.existsSync(V4_WEEKLY_DIR)) return out;
  for (const f of fs.readdirSync(V4_WEEKLY_DIR)) {
    if (!f.startsWith(`${season}_`) || !f.endsWith('.json')) continue;
    const d = readJson(path.join(V4_WEEKLY_DIR, f));
    if (Array.isArray(d.players)) out.push(...d.players);
  }
  return out;
}

const BEST_LAMBDA = 2.0;
const W_HC_OFF = 0.3;
const W_HC_DEF = 0.3;
const VOT_K = 2.0;

const numOrNull = (v: unknown) =>
  v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const std = (arr: number[]) => {
  if (arr.length < 2) return 1;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length) || 1;
};
const zScore = (arr: number[]) => { const m = mean(arr); const s = std(arr); return arr.map((v) => (v - m) / s); };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const normName = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readP3 = (f: string) => readJson(path.join(P3_DIR, f));

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  const envPath = path.join(REPO, '.env.local');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

function getServiceClient(env: Record<string, string>): SupabaseClient {
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || /^\[|REPLACE|TODO/i.test(key)) {
    throw new Error('Missing or invalid SUPABASE_SERVICE_ROLE_KEY in .env.local');
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function fetchAllRows<T = any>(
  sb: SupabaseClient,
  table: string,
  select: string,
  configure?: (q: any) => any
): Promise<T[]> {
  const pageSize = 1000;
  const all: T[] = [];
  for (let from = 0; ; from += pageSize) {
    let q = sb.from(table).select(select).range(from, from + pageSize - 1);
    if (configure) q = configure(q);
    const { data, error } = await q;
    if (error) throw new Error(`fetchAllRows(${table}): ${error.message}`);
    const page = (data ?? []) as T[];
    all.push(...page);
    if (page.length < pageSize) break;
  }
  return all;
}

async function batchUpsert(
  sb: SupabaseClient,
  table: string,
  rows: Record<string, any>[],
  onConflict: string,
  chunkSize = 400
) {
  if (!rows.length) return 0;
  let done = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const slice = rows.slice(i, i + chunkSize);
    const { error } = await sb.from(table).upsert(slice, { onConflict });
    if (error) throw new Error(`batchUpsert(${table}, chunk ${i / chunkSize + 1}): ${error.message}`);
    done += slice.length;
  }
  return done;
}

async function batchInsert(
  sb: SupabaseClient,
  table: string,
  rows: Record<string, any>[],
  chunkSize = 500
) {
  if (!rows.length) return 0;
  let done = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const slice = rows.slice(i, i + chunkSize);
    const { error } = await sb.from(table).insert(slice);
    if (error) throw new Error(`batchInsert(${table}, chunk ${i / chunkSize + 1}): ${error.message}`);
    done += slice.length;
  }
  return done;
}

function dedupeBy<T>(rows: T[], keyFn: (r: T) => string): T[] {
  const map = new Map<string, T>();
  for (const r of rows) map.set(keyFn(r), r);
  return [...map.values()];
}

const PROVIDER_RANK = ['DraftKings', 'ESPN Bet', 'Bovada', 'Caesars', 'FanDuel', 'Consensus'];

function pickLine(lines: any[]): { spread: number | null; spreadOpen: number | null; provider: string } {
  if (!Array.isArray(lines) || !lines.length) return { spread: null, spreadOpen: null, provider: 'cfbd' };
  const sorted = lines.slice().sort((a, b) => {
    const ai = PROVIDER_RANK.findIndex((p) => String(a?.provider || '').toLowerCase().includes(p.toLowerCase()));
    const bi = PROVIDER_RANK.findIndex((p) => String(b?.provider || '').toLowerCase().includes(p.toLowerCase()));
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  let spread: number | null = null;
  let spreadOpen: number | null = null;
  let provider = 'cfbd';
  for (const l of sorted) {
    const sp = numOrNull(l?.spread);
    const so = numOrNull(l?.spreadOpen);
    if (spread === null && sp !== null) {
      spread = sp;
      provider = String(l?.provider || 'cfbd');
    }
    if (spreadOpen === null && so !== null) {
      spreadOpen = so;
    }
    if (spread !== null && spreadOpen !== null) break;
  }
  return { spread, spreadOpen, provider };
}

type CachedLineRecord = {
  season: number;
  season_type: string;
  week: number;
  home_team: string;
  away_team: string;
  spread: number | null;
  opening_home_spread: number | null;
  provider: string;
};

async function fetchCfbdJson(url: string, apiKey: string): Promise<any[]> {
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
  });
  if (!resp.ok) {
    throw new Error(`CFBD ${resp.status} for ${url}`);
  }
  return (await resp.json()) as any[];
}

async function loadOrFetchLines(season: number, apiKey: string): Promise<CachedLineRecord[]> {
  const cachePath = path.join(P6_DIR, `lines-full-${season}.json`);
  if (fs.existsSync(cachePath)) {
    return readJson(cachePath) as CachedLineRecord[];
  }
  const out: CachedLineRecord[] = [];
  for (const seasonType of ['regular', 'postseason']) {
    const url = `https://api.collegefootballdata.com/lines?year=${season}&seasonType=${seasonType}`;
    const games = await fetchCfbdJson(url, apiKey);
    for (const g of games) {
      const ht = String(g.homeTeam || '').trim();
      const at = String(g.awayTeam || '').trim();
      const wk = Number(g.week);
      if (!ht || !at || !Number.isFinite(wk)) continue;
      const picked = pickLine(g.lines);
      if (picked.spread === null && picked.spreadOpen === null) continue;
      out.push({
        season,
        season_type: String(g.seasonType || seasonType).toLowerCase(),
        week: wk,
        home_team: ht,
        away_team: at,
        spread: picked.spread,
        opening_home_spread: picked.spreadOpen,
        provider: picked.provider
      });
    }
  }
  fs.writeFileSync(cachePath, JSON.stringify(out));
  console.log(`Cached CFBD lines-full-${season}.json (${out.length} games, open=${out.filter(r => r.opening_home_spread !== null).length})`);
  return out;
}

async function loadOrFetchPortal(season: number, apiKey: string): Promise<any[]> {
  const cachePath = path.join(P6_DIR, `portal-${season}.json`);
  if (fs.existsSync(cachePath)) {
    return readJson(cachePath) as any[];
  }
  try {
    const data = await fetchCfbdJson(`https://api.collegefootballdata.com/player/portal?year=${season}`, apiKey);
    fs.writeFileSync(cachePath, JSON.stringify(data));
    console.log(`Cached CFBD portal-${season}.json (${data.length} rows)`);
    return data;
  } catch (err) {
    console.warn(`Portal fetch skipped for ${season}: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

function parseCfbdHcMap(season: number, fbsSet: Set<string>) {
  const coaches: any[] = readJson(path.join(CFBD_DIR, `coaches-${season}.json`));
  const byTeam = new Map<string, { name: string; games: number }>();
  for (const c of coaches) {
    const fullName = `${String(c.firstName || '').trim()} ${String(c.lastName || '').trim()}`.trim();
    if (!fullName) continue;
    for (const s of (c.seasons || [])) {
      const yr = Number(s.year ?? s.season);
      const school = String(s.school || '').trim();
      if (yr !== season || !school || !fbsSet.has(school)) continue;
      const games = Number(s.games ?? ((Number(s.wins) || 0) + (Number(s.losses) || 0) + (Number(s.ties) || 0))) || 0;
      const prev = byTeam.get(school);
      if (!prev || games > prev.games) byTeam.set(school, { name: fullName, games });
    }
  }
  return byTeam;
}

function parseTalentMap(season: number): Map<string, number> {
  const rows: any[] = readJson(path.join(CFBD_DIR, `talent-${season}.json`));
  const map = new Map<string, number>();
  for (const r of rows) {
    const t = String(r.team ?? r.school ?? '').trim();
    const v = numOrNull(r.talent);
    if (t && v !== null) map.set(t, v);
  }
  return map;
}

function buildSeasonContext(season: number, allStats: RawTeamGameStat[], fbsSet: Set<string>) {
  const sStats = allStats.filter((r) => r.season === season && fbsSet.has(r.team) && fbsSet.has(r.opponent));
  const counts = new Map<string, number>();
  const oppsByTeam = new Map<string, string[]>();
  const obsPpa: RidgeObservation[] = [], obsSuc: RidgeObservation[] = [], obsPpd: RidgeObservation[] = [], obsRush: RidgeObservation[] = [], obsPass: RidgeObservation[] = [];
  const seen = new Set<string>();

  for (const row of sStats) {
    const key = row.cfbd_game_id != null ? `${row.cfbd_game_id}|${row.team}|${row.opponent}` : `${row.season}|${row.week}|${row.team}|${row.opponent}`;
    if (seen.has(key)) continue;
    seen.add(key);
    counts.set(row.team, (counts.get(row.team) || 0) + 1);
    if (!oppsByTeam.has(row.team)) oppsByTeam.set(row.team, []);
    oppsByTeam.get(row.team)!.push(row.opponent);
    const site = row.neutral_site ? 0 : row.is_home === true ? 1 : row.is_home === false ? -1 : 0;
    const ppa = numOrNull(row.ppa_off); if (ppa !== null) obsPpa.push({ offTeam: row.team, defTeam: row.opponent, value: ppa, weight: 1, siteIndicator: site });
    const suc = numOrNull(row.success_off); if (suc !== null) obsSuc.push({ offTeam: row.team, defTeam: row.opponent, value: suc, weight: 1, siteIndicator: site });
    const ppd = numOrNull(row.pts_per_drive_off); if (ppd !== null) obsPpd.push({ offTeam: row.team, defTeam: row.opponent, value: ppd, weight: 1, siteIndicator: site });
    const rush = numOrNull(row.rush_ppa_off); if (rush !== null) obsRush.push({ offTeam: row.team, defTeam: row.opponent, value: rush, weight: 1, siteIndicator: site });
    const pass = numOrNull(row.pass_ppa_off); if (pass !== null) obsPass.push({ offTeam: row.team, defTeam: row.opponent, value: pass, weight: 1, siteIndicator: site });
  }

  const teams = [...counts.keys()].sort();
  const fPpa = fitWeightedRidge(teams, obsPpa, BEST_LAMBDA);
  const fSuc = fitWeightedRidge(teams, obsSuc, BEST_LAMBDA);
  const fPpd = fitWeightedRidge(teams, obsPpd, BEST_LAMBDA);
  const fRush = fitWeightedRidge(teams, obsRush, BEST_LAMBDA);
  const fPass = fitWeightedRidge(teams, obsPass, BEST_LAMBDA);

  const zPpaO = zScore(teams.map((t) => fPpa.off[t]));
  const zPpaD = zScore(teams.map((t) => fPpa.def[t])).map((z) => -z);
  const zSucO = zScore(teams.map((t) => fSuc.off[t]));
  const zSucD = zScore(teams.map((t) => fSuc.def[t])).map((z) => -z);
  const zPpdO = zScore(teams.map((t) => fPpd.off[t]));
  const zPpdD = zScore(teams.map((t) => fPpd.def[t])).map((z) => -z);
  const zRushO = zScore(teams.map((t) => fRush.off[t]));
  const zRushD = zScore(teams.map((t) => fRush.def[t])).map((z) => -z);
  const zPassO = zScore(teams.map((t) => fPass.off[t]));
  const zPassD = zScore(teams.map((t) => fPass.def[t])).map((z) => -z);

  const ridgeOffZ: Record<string, number> = {}, ridgeDefZ: Record<string, number> = {}, ridgeRushOffZ: Record<string, number> = {}, ridgeRushDefZ: Record<string, number> = {}, ridgePassOffZ: Record<string, number> = {}, ridgePassDefZ: Record<string, number> = {};
  teams.forEach((t, i) => {
    ridgeOffZ[t] = 0.5 * zPpaO[i] + 0.3 * zSucO[i] + 0.2 * zPpdO[i];
    ridgeDefZ[t] = 0.5 * zPpaD[i] + 0.3 * zSucD[i] + 0.2 * zPpdD[i];
    ridgeRushOffZ[t] = zRushO[i];
    ridgeRushDefZ[t] = zRushD[i];
    ridgePassOffZ[t] = zPassO[i];
    ridgePassDefZ[t] = zPassD[i];
  });
  const avgOppDefZ: Record<string, number> = {}, avgOppPassDefZ: Record<string, number> = {}, avgOppOffZ: Record<string, number> = {}, avgOppPassOffZ: Record<string, number> = {};
  for (const t of teams) {
    const opps = oppsByTeam.get(t) || [];
    avgOppDefZ[t] = opps.length ? mean(opps.map((o) => ridgeDefZ[o] ?? 0)) : 0;
    avgOppPassDefZ[t] = opps.length ? mean(opps.map((o) => ridgePassDefZ[o] ?? 0)) : 0;
    avgOppOffZ[t] = opps.length ? mean(opps.map((o) => ridgeOffZ[o] ?? 0)) : 0;
    avgOppPassOffZ[t] = opps.length ? mean(opps.map((o) => ridgePassOffZ[o] ?? 0)) : 0;
  }
  const advByTeam = new Map<string, any>();
  const advPath = path.join(P3_DIR, `adv-season-${season}.json`);
  if (fs.existsSync(advPath)) for (const r of readP3(`adv-season-${season}.json`)) advByTeam.set(r.team, r);
  const talentByTeam = fs.existsSync(path.join(CFBD_DIR, `talent-${season}.json`)) ? parseTalentMap(season) : undefined;
  return {
    context: {
      season, ridgeOffZ, ridgeDefZ, ridgeRushOffZ, ridgeRushDefZ, ridgePassOffZ, ridgePassDefZ,
      avgOppDefZ, avgOppPassDefZ, avgOppOffZ, avgOppPassOffZ, advByTeam, talentByTeam, gamesByTeam: counts
    } as PlayerEngineSeasonContext,
    gameCounts: counts
  };
}

function errorBucket(err: number): string {
  if (err <= 3) return '0-3';
  if (err <= 7) return '4-7';
  if (err <= 10) return '8-10';
  if (err <= 14) return '11-14';
  if (err <= 21) return '15-21';
  return '22+';
}

function median(vals: number[]): number | null {
  if (!vals.length) return null;
  const s = vals.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return round2(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  fs.mkdirSync(P6_DIR, { recursive: true });
  const env = loadEnvLocal();
  const sb = getServiceClient(env);
  const cfbdKey = env.CFBD_API_KEY;
  if (!cfbdKey) throw new Error('Missing CFBD_API_KEY in .env.local');

  console.log('1/6 Loading base tables from live Supabase...');
  const [teamsData, gamesData, statsData, configRes] = await Promise.all([
    fetchAllRows(sb, 'teams', 'school,conference,classification'),
    fetchAllRows(sb, 'games', 'id,cfbd_game_id,season,week,model_week,season_type,home_team,away_team,home_points,away_points,start_date,neutral_site,completed', (q) => q.gte('season', 2022).lte('season', 2026).order('id', { ascending: true })),
    fetchAllRows(sb, 'team_game_stats', 'cfbd_game_id,season,week,model_week,team,opponent,is_home,ppa_off,ppa_def,success_off,success_def,pts_per_drive_off,pts_per_drive_def,rush_ppa_off,rush_ppa_def,pass_ppa_off,pass_ppa_def,rush_rate_off,pass_rate_off', (q) => q.gte('season', 2022).lte('season', 2026).order('id', { ascending: true })),
    sb.from('model_configs').select('*').eq('is_active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  ]);
  if (configRes.error) throw new Error(configRes.error.message);
  const cfg = configRes.data || { rating_recency_weight: 2.5, rating_talent_weight: 0.4 };
  const fbsSet = new Set<string>(teamsData.map((t: any) => String(t.school)));
  const confByTeam = new Map<string, string>();
  for (const t of teamsData) if (t.school && t.conference) confByTeam.set(String(t.school), String(t.conference));

  console.log(`Loaded teams=${fbsSet.size}, games=${gamesData.length}, team_game_stats=${statsData.length}`);

  // 2/6 Fetch/cache CFBD lines (opening + closing) for 2022–2026 and transfer portal for 2026–2027
  console.log('2/6 Fetching CFBD opening/closing lines (2022–2026) and transfer portal (2026–2027)...');
  const gameMwMap = new Map<string, number>();
  const neutralByGameId = new Map<string, boolean>();
  const startDateById = new Map<string, number>();
  for (const g of gamesData) {
    if (g.cfbd_game_id != null) {
      neutralByGameId.set(String(g.cfbd_game_id), Boolean(g.neutral_site));
      if (g.start_date) {
        const ms = Date.parse(String(g.start_date));
        if (Number.isFinite(ms)) startDateById.set(String(g.cfbd_game_id), ms);
      }
    }
    const mw = Number(g.model_week ?? g.week);
    gameMwMap.set(`${g.season}|${String(g.season_type || 'regular').toLowerCase()}|${g.week}|${g.home_team}|${g.away_team}`.toLowerCase(), mw);
    gameMwMap.set(`${g.season}|any|${g.week}|${g.home_team}|${g.away_team}`.toLowerCase(), mw);
  }

  const vegasCloseMap = new Map<string, number>();
  const vegasOpenMap = new Map<string, number>();
  const vegasRows: Record<string, any>[] = [];
  for (const season of [2022, 2023, 2024, 2025, 2026]) {
    const lines = await loadOrFetchLines(season, cfbdKey);
    for (const l of lines) {
      const mw =
        gameMwMap.get(`${season}|${l.season_type}|${l.week}|${l.home_team}|${l.away_team}`.toLowerCase())
        ?? gameMwMap.get(`${season}|any|${l.week}|${l.home_team}|${l.away_team}`.toLowerCase())
        ?? l.week;
      const key = `${season}|${mw}|${l.home_team}|${l.away_team}`;
      if (l.spread !== null) vegasCloseMap.set(key, l.spread);
      if (l.opening_home_spread !== null) vegasOpenMap.set(key, l.opening_home_spread);
      vegasRows.push({
        season,
        week: l.week,
        model_week: mw,
        season_type: l.season_type,
        home_team: l.home_team,
        away_team: l.away_team,
        spread: l.spread ?? l.opening_home_spread ?? 0,
        opening_home_spread: l.opening_home_spread,
        source: l.provider || 'cfbd',
        updated_at: new Date().toISOString()
      });
    }
  }
  const dedupedVegas = dedupeBy(vegasRows, (r) => `${r.season}|${r.season_type}|${r.week}|${r.home_team}|${r.away_team}`);

  const portal26 = await loadOrFetchPortal(2026, cfbdKey);
  const portal27 = await loadOrFetchPortal(2027, cfbdKey);

  // Build combined stats array (2019–2021 cache + 2022–2026 live Supabase)
  const backfillStats: RawTeamGameStat[] = [];
  for (const s of [2019, 2020, 2021]) {
    for (const r of readJson(path.join(CFBD_DIR, `team-game-stats-${s}.json`))) {
      backfillStats.push({
        season: Number(r.season), week: Number(r.model_week ?? r.week), team: String(r.team), opponent: String(r.opponent),
        cfbd_game_id: r.cfbd_game_id, is_home: r.is_home, neutral_site: Boolean(r.neutral_site),
        ppa_off: numOrNull(r.ppa_off), ppa_def: numOrNull(r.ppa_def), success_off: numOrNull(r.success_off), success_def: numOrNull(r.success_def),
        pts_per_drive_off: numOrNull(r.pts_per_drive_off), pts_per_drive_def: numOrNull(r.pts_per_drive_def),
        rush_ppa_off: numOrNull(r.rush_ppa_off), rush_ppa_def: numOrNull(r.rush_ppa_def),
        pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def),
        rush_rate_off: numOrNull(r.rush_rate_off), pass_rate_off: numOrNull(r.pass_rate_off)
      });
    }
  }
  const sbStats: RawTeamGameStat[] = statsData.map((r: any) => ({
    season: Number(r.season), week: Number(r.model_week ?? r.week), team: String(r.team), opponent: String(r.opponent),
    cfbd_game_id: r.cfbd_game_id, is_home: r.is_home,
    neutral_site: r.cfbd_game_id != null ? (neutralByGameId.get(String(r.cfbd_game_id)) ?? false) : false,
    ppa_off: numOrNull(r.ppa_off), ppa_def: numOrNull(r.ppa_def), success_off: numOrNull(r.success_off), success_def: numOrNull(r.success_def),
    pts_per_drive_off: numOrNull(r.pts_per_drive_off), pts_per_drive_def: numOrNull(r.pts_per_drive_def),
    rush_ppa_off: numOrNull(r.rush_ppa_off), rush_ppa_def: numOrNull(r.rush_ppa_def),
    pass_ppa_off: numOrNull(r.pass_ppa_off), pass_ppa_def: numOrNull(r.pass_ppa_def),
    rush_rate_off: numOrNull(r.rush_rate_off), pass_rate_off: numOrNull(r.pass_rate_off)
  }));
  const allStats = [...backfillStats, ...sbStats];

  console.log('3/6 Computing coach_history, team_talent, historical_season_ridge, coach_vot_ratings...');
  const wikiRecords: any[] = readJson(WIKI_PATH);
  const wikiByST = new Map<string, any>();
  for (const r of wikiRecords) wikiByST.set(`${r.season}|${r.team}`, r);

  const coachHistoryRows: Record<string, any>[] = [];
  const talentRows: Record<string, any>[] = [];
  const assignmentsBySeason = new Map<number, CoachStaffAssignment[]>();
  const nowIso = new Date().toISOString();

  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]) {
    const cfbdHcs = parseCfbdHcMap(s, fbsSet);
    const asg: CoachStaffAssignment[] = [];
    for (const [team, info] of cfbdHcs.entries()) {
      const w = wikiByST.get(`${s}|${team}`);
      const ocNames = w?.ocNames || [];
      const ocIds = w?.ocIds || [];
      const dcNames = w?.dcNames || [];
      const dcIds = w?.dcIds || [];
      asg.push({ season: s, team, hcName: info.name, ocNames, dcNames, ocIds, dcIds });
      coachHistoryRows.push({
        season: s, team, hc_name: info.name, hc_id: w?.hcId ?? null,
        oc_names: ocNames, oc_ids: ocIds, dc_names: dcNames, dc_ids: dcIds,
        off_scheme: w?.offScheme ?? null, def_scheme: w?.defScheme ?? null,
        source: 'wiki+cfbd', updated_at: nowIso
      });
    }
    assignmentsBySeason.set(s, asg);
    const tMap = parseTalentMap(s);
    for (const [team, tal] of tMap.entries()) {
      talentRows.push({ season: s, team, talent: round4(tal), source: 'cfbd', updated_at: nowIso });
    }
  }

  const seasonContexts: Record<number, PlayerEngineSeasonContext> = {};
  const histRidgeRows: Record<string, any>[] = [];
  const allResiduals: CoachSeasonResidual[] = [];
  for (const s of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) {
    const { context, gameCounts } = buildSeasonContext(s, allStats, fbsSet);
    seasonContexts[s] = context;
    const talentMap = parseTalentMap(s);
    const perfs: TeamSeasonPerformance[] = [];
    for (const team of Object.keys(context.ridgeOffZ)) {
      const gm = gameCounts.get(team) || 0;
      histRidgeRows.push({
        season: s, team, games: gm,
        ridge_off_z: round4(context.ridgeOffZ[team]),
        ridge_def_z: round4(context.ridgeDefZ[team]),
        ridge_rush_off_z: round4(context.ridgeRushOffZ[team]),
        ridge_rush_def_z: round4(context.ridgeRushDefZ[team]),
        ridge_pass_off_z: round4(context.ridgePassOffZ?.[team] ?? 0),
        ridge_pass_def_z: round4(context.ridgePassDefZ[team]),
        updated_at: nowIso
      });
      perfs.push({ season: s, team, ridgeOffZ: context.ridgeOffZ[team], ridgeDefZ: context.ridgeDefZ[team], games: gm, talent: talentMap.get(team) ?? null });
    }
    allResiduals.push(...computeCoachSeasonResiduals(s, perfs, assignmentsBySeason.get(s) || [], { includeCoordinators: true }).residuals);
  }

  const votBySeason = new Map<number, Record<string, any>>();
  const votRows: Record<string, any>[] = [];
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const res = buildCombinedUnitCoachVot(s, assignmentsBySeason.get(s) || [], allResiduals, W_HC_OFF, W_HC_DEF, {
      lookbackSeasons: 4, recencyDecay: 0.7, covid2020Weight: 0.5, shrinkageGames: 24
    });
    votBySeason.set(s, res.combined);
    for (const st of assignmentsBySeason.get(s) || []) {
      const c = res.combined[st.team];
      const hc = res.hcByTeam[st.team];
      const oc = res.ocByTeam[st.team];
      const dc = res.dcByTeam[st.team];
      if (!c) continue;
      votRows.push({
        season: s, team: st.team, hc_name: st.hcName, oc_names: st.ocNames || [], dc_names: st.dcNames || [],
        hc_off_vot: round4(hc?.offVot ?? 0), hc_def_vot: round4(hc?.defVot ?? 0), hc_net_vot: round4(hc?.netVot ?? 0),
        oc_off_vot: round4(oc?.offVot ?? 0), dc_def_vot: round4(dc?.defVot ?? 0),
        off_coach_vot: round4(c.offVot), def_coach_vot: round4(c.defVot), games_used: round2(hc?.weightedGames ?? 0),
        updated_at: nowIso
      });
    }
  }

  console.log('4/6 Computing v4 weekly point-in-time player_ratings (2022–2026, all 9 pos, DB→CB/S, DL→EDGE/IDL)...');
  const allRecruits = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].flatMap((y) => readP3(`recruiting-${y}.json`));
  const allTeamStats = [2021, 2022, 2023, 2024, 2025].flatMap((y) => readP3(`team-season-stats-${y}.json`));
  const rostersBySeason: Record<number, V4RosterPlayer[]> = {};
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) rostersBySeason[y] = readP3(`roster-${y}.json`);
  const confBySeason: Record<number, any[]> = {};
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) confBySeason[y] = readP3(`teams-conf-${y}.json`);
  const weeklyBySeason: Record<number, V4WeeklyPlayerGame[]> = {};
  for (const y of [2021, 2022, 2023, 2024, 2025, 2026]) weeklyBySeason[y] = loadWeeklySeason(y);

  const engPreBySeason = new Map<number, V4PlayerEngineResult>();
  const engCurBySeason = new Map<number, V4PlayerEngineResult>();
  const offRetBySeason = new Map<number, Record<string, number>>();
  const defRetBySeason = new Map<number, Record<string, number>>();
  const unitPriorRows: Record<string, any>[] = [];
  const allPlayerRows: Record<string, any>[] = [];
  const playerRatingLookupBySeason = new Map<number, Map<string, number>>();
  const playerRatingLookupGlobal = new Map<string, number>();

  const offCoachVotMapBySeason = new Map<number, Record<string, number>>();
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const comb = votBySeason.get(s) || {};
    const m: Record<string, number> = {};
    for (const [team, v] of Object.entries(comb)) {
      if (v && Number.isFinite(Number(v.offVot))) m[team] = Number(v.offVot);
    }
    offCoachVotMapBySeason.set(s, m);
  }

  const qbCtxMode = process.argv.includes('--qb-ctx-mode') ? process.argv[process.argv.indexOf('--qb-ctx-mode') + 1] : 'smooth6';
  const getNumArg = (flag: string, def: number) => {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && process.argv[idx + 1] ? Number(process.argv[idx + 1]) : def;
  };
  const qbV47Enabled = !process.argv.includes('--no-qb-v47');
  const wrV48Enabled = !process.argv.includes('--no-wr-v48');
  const wrV48Opts = wrV48Enabled ? {
    enableWrV48: true,
    enableWrV48b: !process.argv.includes('--legacy-wr-v48'),
    enableWrV48c: !process.argv.includes('--legacy-wr-v48b'),
    wrV48cDbWeight: getNumArg('--wr-dbw', 0.00),
    wrV48cVolSwap: process.argv.includes('--wr-vol-swap'),
    wrV48KPrior: getNumArg('--wr-kprior', 40),
    wrV48BreakoutTaper: getNumArg('--wr-taper', 0.25),
    wrV48DiffSchoolDisc: getNumArg('--wr-disc', 0.45)
  } : { enableWrV48: false };
  const wrAlphaArg = wrV48Enabled ? getNumArg('--wr-alpha', 1.00) : 1.0;
  const teV49Enabled = !process.argv.includes('--no-te-v49');
  const teV49Opts = teV49Enabled ? {
    enableTeV49: true,
    teV49Ex20Weight: getNumArg('--te-exw', 0.00),
    teV49KPrior: getNumArg('--te-kprior', 45),
    teV49BreakoutTaper: getNumArg('--te-taper', 0.35)
  } : { enableTeV49: false };
  const teAlphaArg = teV49Enabled ? getNumArg('--te-alpha', 1.10) : 1.0;
  const depthV5Enabled = !process.argv.includes('--no-depth-v5');
  const depthV5Opts = depthV5Enabled ? {
    enableDepthV5: true,
    depthV5RecentW: getNumArg('--dv5-recentw', 0.25),
    depthV5DecayHorizon: getNumArg('--dv5-horizon', 4),
    depthV5WTalent: getNumArg('--dv5-wtalent', 0.25),
    depthV5IncBonus: getNumArg('--dv5-inc', 0.10),
    depthV5SameTierMult: getNumArg('--dv5-same', 0.85),
    depthV5UpTierMult: getNumArg('--dv5-up', 0.40)
  } : { enableDepthV5: false };
  const dedupeV51Enabled = !process.argv.includes('--no-dedupe-v51');
  const olV51Enabled = !process.argv.includes('--no-ol-v51');
  const olV51Opts = {
    enableDedupeV51: dedupeV51Enabled,
    enableOlV51: olV51Enabled,
    olV51EffMode: (process.argv.includes('--ol-eff') ? process.argv[process.argv.indexOf('--ol-eff') + 1] : 'v50') as 'v50' | 'balanced' | 'pass_plus',
    olV51RosterW: getNumArg('--ol-rw', 0.50)
  };
  const dlV52Enabled = !process.argv.includes('--no-dl-v52');
  const lbV53Enabled = !process.argv.includes('--no-lb-v53');
  const cbV54Enabled = !process.argv.includes('--no-cb-v54');
  const sV55Enabled = !process.argv.includes('--no-s-v55');
  const defV52Opts = {
    enableDlV52: dlV52Enabled,
    dlV52TeamDefW: getNumArg('--dl-tw', 0.40),
    dlV52KPrior: getNumArg('--dl-k', 36),
    enableLbV53: lbV53Enabled,
    lbV53TeamDefW: getNumArg('--lb-tw', 0.45),
    lbV53KPrior: getNumArg('--lb-k', 40),
    enableCbV54: cbV54Enabled,
    cbV54TeamDefW: getNumArg('--cb-tw', 0.50),
    cbV54KPrior: getNumArg('--cb-k', 34),
    cbV54DepthWeights: cbV54Enabled ? [0.36, 0.28, 0.20, 0.08, 0.08] : undefined,
    enableSV55: sV55Enabled,
    sV55TeamDefW: getNumArg('--s-tw', 0.50),
    sV55KPrior: getNumArg('--s-k', 36),
    defV52PbpMode: (process.argv.includes('--def-pbp') ? process.argv[process.argv.indexOf('--def-pbp') + 1] : 'weighted') as 'weighted' | 'drop'
  };
  const dlAlphaArg = dlV52Enabled ? getNumArg('--dl-alpha', 0.40) : 0.22;
  const lbAlphaArg = lbV53Enabled ? getNumArg('--lb-alpha', 0.45) : 0.22;
  const cbAlphaArg = cbV54Enabled ? getNumArg('--cb-alpha', 0.45) : 0.22;
  const sAlphaArg = sV55Enabled ? getNumArg('--s-alpha', 0.45) : 0.22;
  const qbV47Opts = qbV47Enabled ? {
    enableQbV47: true,
    qbV47DiffSchoolDisc: getNumArg('--qb-disc', 0.45),
    qbV47BreakoutTaper: getNumArg('--qb-taper', 0.25),
    qbV47KPrior: getNumArg('--qb-kprior', 100),
    qbV47RushWeight: getNumArg('--qb-rw', 0.30),
    qbV47RushCap: getNumArg('--qb-rcap', 0.42),
    qbV47PassWeights: {
      ppa: 0.30, succ: 0.18, ypa: 0.14,
      comp: Number((0.16 - getNumArg('--qb-td', 0.10)).toFixed(2)),
      ypg: 0.12, intAvoid: 0.10,
      passTd: getNumArg('--qb-td', 0.10)
    }
  } : { enableQbV47: false };
  const nonQbAlphaMode = process.argv.includes('--nonqb-alpha') ? process.argv[process.argv.indexOf('--nonqb-alpha') + 1] : 'v46c_085';
  const nonQbOppAdjAlpha = nonQbAlphaMode === 'v46c_085'
    ? { rb: 0.85, wr: wrAlphaArg, te: teAlphaArg, dl: dlAlphaArg, lb: lbAlphaArg, cb: cbAlphaArg, s: sAlphaArg }
    : nonQbAlphaMode === 'v46c_090'
      ? { rb: 0.90, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 }
    : nonQbAlphaMode === 'v46c_095'
      ? { rb: 0.95, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 }
    : nonQbAlphaMode === 'v46'
      ? { rb: 0.75, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 }
    : nonQbAlphaMode === 'v46b_075'
      ? { rb: 0.75, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 }
    : nonQbAlphaMode === 'v46_100'
      ? { rb: 1.00, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 }
    : nonQbAlphaMode === 'low'
      ? { rb: 0.75, wr: 0.75, te: 0.75, dl: 0.16, lb: 0.16, cb: 0.16, s: 0.16 }
      : nonQbAlphaMode === 'mild'
        ? { rb: 1.25, wr: 1.25, te: 1.25, dl: 0.30, lb: 0.30, cb: 0.30, s: 0.30 }
        : { rb: 1.0, wr: 1.0, te: 1.0, dl: 0.22, lb: 0.22, cb: 0.22, s: 0.22 };
  const buildFullSmooth4Context = (season: number, throughWeek: number, prevCtx?: PlayerEngineSeasonContext): PlayerEngineSeasonContext | undefined => {
    if (qbCtxMode === 'prev' && throughWeek < 99) return prevCtx;
    const wCur = throughWeek >= 99 ? 1.0
      : qbCtxMode === 'smooth6' ? clamp((throughWeek - 5) / 8, 0, 0.75)
      : qbCtxMode === 'smooth4' ? clamp((throughWeek - 3) / 7, 0, 1)
      : clamp(throughWeek / 6, 0, 1);
    if (wCur <= 0) return prevCtx;
    const sRows = sbStats.filter(r =>
      r.season === season &&
      fbsSet.has(r.team) &&
      fbsSet.has(r.opponent) &&
      (throughWeek >= 99 || r.week <= throughWeek)
    );
    if (sRows.length < 30) return prevCtx;
    const lam = qbCtxMode === 'smooth6' && throughWeek < 99 ? 6.0
      : qbCtxMode === 'smooth4' && throughWeek < 99 ? 4.0
      : BEST_LAMBDA;
    const fitSide = (field: 'ppa_off' | 'rush_ppa_off' | 'pass_ppa_off') => {
      const seen = new Set<string>();
      const obs: RidgeObservation[] = [];
      const tSet = new Set<string>();
      for (const r of sRows) {
        const val = r[field];
        if (val == null) continue;
        const k = r.cfbd_game_id != null
          ? `${r.cfbd_game_id}|${r.team}|${r.opponent}`
          : `${r.season}|${r.week}|${r.team}|${r.opponent}`;
        if (seen.has(k)) continue;
        seen.add(k);
        tSet.add(r.team); tSet.add(r.opponent);
        obs.push({
          offTeam: r.team, defTeam: r.opponent, value: Number(val),
          weight: 1, siteIndicator: r.neutral_site ? 0 : r.is_home === true ? 1 : r.is_home === false ? -1 : 0
        });
      }
      const ts = [...tSet].sort();
      if (obs.length < 20) return null;
      const fit = fitWeightedRidge(ts, obs, lam);
      const rawO = ts.map(t => fit.off[t]);
      const rawD = ts.map(t => fit.def[t]);
      const mO = rawO.reduce((a, b) => a + b, 0) / Math.max(1, rawO.length);
      const sdO = Math.sqrt(rawO.reduce((a, b) => a + (b - mO) ** 2, 0) / Math.max(1, rawO.length)) || 1;
      const mD = rawD.reduce((a, b) => a + b, 0) / Math.max(1, rawD.length);
      const sdD = Math.sqrt(rawD.reduce((a, b) => a + (b - mD) ** 2, 0) / Math.max(1, rawD.length)) || 1;
      const off: Record<string, number> = {};
      const def: Record<string, number> = {};
      for (const t of ts) {
        off[t] = (fit.off[t] - mO) / sdO;
        def[t] = -((fit.def[t] - mD) / sdD);
      }
      return { off, def };
    };
    const blendMap = (cur: Record<string, number> | undefined, prev: Record<string, number> | undefined) => {
      const out: Record<string, number> = {};
      const keys = new Set([...Object.keys(cur || {}), ...Object.keys(prev || {})]);
      for (const t of keys) {
        const c = cur?.[t];
        const p = prev?.[t] ?? 0;
        out[t] = c !== undefined ? wCur * c + (1 - wCur) * p : p;
      }
      return out;
    };
    const fO = fitSide('ppa_off');
    const fR = fitSide('rush_ppa_off');
    const fP = fitSide('pass_ppa_off');
    return {
      season,
      ridgeOffZ: blendMap(fO?.off, prevCtx?.ridgeOffZ),
      ridgeDefZ: blendMap(fO?.def, prevCtx?.ridgeDefZ),
      ridgeRushOffZ: blendMap(fR?.off, prevCtx?.ridgeRushOffZ),
      ridgeRushDefZ: blendMap(fR?.def, prevCtx?.ridgeRushDefZ),
      ridgePassOffZ: blendMap(fP?.off, prevCtx?.ridgePassOffZ),
      ridgePassDefZ: blendMap(fP?.def, prevCtx?.ridgePassDefZ),
      avgOppDefZ: {},
      advByTeam: new Map()
    };
  };
  const buildQbPassDefContext = (season: number, throughWeek: number, prevCtx?: PlayerEngineSeasonContext): PlayerEngineSeasonContext | undefined => {
    return buildFullSmooth4Context(season, throughWeek, prevCtx);
  };

  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const retRows = readP3(`returning-${s}.json`);
    const offCoachVotByTeam = offCoachVotMapBySeason.get(s);
    const v46cPreRef = (qbV47Enabled || wrV48Enabled) ? computePlayerRatingsThroughWeek({
      season: s, throughWeek: 0, roster: rostersBySeason[s], priorRosters: rostersBySeason,
      recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
      teamConferences: confBySeason, seasonContexts, returningProd: retRows, fbsTeams: fbsSet,
      offCoachVotByTeam, nonQbOppAdjAlpha: { ...nonQbOppAdjAlpha, wr: 1.0, te: 1.0 }, enableRbV45: true, enableRbV46: true, enableRbV46b: true, enableRbV46c: true, rbRelYpcMode: 'drop'
    }) : undefined;
    const engPre = computePlayerRatingsThroughWeek({
      season: s, throughWeek: 0, roster: rostersBySeason[s], priorRosters: rostersBySeason,
      recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
      teamConferences: confBySeason, seasonContexts, returningProd: retRows, fbsTeams: fbsSet,
      offCoachVotByTeam, nonQbOppAdjAlpha, enableRbV45: true, enableRbV46: true, enableRbV46b: true, enableRbV46c: true, rbRelYpcMode: 'drop',
      rbTeamPassOffOverride: v46cPreRef?.rbTeamPassOffByTeam,
      ...qbV47Opts,
      ...wrV48Opts,
      ...teV49Opts,
      ...depthV5Opts,
      ...olV51Opts,
      ...defV52Opts
    });
    engPreBySeason.set(s, engPre);

    const preMap = new Map<string, number>();
    for (const pl of engPre.depthChartPlayers) {
      preMap.set(`${pl.team}|${pl.position}|${normName(pl.playerName)}`, pl.rating);
    }

    const qbCurCtx = buildQbPassDefContext(s, 99, seasonContexts[s - 1]);
    // Compute v4.3 offTalentZ + overallRosterTalentZ reference so QB & all 7 other non-RB rooms have strict 0.00 drift
    const v43Ref = computePlayerRatingsThroughWeek({
      season: s, throughWeek: 99, roster: rostersBySeason[s], priorRosters: rostersBySeason,
      recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
      teamConferences: confBySeason, seasonContexts, returningProd: retRows,
      preseasonLookup: preMap, fbsTeams: fbsSet, offCoachVotByTeam, qbCurrentSeasonContext: qbCurCtx
    });
    const v46cCurRef = (qbV47Enabled || wrV48Enabled) ? computePlayerRatingsThroughWeek({
      season: s, throughWeek: 99, roster: rostersBySeason[s], priorRosters: rostersBySeason,
      recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
      teamConferences: confBySeason, seasonContexts, returningProd: retRows,
      preseasonLookup: preMap, fbsTeams: fbsSet, offCoachVotByTeam,
      qbCurrentSeasonContext: qbCurCtx,
      nonQbCurrentSeasonContext: qbCurCtx,
      nonQbOppAdjAlpha: { ...nonQbOppAdjAlpha, wr: 1.0, te: 1.0 },
      qbOffTalentOverride: v43Ref.qbOffTalentByTeam,
      qbOverallRosterTalentOverride: v43Ref.qbOverallRosterTalentByTeam,
      enableRbV45: true,
      enableRbV46: true,
      enableRbV46b: true,
      enableRbV46c: true,
      rbRelYpcMode: 'drop'
    }) : undefined;
    const engCur = computePlayerRatingsThroughWeek({
      season: s, throughWeek: 99, roster: rostersBySeason[s], priorRosters: rostersBySeason,
      recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
      teamConferences: confBySeason, seasonContexts, returningProd: retRows,
      preseasonLookup: preMap, fbsTeams: fbsSet, offCoachVotByTeam,
      qbCurrentSeasonContext: qbCurCtx,
      nonQbCurrentSeasonContext: qbCurCtx,
      nonQbOppAdjAlpha,
      qbOffTalentOverride: v43Ref.qbOffTalentByTeam,
      qbOverallRosterTalentOverride: v43Ref.qbOverallRosterTalentByTeam,
      rbTeamPassOffOverride: v46cCurRef?.rbTeamPassOffByTeam,
      enableRbV45: true,
      enableRbV46: true,
      enableRbV46b: true,
      enableRbV46c: true,
      rbRelYpcMode: 'drop',
      ...qbV47Opts,
      ...wrV48Opts,
      ...teV49Opts,
      ...depthV5Opts,
      ...olV51Opts,
      ...defV52Opts
    });
    engCurBySeason.set(s, engCur);

    for (const team of Object.keys(engCur.ratingsByTeam).sort()) {
      const p = engCur.ratingsByTeam[team];
      const u = engCur.unitRatingsByTeam[team];
      const compU = round2(((u.rushOff + u.passOff) / 2 + (u.rushDef + u.passDef) / 2) / 2);
      unitPriorRows.push({
        season: s, team, qb: p.QB, rb: p.RB, wr: p.WR, te: p.TE, ol: p.OL,
        dl: p.DL, lb: p.LB, cb: p.CB, s: p.S,
        rush_off_unit: u.rushOff, pass_off_unit: u.passOff, rush_def_unit: u.rushDef, pass_def_unit: u.passDef,
        composite_unit: compU, updated_at: nowIso
      });
    }

    const sLookup = new Map<string, number>();
    const seasonPlayers = engCur.depthChartPlayers.filter((pl) => fbsSet.has(pl.team));
    for (const pl of seasonPlayers) {
      allPlayerRows.push({
        season: pl.season,
        team: pl.team,
        player_name: pl.playerName,
        cfbd_id: pl.cfbdId,
        position: pl.position,
        sub_position: pl.subPosition,
        class_year: pl.classYear,
        rating: pl.rating,
        preseason_rating: pl.preseasonRating,
        weighted_vol: pl.weightedVol,
        prior_z: pl.priorZ,
        prod_z: pl.prodZ,
        is_transfer: pl.isTransfer,
        prev_team: pl.prevTeam,
        depth_rank: pl.depthRank,
        is_starter: pl.isStarter,
        conference: pl.conference || confByTeam.get(pl.team) || null,
        est_snaps_pg: pl.estSnapsPg,
        games_played: pl.gamesPlayed,
        injury_limited: pl.injuryLimited,
        updated_through_week: pl.updatedThroughWeek,
        updated_at: nowIso
      });
      const nameKey = normName(pl.playerName);
      sLookup.set(`${pl.team}|${nameKey}`, pl.rating);
      if (!sLookup.has(nameKey) || pl.rating > (sLookup.get(nameKey) ?? 0)) sLookup.set(nameKey, pl.rating);
      if (!playerRatingLookupGlobal.has(nameKey) || s === 2026) playerRatingLookupGlobal.set(nameKey, pl.rating);
    }
    playerRatingLookupBySeason.set(s, sLookup);
    const sTeams = new Set(seasonPlayers.filter(p => p.position === 'S').map(p => p.team));
    console.log(`  season ${s}: ${Object.keys(engCur.ratingsByTeam).length} teams, ${seasonPlayers.length} depth-chart players (S teams=${sTeams.size})`);

    const offMap: Record<string, number> = {};
    for (const rp of retRows) if (rp.team && rp.percent_ppa != null) offMap[rp.team] = clamp(Number(rp.percent_ppa), 0, 1);
    offRetBySeason.set(s, offMap);

    const prevDef = readP3(`player-def-full-${s - 1}.json`);
    const prevTot = new Map<string, number>(), prevById = new Map<string, number>();
    for (const d of prevDef) {
      const v = (d.tot || 0) + 2 * (d.tfl || 0) + 2 * (d.sacks || 0) + 2 * (d.pd || 0);
      prevTot.set(d.team, (prevTot.get(d.team) || 0) + v);
      if (d.cfbd_id) prevById.set(String(d.cfbd_id), v);
    }
    const retNum = new Map<string, number>();
    for (const p of rostersBySeason[s]) if (p.cfbd_id && prevById.has(String(p.cfbd_id))) retNum.set(p.team, (retNum.get(p.team) || 0) + prevById.get(String(p.cfbd_id))!);
    const defMap: Record<string, number> = {};
    for (const [t, den] of prevTot.entries()) defMap[t] = den > 0 ? clamp((retNum.get(t) || 0) / den, 0, 1) : 0.5;
    defRetBySeason.set(s, defMap);
  }
  const dedupedPlayerRows = dedupeBy(allPlayerRows, (r) => `${r.season}|${r.team}|${r.position}|${r.player_name}`);

  // Match transfer portal rows to player_ratings
  const mapPortalRows = (season: number, raw: any[]) => {
    const curLookup = playerRatingLookupBySeason.get(season);
    const prevLookup = playerRatingLookupBySeason.get(season - 1);
    const out: Record<string, any>[] = [];
    for (const p of raw) {
      const playerName = `${String(p.firstName || '').trim()} ${String(p.lastName || '').trim()}`.trim();
      if (!playerName) continue;
      const origin = p.origin ? String(p.origin).trim() : null;
      const dest = p.destination ? String(p.destination).trim() : null;
      const nk = normName(playerName);
      const matched =
        (dest ? curLookup?.get(`${dest}|${nk}`) : undefined)
        ?? curLookup?.get(nk)
        ?? (origin ? prevLookup?.get(`${origin}|${nk}`) : undefined)
        ?? prevLookup?.get(nk)
        ?? playerRatingLookupGlobal.get(nk)
        ?? null;
      out.push({
        season,
        player_name: playerName,
        position: p.position ? String(p.position).trim() : null,
        origin_team: origin,
        destination_team: dest,
        stars: numOrNull(p.stars) != null ? Math.round(Number(p.stars)) : null,
        rating: numOrNull(p.rating),
        eligibility: p.eligibility ? String(p.eligibility).trim() : null,
        transfer_date: p.transferDate ? String(p.transferDate) : null,
        player_rating: matched != null ? round2(matched) : null,
        updated_at: nowIso
      });
    }
    return out;
  };
  const portalRows26 = mapPortalRows(2026, portal26);
  const portalRows27 = mapPortalRows(2027, portal27);

  console.log('5/6 Computing ratings (2022–2026), backtest_games, backtest_summary, and 2026 predictions...');
  const ratingRows: Record<string, any>[] = [];
  const backtestRows: Record<string, any>[] = [];
  const predRows: Record<string, any>[] = [];
  const backtestEvalRecords: Array<{
    season: number; week: number; weekLabel: string; pickResult: string; marginError: number;
    predMargin: number; actualMargin: number; hasVegas: boolean; vegasDiff: number | null;
    absVegasDiff: number | null; vegasResult: string; vegasOpenResult: string; clvOutcome?: string | null; clvPts?: number | null;
  }> = [];

  for (const season of [2022, 2023, 2024, 2025, 2026]) {
    const sStats = sbStats.filter((r) => r.season <= season);
    const retRows = readP3(`returning-${season}.json`);
    const engCur = engCurBySeason.get(season)!;
    const votMap = votBySeason.get(season)!;
    const offRetMap = offRetBySeason.get(season)!;
    const defRetMap = defRetBySeason.get(season)!;

    const seasonGamesAll = gamesData
      .filter((g: any) => Number(g.season) === season && g.home_points != null && g.away_points != null)
      .map((g: any) => ({ ...g, mw: Number(g.model_week ?? g.week), ts: g.cfbd_game_id != null ? (startDateById.get(String(g.cfbd_game_id)) ?? null) : null }))
      .sort((a: any, b: any) => a.mw - b.mw || ((a.ts ?? 0) - (b.ts ?? 0)) || (Number(a.id) - Number(b.id)));

    const weeks = [...new Set(sStats.filter((r) => r.season === season).map((r) => r.week))].filter(Number.isFinite).sort((a, b) => a - b);
    const rMaps = new Map<number, Map<string, Rating>>();
    const engByWk = new Map<number, V4PlayerEngineResult>();
    let prevWeekRatings: Map<string, Rating> | null = null;
    let finalRatings: Rating[] = [];

    for (const wk of weeks) {
      // STRICT POINT-IN-TIME: player/unit ratings updated strictly through wk - 1!
      const throughWk = Math.max(0, wk - 1);
      const qbWkCtx = throughWk === 0 ? undefined : buildQbPassDefContext(season, throughWk, seasonContexts[season - 1]);
      const wkNonQbCtx = process.argv.includes('--nonqb-prev-inseason') ? seasonContexts[season - 1] : qbWkCtx;
      const engWk = throughWk === 0
        ? engPreBySeason.get(season)!
        : computePlayerRatingsThroughWeek({
            season, throughWeek: throughWk, roster: rostersBySeason[season], priorRosters: rostersBySeason,
            recruits: allRecruits, weeklyBySeason, teamSeasonStats: allTeamStats,
            teamConferences: confBySeason, seasonContexts, returningProd: retRows, fbsTeams: fbsSet,
            offCoachVotByTeam: offCoachVotMapBySeason.get(season),
            qbCurrentSeasonContext: qbWkCtx,
            nonQbCurrentSeasonContext: wkNonQbCtx,
            nonQbOppAdjAlpha,
            enableRbV45: true,
            enableRbV46: true,
            enableRbV46b: true,
            enableRbV46c: true,
            rbRelYpcMode: 'drop',
            ...qbV47Opts,
            ...wrV48Opts,
            ...teV49Opts,
            ...depthV5Opts,
            ...olV51Opts,
            ...defV52Opts
          });
      engByWk.set(wk, engWk);

      const avail = sStats.filter((r) => r.season < season || (r.season === season && r.week < wk));
      const ratings = calculateTeamRatings(avail, {}, {
        season, recencyWeight: Number(cfg.rating_recency_weight), iterations: 20,
        talentWeight: Number(cfg.rating_talent_weight), requireTalent: false, rosterPlayers: [],
        historicalPositionTalentWeight: 0.30, preseasonPositionTalentWeight: 0.70, talentRampWeeks: 6,
        ratingEvaluationWeek: wk, coachInfluence: { offenseBoost: 0, defenseBoost: 0, developmentBoost: 0 },
        coaches: [], useRidge: true, ridgeLambda: BEST_LAMBDA,
        coachVot: votMap, coachVotScale: { offScale: VOT_K, defScale: VOT_K, netScale: VOT_K },
        positionRatingsOverride: engWk.ratingsByTeam, unitTalentOverride: engWk.unitRatingsByTeam
      });
      if (ratings.length) {
        const mp = new Map(ratings.map((rt) => [rt.team, rt]));
        rMaps.set(wk, mp);
        if (wk === weeks[weeks.length - 1]) finalRatings = ratings;
        if (wk === weeks[weeks.length - 2]) prevWeekRatings = mp;
      }
    }

    const finalAvail = sStats.filter((r) => r.season <= season);
    const endRatings = calculateTeamRatings(finalAvail, {}, {
      season, recencyWeight: Number(cfg.rating_recency_weight), iterations: 20,
      talentWeight: Number(cfg.rating_talent_weight), requireTalent: false, rosterPlayers: [],
      historicalPositionTalentWeight: 0.30, preseasonPositionTalentWeight: 0.70, talentRampWeeks: 6,
      ratingEvaluationWeek: Math.max(...weeks, 15) + 1,
      coachInfluence: { offenseBoost: 0, defenseBoost: 0, developmentBoost: 0 },
      coaches: [], useRidge: true, ridgeLambda: BEST_LAMBDA,
      coachVot: votMap, coachVotScale: { offScale: VOT_K, defScale: VOT_K, netScale: VOT_K },
      positionRatingsOverride: engCur.ratingsByTeam, unitTalentOverride: engCur.unitRatingsByTeam
    }).filter((r) => fbsSet.has(r.team)).sort((a, b) => b.composite - a.composite);
    const prevEndMap = prevWeekRatings ?? new Map(finalRatings.map((r) => [r.team, r]));
    for (const r of endRatings) {
      const p = engCur.ratingsByTeam[r.team];
      const pr = prevEndMap.get(r.team);
      const dispComp = toDisplayTeamRating(r.rawComposite ?? r.composite, 'composite');
      const dispOff = toDisplayTeamRating(r.rawOffRating ?? r.offRating, 'offDef');
      const dispDef = toDisplayTeamRating(r.rawDefRating ?? r.defRating, 'offDef');
      const dispRO = toDisplayTeamRating(r.rawRushOff ?? r.rushOff, 'sub');
      const dispPO = toDisplayTeamRating(r.rawPassOff ?? r.passOff, 'sub');
      const dispRD = toDisplayTeamRating(r.rawRushDef ?? r.rushDef, 'sub');
      const dispPD = toDisplayTeamRating(r.rawPassDef ?? r.passDef, 'sub');
      const prevComp = pr ? toDisplayTeamRating(pr.rawComposite ?? pr.composite, 'composite') : dispComp;
      const prevOff = pr ? toDisplayTeamRating(pr.rawOffRating ?? pr.offRating, 'offDef') : dispOff;
      const prevDef = pr ? toDisplayTeamRating(pr.rawDefRating ?? pr.defRating, 'offDef') : dispDef;
      ratingRows.push({
        season, team: r.team, off_rating: dispOff, def_rating: dispDef, composite: dispComp, games: r.games,
        rush_off_rating: dispRO, pass_off_rating: dispPO, rush_def_rating: dispRD, pass_def_rating: dispPD,
        qb_rating: p?.QB ?? 75, rb_rating: p?.RB ?? 75, wr_rating: p?.WR ?? 75, te_rating: p?.TE ?? 75, ol_rating: p?.OL ?? 75,
        dl_rating: p?.DL ?? 75, lb_rating: p?.LB ?? 75, cb_rating: p?.CB ?? 75, s_rating: p?.S ?? 75, k_rating: 75, p_rating: 75,
        source_sheet: 'v4-weekly-zero-on3', source: 'v4-weekly-zero-on3',
        off_rating_delta: pr ? round2(dispOff - prevOff) : 0,
        def_rating_delta: pr ? round2(dispDef - prevDef) : 0,
        composite_delta: pr ? round2(dispComp - prevComp) : 0,
        pass_rate: round4(r.passRate ?? 0.5),
        synced_at: nowIso
      });
    }

    const gamesPlayed = new Map<string, number>();
    const lastGameTs = new Map<string, number>();
    const lastGameWk = new Map<string, number>();
    const seen = new Set<string>();

    for (const wk of weeks) {
      const wkGames = seasonGamesAll.filter((g: any) => g.mw === wk);
      const rm = rMaps.get(wk);
      const eng = engByWk.get(wk) ?? engPreBySeason.get(season)!;
      for (const g of wkGames) {
        const ht = String(g.home_team), at = String(g.away_team);
        if (!fbsSet.has(ht) || !fbsSet.has(at)) continue;
        const key = `${season}|${wk}|${ht}|${at}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const home = rm?.get(ht), away = rm?.get(at);
        if (!home || !away) continue;

        const neutralSite = Boolean(g.neutral_site);
        const adv = calculateMatchupAdvantages(home, away);
        const hU = eng.unitRatingsByTeam[ht], aU = eng.unitRatingsByTeam[at];
        const hP = eng.ratingsByTeam[ht], aP = eng.ratingsByTeam[at];
        const hV = votMap[ht], aV = votMap[at];
        const hGP = gamesPlayed.get(ht) || 0, aGP = gamesPlayed.get(at) || 0;
        let hRest = 7, aRest = 7;
        if (wk > 1) {
          if (g.ts != null && lastGameTs.has(ht)) hRest = Math.round((g.ts - lastGameTs.get(ht)!) / 86400000);
          else if (lastGameWk.has(ht)) hRest = (wk - lastGameWk.get(ht)!) * 7;
          if (g.ts != null && lastGameTs.has(at)) aRest = Math.round((g.ts - lastGameTs.get(at)!) / 86400000);
          else if (lastGameWk.has(at)) aRest = (wk - lastGameWk.get(at)!) * 7;
        }
        const feats = buildMlFeaturesFromRatings({
          home, away, neutralSite, week: wk,
          passAdv: adv.passAdv, rushAdv: adv.rushAdv, overallAdv: adv.overallAdv,
          unitPassOffDiff: (hU?.passOff ?? 75) - (aU?.passOff ?? 75),
          unitRushOffDiff: (hU?.rushOff ?? 75) - (aU?.rushOff ?? 75),
          unitPassDefDiff: (hU?.passDef ?? 75) - (aU?.passDef ?? 75),
          unitRushDefDiff: (hU?.rushDef ?? 75) - (aU?.rushDef ?? 75),
          unitCompositeDiff: (((hU?.passOff ?? 75) + (hU?.rushOff ?? 75)) / 2 + ((hU?.passDef ?? 75) + (hU?.rushDef ?? 75)) / 2) / 2
            - (((aU?.passOff ?? 75) + (aU?.rushOff ?? 75)) / 2 + ((aU?.passDef ?? 75) + (aU?.rushDef ?? 75)) / 2) / 2,
          qbDiff: (hP?.QB ?? 75) - (aP?.QB ?? 75), olDiff: (hP?.OL ?? 75) - (aP?.OL ?? 75),
          dlDiff: (hP?.DL ?? 75) - (aP?.DL ?? 75), wrDiff: (hP?.WR ?? 75) - (aP?.WR ?? 75),
          cbDiff: (hP?.CB ?? 75) - (aP?.CB ?? 75), lbDiff: (hP?.LB ?? 75) - (aP?.LB ?? 75),
          offRetDiff: (offRetMap[ht] ?? 0.5) - (offRetMap[at] ?? 0.5),
          defRetDiff: (defRetMap[ht] ?? 0.5) - (defRetMap[at] ?? 0.5),
          hcNetVotDiff: (hV?.netVot ?? 0) - (aV?.netVot ?? 0),
          offCoachVotDiff: (hV?.offVot ?? 0) - (aV?.offVot ?? 0),
          defCoachVotDiff: (hV?.defVot ?? 0) - (aV?.defVot ?? 0),
          gamesPlayedDiff: hGP - aGP,
          serviceAcademyDiff: (isServiceAcademy(ht) ? 1 : 0) - (isServiceAcademy(at) ? 1 : 0),
          restDaysDiff: wk <= 1 ? 0 : clamp(hRest - aRest, -10, 10)
        });
        const ml = predictMlGame(feats);
        const dispMargin = roundToHalf(ml.mlHomeMarginRaw);
        const favTeam = dispMargin >= 0 ? ht : at;
        const predMarginAbs = Math.abs(dispMargin);
        const modelSpreadText = formatModelSpread(favTeam, predMarginAbs);
        const homePts = Number(g.home_points), awayPts = Number(g.away_points);
        const actualMargin = homePts - awayPts;
        const actualWinner = actualMargin > 0 ? ht : actualMargin < 0 ? at : 'TIE';
        const actualWinMargin = Math.abs(actualMargin);
        const marginErr = round2(Math.abs(ml.mlHomeMarginRaw - actualMargin));
        const pickResult = actualMargin === 0 ? 'PUSH' : ((ml.mlHomeMarginRaw > 0) === (actualMargin > 0) ? 'CORRECT' : 'WRONG');
        const vSpread = vegasCloseMap.get(key) ?? null;
        const vOpen = vegasOpenMap.get(key) ?? null;
        const vSpreadText = vSpread !== null ? `${ht} ${formatSignedSpread(vSpread)}` : null;
        const modelVegasDiff = vSpread !== null ? round2((-ml.mlHomeMarginRaw) - vSpread) : null;
        const vGrade = vSpread !== null ? gradeModelVsVegas(ht, at, vSpread, -ml.mlHomeMarginRaw, actualMargin) : { pick: '', result: '', atsMargin: null };
        const vOpenGrade = vOpen !== null ? gradeModelVsVegas(ht, at, vOpen, -ml.mlHomeMarginRaw, actualMargin) : { pick: '', result: '', atsMargin: null };
        const weekLabel = String(g.season_type || 'regular').toLowerCase() === 'postseason' ? 'Bowl/Post' : `Week ${wk}`;

        backtestRows.push({
          season, week: wk, home_team: ht, away_team: at,
          vegas_spread: vSpreadText, opening_home_spread: vOpen,
          model_spread: modelSpreadText, model_vegas_diff: modelVegasDiff,
          model_vegas_pick: vGrade.pick || null, model_vegas_result: vGrade.result || null,
          model_vegas_ats_margin: vGrade.atsMargin,
          home_pts: homePts, away_pts: awayPts, home_margin: actualMargin,
          actual_result: `${actualWinner} by ${actualWinMargin}`,
          home_composite: round2(home.composite), away_composite: round2(away.composite),
          home_off: round2(home.offRating), home_def: round2(home.defRating),
          home_rush_off: round2(home.rushOff), home_rush_def: round2(home.rushDef),
          home_pass_off: round2(home.passOff), home_pass_def: round2(home.passDef),
          away_off: round2(away.offRating), away_def: round2(away.defRating),
          away_rush_off: round2(away.rushOff), away_rush_def: round2(away.rushDef),
          away_pass_off: round2(away.passOff), away_pass_def: round2(away.passDef),
          predicted_favorite: favTeam, predicted_margin: predMarginAbs,
          model_home_margin: round4(ml.mlHomeMarginRaw), actual_winner: actualWinner,
          actual_win_margin: actualWinMargin, margin_error: marginErr,
          error_bucket: errorBucket(marginErr), pick_result: pickResult,
          home_games_used: home.games, away_games_used: away.games,
          week_label: weekLabel, ml_home_margin: round4(ml.mlHomeMarginRaw),
          ml_win_prob_home: round4(ml.mlWinProbHome), synced_at: nowIso
        });
        const clvObj = vOpen != null && vSpread != null ? computeGameClv(vOpen, vSpread, ml.mlHomeMarginRaw) : null;
        backtestEvalRecords.push({
          season, week: wk, weekLabel, pickResult, marginError: marginErr,
          predMargin: ml.mlHomeMarginRaw, actualMargin,
          hasVegas: vSpread !== null, vegasDiff: modelVegasDiff,
          absVegasDiff: modelVegasDiff !== null ? Math.abs(modelVegasDiff) : null,
          vegasResult: vGrade.result || '',
          vegasOpenResult: vOpenGrade.result || '',
          clvOutcome: clvObj?.outcome ?? null,
          clvPts: clvObj?.clvPoints ?? null
        });
        if (season === 2026) {
          predRows.push({
            season, week: wk, home_team: ht, away_team: at,
            model_spread: modelSpreadText, model_home_margin: round4(ml.mlHomeMarginRaw),
            predicted_favorite: favTeam, predicted_margin: predMarginAbs,
            pass_adv: round2(adv.passAdv), rush_adv: round2(adv.rushAdv),
            overall_adv: round2(adv.overallAdv), composite_adv: round2(adv.compositeAdv),
            vegas_spread: vSpreadText, opening_home_spread: vOpen,
            model_vegas_diff: modelVegasDiff, model_vegas_pick: vGrade.pick || null,
            ml_home_margin: round4(ml.mlHomeMarginRaw), ml_win_prob_home: round4(ml.mlWinProbHome),
            updated_at: nowIso
          });
        }
      }
      for (const g of wkGames) {
        const ht = String(g.home_team), at = String(g.away_team);
        gamesPlayed.set(ht, (gamesPlayed.get(ht) || 0) + 1);
        gamesPlayed.set(at, (gamesPlayed.get(at) || 0) + 1);
        lastGameWk.set(ht, wk); lastGameWk.set(at, wk);
        if (g.ts != null) { lastGameTs.set(ht, g.ts); lastGameTs.set(at, g.ts); }
      }
    }
  }

  // Summary rows
  const summaryRows: Record<string, any>[] = [];
  const summarize = (seasonLabel: string, weekLabel: string, list: typeof backtestEvalRecords) => {
    const n = list.length;
    const correct = list.filter((r) => r.pickResult === 'CORRECT').length;
    const wrong = list.filter((r) => r.pickResult === 'WRONG').length;
    const errs = list.map((r) => r.marginError);
    const w3 = errs.filter((e) => e <= 3).length, w7 = errs.filter((e) => e <= 7).length, w10 = errs.filter((e) => e <= 10).length;
    const vList = list.filter((r) => r.hasVegas);
    const vW = vList.filter((r) => r.vegasResult === 'WIN').length;
    const vL = vList.filter((r) => r.vegasResult === 'LOSS').length;
    const vP = vList.filter((r) => r.vegasResult === 'PUSH').length;
    const vDec = vW + vL;
    summaryRows.push({
      season: seasonLabel, week: weekLabel, games: n, picks_correct: correct, picks_wrong: wrong,
      pick_pct: (correct + wrong) ? round2(correct / (correct + wrong) * 100) : null,
      avg_margin_error: errs.length ? round2(mean(errs)) : null, median_margin_error: median(errs),
      within_3: w3, within_3_pct: n ? round2(w3 / n * 100) : null,
      within_7: w7, within_7_pct: n ? round2(w7 / n * 100) : null,
      within_10: w10, within_10_pct: n ? round2(w10 / n * 100) : null,
      avg_predicted_margin: n ? round2(mean(list.map((r) => Math.abs(r.predMargin)))) : null,
      avg_actual_margin: n ? round2(mean(list.map((r) => Math.abs(r.actualMargin)))) : null,
      vegas_games: vList.length,
      avg_model_vegas_diff: vList.length ? round2(mean(vList.map((r) => r.vegasDiff ?? 0))) : null,
      avg_abs_model_vegas_diff: vList.length ? round2(mean(vList.map((r) => r.absVegasDiff ?? 0))) : null,
      vegas_edge_plays: vDec + vP, vegas_edge_wins: vW, vegas_edge_losses: vL, vegas_edge_pushes: vP,
      vegas_edge_win_pct: vDec ? round2(vW / vDec * 100) : null, synced_at: nowIso
    });
  };
  for (const s of [2022, 2023, 2024, 2025, 2026]) {
    const sg = backtestEvalRecords.filter((r) => r.season === s);
    for (const wl of [...new Set(sg.map((r) => r.weekLabel))]) summarize(String(s), wl, sg.filter((r) => r.weekLabel === wl));
    summarize(String(s), 'TOTAL', sg);
  }
  summarize('ALL', 'TOTAL', backtestEvalRecords);

  // Parity report
  const reportSlice = (lbl: string, list: typeof backtestEvalRecords) => {
    const c = list.filter((r) => r.pickResult === 'CORRECT').length;
    const w = list.filter((r) => r.pickResult === 'WRONG').length;
    const mae = mean(list.map((r) => r.marginError));
    const vList = list.filter((r) => r.hasVegas);
    const vW = vList.filter((r) => r.vegasResult === 'WIN').length, vL = vList.filter((r) => r.vegasResult === 'LOSS').length, vP = vList.filter((r) => r.vegasResult === 'PUSH').length;
    const oW = list.filter((r) => r.vegasOpenResult === 'WIN').length, oL = list.filter((r) => r.vegasOpenResult === 'LOSS').length, oP = list.filter((r) => r.vegasOpenResult === 'PUSH').length;
    console.log(`${lbl.padEnd(28)} | n=${String(list.length).padStart(4)} pick=${(c / (c + w) * 100).toFixed(2)}% mae=${mae.toFixed(2)} atsClose=${vW}-${vL}-${vP} (${(vW / Math.max(1, vW + vL) * 100).toFixed(2)}%) atsOpen=${oW}-${oL}-${oP} (${(oW / Math.max(1, oW + oL) * 100).toFixed(2)}%)`);
    return mae;
  };
  console.log(`\n=== GATE 2 PARITY CHECK (qbV47=${qbV47Enabled ? `ON kP=${qbV47Opts.qbV47KPrior}` : 'OFF'} wrV48=${wrV48Enabled ? `ON v48b=${wrV48Opts.enableWrV48b} wa=${wrAlphaArg} kP=${wrV48Opts.wrV48KPrior} tap=${wrV48Opts.wrV48BreakoutTaper}` : 'OFF'}) ===`);
  reportSlice('2022–2025 Weekly v4', backtestEvalRecords.filter((r) => r.season <= 2025));
  reportSlice('2026 OOS Weekly v4', backtestEvalRecords.filter((r) => r.season === 2026));
  reportSlice('2026 OOS Wks 1–4', backtestEvalRecords.filter((r) => r.season === 2026 && r.week <= 4));
  const clv26 = backtestEvalRecords.filter(r => r.season === 2026 && r.clvOutcome && r.clvOutcome !== 'PUSH');
  const clvBeats = clv26.filter(r => r.clvOutcome === 'BEAT').length;
  const clvAvg = clv26.length ? clv26.reduce((s, r) => s + (r.clvPts ?? 0), 0) / clv26.length : 0;
  console.log(`2026 OOS CLV (${qbCtxMode})         | n=${clv26.length} beat=${((100 * clvBeats) / Math.max(1, clv26.length)).toFixed(1)}% avg=${clvAvg >= 0 ? '+' : ''}${clvAvg.toFixed(2)} pts`);
  console.log('Locked Phase 6 ref: 2022–2025 MAE=12.72 (LOSO 12.85) | 2026 Full MAE=12.28 | 2026 W1–4 MAE=11.75');

  if (dryRun) {
    console.log('\n--dry-run enabled: skipping Supabase uploads.');
    return;
  }

  console.log('\n6/6 Uploading all tables to Supabase via SUPABASE_SERVICE_ROLE_KEY...');
  const counts: Record<string, number> = {};

  counts.coach_history = await batchUpsert(sb, 'coach_history', dedupeBy(coachHistoryRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  coach_history: ${counts.coach_history}`);

  counts.team_talent = await batchUpsert(sb, 'team_talent', dedupeBy(talentRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  team_talent: ${counts.team_talent}`);

  counts.historical_season_ridge = await batchUpsert(sb, 'historical_season_ridge', dedupeBy(histRidgeRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  historical_season_ridge: ${counts.historical_season_ridge}`);

  counts.vegas_lines = await batchUpsert(sb, 'vegas_lines', dedupedVegas, 'season,season_type,week,home_team,away_team');
  console.log(`  vegas_lines: ${counts.vegas_lines} (with opening=${dedupedVegas.filter(r => r.opening_home_spread !== null).length})`);

  counts.coach_vot_ratings = await batchUpsert(sb, 'coach_vot_ratings', dedupeBy(votRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  coach_vot_ratings: ${counts.coach_vot_ratings}`);

  counts.team_unit_priors = await batchUpsert(sb, 'team_unit_priors', dedupeBy(unitPriorRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  team_unit_priors: ${counts.team_unit_priors}`);

  // Replace player_ratings cleanly per season (2022–2026) so stale rows don't linger
  const { error: delPrErr } = await sb.from('player_ratings').delete().gte('season', 2022).lte('season', 2026);
  if (delPrErr) throw new Error(`delete player_ratings: ${delPrErr.message}`);
  counts.player_ratings = await batchUpsert(sb, 'player_ratings', dedupedPlayerRows, 'season,team,position,player_name', 500);
  console.log(`  player_ratings: ${counts.player_ratings}`);

  // Replace transfer_portal cleanly for 2026 & 2027
  const { error: delTpErr } = await sb.from('transfer_portal').delete().in('season', [2026, 2027]);
  if (delTpErr) throw new Error(`delete transfer_portal: ${delTpErr.message}`);
  counts.transfer_portal = await batchInsert(sb, 'transfer_portal', [...portalRows26, ...portalRows27], 500);
  console.log(`  transfer_portal: ${counts.transfer_portal} (2026=${portalRows26.length}, 2027=${portalRows27.length})`);

  counts.ratings = await batchUpsert(sb, 'ratings', dedupeBy(ratingRows, r => `${r.season}|${r.team}`), 'season,team');
  console.log(`  ratings: ${counts.ratings}`);

  counts.backtest_games = await batchUpsert(sb, 'backtest_games', dedupeBy(backtestRows, r => `${r.season}|${r.week}|${r.home_team}|${r.away_team}`), 'season,week,home_team,away_team', 350);
  console.log(`  backtest_games: ${counts.backtest_games}`);

  const { error: delBsErr } = await sb.from('backtest_summary').delete().neq('season', '__none__');
  if (delBsErr) throw new Error(`delete backtest_summary: ${delBsErr.message}`);
  counts.backtest_summary = await batchInsert(sb, 'backtest_summary', summaryRows, 250);
  console.log(`  backtest_summary: ${counts.backtest_summary}`);

  counts.predictions = await batchUpsert(sb, 'predictions', dedupeBy(predRows, r => `${r.season}|${r.week}|${r.home_team}|${r.away_team}`), 'season,week,home_team,away_team', 300);
  console.log(`  predictions: ${counts.predictions}`);

  // Ensure active model_configs stays aligned
  await sb.from('model_configs').update({ is_active: false, updated_at: nowIso }).eq('is_active', true).neq('name', 'v2-antisym-elasticnet-zero-on3');
  await sb.from('model_configs').upsert([{
    name: 'v2-antisym-elasticnet-zero-on3',
    pass_weight: 0.40, rush_weight: 0.20, overall_weight: 0.20, composite_weight: 0.20,
    points_per_rating: 1.50, home_field: round4(ML_MODEL_METADATA.learnedHfaPts),
    margin_shrink: 1.00, max_margin: 99.0, is_active: true,
    coach_offense_boost: 2.0, coach_defense_boost: 2.0, coach_development_boost: 2.0,
    rating_recency_weight: 2.5, rating_talent_weight: 0.40,
    rating_historical_position_weight: 0.30, rating_preseason_position_weight: 0.70,
    rating_talent_ramp_weeks: 6, updated_at: nowIso
  }], { onConflict: 'name' });

  console.log('\nDONE! Upload counts:', JSON.stringify(counts, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
