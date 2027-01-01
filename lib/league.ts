/**
 * Shapes of the generated league.json (see scripts/build_data.py) and the helpers that
 * turn it into what the Scoreboard renders.
 */

import type { LeagueMeta, MatchupOutcome, Moments, StatVector } from "./probability";
import { addMoments, matchupOutcome, RATIO_PAIRS, subtractMoments, withCurrentTotals } from "./probability";
import { etDate } from "./dates";
import type { DraftPick } from "./dynasty";

export interface PlayerRow {
  name: string;
  nbaTeam: string;
  /**
   * COUNTED games left: on a day more of the roster plays than there are starting
   * slots, the lowest-VALUE players lose that day. What the projections multiply by — not
   * what to show as "games left" (see `scheduledGames`).
   */
  gamesLeft: number;
  /**
   * His team's games left in the window (injury-aware, no slot cap) — the GL column.
   * Absent on exports built before it was added.
   */
  nbaGamesLeft?: number;
  /** Per-game averages (season blended with last 30). Moments derive from this. */
  avg: StatVector;
  /**
   * Value of `avg` over all 15 league categories, scored against every rostered player in the league — the rank
   * for who sits on a crowded day, the same one the export's counted games used. Absent
   * on exports built before 2026-10-21; callers fall back to points per game.
   */
  value?: number;
  status: string;
  /**
   * Set on a FUTURE week's rows only (lib/futureWeek.ts): `status` there is his EXPECTED
   * status for that week (today's ESPN status against his expected return), and this is the
   * note shown beside it - "exp." or "exp. back 12/10".
   */
  statusNote?: string;
  injured: boolean;
  /**
   * A FUTURE week's row only (lib/futureWeek.ts): the days he is fit to play but outside
   * the 13 active spots that week (lowest value with more than 13 on the roster), so those
   * games don't count. Not `injured` - the grid shows them as not counting, not as out;
   * days before an injury return stay out.
   */
  capped?: string[];
  /**
   * BENCH FILL (2026-11-21, lib/lineupCount.ts): expected extra games from days he starts on
   * the bench but gets a spot because someone ahead of him does not play. Set only on the
   * win probability's sides; already inside their moments, NOT in `gamesLeft`.
   */
  benchFill?: number;
  /**
   * One-game leagues only (lib/oneGame.ts): his week as it counts. `banked` is the score he
   * holds now, `exp` / `sd` what he is worth with his remaining games, `lockAt` the score
   * to lock his next game at, `starting` whether he is in the best lineup for the week.
   */
  week?: { banked: number; exp: number; sd: number; lockAt: number; starting: boolean; games: number };
}

/** A waiver-pool player. Same shape as PlayerRow minus roster-only fields. */
export interface FreeAgent {
  name: string;
  nbaTeam: string;
  gamesLeft: number;
  avg: StatVector;
  status: string;
  /** Value on the rosters' scale (see PlayerRow.value). Absent on older exports. */
  value?: number;
}

export interface TeamSide {
  players: PlayerRow[];
  /** Projected REMAINING production. Zero for a completed period. */
  projMu: StatVector;
  projVar: StatVector;
  /**
   * The week term (withWeekTerm), set on the gauge's sides only: added to `projVar` by
   * `sideMoments`, never part of `projVar` itself, so player swaps stay exact.
   */
  projWk?: StatVector;
  /** Snapshot of banked totals; api/live supersedes this. */
  current: StatVector;
  /** The score ESPN shows, in a visitor's points league (lib/visitorLeague.ts). */
  points?: number;
}

export interface Matchup {
  homeId: number;
  awayId: number;
  home: TeamSide;
  away: TeamSide;
}

/** Used/max for one team's "Matchup Acquisition Limit" — ESPN's own box-score line. */
export interface AcquisitionSummary {
  used: number;
  max: number;
}

/** One finished matchup: final banked totals only, no rosters. */
export interface PeriodGame {
  homeId: number;
  awayId: number;
  home: StatVector;
  away: StatVector;
  /**
   * Acquisitions used against this matchup's allowance. Optional: absent when the
   * exporter couldn't resolve the ESPN matchupPeriodId, the date window, or the raw
   * transaction counter for that team — never a guessed number.
   */
  homeAcq?: AcquisitionSummary;
  awayAcq?: AcquisitionSummary;
  /** The scores ESPN shows, in a visitor's points league (see TeamSide.points). */
  homePoints?: number;
  awayPoints?: number;
}

export interface PeriodResult {
  period: number;
  games: PeriodGame[];
}

export interface Team {
  id: number;
  name: string;
  abbrev: string;
  wins: number;
  losses: number;
  ties: number;
  standing: number;
}

export interface StandingRow {
  teamId: number;
  teamName: string;
  standing: number;
  /**
   * ESPN's final placing once the bracket is done — the number the league actually
   * remembers, which is NOT the category-record order (`standing`). Optional because
   * it is 0/absent mid-season and in exports built before it was added.
   */
  finalStanding?: number;
  wins: number;
  losses: number;
  ties: number;
  winPct: number;
  allPlayWins: number;
  allPlayLosses: number;
  allPlayTies: number;
  /** All-play win rate: how you'd score against the whole league every week. */
  allPlayPct: number;
  /** Actual wins minus all-play expectation — schedule luck, not skill. */
  luck: number;
  /** Fantasy points for / against (points leagues), and roto points (roto leagues). */
  pointsFor?: number;
  pointsAgainst?: number;
  rotoPoints?: number;
  /**
   * Roster churn for the season. Optional because exports built before these were added
   * don't carry them — the column hides itself rather than printing zeros that would
   * read as "this manager never touched their team".
   */
  acquisitions?: number;
  drops?: number;
  trades?: number;
  /**
   * Roster-management moves ESPN counts separately from acquisitions: activating a
   * bench spot, stashing someone on IR. Optional for the same reason as the three
   * above - absent on an export built before they were added.
   */
  moveToActive?: number;
  moveToIR?: number;
  /**
   * NBA games a rostered player's team played that he didn't, summed over every
   * completed day (`fetch_daily_counts` in build_data.py). Rest days are in it too:
   * ESPN keeps no history of injury status. Absent when the fetch failed or on an
   * older export - the column then reads "—", never a 0.
   */
  gamesMissed?: number;
  /**
   * Games a player played from a Bench slot, counted only on days the team had no more
   * players playing than starting slots - an 11th player sitting isn't a mistake.
   * Optional for the same reason as `gamesMissed`.
   */
  benchGames?: number;
  catTotals: Record<string, number>;
}

export interface PowerRankingRow {
  teamId: number;
  teamName: string;
  rank: number;
  prevRank: number;
  delta: number;
  powerPct: number;
  recentPct: number;
  form: string;
  sos: number;
  record: number[];
  rankHistory: number[];
}

export interface ScheduleRow {
  period: number;
  matchup: string;
  result: string;
  score: string;
  winPct: string;
  opponent: string;
  manager: string;
}

export interface PlayoffOddsRow {
  teamId: number;
  teamName: string;
  playoffProb: number;
  advanceProb: number;
  championshipProb: number;
  inPlayoffs: boolean;
  record: number[];
  /**
   * Mean final regular-season record [W, L, T] across the same simulated seasons that
   * produced `playoffProb` — categories, in an each-category league. Absent on exports
   * built before it was added.
   */
  projRecord?: number[];
  /**
   * Chance of finishing on each seed, keyed by seed number as a string, plus
   * `no_playoffs`. Only meaningful before the bracket starts — optional because it is
   * absent from exports built before it was added.
   */
  seedProbs?: Record<string, number>;
  /**
   * Matchup period (as a string) -> the most likely category score [W, L] and win / tie
   * probability for each unplayed week, from the same simulated seasons. The user's
   * current week is not in it (that comes from the matchup snapshot). Absent on exports
   * built before it was added.
   */
  /** `xcats` = mean categories won; absent on exports built before 2026-12-06. */
  projWeeks?: Record<string, { score: number[]; xcats?: number; win: number; tie: number }>;
}

export interface PoolPlayer {
  /**
   * Which season this player's line describes (scripts/build_data.py, 2026-27 switch):
   * "current" = this season's actuals; "last" = LAST season's line, shown until he plays
   * this season; "proj" = ESPN's projection (a rookie, no last season). Absent on older
   * exports, which were always "current".
   */
  statSource?: "current" | "last" | "proj" | "blend";
  /**
   * The games the season line RESTS ON, when that differs from `gp`: a "blend" mixes this
   * season's few games with all of last season's, so it is both. Absent = `gp`. Read
   * through `gamesFor` (lib/percentiles.ts), never directly.
   */
  sampleGp?: number;
  /**
   * The line `value` was scored from, when the row now shows a different one. Set only
   * by `thisSeasonOnly` (lib/playerPool.ts): it swaps in his actual games but keeps the
   * site-wide `value`, so the card's Offence/Other bars read this line to add up to it.
   */
  valueLine?: Record<string, number>;
  name: string;
  nbaTeam: string;
  position: string;
  /**
   * Every position ESPN considers this player eligible for ("PG/SG" players carry
   * both), not just the single default `position` above. Optional because exports
   * built before this field existed won't have it — callers that need it should fall
   * back to `[position]`.
   */
  eligibleSlots?: string[];
  /** Fantasy team that owns them, or "" / "Waivers" when free. */
  owner: string;
  status: string;
  playerId: number | null;
  /**
   * Current starting-lineup slot ("PG", "Bench", "IR", ...) and how the player was
   * added to their roster ("Draft", "Free Agency", "Waiver", "Trade"). Both are "" for a
   * free agent (never rostered) and for exports built before these fields were added.
   */
  lineupSlot?: string;
  acquisitionType?: string;
  /** Value (all 15 categories): standard deviations above/below a replacement-level player. */
  value: number;
  recent: number;
  trend: number;
  recent15: number;
  trend15: number;
  fgPct: number;
  ftPct: number;
  tpPct: number;
  PTS: number; REB: number; AST: number; STL: number; BLK: number;
  "3PM": number; TO: number; FGM: number; FGA: number; FTM: number;
  FTA: number; "3PA": number; DD: number;
  /**
   * The three fields below exist for the draft projection (`lib/projection.ts`) and are
   * all OPTIONAL, because an export built before they were added must degrade rather
   * than crash — and because two of them can genuinely be missing for a real player.
   */
  /** Games behind the season line above: its sample size. */
  gp?: number;
  /** Age and NBA seasons completed, from ESPN's NBA rosters. Absent for a player not
   *  on one (retired, overseas, two-way churn) — the projection treats that as "peak". */
  age?: number;
  exp?: number;
  /** The recent windows' own per-game lines, plus each window's `gp`. Absent when the
   *  player had no games in that window — which is NOT the same as a line of zeros, and
   *  is why the Player Card falls back to the season line rather than printing noughts. */
  last30?: Partial<Record<string, number>> & { gp?: number };
  last15?: Partial<Record<string, number>> & { gp?: number };
  /**
   * Up to three seasons of career per-game history, NEWEST FIRST, from ESPN's athlete
   * pages (scripts/build_data.py `fetch_player_history`).
   *
   * Carries `min`, which nothing else in the export does — and minutes are what let the
   * draft projection separate the three things a single season conflates: production per
   * minute, the minutes a role gives you, and the games you were available for. Absent
   * for a player ESPN has no career page for; the projection falls back to a
   * single-season path.
   */
  history?: SeasonLine[];
  /**
   * ESPN's own published rankings for the season being drafted FOR, plus live ADP — the
   * outside opinion the draft board is measured against.
   *
   * `espnRank` is the **ROTO** rank, which is the one that matches this league's category
   * scoring; `espnStdRank` is the points-league rank, carried only so the two can be
   * compared (Giannis is STANDARD 3 and ROTO 15 — the gap IS the format). `adp` is what
   * drafters actually do, which is a different signal from what a ranker says.
   *
   * All optional: ESPN ranks about 260 of the ~290 pool and publishes these only once the
   * next fantasy season has rolled over.
   */
  espnRank?: number;
  espnStdRank?: number;
  adp?: number;
}

/** One past season's per-game line. `min` is minutes per game. */
export interface SeasonLine {
  season: number;
  gp: number;
  min: number;
  FGM: number; FGA: number; FTM: number; FTA: number;
  "3PM": number; "3PA": number;
  REB: number; AST: number; STL: number; BLK: number; TO: number; PTS: number;
}

export interface SeasonPlayerLine {
  name: string;
  gp: number;
  [stat: string]: number | string;
}

export interface TeamSeasonStats {
  totals: Record<string, number>;
  players: SeasonPlayerLine[];
}

export interface RecentMoveRow {
  /** ISO timestamp. */
  date: string;
  team: string;
  /** "Add" / "Waiver Add" / "Drop" / "Trade" / "Moved", or a title-cased fallback for an
   *  ESPN action type not in the known set. */
  action: string;
  player: string;
  /** Roster slot the player was moved into/out of, when ESPN reports one. */
  position: string;
}

export interface SeasonData {
  playerPool?: PoolPlayer[];
  /** Dynasty leagues: every tradable pick of the next three drafts and who holds it. */
  draftPicks?: DraftPick[];
  /** Keyed by team id (string, since JSON keys are strings). */
  teamSeasonStats?: Record<string, TeamSeasonStats>;
  standings?: StandingRow[];
  powerRankings?: { weeks: number[]; teams: PowerRankingRow[] };
  /** Keyed by team id (as a string, since JSON keys are strings). */
  schedules?: Record<string, ScheduleRow[]>;
  playoffOdds?: PlayoffOddsRow[];
  championshipFinalists?: number[];
  /** The season engine's inputs (engine/simulation.py season_inputs). */
  seasonInputs?: import("./seasonOdds").SeasonInputs;
  /**
   * This week's sides per team as the gauge counts them at export time (lib/gaugeSides.ts,
   * from the owner's view), written by the export's Node step: banked `current` plus the
   * rest-of-week `projMu`/`projVar`. The season engine's current week and the logs read it.
   */
  currentWeekSides?: Record<string, { current: number[]; projMu: number[]; projVar: number[]; projWk?: number[] }>;
  /** League-wide add/drop/trade feed, newest first. */
  recentMoves?: RecentMoveRow[];
}

export interface LeagueData extends LeagueMeta {
  generatedAt: string;
  /**
   * Season-long team-strength spread (probit, per category), measured by
   * scripts/measure_variance.mjs - the season engine (lib/seasonOdds.ts) shifts each team
   * by N(0, teamSigma) once per simulated season.
   */
  teamSigma?: number;
  /** WEEK_UNCERTAINTY per stat, `stats` order (withWeekTerm). */
  weekUncertainty?: number[];
  /**
   * Will They Play (lib/availability.ts), attached by loadLeague: the chance of playing
   * each remaining game, [ISO date, p], for EVERY scored player (owner, 2026-11-21; it was
   * players with doubt only, option b of 2026-11-03, which left healthy players at every
   * game - they play ~92% of them). A player with no row projects every game.
   */
  availability?: Record<string, Array<[string, number]>>;
  /**
   * Will They Play for FUTURE weeks (AvailabilityPlayer.ahead), attached by loadLeague.
   * Only buildFutureWeek reads it (as that week's `availability`); trimLeague drops it.
   */
  availabilityAhead?: Record<string, Array<[string, number]>>;
  /**
   * ESPN's expected return date (YYYY-MM-DD) per player, from availability.json. Server-only
   * like `availabilityAhead`: the future-week preview counts a free agent's games from it
   * (lib/futureWeek.ts), the export's rule for rostered players.
   */
  availabilityReturn?: Record<string, string>;
  /**
   * Every rostered player's ESPN eligible slots, attached by loadLeague from the player
   * pool, so any page can seat a LEGAL lineup (lib/lineupCount.ts, lib/crowdedDays.ts).
   */
  eligibility?: Record<string, string[]>;
  /** Why the league picked in Settings could not be loaded; the site's own is shown instead. */
  formatError?: string;
  season: number;
  /** The ESPN league's own name. Optional — older exports predate it. */
  leagueName?: string;
  leaguePeriod: number;
  period: number;
  seasonOver: boolean;
  /** Weeks before the playoffs start. Optional — older exports predate it. */
  regularSeasonWeeks?: number;
  /** How many playoff rounds follow them. Optional — older exports predate it. */
  playoffRounds?: number;
  /**
   * The roster's slot shape, one entry per spot and in board order:
   * `["PG", "SG", ..., "UTIL", "UTIL", "UTIL", "Bench", ...]`. Read by the League
   * Rosters board so it can draw an empty row for an unfilled spot. Optional — older
   * exports predate it, and the board then just lists the players it has.
   */
  rosterSlots?: string[];
  /** Per-stat variance factor. The one source for turning averages into moments. */
  variance: number[];
  /**
   * Per-stat projection error (CV of the average itself), the second term of
   * `playerMoments`. Optional — older exports predate it, and their projVar left it out.
   */
  projectionError?: number[];
  statIds: Record<string, number>;
  teams: Team[];
  matchups: Matchup[];
  freeAgents: FreeAgent[];
  /** Final totals for every completed week. Optional — older exports predate it. */
  periodResults?: PeriodResult[];
  /** Season-wide data. `season` above is the YEAR — do not confuse them. */
  seasonData: SeasonData;
  /**
   * The current matchup week's NBA games per team (keyed by the same abbreviation as
   * `PlayerRow.nbaTeam`): ISO date -> opponent label ("@LAL" away, "MEM" home). The whole
   * week, played days included. Absent outside a live week and on older exports.
   */
  weekSchedule?: {
    start: string;
    end: string;
    teams: Record<string, Record<string, string>>;
  };
}

/**
 * Whether the all-play power rankings have taken over from week 0. They need week 1 to be
 * FINAL, not merely started (owner, 2026-10-21): the export scores a week as soon as any
 * box score has points, and a partial week ranks teams by how many games they happen to
 * have played — one night in, a roster with a single player out had gone from 1st to 8th.
 */
export function allPlayStarted(league: LeagueData): boolean {
  const pr = league.seasonData?.powerRankings;
  const scored = pr?.teams.some((t) => t.record.some((n) => n > 0)) ?? false;
  return scored && firstWeekFinal(league);
}

/**
 * Whether any matchup week has finished — the gate for anything built on standings.
 * Before it, every record is 0-0-0 while all-play % is already scoring the half-played
 * week 1, so Luck (win % minus all-play %) reads -70 and the "standings" are ESPN's
 * tiebreak order, not a finish (owner, 2026-10-21).
 */
export function firstWeekFinal(league: LeagueData): boolean {
  return league.seasonOver || league.leaguePeriod > 1;
}

/**
 * What to call a matchup period: "Matchup 12", or "Playoff Round 2".
 *
 * THE ONLY PLACE A PERIOD GETS A NAME. The week menu used to label past weeks with the
 * string ESPN wrote into the export ("Matchup 18", "Playoff Round 1") and the current
 * week with this function, which then said "Playoffs · Round 2" — so one list held two
 * naming schemes and the last two playoff entries looked like different kinds of thing.
 * The wording here now matches ESPN's, which is what the Schedule page shows too; label
 * every period through this function and the question can't come back.
 *
 * A playoff round spans TWO scoring periods, so the round is found by halving the
 * distance past the regular season — the same arithmetic as `resolve_view_window` in
 * the legacy app, deliberately, because both period 22 and period 23 are round 2 and
 * an exact reverse lookup of the period→label map would miss one of them. (The
 * offseason export pins `period` to 23, so this is not a hypothetical.)
 *
 * The two constants ride along in the export; the defaults here only cover exports
 * built before they were added.
 */
export function periodLabel(league: LeagueData, period = league.period): string {
  const weeks = league.regularSeasonWeeks ?? 19;
  const rounds = league.playoffRounds ?? 2;
  if (period > weeks) {
    // Sleeper's rounds are one week each; the ESPN league's span two scoring periods.
    const len = league.format?.roundWeeks ?? (league.format?.platform === "sleeper" ? 1 : 2);
    const round = Math.floor((period - weeks - 1) / len) + 1;
    if (round >= 1 && round <= rounds) return `Playoff Round ${round}`;
    return "Playoffs";
  }
  return `Matchup ${period}`;
}

/**
 * One player's (mu, variance) contribution over their remaining games.
 *
 *   mu  = games * avg
 *   var = games * (avg * varianceFactor)^2 + (games * avg * projectionError)^2
 *
 * The first term is game-to-game noise; the second is the chance the average itself is
 * wrong, a miss repeated in every game — so it grows with games^2, and a player's
 * variance is NOT additive over games. Take a player's games down from g to g' by
 * subtracting his g-game moments and adding his g'-game ones, never by subtracting
 * (g - g') games' worth. Matches build_data.py `player_moments` exactly.
 *
 * Derived here rather than shipped, so the formula has exactly one home. Variances add
 * across independent players — that identity is what makes "drop A, add B" a subtraction
 * instead of a re-simulation.
 */
export function playerMoments(
  avg: StatVector,
  gamesLeft: number,
  variance: number[],
  projectionError?: number[]
): Moments {
  const g = Math.max(0, gamesLeft);
  return {
    mu: avg.map((a) => a * g),
    var: avg.map(
      (a, i) => g * Math.pow(a * variance[i], 2) + Math.pow(g * a * (projectionError?.[i] ?? 0), 2)
    ),
  };
}

/**
 * A player's remaining-game moments when each game is only LIKELY (Will They Play, owner
 * 2026-11-03): `probs[d]` is his chance of playing game d. The number of games he plays,
 * N, is then random, with mean m = sum(p) and variance v = sum(p(1-p)).
 *
 * Per game his line is a(1 + delta) + noise, noise sd a*varianceFactor, delta the shared
 * projection error. By the law of total variance:
 *
 *   mu  = m * a
 *   var = m*(a*vf)^2 + (m*a*err)^2      <- playerMoments(avg, m): today's formula at m games
 *       + a^2 * v * (1 + err^2)         <- the new term: not knowing WHETHER he plays
 *
 * With every p at 0 or 1, v = 0 and this IS playerMoments(avg, count) — healthy players
 * are unchanged. A questionable star now widens the projection instead of counting as a
 * certain full game or none.
 */
export function availabilityMoments(
  avg: StatVector,
  probs: number[],
  variance: number[],
  projectionError?: number[]
): Moments {
  const ps = probs.map((p) => Math.min(1, Math.max(0, p)));
  const m = ps.reduce((s, p) => s + p, 0);
  const v = ps.reduce((s, p) => s + p * (1 - p), 0);
  const base = playerMoments(avg, m, variance, projectionError);
  return {
    mu: base.mu,
    var: base.var.map((x, i) => {
      const err = projectionError?.[i] ?? 0;
      return x + avg[i] * avg[i] * v * (1 + err * err);
    }),
  };
}

/**
 * His chance of playing each of his `games` remaining counted games, or null when he has
 * no Will They Play row (not in `league.availability`). The LAST `games` of his remaining dates: the
 * projection's injury-aware count already drops the games before an expected return (the
 * scorer puts 0 on those too), so averaging the whole week would charge him twice.
 */
export function availProbs(
  league: Pick<LeagueData, "availability">,
  name: string,
  games: number
): number[] | null {
  const rows = league.availability?.[name];
  if (!rows || games <= 0) return null;
  const today = etDate();
  const left = rows.filter(([d]) => d >= today).map(([, p]) => p);
  if (!left.length) return null;
  const whole = Math.floor(games);
  const frac = games - whole;
  // More counted games than dated rows (a stale export): repeat the last known chance.
  // (Was left[max(0, len - k)], which clamped to index 0 and repeated the EARLIEST chance
  // - e.g. 5% for an OUT-today player who is 90% later in the week. Fixed 2026-11-09.)
  const pick = (k: number) => (left.length - k >= 0 ? left[left.length - k] : left[left.length - 1]);
  const probs: number[] = [];
  for (let k = whole; k >= 1; k--) probs.push(pick(k));
  // Today's partly-played game counts as a fraction: scale its chance the same way.
  if (frac > 1e-9) probs.unshift(pick(whole + 1) * frac);
  return probs;
}

/**
 * A player's moments over `games` remaining games, availability-aware: availabilityMoments
 * for a player with a Will They Play row (every scored player since 2026-11-21),
 * playerMoments for one without. EVERY swap that takes a
 * roster player out or puts one in (Streamers, Bench, the planner, crowded days) uses this,
 * so it subtracts exactly what applyAvailability put into the side.
 */
export function rowMoments(
  league: Pick<LeagueData, "availability" | "variance" | "projectionError">,
  p: { name: string; avg: StatVector },
  games: number
): Moments {
  const probs = availProbs(league, p.name, games);
  return probs
    ? availabilityMoments(p.avg, probs, league.variance, league.projectionError)
    : playerMoments(p.avg, games, league.variance, league.projectionError);
}

/**
 * How a player ranks for a starting spot on a crowded day: his season value when the
 * export carries it, points per game on an export from before it did. The one copy of
 * this rule (Streamers, the planner and the lineup recount all seat by it).
 */
export function playerRank(p: { value?: number | null; avg: StatVector }, ptsIdx: number): number {
  return typeof p.value === "number" ? p.value : (p.avg[ptsIdx] ?? 0);
}

/**
 * Change a player's games in a side's projection by `delta`, starting from the `held`
 * games that projection ALREADY counts for him (his `gamesLeft` there; 0 for a pickup or
 * a player taken out, like IR). His whole moments are swapped, never the difference: the
 * projection-error term is not additive over games.
 *
 * The re-seat tools (Streamers, the planner, crowded days) used to swap from his started
 * games inside the move WINDOW instead, which is a different number whenever today is
 * locked - sitting a 3-game player with 2 in the window took M(3) - M(2) + M(0) instead of
 * M(1), leaving ~5x his real leftover variance (fixed 2026-11-09).
 */
export function shiftGames(
  league: Pick<LeagueData, "availability" | "variance" | "projectionError">,
  m: Moments,
  p: { name: string; avg: StatVector },
  held: number,
  delta: number
): Moments {
  if (!delta) return m;
  return addMoments(
    subtractMoments(m, rowMoments(league, p, held)),
    rowMoments(league, p, Math.max(0, held + delta))
  );
}

/**
 * A side's projection with each player's games swapped from certain to likely:
 * his playerMoments out, his rowMoments in. Run on the LIVE side (after remainingSide),
 * so `gamesLeft` is what is really left. Players with no Will They Play row are untouched.
 */
export function applyAvailability(league: LeagueData, side: TeamSide): TeamSide {
  if (!league.availability) return side;
  let mine: Moments = { mu: side.projMu, var: side.projVar };
  let changed = false;
  for (const p of side.players) {
    if (p.gamesLeft <= 0 || !league.availability[p.name]) continue;
    const certain = playerMoments(p.avg, p.gamesLeft, league.variance, league.projectionError);
    const likely = rowMoments(league, p, p.gamesLeft);
    mine = addMoments(subtractMoments(mine, certain), likely);
    changed = true;
  }
  return changed ? { ...side, projMu: mine.mu, projVar: mine.var } : side;
}


/** The value shown for a scored category, derived from the raw stat vector. */
export function categoryValue(
  stats: string[],
  vec: StatVector,
  cat: string
): number {
  const pair = RATIO_PAIRS[cat];
  if (pair) {
    const made = vec[stats.indexOf(pair[0])] ?? 0;
    const att = vec[stats.indexOf(pair[1])] ?? 0;
    return att > 0 ? made / att : 0;
  }
  return vec[stats.indexOf(cat)] ?? 0;
}

/** `48.7%` not `0.4868`; thousands separators on counting stats. */
export function formatValue(cat: string, v: number): string {
  if (cat.includes("%")) return `${(v * 100).toFixed(1)}%`;
  if (cat === "FPTS") return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return Math.round(v).toLocaleString("en-US");
}

export interface ScoreboardRow {
  cat: string;
  you: number;
  opp: number;
  youStr: string;
  oppStr: string;
  /** Signed relative margin, + = you ahead. TO is inverted. */
  margin: number;
  marginStr: string;
  youWins: boolean;
  oppWins: boolean;
  /** Bar width as a percentage of the half-track. */
  width: number;
}

/**
 * Build the scoreboard rows.
 *
 * The bar encodes MARGIN, not the magnitude split — a magnitude split sits near 50/50 for
 * every category regardless of how lopsided the matchup is (measured: a real 10-5 week
 * spanned only 38.7-56.5% while true margins ran +0.9% to -45%). Normalised to the
 * biggest margin in this matchup, floored at 10% so an all-close week doesn't render
 * hairline leads as full-width bars.
 */
export function scoreboardRows(
  meta: LeagueMeta,
  youVec: StatVector,
  oppVec: StatVector
): ScoreboardRow[] {
  const lower = new Set(meta.lowerIsBetter);

  const raw = meta.categories.map((cat) => {
    const you = categoryValue(meta.stats, youVec, cat);
    const opp = categoryValue(meta.stats, oppVec, cat);
    const mid = (you + opp) / 2;
    let margin = mid === 0 ? 0 : (you - opp) / mid;
    if (lower.has(cat)) margin = -margin;
    return { cat, you, opp, margin };
  });

  const peak = Math.max(0.1, ...raw.map((r) => Math.abs(r.margin)));

  return raw.map(({ cat, you, opp, margin }) => {
    const isLower = lower.has(cat);
    const youWins = isLower ? you < opp : you > opp;
    const oppWins = isLower ? opp < you : opp > you;
    let width = margin === 0 ? 0 : Math.min(100, (Math.abs(margin) / peak) * 100);
    if (width > 0 && width < 1.5) width = 1.5;
    return {
      cat,
      you,
      opp,
      youStr: formatValue(cat, you),
      oppStr: formatValue(cat, opp),
      margin,
      // One decimal below 10%: on a category won by 0.9% the precision IS the point.
      marginStr:
        margin === 0
          ? "TIED"
          : `${margin > 0 ? "+" : ""}${(margin * 100).toFixed(
              Math.abs(margin) < 0.1 ? 1 : 0
            )}%`,
      youWins,
      oppWins,
      width,
    };
  });
}

export function categoryRecord(rows: ScoreboardRow[]) {
  // A points week (lib/format.ts) is one win or loss, on the total; the other rows are detail.
  if (rows[0]?.cat === "FPTS") rows = rows.slice(0, 1);
  let win = 0;
  let loss = 0;
  let tie = 0;
  for (const r of rows) {
    if (r.youWins) win++;
    else if (r.oppWins) loss++;
    else tie++;
  }
  return { win, loss, tie };
}

/**
 * One week as the STANDINGS count it: every category in an each-category league, a single
 * win, loss or tie where the week is one result (H2H most categories, points).
 */
export function weekRecord(league: Pick<LeagueMeta, "format">, rows: ScoreboardRow[]) {
  const r = categoryRecord(rows);
  if (league.format?.kind !== "most") return r;
  return { win: +(r.win > r.loss), loss: +(r.win < r.loss), tie: +(r.win === r.loss) };
}

/** A week's score as text: "10-5-0", or "1,214.5-1,190.0" in a points league. */
export function scoreText(league: LeagueMeta, you: StatVector, opp: StatVector): string {
  if (league.format?.kind === "points") {
    return `${formatValue("FPTS", categoryValue(league.stats, you, "FPTS"))}-${formatValue("FPTS", categoryValue(league.stats, opp, "FPTS"))}`;
  }
  const r = categoryRecord(scoreboardRows(league, you, opp));
  return `${r.win}-${r.loss}-${r.tie}`;
}

/** An expected score as text: "7.0-8.0" categories, or "1,350.9-1,342.1" points. */
export function expectedText(o: MatchupOutcome): string {
  if (o.oppExpected != null) return `${formatValue("FPTS", o.expectedCats)}-${formatValue("FPTS", o.oppExpected)}`;
  return `${o.expectedCats.toFixed(1)}-${(o.categoryProbs.length - o.expectedCats).toFixed(1)}`;
}

/** Combine a side's cached projection with (possibly live) current totals. */
export function sideMoments(side: TeamSide, current: StatVector): Moments {
  const wk = side.projWk;
  return withCurrentTotals(
    wk ? { mu: side.projMu, var: side.projVar.map((v, i) => v + (wk[i] ?? 0)), wk } : { mu: side.projMu, var: side.projVar },
    current
  );
}

/**
 * Measured CV of what a pre-week projection cannot know (engine/config.py WEEK_UNCERTAINTY),
 * for an export that predates `weekUncertainty`. The export's own value always wins.
 */
const DEFAULT_WEEK_UNCERTAINTY: Record<string, number> = {
  FGM: 0.13, FGA: 0.13, FTM: 0.17, FTA: 0.17, "3PM": 0.13, "3PA": 0.14,
  REB: 0.13, AST: 0.13, STL: 0.15, BLK: 0.19, TO: 0.13, PTS: 0.14, DD: 0.12, TW: 0.14,
};

/** The week term's variance for a rest-of-week projection `mu`: (cv x mu)^2 per stat. */
export function weekTerm(league: Pick<LeagueData, "stats" | "weekUncertainty">, mu: StatVector): StatVector {
  return mu.map((m, i) => {
    const cv = league.weekUncertainty?.[i] ?? DEFAULT_WEEK_UNCERTAINTY[league.stats[i]] ?? 0;
    return (cv * Math.max(0, m)) ** 2;
  });
}

/**
 * A side with the WEEK term (2026-11-09): what nobody can know before the games are played
 * - injuries, rest days, pickups and drops, players returning - as (cv x rest-of-week
 * projection)^2. The per-player spreads are measured GIVEN the games played, so without it
 * a Monday read 96% on a week the favourite then lost. Proportional to what is LEFT, so it
 * is largest on Monday and gone by the last night. Applied once, on the gauge's sides
 * (lib/gaugeSides.ts), so every number built on them carries it.
 */
export function withWeekTerm(league: Pick<LeagueData, "stats" | "weekUncertainty">, side: TeamSide): TeamSide {
  return { ...side, projWk: weekTerm(league, side.projMu) };
}

/** Live win probability for a matchup, given whatever current totals we have. */
/**
 * A win probability as the app prints it EVERYWHERE: one decimal, "71.3%" (owner,
 * 2026-10-21). One formatter so Current Matchup, League Home, Game Day and Schedule can
 * never show the same number two ways.
 *
 * Held to 0.1%–99.9%: every caller prints a week still being played (finished weeks show
 * their score), and a matchup isn't decided until it's over (owner, 2026-10-29).
 */
export const winPctText = (p: number) =>
  `${Math.min(99.9, Math.max(0.1, p * 100)).toFixed(1)}%`;

export function winProbability(
  meta: LeagueMeta,
  side: TeamSide,
  oppSide: TeamSide,
  current: StatVector,
  oppCurrent: StatVector
) {
  return matchupOutcome(
    meta,
    sideMoments(side, current),
    sideMoments(oppSide, oppCurrent)
  );
}

/** The GL column's number: the player's scheduled games, falling back to counted games. */
export function scheduledGames(p: PlayerRow): number {
  return p.nbaGamesLeft ?? p.gamesLeft;
}

/**
 * Does the league's own name already carry the season ("Connell 2026-2027 Fantasy")? Then
 * a label must not add "· 2026-27" after it (owner, 2026-11-21). Either year of the season
 * in the name counts.
 */
export function nameHasSeason(name: string, season: number): boolean {
  return name.includes(String(season)) || name.includes(String(season - 1));
}

/**
 * xGames (owner, 2026-11-21): the counted games Will They Play expects - each start's chance
 * of being played, plus bench fill (a benched player seated when a starter sits). What the
 * projection counts; "Games left" is the starts the lineup can use if everyone plays.
 */
export function expectedGames(league: LeagueData, side: TeamSide): number {
  return side.players.reduce((a, p) => a + playerExpectedGames(league, p), 0);
}

/** One player's share of xGames: his starts' chances of being played, plus bench fill. */
export function playerExpectedGames(league: LeagueData, p: PlayerRow): number {
  const fill = p.benchFill ?? 0; // bench fill (lib/lineupCount.ts)
  if (p.gamesLeft <= 0) return fill;
  const probs = availProbs(league, p.name, p.gamesLeft);
  return (probs ? probs.reduce((s, x) => s + x, 0) : p.gamesLeft) + fill;
}
