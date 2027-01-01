/**
 * The site's own ESPN league, played under another format: the same teams, rosters,
 * schedule and weekly box totals, scored the way the picked format scores them. Nothing is
 * refetched. The export already holds every team-week and every player's line, so the
 * standings, values, lineups and odds are recomputed from those.
 *
 * Runs on the server only (loadLeague), and never for the site's own format.
 */

import type { FreeAgent, LeagueData, Matchup, PeriodResult, PlayerRow, PoolPlayer, TeamSide } from "./league";
import { playerMoments } from "./league";
import { fantasyPoints, FPTS, bonusRate, pointsColumns, pointsSplit, BONUS_KEYS, type LeagueFormat } from "./format";
import { makeValuer, valueTotal, VALUE_INPUTS, type StatLine } from "./percentiles";
import { addMoments, emptyMoments, type StatVector } from "./probability";
import { rosterDays } from "./streamers";
import { observerSides, projectedSides, snapshotLive } from "./gaugeSides";
import { sideMoments } from "./league";
import { makeSeasonEngine, oddsTable } from "./seasonOdds";
import { scheduleRows, seasonTables, standingRows, standingsOrder } from "./seasonBuild";
import { rosteredEligibility } from "./leagueAttach";
import { etDate } from "./dates";
import { SLOT_LABEL } from "./lineupOrder";
import type { TodayLine } from "./useLiveTotals";
import type { Moments } from "./probability";

/** gamelogs.json, as this needs it (see GameLogs in lib/loadLeague.ts). */
export interface Logs {
  stats: string[];
  periods: Record<string, Record<string, Array<{ name: string; v: number[] }>>>;
}

const lineOf = (stats: string[], v: StatVector): StatLine => Object.fromEntries(stats.map((s, i) => [s, v[i] ?? 0]));
const isStarter = (s: string) => s !== "Bench" && s !== "IR";

/** Seasons simulated for a picked format; the export's own run uses 8,000. */
const SIMS = 3000;

/**
 * How much one game's fantasy points swing around a player's average, measured from this
 * season's box scores under these weights (pooled over players with 8+ games).
 */
export function measureCv(weights: Record<string, number>, logs: Logs | null): number {
  const by = new Map<string, number[]>();
  for (const teams of Object.values(logs?.periods ?? {})) {
    for (const rows of Object.values(teams)) {
      for (const r of rows) {
        const list = by.get(r.name) ?? [];
        list.push(fantasyPoints(weights, lineOf(logs!.stats, r.v), true));
        by.set(r.name, list);
      }
    }
  }
  let ss = 0;
  let base = 0;
  for (const xs of by.values()) {
    if (xs.length < 8) continue;
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    if (m <= 0) continue;
    ss += xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
    base += m * m;
  }
  return base > 0 ? Math.min(0.9, Math.max(0.2, Math.sqrt(ss / base))) : 0.4;
}

/** The scoring half of a format: columns, constants, and the extra FPTS stat. */
export function withScoring(league: LeagueData, format: LeagueFormat, cv: number): LeagueData {
  const out: LeagueData = { ...league, format, rosterSlots: format.slots ?? league.rosterSlots };
  if (format.kind === "points") {
    const w = format.weights ?? {};
    out.format = { ...format, cv };
    out.categories = pointsColumns(w, league.stats);
    // Attempts cost points but come with makes, so a low count of them is not a win.
    out.lowerIsBetter = out.categories.filter((c) => (w[c] ?? 0) < 0 && !["FGA", "FTA", "3PA"].includes(c));
    out.stats = [...league.stats, FPTS];
    out.variance = [...league.variance, cv];
    out.projectionError = league.projectionError ? [...league.projectionError, 0.08] : undefined;
    // Finished weeks against their logged pre-week forecasts: a team's points miss by about 11%,
    // and game-to-game swings already explain most of it (0.095). This is the rest.
    out.weekUncertainty = league.weekUncertainty ? [...league.weekUncertainty, format.oneGame ? 0.05 : 0.07] : undefined;
    out.categoryCorrelation = undefined;
    out.weekCorrelation = undefined;
    return out;
  }
  const cats = format.categories ?? league.categories;
  // FTM and FTA are not categories here, so nothing was measured for them as margins: they
  // move with each other (the made/attempted correlation) and are treated as separate from
  // the rest.
  const sub = (m: number[][] | undefined) =>
    m &&
    cats.map((a) =>
      cats.map((b) => {
        const [i, j] = [league.categories.indexOf(a), league.categories.indexOf(b)];
        if (a === b) return 1;
        if (i >= 0 && j >= 0) return m[i][j];
        return (a === "FTM" && b === "FTA") || (a === "FTA" && b === "FTM") ? (league.shotCorrelation?.["FT%"] ?? 0.93) : 0;
      })
    );
  out.categories = cats;
  out.lowerIsBetter = cats.filter((c) => c === "TO");
  out.categoryCorrelation = sub(league.categoryCorrelation);
  out.weekCorrelation = sub(league.weekCorrelation);
  return out;
}

/** A per-game average with its fantasy points on the end (points leagues). */
export function withPoints(league: LeagueData, avg: StatVector, extra?: StatLine): StatVector {
  if (league.format?.kind !== "points") return avg;
  const stats = league.stats.filter((s) => s !== FPTS);
  return [...avg.slice(0, stats.length), fantasyPoints(league.format.weights ?? {}, { ...lineOf(stats, avg), ...extra })];
}

/** A TOTAL (a week, a night) with its fantasy points. `bonus` = threshold events in it. */
export function totalWithPoints(league: LeagueData, total: StatVector, bonus: StatLine = {}): StatVector {
  if (league.format?.kind !== "points") return total;
  const stats = league.stats.filter((s) => s !== FPTS);
  const none = Object.fromEntries(BONUS_KEYS.filter((k) => k !== "DD").map((k) => [k, 0]));
  const pts = fantasyPoints(league.format.weights ?? {}, { ...none, ...lineOf(stats, total), ...bonus });
  return [...total.slice(0, stats.length), pts];
}

/**
 * Pool rows re-valued: fantasy points a game above a replacement player, or the category
 * value over the format's own categories. `teams` sets where replacement starts.
 */
export function revalue(league: LeagueData, pool: PoolPlayer[]): { league: LeagueData; pool: PoolPlayer[] } {
  const f = league.format!;
  const w = f.weights ?? {};
  const rec = (p: PoolPlayer) => p as unknown as Record<string, number>;
  if (f.kind === "points") {
    const held = league.teams.length * (league.rosterSlots ?? []).filter((s) => s !== "IR").length;
    const ranked = [...pool].sort((a, b) => fantasyPoints(w, rec(b)) - fantasyPoints(w, rec(a)));
    // The next dozen or so past the last roster spot: who you could pick up.
    const next = ranked.slice(Math.min(held, Math.max(0, ranked.length - 12)), held + 12);
    const parts = next.map((p) => pointsSplit(w, rec(p)));
    const mean = (k: "off" | "def" | "other") => (parts.length ? parts.reduce((a, x) => a + x[k], 0) / parts.length : 0);
    league = { ...league, format: { ...f, replacement: { off: mean("off"), def: mean("def"), other: mean("other") } } };
  }
  const value = makeValuer(pool, league.format);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const points = f.kind === "points";
  const window = (win: PoolPlayer["last30"]) =>
    win && points ? { ...win, FPTS: r3(fantasyPoints(w, win)) } : win;
  const rows = pool.map((p) => {
    const line: StatLine = {};
    for (const k of VALUE_INPUTS) line[k] = Number(rec(p)[k] ?? 0);
    for (const k of BONUS_KEYS) if (rec(p)[k] != null) line[k] = rec(p)[k];
    const v = r3(valueTotal(value(line)));
    const of = (win: PoolPlayer["last30"]) => (win ? r3(valueTotal(value(win as StatLine))) : v);
    const recent = of(p.last30);
    const recent15 = of(p.last15);
    return {
      ...p,
      value: v,
      recent,
      trend: r3(recent - v),
      recent15,
      trend15: r3(recent15 - v),
      last30: window(p.last30),
      last15: window(p.last15),
      ...(points ? { FPTS: r3(fantasyPoints(w, line)) } : {}),
    } as PoolPlayer;
  });
  rows.sort((a, b) => b.value - a.value);
  return { league, pool: rows };
}

/**
 * A side counted from its rows: each day's best `slots` players by value start. A player
 * in an IR slot counts nothing until he is activated, as in the export.
 */
export function countSide(league: LeagueData, rows: PlayerRow[], current: StatVector, ir: Set<string>): TeamSide {
  const slots = (league.rosterSlots ?? []).filter(isStarter).length || 10;
  const sched = league.weekSchedule;
  const starts = new Map<string, number>();
  if (sched) {
    const dates = [...new Set(Object.values(sched.teams).flatMap((t) => Object.keys(t)))].sort();
    const days = new Map(rows.map((p) => [p.name, rosterDays(p, { dates, teams: sched.teams })]));
    for (const d of dates) {
      rows
        .filter((p) => !ir.has(p.name) && days.get(p.name)!.has(d))
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
        .slice(0, slots)
        .forEach((p) => starts.set(p.name, (starts.get(p.name) ?? 0) + 1));
    }
  }
  let m = emptyMoments(league.stats.length);
  const players = rows.map((p) => {
    const gamesLeft = sched ? (starts.get(p.name) ?? 0) : p.gamesLeft;
    if (gamesLeft) m = addMoments(m, playerMoments(p.avg, gamesLeft, league.variance, league.projectionError));
    return { ...p, gamesLeft };
  });
  return { players, projMu: m.mu, projVar: m.var, current };
}

/** A team's lineup slots as the live feed would report them (scripts/node/season.ts does the same). */
export function slotLines(league: LeagueData, teamName: string): TodayLine[] {
  const id = new Map(Object.entries(SLOT_LABEL).map(([k, label]) => [label, Number(k)]));
  return (league.seasonData.playerPool ?? [])
    .filter((p) => p.owner === teamName)
    .map((p) => {
      const slot = id.get(String(p.lineupSlot ?? "Bench")) ?? 12;
      return { name: p.name, playerId: p.playerId ?? null, counted: slot !== 12 && slot !== 13, slot, gameId: "", min: 0, v: null };
    });
}

/** This week's sides and the season odds, from the same engines the export runs. */
export function withOdds(league: LeagueData, viewer: number): LeagueData {
  const inputs = league.seasonData.seasonInputs;
  // Roto has no weekly games to simulate: no odds, rather than the export's own.
  if (league.format?.kind === "roto") return { ...league, seasonData: { ...league.seasonData, playoffOdds: undefined } };
  if (!inputs || league.seasonOver) return league;
  const today = etDate();
  const names = new Map(league.teams.map((t) => [t.id, t.name]));
  const lines = (id: number) => slotLines(league, names.get(id) ?? "");
  const sides: NonNullable<LeagueData["seasonData"]["currentWeekSides"]> = {};
  const current: Record<number, Moments> = {};
  const put = (id: number, side: TeamSide) => {
    sides[String(id)] = { current: side.current, projMu: side.projMu, projVar: side.projVar, ...(side.projWk ? { projWk: side.projWk } : {}) };
    current[id] = sideMoments(side, side.current);
  };
  for (const m of league.matchups) {
    if (m.homeId === viewer || m.awayId === viewer) {
      const isHome = m.homeId === viewer;
      const p = projectedSides(league, m, isHome, snapshotLive(m, isHome, { you: lines(viewer), opp: lines(isHome ? m.awayId : m.homeId) }), today);
      put(viewer, p.you);
      put(isHome ? m.awayId : m.homeId, p.opp);
    } else {
      const o = observerSides(league, m, snapshotLive(m, true, { you: lines(m.homeId), opp: lines(m.awayId) }), today);
      put(m.homeId, o.home);
      put(m.awayId, o.away);
    }
  }
  const odds = makeSeasonEngine(league, inputs, SIMS).run({ current });
  return { ...league, seasonData: { ...league.seasonData, currentWeekSides: sides, playoffOdds: oddsTable(league, inputs, odds) } };
}

/** Playoff rounds for a bracket of `n` teams over the export's playoff weeks. */
const roundsFor = (n: number, weeks: number[]): number[][] => {
  const rounds = Math.ceil(Math.log2(n));
  if (weeks.length < rounds) return weeks.map((w) => [w]);
  // Spare weeks go to the last rounds, as leagues run them.
  const extra = weeks.length - rounds;
  let i = 0;
  return Array.from({ length: rounds }, (_, r) => {
    const len = r >= rounds - extra ? 2 : 1;
    const out = weeks.slice(i, i + len);
    i += len;
    return out;
  });
};

/** The ESPN league under `format`. `viewer` = your team. */
export function applyFormat(base: LeagueData, format: LeagueFormat, logs: Logs | null, viewer: number): LeagueData {
  const cv = format.kind === "points" ? (format.cv ?? measureCv(format.weights ?? {}, logs)) : 0;
  let league = withScoring(base, format, cv);
  const points = format.kind === "points";
  const sd = base.seasonData;

  const re = revalue(league, sd.playerPool ?? []);
  league = re.league;
  const pool = re.pool;
  const valuer = makeValuer(pool, league.format);
  const avgOf = (avg: StatVector) => withPoints(league, avg);
  const valueOf = (avg: StatVector) => valueTotal(valuer(lineOf(base.stats, avg)));

  const row = (p: PlayerRow): PlayerRow => ({ ...p, avg: avgOf(p.avg), value: valueOf(p.avg) });
  const ir = new Set(pool.filter((p) => p.lineupSlot === "IR").map((p) => p.name));
  // A points league read from ESPN carries its real score, bonuses and all.
  const f = league.stats.indexOf(FPTS);
  const scored = (v: StatVector, real: number | undefined) => (f >= 0 && real != null ? [...v.slice(0, f), real] : v);
  const side = (s: TeamSide): TeamSide =>
    countSide(league, s.players.map(row), scored(totalWithPoints(league, s.current), s.points), ir);
  const matchups: Matchup[] = base.matchups.map((m) => ({ ...m, home: side(m.home), away: side(m.away) }));
  const freeAgents: FreeAgent[] = base.freeAgents.map((p) => ({ ...p, avg: avgOf(p.avg), value: valueOf(p.avg) }));

  // Threshold bonuses are per game, so a week's total needs the box scores it was made of.
  const weekBonus = (period: number, teamId: number): StatLine => {
    const rows = logs?.periods?.[String(period)]?.[String(teamId)];
    if (!points || !rows) return {};
    return Object.fromEntries(
      ["TD", "PT40", "PT50"].map((k) => [k, rows.reduce((a, r) => a + bonusRate(lineOf(logs!.stats, r.v), k, true), 0)])
    );
  };
  const periodResults: PeriodResult[] = (base.periodResults ?? []).map((p) => ({
    ...p,
    games: p.games.map((g) => ({
      ...g,
      home: scored(totalWithPoints(league, g.home, weekBonus(p.period, g.homeId)), g.homePoints),
      away: scored(totalWithPoints(league, g.away, weekBonus(p.period, g.awayId)), g.awayPoints),
    })),
  }));
  league = { ...league, matchups, freeAgents, periodResults };

  // Finished weeks only: the export lists the week in progress too once it has points.
  const done = periodResults.filter((p) => base.seasonOver || p.period < base.leaguePeriod);
  const tables = seasonTables(league, done);
  const order = standingsOrder(league, tables);
  const teams = base.teams.map((t) => {
    const [wins, losses, ties] = tables.record.get(t.id) ?? [0, 0, 0];
    return { ...t, wins, losses, ties, standing: order.indexOf(t.id) + 1 };
  });
  league = { ...league, teams };
  const standings = standingRows(league, tables, new Map((sd.standings ?? []).map((s) => [s.teamId, s])));

  const inputs = sd.seasonInputs;
  const slots = league.rosterSlots ?? [];
  const P = format.playoffTeams ?? inputs?.playoffTeams ?? 4;
  const seasonInputs = inputs && {
    ...inputs,
    playoffTeams: Math.min(P, teams.length),
    playoffWeeks: P === inputs.playoffTeams ? inputs.playoffWeeks : roundsFor(P, inputs.playoffWeeks.flat()),
    ...(format.slots ? { rosterCap: slots.filter((s) => s !== "IR").length, dailyCap: slots.filter(isStarter).length } : {}),
    // The bracket in the export is the ESPN league's real one: another format seeds its own.
    bracket: null,
    teams: inputs.teams.map((t) => ({
      ...t,
      record: tables.record.get(t.id) ?? t.record,
      strength: f >= 0 ? (tables.totals.get(t.id)?.[f] ?? 0) : standings.find((s) => s.teamId === t.id)?.allPlayPct ?? t.strength,
      players: t.players.map((p) => ({ ...p, avg: avgOf(p.avg), value: valueOf(p.avg) })),
    })),
  };

  // The export's schedule rows carry the labels, dates and manager names; only scores change.
  const managers = new Map<number, string>();
  const weeks = new Map<number, { period: number; label: string; dates?: [string, string]; pairs: Array<[number, number]> }>();
  const pairsOf = new Map<number, Array<[number, number]>>([
    ...(inputs?.schedule ?? []).map((w): [number, Array<[number, number]>] => [w.period, w.pairs]),
    ...periodResults.map((p): [number, Array<[number, number]>] => [p.period, p.games.map((g) => [g.homeId, g.awayId])]),
  ]);
  for (const [id, rows] of Object.entries(sd.schedules ?? {})) {
    for (const r of rows) {
      const pair = pairsOf.get(r.period)?.find((x) => x.includes(Number(id)));
      if (pair) managers.set(pair[0] === Number(id) ? pair[1] : pair[0], r.manager);
      if (!weeks.has(r.period)) weeks.set(r.period, { period: r.period, label: r.matchup, pairs: pairsOf.get(r.period) ?? [] });
    }
  }

  const season = (s: Record<string, unknown>): StatLine => s as StatLine;
  const teamSeasonStats =
    points && sd.teamSeasonStats
      ? Object.fromEntries(
          Object.entries(sd.teamSeasonStats).map(([id, t]) => [
            id,
            {
              totals: { ...t.totals, FPTS: tables.totals.get(Number(id))?.[f] ?? 0 },
              players: t.players.map((p) => ({ ...p, FPTS: fantasyPoints(format.weights ?? {}, { TD: 0, PT40: 0, PT50: 0, ...season(p) }) })),
            },
          ])
        )
      : sd.teamSeasonStats;

  league = {
    ...league,
    eligibility: rosteredEligibility(base),
    seasonData: {
      ...sd,
      playerPool: pool,
      standings,
      powerRankings: tables.power,
      schedules: scheduleRows(league, tables, [...weeks.values()].sort((a, b) => a.period - b.period), done, managers),
      teamSeasonStats,
      championshipFinalists: undefined,
      seasonInputs,
    },
  };
  return withOdds(league, viewer);
}

