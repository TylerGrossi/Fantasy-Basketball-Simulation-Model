/**
 * Streamer analysis — every "pick up X, drop Y" scenario, evaluated in the browser.
 *
 * The Python version re-simulated the entire roster inside two nested loops, which made
 * the work O(streamers x droppables x players) full Monte Carlo draws — ~200M random
 * values for a normal league, and why the page took seconds. In the moment domain a swap
 * is just arithmetic:
 *
 *     mu'  = mu  - mu_drop  + mu_add
 *     var' = var - var_drop + var_add
 *
 * so each scenario is a handful of subtractions plus the Poisson-binomial DP. Measured at
 * ~5 microseconds per scenario, i.e. a 150-FA x 15-drop sweep is ~11ms — exhaustive and
 * instant, rather than capped at the 20 candidates the server version could afford.
 *
 * Validated against the Monte Carlo it replaces: identical top-10 pickups, worst rank
 * displacement 1 across 40 candidates, same #1 pick.
 *
 * It is also MORE reliable than the simulation for this particular job: every candidate is
 * scored against the same opponent projection, so differences reflect the players rather
 * than which candidate happened to draw a lucky week.
 */

import type { FreeAgent, LeagueData, PlayerRow } from "./league";
import { playerMoments, playerRank, rowMoments, shiftGames } from "./league";
import type { Moments } from "./probability";
import { expectedScore, matchupOutcome, subtractMoments, addMoments } from "./probability";
import { seatDay, type SeatRule } from "./seatRule";
import { oneGameStreamers } from "./oneGame";

export interface StreamerResult {
  /** The free agent to add. */
  add: FreeAgent;
  /** Best player to drop for them, or null when using an open roster spot. */
  drop: PlayerRow | null;
  /** Change in expected categories won THIS WEEK vs. doing nothing. */
  deltaCats: number;
  /**
   * Expected categories the move costs over the REST OF THE SEASON: the dropped player's
   * full weeks traded for the pickup's, summed over the regular-season weeks after this
   * one. Negative when the pickup is the better player long-term. 0 for an open spot.
   */
  seasonCost: number;
  /** `deltaCats - seasonCost`: what the move is worth all told. The ranking key. */
  net: number;
  /** Your projected rest-of-week after the move — feeds the playoff-odds simulation. */
  weekMoments: Moments;
  /** Change in matchup win probability (percentage points). */
  deltaWinPct: number;
  /** Win probability after the move, 0-1. */
  win: number;
  /**
   * Net change in games your lineup actually plays: the pickup's started games, less the
   * dropped player's, less any starter the pickup pushes to the bench on a full day.
   * Whole games with `daily`; the old add-minus-drop count without it.
   */
  netGames: number;
}

/**
 * The days a move made now affects, and the lineup rule on each (owner, 2026-10-21).
 *
 * On a day more of your players have games than there are starting slots, the best by
 * value start and the rest sit — the same rule the projection's counted games use. Given
 * this, a swap is scored by re-running that rule over `dates` with the new roster, so a
 * pickup gets credit only for the nights he would actually start, and a starter he pushes
 * to the bench is charged.
 */
export interface DailyLineup {
  /** The days the move takes effect on, ascending (ESPN roster lock already applied). */
  dates: string[];
  /** The week's NBA schedule: team -> ISO date -> opponent. */
  teams: Record<string, Record<string, string>>;
  /** Starting slots per day. */
  slots: number;
  /**
   * How the lineup is set (lib/seatRule.ts): positions + the Bench recommendation's sits,
   * so "no move" here equals the win probability's lineup (owner, 2026-11-03). Absent:
   * the old count-only rule, top `slots` by value.
   */
  rule?: SeatRule;
}

export interface StreamerOptions {
  /** When true, adding does not require dropping anyone. */
  hasOpenSpot?: boolean;
  /** Players you refuse to drop, by name. */
  untouchables?: Set<string>;
  /** Cap on returned rows. Unlimited by default. */
  limit?: number;
  /** Seat the swap day by day (see DailyLineup). Without it, whole games left swap. */
  daily?: DailyLineup;
  /** Charge each drop for the weeks after this one (see SeasonHorizon). */
  horizon?: SeasonHorizon;
  /**
   * How each pickup's drop is chosen (owner, 2026-12-20 rework):
   *   net  - most this week after the season cost (the default, as before)
   *   week - most this week
   *   safe - most this week among drops that cost nothing over the season (the pickup is
   *          at least as good long term, or an open spot); a pickup with no such drop is
   *          left out.
   */
  pick?: "net" | "week" | "safe";
  /** Score every pickup against this one roster player only (protected or not). */
  onlyDrop?: string;
}

/**
 * The rest of the season, for pricing a DROP (owner, 2026-10-30: "in no world would I
 * drop Anthony Edwards for Kris Dunn").
 *
 * Scored on this week alone, an injured star is the cheapest possible drop: he has no
 * games left this week, so losing him costs nothing and any pickup who plays twice
 * "wins" +0.3 categories. But a drop is permanent — he goes to waivers and someone else
 * claims him — so the real price is every week after this one with the pickup in his
 * place.
 *
 * Each of those weeks is priced the same way this week is, in expected categories: your
 * full-strength roster (every player healthy, `gamesPerWeek` games each) against an
 * evenly matched opponent — a copy of that same roster — once as it is and once with
 * the swap. An even matchup is where one category matters most, so this is the
 * conservative side: it protects good players rather than under-pricing them.
 */
export interface SeasonHorizon {
  /** Regular-season weeks after this one. */
  weeks: number;
  /** Games a player plays in a typical week. */
  gamesPerWeek: number;
  /**
   * Your players as the weeks ahead see them, by name (the season engine's lines). This
   * week's row of a player who is OUT carries a cut-down line: on 2027-01-01 Jalen Johnson
   * read 14.5 points a game instead of 20.5, and passed as a free drop. Absent = the row's.
   */
  ahead?: Map<string, { avg: number[]; value: number }>;
}

/** Anyone the lineup rule can seat: a roster player or a free agent. */
type Seatable = Pick<PlayerRow, "name" | "nbaTeam" | "avg" | "value"> & {
  /** The days he can play within `dates`. */
  days: Set<string>;
};

/** Started games per player over `dates`: each day's starters under `rule` (seatRule.ts). */
function startedGames(
  players: Seatable[],
  dates: string[],
  slots: number,
  rule?: SeatRule
): Map<string, number> {
  const out = new Map<string, number>(players.map((p) => [p.name, 0]));
  for (const d of dates) {
    const playing = players.filter((p) => p.days.has(d));
    const starts = seatDay(playing.map((p) => ({ name: p.name, value: rankOf(p) })), d, slots, rule);
    for (const name of starts) out.set(name, (out.get(name) ?? 0) + 1);
  }
  return out;
}

/** Value when the export carries it; points per game on an export from before it did. */
let ptsIdx = -1;
const rankOf = (p: Pick<Seatable, "avg" | "value">) => playerRank(p, ptsIdx);

/**
 * The days a roster player can play within `dates`: his team's games, unless he is hurt —
 * then only as many as his injury-aware schedule count allows, taken from the END of the
 * window (a player returning mid-week plays the late games, not the early ones).
 */
export function rosterDays(p: PlayerRow, daily: Pick<DailyLineup, "dates" | "teams">): Set<string> {
  const team = daily.teams[p.nbaTeam];
  if (!team) return new Set();
  const all = daily.dates.filter((d) => team[d]);
  const allowed = p.nbaGamesLeft ?? p.gamesLeft;
  if (!p.injured && allowed >= all.length) return new Set(all);
  const k = Math.max(0, Math.min(all.length, Math.round(allowed)));
  return new Set(k ? all.slice(-k) : []);
}

export function analyzeStreamers(
  league: LeagueData,
  roster: PlayerRow[],
  teamMoments: Moments,
  oppMoments: Moments,
  options: StreamerOptions = {}
): { baseline: { win: number; expectedCats: number }; results: StreamerResult[] } {
  if (league.format?.oneGame) return oneGameStreamers(league, roster, teamMoments, oppMoments, options);
  const {
    hasOpenSpot = false,
    untouchables = new Set<string>(),
    limit = Infinity,
    daily,
    horizon,
    pick = "net",
    onlyDrop,
  } = options;
  ptsIdx = league.stats.indexOf("PTS");

  const base = matchupOutcome(league, teamMoments, oppMoments);
  const baseline = { win: base.win, expectedCats: base.expectedCats };

  // Only players who can actually be dropped, and only free agents who will play.
  const droppable = onlyDrop
    ? roster.filter((p) => p.name === onlyDrop)
    : roster.filter((p) => !untouchables.has(p.name));
  const openSpot = hasOpenSpot && !onlyDrop;
  const candidates = league.freeAgents.filter((fa) => fa.gamesLeft > 0);
  if (candidates.length === 0 || (droppable.length === 0 && !openSpot)) {
    return { baseline, results: [] };
  }

  // DAILY: the roster as the lineup rule sees it, and its started games with no move.
  const seated: Seatable[] = daily
    ? roster.map((p) => ({ ...p, days: rosterDays(p, daily) }))
    : [];
  const before = daily ? startedGames(seated, daily.dates, daily.slots, daily.rule) : null;
  const byName = new Map(roster.map((p) => [p.name, p]));

  // WHOLE-GAMES fallback: each roster player's contribution, computed once.
  const dropMoments = new Map<string, Moments>(
    droppable.map((p) => [p.name, rowMoments(league, p, p.gamesLeft)])
  );

  // SEASON COST: a typical full week, your whole roster healthy, against its own copy.
  // Swapping one player out of the left side and pricing the drop in categories.
  const seasonCostOf = (() => {
    if (!horizon || horizon.weeks <= 0) return () => 0;
    const G = horizon.gamesPerWeek;
    const m = (avg: number[]) => playerMoments(avg, G, league.variance, league.projectionError);
    let full: Moments = { mu: league.stats.map(() => 0), var: league.stats.map(() => 0) };
    const line = (p: PlayerRow) => horizon.ahead?.get(p.name)?.avg ?? p.avg;
    for (const p of roster) full = addMoments(full, m(line(p)));
    const even = expectedScore(league, full, full);
    const perDrop = new Map(roster.map((p) => [p.name, subtractMoments(full, m(line(p)))]));
    return (drop: PlayerRow, add: FreeAgent) => {
      const without = perDrop.get(drop.name);
      if (!without) return 0;
      const swapped = addMoments(without, m(add.avg));
      const cats = expectedScore(league, swapped, full);
      return (even - cats) * horizon.weeks;
    };
  })();

  const results: StreamerResult[] = [];
  for (const fa of candidates) {
    // A questionable pickup is worth his likely games, not all of them.
    const addM = rowMoments(league, fa, fa.gamesLeft);
    const faSeat: Seatable | null = daily
      ? {
          ...fa,
          days: new Set(daily.dates.filter((d) => daily.teams[fa.nbaTeam]?.[d])),
        }
      : null;
    let best: StreamerResult | null = null;
    let bestMine: Moments | null = null;

    const evaluate = (drop: PlayerRow | null) => {
      let mine = teamMoments;
      let netGames: number;
      if (daily && before && faSeat) {
        /*
         * Re-seat the week with the new roster and apply only what CHANGED: every player
         * whose started games moved (the pickup, the drop, a starter bumped to the bench
         * or one freed back into the lineup) adds or removes that many games of his line.
         */
        const after = startedGames(
          [...seated.filter((p) => p.name !== drop?.name), faSeat],
          daily.dates,
          daily.slots,
          daily.rule
        );
        netGames = 0;
        // His started games in the window moved from `from` to `to`: shift the games the
        // projection holds for him (`held` - gamesLeft for a roster player, 0 for the
        // pickup) by the difference (lib/league.ts shiftGames).
        const apply = (row: { name: string; avg: number[] }, held: number, from: number, to: number) => {
          if (from === to) return;
          netGames += to - from;
          mine = shiftGames(league, mine, row, held, to - from);
        };
        for (const [name, g] of before) {
          const p = byName.get(name);
          if (p) apply(p, p.gamesLeft, g, after.get(name) ?? 0);
        }
        apply(fa, 0, 0, after.get(fa.name) ?? 0);
      } else {
        if (drop) {
          const dm = dropMoments.get(drop.name);
          if (!dm) return;
          mine = subtractMoments(mine, dm);
        }
        mine = addMoments(mine, addM);
        netGames = fa.gamesLeft - (drop?.gamesLeft ?? 0);
      }
      // Ranked on expected categories alone — the sum of the per-category odds, which
      // the category correlation does not touch. The win chance (the correlated draw,
      // the expensive part) is taken once per free agent, for his best move, below:
      // ~1,800 full matchups per render became ~130.
      const expectedCats = expectedScore(league, mine, oppMoments);
      const deltaCats = expectedCats - base.expectedCats;
      // The best DROP is the one that leaves the most after the season's bill, not the
      // one that helps this week most — that is how Edwards kept being picked.
      const seasonCost = drop ? seasonCostOf(drop, fa) : 0;
      const net = deltaCats - seasonCost;
      if (pick === "safe" && seasonCost > 1e-9) return;
      const better = !best || (pick === "net" ? net > best.net : deltaCats > best.deltaCats);
      if (better) {
        best = { add: fa, drop, deltaCats, seasonCost, net, deltaWinPct: 0, win: 0, netGames, weekMoments: mine };
        bestMine = mine;
      }
    };

    if (openSpot) evaluate(null);
    for (const d of droppable) evaluate(d);
    if (best && bestMine) {
      const win = matchupOutcome(league, bestMine, oppMoments).win;
      results.push({ ...(best as StreamerResult), win, deltaWinPct: (win - base.win) * 100 });
    }
  }

  results.sort((a, b) => (pick === "net" ? b.net - a.net : b.deltaCats - a.deltaCats));
  return { baseline, results: results.slice(0, limit) };
}

/** Sum a roster's per-player moments into a team projection. */
export function rosterMoments(
  players: PlayerRow[],
  variance: number[],
  statCount: number,
  projectionError?: number[]
): Moments {
  const mu = new Array(statCount).fill(0);
  const v = new Array(statCount).fill(0);
  for (const p of players) {
    const m = playerMoments(p.avg, p.gamesLeft, variance, projectionError);
    for (let i = 0; i < statCount; i++) {
      mu[i] += m.mu[i];
      v[i] += m.var[i];
    }
  }
  return { mu, var: v };
}
