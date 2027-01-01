import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { LeagueData, Matchup, PoolPlayer, Team } from "./league";
import type { PreWeekLog, WinProbLog } from "./predictions";
import type { CareerLog } from "./career";
import type { ConsistencyPool } from "./espnLive";
import type { AvailabilityData } from "./availability";
import { resolveTeam } from "./team";
import { normaliseLeague } from "./leagueAttach";
import { liveAvailability } from "./liveAvailability";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { fantasyPoints, FORMAT_COOKIE, FPTS, otherLeague, parseChoice, type FormatChoice } from "./format";
import { applyFormat, measureCv, revalue } from "./formatLeague";
import { countedScores, buildSleeperLeague, sleeperWeights } from "./sleeper";
import { fetchSleeper } from "./sleeperFetch";
import { espnLeague, LeagueError } from "./espnLeague";
import { fetchEspn } from "./espnFetch";
import { sampleLeague } from "./sampleLeague";
import { buildVisitorLeague } from "./visitorLeague";
import { todaysGameLeft } from "./liveMatchup";
import { etDate } from "./dates";
import { isOwner } from "./owner";

/**
 * Parsed data files, kept for the life of the server process.
 *
 * Every page is rendered per request (the team cookie makes them dynamic), and the
 * layout and the page each call `loadLeague()` — so a click used to read and JSON.parse
 * the whole export twice before anything was sent. Now the file is parsed once and
 * reused until its modified time changes: on Vercel the data ships with the deployment
 * and never changes, and locally a fresh export is picked up on the next request.
 *
 * The cached object is SHARED across requests, so callers must not mutate it — copy
 * before sorting (`[...rows].sort(...)`), as every page already does.
 */
const jsonCache = new Map<string, { mtimeMs: number; value: Promise<unknown> }>();

async function readJson<T>(file: string): Promise<T> {
  const { mtimeMs } = await stat(file);
  const hit = jsonCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.value as Promise<T>;
  const value = readFile(file, "utf8").then((s) => JSON.parse(s) as T);
  jsonCache.set(file, { mtimeMs, value });
  // A failed read must not stick: drop it so the next request tries again.
  value.catch(() => jsonCache.delete(file));
  return value;
}

const dataFile = (name: string) => path.join(process.cwd(), "public", "data", name);

/**
 * Server-side league snapshot. Read at render time so every page ships with real data in
 * the HTML — no loading spinner for the first paint, and no client fetch to see anything.
 *
 * WHOSE LEAGUE: the one picked; with none picked, the owner's for the owner (lib/owner.ts)
 * and the made-up sample for anyone else. The owner's league never reaches a visitor.
 * A visitor's league that won't load sends them to Settings, which says why: a page of
 * someone else's teams would read as their own. `stay` is Settings itself.
 */
export async function loadLeague(stay = false): Promise<LeagueData> {
  const choice = await formatChoice();
  const owner = await isOwner();
  if (owner && choice.type === "home") return loadHome();
  const league = await loadFormat(choice, { owner });
  if (league.formatError && !owner && !stay) redirect("/settings");
  return league;
}

/** The owner's own league, exactly as exported. Pages go through loadLeague. */
export async function loadHome(): Promise<LeagueData> {
  const [raw, avail] = await Promise.all([
    readJson<LeagueData>(dataFile("league.json")),
    loadAvailability(),
  ]);
  // Normalise the optional sections. An older or partially-generated export was enough to
  // crash a production BUILD (`Cannot read properties of undefined`) rather than just
  // render an empty page — defaults make a stale file degrade instead of failing.
  return normaliseLeague(raw, avail);
}

/** The format Settings picked, off its cookie. Home when unset or outside a request. */
export async function formatChoice(): Promise<FormatChoice> {
  try {
    return parseChoice((await cookies()).get(FORMAT_COOKIE)?.value);
  } catch {
    return { type: "home" };
  }
}

/**
 * Leagues already worked out under a picked format. The layout and the page each load the
 * league, and re-scoring a season takes ~0.2 s, so one result serves every request until
 * the export changes (or, for Sleeper and visitors' ESPN leagues, for a minute or five).
 */
const formatCache = new Map<string, { at: number; value: Promise<LeagueData> }>();
const FORMAT_CACHE_MAX = 16;

export async function loadFormat(
  choice: FormatChoice,
  who: {
    /** The owner scores HIS league under a preset; anyone else, the sample. */
    owner: boolean;
    /** Your team, when the caller knows it (the MCP server); else the cookie's. */
    viewerId?: number;
  }
): Promise<LeagueData> {
  const base = await loadHome();
  const day = etDate();
  const sample = choice.type === "home" || choice.type === "sample" || (!who.owner && "format" in choice);
  const picked = "format" in choice ? choice.format : null;
  const viewer =
    choice.type === "sleeper" ? 0
    : choice.type === "espn" ? (choice.teamId ?? 0)
    : (who.viewerId ?? (sample ? await sampleTeam() : (await resolveTeam(base)).id));
  const id =
    choice.type === "sleeper" ? `sleeper:${choice.leagueId}:${choice.rosterId}`
    : choice.type === "espn" ? `espn:${choice.leagueId}`
    : `${sample ? "sample" : "home"}:${JSON.stringify(picked)}`;
  const key = `${base.generatedAt}|${day}|${viewer}|${id}`;
  const ttl = choice.type === "sleeper" ? 60_000 : choice.type === "espn" ? 5 * 60_000 : 30 * 60_000;
  const hit = formatCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = (async () => {
    const logs = await loadHomeGameLogs();
    if (choice.type === "espn") {
      const built = espnLeague(base, await fetchEspn(choice.leagueId), choice.teamId);
      const team = built.teams.find((t) => t.id === choice.teamId) ?? built.teams[0];
      return buildVisitorLeague(base, built, logs, { viewer: team.id });
    }
    if (sample) return buildVisitorLeague(base, sampleLeague(base, picked), logs, { viewer });
    if (choice.type !== "sleeper") return applyFormat(base, picked!, logs, viewer);
    const [raw, gameLeft] = await Promise.all([fetchSleeper(choice.leagueId), todaysGameLeft()]);
    const cv = measureCv(sleeperWeights(raw.league.scoring_settings).weights, logs);
    return buildSleeperLeague(base, raw, { rosterId: choice.rosterId, cv, gameLeft });
  })();
  formatCache.delete(key);
  formatCache.set(key, { at: Date.now(), value });
  if (formatCache.size > FORMAT_CACHE_MAX) formatCache.delete(formatCache.keys().next().value!);
  value.catch(() => formatCache.delete(key));
  try {
    return await value;
  } catch (err) {
    // The league is gone, private or its site is down: the last good copy, else a league
    // that always loads with the reason attached, so Settings can say why.
    console.error("[format]", err instanceof Error ? err.message : err);
    if (hit) return hit.value;
    if (sample) throw err;
    const formatError =
      err instanceof LeagueError || (err instanceof Error && choice.type === "sleeper") ? err.message : "Couldn't load that league";
    return { ...(who.owner ? base : await loadFormat({ type: "sample" }, { owner: false })), formatError };
  }
}

/** The sample team picked in Settings, by the same cookie that names the owner's. */
async function sampleTeam(): Promise<number> {
  const base = await loadHome();
  return (await resolveTeam({ ...base, teams: sampleLeague(base, null).teams.map((t) => ({ ...t, wins: 0, losses: 0, ties: 0, standing: 0 })) })).id;
}

/** One player's line for one scoring period, as ESPN reported it. */
export interface BoxLine {
  name: string;
  /** NBA games that counted for this player that week. */
  gp: number;
  min: number;
  /** Totals in `stats` order. Absent when the player did not play. */
  v?: number[];
}

export interface BoxScores {
  generatedAt: string;
  stats: string[];
  /** period -> team id -> player lines. Both keys are strings, as JSON keys are. */
  periods: Record<string, Record<string, BoxLine[]>>;
}

/**
 * Per-player weekly lines, from their own file.
 *
 * Deliberately NOT part of league.json: at 347 KB they are larger than everything else
 * put together, and only the week recap reads them. Every other page's server render
 * would pay for parsing them otherwise.
 *
 * Returns null when the file is missing — an export predating this feature must degrade
 * to the team-level recap, not to a crash.
 */
export async function loadBoxScores(): Promise<BoxScores | null> {
  let box: BoxScores;
  try {
    box = await readJson<BoxScores>(dataFile("boxscores.json"));
  } catch {
    return null;
  }
  const league = await pickedLeague();
  if (!league) return box;
  return boxScoresIn(league, box);
}

/** The box scores as `league` scores them (the MCP server passes its league; pages use the cookie's). */
export async function boxScoresFor(league: LeagueData): Promise<BoxScores | null> {
  if (!league.format) return loadHomeBoxScores();
  if (otherLeague(league.format)) return countedScores.get(league) ?? null;
  const box = await loadHomeBoxScores();
  return box && boxScoresIn(league, box);
}

async function loadHomeBoxScores(): Promise<BoxScores | null> {
  try {
    return await readJson<BoxScores>(dataFile("boxscores.json"));
  } catch {
    return null;
  }
}

function boxScoresIn(league: LeagueData, box: BoxScores): BoxScores | null {
  if (otherLeague(league.format)) return countedScores.get(league) ?? null; // its own, not the owner's
  return withLinePoints(box, league, false);
}

/** The owner, looking at his own league as it is played: the only view his files describe. */
const onHome = async () => (await formatChoice()).type === "home" && (await isOwner());

/** The league under the picked format, or null on the owner's own. */
async function pickedLeague(): Promise<LeagueData | null> {
  if (await onHome()) return null;
  const league = await loadLeague();
  return league.format ? league : null;
}

/** Player lines with fantasy points on the end, in a points league. `single` = one game each. */
function withLinePoints<T extends { stats: string[]; periods: Record<string, Record<string, Array<{ v?: number[] }>>> }>(
  file: T,
  league: LeagueData,
  single: boolean
): T {
  const w = league.format?.kind === "points" ? (league.format.weights ?? {}) : null;
  if (!w) return file;
  const none = { TD: 0, PT40: 0, PT50: 0 };
  const line = (v: number[]) => Object.fromEntries(file.stats.map((s, i) => [s, v[i] ?? 0]));
  const add = (v: number[]) => [...v, fantasyPoints(w, single ? line(v) : { ...none, ...line(v) }, single)];
  return {
    ...file,
    stats: [...file.stats, FPTS],
    periods: Object.fromEntries(
      Object.entries(file.periods).map(([p, teams]) => [
        p,
        Object.fromEntries(Object.entries(teams).map(([t, rows]) => [t, rows.map((r) => (r.v ? { ...r, v: add(r.v) } : r))])),
      ])
    ),
  };
}

/** One counted player-day of a finished week (gamelogs.json). */
export interface GameLogLine {
  name: string;
  /** ISO date (Eastern). */
  date: string;
  /** That day's line, `stats` order. */
  v: number[];
}

export interface GameLogs {
  generatedAt: string;
  stats: string[];
  /** period -> team id -> counted day-lines. Finished weeks only. */
  periods: Record<string, Record<string, GameLogLine[]>>;
}

/**
 * Each finished week's counted day-by-day lines (Weekly Recap's best games), written by
 * the export from the same per-day ESPN reads as the missed/bench-game counts. Null when
 * the export has not written it yet - the recap then leaves that section out.
 */
export async function loadGameLogs(): Promise<GameLogs | null> {
  const logs = await loadHomeGameLogs();
  const league = await pickedLeague();
  if (!logs || !league) return logs;
  return otherLeague(league.format) ? null : withLinePoints(logs, league, true);
}

/** loadGameLogs for a given league rather than the cookie's. */
export async function gameLogsFor(league: LeagueData): Promise<GameLogs | null> {
  const logs = await loadHomeGameLogs();
  if (!logs || !league.format) return logs;
  return otherLeague(league.format) ? null : withLinePoints(logs, league, true);
}

/** loadPredictions for a given league: forecasts were only logged for the site's own. */
export async function predictionsFor(league: LeagueData): Promise<PreWeekLog | null> {
  if (league.format) return null;
  try {
    return await readJson<PreWeekLog>(dataFile("predictions.json"));
  } catch {
    return null;
  }
}

async function loadHomeGameLogs(): Promise<GameLogs | null> {
  try {
    return await readJson<GameLogs>(dataFile("gamelogs.json"));
  } catch {
    return null;
  }
}

/**
 * The pre-week forecast log. Its own file for the same reason box scores are: it is
 * APPEND-ONLY and survives every rebuild, while league.json is regenerated from scratch
 * each run. Returns null when it does not exist yet, which is the normal state until a
 * season has actually run with the recorder in place — see lib/predictions.ts.
 */
export async function loadPredictions(): Promise<PreWeekLog | null> {
  // Logged under the site's own format; another one has no forecasts of its own to show.
  if (!(await onHome())) return null;
  try {
    return await readJson<PreWeekLog>(dataFile("predictions.json"));
  } catch {
    return null;
  }
}

/**
 * The win-probability log (scripts/build_data.py record_winprob_reading): one reading of
 * every matchup per data refresh, for the week's win-probability chart. Append-only like
 * the forecast log. Null until the first refresh has written it.
 */
export async function loadWinProbLog(): Promise<WinProbLog | null> {
  // Logged under the site's own format; another one has no forecasts of its own to show.
  if (!(await onHome())) return null;
  try {
    return await readJson<WinProbLog>(dataFile("winprob-log.json"));
  } catch {
    return null;
  }
}

/**
 * Career history across every league and season. Its own file because it is built on
 * demand by scripts/build_history.py rather than by the hourly export — finished seasons
 * do not change. Null until that script has been run.
 */
export async function loadCareer(): Promise<CareerLog | null> {
  try {
    return await readJson<CareerLog>(dataFile("career.json"));
  } catch {
    return null;
  }
}

/**
 * The league-wide game-to-game spread baseline, from scripts/build_consistency.mjs.
 *
 * Its own file for the same reason career.json is: built by a separate script off ~290
 * ESPN game logs, and fixed now the season is over. Only the Agent reads it, and only to
 * turn a bare "± 7.1" into a percentile. Null until that script has been run.
 */
export async function loadConsistency(): Promise<ConsistencyPool | null> {
  try {
    return await readJson<ConsistencyPool>(dataFile("consistency.json"));
  } catch {
    return null;
  }
}

/** How far ONE GAME spreads per category, from scripts/build_game_spread.mjs. */
export interface GameSpread {
  season: number;
  games: number;
  /** PTS, 3PM, AST, REB, STL, BLK, TO, and "FG%"/"FT%" as makes − league rate × attempts. */
  spread: Record<string, number>;
}

/**
 * The single-game spreads Game Day values a night with (see makeGameValuer). Fixed per
 * season, built from last season's logs. Null when the file is missing — Game Day then
 * falls back to the Player Card's season scale.
 */
export async function loadGameSpread(): Promise<GameSpread | null> {
  try {
    return await readJson<GameSpread>(dataFile("game-spread.json"));
  } catch {
    return null;
  }
}

/**
 * Will They Play (lib/availability.ts). Null when the export has not written it yet —
 * the page then says so rather than showing anything made up.
 */
export async function loadAvailability(): Promise<AvailabilityData | null> {
  let raw: AvailabilityData;
  try {
    raw = await readJson<AvailabilityData>(dataFile("availability.json"));
  } catch {
    return null;
  }
  // Next games that are final since the export, resolved from the NBA's box scores
  // (lib/liveAvailability.ts). Shared by the layout's and the page's calls in one request.
  const key = `${raw.generatedAt}|${Math.floor(Date.now() / LIVE_AVAIL_TTL)}`;
  if (liveAvail?.key !== key) {
    const value = (async () => {
      const league = await readJson<LeagueData>(dataFile("league.json")).catch(() => null);
      const ids = new Map<string, string>();
      for (const p of league?.seasonData?.playerPool ?? []) {
        if (p.playerId != null) ids.set(p.name, String(p.playerId));
      }
      // ESPN slow: the export's numbers after 3 s rather than a stalled page.
      const fallback = new Promise<AvailabilityData>((resolve) =>
        setTimeout(() => resolve(liveAvailability(raw, new Map(), new Date(0))), 3000)
      );
      return Promise.race([liveAvailability(raw, ids), fallback]);
    })().catch(() => liveAvailability(raw, new Map(), new Date(0))); // new Date(0): strips the branches only
    liveAvail = { key, value };
  }
  return liveAvail.value;
}

/** How long one live read of the box scores is reused across requests. */
const LIVE_AVAIL_TTL = 60_000;
let liveAvail: { key: string; value: Promise<AvailabilityData> } | null = null;

/** One team's week-0 power ranking (see loadWeek0). */
export interface Week0Rank {
  teamId: number;
  teamName: string;
  /** Whole-roster value: the Value Power Rankings' "Total Value". */
  value: number;
  place: number;
}

/**
 * WEEK 0 of the power rankings: the Value Power Rankings as they stood before the first
 * game, snapshotted ONCE into public/data/power-week0.json (owner, 2026-10-20) so it stays
 * fixed while the live values move. Week 1's movement is measured from it. Null when the
 * file is missing — the pages then simply have no week 0.
 */
export async function loadWeek0(): Promise<Week0Rank[] | null> {
  if (!(await onHome())) return null;
  try {
    const raw = await readJson<{ teams: Week0Rank[] }>(dataFile("power-week0.json"));
    return [...(raw.teams ?? [])].sort((a, b) => a.place - b.place);
  } catch {
    return null;
  }
}

/** One finished season's player pool, from public/data/archive/league-<season>.json. */
export interface ArchivedPool {
  /** ESPN's season year: 2026 = the 2025-26 season. */
  season: number;
  pool: PoolPlayer[];
}

/*
 * The fields the Player Card's percentile panel reads (lib/percentiles.ts). An archived
 * export is ~650 KB, almost all of it the parts no previous-season bar needs (matchups,
 * schedules, each row's three-season `history`), and this ships to the client.
 */
const ARCHIVE_KEYS = [
  "name", "playerId", "nbaTeam", "position", "owner", "status", "gp",
  "value", "recent", "trend", "recent15", "trend15", "fgPct", "ftPct", "tpPct",
  "PTS", "REB", "AST", "STL", "BLK", "3PM", "TO", "FGM", "FGA", "FTM", "FTA", "3PA",
  "DD", "TW", "last30", "last15",
] as const;

/**
 * Every archived season before `current`, newest first. Each season is archived by the
 * season switch (league-<season>.json), so new years appear here on their own. An empty
 * list when there is no archive — the card then offers the current season only.
 */
export async function loadArchivedPools(current: number): Promise<ArchivedPool[]> {
  const dir = path.join(process.cwd(), "public", "data", "archive");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const seasons = names
    .map((n) => /^league-(\d{4})\.json$/.exec(n)?.[1])
    .filter((s): s is string => !!s)
    .map(Number)
    .filter((s) => s < current)
    .sort((a, b) => b - a);

  const picked = await pickedLeague();
  // Who owned a player back then is the owner's league history; the numbers are anyone's.
  const mine = await isOwner();
  const out: ArchivedPool[] = [];
  for (const season of seasons) {
    try {
      const raw = await readJson<LeagueData>(path.join(dir, `league-${season}.json`));
      const pool = (raw.seasonData?.playerPool ?? []).map((p) => {
        const slim: Record<string, unknown> = {};
        for (const k of ARCHIVE_KEYS) if (k in p) slim[k] = p[k as keyof PoolPlayer];
        if (!mine && slim.owner !== "FA") slim.owner = "";
        return slim as unknown as PoolPlayer;
      });
      if (pool.length) out.push({ season, pool: picked ? revalue(picked, pool).pool : pool });
    } catch {
      // A malformed archive drops that one season, not the page.
    }
  }
  return out;
}

/**
 * Which team is "yours" — read from the team cookie, falling back to the export's
 * default. Async because it touches request headers; see lib/team.ts for why a cookie
 * rather than localStorage.
 */
export { DEFAULT_TEAM_NAME as DEFAULT_TEAM } from "./team";

export async function myTeam(league: LeagueData): Promise<Team> {
  return resolveTeam(league);
}

export interface ResolvedMatchup {
  matchup: Matchup;
  isHome: boolean;
  youName: string;
  oppName: string;
  oppId: number;
}

export function resolveMatchup(
  league: LeagueData,
  teamId: number
): ResolvedMatchup | null {
  const matchup = league.matchups.find(
    (m) => m.homeId === teamId || m.awayId === teamId
  );
  if (!matchup) return null;
  const isHome = matchup.homeId === teamId;
  const oppId = isHome ? matchup.awayId : matchup.homeId;
  const byId = new Map(league.teams.map((t) => [t.id, t]));
  return {
    matchup,
    isHome,
    youName: byId.get(teamId)?.name ?? "Your team",
    oppName: byId.get(oppId)?.name ?? "Opponent",
    oppId,
  };
}

/**
 * Trim the league down to what ONE client component actually needs.
 *
 * Anything passed from a server component to a client component is serialised into the
 * page's payload. Passing the whole `league` object put the entire 258 KB export into the
 * HTML of every interactive page — /player-value shipped 405 KB, /scoreboard 314 KB,
 * against 23 KB for a pure server page. The browser was downloading all ten matchups, 98
 * free agents, 289 pool players and every season table just to render one scoreboard.
 *
 * Returns the same `LeagueData` shape with the unused parts emptied, so component
 * signatures don't change — the caller just declares what it needs.
 */
export function trimLeague(
  league: LeagueData,
  keep: {
    /** Keep only this team's matchup (with rosters); drop the other nine. */
    matchupTeamId?: number;
    freeAgents?: boolean;
    playerPool?: boolean;
    /** Final totals for past weeks. ~22 KB, so off unless the page renders one. */
    periodResults?: boolean;
    /** Season-wide tables (standings, rankings, schedules, odds). */
    seasonTables?: boolean;
  } = {}
): LeagueData {
  const matchups =
    keep.matchupTeamId == null
      ? []
      : league.matchups.filter(
          (m) => m.homeId === keep.matchupTeamId || m.awayId === keep.matchupTeamId
        );

  const sd = league.seasonData ?? {};
  return {
    ...league,
    matchups,
    // Server-only (buildFutureWeek): ~250 KB the client never reads.
    availabilityAhead: undefined,
    availabilityReturn: undefined,
    freeAgents: keep.freeAgents ? league.freeAgents : [],
    periodResults: keep.periodResults ? league.periodResults : [],
    seasonData: {
      playerPool: keep.playerPool ? sd.playerPool : undefined,
      ...(keep.seasonTables
        ? {
            standings: sd.standings,
            powerRankings: sd.powerRankings,
            schedules: sd.schedules,
            playoffOdds: sd.playoffOdds,
            championshipFinalists: sd.championshipFinalists,
            teamSeasonStats: sd.teamSeasonStats,
          }
        : {}),
    },
  };
}
