/**
 * The FBBSim MCP server's tools. Each one answers from the same code a page renders with,
 * for any league format the site supports (lib/format.ts):
 *
 *   get_league        Settings / League Home header   (format, scoring, teams)
 *   get_standings     Standings + Power Rankings
 *   get_matchup       Current Matchup's win probability, or a future week's (Schedule)
 *   get_season_odds   Playoff Odds
 *   get_streamers     Streamers
 *   plan_week         Week Planner's Optimize
 *   get_lineup        Bench: who to sit on crowded days (or, one game a week, when to lock)
 *   evaluate_trade    Trade Simulator
 *   search_players    Player Value / Player Card
 *   get_team          Roster
 *   get_week_recap    Weekly Recap
 *   get_schedule      Schedule
 *
 * A points league is answered in fantasy points and never gets category results; a roto
 * league has no weekly matchup, so the weekly tools say so. Numbers are rounded for reading
 * but never re-derived: when a page and a tool disagree, the tool is wrong.
 */

import type { LeagueData, PlayerRow, PoolPlayer } from "../league";
import {
  categoryValue,
  expectedText,
  periodLabel,
  playerExpectedGames,
  scheduledGames,
  scoreText,
  winPctText,
} from "../league";
import { evaluatePlan, optimizePlan, type PlanHorizon, type PlannedMove } from "../planner";
import { analyzeStreamers } from "../streamers";
import { matchupOutcome, type MatchupOutcome } from "../probability";
import { buildSeasonPack, gamesPerWeek } from "../seasonOdds";
import { longTermValues } from "../longTermValue";
import { futureWeekOutcome } from "../futureWeek";
import { weeklyAllPlay } from "../history";
import { buildWeekRecap, finishedPeriods } from "../weekRecap";
import { boxScoresFor, gameLogsFor, loadGameSpread, predictionsFor } from "../loadLeague";
import { bestLineup, shownPool, teamAgg } from "../playerPool";
import { dynastyValues } from "../dynasty";
import { replacementPoints, words } from "../format";
import { rotoTable } from "../roto";
import { startingLayout } from "../gaugeSides";
import { about, LEAGUE_HELP, scopeOf, ToolError, weekOf, withOpenSpot, type Scope } from "./context";

type Args = Record<string, unknown>;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Args) => Promise<unknown>;
}

/* ------------------------------------------------------------------ helpers */

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const pct = (p: number) => r1(p * 100);
const str = (a: Args, k: string) => String(a[k] ?? "").trim();
const list = (a: Args, k: string): string[] =>
  Array.isArray(a[k]) ? (a[k] as unknown[]).map((x) => String(x).trim()).filter(Boolean) : str(a, k) ? str(a, k).split(",").map((s) => s.trim()) : [];
/** Players never to drop: the call's own list, else the site's saved Protected players. */
const keepOf = (a: Args, s: Scope): string[] => (a.keep !== undefined ? list(a, "keep") : s.saved?.untouchables ?? []);
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

const LEAGUE = { type: "string", description: LEAGUE_HELP };
const TEAM = { type: "string", description: "Your team's name in that league. Default: the team saved in the site's Settings (ESPN league), or the roster in \"sleeper:<id>:<roster>\". In a Sleeper league with no roster given, ask which team is theirs." };
const scoped = (props: Record<string, unknown> = {}, required: string[] = []) => ({
  type: "object",
  properties: { league: LEAGUE, team: TEAM, ...props },
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

const isPointsLeague = (l: LeagueData) => l.format?.kind === "points";
const isRoto = (l: LeagueData) => l.format?.kind === "roto";
function noWeekly(l: LeagueData) {
  if (isRoto(l)) throw new ToolError("This is a roto league: there is no weekly matchup. Use get_standings for the roto table.");
}

/** A player's figure as the pages print it: fantasy points a game, or value over replacement. */
const poolFigure = (l: LeagueData, p: PoolPlayer) => r2(isPointsLeague(l) ? shownPool(p) : p.value);
const rowFigure = (l: LeagueData, value: number | undefined) =>
  value == null ? null : r2(isPointsLeague(l) ? value + replacementPoints(l.format) : value);
const figureName = (l: LeagueData) => (isPointsLeague(l) ? "fantasy_points_per_game" : "value");

/** The week's outcome in the league's own unit. */
function outcomeOut(l: LeagueData, o: MatchupOutcome) {
  if (o.oppExpected != null) {
    return {
      win_chance_pct: pct(o.win),
      win_chance_text: winPctText(o.win),
      projected_points: { you: r1(o.expectedCats), opponent: r1(o.oppExpected) },
      projected_score_text: expectedText(o),
    };
  }
  const out: Record<string, unknown> = {
    win_chance_pct: pct(o.win),
    win_chance_text: winPctText(o.win),
    tie_chance_pct: pct(o.tie),
    expected_categories: { you: r2(o.expectedCats), opponent: r2(o.categoryProbs.length - o.expectedCats) },
    expected_score_text: expectedText(o),
    category_win_chance_pct: Object.fromEntries(l.categories.map((c, i) => [c, pct(o.categoryProbs[i] ?? 0)])),
  };
  if (l.format?.kind === "most") out.note = "Most categories: the week is one win to whoever takes more categories.";
  return out;
}

/** Banked totals in the league's categories (or points and the stats that score). */
function totalsOut(l: LeagueData, v: number[]) {
  return Object.fromEntries(l.categories.map((c) => [c, c.endsWith("%") ? Math.round(categoryValue(l.stats, v, c) * 1000) / 1000 : r2(categoryValue(l.stats, v, c))]));
}

function findPool(l: LeagueData, raw: string): PoolPlayer {
  const pool = l.seasonData.playerPool ?? [];
  const q = fold(raw);
  const exact = pool.find((p) => fold(p.name) === q);
  if (exact) return exact;
  const part = pool.filter((p) => fold(p.name).includes(q));
  if (part.length === 1) return part[0];
  if (part.length > 1) throw new ToolError(`"${raw}" matches ${part.slice(0, 8).map((p) => p.name).join(", ")}. Which one?`);
  throw new ToolError(`No player called "${raw}" in this league's player pool.`);
}

function playerOut(l: LeagueData, p: PoolPlayer, long?: Map<string, number>) {
  const raw = p as unknown as Record<string, number>;
  const stats = isPointsLeague(l)
    ? Object.fromEntries(
        Object.keys(l.format?.weights ?? {})
          .filter((k) => raw[k] != null)
          .map((k) => [k, r2(raw[k])])
      )
    : Object.fromEntries(
        l.categories.map((c) => [
          c,
          c === "FG%" ? r1((p.fgPct ?? 0) * 100) : c === "FT%" ? r1((p.ftPct ?? 0) * 100) : c === "3P%" ? r1((p.tpPct ?? 0) * 100) : r2(raw[c] ?? 0),
        ])
      );
  return {
    name: p.name,
    nba_team: p.nbaTeam,
    position: p.position,
    fantasy_team: p.owner === "FA" ? "Free agent" : p.owner,
    status: p.status,
    [figureName(l)]: poolFigure(l, p),
    trend: r2(p.trend),
    games_played: p.gp ?? null,
    ...(p.age ? { age: p.age } : {}),
    ...(long?.has(p.name) ? { long_term_value: Math.round(long.get(p.name)!) } : {}),
    per_game: stats,
  };
}

/* -------------------------------------------------------------------- tools */

async function getLeague(a: Args) {
  const s = await scopeOf(a);
  const { league: l } = s;
  return {
    ...about(s),
    league_name: l.leagueName ?? null,
    roster_slots: l.rosterSlots ?? null,
    regular_season_weeks: l.regularSeasonWeeks ?? null,
    weekly_adds: l.format?.weeklyAdds === undefined ? "ESPN league's limit" : (l.format?.weeklyAdds ?? "no limit"),
    teams: l.teams.map((t) => ({ name: t.name, abbrev: t.abbrev, record: `${t.wins}-${t.losses}-${t.ties}`, standing: t.standing })),
    pages_this_format_skips: isRoto(l) ? ["matchup", "streamers", "planner", "lineup", "recap", "playoff odds"] : [],
  };
}

async function getStandings(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  if (isRoto(l)) {
    const roto = rotoTable(l);
    const name = new Map(l.teams.map((t) => [t.id, t.name]));
    return {
      ...about(s),
      roto: [...roto.teams]
        .sort((x, y) => y.points - x.points)
        .map((t) => ({
          team: name.get(t.id),
          points: r1(t.points),
          by_category: Object.fromEntries(Object.entries(t.byCat).map(([c, v]) => [c, r1(v)])),
          ...(t.projected != null ? { projected_points: r1(t.projected), first_place_pct: pct(t.first ?? 0) } : {}),
        })),
    };
  }
  const pts = isPointsLeague(l);
  const power = new Map((l.seasonData.powerRankings?.teams ?? []).map((p) => [p.teamId, p]));
  const rows = [...(l.seasonData.standings ?? [])].sort((x, y) => x.standing - y.standing);
  return {
    ...about(s),
    standings: rows.map((r) => ({
      rank: r.standing,
      team: r.teamName,
      record: `${r.wins}-${r.losses}-${r.ties}`,
      ...(pts
        ? { points_for: r1(r.pointsFor ?? 0), points_against: r1(r.pointsAgainst ?? 0) }
        : { all_play_category_pct: pct(r.allPlayPct) }),
      all_play_record: `${r.allPlayWins}-${r.allPlayLosses}-${r.allPlayTies}`,
      luck: r2(r.luck),
      power_rank: power.get(r.teamId)?.rank ?? null,
      form: power.get(r.teamId)?.form ?? null,
    })),
  };
}

async function getMatchup(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const week = Number(a.week ?? 0) || l.period;
  if (week > l.period) {
    const o = futureWeekOutcome(l, s.team.id, week, null);
    if (!o) throw new ToolError(`${periodLabel(l, week)} has no projection yet (a playoff round, or past the schedule).`);
    const row = l.seasonData.schedules?.[String(s.team.id)]?.find((x) => x.period === week);
    return { ...about(s), week, label: periodLabel(l, week), opponent: row?.opponent ?? null, nothing_played_yet: true, ...outcomeOut(l, o) };
  }
  if (week < l.period) {
    const row = l.seasonData.schedules?.[String(s.team.id)]?.find((x) => x.period === week);
    if (!row) throw new ToolError(`No week ${week} on ${s.team.name}'s schedule.`);
    return { ...about(s), week, label: periodLabel(l, week), finished: true, opponent: row.opponent, result: row.result, score: row.score, hint: "get_week_recap has the full week." };
  }
  const w = await weekOf(s);
  const o = matchupOutcome(l, w.youMoments, w.oppMoments);
  const oneGame = !!l.format?.oneGame;
  return {
    ...about(s),
    label: periodLabel(l, l.period),
    opponent: w.oppName,
    live: w.liveState === "live" ? "live totals from ESPN" : l.format?.platform === "sleeper" ? "Sleeper's current scores" : "the export's snapshot (ESPN's live feed did not answer)",
    score_now: scoreText(l, w.live.you, w.live.opp),
    banked: { you: totalsOut(l, w.live.you), opponent: totalsOut(l, w.live.opp) },
    ...outcomeOut(l, o),
    ...(oneGame
      ? { one_game_a_week: "Each starter counts one game this week; see get_lineup for when to lock." }
      : {
          games_left: { you: r1(w.sides.you.players.reduce((x, p) => x + scheduledGames(p), 0)), opponent: r1(w.sides.opp.players.reduce((x, p) => x + scheduledGames(p), 0)) },
          expected_games: {
            you: r2(w.sides.you.players.reduce((x, p) => x + playerExpectedGames(l, p), 0)),
            opponent: r2(w.sides.opp.players.reduce((x, p) => x + playerExpectedGames(l, p), 0)),
          },
        }),
  };
}

async function getSeasonOdds(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const odds = [...(l.seasonData.playoffOdds ?? [])];
  if (!odds.length) throw new ToolError(l.seasonOver ? "The season is over: there are no odds left to give." : "No playoff odds in this export.");
  const inPlayoffs = odds.some((o) => o.inPlayoffs);
  odds.sort((x, y) => (inPlayoffs ? y.championshipProb - x.championshipProb : y.playoffProb - x.playoffProb));
  return {
    ...about(s),
    stage: inPlayoffs ? "playoffs" : "regular season",
    teams: odds.map((o) => ({
      team: o.teamName,
      record: o.record.join("-"),
      ...(o.projRecord ? { projected_record: o.projRecord.map((x) => r1(x)).join("-") } : {}),
      playoff_pct: r1(o.playoffProb),
      ...(inPlayoffs ? { advance_pct: r1(o.advanceProb) } : {}),
      title_pct: r1(o.championshipProb),
      ...(o.seedProbs && !inPlayoffs ? { most_likely_seed: mostLikely(o.seedProbs) } : {}),
    })),
    note: isPointsLeague(l) ? "Records are weeks won on fantasy points." : l.format?.kind === "most" ? "Records are weeks won on most categories." : "Records count categories won, as the league does.",
  };
}
/** The seed he finishes on most often, among the seeds (missing the playoffs is its own number). */
const mostLikely = (seeds: Record<string, number>) => {
  const best = Object.entries(seeds).filter(([k, v]) => k !== "no_playoffs" && v > 0).sort((x, y) => y[1] - x[1])[0];
  return best?.[0] ?? null;
};

async function getStreamers(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const w0 = await weekOf(s);
  const openSpot = typeof a.open_spot === "boolean" ? a.open_spot : !!s.saved?.hasOpenSpot;
  const w = withOpenSpot(l, w0, openSpot ? 1 : 0);
  const t = words(l);
  const yours = keepOf(a, s);
  const keep = new Set([...yours, ...w.ir]);
  const mode = str(a, "mode") === "week" ? "week" : "safe";
  const limit = Math.max(1, Math.min(Number(a.limit ?? 10) || 10, 25));
  if (!l.weekSchedule || !w.win.dates.length) {
    return { ...about(s), pickups: [], note: "No days left this week that a move can still change." };
  }
  const pack = buildSeasonPack(l, s.team.id, [...w.sides.you.players.map((p) => p.name), ...l.freeAgents.map((f) => f.name)]);
  // As components/StreamersView.tsx: analyzeStreamers picks each pickup's drop, the planner scores it.
  const poolNames = new Set(w.prep.pool.keys());
  const candidates = { ...l, freeAgents: l.freeAgents.filter((f) => poolNames.has(f.name)) };
  const picks = analyzeStreamers(candidates, w.sides.you.players, w.youMoments, w.oppMoments, {
    hasOpenSpot: openSpot,
    untouchables: keep,
    daily: { dates: w.win.dates, teams: w.win.teams, slots: w.win.slots, rule: w.rule },
    horizon: {
      weeks: Math.max(0, (l.regularSeasonWeeks ?? 0) - l.period),
      gamesPerWeek: pack ? gamesPerWeek(pack.inputs) : 3.5,
      ahead: new Map(pack?.inputs.teams.find((x) => x.id === s.team.id)?.players.map((p) => [p.name, p]) ?? []),
    },
    pick: mode,
  }).results;
  const base = evaluatePlan(w.prep, []);
  const baseWin = matchupOutcome(l, base.moments, w.oppMoments).win;
  const first = w.win.dates[0];
  const f = l.stats.indexOf("FPTS");
  const day = new Set(list(a, "days"));
  const rows = picks
    .map((r) => {
      const e = evaluatePlan(w.prep, [{ id: "", kind: "add", date: first, add: r.add.name, drop: r.drop?.name ?? null }]);
      const me = e.rows.find((x) => x.name === r.add.name);
      const plays = [...(me?.playing ?? [])].sort();
      const row: Record<string, unknown> & { plays_on: string[]; win_chance_pct: number; gain: number } = {
        add: r.add.name,
        nba_team: r.add.nbaTeam,
        drop: r.drop?.name ?? (openSpot ? "open roster spot" : null),
        plays_on: plays,
        starts_on: [...(me?.starts ?? [])].sort(),
        ...(t.points
          ? { fantasy_points_per_game: r1(r.add.avg[f] ?? 0), projected_points_gained: r1(e.expectedCats - base.expectedCats) }
          : { starts_gained: e.started - base.started, expected_categories_gained: r2(e.expectedCats - base.expectedCats) }),
        win_chance_pct: pct(matchupOutcome(l, e.moments, w.oppMoments).win),
        gain: t.points ? e.expectedCats - base.expectedCats : e.started - base.started,
      };
      return row;
    })
    .filter((r) => [...day].every((d) => r.plays_on.includes(d)))
    // As the page sorts by default: win chance, then what he adds.
    .sort((x, y) => y.win_chance_pct - x.win_chance_pct || y.gain - x.gain)
    .map(({ gain: _gain, ...r }) => r);
  return {
    ...about(s),
    win_chance_now_pct: pct(baseWin),
    days_a_move_can_change: w.win.dates,
    drop_rule: mode === "safe" ? "Keep my season safe: only drops that cost nothing over the rest of the season" : "This week only: any unprotected drop",
    never_dropped: { yours, on_ir: [...w.ir], ...(a.keep === undefined && s.saved ? { from: "your saved Settings" } : {}) },
    pickups: rows.slice(0, limit),
    more: Math.max(0, rows.length - limit),
  };
}

async function planWeek(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const openSpot = typeof a.open_spot === "boolean" ? a.open_spot : !!s.saved?.hasOpenSpot;
  const w = withOpenSpot(l, await weekOf(s), openSpot ? 1 : 0);
  if (!w.win.dates.length) return { ...about(s), moves: [], note: "No days left this week that a move can still change." };
  const yours = keepOf(a, s);
  const oneGame = !!l.format?.oneGame;
  const objective = oneGame || str(a, "objective") !== "games" ? "cats" : "games";
  const horizon: PlanHorizon = str(a, "horizon") === "week" ? "week" : "season";
  const current = l.periodResults?.find((p) => p.period === l.period)?.games.find((g) => g.homeId === s.team.id || g.awayId === s.team.id);
  const acq = current && (current.homeId === s.team.id ? current.homeAcq : current.awayAcq);
  // As components/WeekPlanner.tsx: the week's adds left, or the format's limit.
  const noLimit = !acq && l.format?.weeklyAdds === null;
  const left = acq ? Math.max(0, acq.max - acq.used) : noLimit ? 15 : (l.format?.weeklyAdds ?? 7);
  const maxMoves = Math.max(0, Math.min(Number(a.max_moves ?? left) || 0, 15));
  // Rounded as app/scoreboard/page.tsx sends them to the planner, so ties break the same way.
  const lt = new Map([...longTermValues(l)].map(([k, v]) => [k, Math.round(v * 100) / 100]));
  const before = evaluatePlan(w.prep, []);
  const moves = optimizePlan(w.prep, [], {
    objective,
    maxMoves,
    protect: new Set(yours),
    horizon,
    longTerm: lt,
  });
  const after = evaluatePlan(w.prep, moves);
  const t = words(l);
  const win0 = matchupOutcome(l, before.moments, w.oppMoments).win;
  const win1 = matchupOutcome(l, after.moments, w.oppMoments).win;
  return {
    ...about(s),
    objective: objective === "games" ? "most games started" : t.points ? "most projected points" : "most expected categories",
    drop_rule: horizon === "season" ? "Long term: drop only for a pickup at least as good long term" : "This week only: anyone unprotected can go",
    adds_allowed: noLimit ? "no limit" : maxMoves,
    never_dropped: yours,
    ...(acq ? { adds_used_this_week: `${acq.used} of ${acq.max}` } : {}),
    moves: after.applied.map((m: PlannedMove) => ({
      date: m.date,
      action: m.kind === "activate" ? "activate from IR" : "add",
      player: m.add,
      drop: m.kind === "activate" ? null : m.drop ?? "open roster spot",
    })),
    before: { win_chance_pct: pct(win0), [t.points ? "projected_points" : "expected_categories"]: r2(before.expectedCats), ...(oneGame ? {} : { games_started: before.started }) },
    after: { win_chance_pct: pct(win1), [t.points ? "projected_points" : "expected_categories"]: r2(after.expectedCats), ...(oneGame ? {} : { games_started: after.started }) },
  };
}

async function getLineup(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const w = await weekOf(s);
  if (l.format?.oneGame) {
    // Lock-In: each starter counts one game. The rows carry the week as it counts (lib/oneGame.ts).
    if (!w.sides.you.players.some((p) => p.week)) throw new ToolError("This league's export has no lock-in lines for the week yet.");
    return {
      ...about(s),
      rule: "One counted game per starter this week. Lock a game that scores at least lock_at; below it, waiting is worth more.",
      players: w.sides.you.players
        .filter((p) => p.week)
        .sort((x, y) => (y.week!.exp ?? 0) - (x.week!.exp ?? 0))
        .map((p) => ({
          name: p.name,
          nba_team: p.nbaTeam,
          status: p.status,
          // As components/PointsWeek.tsx.
          call: !p.week!.starting ? "Sit" : p.week!.banked > 0 && p.week!.banked >= p.week!.exp ? "Lock" : p.week!.banked ? "Wait" : "Start",
          banked_points: r1(p.week!.banked),
          games_left: p.week!.games,
          expected_points: r1(p.week!.exp),
          lock_at: !p.week!.games ? null : p.week!.games === 1 ? "last game" : r1(p.week!.lockAt),
        })),
    };
  }
  const t = words(l);
  const days = (w.sides.crowded ?? []).map((d) => ({
    date: d.date,
    playing: d.playing,
    starting_slots: d.slots,
    must_sit: d.sit,
    sit: d.players.filter((p) => p.recSit).map((p) => p.name),
    start: d.players.filter((p) => !p.recSit).map((p) => ({ name: p.name, slot: p.slot })),
    changed_from_default: d.changed,
    win_chance_pct: pct(d.recWin),
    [t.points ? "projected_points" : "expected_categories"]: r2(d.recCats),
    close_calls: d.players
      .filter((p) => p.swapWith && p.swapCats != null && Math.abs(p.swapCats) < 0.05)
      .map((p) => `${p.name} for ${p.swapWith}`),
  }));
  return {
    ...about(s),
    crowded_days: days,
    note: days.length ? "Days with more of your players playing than starting slots, from today on." : "No crowded day left this week: start everyone who plays.",
  };
}

async function evaluateTrade(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  const me = s.team.name;
  const dyn = dynastyValues(l);
  const give = list(a, "give");
  const get = list(a, "get");
  if (!give.length && !get.length) throw new ToolError("Name the players you give and the players you get.");
  const pickOf = (n: string) => dyn?.picks.find((p) => fold(p.name) === fold(n));
  const resolve = (n: string) => pickOf(n) ?? findPool(l, n);
  const giveP = give.map(resolve);
  const getP = get.map(resolve);
  const isPick = (x: unknown): x is NonNullable<ReturnType<typeof pickOf>> => !!x && typeof x === "object" && "long" in (x as object) && !("nbaTeam" in (x as object));
  const players = (xs: unknown[]) => xs.filter((x): x is PoolPlayer => !isPick(x));
  for (const p of players(giveP)) if (p.owner !== me) throw new ToolError(`${p.name} is not on ${me} (${p.owner === "FA" ? "free agent" : p.owner}).`);
  const partners = new Set(players(getP).map((p) => p.owner));
  if ([...partners].some((o) => o === me || o === "FA")) throw new ToolError("The players you get must be on another team.");
  if (partners.size > 1) throw new ToolError(`A trade has one partner; these are on ${[...partners].join(" and ")}.`);

  // As components/TradeView.tsx.
  const pool = l.seasonData.playerPool ?? [];
  const mine = pool.filter((p) => p.owner === me);
  const giveNames = new Set(players(giveP).map((p) => p.name));
  const after = [...mine.filter((p) => !giveNames.has(p.name)), ...players(getP)];
  const best10 = (ps: PoolPlayer[]) => [...ps].sort((x, y) => y.value - x.value).slice(0, 10);
  const points = isPointsLeague(l);
  const layout = startingLayout(l);
  const getNames = new Set(players(getP).map((p) => p.name));
  const seated = (ps: PoolPlayer[]) => bestLineup(ps.filter((p) => p.lineupSlot !== "IR" || getNames.has(p.name)), layout);
  const fpg = (ps: Array<PoolPlayer | null>) => ps.reduce((x, p) => x + (p ? shownPool(p) : 0), 0);
  const ptsShift = points ? fpg(seated(after)) - fpg(seated(mine)) : 0;
  const net = players(getP).reduce((x, p) => x + p.value, 0) - players(giveP).reduce((x, p) => x + p.value, 0);
  const out: Record<string, unknown> = {
    ...about(s),
    partner: [...partners][0] ?? null,
    you_give: giveP.map((x) => (isPick(x) ? { pick: x.name, long_term_value: Math.round(x.long) } : { name: x.name, [figureName(l)]: poolFigure(l, x) })),
    you_get: getP.map((x) => (isPick(x) ? { pick: x.name, long_term_value: Math.round(x.long) } : { name: x.name, [figureName(l)]: poolFigure(l, x) })),
  };
  if (points) {
    out.best_lineup_points_per_game_change = r1(ptsShift);
  } else {
    const b = teamAgg(best10(mine));
    const n = teamAgg(best10(after));
    const SHIFT = ["PTS", "REB", "AST", "STL", "BLK", "3PM", "TO"].filter((c) => !l.format || l.categories.includes(c));
    const ratio = (x: Record<string, number>, m: string, t: string) => ((x[t] ?? 0) > 0 ? (x[m] ?? 0) / x[t] : 0);
    out.value_change = r2(net);
    out.best_ten_per_game_change = {
      ...Object.fromEntries(SHIFT.map((c) => [c, r1((n[c] ?? 0) - (b[c] ?? 0))])),
      "FG%": r1((ratio(n, "FGM", "FGA") - ratio(b, "FGM", "FGA")) * 100),
      "FT%": r1((ratio(n, "FTM", "FTA") - ratio(b, "FTM", "FTA")) * 100),
    };
  }
  if (dyn) {
    const longOf = (x: unknown) => (isPick(x) ? x.long : dyn.long[(x as PoolPlayer).name] ?? 0);
    out.long_term_change = Math.round(getP.reduce((x: number, p) => x + longOf(p), 0) - giveP.reduce((x: number, p) => x + longOf(p), 0));
    out.long_term_note = "Dynasty: long term counts from next season on; the best player is 1,000.";
  }
  const edge = points ? (Math.abs(ptsShift) >= 0.5 ? ptsShift : net) : net;
  out.this_season_verdict = Math.abs(edge) < (points ? 0.5 : 0.05) ? "about even" : edge > 0 ? "favours you" : "favours them";
  const delta = players(getP).length - players(giveP).length;
  if (delta) out.roster_spots = delta > 0 ? `You need ${delta} more roster spot${delta > 1 ? "s" : ""}.` : `Frees ${-delta} roster spot${delta < -1 ? "s" : ""}.`;
  return out;
}

async function searchPlayers(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  const lt = l.format?.dynasty ? new Map(Object.entries(dynastyValues(l)?.long ?? {})) : undefined;
  if (str(a, "name")) return { ...about(s), player: playerOut(l, findPool(l, str(a, "name")), lt) };
  const scope = str(a, "scope") || "all";
  const pos = str(a, "position").toUpperCase();
  const sort = str(a, "sort_by") === "trend" ? "trend" : "value";
  const limit = Math.max(1, Math.min(Number(a.limit ?? 10) || 10, 25));
  const pool = (l.seasonData.playerPool ?? [])
    .filter((p) => (scope === "free_agents" ? p.owner === "FA" : scope === "my_team" ? p.owner === s.team.name : scope === "rostered" ? p.owner !== "FA" : true))
    .filter((p) => !pos || p.position.split(/[/, ]+/).includes(pos) || (p.eligibleSlots ?? []).includes(pos));
  const top = [...pool].sort((x, y) => (sort === "trend" ? y.trend - x.trend : y.value - x.value)).slice(0, limit);
  return { ...about(s), scope, sorted_by: sort === "trend" ? "trend (recent form against season)" : figureName(l), players: top.map((p) => playerOut(l, p, lt)) };
}

async function getTeam(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  const other = str(a, "other_team");
  const team = other ? l.teams.find((t) => fold(t.name).includes(fold(other))) : s.team;
  if (!team) throw new ToolError(`No team called "${other}".`);
  const pool = (l.seasonData.playerPool ?? []).filter((p) => p.owner === team.name);
  const m = l.matchups.find((x) => x.homeId === team.id || x.awayId === team.id);
  const side = m ? (m.homeId === team.id ? m.home : m.away) : null;
  const byName = new Map<string, PlayerRow>((side?.players ?? []).map((p) => [p.name, p]));
  return {
    ...about(s),
    team: team.name,
    record: `${team.wins}-${team.losses}-${team.ties}`,
    players: [...pool]
      .sort((x, y) => y.value - x.value)
      .map((p) => ({
        name: p.name,
        nba_team: p.nbaTeam,
        position: p.position,
        slot: p.lineupSlot ?? null,
        status: p.status,
        [figureName(l)]: poolFigure(l, p),
        trend: r2(p.trend),
        ...(byName.has(p.name) && !isRoto(l) ? { games_left_this_week: scheduledGames(byName.get(p.name)!) } : {}),
      })),
  };
}

async function getWeekRecap(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const weeks = finishedPeriods(l);
  if (!weeks.length) throw new ToolError("No finished week yet.");
  const asked = Number(a.week ?? 0);
  const period = weeks.includes(asked) ? asked : weeks[0];
  const [box, logs, pre, spread] = await Promise.all([boxScoresFor(l), gameLogsFor(l), predictionsFor(l), loadGameSpread()]);
  const r = buildWeekRecap(l, period, box, logs, pre, spread?.spread ?? {});
  if (!r) throw new ToolError(`No results for week ${period}.`);
  const name = new Map(l.teams.map((t) => [t.id, t.name]));
  const points = isPointsLeague(l);
  const f = l.stats.indexOf("FPTS");
  const top = [...r.players].sort((x, y) => y.week * y.gp - x.week * x.gp).slice(0, 8);
  return {
    ...about(s),
    week: period,
    label: periodLabel(l, period),
    finished_weeks: weeks,
    matchups: r.matchups.map((m) => ({
      home: name.get(m.homeId),
      away: name.get(m.awayId),
      score: points ? `${r1(m.home[f] ?? 0)}-${r1(m.away[f] ?? 0)}` : `${m.score.home}-${m.score.away}-${m.score.tie}`,
      winner: m.winnerId == null ? "tie" : name.get(m.winnerId),
      ...(m.pre ? { pre_week_win_chance_pct: { home: pct(m.pre.home), away: pct(m.pre.away) } } : {}),
      upset: m.upset,
    })),
    your_week: (() => {
      const row = r.teams.find((t) => t.teamId === s.team.id)?.row;
      return row ? { opponent: row.opponentName, result: row.result, score: row.score, all_play: `${row.allPlay.win}-${row.allPlay.loss}-${row.allPlay.tie}`, luck: row.luck } : null;
    })(),
    top_players: top.map((p) => ({
      name: p.name,
      team: name.get(p.teamId),
      games: p.gp,
      ...(points ? { fantasy_points_per_game: r1(p.perGame.FPTS ?? 0) } : { week_value_per_game: r2(p.week), season_value: p.season == null ? null : r2(p.season) }),
    })),
  };
}

async function getSchedule(a: Args) {
  const s = await scopeOf(a);
  const l = s.league;
  noWeekly(l);
  const rows = l.seasonData.schedules?.[String(s.team.id)] ?? [];
  if (!rows.length) throw new ToolError(`No schedule for ${s.team.name}.`);
  const history = weeklyAllPlay(l, s.team.id);
  const allPlay = new Map(history.weeks.map((h) => [h.period, h]));
  let current: number | null = null;
  if (!l.seasonOver && rows.some((r) => r.period === l.period && !r.result)) {
    const w = await weekOf(s);
    current = matchupOutcome(l, w.youMoments, w.oppMoments).win;
  }
  const out = rows.map((r) => {
    const date = /\(([^)]+)\)/.exec(r.matchup)?.[1] ?? null;
    if (r.result) {
      const h = allPlay.get(r.period);
      return { week: r.period, dates: date, opponent: r.opponent, result: r.result, score: r.score, ...(h ? { all_play: `${h.allPlay.win}-${h.allPlay.loss}-${h.allPlay.tie}` } : {}) };
    }
    if (r.period === l.period && current != null) return { week: r.period, dates: date, opponent: r.opponent, in_progress: true, win_chance_pct: pct(current) };
    const o = r.period > l.period ? futureWeekOutcome(l, s.team.id, r.period, null) : null;
    return { week: r.period, dates: date, opponent: r.opponent, ...(o ? { win_chance_pct: pct(o.win), expected_score: expectedText(o) } : {}) };
  });
  return {
    ...about(s),
    record: `${history.actual.win}-${history.actual.loss}-${history.actual.tie}`,
    expected_record: `${history.expected.win}-${history.expected.loss}`,
    weeks: out,
  };
}

/* ---------------------------------------------------------------- registry */

export const TOOLS: ToolDef[] = [
  {
    name: "get_league",
    title: "League and format",
    description: "The league's format and scoring (categories, or points per stat), teams and records, the current week and the data's date. Call this first for any league: every other tool answers in this format's terms.",
    inputSchema: scoped(),
    run: getLeague,
  },
  {
    name: "get_standings",
    title: "Standings",
    description: "Standings with all-play record, schedule luck, power rank and form; points for and against in a points league; the roto table in a roto league.",
    inputSchema: scoped(),
    run: getStandings,
  },
  {
    name: "get_matchup",
    title: "Matchup and win chance",
    description: "Your matchup's win chance from FBBSim's week model, live during the week: score now, banked totals, and expected categories with each category's win chance (category leagues) or projected points (points leagues). `week` above the current one gives that future week's preview; below it, the final result.",
    inputSchema: scoped({ week: { type: "integer", description: "Week number. Default: the current week." } }),
    run: getMatchup,
  },
  {
    name: "get_season_odds",
    title: "Playoff and title odds",
    description: "Every team's chance to make the playoffs and win the title, projected record and most likely seed, from FBBSim's season simulation.",
    inputSchema: scoped(),
    run: getSeasonOdds,
  },
  {
    name: "get_streamers",
    title: "Streamers",
    description: "The best free-agent pickups for this week, each with the drop that makes room, the days he plays and starts, what he adds (starts and expected categories, or projected points) and your win chance after the move. By default a drop must cost nothing over the rest of the season.",
    inputSchema: scoped({
      mode: { type: "string", enum: ["safe", "week"], description: "safe (default): keep the season safe; week: best for this week, any unprotected drop." },
      keep: { type: "array", items: { type: "string" }, description: "Players never to drop. Default: the Protected players saved in the site's Settings." },
      open_spot: { type: "boolean", description: "You have an open roster spot, so a pickup needs no drop. Default: the site's saved setting." },
      days: { type: "array", items: { type: "string" }, description: "Only pickups who play every one of these dates (YYYY-MM-DD)." },
      limit: { type: "integer", description: "Rows to return, 1-25 (default 10)." },
    }),
    run: getStreamers,
  },
  {
    name: "plan_week",
    title: "Week planner",
    description: "The Week Planner's Optimize: the best adds and drops for the rest of the week within your adds left, by date, with win chance before and after.",
    inputSchema: scoped({
      objective: { type: "string", enum: ["cats", "games"], description: "cats (default): most expected categories or points; games: most games started." },
      horizon: { type: "string", enum: ["season", "week"], description: "season (default): drop only for a pickup at least as good long term; week: anyone unprotected." },
      max_moves: { type: "integer", description: "Adds the plan may use. Default: your adds left this week." },
      keep: { type: "array", items: { type: "string" }, description: "Players never to drop. Default: the Protected players saved in the site's Settings." },
      open_spot: { type: "boolean", description: "You have an open roster spot. Default: the site's saved setting." },
    }),
    run: planWeek,
  },
  {
    name: "get_lineup",
    title: "Lineup",
    description: "Who to start and sit on each crowded day left this week (more players playing than starting slots), and what the lineup does to your win chance. In a one-game-a-week league (Sleeper Lock-In): each player's banked score, expected points and the score to lock his next game at.",
    inputSchema: scoped(),
    run: getLineup,
  },
  {
    name: "evaluate_trade",
    title: "Trade",
    description: "Judge a trade as the Trade Simulator does: value changing hands and your best ten's per-game categories (category leagues), your best lineup's fantasy points a game (points leagues), and long-term value with draft picks (dynasty).",
    inputSchema: scoped(
      {
        give: { type: "array", items: { type: "string" }, description: "Your players (and, in dynasty, picks) going out." },
        get: { type: "array", items: { type: "string" }, description: "Players (and picks) coming in, all from one team." },
      },
      ["give", "get"]
    ),
    run: evaluateTrade,
  },
  {
    name: "search_players",
    title: "Players",
    description: "One player by name (team, status, value or fantasy points a game, trend, per-game stats in this league's scoring), or a ranked list: free agents, your team, rostered or all, by value or trend, optionally by position.",
    inputSchema: scoped({
      name: { type: "string", description: "A player's name. Leave empty for a list." },
      scope: { type: "string", enum: ["all", "free_agents", "my_team", "rostered"] },
      position: { type: "string", description: "PG, SG, SF, PF, C, G, F." },
      sort_by: { type: "string", enum: ["value", "trend"] },
      limit: { type: "integer", description: "1-25 (default 10)." },
    }),
    run: searchPlayers,
  },
  {
    name: "get_team",
    title: "Roster",
    description: "A team's roster: slot, status, value or fantasy points a game, trend and games left this week. Your team by default; `other_team` for anyone else's.",
    inputSchema: scoped({ other_team: { type: "string", description: "Another team's name." } }),
    run: getTeam,
  },
  {
    name: "get_week_recap",
    title: "Weekly recap",
    description: "A finished week: every matchup's score and winner with the pre-week win chance and upsets, your week's all-play and luck, and the week's top players.",
    inputSchema: scoped({ week: { type: "integer", description: "A finished week. Default: the last one." } }),
    run: getWeekRecap,
  },
  {
    name: "get_schedule",
    title: "Schedule",
    description: "Your season week by week: results, scores and all-play for finished weeks, the live win chance this week, and the week model's win chance for every future week.",
    inputSchema: scoped(),
    run: getSchedule,
  },
];

/** Run one tool. Errors a user can act on come back as text; anything else is logged. */
export async function callTool(name: string, args: unknown): Promise<{ isError: boolean; result: unknown }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { isError: true, result: { error: `Unknown tool: ${name}` } };
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Args) : {};
  try {
    return { isError: false, result: await tool.run(a) };
  } catch (e) {
    if (e instanceof ToolError) return { isError: true, result: { error: e.message } };
    console.error(`[mcp] ${name}:`, e);
    return { isError: true, result: { error: "FBBSim couldn't answer that just now." } };
  }
}

export type { Scope };
