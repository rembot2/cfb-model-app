import fs from 'node:fs';
import path from 'node:path';
import { CfbdClient, type CfbdGame, type CfbdTeamGameStat } from '../lib/data/cfbd';

const CACHE_DIR = path.join(process.cwd(), '.cache', 'cfbd');
const GAME_SEASONS = [2019, 2020, 2021];
const META_SEASONS = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeSeasonType(value: unknown): 'regular' | 'postseason' {
  return String(value || 'regular').toLowerCase() === 'postseason' ? 'postseason' : 'regular';
}

function getMaxRegularWeek(games: CfbdGame[]) {
  const weeks = games
    .filter((g) => normalizeSeasonType(g.seasonType) === 'regular')
    .map((g) => Number(g.week))
    .filter(Number.isFinite);
  return weeks.length ? Math.max(...weeks) : 15;
}

function getModelWeek(seasonType: 'regular' | 'postseason', week: unknown, maxRegularWeek: number) {
  const w = Number(week);
  if (!Number.isFinite(w)) return null;
  return seasonType === 'postseason' ? maxRegularWeek + w : w;
}

function deriveRushRate(offense: Record<string, any> | undefined) {
  const rushTotal = numberOrNull(offense?.rushingPlays?.totalPPA);
  const passTotal = numberOrNull(offense?.passingPlays?.totalPPA);
  const rushPpa = numberOrNull(offense?.rushingPlays?.ppa);
  const passPpa = numberOrNull(offense?.passingPlays?.ppa);
  if (
    rushTotal === null || passTotal === null ||
    rushPpa === null || passPpa === null ||
    rushPpa === 0 || passPpa === 0
  ) {
    return null;
  }
  const rushPlays = Math.abs(rushTotal / rushPpa);
  const passPlays = Math.abs(passTotal / passPpa);
  const total = rushPlays + passPlays;
  return total > 0 ? rushPlays / total : null;
}

function mapGameRow(game: CfbdGame, maxRegularWeek: number) {
  const seasonType = normalizeSeasonType(game.seasonType);
  return {
    cfbd_game_id: game.id,
    season: game.season,
    week: game.week,
    model_week: getModelWeek(seasonType, game.week, maxRegularWeek),
    season_type: seasonType,
    home_team: game.homeTeam,
    away_team: game.awayTeam,
    home_points: game.homePoints ?? null,
    away_points: game.awayPoints ?? null,
    neutral_site: Boolean(game.neutralSite),
    completed: game.homePoints != null && game.awayPoints != null
  };
}

function mapTeamGameStatRow(
  stat: CfbdTeamGameStat,
  gameMap: Map<number, CfbdGame>,
  season: number,
  requestedSeasonType: 'regular' | 'postseason',
  maxRegularWeek: number
) {
  const game = gameMap.get(stat.gameId);
  const seasonType = normalizeSeasonType(stat.seasonType || game?.seasonType || requestedSeasonType);
  const week = stat.week ?? game?.week ?? null;
  const rushRate = deriveRushRate(stat.offense);

  return {
    cfbd_game_id: stat.gameId ?? game?.id ?? null,
    season: stat.season ?? game?.season ?? season,
    week,
    model_week: week === null ? null : getModelWeek(seasonType, week, maxRegularWeek),
    season_type: seasonType,
    team: stat.team,
    opponent: stat.opponent,
    is_home: game ? game.homeTeam === stat.team : null,
    neutral_site: game ? Boolean(game.neutralSite) : false,
    ppa_off: numberOrNull(stat.offense?.ppa),
    ppa_def: numberOrNull(stat.defense?.ppa),
    success_off: numberOrNull(stat.offense?.successRate),
    success_def: numberOrNull(stat.defense?.successRate),
    pts_per_drive_off: numberOrNull(stat.offense?.pointsPerDrive),
    pts_per_drive_def: numberOrNull(stat.defense?.pointsPerDrive),
    rush_ppa_off: numberOrNull(stat.offense?.rushingPlays?.ppa),
    rush_ppa_def: numberOrNull(stat.defense?.rushingPlays?.ppa),
    pass_ppa_off: numberOrNull(stat.offense?.passingPlays?.ppa),
    pass_ppa_def: numberOrNull(stat.defense?.passingPlays?.ppa),
    rush_rate_off: rushRate,
    pass_rate_off: rushRate === null ? null : 1 - rushRate
  };
}

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

async function main() {
  loadEnvLocal();
  if (!process.env.CFBD_API_KEY) {
    console.error('Missing CFBD_API_KEY in .env.local or environment. Add it and re-run:');
    console.error('  npx tsx scripts/backfill-cfbd-cache.ts');
    process.exit(1);
  }

  const cfbd = new CfbdClient();
  const report: Record<string, any> = { games: {}, stats: {}, coaches: {}, talent: {}, gaps: [] };

  for (const season of GAME_SEASONS) {
    console.log(`Fetching ${season} FBS teams, games, and advanced game stats...`);
    const [fbsTeams, regularGames, postseasonGames, regularStats, postseasonStats] = await Promise.all([
      cfbd.getTeams(season),
      cfbd.getGames(season, 'regular'),
      cfbd.getGames(season, 'postseason'),
      cfbd.getAdvancedGameStats(season, 'regular'),
      cfbd.getAdvancedGameStats(season, 'postseason')
    ]);

    const fbsSet = new Set(fbsTeams.map((t: any) => String(t.school || '').trim()).filter(Boolean));
    const allGames = [...regularGames, ...postseasonGames];
    const maxRegWeek = getMaxRegularWeek(allGames);
    const gameMap = new Map(allGames.map((g) => [g.id, g]));

    const fbsGames = allGames
      .filter((g) => g.homePoints != null && g.awayPoints != null && fbsSet.has(g.homeTeam) && fbsSet.has(g.awayTeam))
      .map((g) => mapGameRow(g, maxRegWeek));

    const stats = [
      ...regularStats.map((s) => mapTeamGameStatRow(s, gameMap, season, 'regular', maxRegWeek)),
      ...postseasonStats.map((s) => mapTeamGameStatRow(s, gameMap, season, 'postseason', maxRegWeek))
    ].filter((s) => s.team && s.opponent && s.ppa_off !== null);

    writeJson(path.join(CACHE_DIR, `games-${season}.json`), fbsGames);
    writeJson(path.join(CACHE_DIR, `team-game-stats-${season}.json`), stats);
    report.games[season] = fbsGames.length;
    report.stats[season] = stats.length;
    if (season === 2020) {
      report.gaps.push(`2020 COVID-shortened season: ${fbsGames.length} completed FBS-vs-FBS games`);
    }
  }

  for (const season of META_SEASONS) {
    console.log(`Fetching ${season} coaches and talent composite...`);
    const [coaches, talent] = await Promise.all([
      cfbd.getCoaches(season),
      cfbd.getTalent(season)
    ]);

    writeJson(path.join(CACHE_DIR, `coaches-${season}.json`), coaches);
    writeJson(path.join(CACHE_DIR, `talent-${season}.json`), talent);
    report.coaches[season] = coaches.length;
    report.talent[season] = talent.length;
    if (talent.length < 120) {
      report.gaps.push(`${season} talent composite has ${talent.length} rows (missing teams will use FBS median fallback)`);
    }
  }

  writeJson(path.join(CACHE_DIR, 'manifest.json'), {
    fetchedAt: new Date().toISOString(),
    ...report
  });
  console.log('\nCFBD backfill complete. Summary:');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
