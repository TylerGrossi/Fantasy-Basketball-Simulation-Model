import type { FreeAgent, LeagueData, Matchup, PlayerRow, TeamSide } from "./league";
import { availProbs, playerMoments, sideMoments } from "./league";
import { oneGameSide, PLAY_RATE } from "./oneGame";
import { addMoments, matchupOutcome, type MatchupOutcome, type Moments } from "./probability";
import { projectedSides, snapshotLive } from "./gaugeSides";
import { countedGames, type SeasonInputs, type SeasonPlayer } from "./seasonOdds";

/**
 * A FUTURE week as if it were the current one (owner, 2026-12-06: the preview should show
 * everything the current week does — scoreboard, day grid, rosters, odds, streamers,
 * planner, bench).
 *
 * Every current-week section reads one `league` + one `Matchup`. This builds both for a
 * week that hasn't started, from the season engine's inputs (`seasonData.seasonInputs`),
 * so the preview's sides are the SAME ones the season sim plays that week:
 *
 *   - rosters: today's, each player's injury-aware game days that week (`days`), his
 *     value, his projected per-game line
 *   - games: `countedGames` (13 active by value, idle last; 10 starters a day) -> each
 *     row's `gamesLeft`; his own days -> `nbaGamesLeft`; fewer days than his NBA team has
 *     -> `injured`, so `rosterDays` takes his LAST k days (back from injury mid-week)
 *   - `weekSchedule`: the week's dates and every NBA team's games, opponents labelled
 *     (`seasonInputs.weekSchedules`); an older export without it falls back to offsets
 *     from the current week's start, labelled "GAME"
 *   - free agents: games that week from the same schedule
 *   - Will They Play for THAT week (`availabilityAhead`, score.py's `score_ahead`: the
 *     look-ahead chained on from this week - back-to-backs, his rest habit, his usual
 *     rate, ESPN's return date) as the league's `availability`, so xGL, the projections
 *     and every swap read it exactly as they do this week's (owner, 2026-12-06). An
 *     export without it projects every counted game, as before.
 *   - nothing banked (`current` zeros), and the sections run with `live={false}`
 *
 * `period` is set to the future week, so anything keyed by it (the planner's saved
 * moves) is that week's own.
 */
export interface FutureWeek {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  oppId: number;
}

/** engine/data.py ACTIVE_STATUSES: the statuses that keep all of a player's games. */
const ACTIVE_STATUSES = new Set(["ACTIVE", "", "DTD", "DAY_TO_DAY"]);

/**
 * A player's EXPECTED status for a future week (owner, 2026-12-06: "show the status for
 * the date of that week but mention that it is expected"). Today's ESPN status against when
 * he is back (`ret`: a rostered player's from his injury-aware days, backFrom; a free
 * agent's ESPN expected return): back before the week starts -> no status; back during it -> today's
 * status, "exp. back M/D"; no return date, or back after it -> today's status, "exp.".
 * Day-to-day is a game-time call about TODAY's game, not a status for a week ahead (his
 * Will They Play chances carry it), so it shows nothing there.
 */
export function expectedStatus(
  today: string,
  ret: string | undefined,
  week: { start: string; end: string }
): { status: string; statusNote?: string } {
  const st = (today || "").toUpperCase().trim();
  if (ACTIVE_STATUSES.has(st)) return { status: "" };
  if (ret && ret <= week.start) return { status: "" };
  if (ret && ret <= week.end) {
    const [, m, d] = ret.split("-").map(Number);
    return { status: today, statusNote: `exp. back ${m}/${d}` };
  }
  return { status: today, statusNote: "exp." };
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The week's schedule in the export's `weekSchedule` shape. */
function scheduleFor(league: LeagueData, inputs: SeasonInputs, period: number): LeagueData["weekSchedule"] | null {
  const exact = inputs.weekSchedules?.[String(period)];
  if (exact) return exact;
  const offs = inputs.nbaWeekDays?.[String(period)];
  const cur = league.weekSchedule?.start;
  if (!offs || !cur) return null;
  // Fallback: regular weeks are Monday-Sunday back to back. Wrong only across the
  // All-Star double week, and only on exports that predate `weekSchedules`.
  const start = addDays(cur, 7 * (period - inputs.currentWeek));
  const maxOff = Math.max(6, ...Object.values(offs).flat());
  const teams: Record<string, Record<string, string>> = {};
  for (const [ab, days] of Object.entries(offs)) {
    teams[ab] = Object.fromEntries(days.map((d) => [addDays(start, d), "GAME"]));
  }
  return { start, end: addDays(start, maxOff), teams };
}

/**
 * When a rostered player is back, by the SAME injury-aware days his games come from (so the
 * status never disagrees with the grid): all his team's games -> the week's start; some ->
 * his first one (rosterDays gives him the LAST k); none -> undefined (out all week).
 */
function backFrom(p: SeasonPlayer, key: string, sched: NonNullable<LeagueData["weekSchedule"]>): string | undefined {
  const dates = Object.keys(sched.teams[p.nbaTeam] ?? {}).sort();
  const own = p.days[key]?.length ?? 0;
  if (own >= dates.length) return sched.start;
  return own > 0 ? dates[dates.length - own] : undefined;
}

function sideFor(
  league: LeagueData,
  inputs: SeasonInputs,
  players: SeasonPlayer[],
  period: number,
  sched: NonNullable<LeagueData["weekSchedule"]>,
  statusOf: Map<string, string>
): TeamSide {
  const key = String(period);
  if (league.format?.oneGame) {
    return oneGameSide(
      league,
      players.map((p) => {
        const days = p.days[key] ?? [];
        return {
          row: {
            name: p.name,
            nbaTeam: p.nbaTeam,
            avg: p.avg,
            value: p.value,
            ...expectedStatus(statusOf.get(p.name) ?? "", backFrom(p, key, sched), sched),
            injured: days.length < Object.keys(sched.teams[p.nbaTeam] ?? {}).length,
          },
          probs: availProbs(league, p.name, days.length) ?? days.map(() => PLAY_RATE),
          banked: 0,
          starter: false,
        };
      })
    );
  }
  const counted = countedGames(players, period, inputs.rosterCap, inputs.dailyCap);
  // The 13 the caps keep (countedGames' own order): a player outside them gets no games
  // at all here, the way the sim counts him, rather than being re-seated by the recount.
  const idle = (p: SeasonPlayer) => (p.days[key]?.length ? 0 : 1);
  const kept = new Set(
    players.length > inputs.rosterCap
      ? [...players]
          .sort((a, b) => idle(a) - idle(b) || b.value - a.value || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .slice(0, inputs.rosterCap)
      : players
  );
  let m: Moments = { mu: league.stats.map(() => 0), var: league.stats.map(() => 0) };
  const rows: PlayerRow[] = players.map((p) => {
    const own = kept.has(p) ? (p.days[key]?.length ?? 0) : 0;
    const teamGames = Object.keys(sched.teams[p.nbaTeam] ?? {}).length;
    const games = counted.get(p) ?? 0;
    // CERTAIN games here, like the export's current-week projMu: the gauge pipeline
    // (gaugeSides liveSides -> applyAvailability) swaps each player's certain games for his
    // Will They Play ones. Building this with rowMoments counted it twice (fixed 2026-12-06:
    // week 8 read 58.1%, every injury-prone roster docked double).
    if (games > 0) m = addMoments(m, playerMoments(p.avg, games, league.variance, league.projectionError));
    return {
      name: p.name,
      nbaTeam: p.nbaTeam,
      gamesLeft: games,
      nbaGamesLeft: own,
      avg: p.avg,
      value: p.value,
      ...expectedStatus(statusOf.get(p.name) ?? "", backFrom(p, key, sched), sched),
      // Injured = fewer injury-aware days than his team's games - his OWN days, not the
      // 13-spot cut (2026-12-06 review: a healthy 14th man read as OUT in Injuries).
      injured: (p.days[key]?.length ?? 0) < teamGames,
      ...(!kept.has(p) && (p.days[key]?.length ?? 0) > 0
        ? { capped: Object.keys(sched.teams[p.nbaTeam] ?? {}).sort().slice(-(p.days[key]?.length ?? 0)) }
        : {}),
    };
  });
  return { players: rows, projMu: m.mu, projVar: m.var, current: league.stats.map(() => 0) };
}

export function buildFutureWeek(league: LeagueData, teamId: number, period: number): FutureWeek | null {
  const inputs = league.seasonData?.seasonInputs as SeasonInputs | undefined;
  if (!inputs || period <= inputs.currentWeek) return null;
  const pair = inputs.schedule.find((w) => w.period === period)?.pairs.find(([a, b]) => a === teamId || b === teamId);
  if (!pair) return null;
  const [homeId, awayId] = pair;
  const oppId = homeId === teamId ? awayId : homeId;
  const home = inputs.teams.find((t) => t.id === homeId);
  const away = inputs.teams.find((t) => t.id === awayId);
  const sched = scheduleFor(league, inputs, period);
  if (!home || !away || !sched) return null;

  // Will They Play for this week's dates only (availProbs takes a player's LAST k rows).
  const inWeek = (d: string) => d >= sched.start && d <= sched.end;
  let availability: LeagueData["availability"];
  if (league.availabilityAhead) {
    availability = {};
    for (const [name, rows] of Object.entries(league.availabilityAhead)) {
      const wk = rows.filter(([d]) => inWeek(d));
      if (wk.length) availability[name] = wk;
    }
  }
  const wkLeague = { ...league, availability };

  // Status text (OUT, DAY_TO_DAY ...) from today's rosters, for the roster tables.
  const statusOf = new Map<string, string>();
  for (const mu of league.matchups) for (const s of [mu.home, mu.away]) for (const p of s.players) statusOf.set(p.name, p.status);

  const matchup: Matchup = {
    homeId,
    awayId,
    home: sideFor(wkLeague, inputs, home.players, period, sched, statusOf),
    away: sideFor(wkLeague, inputs, away.players, period, sched, statusOf),
  };
  // Free agents' games that week, injury-aware by the export's rule for rostered players
  // (engine/data.py _get_games_by_day_for_roster): healthy or day-to-day -> every game;
  // otherwise only games on or after ESPN's expected return, none without one. Was every
  // game his team plays (2026-12-06 review: an injured pickup ranked on games he won't play).
  const freeAgents: FreeAgent[] = league.freeAgents.map((fa) => {
    const dates = Object.keys(sched.teams[fa.nbaTeam] ?? {});
    const st = (fa.status || "").toUpperCase().trim();
    const ret = league.availabilityReturn?.[fa.name];
    const gamesLeft = ACTIVE_STATUSES.has(st) ? dates.length : ret ? dates.filter((d) => d >= ret).length : 0;
    return { ...fa, gamesLeft, status: expectedStatus(fa.status, ret, sched).status };
  });

  return {
    league: {
      ...league,
      period,
      matchups: [matchup],
      freeAgents,
      weekSchedule: sched,
      availability,
      availabilityAhead: undefined,
      availabilityReturn: undefined,
      seasonOver: false,
    },
    matchup,
    isHome: homeId === teamId,
    oppId,
  };
}

/**
 * A future week's odds by the WEEK model (owner, 2026-12-06: "when we are showing a week %
 * to win they should always follow the week model even if its in the future"): the
 * preview's own gauge - buildFutureWeek's sides through projectedSides (Will They Play,
 * your Bench picks and his ESPN lineup on crowded days, the week term) into matchupOutcome,
 * exactly as MatchupView computes it. So Schedule's row for week N and /scoreboard?period=N
 * print the same number. Playoff, seed and title odds stay on the season engine
 * (lib/seasonOdds.ts), which keeps its own week sides and the season strength shift.
 * Without saved planner moves (those live in the browser).
 */
export function futureWeekOutcome(league: LeagueData, teamId: number, period: number, today: string | null): MatchupOutcome | null {
  const fw = buildFutureWeek(league, teamId, period);
  if (!fw) return null;
  const live = snapshotLive(fw.matchup, fw.isHome);
  const { you, opp } = projectedSides(fw.league, fw.matchup, fw.isHome, live, today);
  return matchupOutcome(fw.league, sideMoments(you, live.you), sideMoments(opp, live.opp));
}
