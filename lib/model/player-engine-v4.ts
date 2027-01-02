/**
 * Phase 7 — v4 Weekly Point-in-Time Player Engine.
 *
 * Strictly leak-free:
 *   - `throughWeek = 0`  -> preseason_rating (uses ONLY seasons <= S - 1 + season S roster/recruiting)
 *   - `throughWeek = W-1` -> entering Week W (uses ONLY <= S - 1 + season S regular weeks <= W - 1)
 *   - `throughWeek = 99` -> current_rating (season S regular + postseason complete)
 *
 * Architectural upgrades over v3.6:
 *   1. Self-generated snaps/game (`est_snaps_pg`) + `cameoGuard` depth chart ordering
 *   2. CFBD `DB` -> `CB`/`S` split (all 138 teams get populated `S` depth charts) + `DL` -> `EDGE`/`IDL`
 *   3. Injury protection (all rates divide by `GP`, never team games; `injury_limited` flag)
 *   4. Starter-pool standardization + strict unproven ceiling (0-snap freshmen cap 76–80) + `55–99` scale
 *   5. Upgraded position formulas (WR YPG/TD/explosive/return bonus; Def Stops + PBP EPA; no free QB team boost)
 *   6. Team-unit rollups (`unitRatingsByTeam`) separately standardized at mean=75, std=6.0 for `ml-predict.ts`
 */

import { isServiceAcademy } from './coach-vot';
import {
  DEPTH_CHART_CAPS,
  ENGINE_DEPTH_WEIGHTS,
  ON3_EMPIRICAL_POS_STD,
  STARTER_SLOTS,
  type EnginePositionGroup,
  type EnginePositionRatings,
  type EngineRecruitRecord,
  type EngineReturningProd,
  type EngineRosterPlayer,
  type EngineTeamConf,
  type EngineTeamSeasonStats,
  type EngineUnitRatings,
  type PlayerEngineSeasonContext
} from './player-engine';

export type V4WeeklyPlayerGame = {
  season: number;
  week: number;
  season_type: 'regular' | 'postseason';
  game_id: number;
  team: string;
  opponent: string;
  cfbd_id: string | null;
  name: string;
  // v4.3: optional QB-only FCS game weighting (passed as 1.0 for non-QB positions)
  pass_comp: number;
  pass_att: number;
  pass_yds: number;
  pass_td: number;
  pass_int: number;
  rush_car: number;
  rush_yds: number;
  rush_td: number;
  rec: number;
  rec_yds: number;
  rec_td: number;
  pr_yds: number;
  pr_td: number;
  kr_yds: number;
  kr_td: number;
  def_tot: number;
  def_solo: number;
  def_sacks: number;
  def_tfl: number;
  def_pd: number;
  def_hur: number;
  def_int: number;
  def_td: number;
  ppa_all: number | null;
  ppa_pass: number | null;
  ppa_rush: number | null;
  ngt_pass_plays: number;
  ngt_pass_succ: number;
  ngt_rush_plays: number;
  ngt_rush_succ: number;
  pbp_targets: number;
  pbp_expl_rec_20: number;
  pbp_expl_rush_10: number;
  pbp_expl_rush_20: number;
  pbp_money_conv: number;
  pbp_sacks_taken: number;
  pbp_off_epa_ngt: number;
  pbp_off_plays_ngt: number;
  pbp_def_inv: number;
  pbp_def_stops: number;
  pbp_def_run_stops: number;
  pbp_def_epa: number;
  pbp_money_stops: number;
  pbp_money_pressures: number;
  pbp_pbu: number;
  pbp_int: number;
  pos_hint: string | null;
};

export type V4RosterPlayer = EngineRosterPlayer & {
  height?: number | null;
  weight?: number | null;
};

export type V4PlayerDepthRecord = {
  season: number;
  team: string;
  playerName: string;
  cfbdId: string | null;
  position: EnginePositionGroup;
  subPosition: 'EDGE' | 'IDL' | null;
  classYear: number | null;
  rating: number;
  preseasonRating: number | null;
  weightedVol: number;
  priorZ: number;
  prodZ: number | null;
  isTransfer: boolean;
  prevTeam: string | null;
  depthRank: number;
  isStarter: boolean;
  conference: string | null;
  estSnapsPg: number;
  gamesPlayed: number;
  injuryLimited: boolean;
  updatedThroughWeek: number;
  // v4.1 / v4.2 / v4.3 QB diagnostic fields (optional, populated for QB audit)
  passBaseZ?: number;
  rushBonusZ?: number;
  youthAdjZ?: number;
  offCoachVotZ?: number;
  supportingCastZ?: number;
  avgOppRosterTalentZ?: number;
  relativeCastZ?: number;
  absCastTaper?: number;
  qbQualityGate?: number;
  supportAdjZ?: number;
  olReliefZ?: number;
  curPassAtt?: number;
  priorPassAtt?: number;
  /** v4.5: optional RB diagnostic fields (populated for RB audit) */
  effWorkloadGp?: number;
  rbRushBaseZ?: number;
  rbExplRateZ?: number;
  rbExplPgZ?: number;
  rbWorkValBonusZ?: number;
  rbRecBonusZ?: number;
  rbRetBonusZ?: number;
  rbYouthAdjZ?: number;
  rbOwnRunCastZ?: number;
  rbRelRunCastZ?: number;
  rbQualityGate?: number;
  rbSupportAdjZ?: number;
  curRushCar?: number;
  curRec?: number;
  priorRushCar?: number;
  /** v4.8: optional WR diagnostic fields (populated for WR audit) */
  wrProdBaseZ?: number;
  wrApBonusZ?: number;
  wrYouthAdjZ?: number;
  wrWorkValBonusZ?: number;
  wrOppDbTalentZ?: number;
  wrOwnCastZ?: number;
  wrRelCastZ?: number;
  wrQualityGate?: number;
  wrSupportAdjZ?: number;
  priorRec?: number;
  wrTaperDir?: 'up' | 'down' | 'none';
  wrDiffSchoolDisc?: number;
  /** v4.9: optional TE diagnostic fields (populated for TE audit) */
  teProdBaseZ?: number;
  teRushBonusZ?: number;
  teYouthAdjZ?: number;
  teOwnCastZ?: number;
  teRelCastZ?: number;
  teQualityGate?: number;
  teSupportAdjZ?: number;
  teDiffSchoolDisc?: number;
  teTaperDir?: 'up' | 'down' | 'none';
};

export type V4PlayerEngineInputs = {
  season: number;
  throughWeek: number;
  roster: V4RosterPlayer[];
  priorRosters?: Record<number, V4RosterPlayer[]>;
  recruits: EngineRecruitRecord[];
  /** Weekly game rows keyed by season (2021..2026). Strictly filtered to <= S-1 and (S && week <= throughWeek). */
  weeklyBySeason: Record<number, V4WeeklyPlayerGame[]>;
  teamSeasonStats?: EngineTeamSeasonStats[];
  teamConferences?: Record<number, EngineTeamConf[]>;
  seasonContexts: Record<number, PlayerEngineSeasonContext>;
  returningProd?: EngineReturningProd[];
  /** Optional preseason ratings map keyed by `team|pos|normName` to populate `preseasonRating`. */
  preseasonLookup?: Map<string, number>;
  /** Optional current-season (point-in-time through throughWeek) Ridge off/def overrides for live scoring. */
  currentSeasonContext?: PlayerEngineSeasonContext;
  /** Optional FBS team filter. */
  fbsTeams?: Set<string>;
  /** v4.1: tunable QB opponent-defense adjustment multiplier (default 0.30). */
  qbOppAdjAlpha?: number;
  /** v4.3: weight applied to FCS games in QB accumulation (default 0.20; sweep 0.0 vs 0.20). */
  fcsGameWeight?: number;
  /** v4.3: strictly point-in-time offensive coaching VOT keyed by team (from <= S-1 residuals). */
  offCoachVotByTeam?: Record<string, number>;
  /** v4.3: strictly point-in-time current-season Ridge context used ONLY for QB opponent adjustment (leaves non-QB untouched). */
  qbCurrentSeasonContext?: PlayerEngineSeasonContext;
  /** v4.4: strictly point-in-time smooth4 current-season Ridge context for non-QB opponent & unit adjustment (leaves QB & OL untouched). */
  nonQbCurrentSeasonContext?: PlayerEngineSeasonContext;
  /** v4.4: optional tunable opponent-adjustment weights for non-QB positions (calibrated on 2022–2025 only). */
  nonQbOppAdjAlpha?: {
    rb?: number;
    wr?: number;
    te?: number;
    dl?: number;
    lb?: number;
    cb?: number;
    s?: number;
  };
  /** v4.4: optional precomputed v4.3 offTalentZ map so QB supporting cast has exact 0.00 drift from v4.3. */
  qbOffTalentOverride?: Record<string, number>;
  /** v4.5: optional precomputed overallRosterTalentZ map so QB relativeCastZ has exact 0.00 drift when RB priors change. */
  qbOverallRosterTalentOverride?: Record<string, number>;
  /** v4.5: enable v4.5 RB True-Talent Overhaul (false strictly for legacy ref pass). */
  enableRbV45?: boolean;
  /** v4.6: enable v4.6 RB committee, stacked-box & decay refinement. */
  enableRbV46?: boolean;
  /** v4.6: rbOnlyRelYpc mode ('drop' default or 'floor0'; swept strictly on 2022–2025). */
  rbRelYpcMode?: 'drop' | 'floor0';
  /** v4.6b: enable total-value workhorse balance, tighter LTD_GP, multi-year rec stickiness, actual passOff Ridge cast. */
  enableRbV46b?: boolean;
  /** v4.6c: enable decoupled workhorse bonus, breakaway 20+ weighting, retained receiving floor, and opp-weighted RB efficiency. */
  enableRbV46c?: boolean;
  /** v4.7: enable QB transfer-breakout, walk-on reset, fractional workload GP, volume ramp, & dual-threat calibration. */
  enableQbV47?: boolean;
  /** v4.7: former-school attempt-weight discount for prior QB passing seasons (default 0.48). */
  qbV47DiffSchoolDisc?: number;
  /** v4.7: max decayed prior attempt weight as multiple of curFbsPassAtt once curFbsPassAtt >= 300 (default 0.40). */
  qbV47BreakoutTaper?: number;
  /** v4.7: dual-threat rushing bonus weight & ceiling (default w=0.30, cap=0.42). */
  qbV47RushWeight?: number;
  qbV47RushCap?: number;
  /** v4.7: optional QB pure passing base weights override (must sum to 1.0). */
  qbV47PassWeights?: { ppa: number; succ: number; ypa: number; comp: number; ypg: number; intAvoid: number; passTd: number };
  /** v4.7: optional prior-shrinkage constant for QB passBaseZ (default 165; swept strictly on 2022-2025). */
  qbV47KPrior?: number;
  /** v4.7: optional frozen v4.6c teamPassOffZ map so RB ownRunCastZ shows 0.000000 drift when QB priors/ratings change. */
  rbTeamPassOffOverride?: Record<string, number>;
  /** v4.8: enable WR true-talent overhaul (apBonus cap, tempered shareMix, transfer decay, closed LTD_GP, ownWrCastZ). */
  enableWrV48?: boolean;
  /** v4.8: WR prior-shrinkage constant (default 50; swept strictly on 2022–2025). */
  wrV48KPrior?: number;
  /** v4.8: max decayed prior volume as multiple of curWrVol once curFbsRec >= 45 (default 0.35). */
  wrV48BreakoutTaper?: number;
  /** v4.8: former-school volume discount for prior WR seasons (default 0.45). */
  wrV48DiffSchoolDisc?: number;
  /** v4.8b: remove circular negative elite-cast tax (floor wrSupportAdjZ >= 0) & make breakoutTaper upward-only. */
  enableWrV48b?: boolean;
  /** v4.8c: WR workhorse-volume bonus, drop YPR/explRate, CB+S secondary scaling, P4-to-P4 continuity, two-stage walk-on reset, +0.16z breakout credit. */
  enableWrV48c?: boolean;
  /** v4.8c: weight of preseason-anchored CB+S secondary talent inside wrOppDefZ (default 0.35; swept 0.25..0.45 on 2022–2025). */
  wrV48cDbWeight?: number;
  /** v4.8c-lite: optional light 0.06->0.09 volPg / 0.09->0.06 shrunkYpr swap (kept ONLY if 2022-25 wrUnit>=0.6229). */
  wrV48cVolSwap?: boolean;
  /** v4.9: enable TE true-talent overhaul (clamped bPri, two-stage walk-on reset, rush bonus, closed LTD_GP, P4 continuity, ownTeCastZ). */
  enableTeV49?: boolean;
  /** v4.9: TE prior-shrinkage constant (default 40; swept 30..45 on 2022–2025). */
  teV49KPrior?: number;
  /** v4.9: TE upward-only breakout taper (default 0.25; swept 0.25..0.35 on 2022–2025). */
  teV49BreakoutTaper?: number;
  /** v4.9: TE expl20Pg weight (default 0.04; swept 0.00 vs 0.04 on 2022–2025). */
  teV49Ex20Weight?: number;
  /** v4.9: optional TE depth weights override for 2022–2025 unit correlation sweep. */
  teV49DepthWeights?: [number, number, number];
  /** v5.0: enable two-mode zero-leakage depth-chart overhaul (raw pre-filter workload + tier-adjusted preseason sorter + OL transfer credit). */
  enableDepthV5?: boolean;
  /** v5.0: weight on recent-3 team-games workload rate for 1 <= throughWeek < 99 (default 0.00; always 0.00 at throughWeek >= 99). */
  depthV5RecentW?: number;
  /** v5.0: teamGames horizon over which preseason depthScore decays linearly to 0 (default 4). */
  depthV5DecayHorizon?: number;
  /** v5.0: talent (playerZ) weight inside preseason depthScore (default 0.35). */
  depthV5WTalent?: number;
  /** v5.0: incumbent returning starter bonus inside preseason depthScore (default 0.10). */
  depthV5IncBonus?: number;
  /** v5.0: same-tier transfer workload multiplier inside preseason depthScore (default 0.85). */
  depthV5SameTierMult?: number;
  /** v5.0: G5/FCS -> P4 upward transfer workload multiplier inside preseason depthScore (default 0.50). */
  depthV5UpTierMult?: number;
  /** v5.1 (Phase 15): deduplicate same-team/season scrape-artifact rows & strip ESPN/source tokens at ingestion. */
  enableDedupeV51?: boolean;
  /** v5.1 (Phase 15): OL true-talent overhaul (clamped bPri/olPrior, asymmetric tierShift, walk-on reset, pass+stuff+sack line eff). */
  enableOlV51?: boolean;
  /** v5.1: OL unit efficiency formula mode (default 'balanced' = 0.35R+0.25P+0.20L+0.20Sk). */
  olV51EffMode?: 'v50' | 'balanced' | 'pass_plus';
  /** v5.1: OL roster vs team-line-eff blend weight inside ratingsByTeam.OL (default 0.50). */
  olV51RosterW?: number;
  /** v5.1: optional OL depth weights override. */
  olV51DepthWeights?: number[];
  /** v5.2 (Phase 16): DL true-talent overhaul (drops dead pbp_def_run_stops, havoc-first EDGE/IDL, clamps, LTD_GP, P4 continuity). */
  enableDlV52?: boolean;
  dlV52TeamDefW?: number;
  dlV52KPrior?: number;
  dlV52DepthWeights?: number[];
  /** v5.3 (Phase 17): LB true-talent overhaul (solves bad-defense tackle-sponge bias, havoc+EPA+money_stops, clamps, LTD_GP). */
  enableLbV53?: boolean;
  lbV53TeamDefW?: number;
  lbV53KPrior?: number;
  lbV53DepthWeights?: number[];
  /** v5.4 (Phase 18): CB true-talent overhaul (solves shutdown-corner low-tackle paradox, drops neg pbp_pbu, clamps, LTD_GP). */
  enableCbV54?: boolean;
  cbV54TeamDefW?: number;
  cbV54KPrior?: number;
  cbV54DepthWeights?: number[];
  /** v5.5 (Phase 19): S true-talent overhaul (coverage playmaking + run-support havoc, drops pbp_pbu & run_stops, clamps, LTD_GP). */
  enableSV55?: boolean;
  sV55TeamDefW?: number;
  sV55KPrior?: number;
  sV55DepthWeights?: number[];
  /** v5.2-5.5: optional defensive DB split tweak or PBP blend scale for diagnostic sweeps (default 1.0). */
  defV52PbpMode?: 'weighted' | 'drop';
};

export type V4PlayerEngineResult = {
  season: number;
  throughWeek: number;
  ratingsByTeam: Record<string, EnginePositionRatings>;
  unitRatingsByTeam: Record<string, EngineUnitRatings>;
  depthChartPlayers: V4PlayerDepthRecord[];
  allPlayersByTeamPos: Map<string, Partial<Record<EnginePositionGroup, V4PlayerDepthRecord[]>>>;
  /** v4.4: exported per-team offTalentZ used in Step 7b (for exact 0.00 QB drift when non-QB context changes). */
  qbOffTalentByTeam?: Record<string, number>;
  /** v4.5: exported per-team overallRosterTalentZ used in Step 7b (for exact 0.00 QB drift when RB priors change). */
  qbOverallRosterTalentByTeam?: Record<string, number>;
  /** v4.7: exported per-team teamPassOffZ used in RB ownRunCastZ (for exact 0.000000 non-QB drift). */
  rbTeamPassOffByTeam?: Record<string, number>;
};

const ALL_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'CB', 'S'];
const SKILL_GROUPS: EnginePositionGroup[] = ['QB', 'RB', 'WR', 'TE'];
const DEF_GROUPS: EnginePositionGroup[] = ['DL', 'LB', 'CB', 'S'];

const STARTER_SNAPS_THRESHOLD: Record<EnginePositionGroup, number> = {
  QB: 18,
  RB: 9,
  WR: 4.5,
  TE: 2.5,
  OL: 0,
  DL: 4.5,
  LB: 6.5,
  CB: 4.0,
  S: 5.0
};

const MIN_QUALIFYING_VOL: Record<EnginePositionGroup, number> = {
  QB: 100,
  RB: 60,
  WR: 30,
  TE: 18,
  OL: 0,
  DL: 22,
  LB: 30,
  CB: 18,
  S: 22
};

const PRIOR_SHRINK_K: Record<EnginePositionGroup, number> = {
  QB: 165,
  RB: 95,
  WR: 60,
  TE: 45,
  OL: 0,
  DL: 36,
  LB: 40,
  CB: 34,
  S: 36
};

const RECENCY_BY_LAG: Record<number, number> = { 0: 1.0, 1: 0.72, 2: 0.36, 3: 0.16 };
const WR_RECENCY_BY_LAG_V48: Record<number, number> = { 0: 1.0, 1: 0.55, 2: 0.25, 3: 0.10 };
const QB_RECENCY_BY_LAG: Record<number, number> = { 0: 1.0, 1: 0.60, 2: 0.30, 3: 0.12 };
const RB_RECENCY_BY_LAG: Record<number, number> = { 0: 1.0, 1: 0.60, 2: 0.30, 3: 0.12 };
const RB_RECENCY_BY_LAG_V46: Record<number, number> = { 0: 1.0, 1: 0.45, 2: 0.15, 3: 0.05 };
const UNRANKED_PRIOR_Z = -0.80;
const RECRUIT_SCALE = 0.55;
const FCS_CONF_RIDGE_Z = -1.20;
const UNIT_RATING_MEAN = 75;
const UNIT_RATING_STD = 6.0;

// 55–99 football display curve anchored on qualifying starter pool (smooth separation above 90)
const DISPLAY_MEAN = 79.0;
const DISPLAY_STD = 5.4;

function zToDisplayRating(z: number): number {
  const linear = DISPLAY_MEAN + z * DISPLAY_STD;
  if (linear <= 91) return round2(clamp(linear, 55, 99));
  // Smooth soft ceiling from 91 -> 98.9 so elite players separate instead of tying at 99.0
  const excess = linear - 91;
  const compressed = 91 + 7.9 * Math.tanh(excess / 8.5);
  return round2(clamp(compressed, 55, 98.9));
}

const SCRAPE_ARTIFACT_RE = /\b(espn|247sports|247|rivals|on3|tbd|ncaa)\b/gi;
const LEADING_SUFFIX_RE = /^(jr\.?|sr\.?|iii|ii|iv|v)\s+(.+)$/i;

function cleanPlayerDisplayName(name: unknown): string {
  let s = String(name || '').replace(SCRAPE_ARTIFACT_RE, ' ').replace(/\s+/g, ' ').trim();
  const leadMatch = s.match(LEADING_SUFFIX_RE);
  if (leadMatch) {
    const rawSuf = leadMatch[1];
    const normSuf = /^(iii|ii|iv|v)$/i.test(rawSuf) ? rawSuf.toUpperCase() : rawSuf.replace(/\.$/, '') + '.';
    const body = leadMatch[2].trim();
    if (body.includes(' ')) s = `${body} ${normSuf}`;
  }
  return s.replace(/\s+/g, ' ').trim();
}

function normName(name: unknown): string {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(SCRAPE_ARTIFACT_RE, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dedupeRosterRows(rows: V4RosterPlayer[]): { roster: V4RosterPlayer[]; idAliases: Map<string, string>; mergedCount: number; samples: string[] } {
  const groups = new Map<string, V4RosterPlayer[]>();
  const passthrough: V4RosterPlayer[] = [];
  for (const p of rows) {
    const nk = normName(p.name);
    if (!nk || !p.team) {
      passthrough.push(p);
      continue;
    }
    const k = `${p.team}|${nk}`;
    let g = groups.get(k);
    if (!g) { g = []; groups.set(k, g); }
    g.push(p);
  }
  const out: V4RosterPlayer[] = [...passthrough];
  const idAliases = new Map<string, string>();
  let mergedCount = 0;
  const samples: string[] = [];

  const scoreCandidate = (p: V4RosterPlayer): number => {
    let sc = 0;
    if (p.position && String(p.position).trim()) sc += 100;
    if (p.recruit_ids && p.recruit_ids.length) sc += 25;
    if (p.year != null && p.year > 0) sc += 10;
    if (p.weight != null && p.weight > 0) sc += 10;
    if (p.home_state && String(p.home_state).trim()) sc += 5;
    const rawName = String(p.name || '');
    if (!SCRAPE_ARTIFACT_RE.test(rawName)) sc += 5;
    SCRAPE_ARTIFACT_RE.lastIndex = 0;
    if (!LEADING_SUFFIX_RE.test(rawName)) sc += 3;
    const idNum = Number(p.cfbd_id);
    // Prefer older/real lower numeric ESPN athlete IDs over newly generated stub duplicates
    if (Number.isFinite(idNum) && idNum > 0) sc += Math.max(0, 10 - idNum / 1_000_000);
    return sc;
  };

  for (const list of groups.values()) {
    if (list.length === 1) {
      const p = list[0];
      const cleaned = cleanPlayerDisplayName(p.name);
      if (cleaned && cleaned !== p.name) {
        if (samples.length < 20) samples.push(`clean "${p.name}" -> "${cleaned}" (${p.team})`);
        out.push({ ...p, name: cleaned });
      } else {
        out.push(p);
      }
      continue;
    }
    const sorted = list.slice().sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
    const best = sorted[0];
    const cleanBest = cleanPlayerDisplayName(best.name) || best.name;
    const mergedRecIds = new Set<string>(best.recruit_ids || []);
    let pos = best.position || '';
    let yr = best.year;
    let wt = best.weight;
    let ht = best.height;
    let hs = best.home_state;
    let cid = best.cfbd_id;

    for (let i = 1; i < sorted.length; i++) {
      const dup = sorted[i];
      mergedCount++;
      if (!pos && dup.position) pos = dup.position;
      if (yr == null && dup.year != null) yr = dup.year;
      if (wt == null && dup.weight != null) wt = dup.weight;
      if (ht == null && dup.height != null) ht = dup.height;
      if (!hs && dup.home_state) hs = dup.home_state;
      for (const rid of dup.recruit_ids || []) mergedRecIds.add(String(rid));
      if (dup.cfbd_id && dup.cfbd_id !== '0') {
        if (!cid || cid === '0') cid = dup.cfbd_id;
        else if (dup.cfbd_id !== cid) idAliases.set(`${best.team}|${dup.cfbd_id}`, cid);
      }
      if (samples.length < 20) samples.push(`merge "${dup.name}"(${dup.cfbd_id}) -> "${cleanBest}"(${cid}) [${best.team}]`);
    }
    out.push({
      ...best,
      name: cleanBest,
      cfbd_id: cid,
      position: pos,
      year: yr,
      weight: wt,
      height: ht,
      home_state: hs,
      recruit_ids: [...mergedRecIds]
    });
  }
  return { roster: out, idAliases, mergedCount, samples };
}

function normState(s: unknown): string {
  return String(s || '').trim().toUpperCase();
}

function stableHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const mean = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
const stdDev = (arr: number[]) => {
  if (arr.length < 2) return 1;
  const m = mean(arr);
  return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length) || 1;
};
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

type AggSeasonPlayer = {
  season: number;
  team: string;
  cfbd_id: string | null;
  name: string;
  gp: number;
  gameIds: Set<number>;
  opponents: string[];
  // v4.3: optional QB-only FCS game weighting (passed as 1.0 for non-QB positions)
  pass_comp: number;
  pass_att: number;
  pass_yds: number;
  pass_td: number;
  pass_int: number;
  rush_car: number;
  rush_yds: number;
  rush_td: number;
  rec: number;
  rec_yds: number;
  rec_td: number;
  pr_yds: number;
  pr_td: number;
  kr_yds: number;
  kr_td: number;
  def_tot: number;
  def_solo: number;
  def_sacks: number;
  def_tfl: number;
  def_pd: number;
  def_hur: number;
  def_int: number;
  def_td: number;
  ppa_pass_sum: number;
  ppa_pass_w: number;
  ppa_rush_sum: number;
  ppa_rush_w: number;
  ppa_all_sum: number;
  ppa_all_w: number;
  ngt_pass_plays: number;
  ngt_pass_succ: number;
  ngt_rush_plays: number;
  ngt_rush_succ: number;
  pbp_targets: number;
  pbp_expl_rec_20: number;
  pbp_expl_rush_10: number;
  pbp_expl_rush_20: number;
  pbp_money_conv: number;
  pbp_sacks_taken: number;
  pbp_off_epa_ngt: number;
  pbp_off_plays_ngt: number;
  pbp_def_inv: number;
  pbp_def_stops: number;
  pbp_def_run_stops: number;
  pbp_def_epa: number;
  pbp_money_stops: number;
  pbp_money_pressures: number;
  pbp_pbu: number;
  pbp_int: number;
  pos_hint: string | null;
};

function makeAgg(season: number, team: string, cfbd_id: string | null, name: string): AggSeasonPlayer {
  return {
    season, team, cfbd_id, name, gp: 0, gameIds: new Set(), opponents: [],
    pass_comp: 0, pass_att: 0, pass_yds: 0, pass_td: 0, pass_int: 0,
    rush_car: 0, rush_yds: 0, rush_td: 0,
    rec: 0, rec_yds: 0, rec_td: 0,
    pr_yds: 0, pr_td: 0, kr_yds: 0, kr_td: 0,
    def_tot: 0, def_solo: 0, def_sacks: 0, def_tfl: 0, def_pd: 0, def_hur: 0, def_int: 0, def_td: 0,
    ppa_pass_sum: 0, ppa_pass_w: 0, ppa_rush_sum: 0, ppa_rush_w: 0, ppa_all_sum: 0, ppa_all_w: 0,
    ngt_pass_plays: 0, ngt_pass_succ: 0, ngt_rush_plays: 0, ngt_rush_succ: 0,
    pbp_targets: 0, pbp_expl_rec_20: 0, pbp_expl_rush_10: 0, pbp_expl_rush_20: 0,
    pbp_money_conv: 0, pbp_sacks_taken: 0,
    pbp_off_epa_ngt: 0, pbp_off_plays_ngt: 0,
    pbp_def_inv: 0, pbp_def_stops: 0, pbp_def_run_stops: 0, pbp_def_epa: 0,
    pbp_money_stops: 0, pbp_money_pressures: 0, pbp_pbu: 0, pbp_int: 0,
    pos_hint: null
  };
}

function addWeeklyRow(agg: AggSeasonPlayer, r: V4WeeklyPlayerGame, gameWeight = 1.0, useV44SkillGuard = true) {
  const w = gameWeight;
  const hasActivity =
    r.pass_att > 0 || r.rush_car > 0 || r.rec > 0 || r.pbp_targets > 0 ||
    r.pr_yds !== 0 || r.kr_yds !== 0 ||
    r.def_tot > 0 || r.def_sacks > 0 || r.def_tfl > 0 || r.def_pd > 0 ||
    r.def_hur > 0 || r.def_int > 0 || r.pbp_def_inv > 0;
  if (hasActivity && !agg.gameIds.has(r.game_id)) {
    agg.gameIds.add(r.game_id);
    agg.gp = agg.gameIds.size;
    if (r.opponent) agg.opponents.push(r.opponent);
  }
  if (w <= 0) return;
  agg.pass_comp += r.pass_comp * w;
  agg.pass_att += r.pass_att * w;
  agg.pass_yds += r.pass_yds * w;
  agg.pass_td += r.pass_td * w;
  agg.pass_int += r.pass_int * w;
  agg.rush_car += r.rush_car * w;
  agg.rush_yds += r.rush_yds * w;
  agg.rush_td += r.rush_td * w;
  agg.rec += r.rec * w;
  agg.rec_yds += r.rec_yds * w;
  agg.rec_td += r.rec_td * w;
  agg.pr_yds += r.pr_yds * w;
  agg.pr_td += r.pr_td * w;
  agg.kr_yds += r.kr_yds * w;
  agg.kr_td += r.kr_td * w;
  agg.def_tot += r.def_tot * w;
  agg.def_solo += r.def_solo * w;
  agg.def_sacks += r.def_sacks * w;
  agg.def_tfl += r.def_tfl * w;
  agg.def_pd += r.def_pd * w;
  agg.def_hur += r.def_hur * w;
  agg.def_int += r.def_int * w;
  agg.def_td += r.def_td * w;
  // v4.1: Guard against corrupted CFBD /ppa/players/games rows (e.g. Van Buren w2 ppaP=5.419 on ngtP=1)
  if (r.pass_att > 0) {
    const pbpEpaPg = r.pbp_off_plays_ngt >= Math.max(5, 0.35 * r.pass_att)
      ? clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8)
      : null;
    const ppaValid = r.ppa_pass != null && Math.abs(r.ppa_pass) <= 2.2 &&
      (r.ngt_pass_plays === 0 || r.ngt_pass_plays >= 0.35 * r.pass_att);
    if (ppaValid) {
      agg.ppa_pass_sum += r.ppa_pass! * r.pass_att * w;
      agg.ppa_pass_w += r.pass_att * w;
    } else if (pbpEpaPg !== null) {
      agg.ppa_pass_sum += pbpEpaPg * r.pass_att * w;
      agg.ppa_pass_w += r.pass_att * w;
    }
  }
  const rushW = r.rush_car > 0 ? r.rush_car * w : 0;
  // v4.4: Corrupted-PPA guard for non-QB rushing (r.pass_att === 0 keeps QB bit-for-bit identical to v4.3!)
  if (r.ppa_rush != null && rushW > 0 && Math.abs(r.ppa_rush) <= 2.5) {
    const rushPpaOk = !useV44SkillGuard || r.pass_att > 0 || r.ngt_rush_plays === 0 || r.ngt_rush_plays >= 0.35 * r.rush_car;
    if (rushPpaOk) {
      agg.ppa_rush_sum += r.ppa_rush * rushW;
      agg.ppa_rush_w += rushW;
    } else if (r.pbp_off_plays_ngt >= Math.max(3, 0.35 * r.rush_car)) {
      agg.ppa_rush_sum += clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8) * rushW;
      agg.ppa_rush_w += rushW;
    }
  } else if (useV44SkillGuard && r.pass_att === 0 && rushW > 0 && r.pbp_off_plays_ngt >= Math.max(3, 0.35 * r.rush_car)) {
    agg.ppa_rush_sum += clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8) * rushW;
    agg.ppa_rush_w += rushW;
  }
  // v4.4: Corrupted-PPA guard for skill receiving/scrimmage ppa_all (QB never reads ppa_all)
  const allW = (r.pass_att + r.rush_car + r.rec * 1.5) * w;
  if (allW > 0) {
    const skillVol = r.rush_car + r.rec;
    const ngtSkill = r.ngt_rush_plays + r.ngt_pass_plays;
    const allOk = r.ppa_all != null && Math.abs(r.ppa_all) <= 2.5 &&
      (!useV44SkillGuard || r.pass_att > 0 || skillVol < 4 || ngtSkill === 0 || ngtSkill >= 0.30 * skillVol || r.rec >= 1);
    const pbpSkillFallback = useV44SkillGuard && r.pass_att === 0 && r.pbp_off_plays_ngt >= Math.max(2, 0.35 * Math.max(1, skillVol))
      ? clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8)
      : null;
    if (allOk) {
      agg.ppa_all_sum += r.ppa_all! * allW;
      agg.ppa_all_w += allW;
    } else if (pbpSkillFallback !== null) {
      agg.ppa_all_sum += pbpSkillFallback * allW;
      agg.ppa_all_w += allW;
    }
  }
  agg.ngt_pass_plays += r.ngt_pass_plays * w;
  agg.ngt_pass_succ += r.ngt_pass_succ * w;
  agg.ngt_rush_plays += r.ngt_rush_plays * w;
  agg.ngt_rush_succ += r.ngt_rush_succ * w;
  agg.pbp_targets += r.pbp_targets * w;
  agg.pbp_expl_rec_20 += r.pbp_expl_rec_20 * w;
  agg.pbp_expl_rush_10 += r.pbp_expl_rush_10 * w;
  agg.pbp_expl_rush_20 += r.pbp_expl_rush_20 * w;
  agg.pbp_money_conv += r.pbp_money_conv * w;
  agg.pbp_sacks_taken += r.pbp_sacks_taken * w;
  agg.pbp_off_epa_ngt += r.pbp_off_epa_ngt * w;
  agg.pbp_off_plays_ngt += r.pbp_off_plays_ngt * w;
  agg.pbp_def_inv += r.pbp_def_inv * w;
  agg.pbp_def_stops += r.pbp_def_stops * w;
  agg.pbp_def_run_stops += r.pbp_def_run_stops * w;
  agg.pbp_def_epa += r.pbp_def_epa * w;
  agg.pbp_money_stops += r.pbp_money_stops * w;
  agg.pbp_money_pressures += r.pbp_money_pressures * w;
  agg.pbp_pbu += r.pbp_pbu * w;
  agg.pbp_int += r.pbp_int * w;
  if (r.pos_hint && !agg.pos_hint) agg.pos_hint = r.pos_hint;
}

function classifyBasePos(
  rawPos: string | null | undefined,
  recruitPos: string | null | undefined,
  weight: number | null | undefined,
  defPd: number,
  defTot: number,
  name: string
): EnginePositionGroup | null {
  const v = String(rawPos || '').toUpperCase().trim();
  if (v === 'QB') return 'QB';
  if (['RB', 'HB', 'FB'].includes(v)) return 'RB';
  if (v === 'WR') return 'WR';
  if (v === 'TE') return 'TE';
  if (['OL', 'OT', 'IOL', 'OG', 'C', 'G'].includes(v)) return 'OL';
  if (['DL', 'EDGE', 'DE', 'DT', 'NT', 'NG'].includes(v)) return 'DL';
  if (['LB', 'ILB', 'OLB', 'MLB'].includes(v)) return 'LB';
  if (v === 'CB') return 'CB';
  if (['S', 'SAF', 'SS', 'FS'].includes(v)) return 'S';
  if (v === 'DB') {
    const rp = String(recruitPos || '').toUpperCase().trim();
    if (['S', 'SAF', 'SS', 'FS'].includes(rp)) return 'S';
    if (rp === 'CB') return 'CB';
    if (weight != null && Number.isFinite(weight)) {
      if (weight >= 200) return 'S';
      if (weight <= 189) return 'CB';
    }
    if (defTot >= 12) {
      const ratio = defPd / defTot;
      if (ratio >= 0.14) return 'CB';
      if (ratio <= 0.08) return 'S';
    }
    // Deterministic balanced fallback so every team gets realistic CB & S rooms
    return stableHash(normName(name)) % 2 === 0 ? 'CB' : 'S';
  }
  return null;
}

function classifyDlSubRole(
  rawPos: string | null | undefined,
  recruitPos: string | null | undefined,
  weight: number | null | undefined
): 'EDGE' | 'IDL' {
  const v = String(rawPos || '').toUpperCase().trim();
  const rp = String(recruitPos || '').toUpperCase().trim();
  if (['DT', 'NT', 'NG'].includes(v) || ['DT', 'DL'].includes(rp) && (weight ?? 0) >= 275) return 'IDL';
  if (['EDGE', 'DE', 'OLB', 'JACK', 'BANDIT'].includes(v) || ['EDGE', 'WDE', 'SDE'].includes(rp)) return 'EDGE';
  if (weight != null && Number.isFinite(weight)) {
    return weight >= 270 ? 'IDL' : 'EDGE';
  }
  return 'EDGE';
}

const POS_LOAD_SCALE: Record<Exclude<EnginePositionGroup, 'OL'>, number> = {
  QB: 32,
  RB: 14,
  WR: 8.0,
  TE: 4.5,
  DL: 4.5,
  LB: 6.0,
  CB: 4.0,
  S: 5.0
};

type RawGameLoadEntry = { week: number; qb: number; rb: number; rec: number; def: number };
function getPosLoadFromEntry(pos: Exclude<EnginePositionGroup, 'OL'>, e: RawGameLoadEntry): number {
  if (pos === 'QB') return e.qb;
  if (pos === 'RB') return e.rb;
  if (pos === 'WR' || pos === 'TE') return e.rec;
  return e.def;
}
function getPosLoadFromAgg(pos: Exclude<EnginePositionGroup, 'OL'>, a: AggSeasonPlayer): number {
  if (pos === 'QB') return a.pass_att + a.rush_car + a.pbp_sacks_taken;
  if (pos === 'RB') return a.rush_car + a.rec;
  if (pos === 'WR' || pos === 'TE') return a.rec * 1.6 + a.rush_car + a.pbp_targets * 0.65;
  const ast = Math.max(0, a.def_tot - a.def_solo);
  return a.pbp_def_inv * 0.75 + a.def_solo + 0.5 * ast + 2 * a.def_tfl + 2.5 * a.def_sacks + 2 * a.def_pd + 3 * a.def_int + 1.5 * a.def_hur;
}

function computeEstSnapsPg(pos: EnginePositionGroup, a: AggSeasonPlayer): number {
  const gp = Math.max(1, a.gp);
  if (pos === 'QB') return (a.pass_att + a.rush_car + a.pbp_sacks_taken) / gp;
  if (pos === 'RB') return (a.rush_car + a.rec) / gp;
  if (pos === 'WR' || pos === 'TE') return (a.rec * 1.6 + a.rush_car + a.pbp_targets * 0.65) / gp;
  if (DEF_GROUPS.includes(pos)) {
    const ast = Math.max(0, a.def_tot - a.def_solo);
    return (a.pbp_def_inv * 0.75 + a.def_solo + 0.5 * ast + 2 * a.def_tfl + 2.5 * a.def_sacks + 2 * a.def_pd + 3 * a.def_int + 1.5 * a.def_hur) / gp;
  }
  return 0;
}

function computeRawVol(pos: EnginePositionGroup, a: AggSeasonPlayer): number {
  if (pos === 'QB') return a.pass_att + a.rush_car + a.pbp_sacks_taken;
  if (pos === 'RB') return a.rush_car + a.rec * 1.2;
  if (pos === 'WR' || pos === 'TE') return a.rec * 1.8 + a.rush_car + a.pbp_targets * 0.5;
  if (DEF_GROUPS.includes(pos)) {
    const ast = Math.max(0, a.def_tot - a.def_solo);
    return a.pbp_def_inv * 0.75 + a.def_solo + 0.5 * ast + 2 * a.def_tfl + 2.5 * a.def_sacks + 2 * a.def_pd + 3 * a.def_int + 1.5 * a.def_hur;
  }
  return 0;
}

function zMap(entries: Array<{ key: string; value: number; weight?: number }>, useWeighted = false): Map<string, number> {
  const out = new Map<string, number>();
  if (!entries.length) return out;
  if (!useWeighted) {
    const vals = entries.map(e => e.value);
    const m = mean(vals);
    const s = stdDev(vals);
    for (const e of entries) out.set(e.key, clamp((e.value - m) / s, -3.2, 3.2));
    return out;
  }
  const wSum = entries.reduce((s, e) => s + Math.max(e.weight ?? 1, 0), 0);
  if (wSum <= 0) return out;
  const m = entries.reduce((s, e) => s + e.value * Math.max(e.weight ?? 1, 0), 0) / wSum;
  const v = entries.reduce((s, e) => s + Math.max(e.weight ?? 1, 0) * (e.value - m) ** 2, 0) / wSum;
  const sd = Math.sqrt(Math.max(v, 1e-6));
  for (const e of entries) out.set(e.key, clamp((e.value - m) / sd, -3.2, 3.2));
  return out;
}

function devAgeBump(yr: number): number {
  if (yr === 2) return 0.14;
  if (yr === 3) return 0.08;
  if (yr === 4) return 0.02;
  return 0;
}

function olMaturityBump(yr: number): number {
  if (yr <= 1) return -0.25;
  if (yr === 2) return 0;
  if (yr === 3) return 0.18;
  return 0.28;
}

type SeasonScoredStat = {
  season: number;
  team: string;
  cfbd_id: string | null;
  name: string;
  pos: EnginePositionGroup;
  subPos: 'EDGE' | 'IDL' | null;
  gp: number;
  vol: number;
  estSnapsPg: number;
  prodZ: number;
  passAtt: number;
  passProdZ: number;
  nonSackPassZ?: number;
  rushAtt: number;
  adjRushAtt?: number;
  rushProdZ: number;
  teamGames: number;
  defPd: number;
  defTot: number;
  opponents?: string[];
  // v4.5 / v4.6 / v4.6b / v4.8 RB & WR fields
  effWorkloadGp?: number;
  rbRushBaseZ?: number;
  rbExplRateZ?: number;
  rbExplPgZ?: number;
  rbWorkValBonusZ?: number;
  rbRecBonusZ?: number;
  rbRetBonusZ?: number;
  curRec?: number;
  wRushCar?: number;
  fbsRec?: number;
  wrBaseProdZ?: number;
  wrApBonusZ?: number;
  wrWorkValBonusZ?: number;
  wrOppDbTalentZ?: number;
  teBaseProdZ?: number;
  teRushBonusZ?: number;
  legacyDefProdZ?: number;
};

export function computePlayerRatingsThroughWeek(inputs: V4PlayerEngineInputs): V4PlayerEngineResult {
  const {
    season: targetSeason,
    throughWeek,
    roster: rawRosterInput,
    priorRosters: rawPriorRosters = {},
    recruits,
    weeklyBySeason,
    teamSeasonStats = [],
    teamConferences = {},
    seasonContexts,
    currentSeasonContext,
    fbsTeams
  } = inputs;

  // v5.1 (Phase 15): Ingestion-time duplicate-player & scrape-artifact cleanup (zero cache mutation)
  const dedupeV51Enabled = Boolean(inputs.enableDedupeV51);
  const olV51Enabled = Boolean(inputs.enableOlV51);
  const olV51EffMode = inputs.olV51EffMode ?? 'v50';
  const olV51RosterW = clamp(inputs.olV51RosterW ?? 0.50, 0.20, 0.80);
  const olDepthW = (olV51Enabled && inputs.olV51DepthWeights) ? inputs.olV51DepthWeights : ENGINE_DEPTH_WEIGHTS.OL;
  const dlV52Enabled = Boolean(inputs.enableDlV52);
  const lbV53Enabled = Boolean(inputs.enableLbV53);
  const cbV54Enabled = Boolean(inputs.enableCbV54);
  const sV55Enabled = Boolean(inputs.enableSV55);
  const defPbpDrop = inputs.defV52PbpMode === 'drop';
  const isDefUpgraded = (pos: EnginePositionGroup) =>
    (pos === 'DL' && dlV52Enabled) || (pos === 'LB' && lbV53Enabled) ||
    (pos === 'CB' && cbV54Enabled) || (pos === 'S' && sV55Enabled);
  const getDefDepthW = (pos: EnginePositionGroup) => {
    if (pos === 'OL') return olDepthW;
    if (pos === 'DL' && dlV52Enabled && inputs.dlV52DepthWeights) return inputs.dlV52DepthWeights;
    if (pos === 'LB' && lbV53Enabled && inputs.lbV53DepthWeights) return inputs.lbV53DepthWeights;
    if (pos === 'CB' && cbV54Enabled && inputs.cbV54DepthWeights) return inputs.cbV54DepthWeights;
    if (pos === 'S' && sV55Enabled && inputs.sV55DepthWeights) return inputs.sV55DepthWeights;
    return ENGINE_DEPTH_WEIGHTS[pos];
  };

  const idAliasBySeason = new Map<number, Map<string, string>>();
  const dedupedTarget = dedupeV51Enabled ? dedupeRosterRows(rawRosterInput) : null;
  const roster = dedupedTarget ? dedupedTarget.roster : rawRosterInput;
  if (dedupedTarget) idAliasBySeason.set(targetSeason, dedupedTarget.idAliases);
  const priorRosters: Record<number, V4RosterPlayer[]> = {};
  if (dedupeV51Enabled) {
    for (const [ys, rl] of Object.entries(rawPriorRosters)) {
      const y = Number(ys);
      const res = dedupeRosterRows(rl || []);
      priorRosters[y] = res.roster;
      idAliasBySeason.set(y, res.idAliases);
    }
  } else {
    Object.assign(priorRosters, rawPriorRosters);
  }

  const minSeason = Math.max(2021, targetSeason - 3);
  const maxPrior = targetSeason - 1;
  const prevCtx = seasonContexts[maxPrior];

  // 1. Recruiting index (strictly <= targetSeason)
  const validRecruits = recruits.filter(r => r.year <= targetSeason && Number.isFinite(r.rating));
  const recMean = mean(validRecruits.map(r => r.rating));
  const recStd = stdDev(validRecruits.map(r => r.rating));
  const recById = new Map<string, { rating: number; year: number; position: string }>();
  const recByNameState = new Map<string, { rating: number; year: number; position: string }>();
  for (const r of validRecruits) {
    const info = { rating: r.rating, year: r.year, position: r.position };
    if (r.id) recById.set(r.id, info);
    const k = `${normName(r.name)}|${normState(r.state)}`;
    if (k.length > 2) {
      const prev = recByNameState.get(k);
      if (!prev || r.rating > prev.rating) recByNameState.set(k, info);
    }
  }
  const lookupRecruit = (p: V4RosterPlayer) => {
    for (const rid of p.recruit_ids || []) {
      const hit = recById.get(String(rid));
      if (hit) {
        return {
          basePriorZ: clamp((hit.rating - recMean) / recStd, -2.0, 2.2) * RECRUIT_SCALE,
          recruitYear: hit.year,
          recruitPos: hit.position,
          matched: true
        };
      }
    }
    const nk = normName(p.name);
    const st = normState(p.home_state);
    if (nk && st) {
      const hit = recByNameState.get(`${nk}|${st}`);
      if (hit) {
        return {
          basePriorZ: clamp((hit.rating - recMean) / recStd, -2.0, 2.2) * RECRUIT_SCALE,
          recruitYear: hit.year,
          recruitPos: hit.position,
          matched: true
        };
      }
    }
    return {
      basePriorZ: isServiceAcademy(p.team) ? 0 : UNRANKED_PRIOR_Z,
      recruitYear: null,
      recruitPos: '',
      matched: false
    };
  };

  // 2. Conference lookup & transfer tier shift
  const confBySeasonTeam = new Map<string, string>();
  const targetConfByTeam = new Map<string, string>();
  for (const [yrStr, list] of Object.entries(teamConferences)) {
    const yr = Number(yrStr);
    for (const c of list) {
      confBySeasonTeam.set(`${yr}|${c.school}`, c.conference);
      if (yr === targetSeason) targetConfByTeam.set(c.school, c.conference);
    }
  }
  const confMeanRidgeZ = new Map<string, number>();
  if (prevCtx) {
    const byC = new Map<string, number[]>();
    for (const t of Object.keys(prevCtx.ridgeOffZ)) {
      const c = confBySeasonTeam.get(`${maxPrior}|${t}`) || 'Independent';
      const net = 0.5 * ((prevCtx.ridgeOffZ[t] ?? 0) + (prevCtx.ridgeDefZ[t] ?? 0));
      if (!byC.has(c)) byC.set(c, []);
      byC.get(c)!.push(net);
    }
    for (const [c, vals] of byC.entries()) confMeanRidgeZ.set(c, mean(vals));
  }
  const getTierShift = (prevTeam: string, currTeam: string) => {
    if (!prevTeam || prevTeam === currTeam) return 0;
    const pc = confBySeasonTeam.get(`${maxPrior}|${prevTeam}`) ?? confBySeasonTeam.get(`${targetSeason}|${prevTeam}`);
    const cc = confBySeasonTeam.get(`${targetSeason}|${currTeam}`) ?? confBySeasonTeam.get(`${maxPrior}|${currTeam}`);
    const pz = pc ? (confMeanRidgeZ.get(pc) ?? FCS_CONF_RIDGE_Z) : FCS_CONF_RIDGE_Z;
    const cz = cc ? (confMeanRidgeZ.get(cc) ?? 0) : 0;
    return cz - pz;
  };
  const P4_CONFS = new Set(['SEC', 'Big Ten', 'Big 12', 'ACC']);
  const isP4Team = (tm: string, yr: number) => {
    if (!tm) return false;
    if (tm === 'Notre Dame') return true;
    const c = confBySeasonTeam.get(`${yr}|${tm}`) ?? confBySeasonTeam.get(`${targetSeason}|${tm}`) ?? confBySeasonTeam.get(`${maxPrior}|${tm}`);
    if (!c) return false;
    return P4_CONFS.has(c) || (yr <= 2023 && c === 'Pac-12');
  };

  // 3. Prior rosters metadata (years on roster, prior team for transfer detection, raw position)
  const earliestYrById = new Map<string, number>();
  const earliestYrByName = new Map<string, number>();
  const prevTeamById = new Map<string, string>();
  const prevTeamByName = new Map<string, string>();
  const prevOlIdsByTeam = new Map<string, Set<string>>();
  const prevOlNamesByTeam = new Map<string, Set<string>>();
  const rosterYearsByTeamId = new Map<string, number>();
  const rosterYearsByTeamName = new Map<string, number>();
  const rosterPosBySeasonId = new Map<string, string>();
  const rosterPosBySeasonTeamName = new Map<string, string>();
  const rosterWtBySeasonId = new Map<string, number | null>();
  const rosterWtBySeasonTeamName = new Map<string, number | null>();

  for (let s = targetSeason - 4; s <= targetSeason; s++) {
    const rList = s === targetSeason ? roster : (priorRosters[s] || []);
    for (const p of rList) {
      const nk = normName(p.name);
      if (p.cfbd_id) {
        const cur = earliestYrById.get(p.cfbd_id);
        if (cur === undefined || s < cur) earliestYrById.set(p.cfbd_id, s);
        rosterPosBySeasonId.set(`${s}|${p.cfbd_id}`, p.position);
        rosterWtBySeasonId.set(`${s}|${p.cfbd_id}`, p.weight ?? null);
        if (s < targetSeason) {
          const k = `${p.team}|${p.cfbd_id}`;
          rosterYearsByTeamId.set(k, (rosterYearsByTeamId.get(k) || 0) + 1);
          if (s === maxPrior) prevTeamById.set(p.cfbd_id, p.team);
        }
      }
      if (nk) {
        const cur = earliestYrByName.get(nk);
        if (cur === undefined || s < cur) earliestYrByName.set(nk, s);
        rosterPosBySeasonTeamName.set(`${s}|${p.team}|${nk}`, p.position);
        rosterWtBySeasonTeamName.set(`${s}|${p.team}|${nk}`, p.weight ?? null);
        if (s < targetSeason) {
          const k = `${p.team}|${nk}`;
          rosterYearsByTeamName.set(k, (rosterYearsByTeamName.get(k) || 0) + 1);
          if (s === maxPrior) prevTeamByName.set(nk, p.team);
        }
      }
      if (s === maxPrior && ['OL', 'OT', 'IOL', 'OG', 'C', 'G'].includes(String(p.position || '').toUpperCase())) {
        if (p.cfbd_id) {
          if (!prevOlIdsByTeam.has(p.team)) prevOlIdsByTeam.set(p.team, new Set());
          prevOlIdsByTeam.get(p.team)!.add(p.cfbd_id);
        }
        if (nk) {
          if (!prevOlNamesByTeam.has(p.team)) prevOlNamesByTeam.set(p.team, new Set());
          prevOlNamesByTeam.get(p.team)!.add(nk);
        }
      }
    }
  }

  // Team season stats map (strictly prior seasons for OL sack rate)
  const teamStatsMap = new Map<string, EngineTeamSeasonStats>();
  for (const ts of teamSeasonStats) {
    if (ts.season >= minSeason && ts.season <= maxPrior) {
      teamStatsMap.set(`${ts.season}|${ts.team}`, ts);
    }
  }

  // 4. Aggregate weekly games strictly point-in-time for [minSeason .. maxPrior] and (targetSeason if throughWeek > 0)
  const v44Enabled = Boolean(inputs.nonQbCurrentSeasonContext || inputs.nonQbOppAdjAlpha);
  const rbV45Enabled = Boolean(inputs.enableRbV45);
  const rbV46Enabled = Boolean(inputs.enableRbV46);
  const rbV46bEnabled = Boolean(inputs.enableRbV46b);
  const rbV46cEnabled = Boolean(inputs.enableRbV46c);
  const qbV47Enabled = Boolean(inputs.enableQbV47);
  const qbV47DiffSchoolDisc = inputs.qbV47DiffSchoolDisc ?? 0.45;
  const qbV47BreakoutTaper = inputs.qbV47BreakoutTaper ?? 0.25;
  const qbV47RushWeight = inputs.qbV47RushWeight ?? 0.30;
  const qbV47RushCap = inputs.qbV47RushCap ?? 0.42;
  const qbV47PassW = inputs.qbV47PassWeights ?? { ppa: 0.30, succ: 0.18, ypa: 0.14, comp: 0.06, ypg: 0.12, intAvoid: 0.10, passTd: 0.10 };
  const qbV47KPrior = inputs.qbV47KPrior ?? 100;
  const wrV48Enabled = Boolean(inputs.enableWrV48);
  const wrV48bEnabled = wrV48Enabled && Boolean(inputs.enableWrV48b);
  const wrV48cEnabled = wrV48bEnabled && Boolean(inputs.enableWrV48c);
  const wrV48cDbWeight = clamp(inputs.wrV48cDbWeight ?? 0.35, 0, 0.70);
  const wrV48cVolSwap = Boolean(inputs.wrV48cVolSwap);
  const teV49Enabled = Boolean(inputs.enableTeV49);
  const teV49KPrior = inputs.teV49KPrior ?? 40;
  const teV49BreakoutTaper = inputs.teV49BreakoutTaper ?? 0.25;
  const teV49Ex20Weight = inputs.teV49Ex20Weight ?? 0.04;
  const teDepthW = (teV49Enabled && inputs.teV49DepthWeights) ? inputs.teV49DepthWeights : ENGINE_DEPTH_WEIGHTS.TE;
  const depthV5Enabled = Boolean(inputs.enableDepthV5);
  const depthV5RecentW = clamp(inputs.depthV5RecentW ?? 0.00, 0, 0.75);
  const depthV5DecayHorizon = Math.max(1, inputs.depthV5DecayHorizon ?? 4);
  const depthV5WTalent = inputs.depthV5WTalent ?? 0.35;
  const depthV5IncBonus = inputs.depthV5IncBonus ?? 0.10;
  const depthV5SameTierMult = inputs.depthV5SameTierMult ?? 0.85;
  const depthV5UpTierMult = inputs.depthV5UpTierMult ?? 0.50;
  const wrV48KPrior = inputs.wrV48KPrior ?? 40;
  const wrV48BreakoutTaper = inputs.wrV48BreakoutTaper ?? 0.25;
  const wrV48DiffSchoolDisc = inputs.wrV48DiffSchoolDisc ?? 0.45;
  const rbRelYpcMode = inputs.rbRelYpcMode ?? 'drop';
  const activeSeasons: number[] = [];
  for (let s = minSeason; s <= maxPrior; s++) activeSeasons.push(s);
  if (throughWeek > 0) activeSeasons.push(targetSeason);

  const fcsWeight = inputs.fcsGameWeight ?? 0.20;
  const aggsBySeason = new Map<number, AggSeasonPlayer[]>();
  const qbAggsBySeason = new Map<number, AggSeasonPlayer[]>();
  // v4.7: per-game dropbacks (pass_att + rush_car) & FBS flag strictly for QB fractional effWorkloadGp
  const qbGameDropbacksBySeason = new Map<number, Map<string, Map<number, { dropbacks: number; isFbs: boolean }>>>();
  // v4.8: per-game WR workload (rec*1.5 + pbp_targets*0.5 + rush_car) & FBS flag keyed directly on merged `agg` object!
  const wrGameLoadBySeason = new Map<number, Map<AggSeasonPlayer, Map<number, { load: number; isFbs: boolean }>>>();
  // v4.5: per-game touches & FBS flag strictly for fractional workload_gp calculation (RB only)
  const rbGameTouchesBySeason = new Map<number, Map<string, Map<number, { touches: number; isFbs: boolean }>>>();
  // v4.6c: opponent-weighted rushing efficiency accumulator (RB only; combined with fcsWeight)
  type RbOppEff = { ppa_rush_sum: number; ppa_rush_w: number; ngt_rush_plays: number; ngt_rush_succ: number; expl_pts: number; rush_car_w: number };
  const rbOppEffBySeason = new Map<number, Map<string, RbOppEff>>();
  const teamGamesBySeason = new Map<number, Map<string, number>>();
  const rawAggByIdBySeason = new Map<number, Map<string, AggSeasonPlayer>>();
  const rawAggByNameBySeason = new Map<number, Map<string, AggSeasonPlayer>>();
  const rawAggsByTeamIdPrior = new Map<string, AggSeasonPlayer>();
  const rawAggsByTeamNamePrior = new Map<string, AggSeasonPlayer>();
  const rawAggsByIdOnlyPrior = new Map<string, AggSeasonPlayer[]>();
  const rawAggsByNameOnlyPrior = new Map<string, AggSeasonPlayer[]>();
  const rawAggGamesBySeason = new Map<number, Map<AggSeasonPlayer, Map<number, RawGameLoadEntry>>>();
  const teamRecent3GameIdsBySeason = new Map<number, Map<string, Set<number>>>();
  const teamPassYdsBySeason = new Map<number, Map<string, number>>();
  const teamPassAttBySeason = new Map<number, Map<string, number>>();
  const teamRushCarBySeason = new Map<number, Map<string, number>>();
  const teamRushYdsBySeason = new Map<number, Map<string, number>>();

  for (const s of activeSeasons) {
    const rawRows = weeklyBySeason[s] || [];
    const filtered = s === targetSeason
      ? rawRows.filter(r => throughWeek >= 99 || (r.season_type === 'regular' && r.week <= throughWeek))
      : rawRows;
    const fbsForSeason = new Set<string>((teamConferences[s] || []).map(c => c.school));

    const map = new Map<string, AggSeasonPlayer>();
    const mapById = new Map<string, AggSeasonPlayer>();
    const mapByName = new Map<string, AggSeasonPlayer>();
    const qbMap = new Map<string, AggSeasonPlayer>();
    const qbMapById = new Map<string, AggSeasonPlayer>();
    const qbMapByName = new Map<string, AggSeasonPlayer>();
    const tGames = new Map<string, Set<number>>();
    const tGameWeek = new Map<string, Map<number, number>>();
    const rawAggGames = new Map<AggSeasonPlayer, Map<number, RawGameLoadEntry>>();
    const tPy = new Map<string, number>();
    const tPa = new Map<string, number>();
    const tRc = new Map<string, number>();
    const tRy = new Map<string, number>();
    const rbGT = new Map<string, Map<number, { touches: number; isFbs: boolean }>>();
    const qbGD = new Map<string, Map<number, { dropbacks: number; isFbs: boolean }>>();
    const wrGL = new Map<AggSeasonPlayer, Map<number, { load: number; isFbs: boolean }>>();
    const rbOE = new Map<string, RbOppEff>();
    const rbCtxS = s === targetSeason ? (inputs.nonQbCurrentSeasonContext ?? currentSeasonContext ?? prevCtx) : seasonContexts[s];

    for (const r of filtered) {
      if (!tGames.has(r.team)) tGames.set(r.team, new Set());
      tGames.get(r.team)!.add(r.game_id);
      if (depthV5Enabled && (s === targetSeason || s === maxPrior)) {
        if (!tGameWeek.has(r.team)) tGameWeek.set(r.team, new Map());
        tGameWeek.get(r.team)!.set(r.game_id, r.week);
      }
      if (r.pass_yds > 0) tPy.set(r.team, (tPy.get(r.team) || 0) + r.pass_yds);
      if (r.pass_att > 0) tPa.set(r.team, (tPa.get(r.team) || 0) + r.pass_att);
      if (r.rush_car > 0) tRc.set(r.team, (tRc.get(r.team) || 0) + r.rush_car);
      if (r.rush_yds > 0) tRy.set(r.team, (tRy.get(r.team) || 0) + r.rush_yds);

      const rawIdClean = r.cfbd_id && r.cfbd_id !== '0' ? r.cfbd_id : null;
      const aliasMap = dedupeV51Enabled ? idAliasBySeason.get(s) : undefined;
      const idClean = (rawIdClean && aliasMap?.get(`${r.team}|${rawIdClean}`)) || rawIdClean;
      const nk = normName(r.name);
      let agg = (idClean && mapById.get(`${r.team}|${idClean}`)) || (nk && mapByName.get(`${r.team}|${nk}`)) || undefined;
      if (!agg) {
        const key = idClean ? `${r.team}|id:${idClean}` : `${r.team}|n:${nk}`;
        const dispName = dedupeV51Enabled ? (cleanPlayerDisplayName(r.name) || r.name) : r.name;
        agg = makeAgg(s, r.team, idClean, dispName);
        map.set(key, agg);
        if (idClean) mapById.set(`${r.team}|${idClean}`, agg);
        if (nk) mapByName.set(`${r.team}|${nk}`, agg);
      } else if (idClean && !agg.cfbd_id) {
        agg.cfbd_id = idClean;
        mapById.set(`${r.team}|${idClean}`, agg);
      }
      addWeeklyRow(agg, r, 1.0, v44Enabled);

      // v5.0: Pre-filter point-in-time raw participation load per (agg, game_id)
      if (depthV5Enabled && (s === targetSeason || s === maxPrior)) {
        if (!rawAggGames.has(agg)) rawAggGames.set(agg, new Map());
        const gm = rawAggGames.get(agg)!;
        const prevE = gm.get(r.game_id) || { week: r.week, qb: 0, rb: 0, rec: 0, def: 0 };
        const astR = Math.max(0, r.def_tot - r.def_solo);
        gm.set(r.game_id, {
          week: r.week,
          qb: prevE.qb + r.pass_att + r.rush_car + r.pbp_sacks_taken,
          rb: prevE.rb + r.rush_car + r.rec,
          rec: prevE.rec + r.rec * 1.6 + r.rush_car + r.pbp_targets * 0.65,
          def: prevE.def + r.pbp_def_inv * 0.75 + r.def_solo + 0.5 * astR + 2 * r.def_tfl + 2.5 * r.def_sacks + 2 * r.def_pd + 3 * r.def_int + 1.5 * r.def_hur
        });
      }

      // v4.3: QB-only FCS-discounted accumulator (never modifies non-QB positions!)
      const isFbsOpp = fbsForSeason.size === 0 || fbsForSeason.has(r.opponent);
      const qw = isFbsOpp ? 1.0 : fcsWeight;
      if (qbV47Enabled && (r.pass_att > 0 || r.rush_car > 0)) {
        const gKey = idClean ? `${r.team}|id:${idClean}` : `${r.team}|n:${nk}`;
        if (!qbGD.has(gKey)) qbGD.set(gKey, new Map());
        const gm = qbGD.get(gKey)!;
        const prevG = gm.get(r.game_id) || { dropbacks: 0, isFbs: isFbsOpp };
        gm.set(r.game_id, { dropbacks: prevG.dropbacks + r.pass_att + r.rush_car, isFbs: isFbsOpp });
      }
      if ((wrV48Enabled || teV49Enabled) && (r.rec > 0 || r.pbp_targets > 0 || r.rush_car > 0)) {
        if (!wrGL.has(agg)) wrGL.set(agg, new Map());
        const gm = wrGL.get(agg)!;
        const prevG = gm.get(r.game_id) || { load: 0, isFbs: isFbsOpp };
        gm.set(r.game_id, { load: prevG.load + r.rec * 1.5 + r.pbp_targets * 0.5 + r.rush_car, isFbs: isFbsOpp });
      }
      if (rbV45Enabled && (r.rush_car > 0 || r.rec > 0)) {
        const gKey = idClean ? `${r.team}|id:${idClean}` : `${r.team}|n:${nk}`;
        if (!rbGT.has(gKey)) rbGT.set(gKey, new Map());
        const gm = rbGT.get(gKey)!;
        const prevG = gm.get(r.game_id) || { touches: 0, isFbs: isFbsOpp };
        gm.set(r.game_id, { touches: prevG.touches + r.rush_car + r.rec, isFbs: isFbsOpp });
        if (rbV46cEnabled && r.rush_car > 0) {
          // v4.6c: FCS-discounted breakaway + efficiency accumulator (gameOppW removed: oppRD already applied linearly to PPA/succ)
          const ew = qw;
          let oe = rbOE.get(gKey);
          if (!oe) {
            oe = { ppa_rush_sum: 0, ppa_rush_w: 0, ngt_rush_plays: 0, ngt_rush_succ: 0, expl_pts: 0, rush_car_w: 0 };
            rbOE.set(gKey, oe);
          }
          const rW = r.rush_car * ew;
          oe.rush_car_w += rW;
          oe.ngt_rush_plays += r.ngt_rush_plays * ew;
          oe.ngt_rush_succ += r.ngt_rush_succ * ew;
          oe.expl_pts += (r.pbp_expl_rush_10 + 1.0 * r.pbp_expl_rush_20) * ew;
          if (r.ppa_rush != null && Math.abs(r.ppa_rush) <= 2.5) {
            const rushPpaOk = r.pass_att > 0 || r.ngt_rush_plays === 0 || r.ngt_rush_plays >= 0.35 * r.rush_car;
            if (rushPpaOk) {
              oe.ppa_rush_sum += r.ppa_rush * rW;
              oe.ppa_rush_w += rW;
            } else if (r.pbp_off_plays_ngt >= Math.max(3, 0.35 * r.rush_car)) {
              oe.ppa_rush_sum += clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8) * rW;
              oe.ppa_rush_w += rW;
            }
          } else if (r.pass_att === 0 && r.pbp_off_plays_ngt >= Math.max(3, 0.35 * r.rush_car)) {
            oe.ppa_rush_sum += clamp(r.pbp_off_epa_ngt / r.pbp_off_plays_ngt, -1.8, 1.8) * rW;
            oe.ppa_rush_w += rW;
          }
        }
      }
      let qAgg = (idClean && qbMapById.get(`${r.team}|${idClean}`)) || (nk && qbMapByName.get(`${r.team}|${nk}`)) || undefined;
      if (!qAgg) {
        const key = idClean ? `${r.team}|id:${idClean}` : `${r.team}|n:${nk}`;
        qAgg = makeAgg(s, r.team, idClean, r.name);
        qbMap.set(key, qAgg);
        if (idClean) qbMapById.set(`${r.team}|${idClean}`, qAgg);
        if (nk) qbMapByName.set(`${r.team}|${nk}`, qAgg);
      } else if (idClean && !qAgg.cfbd_id) {
        qAgg.cfbd_id = idClean;
        qbMapById.set(`${r.team}|${idClean}`, qAgg);
      }
      addWeeklyRow(qAgg, r, qw, v44Enabled);
    }

    aggsBySeason.set(s, [...map.values()]);
    if (depthV5Enabled && (s === targetSeason || s === maxPrior)) {
      rawAggByIdBySeason.set(s, mapById);
      rawAggByNameBySeason.set(s, mapByName);
      rawAggGamesBySeason.set(s, rawAggGames);
      if (s === maxPrior) {
        for (const [k, a] of mapById.entries()) {
          rawAggsByTeamIdPrior.set(k, a);
          const sep = k.indexOf('|');
          if (sep >= 0) {
            const idOnly = k.slice(sep + 1);
            if (!rawAggsByIdOnlyPrior.has(idOnly)) rawAggsByIdOnlyPrior.set(idOnly, []);
            rawAggsByIdOnlyPrior.get(idOnly)!.push(a);
          }
        }
        for (const [k, a] of mapByName.entries()) {
          rawAggsByTeamNamePrior.set(k, a);
          const sep = k.indexOf('|');
          if (sep >= 0) {
            const nmOnly = k.slice(sep + 1);
            if (!rawAggsByNameOnlyPrior.has(nmOnly)) rawAggsByNameOnlyPrior.set(nmOnly, []);
            rawAggsByNameOnlyPrior.get(nmOnly)!.push(a);
          }
        }
      }
      if (s === targetSeason && throughWeek >= 1 && throughWeek < 99) {
        const rec3 = new Map<string, Set<number>>();
        for (const [tm, gw] of tGameWeek.entries()) {
          const sortedGids = [...gw.entries()]
            .sort((a, b) => b[1] - a[1] || b[0] - a[0])
            .slice(0, 3)
            .map(e => e[0]);
          rec3.set(tm, new Set(sortedGids));
        }
        teamRecent3GameIdsBySeason.set(s, rec3);
      }
    }
    qbAggsBySeason.set(s, [...qbMap.values()]);
    qbGameDropbacksBySeason.set(s, qbGD);
    wrGameLoadBySeason.set(s, wrGL);
    rbGameTouchesBySeason.set(s, rbGT);
    rbOppEffBySeason.set(s, rbOE);
    const tgCount = new Map<string, number>();
    for (const [t, set] of tGames.entries()) tgCount.set(t, set.size);
    teamGamesBySeason.set(s, tgCount);
    teamPassYdsBySeason.set(s, tPy);
    teamPassAttBySeason.set(s, tPa);
    teamRushCarBySeason.set(s, tRc);
    teamRushYdsBySeason.set(s, tRy);
  }

  // 5. Score every player inside each season using qualifying starter-pool standardization
  const scoredById = new Map<string, SeasonScoredStat[]>();
  const scoredByName = new Map<string, SeasonScoredStat[]>();
  const pushScored = (st: SeasonScoredStat) => {
    if (st.cfbd_id) {
      if (!scoredById.has(st.cfbd_id)) scoredById.set(st.cfbd_id, []);
      scoredById.get(st.cfbd_id)!.push(st);
    }
    const nk = normName(st.name);
    if (nk) {
      if (!scoredByName.has(nk)) scoredByName.set(nk, []);
      scoredByName.get(nk)!.push(st);
    }
  };

  for (const s of activeSeasons) {
    const aggs = aggsBySeason.get(s) || [];
    const tGames = teamGamesBySeason.get(s) || new Map<string, number>();
    const tPy = teamPassYdsBySeason.get(s) || new Map<string, number>();
    const tPa = teamPassAttBySeason.get(s) || new Map<string, number>();
    const tRc = teamRushCarBySeason.get(s) || new Map<string, number>();
    const tRy = teamRushYdsBySeason.get(s) || new Map<string, number>();
    const ctx = s === targetSeason ? (currentSeasonContext ?? prevCtx) : seasonContexts[s];
    // v4.4: Non-QB point-in-time smooth4 context (falls back to ctx; leaves QB & OL untouched)
    const nonQbCtx = s === targetSeason ? (inputs.nonQbCurrentSeasonContext ?? ctx) : seasonContexts[s];
    const fbsForSeasonAll = new Set<string>((teamConferences[s] || []).map(c => c.school));
    const wLookupAll = new Map<string, AggSeasonPlayer>();
    const wTPy = new Map<string, number>();
    const wTPa = new Map<string, number>();
    const wTRc = new Map<string, number>();
    const wTRy = new Map<string, number>();
    for (const wa of qbAggsBySeason.get(s) || []) {
      wLookupAll.set(wa.cfbd_id ? `${wa.team}|id:${wa.cfbd_id}` : `${wa.team}|n:${normName(wa.name)}`, wa);
      if (wa.pass_yds > 0) wTPy.set(wa.team, (wTPy.get(wa.team) || 0) + wa.pass_yds);
      if (wa.pass_att > 0) wTPa.set(wa.team, (wTPa.get(wa.team) || 0) + wa.pass_att);
      if (wa.rush_car > 0) wTRc.set(wa.team, (wTRc.get(wa.team) || 0) + wa.rush_car);
      if (wa.rush_yds > 0) wTRy.set(wa.team, (wTRy.get(wa.team) || 0) + wa.rush_yds);
    }
    const nqAlpha = inputs.nonQbOppAdjAlpha ?? {};
    const getWeightedEff = (rawA: AggSeasonPlayer) => {
      if (!v44Enabled) {
        return { a: rawA, fbsOpps: rawA.opponents, effGp: Math.max(1, rawA.gp) };
      }
      const k = rawA.cfbd_id ? `${rawA.team}|id:${rawA.cfbd_id}` : `${rawA.team}|n:${normName(rawA.name)}`;
      const a = wLookupAll.get(k) ?? rawA;
      const fbsOpps = a.opponents.filter(o => fbsForSeasonAll.size === 0 || fbsForSeasonAll.has(o));
      const fcsCount = a.opponents.length - fbsOpps.length;
      const effGp = Math.max(0.5, fbsOpps.length + fcsCount * fcsWeight);
      return { a, fbsOpps, effGp };
    };
    const nonQbOppAdjFor = (opps: string[], metric: 'def' | 'rushDef' | 'passDef' | 'off' | 'rushOff' | 'passOff') => {
      if (!v44Enabled) {
        const legacy = (metric === 'rushDef' || metric === 'def') ? 'def'
          : metric === 'passDef' ? 'passDef'
          : (metric === 'rushOff' || metric === 'off') ? 'off'
          : 'passOff';
        return oppAdjFor(opps, legacy);
      }
      if (!nonQbCtx || !opps.length) return 0;
      const src = metric === 'def' ? nonQbCtx.ridgeDefZ
        : metric === 'rushDef' ? (nonQbCtx.ridgeRushDefZ ?? nonQbCtx.ridgeDefZ)
        : metric === 'passDef' ? (nonQbCtx.ridgePassDefZ ?? nonQbCtx.ridgeDefZ)
        : metric === 'rushOff' ? (nonQbCtx.ridgeRushOffZ ?? nonQbCtx.ridgeOffZ)
        : metric === 'passOff' ? (nonQbCtx.ridgePassOffZ ?? nonQbCtx.ridgeOffZ)
        : nonQbCtx.ridgeOffZ;
      return clamp(mean(opps.map(o => src[o] ?? 0)), -1.5, 1.5);
    };

    const byPos: Record<EnginePositionGroup, Array<{ agg: AggSeasonPlayer; sub: 'EDGE' | 'IDL' | null; snapsPg: number; vol: number; tg: number }>> = {
      QB: [], RB: [], WR: [], TE: [], OL: [], DL: [], LB: [], CB: [], S: []
    };

    for (const a of aggs) {
      if (a.gp <= 0) continue;
      const nk = normName(a.name);
      const rawPos =
        (a.cfbd_id ? rosterPosBySeasonId.get(`${s}|${a.cfbd_id}`) : undefined)
        || rosterPosBySeasonTeamName.get(`${s}|${a.team}|${nk}`)
        || (a.cfbd_id ? rosterPosBySeasonId.get(`${targetSeason}|${a.cfbd_id}`) : undefined)
        || a.pos_hint
        || (a.pass_att >= 15 ? 'QB' : '');
      const weight =
        (a.cfbd_id ? rosterWtBySeasonId.get(`${s}|${a.cfbd_id}`) : undefined)
        ?? rosterWtBySeasonTeamName.get(`${s}|${a.team}|${nk}`)
        ?? (a.cfbd_id ? rosterWtBySeasonId.get(`${targetSeason}|${a.cfbd_id}`) : undefined)
        ?? null;
      const pos = classifyBasePos(rawPos, null, weight, a.def_pd, a.def_tot, a.name);
      if (!pos || pos === 'OL') continue;
      const sub = pos === 'DL' ? classifyDlSubRole(rawPos, null, weight) : null;
      const snapsPg = computeEstSnapsPg(pos, a);
      const vol = computeRawVol(pos, a);
      const tg = Math.max(1, tGames.get(a.team) || 1);
      byPos[pos].push({ agg: a, sub, snapsPg, vol, tg });
    }

    const oppAdjFor = (opps: string[], metric: 'def' | 'passDef' | 'off' | 'passOff') => {
      if (!ctx || !opps.length) return 0;
      const src = metric === 'def' ? ctx.ridgeDefZ
        : metric === 'passDef' ? (ctx.ridgePassDefZ ?? ctx.ridgeDefZ)
        : metric === 'passOff' ? (ctx.ridgePassOffZ ?? ctx.ridgeOffZ)
        : ctx.ridgeOffZ;
      return clamp(mean(opps.map(o => src[o] ?? 0)), -1.5, 1.5);
    };

    const getKey = (a: AggSeasonPlayer) => a.cfbd_id ? `${a.team}|id:${a.cfbd_id}` : `${a.team}|n:${normName(a.name)}`;
    const getItemKey = (x: { agg: AggSeasonPlayer }) => getKey(x.agg);

    // --- QB (v4.3: 100% pure passing base + capped additive rushing-EPA/explosive bonus + FCS discount) ---
    {
      const qbOppAlpha = inputs.qbOppAdjAlpha ?? 0.30;
      const qbCtx = s === targetSeason ? (inputs.qbCurrentSeasonContext ?? ctx) : ctx;
      const qbOppAdjFor = (opps: string[]) => {
        if (!qbCtx || !opps.length) return 0;
        const src = qbCtx.ridgePassDefZ ?? qbCtx.ridgeDefZ;
        return clamp(mean(opps.map(o => src[o] ?? 0)), -1.5, 1.5);
      };
      const fbsForSeason = new Set<string>((teamConferences[s] || []).map(c => c.school));
      // Build lookup to pull FCS-weighted QB aggregates while keeping true GP/snapsPg intact!
      const qLookup = new Map<string, AggSeasonPlayer>();
      for (const qa of qbAggsBySeason.get(s) || []) {
        qLookup.set(qa.cfbd_id ? `${qa.team}|id:${qa.cfbd_id}` : `${qa.team}|n:${normName(qa.name)}`, qa);
      }
      const qbGDSeason = qbGameDropbacksBySeason.get(s);
      const calcQbWgp = (rawA: AggSeasonPlayer, fallbackEffGp: number) => {
        if (!qbV47Enabled) return fallbackEffGp;
        const gKey = rawA.cfbd_id ? `${rawA.team}|id:${rawA.cfbd_id}` : `${rawA.team}|n:${normName(rawA.name)}`;
        const gm = qbGDSeason?.get(gKey);
        if (!gm || gm.size === 0) return fallbackEffGp;
        const rows = [...gm.values()];
        const sortedD = rows.map(g => g.dropbacks).sort((a, b) => a - b);
        const p60Dropbacks = sortedD.length >= 3
          ? sortedD[Math.min(sortedD.length - 1, Math.floor(sortedD.length * 0.60))]
          : sortedD[sortedD.length - 1];
        let sum = 0;
        for (const g of rows) {
          const frac = rows.length >= 3
            ? Math.min(1.0, g.dropbacks / Math.max(8, 0.45 * p60Dropbacks))
            : 1.0;
          sum += frac * (g.isFbs ? 1.0 : fcsWeight);
        }
        return Math.max(0.5, sum);
      };

      const list = byPos.QB.filter(x => x.agg.pass_att >= 8 || x.agg.rush_car >= 6);
      const qual = list.filter(x => x.agg.gp >= (s === targetSeason && throughWeek <= 3 ? 1 : 2) && x.agg.pass_att >= 30);
      const base = qual.length >= 10 ? qual : list;

      const calc = (x: typeof list[number]) => {
        const rawA = x.agg;
        const k = rawA.cfbd_id ? `${rawA.team}|id:${rawA.cfbd_id}` : `${rawA.team}|n:${normName(rawA.name)}`;
        const a = qLookup.get(k) ?? rawA;
        // Effective weighted GP (FCS games weighted by fcsWeight; v4.7 uses fractional dropback credit)
        const fbsOpps = a.opponents.filter(o => fbsForSeason.size === 0 || fbsForSeason.has(o));
        const fcsCount = a.opponents.length - fbsOpps.length;
        const effGpRaw = Math.max(0.5, fbsOpps.length + fcsCount * fcsWeight);
        const effGp = calcQbWgp(rawA, effGpRaw);
        const opp = qbOppAdjFor(fbsOpps.length ? fbsOpps : a.opponents);
        const adjRushCar = Math.max(0, a.rush_car - a.pbp_sacks_taken);
        const adjRushYds = a.rush_yds + a.pbp_sacks_taken * 6.5;
        const cleanPassPpa = a.ppa_pass_w > 0
          ? a.ppa_pass_sum / a.ppa_pass_w
          : (a.pbp_off_plays_ngt >= 5 ? clamp(a.pbp_off_epa_ngt / a.pbp_off_plays_ngt, -1.8, 1.8) : 0);
        const rawSucc = a.ngt_pass_plays > 0 ? a.ngt_pass_succ / a.ngt_pass_plays : 0.42;
        const succCov = clamp(a.ngt_pass_plays / Math.max(1, a.pass_att * 0.65), 0, 1);
        const ngtSucc = 0.42 + (rawSucc - 0.42) * succCov;
        const ypa = a.pass_att > 0 ? a.pass_yds / a.pass_att : 0;
        const comp = a.pass_att > 0 ? a.pass_comp / a.pass_att : 0;
        const passYpg = a.pass_yds / effGp;
        // Bayesian-shrunk turnover avoidance & passing TD rate (NO rushing TD double-count!)
        const shrunkIntRate = (a.pass_int + 2.0) / (a.pass_att + 75.0);
        const shrunkPassTdRate = (a.pass_td + 2.0) / (a.pass_att + 75.0);
        // Non-sack QB rushing strictly evaluated on EPA, explosives (10+/20+), and yds/G (NO rush TDs!)
        const rushPpa = a.ppa_rush_w > 0 ? a.ppa_rush_sum / a.ppa_rush_w : 0;
        const explRushPg = (a.pbp_expl_rush_10 + 1.5 * a.pbp_expl_rush_20) / effGp;
        const adjRushYpg = Math.max(0, adjRushYds) / effGp;
        return {
          passPpa: cleanPassPpa + qbOppAlpha * opp,
          ngtSucc: ngtSucc + 0.08 * opp,
          ypa: ypa + 0.70 * opp,
          comp,
          passYpg: passYpg + 26 * opp,
          intAvoid: -shrunkIntRate,
          passTdRate: shrunkPassTdRate + 0.008 * opp,
          rushPpa,
          explRushPg,
          adjRushYpg,
          adjRushCar,
          effPassAtt: a.pass_att,
          effWorkloadGp: effGp,
          fbsOpps
        };
      };
      const passPpaZ = zFromPool(list, base, getItemKey, x => calc(x).passPpa);
      const succZ = zFromPool(list, base, getItemKey, x => calc(x).ngtSucc);
      const ypaZ = zFromPool(list, base, getItemKey, x => calc(x).ypa);
      const compZ = zFromPool(list, base, getItemKey, x => calc(x).comp);
      const passYpgZ = zFromPool(list, base, getItemKey, x => calc(x).passYpg);
      const intAvoidZ = zFromPool(list, base, getItemKey, x => calc(x).intAvoid);
      const passTdZ = zFromPool(list, base, getItemKey, x => calc(x).passTdRate);
      const rPpaZ = zFromPool(list, base, getItemKey, x => calc(x).rushPpa);
      const rExpZ = zFromPool(list, base, getItemKey, x => calc(x).explRushPg);
      const rYpgZ = zFromPool(list, base, getItemKey, x => calc(x).adjRushYpg);

      for (const x of list) {
        const k = getKey(x.agg);
        const c = calc(x);
        // 100% pure passing base (v4.7 nudges passTd up and trims compPct to reward TD creation over dink-and-dunk)
        const pw = qbV47Enabled
          ? qbV47PassW
          : { ppa: 0.30, succ: 0.18, ypa: 0.14, comp: 0.10, ypg: 0.12, intAvoid: 0.10, passTd: 0.06 };
        const passProdZ = clamp(
          pw.ppa * (passPpaZ.get(k) ?? 0) +
          pw.succ * (succZ.get(k) ?? 0) +
          pw.ypa * (ypaZ.get(k) ?? 0) +
          pw.comp * (compZ.get(k) ?? 0) +
          pw.ypg * (passYpgZ.get(k) ?? 0) +
          pw.intAvoid * (intAvoidZ.get(k) ?? 0) +
          pw.passTd * (passTdZ.get(k) ?? 0),
          -3.0, 3.2
        );
        // Non-sack QB rushing vs other QBs (EPA + explosives + yds/G; ZERO rush TDs!), shrunk K_rush = 70
        const rawQbRushZ = 0.40 * (rPpaZ.get(k) ?? 0) + 0.35 * (rExpZ.get(k) ?? 0) + 0.25 * (rYpgZ.get(k) ?? 0);
        const shrunkQbRushZ = (c.adjRushCar * rawQbRushZ) / (c.adjRushCar + 70);
        // Strictly floored & capped additive rushing bonus (v4.3: [0, +0.30z], v4.7: [0, +0.42z])
        const rWeight = qbV47Enabled ? qbV47RushWeight : 0.22;
        const rCap = qbV47Enabled ? qbV47RushCap : 0.30;
        const rushProdZ = clamp(Math.max(0, rWeight * shrunkQbRushZ), 0, rCap);
        const prodZ = clamp(passProdZ + rushProdZ, -3.0, qbV47Enabled ? 3.55 : 3.4);

        pushScored({
          season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
          pos: 'QB', subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
          prodZ, passAtt: c.effPassAtt, passProdZ, nonSackPassZ: passProdZ,
          rushAtt: x.agg.rush_car, adjRushAtt: c.adjRushCar, rushProdZ,
          effWorkloadGp: qbV47Enabled ? c.effWorkloadGp : undefined,
          teamGames: x.tg, defPd: 0, defTot: 0, opponents: c.fbsOpps.length ? c.fbsOpps : x.agg.opponents
        });
      }
    }

    // --- RB (v4.5: fractional workload_gp + 100% pure rushing base + capped rec/ret bonus + RB-only relYpc + option norm) ---
    {
      const rbMult = nqAlpha.rb ?? 1.0;
      const list = byPos.RB.filter(x => x.agg.rush_car + x.agg.rec >= 4);
      const qual = list.filter(x => x.agg.gp >= (s === targetSeason && throughWeek <= 3 ? 1 : 2) && x.snapsPg >= STARTER_SNAPS_THRESHOLD.RB);
      const base = qual.length >= 10 ? qual : list;

      if (!rbV45Enabled) {
        const calc = (x: typeof list[number]) => {
          const { a, fbsOpps, effGp } = getWeightedEff(x.agg);
          const oppList = fbsOpps.length ? fbsOpps : a.opponents;
          const oppRush = nonQbOppAdjFor(oppList, 'rushDef');
          const oppPass = nonQbOppAdjFor(oppList, 'passDef');
          const rushShare = (a.rush_yds + a.rec_yds) > 0 ? clamp(a.rush_yds / Math.max(1, a.rush_yds + a.rec_yds), 0, 1) : 0.85;
          const oppScrim = rushShare * oppRush + (1 - rushShare) * oppPass;
          const scrimYpg = (a.rush_yds + a.rec_yds) / effGp + 16 * rbMult * oppScrim;
          const rushPpa = (a.ppa_rush_w > 0 ? a.ppa_rush_sum / a.ppa_rush_w : 0) + 0.16 * rbMult * oppRush;
          const ngtSucc = (a.ngt_rush_plays > 0 ? a.ngt_rush_succ / a.ngt_rush_plays : 0.42) + 0.05 * rbMult * oppRush;
          const explPg = (a.pbp_expl_rush_10 + 1.5 * a.pbp_expl_rush_20) / effGp;
          const tCars = wTRc.get(a.team) || tRc.get(a.team) || 0;
          const tYds = wTRy.get(a.team) || tRy.get(a.team) || 0;
          const othCar = tCars - a.rush_car;
          const othYpc = othCar >= 15 ? (tYds - a.rush_yds) / othCar : 4.5;
          const myYpc = a.rush_car > 0 ? a.rush_yds / a.rush_car : othYpc;
          const relYpc = (myYpc - othYpc) * (a.rush_car / (a.rush_car + 30));
          const recPg = a.rec / effGp;
          const retBonus = clamp(((a.pr_yds + a.kr_yds) / effGp) / 80 * 0.20 + ((a.pr_td + a.kr_td) / effGp) * 0.6, 0, 0.25);
          return { scrimYpg, rushPpa, ngtSucc, explPg, relYpc, recPg, retBonus };
        };
        const syZ = zFromPool(list, base, getItemKey, x => calc(x).scrimYpg);
        const rpZ = zFromPool(list, base, getItemKey, x => calc(x).rushPpa);
        const nsZ = zFromPool(list, base, getItemKey, x => calc(x).ngtSucc);
        const exZ = zFromPool(list, base, getItemKey, x => calc(x).explPg);
        const ryZ = zFromPool(list, base, getItemKey, x => calc(x).relYpc);
        const rcZ = zFromPool(list, base, getItemKey, x => calc(x).recPg);

        for (const x of list) {
          const k = getKey(x.agg);
          const c = calc(x);
          const prodZ = clamp(
            0.28 * (syZ.get(k) ?? 0) + 0.20 * (rpZ.get(k) ?? 0) + 0.14 * (nsZ.get(k) ?? 0) +
            0.14 * (exZ.get(k) ?? 0) + 0.14 * (ryZ.get(k) ?? 0) + 0.10 * (rcZ.get(k) ?? 0) + c.retBonus,
            -3, 3.2
          );
          pushScored({
            season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
            pos: 'RB', subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
            prodZ, passAtt: 0, passProdZ: 0, rushAtt: x.agg.rush_car, rushProdZ: prodZ,
            teamGames: x.tg, defPd: 0, defTot: 0
          });
        }
      } else {
        // v4.5 RB-only team rushing totals (explicitly excludes QB scrambles & WR sweeps!)
        const rbGTSeason = rbGameTouchesBySeason.get(s);
        const rbOESeason = rbOppEffBySeason.get(s);
        const rbOnlyCars = new Map<string, number>();
        const rbOnlyYds = new Map<string, number>();
        let poolExplNum = 0;
        let poolExplDen = 0;
        for (const x of list) {
          const { a } = getWeightedEff(x.agg);
          rbOnlyCars.set(a.team, (rbOnlyCars.get(a.team) || 0) + a.rush_car);
          rbOnlyYds.set(a.team, (rbOnlyYds.get(a.team) || 0) + a.rush_yds);
          if (qual.includes(x) && a.rush_car > 0) {
            if (rbV46cEnabled) {
              const gKey = x.agg.cfbd_id ? `${x.agg.team}|id:${x.agg.cfbd_id}` : `${x.agg.team}|n:${normName(x.agg.name)}`;
              const oe = rbOESeason?.get(gKey);
              poolExplNum += oe ? oe.expl_pts : (a.pbp_expl_rush_10 + 1.0 * a.pbp_expl_rush_20);
              poolExplDen += oe ? oe.rush_car_w : a.rush_car;
            } else {
              poolExplNum += a.pbp_expl_rush_10 + 0.5 * a.pbp_expl_rush_20;
              poolExplDen += a.rush_car;
            }
          }
        }
        const priorExplRate = poolExplDen > 0 ? poolExplNum / poolExplDen : 0.14;

        const calcWgp = (rawA: AggSeasonPlayer, fallbackEffGp: number) => {
          const gKey = rawA.cfbd_id ? `${rawA.team}|id:${rawA.cfbd_id}` : `${rawA.team}|n:${normName(rawA.name)}`;
          const gm = rbGTSeason?.get(gKey);
          if (!gm || gm.size === 0) return fallbackEffGp;
          const rows = [...gm.values()];
          const sortedT = rows.map(g => g.touches).sort((a, b) => a - b);
          const healthyBase = sortedT.length >= 3
            ? sortedT[Math.min(sortedT.length - 1, Math.floor(sortedT.length * 0.60))]
            : sortedT[sortedT.length - 1];
          let sum = 0;
          for (const g of rows) {
            const frac = rows.length >= 3
              ? Math.min(1.0, g.touches / Math.max(4, 0.45 * healthyBase))
              : 1.0;
            sum += frac * (g.isFbs ? 1.0 : fcsWeight);
          }
          return Math.max(0.5, sum);
        };

        const calc = (x: typeof list[number]) => {
          const { a, fbsOpps, effGp } = getWeightedEff(x.agg);
          const effWgp = calcWgp(x.agg, effGp);
          const oppList = fbsOpps.length ? fbsOpps : a.opponents;
          const oppRush = nonQbOppAdjFor(oppList, 'rushDef');
          const oppPass = nonQbOppAdjFor(oppList, 'passDef');
          // Scheme / triple-option normalization for teams > 72% rush play share
          const tRush = tRc.get(a.team) || 0;
          const tPass = tPa.get(a.team) || 0;
          const teamRushShare = tRush / Math.max(1, tRush + tPass);
          const optDamp = teamRushShare > 0.72
            ? 1 - clamp((teamRushShare - 0.72) / 0.25, 0, 1) * 0.18
            : 1.0;
          // Mildly concave opponent-adjusted rushing yds/workload_gp (v4.6b: x^0.88 for historic workhorse separation!)
          const rawAdjRushYpg = Math.max(0, (a.rush_yds / effWgp) + 15 * rbMult * oppRush) * optDamp;
          const concaveRushYpg = Math.pow(rawAdjRushYpg, rbV46bEnabled ? 0.88 : 0.80);
          // Corrupted-PPA-guarded rush PPA + non-garbage-time success rate (v4.6c: opponent-weighted FBS games)
          const gKeyOe = x.agg.cfbd_id ? `${x.agg.team}|id:${x.agg.cfbd_id}` : `${x.agg.team}|n:${normName(x.agg.name)}`;
          const oe = rbV46cEnabled ? rbOESeason?.get(gKeyOe) : undefined;
          const rushPpa = oe && oe.ppa_rush_w > 0
            ? (oe.ppa_rush_sum / oe.ppa_rush_w) + 0.16 * rbMult * oppRush
            : (a.ppa_rush_w > 0 ? a.ppa_rush_sum / a.ppa_rush_w : 0) + 0.16 * rbMult * oppRush;
          const rawSucc = oe && oe.ngt_rush_plays > 0
            ? oe.ngt_rush_succ / oe.ngt_rush_plays
            : (a.ngt_rush_plays > 0 ? a.ngt_rush_succ / a.ngt_rush_plays : 0.42);
          const succCov = oe && oe.rush_car_w > 0
            ? clamp(oe.ngt_rush_plays / Math.max(1, oe.rush_car_w * 0.60), 0, 1)
            : clamp(a.ngt_rush_plays / Math.max(1, a.rush_car * 0.60), 0, 1);
          const ngtSucc = 0.42 + (rawSucc - 0.42) * succCov + 0.05 * rbMult * oppRush;
          // v4.6c: breakaway weighting using cached expl10 + 1.0*expl20 (v4_weekly lacks expl40/rush_long)
          const explPg = rbV46cEnabled
            ? (a.pbp_expl_rush_10 + 1.0 * a.pbp_expl_rush_20) / effWgp
            : (a.pbp_expl_rush_10 + 1.5 * a.pbp_expl_rush_20) / effWgp;
          // v4.6/v4.6c: Bayesian-shrunk explosive run RATE per carry (opponent-weighted in v4.6c)
          const explRate = rbV46cEnabled && oe && oe.rush_car_w > 0
            ? (oe.expl_pts + priorExplRate * 35) / (oe.rush_car_w + 35)
            : (a.pbp_expl_rush_10 + 0.5 * a.pbp_expl_rush_20 + priorExplRate * 35) / (a.rush_car + 35);
          // Light Bayesian-shrunk rushing TD rate (fumbles omitted: not cached in .cache/cfbd/v4_weekly/)
          const shrunkRushTdRate = (a.rush_td + 1.5) / (a.rush_car + 90) + 0.008 * rbMult * oppRush;
          // RB-only relative YPC (explicitly excludes QB scrambles & WR sweeps!)
          const othCar = (rbOnlyCars.get(a.team) || 0) - a.rush_car;
          const othYpc = othCar >= 25 ? ((rbOnlyYds.get(a.team) || 0) - a.rush_yds) / othCar : 4.7;
          const myYpc = a.rush_car > 0 ? a.rush_yds / a.rush_car : othYpc;
          const rawRelYpc = (myYpc - othYpc) * (a.rush_car / (a.rush_car + 45));
          const rbOnlyRelYpc = rbV46Enabled && rbRelYpcMode === 'floor0' ? Math.max(0, rawRelYpc) : rawRelYpc;
          // Receiving metrics (evaluated strictly vs RBs as capped additive bonus!)
          const recYpg = a.rec_yds / effWgp + 4.5 * oppPass;
          const recTdPg = a.rec_td / effWgp;
          const recPpa = a.ppa_all_w > 0 ? a.ppa_all_sum / a.ppa_all_w : 0;
          const ypr = a.rec > 0 ? a.rec_yds / a.rec : 0;
          // Tiny return bonus capped tightly at <= +0.08z
          const retBonus = clamp(((a.pr_yds + a.kr_yds) / effWgp) / 100 * 0.05 + ((a.pr_td + a.kr_td) / effWgp) * 0.06, 0, 0.08);
          return {
            effWgp, concaveRushYpg, rushPpa, ngtSucc, explPg, explRate, shrunkRushTdRate,
            rbOnlyRelYpc, recYpg, recTdPg, recPpa, ypr, retBonus,
            wRushCar: a.rush_car, recCount: a.rec, fbsOpps: oppList
          };
        };
        const cMap = new Map<string, ReturnType<typeof calc>>();
        for (const x of list) cMap.set(getKey(x.agg), calc(x));
        const softOutlier = (z: number) => z <= 2.2 ? Math.max(-3.5, z) : Math.min(3.5, 2.2 + 1.3 * Math.tanh((z - 2.2) / 1.5));
        const maxZ46b = rbV46bEnabled ? 3.8 : 3.2;
        const ryG = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.concaveRushYpg, maxZ46b);
        const rpZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.rushPpa);
        const nsZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.ngtSucc);
        const exRateZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.explRate);
        const exPgZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.explPg, maxZ46b);
        const exZ = rbV46Enabled && !rbV46bEnabled ? exRateZ : exPgZ;
        const tdZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.shrunkRushTdRate, maxZ46b);
        const rYpcZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.rbOnlyRelYpc);
        const recYZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recYpg);
        const recTdZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recTdPg);
        const recPpaZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recPpa);
        const yprZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.ypr);

        for (const x of list) {
          const k = getKey(x.agg);
          const c = cMap.get(k)!;
          // v4.6b/v4.6c: Efficiency-gated workhorse bonus (v4.6c decouples from linear oppRD double-tax!)
          const rpVal = rpZ.get(k) ?? 0;
          let workValBonusZ = 0;
          if (rbV46cEnabled) {
            const carriesPerWgp = c.wRushCar / c.effWgp;
            const teamRbCarryShare = c.wRushCar / Math.max(1, rbOnlyCars.get(x.agg.team) || 0);
            const effGate = clamp((rpVal + 0.25) / 0.85, 0, 1);
            const loadScore = clamp((carriesPerWgp - 11.5) / 14.0, 0, 1.35) * (0.70 + 0.30 * clamp(teamRbCarryShare / 0.65, 0, 1.2));
            workValBonusZ = clamp(0.26 * effGate * loadScore, 0, 0.32);
          } else if (rbV46bEnabled) {
            workValBonusZ = clamp(0.085 * Math.max(0, rpVal + 0.25) * Math.max(0, Math.sqrt(c.wRushCar / c.effWgp) - 3.0), 0, 0.30);
          }
          // 100% pure rushing base (bell-cows never lose grade for not catching checkdowns!)
          const rushBaseProd = rbV46bEnabled
            ? clamp(
                0.26 * rpVal +
                0.22 * (nsZ.get(k) ?? 0) +
                0.10 * clamp(exRateZ.get(k) ?? 0, -1.5, 2.0) +
                0.10 * softOutlier(exPgZ.get(k) ?? 0) +
                0.20 * softOutlier(ryG.get(k) ?? 0) +
                0.12 * softOutlier(tdZ.get(k) ?? 0) +
                workValBonusZ,
                -3.0, 3.6
              )
            : rbV46Enabled
            ? (rbRelYpcMode === 'drop'
                ? clamp(
                    0.26 * (rpZ.get(k) ?? 0) +
                    0.23 * (nsZ.get(k) ?? 0) +
                    0.20 * (exZ.get(k) ?? 0) +
                    0.19 * (ryG.get(k) ?? 0) +
                    0.12 * (tdZ.get(k) ?? 0),
                    -3.0, 3.2
                  )
                : clamp(
                    0.25 * (rpZ.get(k) ?? 0) +
                    0.20 * (nsZ.get(k) ?? 0) +
                    0.19 * (exZ.get(k) ?? 0) +
                    0.19 * (ryG.get(k) ?? 0) +
                    0.11 * (tdZ.get(k) ?? 0) +
                    0.06 * Math.max(0, rYpcZ.get(k) ?? 0),
                    -3.0, 3.2
                  ))
            : clamp(
                0.26 * (rpZ.get(k) ?? 0) +
                0.20 * (nsZ.get(k) ?? 0) +
                0.20 * (exZ.get(k) ?? 0) +
                0.20 * (ryG.get(k) ?? 0) +
                0.08 * (tdZ.get(k) ?? 0) +
                0.06 * (rYpcZ.get(k) ?? 0),
                -3.0, 3.2
              );
          // Floored, capped additive receiving bonus [0, +0.25z] shrunk on receptions
          const rawRecZ = rbV46Enabled
            ? 0.40 * (recTdZ.get(k) ?? 0) + 0.35 * (recYZ.get(k) ?? 0) + 0.25 * (0.50 * (recPpaZ.get(k) ?? 0) + 0.50 * (yprZ.get(k) ?? 0))
            : 0.50 * (recYZ.get(k) ?? 0) + 0.30 * (recTdZ.get(k) ?? 0) + 0.20 * (recPpaZ.get(k) ?? 0);
          const shrunkRecZ = rbV46Enabled
            ? (c.recCount * rawRecZ) / (c.recCount + 12)
            : (c.recCount * rawRecZ) / (c.recCount + 18);
          const recBonusZ = clamp(Math.max(0, (rbV46Enabled ? 0.28 : 0.22) * shrunkRecZ), 0, 0.25);
          const prodZ = clamp(rushBaseProd + recBonusZ + c.retBonus, -3.0, rbV46bEnabled ? 3.8 : 3.4);

          pushScored({
            season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
            pos: 'RB', subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
            prodZ, passAtt: 0, passProdZ: 0,
            rushAtt: x.agg.rush_car, wRushCar: c.wRushCar, rushProdZ: rushBaseProd,
            effWorkloadGp: c.effWgp, rbRushBaseZ: rushBaseProd,
            rbExplRateZ: exRateZ.get(k) ?? 0, rbExplPgZ: exPgZ.get(k) ?? 0, rbWorkValBonusZ: workValBonusZ,
            rbRecBonusZ: recBonusZ, rbRetBonusZ: c.retBonus,
            curRec: x.agg.rec, teamGames: x.tg, defPd: 0, defTot: 0, opponents: c.fbsOpps
          });
        }
      }
    }

    // --- WR & TE (v4.4 TE untouched; v4.8 WR true-talent overhaul behind enableWrV48) ---
    for (const pos of ['WR', 'TE'] as const) {
      const posMult = pos === 'WR' ? (nqAlpha.wr ?? 1.0) : (nqAlpha.te ?? 1.0);
      const list = byPos[pos].filter(x => x.agg.rec >= 2 || x.agg.pbp_targets >= 4);
      const qual = list.filter(x => x.agg.gp >= (s === targetSeason && throughWeek <= 3 ? 1 : 2) && x.snapsPg >= STARTER_SNAPS_THRESHOLD[pos]);
      const base = qual.length >= 10 ? qual : list;

      if (pos === 'WR' && wrV48Enabled) {
        // v4.8c: strictly zero-leakage preseason-anchored CB+S secondary talent map for season s
        // Uses ONLY season <= s roster DB recruits + season s-1 ridgePassDefZ (never reads season s WR or outcomes!)
        const preDbTalentZ = new Map<string, number>();
        if (wrV48cEnabled) {
          const rListS = s === targetSeason ? roster : (priorRosters[s] || []);
          const byTmDb = new Map<string, number[]>();
          for (const rp of rListS) {
            const pUpper = String(rp.position || '').toUpperCase().trim();
            if (!['CB', 'S', 'SAF', 'SS', 'FS', 'DB'].includes(pUpper)) continue;
            const recEntry = (rp.cfbd_id && recById.get(rp.cfbd_id)) ||
              (rp.home_state ? recByNameState.get(`${normName(rp.name)}|${String(rp.home_state).toUpperCase().trim()}`) : undefined);
            const rVal = recEntry && recEntry.year <= s ? (recEntry.rating - recMean) / recStd : -0.65;
            if (!byTmDb.has(rp.team)) byTmDb.set(rp.team, []);
            byTmDb.get(rp.team)!.push(rVal);
          }
          const rawDbTal = new Map<string, number>();
          const prevCtxS = seasonContexts[s - 1];
          const dbTeams = [...fbsForSeasonAll.size ? fbsForSeasonAll : new Set(byTmDb.keys())];
          for (const tm of dbTeams) {
            const vals = (byTmDb.get(tm) || []).sort((a, b) => b - a).slice(0, 6);
            const avgR = vals.length ? mean(vals) : -0.65;
            rawDbTal.set(tm, avgR);
          }
          const allDbVals = [...rawDbTal.values()];
          const dbM = allDbVals.length ? mean(allDbVals) : 0;
          const dbSd = allDbVals.length ? stdDev(allDbVals) : 1;
          for (const tm of dbTeams) {
            const rostZ = ((rawDbTal.get(tm) ?? -0.65) - dbM) / dbSd;
            const prevPdZ = prevCtxS?.ridgePassDefZ?.[tm] ?? 0;
            preDbTalentZ.set(tm, clamp(0.65 * rostZ + 0.35 * prevPdZ, -2.5, 2.5));
          }
        }
        const wrGLSeason = wrGameLoadBySeason.get(s);
        let poolExpl20 = 0;
        let poolRec = 0;
        for (const x of qual) {
          const { a } = getWeightedEff(x.agg);
          poolExpl20 += a.pbp_expl_rec_20;
          poolRec += a.rec;
        }
        const priorWrExplRate = poolRec > 0 ? poolExpl20 / poolRec : 0.16;

        const calcWrWgp = (rawA: AggSeasonPlayer, fallbackEffGp: number) => {
          const gm = wrGLSeason?.get(rawA);
          if (!gm || gm.size === 0 || gm.size < rawA.gp * 0.5) return fallbackEffGp;
          const rows = [...gm.values()];
          const sortedL = rows.map(g => g.load).sort((a, b) => a - b);
          const p60Load = sortedL.length >= 3
            ? sortedL[Math.min(sortedL.length - 1, Math.floor(sortedL.length * 0.60))]
            : sortedL[sortedL.length - 1];
          let sum = 0;
          for (const g of rows) {
            const frac = rows.length >= 3
              ? Math.min(1.0, g.load / Math.max(3, 0.45 * p60Load))
              : 1.0;
            sum += frac * (g.isFbs ? 1.0 : fcsWeight);
          }
          return Math.max(0.5, sum);
        };

        const calcWr = (x: typeof list[number]) => {
          const { a, fbsOpps, effGp } = getWeightedEff(x.agg);
          const effWgp = calcWrWgp(x.agg, effGp);
          const oppList = fbsOpps.length ? fbsOpps : a.opponents;
          const passDefOpp = nonQbOppAdjFor(oppList, 'passDef');
          const oppDbTalentZ = wrV48cEnabled && oppList.length
            ? mean(oppList.map(o => preDbTalentZ.get(o) ?? -0.85))
            : 0;
          const opp = wrV48cEnabled
            ? (1 - wrV48cDbWeight) * passDefOpp + wrV48cDbWeight * (oppDbTalentZ * posMult)
            : passDefOpp;
          const recYpg = a.rec_yds / effWgp + 13 * posMult * opp;
          const recTdPg = (a.rec_td + 0.5) / (effWgp + 1.5) + 0.10 * posMult * opp;
          const recPpa = (a.ppa_all_w > 0 ? a.ppa_all_sum / a.ppa_all_w : 0) + 0.15 * posMult * opp;
          // Cached receiving explosive field is strictly pbp_expl_rec_20 (no receiving 10+ field exists)
          const explPg = a.pbp_expl_rec_20 / effWgp + (wrV48cEnabled ? 0.10 * posMult * opp : 0);
          const explRate = (a.pbp_expl_rec_20 + priorWrExplRate * 20) / (a.rec + 20);
          // Shrunk opponent-adjusted yards per reception (dropped in v4.8c!)
          const ypr = (a.rec_yds + 12.5 * 18) / (a.rec + 18) + 1.2 * posMult * opp;
          // Tempered shareMix: damp low-pass-volume / weak-schedule sole-target inflation
          const teamPy = Math.max(600, wTPy.get(a.team) || tPy.get(a.team) || 2000);
          const teamPa = Math.max(100, wTPa.get(a.team) || tPa.get(a.team) || 300);
          const rawShareMix = 0.5 * (a.rec_yds / teamPa) + 0.5 * (a.rec_yds / teamPy);
          const shareTemper = clamp(teamPa / 330, 0.85, 1.10) * (1 + (wrV48cEnabled ? 0.12 : 0.08) * clamp(opp, -1.5, 1.5));
          const shareMix = rawShareMix * shareTemper;
          const volPg = (a.rec * 1.5 + a.pbp_targets * 0.5) / effWgp;
          // Tightly capped additive gadget + return bonus [0, +0.15z] (slashes old +0.90z return inflation!)
          const rushGadgetBonus = clamp((a.rush_yds / effWgp) / 20 * 0.08, 0, 0.10);
          const retBonus = clamp(((a.pr_yds + a.kr_yds) / effWgp) / 40 * 0.08 + (a.pr_td + a.kr_td) * 0.03, 0, 0.08);
          const apBonus = clamp(rushGadgetBonus + retBonus, 0, 0.15);
          return { effWgp, recYpg, recTdPg, recPpa, explPg, explRate, ypr, shareMix, volPg, apBonus, fbsRec: a.rec, fbsOpps: oppList, oppDbTalentZ };
        };
        const cMap = new Map<string, ReturnType<typeof calcWr>>();
        for (const x of list) cMap.set(getKey(x.agg), calcWr(x));
        const ypgZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recYpg);
        const tdZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recTdPg);
        const ppaZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recPpa);
        const exPgZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.explPg);
        const exRtZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.explRate);
        const yprZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.ypr);
        const shZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.shareMix);
        const volZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.volPg);

        for (const x of list) {
          const k = getKey(x.agg);
          const c = cMap.get(k)!;
          const wrWorkValBonusZ = 0;
          const explMix = 0.50 * clamp(exRtZ.get(k) ?? 0, -1.5, 2.0) + 0.50 * (exPgZ.get(k) ?? 0);
          const wYpr = (wrV48cEnabled && wrV48cVolSwap) ? 0.06 : 0.09;
          const wVol = (wrV48cEnabled && wrV48cVolSwap) ? 0.09 : 0.06;
          // v4.8c-lite: preserve proven v4.8b scoring backbone (no wrWorkValBonusZ, keeps ypr + explMix!)
          const wrBaseProdZ = clamp(
            0.26 * (ypgZ.get(k) ?? 0) +
            0.22 * (ppaZ.get(k) ?? 0) +
            0.15 * (tdZ.get(k) ?? 0) +
            0.14 * explMix +
            wYpr * (yprZ.get(k) ?? 0) +
            0.08 * (shZ.get(k) ?? 0) +
            wVol * (volZ.get(k) ?? 0),
            -3.0, 3.2
          );
          const prodZ = clamp(wrBaseProdZ + c.apBonus, -3.0, 3.35);
          pushScored({
            season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
            pos: 'WR', subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
            prodZ, passAtt: 0, passProdZ: 0, rushAtt: 0, rushProdZ: 0,
            effWorkloadGp: c.effWgp, curRec: x.agg.rec, fbsRec: c.fbsRec,
            wrBaseProdZ, wrApBonusZ: c.apBonus, wrWorkValBonusZ, wrOppDbTalentZ: c.oppDbTalentZ,
            teamGames: x.tg, defPd: 0, defTot: 0, opponents: c.fbsOpps
          });
        }
        continue;
      }

      if (pos === 'TE' && teV49Enabled) {
        const teGLSeason = wrGameLoadBySeason.get(s);
        const calcTeWgp = (rawA: AggSeasonPlayer, fallbackEffGp: number) => {
          const gm = teGLSeason?.get(rawA);
          if (!gm || gm.size === 0 || gm.size < rawA.gp * 0.5) return fallbackEffGp;
          const rows = [...gm.values()];
          const sortedL = rows.map(g => g.load).sort((a, b) => a - b);
          const p60Load = sortedL.length >= 3
            ? sortedL[Math.min(sortedL.length - 1, Math.floor(sortedL.length * 0.60))]
            : sortedL[sortedL.length - 1];
          let sum = 0;
          for (const g of rows) {
            const frac = rows.length >= 3
              ? Math.min(1.0, g.load / Math.max(2, 0.45 * p60Load))
              : 1.0;
            sum += frac * (g.isFbs ? 1.0 : fcsWeight);
          }
          return Math.max(0.5, sum);
        };
        const softTeOutlier = (z: number) => z <= 2.5 ? Math.max(-3.2, z) : Math.min(3.6, 2.5 + 1.1 * Math.tanh((z - 2.5) / 1.5));
        const calcTe = (x: typeof list[number]) => {
          const { a, fbsOpps, effGp } = getWeightedEff(x.agg);
          const effWgp = calcTeWgp(x.agg, effGp);
          const oppList = fbsOpps.length ? fbsOpps : a.opponents;
          const opp = nonQbOppAdjFor(oppList, 'passDef');
          const recYpg = a.rec_yds / effWgp + 13 * posMult * opp;
          const recTdPg = (a.rec_td + 0.5) / (effWgp + 1.5) + 0.10 * posMult * opp;
          const recPpa = (a.ppa_all_w > 0 ? a.ppa_all_sum / a.ppa_all_w : 0) + 0.15 * posMult * opp;
          const explPg = a.pbp_expl_rec_20 / effWgp;
          const volPg = (a.rec * 1.5 + a.pbp_targets * 0.5) / effWgp + 0.50 * posMult * opp;
          // Capped TE rushing / wildcat bonus [0, +0.25z] (zero penalty for 0-carry TEs!)
          const rushBonus = clamp((a.rush_yds / effWgp) / 14 * 0.14 + (a.rush_td / effWgp) * 0.35, 0, 0.25);
          return { effWgp, recYpg, recTdPg, recPpa, explPg, volPg, rushBonus, fbsRec: a.rec, fbsOpps: oppList };
        };
        const cMap = new Map<string, ReturnType<typeof calcTe>>();
        for (const x of list) cMap.set(getKey(x.agg), calcTe(x));
        const ypgZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recYpg, 4.0);
        const tdZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recTdPg);
        const ppaZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.recPpa);
        const exZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.explPg);
        const volZ = zFromPool(list, base, getItemKey, x => cMap.get(getKey(x.agg))!.volPg, 4.0);
        const wEx = clamp(teV49Ex20Weight, 0, 0.08);
        const wYpg = wEx === 0 ? 0.34 : 0.32;
        const wPpa = wEx === 0 ? 0.26 : 0.24;

        for (const x of list) {
          const k = getKey(x.agg);
          const c = cMap.get(k)!;
          const teBaseProdZ = clamp(
            wYpg * softTeOutlier(ypgZ.get(k) ?? 0) +
            wPpa * (ppaZ.get(k) ?? 0) +
            0.20 * (tdZ.get(k) ?? 0) +
            0.20 * softTeOutlier(volZ.get(k) ?? 0) +
            wEx * (exZ.get(k) ?? 0),
            -3.0, 3.6
          );
          const prodZ = clamp(teBaseProdZ + c.rushBonus, -3.0, 3.75);
          pushScored({
            season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
            pos: 'TE', subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
            prodZ, passAtt: 0, passProdZ: 0, rushAtt: 0, rushProdZ: 0,
            effWorkloadGp: c.effWgp, curRec: x.agg.rec, fbsRec: c.fbsRec,
            teBaseProdZ, teRushBonusZ: c.rushBonus,
            teamGames: x.tg, defPd: 0, defTot: 0, opponents: c.fbsOpps
          });
        }
        continue;
      }

      const calc = (x: typeof list[number]) => {
        const { a, fbsOpps, effGp } = getWeightedEff(x.agg);
        const oppList = fbsOpps.length ? fbsOpps : a.opponents;
        const opp = nonQbOppAdjFor(oppList, 'passDef');
        const recYpg = a.rec_yds / effGp + 13 * posMult * opp;
        const recTdPg = a.rec_td / effGp + 0.12 * posMult * opp;
        const recPpa = (a.ppa_all_w > 0 ? a.ppa_all_sum / a.ppa_all_w : 0) + 0.15 * posMult * opp;
        const explPg = a.pbp_expl_rec_20 / effGp;
        const teamPy = Math.max(600, wTPy.get(a.team) || tPy.get(a.team) || 2000);
        const teamPa = Math.max(100, wTPa.get(a.team) || tPa.get(a.team) || 300);
        const yptpa = a.rec_yds / teamPa;
        const yardShare = a.rec_yds / teamPy;
        const shareMix = 0.5 * yptpa + 0.5 * yardShare;
        // All-purpose + return bonus (rewards elite returners/playmakers like 2025 KC Concepcion)
        const apBonus = pos === 'WR'
          ? clamp(
              (a.rush_yds / effGp) / 20 * 0.15 +
              ((a.pr_yds + a.kr_yds) / effGp) / 30 * 0.35 +
              (a.pr_td + a.kr_td) * 0.25,
              0, 0.90
            )
          : 0;
        const volPg = (a.rec * 1.5 + a.pbp_targets * 0.5) / effGp;
        return { recYpg, recTdPg, recPpa, explPg, shareMix, apBonus, volPg };
      };
      const ypgZ = zFromPool(list, base, getItemKey, x => calc(x).recYpg);
      const tdZ = zFromPool(list, base, getItemKey, x => calc(x).recTdPg);
      const ppaZ = zFromPool(list, base, getItemKey, x => calc(x).recPpa);
      const exZ = zFromPool(list, base, getItemKey, x => calc(x).explPg);
      const shZ = zFromPool(list, base, getItemKey, x => calc(x).shareMix);
      const volZ = zFromPool(list, base, getItemKey, x => calc(x).volPg);

      for (const x of list) {
        const k = getKey(x.agg);
        const c = calc(x);
        const prodZ = pos === 'WR'
          ? clamp(
              0.30 * (ypgZ.get(k) ?? 0) + 0.18 * (tdZ.get(k) ?? 0) + 0.15 * (ppaZ.get(k) ?? 0) +
              0.15 * (exZ.get(k) ?? 0) + 0.15 * (shZ.get(k) ?? 0) + 0.07 * (volZ.get(k) ?? 0) + c.apBonus,
              -3, 3.2
            )
          : clamp(
              0.28 * (ypgZ.get(k) ?? 0) + 0.18 * (tdZ.get(k) ?? 0) + 0.22 * (ppaZ.get(k) ?? 0) +
              0.14 * (exZ.get(k) ?? 0) + 0.18 * (volZ.get(k) ?? 0),
              -3, 3.2
            );
        pushScored({
          season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
          pos, subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
          prodZ, passAtt: 0, passProdZ: 0, rushAtt: 0, rushProdZ: 0,
          teamGames: x.tg, defPd: 0, defTot: 0
        });
      }
    }

    // --- DEFENSE (v4.4 legacy / v5.2 DL / v5.3 LB / v5.4 CB / v5.5 S) ---
    for (const pos of DEF_GROUPS) {
      const list = byPos[pos].filter(x => x.vol >= 2);
      if (pos === 'DL') {
        const dlAlpha = nqAlpha.dl ?? 0.22;
        for (const sub of ['EDGE', 'IDL'] as const) {
          const sl = list.filter(x => x.sub === sub);
          const qual = sl.filter(x => x.agg.gp >= (s === targetSeason && throughWeek <= 3 ? 1 : 2) && x.snapsPg >= STARTER_SNAPS_THRESHOLD.DL);
          const base = qual.length >= 10 ? qual : sl;
          const sZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_sacks / effGp; });
          const hZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_hur / effGp; });
          const tZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_tfl / effGp; });
          const rsZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_def_run_stops / effGp; });
          const epaZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_def_epa / effGp; });
          const mpZ = zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_money_pressures / effGp; });
          const msZ = dlV52Enabled ? zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_money_stops / effGp; }) : new Map<string, number>();
          const pdZ = dlV52Enabled ? zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_pd / effGp; }) : new Map<string, number>();
          const stZ = dlV52Enabled ? zFromPool(sl, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_def_stops / effGp; }) : new Map<string, number>();

          for (const x of sl) {
            const k = getKey(x.agg);
            const { a, fbsOpps } = getWeightedEff(x.agg);
            const oppList = fbsOpps.length ? fbsOpps : a.opponents;
            const opp = sub === 'EDGE'
              ? nonQbOppAdjFor(oppList, 'passOff')
              : 0.65 * nonQbOppAdjFor(oppList, 'rushOff') + 0.35 * nonQbOppAdjFor(oppList, 'passOff');
            const teamRushDef = nonQbCtx?.ridgeRushDefZ?.[x.agg.team] ?? 0;
            const teamPassDef = nonQbCtx?.ridgePassDefZ?.[x.agg.team] ?? nonQbCtx?.ridgeDefZ?.[x.agg.team] ?? 0;
            let raw = 0;
            if (dlV52Enabled) {
              const tW = clamp(inputs.dlV52TeamDefW ?? 0.22, 0, 0.50);
              const indW = 1 - tW;
              // Zero pbp_def_run_stops (0% populated 2022–2024, r=-0.0156!) and zero raw tackle volume!
              const pbpOk = !defPbpDrop;
              const edgeInd = pbpOk
                ? 0.28 * (sZ.get(k) ?? 0) + 0.22 * (tZ.get(k) ?? 0) + 0.14 * (hZ.get(k) ?? 0) +
                  0.10 * (pdZ.get(k) ?? 0) + 0.10 * (mpZ.get(k) ?? 0) + 0.08 * (msZ.get(k) ?? 0) + 0.08 * (epaZ.get(k) ?? 0)
                : 0.38 * (sZ.get(k) ?? 0) + 0.30 * (tZ.get(k) ?? 0) + 0.18 * (hZ.get(k) ?? 0) + 0.14 * (pdZ.get(k) ?? 0);
              const idlInd = pbpOk
                ? 0.32 * (tZ.get(k) ?? 0) + 0.22 * (sZ.get(k) ?? 0) + 0.14 * (hZ.get(k) ?? 0) +
                  0.10 * (mpZ.get(k) ?? 0) + 0.08 * (pdZ.get(k) ?? 0) + 0.08 * (epaZ.get(k) ?? 0) + 0.06 * (stZ.get(k) ?? 0)
                : 0.42 * (tZ.get(k) ?? 0) + 0.28 * (sZ.get(k) ?? 0) + 0.18 * (hZ.get(k) ?? 0) + 0.12 * (pdZ.get(k) ?? 0);
              raw = sub === 'EDGE'
                ? indW * edgeInd + tW * (0.65 * teamPassDef + 0.35 * teamRushDef)
                : indW * idlInd + tW * (0.70 * teamRushDef + 0.30 * teamPassDef);
            } else {
              raw = sub === 'EDGE'
                ? 0.28 * (sZ.get(k) ?? 0) + 0.16 * (hZ.get(k) ?? 0) + 0.20 * (tZ.get(k) ?? 0) +
                  0.18 * (epaZ.get(k) ?? 0) + 0.10 * (mpZ.get(k) ?? 0) + 0.08 * teamPassDef
                : 0.28 * (rsZ.get(k) ?? 0) + 0.20 * (tZ.get(k) ?? 0) + 0.14 * ((sZ.get(k) ?? 0) + (hZ.get(k) ?? 0)) * 0.5 +
                  0.18 * (epaZ.get(k) ?? 0) + 0.20 * teamRushDef;
            }
            pushScored({
              season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
              pos: 'DL', subPos: sub, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
              prodZ: clamp(raw + dlAlpha * opp, -3, 3.2),
              passAtt: 0, passProdZ: 0, rushAtt: 0, rushProdZ: 0,
              teamGames: x.tg, defPd: x.agg.def_pd, defTot: x.agg.def_tot
            });
          }
        }
      } else {
        const posAlpha = pos === 'LB' ? (nqAlpha.lb ?? 0.22) : pos === 'CB' ? (nqAlpha.cb ?? 0.22) : (nqAlpha.s ?? 0.22);
        const upgraded = isDefUpgraded(pos);
        const qual = list.filter(x => x.agg.gp >= (s === targetSeason && throughWeek <= 3 ? 1 : 2) && x.snapsPg >= STARTER_SNAPS_THRESHOLD[pos]);
        const base = qual.length >= 10 ? qual : list;
        const stZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_def_stops / effGp; });
        const tZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_tfl / effGp; });
        const epaZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_def_epa / effGp; });
        const msZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_money_stops / effGp; });
        const pbuZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return (a.def_pd + a.pbp_pbu * 0.5) / effGp; });
        const intZ = zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return (a.def_int + a.pbp_int * 0.5) / effGp; });
        // Upgraded universal box-score disruption z-scores (zero pbp_pbu, zero def_tot/def_ast!)
        const skZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_sacks / effGp; }) : new Map<string, number>();
        const hurZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_hur / effGp; }) : new Map<string, number>();
        const mpZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.pbp_money_pressures / effGp; }) : new Map<string, number>();
        const pdOnlyZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_pd / effGp; }) : new Map<string, number>();
        const tdZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return a.def_td / effGp; }) : new Map<string, number>();
        // Bayesian-shrunk impact INT rate (avoids zero-skew blowups while preserving playmakers!)
        const intCleanZ = upgraded ? zFromPool(list, base, getItemKey, x => { const { a, effGp } = getWeightedEff(x.agg); return (a.def_int + a.pbp_int * 0.35 + a.def_td * 0.8) / (effGp + 1.5); }) : new Map<string, number>();

        for (const x of list) {
          const k = getKey(x.agg);
          const { a, fbsOpps } = getWeightedEff(x.agg);
          const oppList = fbsOpps.length ? fbsOpps : a.opponents;
          const opp = pos === 'LB'
            ? 0.60 * nonQbOppAdjFor(oppList, 'rushOff') + 0.40 * nonQbOppAdjFor(oppList, 'passOff')
            : pos === 'CB'
              ? nonQbOppAdjFor(oppList, 'passOff')
              : 0.65 * nonQbOppAdjFor(oppList, 'passOff') + 0.35 * nonQbOppAdjFor(oppList, 'rushOff');
          const teamRushDef = nonQbCtx?.ridgeRushDefZ?.[x.agg.team] ?? 0;
          const teamPassDef = nonQbCtx?.ridgePassDefZ?.[x.agg.team] ?? nonQbCtx?.ridgeDefZ?.[x.agg.team] ?? 0;
          const teamDef = nonQbCtx?.ridgeDefZ?.[x.agg.team] ?? 0;
          let raw = 0;
          let legRaw = 0;
          if (pos === 'LB') {
            legRaw = 0.30 * (stZ.get(k) ?? 0) + 0.18 * (tZ.get(k) ?? 0) + 0.20 * (epaZ.get(k) ?? 0) +
                     0.12 * (msZ.get(k) ?? 0) + 0.10 * ((pbuZ.get(k) ?? 0) + (intZ.get(k) ?? 0)) * 0.5 + 0.10 * teamRushDef;
            if (lbV53Enabled) {
              const tW = clamp(inputs.lbV53TeamDefW ?? 0.25, 0, 0.55);
              const indW = 1 - tW;
              // Zero tackle-sponge raw def_tot/def_ast! Havoc + EPA + money stops + coverage playmaking
              const ind = !defPbpDrop
                ? 0.22 * (tZ.get(k) ?? 0) + 0.20 * (skZ.get(k) ?? 0) + 0.12 * (hurZ.get(k) ?? 0) +
                  0.10 * (mpZ.get(k) ?? 0) + 0.10 * (msZ.get(k) ?? 0) + 0.10 * (epaZ.get(k) ?? 0) +
                  0.08 * (pdOnlyZ.get(k) ?? 0) + 0.08 * (intCleanZ.get(k) ?? 0)
                : 0.30 * (tZ.get(k) ?? 0) + 0.26 * (skZ.get(k) ?? 0) + 0.16 * (hurZ.get(k) ?? 0) +
                  0.14 * (pdOnlyZ.get(k) ?? 0) + 0.14 * (intCleanZ.get(k) ?? 0);
              raw = indW * ind + tW * (0.55 * teamRushDef + 0.45 * teamPassDef);
            } else {
              raw = legRaw;
            }
          } else if (pos === 'CB') {
            legRaw = 0.24 * (pbuZ.get(k) ?? 0) + 0.20 * (intZ.get(k) ?? 0) + 0.18 * (epaZ.get(k) ?? 0) +
                     0.12 * (stZ.get(k) ?? 0) + 0.26 * teamPassDef;
            if (cbV54Enabled) {
              const tW = clamp(inputs.cbV54TeamDefW ?? 0.38, 0, 0.60);
              const indW = 1 - tW;
              // Solves shutdown-corner paradox: ZERO def_tot/def_ast/def_solo, ZERO neg pbp_pbu!
              const ind = !defPbpDrop
                ? 0.26 * (intCleanZ.get(k) ?? 0) + 0.20 * (pdOnlyZ.get(k) ?? 0) + 0.18 * (epaZ.get(k) ?? 0) +
                  0.14 * (tdZ.get(k) ?? 0) + 0.12 * (tZ.get(k) ?? 0) + 0.10 * (msZ.get(k) ?? 0)
                : 0.38 * (intCleanZ.get(k) ?? 0) + 0.28 * (pdOnlyZ.get(k) ?? 0) + 0.18 * (tdZ.get(k) ?? 0) + 0.16 * (tZ.get(k) ?? 0);
              raw = indW * ind + tW * (0.80 * teamPassDef + 0.20 * teamDef);
            } else {
              raw = legRaw;
            }
          } else {
            legRaw = 0.24 * (stZ.get(k) ?? 0) + 0.20 * (intZ.get(k) ?? 0) + 0.16 * (pbuZ.get(k) ?? 0) +
                     0.16 * (epaZ.get(k) ?? 0) + 0.08 * (tZ.get(k) ?? 0) + 0.16 * teamPassDef;
            if (sV55Enabled) {
              const tW = clamp(inputs.sV55TeamDefW ?? 0.30, 0, 0.55);
              const indW = 1 - tW;
              // Coverage playmaking + run-support havoc (zero tackle-sponge def_tot/def_ast, zero pbp_pbu/run_stops!)
              const ind = !defPbpDrop
                ? 0.26 * (intCleanZ.get(k) ?? 0) + 0.18 * (epaZ.get(k) ?? 0) + 0.14 * (pdOnlyZ.get(k) ?? 0) +
                  0.12 * (mpZ.get(k) ?? 0) + 0.12 * (msZ.get(k) ?? 0) + 0.10 * (tZ.get(k) ?? 0) + 0.08 * (tdZ.get(k) ?? 0)
                : 0.38 * (intCleanZ.get(k) ?? 0) + 0.24 * (pdOnlyZ.get(k) ?? 0) + 0.20 * (tZ.get(k) ?? 0) + 0.18 * (tdZ.get(k) ?? 0);
              raw = indW * ind + tW * (0.70 * teamPassDef + 0.30 * teamRushDef);
            } else {
              raw = legRaw;
            }
          }
          pushScored({
            season: s, team: x.agg.team, cfbd_id: x.agg.cfbd_id, name: x.agg.name,
            pos, subPos: null, gp: x.agg.gp, vol: x.vol, estSnapsPg: x.snapsPg,
            prodZ: clamp(raw + posAlpha * opp, -3, 3.2),
            legacyDefProdZ: upgraded ? clamp(legRaw + 0.22 * opp, -3, 3.2) : undefined,
            passAtt: 0, passProdZ: 0, rushAtt: 0, rushProdZ: 0,
            teamGames: x.tg, defPd: x.agg.def_pd, defTot: x.agg.def_tot
          });
        }
      }
    }
  }

  // 6. OL unit efficiency z-scores (strictly <= maxPrior, or blended with currentSeasonContext if in-season)
  const fbsRoster = fbsTeams ? roster.filter(p => fbsTeams.has(p.team)) : roster;
  const rosterByTeam = new Map<string, V4RosterPlayer[]>();
  for (const p of fbsRoster) {
    if (!rosterByTeam.has(p.team)) rosterByTeam.set(p.team, []);
    rosterByTeam.get(p.team)!.push(p);
  }
  const teams = [...rosterByTeam.keys()].sort();

  const zFromTeamFn = (fn: (t: string) => number | null, invert = false) => {
    const raw = teams.map(t => fn(t));
    const ok = raw.filter((v): v is number => v !== null && Number.isFinite(v));
    const m = mean(ok);
    const s = stdDev(ok);
    const out: Record<string, number> = {};
    teams.forEach((t, i) => {
      const z = raw[i] !== null && Number.isFinite(raw[i]!) ? (raw[i]! - m) / s : 0;
      out[t] = invert ? -z : z;
    });
    return out;
  };
  const olLineYdsZ = zFromTeamFn(t => prevCtx?.advByTeam.get(t)?.off_line_yards ?? null);
  const olPwrZ = zFromTeamFn(t => prevCtx?.advByTeam.get(t)?.off_power_success ?? null);
  const olStuffZ = zFromTeamFn(t => prevCtx?.advByTeam.get(t)?.off_stuff_rate ?? null, true);
  const olSackZ = zFromTeamFn(t => {
    const ts = teamStatsMap.get(`${maxPrior}|${t}`);
    if (!ts || ts.sacksAllowed == null || ts.passAttempts <= 0) return null;
    return ts.sacksAllowed / (ts.passAttempts + ts.sacksAllowed);
  }, true);
  const olUnitEffZLegacy: Record<string, number> = {};
  const olUnitEffZ: Record<string, number> = {};
  for (const t of teams) {
    const priorRush = prevCtx?.ridgeRushOffZ[t] ?? 0;
    const priorPass = prevCtx?.ridgePassOffZ?.[t] ?? 0;
    const curRush = currentSeasonContext?.ridgeRushOffZ?.[t];
    const curPass = currentSeasonContext?.ridgePassOffZ?.[t];
    const wCurOl = clamp(throughWeek / 10, 0, 0.7);
    const rushEff = throughWeek > 0 && curRush !== undefined
      ? wCurOl * curRush + (1 - wCurOl) * priorRush
      : priorRush;
    const passEff = throughWeek > 0 && curPass !== undefined
      ? wCurOl * curPass + (1 - wCurOl) * priorPass
      : priorPass;
    olUnitEffZLegacy[t] = 0.45 * rushEff + 0.25 * olLineYdsZ[t] + 0.15 * olPwrZ[t] + 0.15 * olSackZ[t];
    if (!olV51Enabled || olV51EffMode === 'v50') {
      olUnitEffZ[t] = olUnitEffZLegacy[t];
    } else if (olV51EffMode === 'pass_plus') {
      olUnitEffZ[t] = 0.30 * rushEff + 0.20 * passEff + 0.15 * olLineYdsZ[t] + 0.10 * olPwrZ[t] + 0.10 * olStuffZ[t] + 0.15 * olSackZ[t];
    } else {
      olUnitEffZ[t] = 0.35 * rushEff + 0.25 * passEff + 0.20 * olLineYdsZ[t] + 0.20 * olSackZ[t];
    }
  }

  // 7. Combine multi-season history for each rostered player on targetSeason
  type InternalPlayer = {
    roster: V4RosterPlayer;
    pos: EnginePositionGroup;
    subPos: 'EDGE' | 'IDL' | null;
    year: number;
    priorZ: number;
    prodZ: number | null;
    playerZ: number;
    careerVol: number;
    curGp: number;
    teamGames: number;
    estSnapsPg: number;
    depthScore: number;
    isTransfer: boolean;
    prevTeam: string | null;
    injuryLimited: boolean;
    priorStarter: boolean;
    // v4.1 / v4.2 / v4.3 QB metadata
    curPassAtt: number;
    curAdjRushAtt: number;
    priorPassAtt: number;
    nonSackPassZ: number;
    passBaseZ?: number;
    rushBonusZ?: number;
    youthAdjZ?: number;
    offCoachVotZ?: number;
    curOpponents?: string[];
    priorOpponents?: string[];
    supportingCastZ?: number;
    avgOppRosterTalentZ?: number;
    relativeCastZ?: number;
    absCastTaper?: number;
    qbQualityGate?: number;
    supportAdjZ?: number;
    olReliefZ?: number;
    // v4.5 RB metadata
    curRushCar?: number;
    curRec?: number;
    priorRushCar?: number;
    effWorkloadGp?: number;
    rbRushBaseZ?: number;
    rbExplRateZ?: number;
    rbExplPgZ?: number;
    rbWorkValBonusZ?: number;
    rbRecBonusZ?: number;
    rbRetBonusZ?: number;
    rbYouthAdjZ?: number;
    rbOwnRunCastZ?: number;
    rbRelRunCastZ?: number;
    rbQualityGate?: number;
    rbSupportAdjZ?: number;
    // v4.8 WR metadata
    curFbsRec?: number;
    priorRec?: number;
    wrProdBaseZ?: number;
    wrApBonusZ?: number;
    wrYouthAdjZ?: number;
    wrWorkValBonusZ?: number;
    wrOppDbTalentZ?: number;
    wrOwnCastZ?: number;
    wrRelCastZ?: number;
    wrQualityGate?: number;
    wrSupportAdjZ?: number;
    wrTaperDir?: 'up' | 'down' | 'none';
    wrDiffSchoolDisc?: number;
    // v4.9 TE metadata
    teProdBaseZ?: number;
    teRushBonusZ?: number;
    teYouthAdjZ?: number;
    teOwnCastZ?: number;
    teRelCastZ?: number;
    teQualityGate?: number;
    teSupportAdjZ?: number;
    teDiffSchoolDisc?: number;
    teTaperDir?: 'up' | 'down' | 'none';
    // v5.1 isolation fields so OL/DEF upgrades never drift locked QB/RB/WR/TE Step 7b cast adjustments
    legacyPriorZ?: number;
    legacyPlayerZ?: number;
    legacyDepthScore?: number;
  };

  const allByTeamPos = new Map<string, Partial<Record<EnginePositionGroup, InternalPlayer[]>>>();
  const unitRosterRaw = new Map<string, Partial<Record<EnginePositionGroup, number>>>();
  const targetTGames = teamGamesBySeason.get(targetSeason) || new Map<string, number>();

  for (const team of teams) {
    const tPlayers = rosterByTeam.get(team) || [];
    const byPos = new Map<EnginePositionGroup, InternalPlayer[]>();
    for (const pos of ALL_GROUPS) byPos.set(pos, []);
    const tG = throughWeek > 0 ? Math.max(1, targetTGames.get(team) || 1) : 0;

    for (const p of tPlayers) {
      const rec = lookupRecruit(p);
      const nk = normName(p.name);
      const rawHist = (p.cfbd_id && scoredById.get(p.cfbd_id))
        ? scoredById.get(p.cfbd_id)!
        : (scoredByName.get(nk) || []).filter(h => h.team === team || h.season <= maxPrior);
      const validHist = rawHist.filter(h => h.season >= minSeason && (h.season < targetSeason || (throughWeek > 0 && h.season === targetSeason)));

      const histDefPd = validHist.reduce((s, h) => s + h.defPd, 0);
      const histDefTot = validHist.reduce((s, h) => s + h.defTot, 0);
      const pos = classifyBasePos(p.position, rec.recruitPos, p.weight, histDefPd, histDefTot, p.name);
      if (!pos) continue;

      const subPos = pos === 'DL' ? classifyDlSubRole(p.position, rec.recruitPos, p.weight) : null;
      const eYr = (p.cfbd_id ? earliestYrById.get(p.cfbd_id) : undefined) ?? earliestYrByName.get(nk);
      let yr = p.year != null && p.year >= 1 && p.year <= 6 ? p.year : 1;
      if (rec.recruitYear != null) yr = Math.max(yr, clamp(targetSeason - rec.recruitYear + 1, 1, 6));
      if (eYr != null) yr = Math.max(yr, clamp(targetSeason - eYr + 1, 1, 6));

      const prevTeam = (p.cfbd_id ? prevTeamById.get(p.cfbd_id) : undefined) || prevTeamByName.get(nk) || null;
      const isTransfer = Boolean(prevTeam && prevTeam !== team);
      const academy = isServiceAcademy(team);

      if (pos === 'OL') {
        const yrsOnTeam = (p.cfbd_id ? rosterYearsByTeamId.get(`${team}|${p.cfbd_id}`) : undefined) ?? rosterYearsByTeamName.get(`${team}|${nk}`) ?? 0;
        const retSameTeam = Boolean((p.cfbd_id && prevOlIdsByTeam.get(team)?.has(p.cfbd_id)) || prevOlNamesByTeam.get(team)?.has(nk));
        const maturity = olMaturityBump(yr);
        const contBoost = retSameTeam ? 0.35 : yrsOnTeam >= 1 ? 0.20 : 0;
        let olXferBoost = 0;
        if (depthV5Enabled && isTransfer && yrsOnTeam === 0 && prevTeam) {
          const prevIsP4 = isP4Team(prevTeam, maxPrior);
          olXferBoost = prevIsP4
            ? (yr >= 4 ? 0.25 : yr === 3 ? 0.18 : 0.08)
            : (yr >= 4 ? 0.12 : yr === 3 ? 0.06 : 0.00);
        }
        // Locked v5.0 OL prior/score kept solely for Step 7b non-OL cast isolation (0.000000 drift!)
        let olPriorLeg = rec.basePriorZ;
        if (isTransfer && prevTeam && olUnitEffZLegacy[prevTeam] !== undefined) {
          olPriorLeg = 0.65 * clamp(olUnitEffZLegacy[prevTeam] - 0.25 * clamp(getTierShift(prevTeam, team), -1.5, 1.5), -2.5, 2.5) + 0.35 * rec.basePriorZ;
        }
        const olScoreLeg = olPriorLeg + maturity + contBoost;

        const rawBasePrior = olV51Enabled ? clamp(rec.basePriorZ, -1.00, 1.25) : rec.basePriorZ;
        let olPrior = rawBasePrior;
        if (isTransfer && prevTeam && olUnitEffZ[prevTeam] !== undefined) {
          if (olV51Enabled) {
            const upShift = Math.max(0, clamp(getTierShift(prevTeam, team), 0, 1.5));
            olPrior = clamp(0.65 * clamp(olUnitEffZ[prevTeam] - 0.25 * upShift, -1.5, 1.5) + 0.35 * rawBasePrior, -1.00, 1.25);
          } else {
            olPrior = olPriorLeg;
          }
        }
        // v5.1: Two-stage walk-on / unranked OL prior reset for proven returning linemen
        if (olV51Enabled && olPrior < 0) {
          const teamLineAnchor = clamp(0.45 * (olUnitEffZ[team] ?? 0), -0.35, 0.75);
          if (retSameTeam && yrsOnTeam >= 2) {
            olPrior = clamp(Math.max(olPrior, teamLineAnchor), -0.35, 1.25);
          } else if (retSameTeam && yrsOnTeam >= 1) {
            olPrior = Math.max(olPrior, -0.45);
          }
        }
        const olScore = olPrior + maturity + contBoost;
        byPos.get('OL')!.push({
          roster: p, pos: 'OL', subPos: null, year: yr, priorZ: round3(olPrior), prodZ: null,
          playerZ: round3(olScore), careerVol: yrsOnTeam * 30, curGp: tG, teamGames: tG,
          estSnapsPg: 0, depthScore: olScore + olXferBoost, isTransfer, prevTeam: isTransfer ? prevTeam : null,
          injuryLimited: false, priorStarter: retSameTeam && yr >= 2,
          curPassAtt: 0, curAdjRushAtt: 0, priorPassAtt: 0, nonSackPassZ: 0,
          legacyPriorZ: round3(olPriorLeg), legacyPlayerZ: round3(olScoreLeg), legacyDepthScore: olScoreLeg + olXferBoost
        });
        continue;
      }

      // Skill & Defense: blend strictly point-in-time history across [S-3 .. S]
      let wVol = 0, wProd = 0, wPassAtt = 0, wPassProd = 0, wRushBonusSum = 0, wRushAtt = 0, wRushProd = 0;
      let wRbRushCar = 0, wRbRushProd = 0, wRbExplSum = 0, wRbExplPgSum = 0, wRbWorkValSum = 0, wRbRecBonusSum = 0, wRbRecW = 0, wRbRetBonusSum = 0;
      let priorYearRbRecBonus = 0;
      let curRushCar = 0, curWRushCar = 0, curRec = 0, priorRushCar = 0, priorSeasonRushCar = 0, curEffWgp = 0;
      let curFbsRec = 0, priorFbsRec = 0, priorSeasonFbsRec = 0, curWrEffWgp = 0;
      let curWrVol = 0, curWrProd = 0, curWrApSum = 0, curWrBaseProd = 0;
      let priorDecWrVol = 0, priorDecWrProd = 0, priorDecWrApSum = 0, priorDecWrBaseProd = 0;
      let priorOnlyWrW = 0, priorOnlyWrProd = 0;
      let wrWorkValSum = 0, wrOppDbSum = 0, wrOppDbW = 0, wrMaxDiffDisc = 1.0, wrHasProvenP4Xfer = false;
      let curTeEffWgp = 0, curTeVol = 0, curTeProd = 0, curTeBaseProd = 0, curTeRushSum = 0;
      let priorDecTeVol = 0, priorDecTeProd = 0, priorDecTeBaseProd = 0, priorDecTeRushSum = 0;
      let priorOnlyTeW = 0, priorOnlyTeProd = 0, teMaxDiffDisc = 1.0, teHasProvenP4Xfer = false;
      let defHasProvenP4Xfer = false, defPriorVolTot = 0, defCurVolTot = 0, defPriorOnlyW = 0, defPriorOnlyProd = 0;
      let priorOnlyRushW = 0, priorOnlyRushProd = 0;
      let curGp = 0, curSnapsPg = 0, prevSnapsPg = 0, prevGp = 0, prevProd = 0, prevStarter = false;
      let curPassAtt = 0, curAdjRushAtt = 0, priorPassAtt = 0, priorSeasonPassAtt = 0, curQbEffWgp = 0;
      let curQbPassProd = 0, curQbRushBonusSum = 0, curQbNonSackZ = 0, curQbNonSackW = 0;
      let priorDecQbAtt = 0, priorDecQbPassProd = 0, priorDecQbRushBonusW = 0, priorDecQbRushBonusSum = 0;
      let priorDecQbNonSackZ = 0, priorDecQbNonSackW = 0;
      let priorOnlyPassW = 0, priorOnlyPassProd = 0, wNonSackZ = 0, wNonSackW = 0;
      let curOpponents: string[] = [];
      let priorOpponents: string[] = [];
      let careerVol = 0;
      for (const h of validHist) {
        if (h.pos !== pos && !(DEF_GROUPS.includes(h.pos) && DEF_GROUPS.includes(pos))) continue;
        const lag = targetSeason - h.season;
        // v4.3/v4.5/v4.6/v4.8: multi-year decay (v4.8 WR: 1.00 / 0.55 / 0.25 / 0.10)
        const rw = (pos === 'QB' ? QB_RECENCY_BY_LAG[lag]
          : (pos === 'RB' && rbV45Enabled) ? (rbV46Enabled ? RB_RECENCY_BY_LAG_V46[lag] : RB_RECENCY_BY_LAG[lag])
          : ((pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled)) ? WR_RECENCY_BY_LAG_V48[lag]
          : RECENCY_BY_LAG[lag]) ?? 0;
        if (rw <= 0) continue;
        // v4.1/v4.5/v4.8/v4.9/v5.2+: NEVER apply tierShift to current-season stats, and cap downward P4->G5 bonus at 0!
        const defUp = isDefUpgraded(pos);
        const rawShift = h.season < targetSeason && h.team !== team ? getTierShift(h.team, team) : 0;
        const tPenalty = (pos === 'QB' || (pos === 'RB' && rbV45Enabled) || (pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled) || defUp)
          ? 0.22 * clamp(Math.max(0, rawShift), 0, 1.5)
          : (h.team !== team ? 0.22 * clamp(rawShift, -1.5, 1.5) : 0);
        const useProdVal = (DEF_GROUPS.includes(pos) && h.legacyDefProdZ !== undefined && (!defUp || (pos !== 'S' && h.pos === 'S')))
          ? h.legacyDefProdZ
          : h.prodZ;
        const hProd = clamp(useProdVal - tPenalty, -3, (pos === 'WR' && wrV48Enabled) ? 3.35 : (pos === 'TE' && teV49Enabled) ? 3.75 : 3.2);
        const isWrDiffSchool = pos === 'WR' && wrV48Enabled && h.season < targetSeason && h.team !== team;
        const isTeDiffSchool = pos === 'TE' && teV49Enabled && h.season < targetSeason && h.team !== team;
        const isDefDiffSchool = defUp && h.season < targetSeason && h.team !== team;
        const isProvenP4ToP4Wr = isWrDiffSchool && wrV48cEnabled &&
          isP4Team(h.team, h.season) && isP4Team(team, targetSeason) &&
          (h.fbsRec ?? h.curRec ?? 0) >= 30;
        const isProvenP4ToP4Te = isTeDiffSchool &&
          isP4Team(h.team, h.season) && isP4Team(team, targetSeason) &&
          (h.fbsRec ?? h.curRec ?? 0) >= 15;
        const isProvenP4ToP4Def = isDefDiffSchool &&
          isP4Team(h.team, h.season) && isP4Team(team, targetSeason) &&
          h.gp >= 4 && h.estSnapsPg >= STARTER_SNAPS_THRESHOLD[pos];
        if (isProvenP4ToP4Wr) wrHasProvenP4Xfer = true;
        if (isProvenP4ToP4Te) teHasProvenP4Xfer = true;
        if (isProvenP4ToP4Def) defHasProvenP4Xfer = true;
        const wrSchoolDisc = isWrDiffSchool ? (isProvenP4ToP4Wr ? 0.90 : wrV48DiffSchoolDisc)
          : isTeDiffSchool ? (isProvenP4ToP4Te ? 0.90 : 0.45)
          : isDefDiffSchool ? (isProvenP4ToP4Def ? 0.90 : 0.55)
          : 1.0;
        if (isWrDiffSchool && (lag === 1 || wrMaxDiffDisc === 1.0)) wrMaxDiffDisc = wrSchoolDisc;
        if (isTeDiffSchool && (lag === 1 || teMaxDiffDisc === 1.0)) teMaxDiffDisc = wrSchoolDisc;
        const effV = h.vol * rw * wrSchoolDisc;
        wVol += effV;
        wProd += hProd * effV;
        careerVol += h.vol;
        if (defUp) {
          if (h.season === targetSeason) defCurVolTot += h.vol;
          else {
            defPriorVolTot += h.vol;
            defPriorOnlyW += effV;
            defPriorOnlyProd += hProd * effV;
          }
        }
        if (pos === 'TE' && teV49Enabled) {
          const hBase = clamp((h.teBaseProdZ ?? h.prodZ) - tPenalty, -3, 3.6);
          const hRush = clamp(h.teRushBonusZ ?? 0, 0, 0.25);
          if (h.season === targetSeason) {
            curFbsRec += h.fbsRec ?? h.curRec ?? 0;
            curRec += h.curRec ?? 0;
            curTeEffWgp = Math.max(curTeEffWgp, h.effWorkloadGp ?? h.gp);
            curTeVol += effV;
            curTeProd += hProd * effV;
            curTeBaseProd += hBase * effV;
            curTeRushSum += hRush * effV;
            if (h.opponents?.length) curOpponents.push(...h.opponents);
          } else {
            priorFbsRec += h.fbsRec ?? h.curRec ?? 0;
            priorDecTeVol += effV;
            priorDecTeProd += hProd * effV;
            priorDecTeBaseProd += hBase * effV;
            priorDecTeRushSum += hRush * effV;
            priorOnlyTeW += effV;
            priorOnlyTeProd += hProd * effV;
            if (h.season === maxPrior) {
              priorSeasonFbsRec += h.fbsRec ?? h.curRec ?? 0;
              if (h.opponents?.length) priorOpponents.push(...h.opponents);
            }
          }
        }
        if (pos === 'WR' && wrV48Enabled) {
          const hBase = clamp((h.wrBaseProdZ ?? h.prodZ) - tPenalty, -3, 3.2);
          const hAp = clamp(h.wrApBonusZ ?? 0, 0, 0.15);
          wrWorkValSum += (h.wrWorkValBonusZ ?? 0) * effV;
          if (h.wrOppDbTalentZ !== undefined) {
            wrOppDbSum += h.wrOppDbTalentZ * effV;
            wrOppDbW += effV;
          }
          if (h.season === targetSeason) {
            curFbsRec += h.fbsRec ?? h.curRec ?? 0;
            curRec += h.curRec ?? 0;
            curWrEffWgp = Math.max(curWrEffWgp, h.effWorkloadGp ?? h.gp);
            curWrVol += effV;
            curWrProd += hProd * effV;
            curWrBaseProd += hBase * effV;
            curWrApSum += hAp * effV;
            if (h.opponents?.length) curOpponents.push(...h.opponents);
          } else {
            priorFbsRec += h.fbsRec ?? h.curRec ?? 0;
            priorDecWrVol += effV;
            priorDecWrProd += hProd * effV;
            priorDecWrBaseProd += hBase * effV;
            priorDecWrApSum += hAp * effV;
            priorOnlyWrW += effV;
            priorOnlyWrProd += hProd * effV;
            if (h.season === maxPrior) {
              priorSeasonFbsRec += h.fbsRec ?? h.curRec ?? 0;
              if (h.opponents?.length) priorOpponents.push(...h.opponents);
            }
          }
        }
        if (pos === 'RB' && rbV45Enabled) {
          const effCar = h.wRushCar ?? h.rushAtt;
          if (effCar > 0) {
            // v4.6: 0.65x carry-weight discount on prior backup (<80 car) or former-school seasons
            const roleSchoolDisc = rbV46Enabled && h.season < targetSeason && (h.rushAtt < 80 || h.team !== team) ? 0.65 : 1.0;
            const wC = effCar * rw * roleSchoolDisc;
            wRbRushCar += wC;
            wRbRushProd += ((h.rbRushBaseZ ?? h.rushProdZ) - tPenalty) * wC;
            wRbExplSum += (h.rbExplRateZ ?? 0) * wC;
            wRbExplPgSum += (h.rbExplPgZ ?? 0) * wC;
            wRbWorkValSum += (h.rbWorkValBonusZ ?? 0) * wC;
            if (rbV46bEnabled) {
              // v4.6b: multi-year receiving skill stickiness weighted by decay (not drowned out by heavy carry load!)
              if (effCar >= 25 || (h.curRec ?? 0) > 0) {
                const rwRec = rw * roleSchoolDisc;
                wRbRecBonusSum += clamp(h.rbRecBonusZ ?? 0, 0, 0.25) * rwRec;
                wRbRecW += rwRec;
              }
              if (lag === 1) {
                priorYearRbRecBonus = Math.max(priorYearRbRecBonus, clamp(h.rbRecBonusZ ?? 0, 0, 0.25));
              }
            } else {
              wRbRecBonusSum += clamp(h.rbRecBonusZ ?? 0, 0, 0.25) * wC;
            }
            wRbRetBonusSum += clamp(h.rbRetBonusZ ?? 0, 0, 0.08) * wC;
            if (h.season === targetSeason) {
              curRushCar += h.rushAtt;
              curWRushCar += effCar;
              curRec += h.curRec ?? 0;
              curEffWgp = Math.max(curEffWgp, h.effWorkloadGp ?? h.gp);
              if (h.opponents?.length) curOpponents.push(...h.opponents);
            } else {
              priorRushCar += h.rushAtt;
              priorOnlyRushW += effCar * rw;
              priorOnlyRushProd += ((h.rbRushBaseZ ?? h.rushProdZ) - tPenalty) * effCar * rw;
              if (h.season === maxPrior) {
                priorSeasonRushCar += h.rushAtt;
                if (h.opponents?.length) priorOpponents.push(...h.opponents);
              }
            }
          } else if (h.season === targetSeason) {
            curRec += h.curRec ?? 0;
            curEffWgp = Math.max(curEffWgp, h.effWorkloadGp ?? h.gp);
          }
        }
        if (pos === 'QB') {
          if (h.passAtt > 0) {
            const isDiffSchool = h.season < targetSeason && h.team !== team;
            const qbSchoolDisc = (qbV47Enabled && isDiffSchool) ? qbV47DiffSchoolDisc : 1.0;
            const qbRushSchoolDisc = (qbV47Enabled && isDiffSchool) ? 0.50 : 1.0;
            const rCapLocal = qbV47Enabled ? qbV47RushCap : 0.30;
            const effPassW = h.passAtt * rw * qbSchoolDisc;
            const effRushBonusW = h.passAtt * rw * qbRushSchoolDisc;
            wPassAtt += effPassW;
            wPassProd += (h.passProdZ - tPenalty) * effPassW;
            wRushBonusSum += clamp(h.rushProdZ, 0, rCapLocal) * effRushBonusW;
            if (h.season === targetSeason) {
              curPassAtt += h.passAtt;
              curAdjRushAtt += h.adjRushAtt ?? 0;
              curQbEffWgp = Math.max(curQbEffWgp, h.effWorkloadGp ?? h.gp);
              curQbPassProd += (h.passProdZ - tPenalty) * h.passAtt;
              curQbRushBonusSum += clamp(h.rushProdZ, 0, rCapLocal) * h.passAtt;
              if (h.nonSackPassZ !== undefined) {
                curQbNonSackZ += h.nonSackPassZ * h.passAtt;
                curQbNonSackW += h.passAtt;
              }
              if (h.opponents?.length) curOpponents.push(...h.opponents);
            } else {
              priorPassAtt += h.passAtt;
              priorDecQbAtt += effPassW;
              priorDecQbPassProd += (h.passProdZ - tPenalty) * effPassW;
              priorDecQbRushBonusW += effRushBonusW;
              priorDecQbRushBonusSum += clamp(h.rushProdZ, 0, rCapLocal) * effRushBonusW;
              priorOnlyPassW += effPassW;
              priorOnlyPassProd += (h.passProdZ - tPenalty) * effPassW;
              if (h.nonSackPassZ !== undefined) {
                priorDecQbNonSackZ += h.nonSackPassZ * effPassW;
                priorDecQbNonSackW += effPassW;
              }
              if (h.season === maxPrior) {
                priorSeasonPassAtt += h.passAtt;
                if (h.opponents?.length) priorOpponents.push(...h.opponents);
              }
            }
            if (h.nonSackPassZ !== undefined) {
              wNonSackZ += h.nonSackPassZ * effPassW;
              wNonSackW += effPassW;
            }
          }
          if (h.rushAtt > 0) {
            const effRush = h.adjRushAtt ?? h.rushAtt;
            wRushAtt += effRush * rw;
            wRushProd += h.rushProdZ * effRush * rw;
          }
        }
        if (h.season === targetSeason) {
          curGp = Math.max(curGp, h.gp);
          curSnapsPg = Math.max(curSnapsPg, h.estSnapsPg);
        } else if (h.season === maxPrior) {
          prevGp = Math.max(prevGp, h.gp);
          prevSnapsPg = Math.max(prevSnapsPg, h.estSnapsPg);
          prevProd = hProd;
          if (h.gp >= 4 && h.estSnapsPg >= STARTER_SNAPS_THRESHOLD[pos]) prevStarter = true;
        }
      }

      // v4.7: Full-season breakout taper — once QB logs >= 300 cur FBS-weighted pass att, cap prior decayed weight <= 0.40 * curPassAtt
      let qbRushBonusDen = wPassAtt;
      if (pos === 'QB' && qbV47Enabled) {
        qbRushBonusDen = curPassAtt + priorDecQbRushBonusW;
        if (throughWeek > 0 && curPassAtt >= 300 && priorDecQbAtt > 0) {
          const maxPriorW = qbV47BreakoutTaper * curPassAtt;
          const taperScale = priorDecQbAtt > maxPriorW ? maxPriorW / priorDecQbAtt : 1.0;
          if (taperScale < 1.0) {
            wPassAtt = curPassAtt + priorDecQbAtt * taperScale;
            wPassProd = curQbPassProd + priorDecQbPassProd * taperScale;
            wNonSackZ = curQbNonSackZ + priorDecQbNonSackZ * taperScale;
            wNonSackW = curQbNonSackW + priorDecQbNonSackW * taperScale;
            const rTaper = priorDecQbRushBonusW > maxPriorW ? maxPriorW / priorDecQbRushBonusW : 1.0;
            wRushBonusSum = curQbRushBonusSum + priorDecQbRushBonusSum * rTaper;
            qbRushBonusDen = curPassAtt + priorDecQbRushBonusW * rTaper;
          }
        }
      }

      // v4.8/v4.8b: Full-season WR breakout taper — once WR logs >= 45 cur FBS-weighted rec, cap decayed prior vol <= taper * curWrVol
      // v4.8b: upward-only (`curProdZ > priorProdZ`) so down / bad-QB years keep multi-year stickiness!
      let wrBaseVol = wVol, wrBaseProdSum = curWrBaseProd + priorDecWrBaseProd, wrApSum = curWrApSum + priorDecWrApSum;
      let wrTaperDir: 'up' | 'down' | 'none' = 'none';
      if (pos === 'WR' && wrV48Enabled && throughWeek > 0 && curFbsRec >= 45 && curWrVol > 0 && priorDecWrVol > 0) {
        const curWrProdMean = curWrProd / curWrVol;
        const priorWrProdMean = priorDecWrProd / priorDecWrVol;
        const isUpwardBreakout = curWrProdMean > priorWrProdMean;
        const shouldTaper = !wrV48bEnabled || isUpwardBreakout;
        const maxPriorV = wrV48BreakoutTaper * curWrVol;
        const taperScale = priorDecWrVol > maxPriorV ? maxPriorV / priorDecWrVol : 1.0;
        if (taperScale < 1.0) {
          if (shouldTaper) {
            wrTaperDir = 'up';
            wVol = curWrVol + priorDecWrVol * taperScale;
            wProd = curWrProd + priorDecWrProd * taperScale;
            wrBaseVol = wVol;
            wrBaseProdSum = curWrBaseProd + priorDecWrBaseProd * taperScale;
            wrApSum = curWrApSum + priorDecWrApSum * taperScale;
          } else {
            wrTaperDir = 'down';
          }
        }
      }

      // v4.9: Upward-only TE breakout taper (keeps down/bad-QB seasons untapered!)
      let teBaseVol = wVol, teBaseProdSum = curTeBaseProd + priorDecTeBaseProd, teRushSum = curTeRushSum + priorDecTeRushSum;
      let teTaperDir: 'up' | 'down' | 'none' = 'none';
      if (pos === 'TE' && teV49Enabled && throughWeek > 0 && curFbsRec >= 28 && curTeVol > 0 && priorDecTeVol > 0) {
        const curTeProdMean = curTeProd / curTeVol;
        const priorTeProdMean = priorDecTeProd / priorDecTeVol;
        if (curTeProdMean > priorTeProdMean) {
          const maxPriorV = teV49BreakoutTaper * curTeVol;
          const taperScale = priorDecTeVol > maxPriorV ? maxPriorV / priorDecTeVol : 1.0;
          if (taperScale < 1.0) {
            teTaperDir = 'up';
            wVol = curTeVol + priorDecTeVol * taperScale;
            wProd = curTeProd + priorDecTeProd * taperScale;
            teBaseVol = wVol;
            teBaseProdSum = curTeBaseProd + priorDecTeBaseProd * taperScale;
            teRushSum = curTeRushSum + priorDecTeRushSum * taperScale;
          }
        } else {
          teTaperDir = 'down';
        }
      }

      // v4.1/v4.5/v4.7/v4.8/v4.9/v5.2+: Clamp bPri to [-1.00, +1.25] + two-stage walk-on reset!
      const defUpHere = isDefUpgraded(pos);
      const legacyBasePriorZ = rec.basePriorZ;
      let priorZ = ((pos === 'TE' && teV49Enabled) || defUpHere) ? clamp(rec.basePriorZ, -1.00, 1.25) : rec.basePriorZ;
      if (defUpHere && priorZ < 0) {
        const minV = MIN_QUALIFYING_VOL[pos];
        const p4Def = isP4Team(team, targetSeason);
        const totDefV = defCurVolTot + defPriorVolTot;
        if (defPriorVolTot >= minV * 2.5 || (defPriorVolTot >= minV * 1.5 && p4Def)) {
          const priorMeanDef = defPriorOnlyW > 0 ? defPriorOnlyProd / defPriorOnlyW : 0;
          priorZ = clamp(priorMeanDef * (defPriorVolTot / (defPriorVolTot + minV * 1.2)), -0.35, 1.25);
        } else if (totDefV >= minV * 2.5 || (totDefV >= minV * 1.5 && p4Def)) {
          priorZ = 0;
        } else if (totDefV >= minV * 1.1) {
          priorZ = Math.max(priorZ, -0.35);
        }
      } else if (pos === 'TE' && teV49Enabled && priorZ < 0) {
        const careerRecTot = curFbsRec + priorFbsRec;
        const p4Te = isP4Team(team, targetSeason);
        if (priorFbsRec >= 60 || (priorFbsRec >= 40 && p4Te)) {
          const priorCollegeMean = priorOnlyTeW > 0 ? priorOnlyTeProd / priorOnlyTeW : 0;
          priorZ = clamp(priorCollegeMean * (priorFbsRec / (priorFbsRec + 30)), -0.35, 1.25);
        } else if (careerRecTot >= 60 || (careerRecTot >= 40 && p4Te)) {
          priorZ = 0;
        } else if (careerRecTot >= 30) {
          priorZ = Math.max(priorZ, -0.35);
        }
      } else if (pos === 'QB' && priorZ < 0 && priorPassAtt >= 150 && priorOnlyPassW > 0) {
        const priorCollegeMean = priorOnlyPassProd / priorOnlyPassW;
        priorZ = clamp(priorCollegeMean * (priorPassAtt / (priorPassAtt + 120)), -0.35, 1.5);
      } else if (pos === 'QB' && qbV47Enabled && priorZ < 0 && (curPassAtt + priorPassAtt) >= 150) {
        // Breakout walk-on / low-recruit with 150+ real FBS pass attempts: reset obsolete negative HS prior to 0.0
        priorZ = 0;
      } else if (pos === 'RB' && rbV45Enabled && priorZ < 0 && priorRushCar >= 150 && priorOnlyRushW > 0) {
        const priorCollegeMean = priorOnlyRushProd / priorOnlyRushW;
        priorZ = clamp(priorCollegeMean * (priorRushCar / (priorRushCar + 100)), -0.35, 1.5);
      } else if (pos === 'RB' && rbV45Enabled && priorZ < 0 && (curRushCar + priorRushCar) >= 150) {
        // Breakout walk-on with 150+ real FBS carries: obsolete HS unranked tag anchors at starter avg (0.0)
        priorZ = 0;
      } else if (pos === 'WR' && wrV48cEnabled && priorZ < 0) {
        // v4.8c: Two-stage walk-on / unranked prior reset (stops 1-year G5 pop-ups jumping 5-star P4 WRs!)
        const careerRecTot = curFbsRec + priorFbsRec;
        const wrAvgDb = wrOppDbW > 0 ? wrOppDbSum / wrOppDbW : 0;
        if (priorFbsRec >= 90 || (priorFbsRec >= 55 && wrAvgDb >= 0.25)) {
          const priorCollegeMean = priorOnlyWrW > 0 ? priorOnlyWrProd / priorOnlyWrW : 0;
          priorZ = clamp(priorCollegeMean * (priorFbsRec / (priorFbsRec + 35)), -0.35, 1.5);
        } else if (careerRecTot >= 90 || (careerRecTot >= 55 && wrAvgDb >= 0.25)) {
          priorZ = 0;
        } else if (careerRecTot >= 45) {
          priorZ = Math.max(priorZ, -0.35);
        }
      } else if (pos === 'WR' && wrV48Enabled && priorZ < 0 && priorFbsRec >= 45 && priorOnlyWrW > 0) {
        const priorCollegeMean = priorOnlyWrProd / priorOnlyWrW;
        priorZ = clamp(priorCollegeMean * (priorFbsRec / (priorFbsRec + 35)), -0.35, 1.5);
      } else if (pos === 'WR' && wrV48Enabled && priorZ < 0 && (curFbsRec + priorFbsRec) >= 45) {
        // Breakout walk-on / low-recruit WR with 45+ real FBS-weighted receptions: reset obsolete HS prior to 0.0
        priorZ = 0;
      }

      const nonSackPassZ = wNonSackW > 0 ? clamp(wNonSackZ / wNonSackW, -3.0, 3.2) : priorZ;
      const preKeyQb = `${team}|QB|${normName(p.name)}`;
      const preRatingQb = inputs.preseasonLookup?.get(preKeyQb) ?? 75;
      const preKeyRb = `${team}|RB|${normName(p.name)}`;
      const preRatingRb = inputs.preseasonLookup?.get(preKeyRb) ?? 75;

      // v4.1/v4.5/v4.7/v4.8: Tighter LTD_GP injury protection for QBs, RBs & WRs!
      const rbEffWgpCheck = curEffWgp > 0 ? curEffWgp : curGp;
      const qbEffWgpCheck = curQbEffWgp > 0 ? curQbEffWgp : curGp;
      const wrEffWgpCheck = curWrEffWgp > 0 ? curWrEffWgp : curGp;
      const teEffWgpCheck = curTeEffWgp > 0 ? curTeEffWgp : curGp;
      const qbPassAttPerWgp = qbEffWgpCheck > 0 ? curPassAtt / Math.max(0.5, qbEffWgpCheck) : 0;
      const qbPassAttPerGp = curGp > 0 ? curPassAtt / curGp : 0;
      const wrRecPerIntGp = curGp > 0 ? curFbsRec / curGp : 0;
      const teRecPerIntGp = curGp > 0 ? curFbsRec / curGp : 0;
      const injuryLimited = (pos === 'QB' && qbV47Enabled)
        ? (
            throughWeek > 0 && tG >= 4 && qbEffWgpCheck < 0.72 * tG && (
              priorSeasonPassAtt >= 200 ||
              (qbEffWgpCheck >= 5 && qbPassAttPerGp >= 22)
            )
          )
        : pos === 'QB'
        ? (
            throughWeek > 0 && tG >= 4 && curGp < 0.65 * tG && (
              (preRatingQb >= 82 && (curPassAtt >= 60 || priorSeasonPassAtt >= 150)) ||
              priorSeasonPassAtt >= 150 ||
              (curGp >= 6 && curSnapsPg >= 28 && curPassAtt >= 100 && nonSackPassZ > 0.25)
            )
          )
        : (pos === 'WR' && wrV48Enabled)
          ? (
              // v4.8: close GP=0/2 & low-catch cameo LTD_GP loopholes (use integer curGp < 0.72 * tG so 10-12G starters aren't falsely flagged!)
              throughWeek > 0 && tG >= 4 &&
              wrEffWgpCheck >= 3.8 && curGp < 0.72 * tG &&
              wrRecPerIntGp >= 3.0 &&
              (priorSeasonFbsRec >= 35 || (curGp >= 4 && wrRecPerIntGp >= 3.5))
            )
        : (pos === 'TE' && teV49Enabled)
          ? (
              // v4.9: close TE GP=0..3 & low-catch cameo LTD_GP loopholes (preserves injured TE1s w/ >=12 rec & >=1.8/G)
              throughWeek > 0 && tG >= 4 &&
              teEffWgpCheck >= 3.8 && curGp < 0.72 * tG &&
              curFbsRec >= 12 && teRecPerIntGp >= 1.8 &&
              (priorSeasonFbsRec >= 25 || (curGp >= 4 && teRecPerIntGp >= 2.2))
            )
        : (pos === 'RB' && rbV46bEnabled)
          ? (
              // v4.6b: close standalone preseason_rating >= 82 blue-chip loophole (require featured starter touches!)
              throughWeek > 0 && tG >= 4 &&
              rbEffWgpCheck < 0.72 * tG &&
              ((curRushCar + curRec) / Math.max(0.5, rbEffWgpCheck)) >= 10 &&
              (priorSeasonRushCar >= 120 || (rbEffWgpCheck >= 5 && ((curRushCar + curRec) / Math.max(0.5, rbEffWgpCheck)) >= 11))
            )
        : (pos === 'RB' && rbV45Enabled)
          ? (
              throughWeek > 0 && tG >= 4 && rbEffWgpCheck < 0.72 * tG && (
                (preRatingRb >= 82 && (curRushCar >= 45 || priorSeasonRushCar >= 120)) ||
                priorSeasonRushCar >= 120 ||
                (rbEffWgpCheck >= 5 && curSnapsPg >= STARTER_SNAPS_THRESHOLD.RB)
              )
            )
        : defUpHere
          ? (
              // v5.2+: close GP=0..3 & low-snap cameo LTD_GP loopholes across DL/LB/CB/S!
              throughWeek > 0 && tG >= 4 &&
              curGp >= 4 && curGp < 0.72 * tG &&
              (curSnapsPg >= STARTER_SNAPS_THRESHOLD[pos] || (prevStarter && curSnapsPg >= 0.80 * STARTER_SNAPS_THRESHOLD[pos]))
            )
          : (
              throughWeek > 0 && tG >= 4 && (
                (curGp >= 2 && curGp < 0.65 * tG && (curSnapsPg >= STARTER_SNAPS_THRESHOLD[pos] || prevStarter)) ||
                (curGp <= 1 && prevStarter)
              )
            );
      if (!academy && !injuryLimited && careerVol < MIN_QUALIFYING_VOL[pos] * 0.5) {
        const decay = yr <= 1 ? 1.0 : yr === 2 ? 0.80 : yr === 3 ? 0.35 : 0.15;
        priorZ = -0.35 + (priorZ + 0.35) * decay;
      }

      // v4.1/v4.5/v4.8: Transfer shrinkage decays smoothly back to 1.0x as current-season volume ramps up
      const kMult = pos === 'QB'
        ? (isTransfer ? 1.0 + 0.15 * clamp(1 - curPassAtt / 150, 0, 1) : 1.0)
        : (pos === 'RB' && rbV45Enabled)
          ? (isTransfer ? 1.0 + 0.15 * clamp(1 - curRushCar / 120, 0, 1) : 1.0)
          : (pos === 'WR' && wrV48Enabled)
            ? ((wrV48cEnabled && wrHasProvenP4Xfer) ? 1.0 : (isTransfer ? 1.0 + 0.12 * clamp(1 - curFbsRec / 45, 0, 1) : 1.0))
          : (pos === 'TE' && teV49Enabled)
            ? (teHasProvenP4Xfer ? 1.0 : (isTransfer ? 1.0 + 0.12 * clamp(1 - curFbsRec / 30, 0, 1) : 1.0))
          : defUpHere
            ? (defHasProvenP4Xfer ? 1.0 : (isTransfer ? 1.0 + 0.12 * clamp(1 - defCurVolTot / Math.max(1, MIN_QUALIFYING_VOL[pos] * 1.5), 0, 1) : 1.0))
            : (isTransfer ? 1.12 : 1.0);
      const baseDefK = pos === 'DL' && dlV52Enabled && inputs.dlV52KPrior !== undefined ? inputs.dlV52KPrior
        : pos === 'LB' && lbV53Enabled && inputs.lbV53KPrior !== undefined ? inputs.lbV53KPrior
        : pos === 'CB' && cbV54Enabled && inputs.cbV54KPrior !== undefined ? inputs.cbV54KPrior
        : pos === 'S' && sV55Enabled && inputs.sV55KPrior !== undefined ? inputs.sV55KPrior
        : PRIOR_SHRINK_K[pos];
      const effK = baseDefK * kMult * (injuryLimited ? 1.15 : 1.0);
      let prodZ: number | null = wVol > 0 ? clamp(wProd / wVol, -3, 3.2) : null;
      let rawZ = priorZ;
      let passBaseZ = priorZ;
      let rushBonusZ = 0;
      let youthAdjZ = 0;
      let rbRushBaseZ: number | undefined;
      let rbRecBonusZ: number | undefined;
      let rbRetBonusZ: number | undefined;
      let rbYouthAdjZ: number | undefined;
      let wrProdBaseZ: number | undefined;
      let wrApBonusZ: number | undefined;
      let wrYouthAdjZ: number | undefined;
      let teProdBaseZ: number | undefined;
      let teRushBonusZ: number | undefined;
      let teYouthAdjZ: number | undefined;
      if (pos === 'QB') {
        // v4.3/v4.7: 100% pure passing base (shrunk by pass_att) + floored/capped additive rushing bonus
        const kp = (qbV47Enabled ? qbV47KPrior : PRIOR_SHRINK_K.QB) * kMult;
        const rCapLocal = qbV47Enabled ? qbV47RushCap : 0.30;
        const anchorZ = injuryLimited && (prevStarter || priorSeasonPassAtt >= 150) && priorOnlyPassW > 0
          ? 0.55 * (priorOnlyPassProd / priorOnlyPassW) + 0.45 * priorZ
          : priorZ;
        passBaseZ = wPassAtt > 0 ? (wPassProd + kp * anchorZ) / (wPassAtt + kp) : anchorZ;
        rushBonusZ = qbRushBonusDen > 0 ? clamp(wRushBonusSum / qbRushBonusDen, 0, rCapLocal) : 0;
        // Proven Youth / Breakout-Age Credit (v4.7 tightens to careerPassAtt >= 220 & curPassAttPerWgp >= 21)
        // Guard: require matched HS recruit year (avoids giving D2/JUCO transfers like Chambliss fake FR/SO credit)
        const careerPassAtt = curPassAtt + priorPassAtt;
        const verifiedYoung = !rec.matched || rec.recruitYear == null
          ? (p.year != null && p.year <= 2 && eYr != null && eYr >= targetSeason - 1 && !isTransfer)
          : (targetSeason - rec.recruitYear + 1 <= 2);
        const isD2Like = !rec.matched && careerPassAtt >= 300 && (p.year == null || p.year >= 3 || yr >= 2);
        const youthVolOk = qbV47Enabled
          ? (careerPassAtt >= 220 && (throughWeek === 0 ? (prevGp > 0 && priorSeasonPassAtt / Math.max(1, prevGp) >= 21) : qbPassAttPerWgp >= 21))
          : (careerPassAtt >= 150);
        if (youthVolOk && passBaseZ > -0.25 && verifiedYoung && !isD2Like) {
          const effScale = clamp((passBaseZ + 0.25) / 1.0, 0, 1);
          if (yr === 1) youthAdjZ = round3(0.15 * effScale);
          else if (yr === 2) youthAdjZ = round3(0.09 * effScale);
        }
        rawZ = passBaseZ + rushBonusZ + youthAdjZ;
        prodZ = wPassAtt > 0 ? clamp((wPassProd / wPassAtt) + rushBonusZ, -3, qbV47Enabled ? 3.55 : 3.4) : null;
      } else if (pos === 'RB' && rbV45Enabled) {
        // v4.5: 100% pure rushing base (shrunk on FBS-weighted carries) + capped additive rec (0..+0.25z) + ret (0..+0.08z)
        const kRb = 115 * kMult;
        const anchorZ = injuryLimited && (prevStarter || priorSeasonRushCar >= 120) && priorOnlyRushW > 0
          ? 0.55 * (priorOnlyRushProd / priorOnlyRushW) + 0.45 * priorZ
          : priorZ;
        const rBase = wRbRushCar > 0 ? (wRbRushProd + kRb * anchorZ) / (wRbRushCar + kRb) : anchorZ;
        let rRec = rbV46bEnabled
          ? (wRbRecW > 0 ? clamp(wRbRecBonusSum / wRbRecW, 0, 0.25) : 0)
          : (wRbRushCar > 0 ? clamp(wRbRecBonusSum / wRbRushCar, 0, 0.25) : 0);
        if (rbV46cEnabled && priorYearRbRecBonus > 0) {
          // v4.6c: retain proven S-1 receiving skill when current-season workload surges into bell-cow territory
          const curCarPerWgp = curEffWgp > 0 ? curWRushCar / curEffWgp : 0;
          if (curCarPerWgp >= 17 || curWRushCar >= 220) {
            const workloadRetentionFactor = clamp((curCarPerWgp - 15) / 8, 0, 1);
            rRec = clamp(Math.max(rRec, 0.70 * priorYearRbRecBonus * workloadRetentionFactor), 0, 0.25);
          }
        }
        const rRet = wRbRushCar > 0 ? clamp(wRbRetBonusSum / wRbRushCar, 0, 0.08) : 0;
        // Guarded Youth / Breakout-Age Credit (strictly career_carries >= 120 & rushBaseZ > -0.25; 0.0 for low-carry backs!)
        const careerRushCar = curRushCar + priorRushCar;
        const verifiedYoung = !rec.matched || rec.recruitYear == null
          ? (p.year != null && p.year <= 2 && eYr != null && eYr >= targetSeason - 1 && !isTransfer)
          : (targetSeason - rec.recruitYear + 1 <= 2);
        const isD2Like = !rec.matched && careerRushCar >= 250 && (p.year == null || p.year >= 3 || yr >= 2);
        let yAdj = 0;
        if (careerRushCar >= 120 && rBase > -0.25 && verifiedYoung && !isD2Like) {
          const effScale = clamp((rBase + 0.25) / 1.0, 0, 1);
          if (yr === 1) yAdj = round3(0.12 * effScale);
          else if (yr === 2) yAdj = round3(0.07 * effScale);
        }
        rbRushBaseZ = round3(rBase);
        rbRecBonusZ = round3(rRec);
        rbRetBonusZ = round3(rRet);
        rbYouthAdjZ = round3(yAdj);
        youthAdjZ = yAdj;
        rawZ = rBase + rRec + rRet + yAdj;
        prodZ = wRbRushCar > 0 ? clamp((wRbRushProd / wRbRushCar) + rRec + rRet, -3, 3.4) : null;
      } else if (pos === 'WR' && wrV48Enabled) {
        // v4.8: Shrink core receiving base on WR volume + add tightly capped gadget/return bonus [0, +0.15z] + guarded FR/SO credit
        const kWr = wrV48KPrior * kMult * (injuryLimited ? 1.15 : 1.0);
        const anchorZ = injuryLimited && (prevStarter || priorSeasonFbsRec >= 35) && priorOnlyWrW > 0
          ? 0.55 * (priorOnlyWrProd / priorOnlyWrW) + 0.45 * priorZ
          : priorZ;
        const wBase = wrBaseVol > 0 ? (wrBaseProdSum + kWr * anchorZ) / (wrBaseVol + kWr) : anchorZ;
        const wAp = wrBaseVol > 0 ? clamp(wrApSum / wrBaseVol, 0, 0.15) : 0;
        const careerFbsRec = curFbsRec + priorFbsRec;
        const verifiedYoung = !rec.matched || rec.recruitYear == null
          ? (p.year != null && p.year <= 2 && eYr != null && eYr >= targetSeason - 1 && !isTransfer)
          : (targetSeason - rec.recruitYear + 1 <= 2);
        const isD2Like = !rec.matched && careerFbsRec >= 100 && (p.year == null || p.year >= 3 || yr >= 2);
        const minRecRate = wrV48cEnabled ? 4.0 : 3.5;
        const minCareerRec = wrV48cEnabled ? 60 : 45;
        const rateOk = throughWeek === 0
          ? (prevGp > 0 && priorSeasonFbsRec / Math.max(1, prevGp) >= minRecRate)
          : (wrRecPerIntGp >= minRecRate);
        let yAdj = 0;
        if (careerFbsRec >= minCareerRec && rateOk && wBase > -0.25 && verifiedYoung && !isD2Like) {
          const effScale = clamp((wBase + 0.25) / 1.0, 0, 1);
          if (wrV48cEnabled) {
            const volScale = clamp(0.30 + 0.70 * ((careerFbsRec - 60) / 70), 0.30, 1.0);
            if (yr <= 2) yAdj = round3(0.16 * effScale * volScale);
          } else {
            if (yr === 1) yAdj = round3(0.12 * effScale);
            else if (yr === 2) yAdj = round3(0.07 * effScale);
          }
        }
        wrProdBaseZ = round3(wBase);
        wrApBonusZ = round3(wAp);
        wrYouthAdjZ = round3(yAdj);
        youthAdjZ = yAdj;
        rawZ = wBase + wAp + yAdj;
        prodZ = wrBaseVol > 0 ? clamp((wrBaseProdSum / wrBaseVol) + wAp, -3.0, 3.35) : null;
      } else if (pos === 'TE' && teV49Enabled) {
        // v4.9: Shrink core TE receiving base + capped rushing/wildcat bonus [0, +0.25z] + guarded FR/SO breakout credit [0, +0.12z]
        const kTe = teV49KPrior * kMult * (injuryLimited ? 1.15 : 1.0);
        const anchorZ = injuryLimited && (prevStarter || priorSeasonFbsRec >= 25) && priorOnlyTeW > 0
          ? 0.55 * (priorOnlyTeProd / priorOnlyTeW) + 0.45 * priorZ
          : priorZ;
        const tBase = teBaseVol > 0 ? (teBaseProdSum + kTe * anchorZ) / (teBaseVol + kTe) : anchorZ;
        const tRush = teBaseVol > 0 ? clamp(teRushSum / teBaseVol, 0, 0.25) : 0;
        const careerFbsRec = curFbsRec + priorFbsRec;
        const verifiedYoung = !rec.matched || rec.recruitYear == null
          ? (p.year != null && p.year <= 2 && eYr != null && eYr >= targetSeason - 1 && !isTransfer)
          : (targetSeason - rec.recruitYear + 1 <= 2);
        const isD2Like = !rec.matched && careerFbsRec >= 80 && (p.year == null || p.year >= 3 || yr >= 2);
        const rateOk = throughWeek === 0
          ? (prevGp > 0 && priorSeasonFbsRec / Math.max(1, prevGp) >= 2.5)
          : (teRecPerIntGp >= 2.5);
        let yAdj = 0;
        if (yr <= 2 && careerFbsRec >= 35 && rateOk && tBase > -0.25 && verifiedYoung && !isD2Like) {
          const effScale = clamp((tBase + 0.25) / 1.0, 0, 1);
          const volScale = clamp(0.35 + 0.65 * ((careerFbsRec - 35) / 45), 0.35, 1.0);
          yAdj = round3(0.12 * effScale * volScale);
        }
        teProdBaseZ = round3(tBase);
        teRushBonusZ = round3(tRush);
        teYouthAdjZ = round3(yAdj);
        youthAdjZ = yAdj;
        rawZ = tBase + tRush + yAdj;
        prodZ = teBaseVol > 0 ? clamp((teBaseProdSum / teBaseVol) + tRush, -3.0, 3.75) : null;
      } else if (prodZ !== null) {
        // Protect injured stars by anchoring lightly toward proven prior-season grade
        const anchorZ = injuryLimited && prevStarter ? 0.5 * prevProd + 0.5 * priorZ : priorZ;
        rawZ = (wVol * prodZ + effK * anchorZ) / (wVol + effK);
      }

      // v4.1/v4.3/v4.5/v4.8/v4.9/v5.2+: Developmental age bump ONLY on preseason_rating (throughWeek === 0)!
      const applyAgeBump = (pos === 'QB' || (pos === 'RB' && rbV45Enabled) || (pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled) || defUpHere)
        ? (throughWeek === 0 && careerVol > 0 && youthAdjZ === 0)
        : (careerVol > 0);
      const finalPlayerZ = round3(rawZ + (applyAgeBump ? devAgeBump(yr) : 0));

      let displaySnapsPg = throughWeek > 0 && curGp > 0 ? curSnapsPg : prevSnapsPg;
      let depthScore: number;
      if (depthV5Enabled) {
        const curRawId = rawAggByIdBySeason.get(targetSeason);
        const curRawName = rawAggByNameBySeason.get(targetSeason);
        const curRawAgg = throughWeek > 0
          ? ((p.cfbd_id && curRawId?.get(`${team}|${p.cfbd_id}`)) || (nk && curRawName?.get(`${team}|${nk}`)) || undefined)
          : undefined;
        const curRawGm = curRawAgg ? rawAggGamesBySeason.get(targetSeason)?.get(curRawAgg) : undefined;
        let rawCurGp = 0;
        let rawCurLoad = 0;
        let rawRecent3Load = 0;
        const rec3Set = (throughWeek >= 1 && throughWeek < 99) ? teamRecent3GameIdsBySeason.get(targetSeason)?.get(team) : undefined;
        if (curRawGm) {
          for (const [gid, entry] of curRawGm.entries()) {
            const ld = getPosLoadFromEntry(pos, entry);
            if (ld > 0) {
              rawCurGp += 1;
              rawCurLoad += ld;
              if (rec3Set?.has(gid)) rawRecent3Load += ld;
            }
          }
        }

        // Prior season raw load (same team preferred; fallback to previous team for transfers)
        let prevRawAgg = (p.cfbd_id && rawAggsByTeamIdPrior.get(`${team}|${p.cfbd_id}`))
          || (nk && rawAggsByTeamNamePrior.get(`${team}|${nk}`))
          || undefined;
        if (!prevRawAgg && prevTeam) {
          prevRawAgg = (p.cfbd_id && rawAggsByTeamIdPrior.get(`${prevTeam}|${p.cfbd_id}`))
            || (nk && rawAggsByTeamNamePrior.get(`${prevTeam}|${nk}`))
            || undefined;
        }
        // O(1) fallback for transfers whose prior stats came from a different team
        if (!prevRawAgg) {
          const cands = (p.cfbd_id ? rawAggsByIdOnlyPrior.get(p.cfbd_id) : undefined)
            || (nk ? rawAggsByNameOnlyPrior.get(nk) : undefined);
          if (cands) {
            let bestLd = -1;
            for (const a of cands) {
              const ld = getPosLoadFromAgg(pos, a);
              if (ld > bestLd) { bestLd = ld; prevRawAgg = a; }
            }
          }
        }
        const prevRawGm = prevRawAgg ? rawAggGamesBySeason.get(maxPrior)?.get(prevRawAgg) : undefined;
        let prevTotalLoad = 0;
        let prevSameTeamGp = 0;
        if (prevRawGm && prevRawAgg) {
          for (const entry of prevRawGm.values()) {
            const ld = getPosLoadFromEntry(pos, entry);
            if (ld > 0) {
              prevTotalLoad += ld;
              if (prevRawAgg.team === team) prevSameTeamGp += 1;
            }
          }
        }
        const prevTeamGames = prevRawAgg ? (teamGamesBySeason.get(maxPrior)?.get(prevRawAgg.team) ?? 12) : 12;
        const posScale = POS_LOAD_SCALE[pos];
        const normPrevLoad = (prevTeamGames > 0 ? prevTotalLoad / prevTeamGames : 0) / posScale;
        const prevEarnedAtSameTeam = Boolean(prevRawAgg && prevRawAgg.team === team);
        const curIsP4 = isP4Team(team, targetSeason);
        const prevIsP4 = prevRawAgg ? isP4Team(prevRawAgg.team, maxPrior) : (prevTeam ? isP4Team(prevTeam, maxPrior) : curIsP4);
        const xferMult = (!isTransfer || prevEarnedAtSameTeam)
          ? 1.00
          : (prevIsP4 && !curIsP4)
            ? 0.90
            : (prevIsP4 === curIsP4)
              ? depthV5SameTierMult
              : depthV5UpTierMult;
        const isReturningStarter = !isTransfer && prevSameTeamGp >= 4 && (prevStarter || normPrevLoad >= 0.45);
        const preDepthScore = normPrevLoad * xferMult + depthV5WTalent * finalPlayerZ + (isReturningStarter ? depthV5IncBonus : 0) + 0.04 * Math.min(yr - 1, 3);

        const ytdLoadPerTg = tG > 0 ? rawCurLoad / tG : 0;
        const useRecentW = (throughWeek >= 1 && throughWeek < 99 && tG > 0) ? depthV5RecentW : 0;
        const recent3LoadPerTg = tG > 0 ? rawRecent3Load / Math.min(3, tG) : 0;
        const effLoadPerTg = (1 - useRecentW) * ytdLoadPerTg + useRecentW * recent3LoadPerTg;
        const normCurLoad = effLoadPerTg / posScale;
        const inSeasonScore = rawCurGp > 0 ? normCurLoad + 0.06 * finalPlayerZ : -1.0 + 0.06 * finalPlayerZ;
        const preWeight = throughWeek === 0 ? 1.0 : throughWeek >= 99 ? 0.0 : Math.max(0, 1 - tG / depthV5DecayHorizon);
        depthScore = (1 - preWeight) * inSeasonScore + preWeight * preDepthScore;

        if (throughWeek > 0 && (tG >= 4 || throughWeek >= 99)) {
          displaySnapsPg = rawCurGp > 0 ? rawCurLoad / rawCurGp : 0;
        } else {
          displaySnapsPg = rawCurGp > 0 ? rawCurLoad / rawCurGp : prevSnapsPg;
        }
      } else {
        const cameoGuard = throughWeek > 0 && curGp > 0 ? Math.min(curGp, 3) / 3 : Math.min(prevGp, 3) / 3;
        depthScore = (throughWeek > 0 && curGp > 0)
          ? curSnapsPg * cameoGuard + 0.10 * priorZ + (injuryLimited ? 2.5 : 0)
          : prevSnapsPg * cameoGuard + 0.55 * priorZ + 0.12 * (yr - 1);
      }

      byPos.get(pos)!.push({
        roster: p, pos, subPos, year: yr, priorZ: round3(priorZ), prodZ: prodZ !== null ? round3(prodZ) : null,
        playerZ: finalPlayerZ,
        careerVol: round2(careerVol), curGp, teamGames: tG,
        estSnapsPg: round2(displaySnapsPg), depthScore,
        isTransfer, prevTeam: isTransfer ? prevTeam : null,
        injuryLimited, priorStarter: prevStarter,
        curPassAtt, curAdjRushAtt, priorPassAtt, nonSackPassZ,
        passBaseZ: pos === 'QB' ? round3(passBaseZ) : undefined,
        rushBonusZ: pos === 'QB' ? round3(rushBonusZ) : undefined,
        youthAdjZ: pos === 'QB' ? round3(youthAdjZ) : undefined,
        curRushCar: pos === 'RB' ? curWRushCar || curRushCar : undefined,
        curRec: pos === 'RB' ? curRec : ((pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled) ? curFbsRec : undefined),
        priorRushCar: pos === 'RB' ? priorRushCar : undefined,
        effWorkloadGp: pos === 'RB'
          ? round2(curEffWgp > 0 ? curEffWgp : curGp)
          : (pos === 'QB' && qbV47Enabled ? round2(curQbEffWgp > 0 ? curQbEffWgp : curGp)
            : (pos === 'WR' && wrV48Enabled ? round2(curWrEffWgp > 0 ? curWrEffWgp : curGp)
              : (pos === 'TE' && teV49Enabled ? round2(curTeEffWgp > 0 ? curTeEffWgp : curGp) : undefined))),
        rbRushBaseZ,
        rbExplRateZ: pos === 'RB' && rbV45Enabled && wRbRushCar > 0 ? round3(wRbExplSum / wRbRushCar) : undefined,
        rbExplPgZ: pos === 'RB' && rbV46bEnabled && wRbRushCar > 0 ? round3(wRbExplPgSum / wRbRushCar) : undefined,
        rbWorkValBonusZ: pos === 'RB' && rbV46bEnabled && wRbRushCar > 0 ? round3(wRbWorkValSum / wRbRushCar) : undefined,
        rbRecBonusZ, rbRetBonusZ, rbYouthAdjZ,
        curFbsRec: (pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled) ? curFbsRec : undefined,
        priorRec: (pos === 'WR' && wrV48Enabled) || (pos === 'TE' && teV49Enabled) ? priorFbsRec : undefined,
        wrProdBaseZ, wrApBonusZ, wrYouthAdjZ,
        wrWorkValBonusZ: pos === 'WR' && wrV48cEnabled && wVol > 0 ? round3(wrWorkValSum / wVol) : undefined,
        wrOppDbTalentZ: pos === 'WR' && wrV48cEnabled && wrOppDbW > 0 ? round3(wrOppDbSum / wrOppDbW) : undefined,
        wrDiffSchoolDisc: pos === 'WR' && wrV48Enabled ? round2(wrMaxDiffDisc) : undefined,
        wrTaperDir: pos === 'WR' && wrV48Enabled ? wrTaperDir : undefined,
        teProdBaseZ, teRushBonusZ, teYouthAdjZ,
        teDiffSchoolDisc: pos === 'TE' && teV49Enabled ? round2(teMaxDiffDisc) : undefined,
        teTaperDir: pos === 'TE' && teV49Enabled ? teTaperDir : undefined,
        curOpponents, priorOpponents,
        legacyPriorZ: defUpHere ? round3(legacyBasePriorZ) : undefined
      });
    }

    allByTeamPos.set(team, {});
    unitRosterRaw.set(team, {});
    for (const pos of ALL_GROUPS) {
      const list = byPos.get(pos)!;
      list.sort((a, b) => b.depthScore - a.depthScore || b.playerZ - a.playerZ);
      allByTeamPos.get(team)![pos] = list;

      const weights = getDefDepthW(pos);
      const top = list.slice(0, weights.length);
      if (!top.length) {
        unitRosterRaw.get(team)![pos] = isServiceAcademy(team) ? 0 : UNRANKED_PRIOR_Z;
      } else {
        let ws = 0, sw = 0;
        for (let i = 0; i < top.length; i++) {
          ws += top[i].playerZ * weights[i];
          sw += weights[i];
        }
        unitRosterRaw.get(team)![pos] = sw > 0 ? ws / sw : 0;
      }
    }
  }

  // 7b. v4.2 Preseason-Anchored, Schedule-Relative Supporting Cast Adjustment + OL-Blame Relief (QB ONLY!)
  const unitPriorRaw = {} as Record<EnginePositionGroup, Record<string, number>>;
  const stdUnitPrior = {} as Record<EnginePositionGroup, Record<string, number>>;
  for (const pos of ALL_GROUPS) {
    unitPriorRaw[pos] = {};
    const vals: number[] = [];
    for (const t of teams) {
      const list = allByTeamPos.get(t)?.[pos] || [];
      const w = getDefDepthW(pos);
      const top = list.slice(0, w.length);
      let ws = 0, sw = 0;
      for (let i = 0; i < top.length; i++) { ws += top[i].priorZ * w[i]; sw += w[i]; }
      const v = sw > 0 ? ws / sw : (isServiceAcademy(t) ? 0 : UNRANKED_PRIOR_Z);
      unitPriorRaw[pos][t] = v;
      vals.push(v);
    }
    const m = mean(vals), s = stdDev(vals);
    stdUnitPrior[pos] = {};
    for (const t of teams) stdUnitPrior[pos][t] = (unitPriorRaw[pos][t] - m) / s;
  }

  // Locked v5.0 OL unit prior & roster z solely for Step 7b non-OL cast isolation (guarantees 0.000000 drift!)
  const lockedStdPreOl: Record<string, number> = {};
  const lockedStdRosterOl: Record<string, number> = {};
  {
    const wLegOl = ENGINE_DEPTH_WEIGHTS.OL;
    const pVals: number[] = [];
    const rVals: number[] = [];
    for (const t of teams) {
      const list = (allByTeamPos.get(t)?.OL || []).slice().sort((a, b) => (b.legacyDepthScore ?? b.depthScore) - (a.legacyDepthScore ?? a.depthScore) || (b.legacyPlayerZ ?? b.playerZ) - (a.legacyPlayerZ ?? a.playerZ));
      const top = list.slice(0, wLegOl.length);
      let wsP = 0, wsR = 0, sw = 0;
      for (let i = 0; i < top.length; i++) {
        wsP += (top[i].legacyPriorZ ?? top[i].priorZ) * wLegOl[i];
        wsR += (top[i].legacyPlayerZ ?? top[i].playerZ) * wLegOl[i];
        sw += wLegOl[i];
      }
      const defV = isServiceAcademy(t) ? 0 : UNRANKED_PRIOR_Z;
      pVals.push(sw > 0 ? wsP / sw : defV);
      rVals.push(sw > 0 ? wsR / sw : defV);
    }
    const pm = mean(pVals), ps = stdDev(pVals);
    const rm = mean(rVals), rs = stdDev(rVals);
    teams.forEach((t, i) => {
      lockedStdPreOl[t] = (pVals[i] - pm) / ps;
      lockedStdRosterOl[t] = (rVals[i] - rm) / rs;
    });
  }

  // Overall opponent roster talent prior (offense + defense combined, excluding QB to break circularity)
  // Uses locked legacyPriorZ for upgraded OL/DEF rooms so non-target Step 7b has EXACT 0.000000 drift!
  const lockedStdPreDef = {} as Record<'DL' | 'LB' | 'CB' | 'S', Record<string, number>>;
  for (const pos of ['DL', 'LB', 'CB', 'S'] as const) {
    const wLeg = ENGINE_DEPTH_WEIGHTS[pos];
    const pVals: number[] = [];
    for (const t of teams) {
      const list = allByTeamPos.get(t)?.[pos] || [];
      const top = list.slice(0, wLeg.length);
      let wsP = 0, sw = 0;
      for (let i = 0; i < top.length; i++) {
        wsP += (top[i].legacyPriorZ ?? top[i].priorZ) * wLeg[i];
        sw += wLeg[i];
      }
      pVals.push(sw > 0 ? wsP / sw : (isServiceAcademy(t) ? 0 : UNRANKED_PRIOR_Z));
    }
    const pm = mean(pVals), ps = stdDev(pVals);
    lockedStdPreDef[pos] = {};
    teams.forEach((t, i) => { lockedStdPreDef[pos][t] = (pVals[i] - pm) / ps; });
  }
  const overallRosterTalentZ: Record<string, number> = {};
  {
    const rawComp = teams.map(t => {
      const offP = 0.40 * lockedStdPreOl[t] + 0.35 * stdUnitPrior.WR[t] + 0.15 * stdUnitPrior.RB[t] + 0.10 * stdUnitPrior.TE[t];
      const defP = 0.35 * lockedStdPreDef.DL[t] + 0.25 * lockedStdPreDef.LB[t] + 0.25 * lockedStdPreDef.CB[t] + 0.15 * lockedStdPreDef.S[t];
      return 0.50 * offP + 0.50 * defP;
    });
    const m = mean(rawComp), s = stdDev(rawComp);
    teams.forEach((t, i) => { overallRosterTalentZ[t] = (rawComp[i] - m) / s; });
  }

  const stdRosterUnitPre = {} as Record<EnginePositionGroup, Record<string, number>>;
  for (const pos of ['OL', 'QB', 'WR', 'TE', 'RB'] as const) {
    const vals = teams.map(t => unitRosterRaw.get(t)?.[pos] ?? 0);
    const m = mean(vals), s = stdDev(vals);
    stdRosterUnitPre[pos] = {};
    teams.forEach((t, i) => { stdRosterUnitPre[pos][t] = (vals[i] - m) / s; });
  }

  // v4.3: Standardize strictly point-in-time offensive coaching VOT across FBS teams
  const hasCoachVot = Boolean(inputs.offCoachVotByTeam && Object.keys(inputs.offCoachVotByTeam).length > 0);
  const offCoachVotZByTeam: Record<string, number> = {};
  if (hasCoachVot) {
    const raw = teams.map(t => inputs.offCoachVotByTeam![t]);
    const ok = raw.filter((v): v is number => v !== undefined && Number.isFinite(v));
    const m = mean(ok), s = stdDev(ok);
    teams.forEach((t, i) => {
      offCoachVotZByTeam[t] = raw[i] !== undefined && Number.isFinite(raw[i]!)
        ? clamp((raw[i]! - m) / s, -2.5, 2.5)
        : 0;
    });
  }

  const qbOffTalentByTeam: Record<string, number> = {};
  const rbTeamPassOffByTeam: Record<string, number> = {};
  for (const t of teams) {
    // Pure non-QB offensive cast, anchored 70% to preseason roster talent to break QB -> WR/OL circularity
    const preOlZ = lockedStdPreOl[t] ?? 0;
    const preWrZ = stdUnitPrior.WR[t] ?? 0;
    const preTeRbZ = 0.50 * (stdUnitPrior.TE[t] ?? 0) + 0.50 * (stdUnitPrior.RB[t] ?? 0);
    const preseasonOffCastZ = 0.50 * preOlZ + 0.35 * preWrZ + 0.15 * preTeRbZ;

    const curOlZ = 0.50 * (lockedStdRosterOl[t] ?? 0) + 0.50 * (olUnitEffZLegacy[t] ?? 0);
    const curWrZ = stdRosterUnitPre.WR[t] ?? 0;
    const curTeRbZ = 0.50 * (stdRosterUnitPre.TE[t] ?? 0) + 0.50 * (stdRosterUnitPre.RB[t] ?? 0);
    const currentOffCastZ = 0.50 * curOlZ + 0.35 * curWrZ + 0.15 * curTeRbZ;

    const computedOffTalentZ = throughWeek === 0
      ? clamp(preseasonOffCastZ, -2.5, 2.5)
      : clamp(0.70 * preseasonOffCastZ + 0.30 * currentOffCastZ, -2.5, 2.5);
    const offTalentZ = inputs.qbOffTalentOverride?.[t] ?? computedOffTalentZ;
    qbOffTalentByTeam[t] = computedOffTalentZ;
    const teamCoachVotZ = hasCoachVot ? (offCoachVotZByTeam[t] ?? 0) : 0;
    // v4.3: Bake offensive coaching VOT into supporting cast (0.75 talent + 0.25 offCoachVot)
    const ownOffCastZ = hasCoachVot
      ? clamp(0.75 * offTalentZ + 0.25 * teamCoachVotZ, -2.5, 2.5)
      : offTalentZ;
    const ownOlZ = throughWeek === 0
      ? clamp(preOlZ, -2.5, 2.5)
      : clamp(0.70 * preOlZ + 0.30 * curOlZ, -2.5, 2.5);

    const qbs = allByTeamPos.get(t)?.QB || [];
    for (const qb of qbs) {
      const opps = (throughWeek > 0 && qb.curOpponents?.length)
        ? qb.curOpponents
        : (qb.priorOpponents?.length ? qb.priorOpponents : []);
      const avgOppRosterTalentZ = opps.length
        ? mean(opps.map(o => (inputs.qbOverallRosterTalentOverride?.[o] ?? overallRosterTalentZ[o]) ?? FCS_CONF_RIDGE_Z))
        : 0;

      const relativeCastZ = clamp(ownOffCastZ - avgOppRosterTalentZ, -2.5, 2.5);
      const castDeficit = clamp(-relativeCastZ, 0, 1.5);
      // Full eligibility when ownOffCastZ <= +0.20; smooth taper +0.20..+0.50; hard 0.0 when >= +0.50
      const absCastTaper = clamp((0.50 - ownOffCastZ) / 0.30, 0, 1);

      const baseRefZ = qb.passBaseZ ?? qb.playerZ;
      const indivQbZ = qb.prodZ !== null ? 0.65 * baseRefZ + 0.35 * qb.nonSackPassZ : baseRefZ;
      let qbQualityGate = 0;
      let castAdjZ = 0;
      let olReliefZ = 0;

      if (qb.prodZ !== null) {
        if (ownOffCastZ > 0.50) {
          // Gentle elite-cast tax on loaded offenses
          castAdjZ = -0.05 * Math.min(1.5, ownOffCastZ - 0.50);
        } else if (castDeficit > 0 && absCastTaper > 0) {
          qbQualityGate = clamp((indivQbZ + 0.35) / 1.35, 0, 1);
          // v4.3: Lower max supporting-cast bonus ceiling from +0.38z to +0.18z
          castAdjZ = clamp(0.16 * castDeficit * absCastTaper * qbQualityGate, 0, 0.18);
        }

        // Schedule-relative OL sack relief (proportionally trimmed in v4.3)
        const relOlZ = ownOlZ - avgOppRosterTalentZ;
        if (relOlZ < -0.30 && ownOlZ < 0.40 && qb.nonSackPassZ > -0.20) {
          olReliefZ = 0.06 * Math.min(1.0, -relOlZ) * clamp((qb.nonSackPassZ + 0.20) / 1.0, 0, 1);
        }
      }

      qb.offCoachVotZ = round3(teamCoachVotZ);
      qb.supportingCastZ = round3(ownOffCastZ);
      qb.avgOppRosterTalentZ = round3(avgOppRosterTalentZ);
      qb.relativeCastZ = round3(relativeCastZ);
      qb.absCastTaper = round3(absCastTaper);
      qb.qbQualityGate = round3(qbQualityGate);
      qb.olReliefZ = round3(olReliefZ);
      qb.supportAdjZ = round3(castAdjZ + olReliefZ);
      qb.playerZ = round3(qb.playerZ + qb.supportAdjZ);
    }
    if (qbs.length) {
      const w = ENGINE_DEPTH_WEIGHTS.QB;
      unitRosterRaw.get(t)!.QB = qbs[0].playerZ * w[0];
    }

    // v4.5/v4.6: Schedule-Relative Run-Blocking + Passing-Threat Cast Adjustment for RBs (zero defense!)
    if (rbV45Enabled) {
      const prePassZ = 0.50 * (stdUnitPrior.QB[t] ?? 0) + 0.35 * (stdUnitPrior.WR[t] ?? 0) + 0.15 * (stdUnitPrior.TE[t] ?? 0);
      const curPassZ = 0.50 * (stdRosterUnitPre.QB[t] ?? 0) + 0.35 * (stdRosterUnitPre.WR[t] ?? 0) + 0.15 * (stdRosterUnitPre.TE[t] ?? 0);
      const curPassRidge = inputs.nonQbCurrentSeasonContext?.ridgePassOffZ?.[t];
      // v4.6b: blend actual point-in-time smooth6 ridge_pass_off_z into passing-threat stacked-box cast
      const computedTeamPassOffZ = (rbV46bEnabled && throughWeek > 0 && curPassRidge !== undefined)
        ? clamp((throughWeek >= 99 ? 1.0 : clamp((throughWeek - 3) / 7, 0, 1)) * curPassRidge + (1 - (throughWeek >= 99 ? 1.0 : clamp((throughWeek - 3) / 7, 0, 1))) * prePassZ, -2.5, 2.5)
        : (throughWeek === 0 ? prePassZ : clamp(0.70 * prePassZ + 0.30 * curPassZ, -2.5, 2.5));
      rbTeamPassOffByTeam[t] = computedTeamPassOffZ;
      const teamPassOffZ = inputs.rbTeamPassOffOverride?.[t] ?? computedTeamPassOffZ;
      const ownRunCastZ = rbV46Enabled
        ? (hasCoachVot
            ? clamp(0.55 * ownOlZ + 0.25 * teamPassOffZ + 0.20 * teamCoachVotZ, -2.5, 2.5)
            : clamp(0.68 * ownOlZ + 0.32 * teamPassOffZ, -2.5, 2.5))
        : (hasCoachVot
            ? clamp(0.75 * ownOlZ + 0.25 * teamCoachVotZ, -2.5, 2.5)
            : ownOlZ);
      const rbs = allByTeamPos.get(t)?.RB || [];
      for (const rb of rbs) {
        const opps = (throughWeek > 0 && rb.curOpponents?.length)
          ? rb.curOpponents
          : (rb.priorOpponents?.length ? rb.priorOpponents : []);
        const avgOppTalZ = opps.length
          ? mean(opps.map(o => (inputs.qbOverallRosterTalentOverride?.[o] ?? overallRosterTalentZ[o]) ?? FCS_CONF_RIDGE_Z))
          : 0;
        const relRunCastZ = clamp(ownRunCastZ - avgOppTalZ, -2.5, 2.5);
        const castDeficit = clamp(-relRunCastZ, 0, 1.5);
        const absTaper = clamp((0.50 - ownRunCastZ) / 0.30, 0, 1);
        const indivRbZ = rb.rbRushBaseZ ?? rb.playerZ;
        let rbGate = 0;
        let runAdjZ = 0;
        if (rb.prodZ !== null) {
          if (ownRunCastZ > 0.50) {
            runAdjZ = -0.05 * Math.min(1.5, ownRunCastZ - 0.50);
          } else if (castDeficit > 0 && absTaper > 0) {
            rbGate = clamp((indivRbZ + 0.35) / 1.35, 0, 1);
            runAdjZ = clamp(0.16 * castDeficit * absTaper * rbGate, 0, 0.18);
          }
        }
        rb.rbOwnRunCastZ = round3(ownRunCastZ);
        rb.rbRelRunCastZ = round3(relRunCastZ);
        rb.rbQualityGate = round3(rbGate);
        rb.rbSupportAdjZ = round3(runAdjZ);
        rb.playerZ = round3(rb.playerZ + runAdjZ);
      }
      if (rbs.length) {
        const w = ENGINE_DEPTH_WEIGHTS.RB;
        const top = rbs.slice(0, w.length);
        let ws = 0, sw = 0;
        for (let i = 0; i < top.length; i++) { ws += top[i].playerZ * w[i]; sw += w[i]; }
        unitRosterRaw.get(t)!.RB = sw > 0 ? ws / sw : 0;
      }
    }

    // v4.8: Performance-gated, schedule-relative passing cast adjustment for WRs (ZERO WR self-reference, ZERO defense!)
    if (wrV48Enabled) {
      const preQbZ = stdUnitPrior.QB[t] ?? 0;
      const curPassRidge = inputs.nonQbCurrentSeasonContext?.ridgePassOffZ?.[t];
      const wBlend = throughWeek >= 99 ? 1.0 : clamp((throughWeek - 3) / 7, 0, 1);
      const ownQbPassZ = (throughWeek > 0 && curPassRidge !== undefined)
        ? clamp(wBlend * curPassRidge + (1 - wBlend) * preQbZ, -2.5, 2.5)
        : preQbZ;
      const ownWrCastZ = hasCoachVot
        ? clamp(0.55 * ownQbPassZ + 0.25 * ownOlZ + 0.20 * teamCoachVotZ, -2.5, 2.5)
        : clamp(0.68 * ownQbPassZ + 0.32 * ownOlZ, -2.5, 2.5);
      const wrs = allByTeamPos.get(t)?.WR || [];
      for (const wr of wrs) {
        const opps = (throughWeek > 0 && wr.curOpponents?.length)
          ? wr.curOpponents
          : (wr.priorOpponents?.length ? wr.priorOpponents : []);
        const avgOppTalZ = opps.length
          ? mean(opps.map(o => (inputs.qbOverallRosterTalentOverride?.[o] ?? overallRosterTalentZ[o]) ?? FCS_CONF_RIDGE_Z))
          : 0;
        const avgOppOffCastZ = (wrV48cEnabled && opps.length)
          ? mean(opps.map(o => {
              const oQb = stdUnitPrior.QB[o] ?? 0;
              const oOl = lockedStdPreOl[o] ?? 0;
              const oCz = offCoachVotZByTeam[o] ?? 0;
              return hasCoachVot ? (0.55 * oQb + 0.25 * oOl + 0.20 * oCz) : (0.68 * oQb + 0.32 * oOl);
            }))
          : avgOppTalZ;
        const relWrCastZ = clamp(ownWrCastZ - avgOppTalZ, -2.5, 2.5);
        const castDeficit = clamp(-relWrCastZ, 0, 1.5);
        const absTaper = clamp((0.50 - ownWrCastZ) / 0.30, 0, 1);
        const indivWrZ = wr.wrProdBaseZ ?? wr.playerZ;
        const g5CastGateOk = !wrV48cEnabled || (relWrCastZ < -0.50 && ownWrCastZ < avgOppOffCastZ - 0.35);
        let wrGate = 0;
        let wrAdjZ = 0;
        if (wr.prodZ !== null) {
          if (!wrV48bEnabled && ownWrCastZ > 0.50) {
            wrAdjZ = -0.05 * Math.min(1.5, ownWrCastZ - 0.50);
          } else if (ownWrCastZ < 0.50 && castDeficit > 0 && absTaper > 0 && g5CastGateOk) {
            wrGate = clamp((indivWrZ + 0.35) / 1.35, 0, 1);
            wrAdjZ = clamp(0.16 * castDeficit * absTaper * wrGate, 0, 0.18);
          }
        }
        if (wrV48bEnabled) wrAdjZ = clamp(wrAdjZ, 0, 0.18);
        wr.wrOwnCastZ = round3(ownWrCastZ);
        wr.wrRelCastZ = round3(relWrCastZ);
        wr.wrQualityGate = round3(wrGate);
        wr.wrSupportAdjZ = round3(wrAdjZ);
        wr.playerZ = round3(wr.playerZ + wrAdjZ);
      }
      if (wrs.length) {
        const w = ENGINE_DEPTH_WEIGHTS.WR;
        const top = wrs.slice(0, w.length);
        let ws = 0, sw = 0;
        for (let i = 0; i < top.length; i++) { ws += top[i].playerZ * w[i]; sw += w[i]; }
        unitRosterRaw.get(t)!.WR = sw > 0 ? ws / sw : 0;
      }
    }
    // v4.9: Non-negative, schedule-relative passing-cast relief for TEs (ZERO TE self-reference, ZERO defense!)
    if (teV49Enabled) {
      const preQbZ = stdUnitPrior.QB[t] ?? 0;
      const curPassRidge = inputs.nonQbCurrentSeasonContext?.ridgePassOffZ?.[t];
      const wBlend = throughWeek >= 99 ? 1.0 : clamp((throughWeek - 3) / 7, 0, 1);
      const ownQbPassZ = (throughWeek > 0 && curPassRidge !== undefined)
        ? clamp(wBlend * curPassRidge + (1 - wBlend) * preQbZ, -2.5, 2.5)
        : preQbZ;
      const ownTeCastZ = hasCoachVot
        ? clamp(0.55 * ownQbPassZ + 0.25 * ownOlZ + 0.20 * teamCoachVotZ, -2.5, 2.5)
        : clamp(0.68 * ownQbPassZ + 0.32 * ownOlZ, -2.5, 2.5);
      const tes = allByTeamPos.get(t)?.TE || [];
      for (const te of tes) {
        const opps = (throughWeek > 0 && te.curOpponents?.length)
          ? te.curOpponents
          : (te.priorOpponents?.length ? te.priorOpponents : []);
        const avgOppTalZ = opps.length
          ? mean(opps.map(o => (inputs.qbOverallRosterTalentOverride?.[o] ?? overallRosterTalentZ[o]) ?? FCS_CONF_RIDGE_Z))
          : 0;
        const avgOppOffCastZ = opps.length
          ? mean(opps.map(o => {
              const oQb = stdUnitPrior.QB[o] ?? 0;
              const oOl = lockedStdPreOl[o] ?? 0;
              const oCz = offCoachVotZByTeam[o] ?? 0;
              return hasCoachVot ? (0.55 * oQb + 0.25 * oOl + 0.20 * oCz) : (0.68 * oQb + 0.32 * oOl);
            }))
          : avgOppTalZ;
        const relTeCastZ = clamp(ownTeCastZ - avgOppTalZ, -2.5, 2.5);
        const castDeficit = clamp(-relTeCastZ, 0, 1.5);
        const absTaper = clamp((0.50 - ownTeCastZ) / 0.30, 0, 1);
        const indivTeZ = te.teProdBaseZ ?? te.playerZ;
        const g5CastGateOk = relTeCastZ < -0.50 && ownTeCastZ < avgOppOffCastZ - 0.35;
        let teGate = 0;
        let teAdjZ = 0;
        if (te.prodZ !== null && ownTeCastZ < 0.50 && castDeficit > 0 && absTaper > 0 && g5CastGateOk) {
          teGate = clamp((indivTeZ + 0.35) / 1.35, 0, 1);
          teAdjZ = clamp(0.14 * castDeficit * absTaper * teGate, 0, 0.16);
        }
        te.teOwnCastZ = round3(ownTeCastZ);
        te.teRelCastZ = round3(relTeCastZ);
        te.teQualityGate = round3(teGate);
        te.teSupportAdjZ = round3(teAdjZ);
        te.playerZ = round3(te.playerZ + teAdjZ);
      }
      if (tes.length) {
        const top = tes.slice(0, teDepthW.length);
        let ws = 0, sw = 0;
        for (let i = 0; i < top.length; i++) { ws += top[i].playerZ * teDepthW[i]; sw += teDepthW[i]; }
        unitRosterRaw.get(t)!.TE = sw > 0 ? ws / sw : 0;
      }
    }
  }

  // 8. Standardize unit ratings (mean=75, std=6.0) strictly for ml-predict.ts calibration
  const stdRosterUnit = {} as Record<EnginePositionGroup, Record<string, number>>;
  for (const pos of ALL_GROUPS) {
    const vals = teams.map(t => unitRosterRaw.get(t)?.[pos] ?? 0);
    const m = mean(vals), s = stdDev(vals);
    stdRosterUnit[pos] = {};
    teams.forEach((t, i) => { stdRosterUnit[pos][t] = (vals[i] - m) / s; });
  }
  const ratingsByTeam: Record<string, EnginePositionRatings> = {};
  for (const t of teams) ratingsByTeam[t] = {} as EnginePositionRatings;
  for (const pos of ALL_GROUPS) {
    teams.forEach(t => {
      const z = pos === 'OL'
        ? olV51RosterW * stdRosterUnit.OL[t] + (1 - olV51RosterW) * (olUnitEffZ[t] ?? 0)
        : stdRosterUnit[pos][t];
      ratingsByTeam[t][pos] = round2(clamp(UNIT_RATING_MEAN + z * ON3_EMPIRICAL_POS_STD[pos], 45, 99));
    });
  }
  const rawUnits = {
    rushOff: teams.map(t => { const p = ratingsByTeam[t]; return 0.45 * p.RB + 0.55 * p.OL; }),
    passOff: teams.map(t => { const p = ratingsByTeam[t]; return 0.40 * p.QB + 0.25 * p.WR + 0.10 * p.TE + 0.25 * p.OL; }),
    rushDef: teams.map(t => { const p = ratingsByTeam[t]; return 0.55 * p.DL + 0.45 * p.LB; }),
    passDef: teams.map(t => { const p = ratingsByTeam[t]; return 0.30 * p.DL + 0.40 * p.CB + 0.30 * p.S; })
  };
  const uMean = { rushOff: mean(rawUnits.rushOff), passOff: mean(rawUnits.passOff), rushDef: mean(rawUnits.rushDef), passDef: mean(rawUnits.passDef) };
  const uStd = { rushOff: stdDev(rawUnits.rushOff), passOff: stdDev(rawUnits.passOff), rushDef: stdDev(rawUnits.rushDef), passDef: stdDev(rawUnits.passDef) };
  const unitRatingsByTeam: Record<string, EngineUnitRatings> = {};
  teams.forEach((t, i) => {
    unitRatingsByTeam[t] = {
      rushOff: round2(clamp(UNIT_RATING_MEAN + ((rawUnits.rushOff[i] - uMean.rushOff) / uStd.rushOff) * UNIT_RATING_STD, 45, 99)),
      passOff: round2(clamp(UNIT_RATING_MEAN + ((rawUnits.passOff[i] - uMean.passOff) / uStd.passOff) * UNIT_RATING_STD, 45, 99)),
      rushDef: round2(clamp(UNIT_RATING_MEAN + ((rawUnits.rushDef[i] - uMean.rushDef) / uStd.rushDef) * UNIT_RATING_STD, 45, 99)),
      passDef: round2(clamp(UNIT_RATING_MEAN + ((rawUnits.passDef[i] - uMean.passDef) / uStd.passDef) * UNIT_RATING_STD, 45, 99))
    };
  });

  // 9. Starter-pool standardization + strict unproven ceiling + 55–99 football display scale
  const depthChartPlayers: V4PlayerDepthRecord[] = [];
  const finalByTeamPos = new Map<string, Partial<Record<EnginePositionGroup, V4PlayerDepthRecord[]>>>();
  for (const t of teams) finalByTeamPos.set(t, {});

  for (const pos of ALL_GROUPS) {
    const cap = DEPTH_CHART_CAPS[pos];
    const starterLimit = STARTER_SLOTS[pos];
    const minVol = MIN_QUALIFYING_VOL[pos];
    const snapThresh = STARTER_SNAPS_THRESHOLD[pos];

    // Pool for starter-pool standardization
    const qualPool: number[] = [];
    for (const t of teams) {
      const list = (allByTeamPos.get(t)?.[pos] || []).slice(0, starterLimit + 1);
      for (const pl of list) {
        if (pos === 'OL') {
          if (pl.priorStarter || list.indexOf(pl) < starterLimit) qualPool.push(pl.playerZ);
        } else {
          const isQual = pl.careerVol >= minVol && (pl.estSnapsPg >= snapThresh || pl.priorStarter);
          if (isQual) qualPool.push(pl.playerZ);
        }
      }
    }
    if (qualPool.length < 20) {
      for (const t of teams) {
        const list = (allByTeamPos.get(t)?.[pos] || []).slice(0, starterLimit);
        for (const pl of list) qualPool.push(pl.playerZ);
      }
    }
    const pm = mean(qualPool);
    const ps = stdDev(qualPool);

    for (const t of teams) {
      const list = (allByTeamPos.get(t)?.[pos] || []).slice(0, cap);
      const outList: V4PlayerDepthRecord[] = [];
      const conf = targetConfByTeam.get(t) ?? null;

      let prevStarterFloor = 99;
      list.forEach((pl, idx) => {
        const isStarter = idx < starterLimit;
        let z = (pl.playerZ - pm) / ps;
        if (pos === 'OL') {
          // Blend OL team unit strength cleanly + starter vs backup tier gap
          const teamOlZ = olUnitEffZ[t] ?? 0;
          z = 0.55 * z + 0.45 * teamOlZ + (isStarter ? 0.25 : -0.45);
        }
        let rating = zToDisplayRating(z);

        // Strict Unproven Ceiling (e.g., 0-snap 5-star freshman caps 76–79.5!)
        if (pos !== 'OL' && !pl.injuryLimited && pl.careerVol < minVol && !pl.priorStarter) {
          const expFrac = clamp(pl.careerVol / Math.max(1, minVol), 0, 1);
          const capCeil = 79.0 + expFrac * 12.0;
          rating = round2(Math.min(rating, capCeil));
          if (pl.careerVol === 0) {
            rating = round2(clamp(71.5 + pl.priorZ * 5.8, 58, 79.0));
          }
        }
        // Small-sample guard for non-proven players with <= 3 games (prevents 2-game cameos hitting 97)
        if (pos !== 'OL' && !pl.priorStarter && pl.curGp > 0 && pl.curGp <= 3 && pl.careerVol < minVol * 1.5) {
          rating = round2(Math.min(rating, 84.5));
        }

        // v4.1/v4.7: Smooth in-season volume confidence ramp on QB current_rating (unless LTD_GP-protected)
        if (pos === 'QB' && throughWeek >= 6 && !pl.injuryLimited) {
          if (qbV47Enabled) {
            const targetAtt = throughWeek >= 99 ? 220 : Math.min(220, Math.max(95, throughWeek * 18));
            const curAttPg = pl.curPassAtt / Math.max(1, pl.curGp);
            const totConf = clamp(pl.curPassAtt / targetAtt, 0, 1);
            const rateConf = pl.curGp >= 4 ? clamp((curAttPg - 12.0) / (21.0 - 12.0), 0, 1) : 1.0;
            const volConf = Math.min(totConf, rateConf);
            if (volConf < 1.0 && rating > 76.0) {
              rating = round2(76.0 + (rating - 76.0) * (0.20 + 0.80 * volConf));
            }
          } else {
            const curEffVol = pl.curPassAtt + 0.5 * pl.curAdjRushAtt;
            const volConf = clamp(curEffVol / 160, 0, 1);
            if (volConf < 1.0 && rating > 79.0) {
              rating = round2(79.0 + (rating - 79.0) * (0.25 + 0.75 * volConf));
            }
          }
        }
        // v4.5: Smooth in-season workload confidence ramp & rotational-backup cap on RB current_rating
        if (pos === 'RB' && rbV45Enabled && throughWeek >= 6 && !pl.injuryLimited) {
          const curCar = pl.curRushCar ?? 0;
          const curR = pl.curRec ?? 0;
          const curEffVol = curCar + 0.5 * curR;
          const volConf = clamp(curEffVol / 95, 0, 1);
          if (volConf < 1.0 && rating > 79.0) {
            rating = round2(79.0 + (rating - 79.0) * (0.25 + 0.75 * volConf));
          }
          const touchesPg = pl.curGp >= 4 ? (curCar + curR) / pl.curGp : 99;
          if (pl.curGp >= 4 && touchesPg < 8.0) {
            const rotCap = round2(79.0 + (touchesPg / 8.0) * 3.5);
            rating = Math.min(rating, rotCap);
          }
        }
        // v4.8: Smooth in-season volume confidence ramp & rotational-backup cap on WR current_rating
        if (pos === 'WR' && wrV48Enabled && throughWeek >= 6 && !pl.injuryLimited) {
          const cRec = pl.curFbsRec ?? 0;
          const targetRec = throughWeek >= 99 ? 35 : Math.min(35, Math.max(16, throughWeek * 2.8));
          const volConf = clamp(cRec / targetRec, 0, 1);
          if (volConf < 1.0 && rating > 79.0) {
            rating = round2(79.0 + (rating - 79.0) * (0.25 + 0.75 * volConf));
          }
          const recPerIntGp = pl.curGp >= 4 ? cRec / pl.curGp : 99;
          if (pl.curGp >= 4 && (cRec < (throughWeek >= 99 ? 20 : targetRec * 0.57) || recPerIntGp < 2.2)) {
            const rotCap = round2(78.5 + clamp(recPerIntGp / 2.2, 0, 1) * 4.0);
            rating = Math.min(rating, rotCap);
          }
        }

        // v4.9: Smooth in-season volume confidence ramp & rotational-backup cap on TE current_rating
        if (pos === 'TE' && teV49Enabled && throughWeek >= 6 && !pl.injuryLimited) {
          const cRec = pl.curFbsRec ?? 0;
          const targetRec = throughWeek >= 99 ? 22 : Math.min(22, Math.max(10, throughWeek * 2.0));
          const volConf = clamp(cRec / targetRec, 0, 1);
          if (volConf < 1.0 && rating > 78.0) {
            rating = round2(78.0 + (rating - 78.0) * (0.25 + 0.75 * volConf));
          }
          const recPerIntGp = pl.curGp >= 4 ? cRec / pl.curGp : 99;
          if (cRec < (throughWeek >= 99 ? 12 : targetRec * 0.55) || (pl.curGp >= 4 && recPerIntGp < 1.3)) {
            const rotCap = round2(76.5 + clamp(recPerIntGp / 1.3, 0, 1) * 4.5);
            rating = Math.min(rating, rotCap);
          }
        }

        // v5.2-5.5: Smooth in-season volume confidence ramp & rotational-backup cap on upgraded DEF rooms
        if (isDefUpgraded(pos) && throughWeek >= 6 && !pl.injuryLimited) {
          const targetVol = throughWeek >= 99 ? minVol * 1.5 : Math.max(minVol * 0.7, minVol * 1.5 * (throughWeek / 12));
          const volConf = clamp(pl.careerVol / Math.max(1, targetVol), 0, 1);
          if (volConf < 1.0 && rating > 77.5) {
            rating = round2(77.5 + (rating - 77.5) * (0.25 + 0.75 * volConf));
          }
          if (pl.curGp >= 4 && pl.estSnapsPg < 0.70 * snapThresh) {
            const rotCap = round2(77.0 + clamp(pl.estSnapsPg / Math.max(0.1, 0.70 * snapThresh), 0, 1) * 4.5);
            rating = Math.min(rating, rotCap);
          }
          // v5.3+: close GP<=3 cameo loopholes on LB/CB/S (DL already locked in Phase 16 -> exact 0.000000 drift!)
          if (pos !== 'DL' && pl.curGp <= 3) {
            rating = round2(Math.min(rating, 81.5));
          }
        }

        // Healthy low-snap backup scaling (never applied to injury_limited stars!)
        if (pos !== 'OL' && !isStarter && !pl.injuryLimited && pl.estSnapsPg < 0.55 * snapThresh) {
          const backupCap = pos === 'QB' ? Math.min(prevStarterFloor - 4.0, 81.5) : prevStarterFloor - 2.0;
          rating = round2(Math.min(rating, Math.max(60, backupCap)));
        }

        if (isStarter) prevStarterFloor = Math.min(prevStarterFloor, rating);

        const preKey = `${t}|${pos}|${normName(pl.roster.name)}`;
        const preRating = inputs.preseasonLookup?.get(preKey) ?? null;

        outList.push({
          season: targetSeason,
          team: t,
          playerName: pl.roster.name,
          cfbdId: pl.roster.cfbd_id ?? null,
          position: pos,
          subPosition: pl.subPos,
          classYear: pl.year,
          rating,
          preseasonRating: preRating,
          weightedVol: pl.careerVol,
          priorZ: pl.priorZ,
          prodZ: pl.prodZ,
          isTransfer: pl.isTransfer,
          prevTeam: pl.prevTeam,
          depthRank: idx + 1,
          isStarter,
          conference: conf,
          estSnapsPg: pl.estSnapsPg,
          gamesPlayed: pl.curGp,
          injuryLimited: pl.injuryLimited,
          updatedThroughWeek: throughWeek,
          passBaseZ: pl.passBaseZ,
          rushBonusZ: pl.rushBonusZ,
          youthAdjZ: pl.youthAdjZ,
          offCoachVotZ: pl.offCoachVotZ,
          supportingCastZ: pl.supportingCastZ,
          avgOppRosterTalentZ: pl.avgOppRosterTalentZ,
          relativeCastZ: pl.relativeCastZ,
          absCastTaper: pl.absCastTaper,
          qbQualityGate: pl.qbQualityGate,
          supportAdjZ: pl.supportAdjZ,
          olReliefZ: pl.olReliefZ,
          curPassAtt: pl.curPassAtt,
          priorPassAtt: pl.priorPassAtt,
          effWorkloadGp: pl.effWorkloadGp,
          rbRushBaseZ: pl.rbRushBaseZ,
          rbExplRateZ: pl.rbExplRateZ,
          rbExplPgZ: pl.rbExplPgZ,
          rbWorkValBonusZ: pl.rbWorkValBonusZ,
          rbRecBonusZ: pl.rbRecBonusZ,
          rbRetBonusZ: pl.rbRetBonusZ,
          rbYouthAdjZ: pl.rbYouthAdjZ,
          rbOwnRunCastZ: pl.rbOwnRunCastZ,
          rbRelRunCastZ: pl.rbRelRunCastZ,
          rbQualityGate: pl.rbQualityGate,
          rbSupportAdjZ: pl.rbSupportAdjZ,
          curRushCar: pl.curRushCar,
          curRec: pl.curRec,
          priorRushCar: pl.priorRushCar,
          wrProdBaseZ: pl.wrProdBaseZ,
          wrApBonusZ: pl.wrApBonusZ,
          wrYouthAdjZ: pl.wrYouthAdjZ,
          wrWorkValBonusZ: pl.wrWorkValBonusZ,
          wrOppDbTalentZ: pl.wrOppDbTalentZ,
          wrDiffSchoolDisc: pl.wrDiffSchoolDisc,
          wrOwnCastZ: pl.wrOwnCastZ,
          wrRelCastZ: pl.wrRelCastZ,
          wrQualityGate: pl.wrQualityGate,
          wrSupportAdjZ: pl.wrSupportAdjZ,
          priorRec: pl.priorRec,
          wrTaperDir: pl.wrTaperDir,
          teProdBaseZ: pl.teProdBaseZ,
          teRushBonusZ: pl.teRushBonusZ,
          teYouthAdjZ: pl.teYouthAdjZ,
          teOwnCastZ: pl.teOwnCastZ,
          teRelCastZ: pl.teRelCastZ,
          teQualityGate: pl.teQualityGate,
          teSupportAdjZ: pl.teSupportAdjZ,
          teDiffSchoolDisc: pl.teDiffSchoolDisc,
          teTaperDir: pl.teTaperDir
        });
      });

      finalByTeamPos.get(t)![pos] = outList;
      depthChartPlayers.push(...outList);
    }
  }

  return {
    season: targetSeason,
    throughWeek,
    ratingsByTeam,
    unitRatingsByTeam,
    depthChartPlayers,
    allPlayersByTeamPos: finalByTeamPos,
    qbOffTalentByTeam,
    qbOverallRosterTalentByTeam: overallRosterTalentZ,
    rbTeamPassOffByTeam
  };
}

function zFromPool<T>(
  all: T[],
  pool: T[],
  keyFn: (x: T) => string,
  valFn: (x: T) => number,
  maxClamp = 3.2
): Map<string, number> {
  const baseVals = pool.map(valFn).filter(Number.isFinite);
  const m = mean(baseVals);
  const s = stdDev(baseVals);
  const out = new Map<string, number>();
  for (const x of all) {
    const v = valFn(x);
    out.set(keyFn(x), Number.isFinite(v) ? clamp((v - m) / s, -3.2, maxClamp) : 0);
  }
  return out;
}
