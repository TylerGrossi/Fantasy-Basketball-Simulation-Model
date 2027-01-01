/**
 * A Sleeper league as the site's own LeagueData.
 *
 * Sleeper gives the league: teams, rosters, scoring rules, weekly scores, moves. The site's
 * export gives the basketball: every player's projected line, the NBA schedule, injuries and
 * Will They Play. Joining the two by player means a Sleeper league runs through exactly the
 * same engines and pages as the ESPN one.
 *
 * `buildSleeperLeague` is pure (tests feed it fixtures); lib/sleeperFetch.ts does the
 * fetching. Sleeper's API is public and read-only: no login, nothing is ever written.
 */

import type { BoxScores } from "./loadLeague";
import type { FreeAgent, LeagueData, Matchup, PeriodResult, PlayerRow, PoolPlayer, RecentMoveRow, Team, TeamSide } from "./league";
import { fantasyPoints, FPTS, type LeagueFormat } from "./format";
import { countSide, revalue, withOdds, withPoints, withScoring } from "./formatLeague";
import { oneGameSide, PLAY_RATE } from "./oneGame";
import { scheduleRows, seasonTables, standingRows, standingsOrder } from "./seasonBuild";
import { VALUE_INPUTS } from "./percentiles";
import type { SeasonInputs, SeasonPlayer } from "./seasonOdds";
import { dayRange, etDate } from "./dates";
import { TEAM_BASE } from "./sleeperIds";
import type { DraftPick } from "./dynasty";


export interface SleeperPlayer {
  name: string;
  team: string;
  pos: string[];
  injury: string;
  espn: number | null;
  age: number | null;
}

/** One player's season totals, the site's stat names. */
export type SleeperStat = Record<string, number>;

export interface SleeperMatchupRow {
  roster_id: number;
  matchup_id: number | null;
  points: number | null;
  players: string[] | null;
  starters: string[] | null;
  players_points: Record<string, number> | null;
}

export interface SleeperRaw {
  league: any;
  users: any[];
  rosters: any[];
  /** By week: every finished week, this one, and what is scheduled after it. */
  matchups: Record<number, SleeperMatchupRow[]>;
  transactions: any[];
  /** Draft picks that changed hands. */
  tradedPicks: any[];
  players: Record<string, SleeperPlayer>;
  stats: Record<string, SleeperStat>;
}

const STAT_OF: Record<string, string> = {
  pts: "PTS", reb: "REB", ast: "AST", stl: "STL", blk: "BLK", to: "TO", fgm: "FGM", fga: "FGA", ftm: "FTM", fta: "FTA",
  tpm: "3PM", tpa: "3PA", dd: "DD", td: "TD", ff: "FF", tf: "TF", bonus_pt_40p: "PT40", bonus_pt_50p: "PT50",
};
/** Misses are attempts minus makes. */
const MISS_OF: Record<string, [string, string]> = { fgmi: ["FGA", "FGM"], ftmi: ["FTA", "FTM"], tpmi: ["3PA", "3PM"] };

/** Sleeper's scoring rules in the site's stats, plus the names of any the site cannot project. */
export function sleeperWeights(scoring: Record<string, number>): { weights: Record<string, number>; unsupported: string[] } {
  const weights: Record<string, number> = {};
  const unsupported: string[] = [];
  const add = (k: string, v: number) => (weights[k] = (weights[k] ?? 0) + v);
  for (const [k, raw] of Object.entries(scoring ?? {})) {
    const v = Number(raw) || 0;
    if (!v) continue;
    if (STAT_OF[k]) add(STAT_OF[k], v);
    else if (MISS_OF[k]) {
      add(MISS_OF[k][0], v);
      add(MISS_OF[k][1], -v);
    } else unsupported.push(k);
  }
  for (const k of Object.keys(weights)) if (!weights[k]) delete weights[k];
  return { weights, unsupported };
}

const SLOT_OF: Record<string, string> = { BN: "Bench", IR: "IR", FLEX: "UTIL" };

/** A steady NBA starter's game, to read weekly scores against. */
const STARTER_GAME = { PTS: 15, REB: 5.2, AST: 3.6, STL: 1, BLK: 0.6, TO: 1.8, FGM: 5.6, FGA: 11.9, FTM: 2.3, FTA: 2.9, "3PM": 1.7, "3PA": 4.7, DD: 0.13 };

/**
 * Does each starter count one game a week, or all of them? A starter plays three or four
 * times a week, so the size of real weekly scores tells the two apart. Null without one.
 */
function oneGameWeeks(matchups: Record<number, any[]>, weights: Record<string, number>, starters: number): boolean | null {
  const weeks = Object.values(matchups).map((ms) => ms.map((m) => Number(m.points) || 0).filter((x) => x > 0)).filter((w) => w.length > 1);
  const game = fantasyPoints(weights, STARTER_GAME);
  if (weeks.length < 2 || !starters || game <= 0) return null;
  // The last week can be in progress; the median does not mind.
  const scores = weeks.flat().sort((a, b) => a - b);
  return scores[Math.floor(scores.length / 2)] / starters / game < 2.1;
}

/** The league's format, straight from its settings. */
export function sleeperFormat(league: any, rosterId: number | null, matchups: Record<number, any[]> = {}): LeagueFormat & { unsupported: string[] } {
  const { weights, unsupported } = sleeperWeights(league?.scoring_settings ?? {});
  const st = league?.settings ?? {};
  return {
    id: `sleeper:${league.league_id}`,
    name: String(league.name ?? "Sleeper league"),
    kind: "points",
    platform: "sleeper",
    weights,
    slots: [
      ...(league.roster_positions ?? []).map((s: string) => SLOT_OF[s] ?? s),
      ...Array.from({ length: Number(st.reserve_slots) || 0 }, () => "IR"),
    ],
    // One counted game per starter a week (Lock-In, Game Pick) is Sleeper's default and
    // `game_mode` 1. Other values are not documented, so finished weeks have the last word.
    oneGame: oneGameWeeks(matchups, weights, (league.roster_positions ?? []).filter((s: string) => s !== "BN").length) ?? Number(st.game_mode ?? 1) > 0,
    dynasty: Number(st.type) === 2,
    ...(Number(st.type) === 2 ? { season: Number(league.season) } : {}),
    weeklyAdds: Number(st.max_weekly_adds) > 0 ? Number(st.max_weekly_adds) : null,
    playoffTeams: Number(st.playoff_teams) || 4,
    ...(rosterId != null ? { teamId: TEAM_BASE + rosterId } : {}),
    unsupported,
  };
}

export const sleeperTeamName = (user: any, rosterId: number): string =>
  String(user?.metadata?.team_name ?? "").trim() || String(user?.display_name ?? "").trim() || `Team ${rosterId}`;

const key = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z]/g, "");

/** Sleeper's NBA abbreviations to the export's schedule keys. */
const TEAM_ALIASES: Record<string, string[]> = {
  PHI: ["PHL"], PHX: ["PHO"], GS: ["GSW"], NO: ["NOP"], SA: ["SAS"], NY: ["NYK"], UTAH: ["UTA"], WSH: ["WAS"], BRK: ["BKN"], CHO: ["CHA"],
};

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Sleeper's weeks run Monday to Sunday; week 1 starts on opening night. */
export function sleeperWeek(opening: string, week: number): [string, string] {
  const dow = new Date(`${opening}T12:00:00Z`).getUTCDay();
  const monday = addDays(opening, -((dow + 6) % 7));
  const start = addDays(monday, 7 * (week - 1));
  return [week === 1 ? opening : start, addDays(start, 6)];
}

const easternIso = (ms: number): string => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York", hourCycle: "h23", timeZoneName: "longOffset",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.timeZoneName.replace("GMT", "") || "+00:00"}`;
};

/** Every pick of the next three rookie drafts: each roster's own, unless it was traded. */
export function draftPicks(raw: SleeperRaw, teamOf: (rosterId: number) => string): DraftPick[] {
  const st = raw.league.settings ?? {};
  const rounds = Number(st.draft_rounds) || 3;
  // Before a season starts its own rookie draft is still to come.
  const first = Number(raw.league.season) + (/pre_draft|drafting/.test(raw.league.status) ? 0 : 1);
  const now = new Map(raw.tradedPicks.map((t) => [`${t.season}:${t.round}:${t.roster_id}`, Number(t.owner_id)]));
  return [0, 1, 2].flatMap((y) =>
    Array.from({ length: rounds }, (_, r) => r + 1).flatMap((round) =>
      raw.rosters.map((r) => {
        const id = Number(r.roster_id);
        const from = teamOf(id);
        const season = first + y;
        const nth = ["1st", "2nd", "3rd"][round - 1] ?? `${round}th`;
        return { name: `${season} ${nth} (${from})`, season, round, from, owner: teamOf(now.get(`${season}:${round}:${id}`) ?? id) };
      })
    )
  );
}

export const OPENING = "2026-10-20";

/** The scores behind a built league, week by week, in the export's box-score shape. */
export const countedScores = new WeakMap<LeagueData, BoxScores>();

export function buildSleeperLeague(
  base: LeagueData,
  raw: SleeperRaw,
  opts: { rosterId: number | null; cv: number; gameLeft?: Record<string, number> | null; now?: Date }
): LeagueData {
  const format = sleeperFormat(raw.league, opts.rosterId, raw.matchups);
  const st = raw.league.settings ?? {};
  const week = Number(st.leg) || base.leaguePeriod;
  const regular = Math.max(1, (Number(st.playoff_week_start) || 20) - 1);
  const rounds = Math.ceil(Math.log2(Math.max(2, format.playoffTeams ?? 4)));
  const over = raw.league.status === "complete";
  const today = etDate(opts.now);

  let league: LeagueData = {
    ...withScoring(base, format, opts.cv),
    leagueName: format.name,
    leaguePeriod: week,
    period: week,
    seasonOver: over,
    regularSeasonWeeks: regular,
    playoffRounds: rounds,
  };
  // One counted game per starter: Sleeper reports the score, never which game's stat line
  // it was, so a team has fantasy points and nothing else.
  league.categories = [FPTS];
  league.lowerIsBetter = [];
  const stats = base.stats;
  const zero = () => league.stats.map(() => 0);
  const f = league.stats.indexOf(FPTS);

  // ---- Teams ------------------------------------------------------------------------
  const users = new Map((raw.users ?? []).map((u) => [String(u.user_id), u]));
  const idOf = (r: number) => TEAM_BASE + r;
  const teams: Team[] = raw.rosters.map((r) => {
    const name = sleeperTeamName(users.get(String(r.owner_id)), r.roster_id);
    const initials = name.replace(/[^\p{L}\p{N} ]/gu, "").trim().split(/\s+/);
    return {
      id: idOf(r.roster_id),
      name,
      abbrev: (initials.length > 1 ? initials.map((w) => w[0]).join("") : (initials[0] ?? "")).slice(0, 4).toUpperCase(),
      wins: Number(r.settings?.wins) || 0,
      losses: Number(r.settings?.losses) || 0,
      ties: Number(r.settings?.ties) || 0,
      standing: 0,
    };
  });
  league.teams = teams;
  const nameOf = new Map(teams.map((t) => [t.id, t.name]));
  const managers = new Map<number, string>(
    raw.rosters.map((r) => [idOf(r.roster_id), String(users.get(String(r.owner_id))?.display_name ?? "")])
  );

  // ---- Players: Sleeper's, joined to the export's by ESPN id, then by name ----------
  const pool = base.seasonData.playerPool ?? [];
  const byEspn = new Map(pool.filter((p) => p.playerId != null).map((p) => [Number(p.playerId), p]));
  const byName = new Map(pool.map((p) => [key(p.name), p]));
  // The blended projection line, where the export has one (rostered players, free agents).
  const blended = new Map<string, { avg: number[]; status: string; gamesLeft?: number }>();
  for (const t of base.seasonData.seasonInputs?.teams ?? []) for (const p of t.players) blended.set(p.name, { avg: p.avg, status: "" });
  for (const p of base.freeAgents) blended.set(p.name, { avg: p.avg, status: p.status });
  for (const m of base.matchups) for (const p of [...m.home.players, ...m.away.players]) blended.set(p.name, { avg: p.avg, status: p.status });

  // Every NBA game from the export's current week on, by the export's team keys.
  const games: Record<string, Record<string, string>> = {};
  const weekScheds = Object.values(base.seasonData.seasonInputs?.weekSchedules ?? {});
  for (const w of [...weekScheds, ...(base.weekSchedule ? [base.weekSchedule] : [])]) {
    for (const [t, days] of Object.entries(w.teams)) games[t] = { ...games[t], ...days };
  }
  const teamKey = (t: string) => (games[t] ? t : (TEAM_ALIASES[t]?.find((x) => games[x]) ?? (t || "FA")));
  const span = (w: number): [string, string] => sleeperWeek(OPENING, w);
  const schedOf = (w: number) => {
    const [start, end] = span(w);
    return {
      start,
      end,
      teams: Object.fromEntries(
        Object.entries(games).map(([t, days]) => [t, Object.fromEntries(Object.entries(days).filter(([d]) => d >= start && d <= end))])
      ),
    };
  };
  league.weekSchedule = over ? undefined : schedOf(week);

  const owner = new Map<string, { teamId: number; slot: string }>();
  for (const r of raw.rosters) {
    const reserve = new Set<string>(r.reserve ?? []);
    const taxi = new Set<string>(r.taxi ?? []);
    const starters: string[] = r.starters ?? [];
    for (const id of r.players ?? []) {
      const i = starters.indexOf(id);
      const slot = reserve.has(id) ? "IR" : taxi.has(id) ? "Taxi" : i >= 0 ? (format.slots?.[i] ?? "UTIL") : "Bench";
      owner.set(id, { teamId: idOf(r.roster_id), slot });
    }
  }

  const round = (x: number) => Math.round(x * 1000) / 1000;
  const rate = (s: SleeperStat | undefined, k: string) => (s?.gp ? round((s[k] ?? 0) / s.gp) : 0);
  const rowOf = (id: string): { id: string; row: PoolPlayer } | null => {
    const sp = raw.players[id];
    if (!sp?.name) return null;
    const hit = (sp.espn != null ? byEspn.get(sp.espn) : undefined) ?? byName.get(key(sp.name));
    const own = owner.get(id);
    const s = raw.stats[id];
    const common = {
      owner: own ? (nameOf.get(own.teamId) ?? "") : "FA",
      lineupSlot: own?.slot ?? "",
      acquisitionType: "",
      eligibleSlots: sp.pos.length ? sp.pos : (hit?.eligibleSlots ?? []),
      // Real rates for the events the averages cannot carry.
      ...(s?.gp ? { TD: rate(s, "TD"), TF: rate(s, "TF"), FF: rate(s, "FF") } : {}),
    };
    if (hit) return { id, row: { ...hit, ...common } };
    const line = Object.fromEntries(VALUE_INPUTS.map((k) => [k, rate(s, k)]));
    const pctOf = (a: string, b: string) => (s?.[b] ? round((s[a] ?? 0) / s[b]) : 0);
    const inj = sp.injury.toUpperCase();
    return {
      id,
      row: {
        name: sp.name,
        nbaTeam: teamKey(sp.team),
        position: sp.pos[0] ?? "",
        status: /^(OUT|IR|SUS|DNR|NA)/.test(inj) ? "OUT" : inj ? "DAY_TO_DAY" : "ACTIVE",
        playerId: sp.espn,
        value: 0, recent: 0, trend: 0, recent15: 0, trend15: 0,
        fgPct: pctOf("FGM", "FGA"), ftPct: pctOf("FTM", "FTA"), tpPct: pctOf("3PM", "3PA"),
        gp: s?.gp ?? 0,
        ...(sp.age ? { age: sp.age } : {}),
        statSource: "current",
        ...common,
        ...line,
      } as unknown as PoolPlayer,
    };
  };
  // Every rostered player, plus everyone the export follows who is free here.
  const rows = new Map<string, PoolPlayer>();
  for (const id of owner.keys()) {
    const r = rowOf(id);
    if (r) rows.set(id, r.row);
  }
  const taken = new Set([...rows.values()].map((p) => key(p.name)));
  for (const id of Object.keys(raw.players)) {
    if (owner.has(id)) continue;
    const r = rowOf(id);
    if (!r || taken.has(key(r.row.name))) continue;
    const known = byName.has(key(r.row.name));
    if (!known && !((raw.stats[id]?.gp ?? 0) >= 8 && rate(raw.stats[id], "min") >= 15)) continue;
    taken.add(key(r.row.name));
    rows.set(id, r.row);
  }
  const re = revalue(league, [...rows.values()]);
  league = re.league;
  const valued = new Map(re.pool.map((p) => [p.name, p]));
  const slotsOf = new Map(re.pool.map((p) => [p.name, p.eligibleSlots ?? []]));
  league.eligibility = Object.fromEntries(re.pool.filter((p) => p.owner !== "FA").map((p) => [p.name, p.eligibleSlots ?? []]));

  /** A player's projected per-game line with fantasy points on the end. */
  const avgOf = (p: PoolPlayer): number[] => {
    const rec = p as unknown as Record<string, number>;
    const avg = blended.get(p.name)?.avg ?? stats.map((s) => Number(rec[s] ?? 0));
    return withPoints(league, avg, { TD: rec.TD, TF: rec.TF, FF: rec.FF });
  };
  const OUT = new Set(["OUT", "INJURY_RESERVE", "SSPD"]);
  /** The dates he is expected to be able to play in a week, from Will They Play or his status. */
  const datesIn = (p: PoolPlayer, w: number): string[] => {
    const [start, end] = span(w);
    const all = Object.keys(games[teamKey(p.nbaTeam)] ?? {}).filter((d) => d >= start && d <= end && d >= today).sort();
    const src = w === week ? base.availability?.[p.name] : base.availabilityAhead?.[p.name];
    if (src?.length) {
      const zeroed = new Set(src.filter(([, q]) => q <= 0).map(([d]) => d));
      return all.filter((d) => !zeroed.has(d));
    }
    const back = base.availabilityReturn?.[p.name];
    if (OUT.has(p.status)) return back ? all.filter((d) => d >= back) : [];
    return all;
  };
  const chance = (p: PoolPlayer, d: string) => {
    const q = base.availability?.[p.name]?.find(([x]) => x === d)?.[1] ?? PLAY_RATE;
    // Tonight's game counts for what is left of it; a finished one is already in the score.
    return d === today && opts.gameLeft ? q * (opts.gameLeft[teamKey(p.nbaTeam)] ?? 1) : q;
  };

  // ---- This week --------------------------------------------------------------------
  const nowRows = new Map((raw.matchups[week] ?? []).map((m) => [m.roster_id, m]));
  const poolRow = (id: string) => {
    const r = rows.get(id);
    return r ? valued.get(r.name) : undefined;
  };
  const sideOf = (rosterId: number): TeamSide => {
    const m = nowRows.get(rosterId);
    const roster = raw.rosters.find((r) => r.roster_id === rosterId);
    const ids: string[] = roster?.players ?? m?.players ?? [];
    const starters = new Set<string>(m?.starters ?? roster?.starters ?? []);
    const list = ids.flatMap((id) => {
      const p = poolRow(id);
      const slot = owner.get(id)?.slot;
      return p && slot !== "IR" && slot !== "Taxi" ? [{ id, p }] : [];
    });
    const rowsNow = list.map(({ id, p }) => {
      const dates = datesIn(p, week);
      return {
        id,
        probs: dates.map((d) => chance(p, d)).filter((q) => q > 0.01),
        row: {
          name: p.name,
          nbaTeam: teamKey(p.nbaTeam),
          avg: avgOf(p),
          value: p.value,
          status: p.status,
          injured: OUT.has(p.status),
        },
      };
    });
    if (format.oneGame) {
      const side = oneGameSide(
        league,
        rowsNow.map((r) => ({ ...r, banked: Number(m?.players_points?.[r.id]) || 0, starter: starters.has(r.id) }))
      );
      // Sleeper's own total is the score on the board.
      if (m?.points != null) side.current[f] = Number(m.points) || 0;
      return side;
    }
    const plain: PlayerRow[] = rowsNow.map((r) => ({ ...r.row, gamesLeft: r.probs.length, nbaGamesLeft: r.probs.length }));
    const current = zero();
    current[f] = Number(m?.points) || 0;
    return countSide(league, plain, current, new Set());
  };
  const pairsOf = (w: number): Array<[number, number]> => {
    const by = new Map<number, number[]>();
    for (const m of raw.matchups[w] ?? []) if (m.matchup_id != null) by.set(m.matchup_id, [...(by.get(m.matchup_id) ?? []), m.roster_id]);
    return [...by.values()].filter((x) => x.length === 2).map(([a, b]) => [idOf(a), idOf(b)]);
  };
  const matchups: Matchup[] = over
    ? []
    : pairsOf(week).map(([homeId, awayId]) => ({
        homeId,
        awayId,
        home: sideOf(homeId - TEAM_BASE),
        away: sideOf(awayId - TEAM_BASE),
      }));
  const freeAgents: FreeAgent[] = re.pool
    .filter((p) => p.owner === "FA")
    .map((p) => ({
      name: p.name,
      nbaTeam: teamKey(p.nbaTeam),
      gamesLeft: datesIn(p, week).filter((d) => chance(p, d) > 0.01).length,
      avg: avgOf(p),
      status: p.status,
      value: p.value,
    }))
    .sort((a, b) => b.avg[f] - a.avg[f])
    .slice(0, 120);
  // The pickups too: Streamers seats each one in the week's lineup.
  for (const p of freeAgents) league.eligibility[p.name] = slotsOf.get(p.name) ?? [];

  // ---- Results ----------------------------------------------------------------------
  const last = Number(st.last_scored_leg) || week - 1;
  const periodResults: PeriodResult[] = [];
  for (let w = 1; w <= (over ? last : Math.min(last, week - 1)); w++) {
    const pts = new Map((raw.matchups[w] ?? []).map((m) => [idOf(m.roster_id), Number(m.points) || 0]));
    const vec = (id: number) => {
      const v = zero();
      v[f] = pts.get(id) ?? 0;
      return v;
    };
    const gamesPlayed = pairsOf(w).map(([h, a]) => ({ homeId: h, awayId: a, home: vec(h), away: vec(a) }));
    if (gamesPlayed.length) periodResults.push({ period: w, games: gamesPlayed });
  }
  league = { ...league, matchups, freeAgents, periodResults };
  const tables = seasonTables(league, periodResults);
  // The record is Sleeper's own (it also counts games against the league median, where on).
  for (const t of teams) if (t.wins + t.losses + t.ties > 0) tables.record.set(t.id, [t.wins, t.losses, t.ties]);
  const order = standingsOrder(league, tables);
  league.teams = teams.map((t) => {
    const [wins, losses, ties] = tables.record.get(t.id)!;
    return { ...t, wins, losses, ties, standing: order.indexOf(t.id) + 1 };
  });
  const standings = standingRows(
    league,
    tables,
    new Map(raw.rosters.map((r) => [idOf(r.roster_id), { acquisitions: undefined } as Record<string, undefined>]))
  );

  // ---- The rest of the season -------------------------------------------------------
  const lastWeek = regular + rounds;
  const ahead = Array.from({ length: Math.max(0, lastWeek - week + 1) }, (_, i) => week + i);
  const nbaWeekDays: SeasonInputs["nbaWeekDays"] = {};
  const weekSchedules: NonNullable<SeasonInputs["weekSchedules"]> = {};
  for (const w of ahead) {
    const sched = schedOf(w);
    const days = dayRange(sched.start, sched.end);
    weekSchedules[w] = sched;
    nbaWeekDays[w] = Object.fromEntries(Object.entries(sched.teams).map(([t, d]) => [t, Object.keys(d).map((x) => days.indexOf(x)).sort((a, b) => a - b)]));
  }
  const seasonPlayer = (p: PoolPlayer): SeasonPlayer => ({
    name: p.name,
    nbaTeam: teamKey(p.nbaTeam),
    avg: avgOf(p),
    value: p.value,
    days: Object.fromEntries(
      ahead.flatMap((w) => {
        const all = dayRange(...span(w));
        const d = datesIn(p, w).map((x) => all.indexOf(x));
        return d.length ? [[String(w), d]] : [];
      })
    ),
  });
  const active = (format.slots ?? []).filter((s) => s !== "IR").length;
  const seasonInputs: SeasonInputs | undefined = over
    ? undefined
    : {
        currentWeek: week,
        regularSeasonWeeks: regular,
        playoffTeams: Math.min(format.playoffTeams ?? 4, teams.length),
        playoffWeeks: Array.from({ length: rounds }, (_, i) => [regular + 1 + i]),
        rosterCap: active,
        dailyCap: (format.slots ?? []).filter((s) => s !== "Bench" && s !== "IR").length,
        teams: raw.rosters.map((r) => ({
          id: idOf(r.roster_id),
          record: tables.record.get(idOf(r.roster_id))!,
          strength: tables.totals.get(idOf(r.roster_id))?.[f] ?? 0,
          players: (r.players ?? []).flatMap((id: string) => {
            const p = poolRow(id);
            return p && owner.get(id)?.slot !== "Taxi" ? [seasonPlayer(p)] : [];
          }),
        })),
        schedule: ahead.filter((w) => w <= regular).map((w) => ({ period: w, pairs: pairsOf(w) })).filter((w) => w.pairs.length),
        nbaWeekDays,
        weekSchedules,
        bracket: null,
      };

  // ---- What each starter was credited with, week by week -------------------------------
  const box: BoxScores = { generatedAt: base.generatedAt, stats: league.stats, periods: {} };
  const season = new Map<number, Map<string, { name: string; gp: number; FPTS: number }>>();
  for (const { period } of periodResults) {
    box.periods[period] = {};
    for (const m of raw.matchups[period] ?? []) {
      const team = idOf(m.roster_id);
      const mine = season.get(team) ?? new Map();
      season.set(team, mine);
      box.periods[period][team] = (m.starters ?? []).filter((id) => id && id !== "0").map((id) => {
        const pts = Number(m.players_points?.[id]) || 0;
        const name = rows.get(id)?.name ?? raw.players[id]?.name ?? "Unknown";
        const v = zero();
        v[f] = pts;
        const t = mine.get(name) ?? { name, gp: 0, FPTS: 0 };
        if (pts) mine.set(name, { name, gp: t.gp + 1, FPTS: t.FPTS + pts });
        return { name, gp: pts ? 1 : 0, min: 0, v };
      });
    }
  }
  const teamSeasonStats = Object.fromEntries(
    [...season].map(([id, ps]) => {
      const players = [...ps.values()].sort((a, b) => b.FPTS - a.FPTS);
      return [id, { totals: { FPTS: players.reduce((a, p) => a + p.FPTS, 0) }, players }];
    })
  ) as unknown as LeagueData["seasonData"]["teamSeasonStats"];

  const recentMoves: RecentMoveRow[] = [];
  for (const t of [...(raw.transactions ?? [])].filter((x) => x.status === "complete").sort((a, b) => b.created - a.created)) {
    const date = easternIso(Number(t.status_updated ?? t.created));
    const add = (id: string, rid: number, action: string) =>
      recentMoves.push({
        date,
        team: nameOf.get(idOf(rid)) ?? "",
        action,
        player: rows.get(id)?.name ?? raw.players[id]?.name ?? "Unknown",
        position: "",
      });
    for (const [id, rid] of Object.entries(t.adds ?? {})) add(id, rid as number, t.type === "trade" ? "Trade" : t.type === "waiver" ? "Waiver Add" : "Add");
    if (t.type !== "trade") for (const [id, rid] of Object.entries(t.drops ?? {})) add(id, rid as number, "Drop");
  }

  const allWeeks = Object.keys(raw.matchups).map(Number).sort((a, b) => a - b).filter((w) => w <= regular || periodResults.some((p) => p.period === w));
  league = {
    ...league,
    // Priced into each side already (lib/oneGame.ts); left on, the gauge would charge it twice.
    availability: base.availability,
    seasonData: {
      playerPool: re.pool,
      ...(format.dynasty ? { draftPicks: draftPicks(raw, (id) => nameOf.get(idOf(id)) ?? "") } : {}),
      standings,
      powerRankings: tables.power,
      schedules: scheduleRows(
        league,
        tables,
        allWeeks.map((w) => ({
          period: w,
          label: w > regular ? `Playoff Round ${w - regular}` : `Matchup ${w}`,
          dates: span(w),
          pairs: pairsOf(w),
        })),
        periodResults,
        managers
      ),
      recentMoves,
      teamSeasonStats,
      seasonInputs,
    },
  };
  const viewer = format.teamId && nameOf.has(format.teamId) ? format.teamId : league.teams[0]?.id;
  const built = withOdds(league, viewer);
  countedScores.set(built, box);
  return built;
}

