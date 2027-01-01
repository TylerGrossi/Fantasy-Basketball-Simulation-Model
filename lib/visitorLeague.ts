/**
 * Someone else's league as the site's own LeagueData: a public ESPN league
 * (lib/espnLeague.ts) or the made-up sample (lib/sampleLeague.ts).
 *
 * The league gives the teams, rosters, schedule and results. The export gives the
 * basketball: projected lines, the NBA schedule, injuries, Will They Play. This puts the
 * teams on that data in the export's own shape, and `applyFormat` (lib/formatLeague.ts)
 * scores it exactly as it scores the owner's league under another format.
 *
 * Pure, so the tests feed it fixtures. Nothing of the owner's league may come through:
 * every league field is replaced below, and a new one on LeagueData must be too.
 */

import { applyFormat, measureCv, type Logs } from "./formatLeague";
import { FPTS, type LeagueFormat } from "./format";
import { dayRange, etDate } from "./dates";
import type {
  AcquisitionSummary, FreeAgent, LeagueData, Matchup, PlayerRow, PoolPlayer, ScheduleRow, StandingRow, Team, TeamSide,
} from "./league";
import type { SeasonInputs, SeasonPlayer } from "./seasonOdds";

export type Pair = [number, number];
export type Span = [string, string];

export interface VisitorPlayer {
  name: string;
  /** ESPN's player id, the export's too. */
  id: number | null;
  /** "PG" ... "Bench", "IR". */
  slot: string;
  /** His own row, for a player the export does not follow. */
  row?: PoolPlayer;
  /** ESPN's status on his roster spot, fresher than the export's. */
  status?: string;
}

export interface VisitorTeam {
  id: number;
  name: string;
  abbrev: string;
  manager: string;
  players: VisitorPlayer[];
  /** Season counters (adds, drops, trades), where the league has them. */
  counters?: Partial<StandingRow>;
}

/** One side of a finished or current matchup: totals in the export's stat order. */
export interface VisitorSide {
  id: number;
  total: number[];
  /** A points league's score. */
  points?: number;
  acq?: AcquisitionSummary;
}

export interface VisitorLeague {
  format: LeagueFormat;
  teams: VisitorTeam[];
  week: number;
  over: boolean;
  regularWeeks: number;
  /** Each round's weeks. */
  playoffWeeks: number[][];
  /** Every week's dates, playoffs included. */
  spans: Map<number, Span>;
  /** Who plays whom, by week, as far as it is known. */
  pairs: Map<number, Pair[]>;
  /** Whether `results` carry every stat, not just the score (points leagues). */
  statTotals: boolean;
  /** Finished weeks and the one in progress. */
  results: Map<number, Array<[VisitorSide, VisitorSide]>>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * ESPN's fantasy weeks and their dates. The same for every ESPN basketball league (Monday to
 * Sunday, the All-Star break one long week), so the export's own weeks are the calendar.
 */
export function fantasyWeeks(home: LeagueData): Map<number, Span> {
  const out = new Map<number, Span>();
  const iso = (md: string) => {
    const [m, d] = md.trim().split(" ");
    const month = MONTHS.indexOf(m) + 1;
    return `${month >= 8 ? home.season - 1 : home.season}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
  };
  for (const r of Object.values(home.seasonData.schedules ?? {})[0] ?? []) {
    const d = /\((\w{3} \d+) - (\w{3} \d+)\)/.exec(r.matchup);
    if (d) out.set(r.period, [iso(d[1]), iso(d[2])]);
  }
  for (const [w, s] of Object.entries(home.seasonData.seasonInputs?.weekSchedules ?? {})) out.set(Number(w), [s.start, s.end]);
  return out;
}

const md = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(8, 10)}`;
const OUT = new Set(["OUT", "INJURY_RESERVE", "SSPD"]);
const starts = (slots: string[]) => slots.filter((s) => s !== "Bench" && s !== "IR").length;

export function buildVisitorLeague(
  home: LeagueData,
  v: VisitorLeague,
  logs: Logs | null,
  opts: { viewer: number; now?: Date }
): LeagueData {
  const today = etDate(opts.now);
  const { week, spans } = v;
  const sd = home.seasonData;
  const format: LeagueFormat = {
    ...v.format,
    ...(v.format.kind === "points" ? { cv: measureCv(v.format.weights ?? {}, logs) } : {}),
    roundWeeks: v.playoffWeeks[0]?.length || undefined,
  };
  const slots = format.slots ?? home.rosterSlots ?? [];

  // ---- The NBA: every game the export still has ahead, by team ------------------------
  const games: Record<string, Record<string, string>> = {};
  for (const w of [...Object.values(sd.seasonInputs?.weekSchedules ?? {}), ...(home.weekSchedule ? [home.weekSchedule] : [])]) {
    for (const [t, days] of Object.entries(w.teams)) games[t] = { ...games[t], ...days };
  }
  const schedOf = (w: number) => {
    const [start, end] = spans.get(w)!;
    return {
      start,
      end,
      teams: Object.fromEntries(
        Object.entries(games).map(([t, days]) => [t, Object.fromEntries(Object.entries(days).filter(([d]) => d >= start && d <= end))])
      ),
    };
  };

  // ---- Players: this league's rosters on the export's rows ----------------------------
  const pool = sd.playerPool ?? [];
  const byId = new Map(pool.filter((p) => p.playerId != null).map((p) => [Number(p.playerId), p]));
  const byName = new Map(pool.map((p) => [p.name, p]));
  // The blended projection, wherever the export carries one.
  const blended = new Map<string, number[]>();
  for (const t of sd.seasonInputs?.teams ?? []) for (const p of t.players) blended.set(p.name, p.avg);
  for (const p of home.freeAgents) blended.set(p.name, p.avg);
  for (const m of home.matchups) for (const p of [...m.home.players, ...m.away.players]) blended.set(p.name, p.avg);

  const rows = new Map<string, PoolPlayer>();
  const rosters = new Map<number, Array<{ slot: string; p: PoolPlayer }>>();
  for (const t of v.teams) {
    rosters.set(t.id, []);
    for (const x of t.players) {
      const hit = (x.id != null ? byId.get(x.id) : undefined) ?? byName.get(x.name) ?? x.row;
      if (!hit || rows.has(hit.name)) continue;
      const p = { ...hit, owner: t.name, lineupSlot: x.slot, acquisitionType: "", ...(x.status ? { status: x.status } : {}) };
      rows.set(p.name, p);
      rosters.get(t.id)!.push({ slot: x.slot, p });
    }
  }
  const free = pool.filter((p) => !rows.has(p.name)).map((p) => ({ ...p, owner: "FA", lineupSlot: "", acquisitionType: "" }));
  const avgOf = (p: PoolPlayer) => blended.get(p.name) ?? home.stats.map((s) => Number((p as unknown as Record<string, number>)[s] ?? 0) || 0);

  /** The days he should be able to play in a week, from Will They Play or his status. */
  const daysIn = (p: PoolPlayer, w: number): string[] => {
    const [start, end] = spans.get(w)!;
    const all = Object.keys(games[p.nbaTeam] ?? {}).filter((d) => d >= start && d <= end && d >= today).sort();
    const odds = (w === home.leaguePeriod ? home.availability : home.availabilityAhead)?.[p.name];
    const no = new Set((odds ?? []).filter(([, q]) => q <= 0).map(([d]) => d));
    if (odds?.some(([d]) => d >= start && d <= end)) return all.filter((d) => !no.has(d));
    if (!OUT.has(p.status)) return all;
    const back = home.availabilityReturn?.[p.name];
    return back ? all.filter((d) => d >= back) : [];
  };
  const rowOf = (p: PoolPlayer): PlayerRow => {
    const n = v.over ? 0 : daysIn(p, week).length;
    return { name: p.name, nbaTeam: p.nbaTeam, gamesLeft: n, nbaGamesLeft: n, avg: avgOf(p), value: p.value, status: p.status, injured: OUT.has(p.status) };
  };
  const zero = () => home.stats.map(() => 0);

  // ---- This week and the results ------------------------------------------------------
  const now = new Map((v.results.get(week) ?? []).flat().map((s) => [s.id, s]));
  const sideOf = (id: number): TeamSide => ({
    players: (rosters.get(id) ?? []).map((x) => rowOf(x.p)),
    projMu: zero(),
    projVar: zero(),
    current: now.get(id)?.total ?? zero(),
    points: now.get(id)?.points,
  });
  const matchups: Matchup[] = v.over
    ? []
    : (v.pairs.get(week) ?? []).map(([homeId, awayId]) => ({ homeId, awayId, home: sideOf(homeId), away: sideOf(awayId) }));
  const freeAgents: FreeAgent[] = free.map((p) => ({
    name: p.name,
    nbaTeam: p.nbaTeam,
    gamesLeft: v.over ? 0 : daysIn(p, week).length,
    avg: avgOf(p),
    status: p.status,
    value: p.value,
  }));
  const periodResults = [...v.results]
    .sort(([a], [b]) => a - b)
    .map(([period, list]) => ({
      period,
      games: list.map(([h, a]) => ({
        homeId: h.id, awayId: a.id, home: h.total, away: a.total,
        homeAcq: h.acq, awayAcq: a.acq, homePoints: h.points, awayPoints: a.points,
      })),
    }));

  // ---- The rest of the season ---------------------------------------------------------
  const ahead = [...spans.keys()].filter((w) => w >= week).sort((a, b) => a - b);
  const weekSchedules = Object.fromEntries(ahead.map((w) => [w, schedOf(w)]));
  const nbaWeekDays = Object.fromEntries(
    ahead.map((w) => {
      const days = dayRange(...spans.get(w)!);
      return [w, Object.fromEntries(Object.entries(weekSchedules[w].teams).map(([t, d]) => [t, Object.keys(d).map((x) => days.indexOf(x)).sort((a, b) => a - b)]))];
    })
  );
  const seasonPlayer = (p: PoolPlayer): SeasonPlayer => ({
    name: p.name,
    nbaTeam: p.nbaTeam,
    avg: avgOf(p),
    value: p.value,
    days: Object.fromEntries(
      ahead.flatMap((w) => {
        const all = dayRange(...spans.get(w)!);
        const d = daysIn(p, w).map((x) => all.indexOf(x));
        return d.length ? [[String(w), d]] : [];
      })
    ),
  });
  const seasonInputs: SeasonInputs | undefined = v.over
    ? undefined
    : {
        currentWeek: week,
        regularSeasonWeeks: v.regularWeeks,
        playoffTeams: Math.min(format.playoffTeams ?? 4, v.teams.length),
        playoffWeeks: v.playoffWeeks,
        rosterCap: slots.filter((s) => s !== "IR").length,
        dailyCap: starts(slots),
        // Records and strengths are worked out from the results (applyFormat).
        teams: v.teams.map((t) => ({ id: t.id, record: [0, 0, 0], strength: 0, players: (rosters.get(t.id) ?? []).map((x) => seasonPlayer(x.p)) })),
        schedule: ahead.filter((w) => w <= v.regularWeeks).map((w) => ({ period: w, pairs: v.pairs.get(w) ?? [] })),
        nbaWeekDays,
        weekSchedules,
        bracket: null,
      };

  // Labels, dates and managers for the schedule; applyFormat fills in the scores.
  const managers = new Map(v.teams.map((t) => [t.id, t.manager]));
  const schedules: Record<string, ScheduleRow[]> = Object.fromEntries(v.teams.map((t) => [String(t.id), []]));
  for (const w of [...v.pairs.keys()].sort((a, b) => a - b)) {
    const round = v.playoffWeeks.findIndex((r) => r.includes(w));
    const dates = spans.has(w) ? ` (${md(spans.get(w)![0])} - ${md(spans.get(w)![1])})` : "";
    for (const [h, a] of v.pairs.get(w)!) {
      for (const [me, opp] of [[h, a], [a, h]]) {
        schedules[String(me)]?.push({
          period: w, matchup: `${round >= 0 ? `Playoff Round ${round + 1}` : `Matchup ${w}`}${dates}`,
          result: "", score: "", winPct: "", opponent: "", manager: managers.get(opp) ?? "",
        });
      }
    }
  }

  const teams: Team[] = v.teams.map((t) => ({ id: t.id, name: t.name, abbrev: t.abbrev, wins: 0, losses: 0, ties: 0, standing: 0 }));
  const base: LeagueData = {
    ...home,
    leagueName: format.name,
    leaguePeriod: week,
    period: week,
    seasonOver: v.over,
    regularSeasonWeeks: v.regularWeeks,
    playoffRounds: v.playoffWeeks.length,
    rosterSlots: slots,
    teams,
    matchups,
    weekSchedule: v.over ? undefined : schedOf(week),
    freeAgents,
    periodResults,
    availability: week === home.leaguePeriod ? home.availability : home.availabilityAhead,
    eligibility: undefined,
    formatError: undefined,
    // Listed one by one, never spread from the owner's: what is missing here is his.
    seasonData: {
      playerPool: [...rows.values(), ...free],
      standings: v.teams.map((t) => ({ ...t.counters, teamId: t.id })) as StandingRow[],
      schedules,
      seasonInputs,
      recentMoves: [],
    },
  };
  const out = applyFormat(base, format, null, opts.viewer);
  // ESPN keeps a points league's weekly score and not the stats behind it: only the score is shown.
  if (format.kind === "points" && !v.statTotals) return { ...out, categories: [FPTS], lowerIsBetter: [] };
  return out;
}
