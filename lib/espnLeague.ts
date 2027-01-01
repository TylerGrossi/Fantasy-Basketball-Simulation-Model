/**
 * A public ESPN league, from ESPN's JSON to the shape lib/visitorLeague.ts builds from.
 * Pure: lib/espnFetch.ts does the reading, and never with anyone's login.
 */

import { ALL_CATEGORIES, cleanManual, type FormatKind, type LeagueFormat } from "./format";
import { etDate } from "./dates";
import { SLOT_LABEL } from "./lineupOrder";
import type { LeagueData, PoolPlayer } from "./league";
import { fantasyWeeks, type Pair, type Span, type VisitorLeague, type VisitorPlayer, type VisitorSide } from "./visitorLeague";

/** The message is shown to the visitor as it stands. */
export class LeagueError extends Error {}

/** A league cut down to what is used here (the full JSON is a few MB). */
export interface EspnRaw {
  id: string;
  name: string;
  scoringType: string;
  items: Array<[number, number]>;
  slots: Record<string, number>;
  playoffTeams: number;
  /** Regular-season matchups. */
  regular: number;
  /** Matchup period -> ESPN's weeks. */
  periods: Record<string, number[]>;
  roundWeeks: number;
  addLimit: number | null;
  addLimitDaily: boolean;
  current: number;
  over: boolean;
  teams: EspnTeam[];
  games: Array<{ p: number; h: EspnSide; a: EspnSide | null }>;
}
interface EspnSide {
  id: number;
  stats?: Record<string, number>;
  points?: number;
}
interface EspnTeam {
  id: number;
  name: string;
  abbrev: string;
  manager: string;
  counters: Record<string, number>;
  adds: Record<string, number>;
  values?: Record<string, number>;
  roster: EspnPlayer[];
}
interface EspnPlayer {
  id: number;
  name: string;
  slot: number;
  status: string;
  team: number;
  eligible: number[];
  gp: number;
  avg: Record<string, number>;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const numbers = (o: any): Record<string, number> =>
  Object.fromEntries(
    Object.entries(o ?? {})
      // scoreByStat wraps each number as { score, result, rank }.
      .map(([k, x]: [string, any]) => [k, Number(typeof x === "object" && x ? x.score : x)] as const)
      .filter(([, x]) => Number.isFinite(x))
  );

function slimSide(s: any): EspnSide | null {
  if (s?.teamId == null) return null;
  // The Live fields carry games in progress; only the current matchup has them.
  const by = numbers((s.cumulativeScoreLive ?? s.cumulativeScore)?.scoreByStat);
  const points = Number(s.totalPointsLive ?? s.totalPoints);
  return { id: Number(s.teamId), ...(Object.keys(by).length ? { stats: by } : {}), ...(Number.isFinite(points) ? { points } : {}) };
}

/** `league`: mSettings, mStatus, mTeam and mMatchupScore. `rosters`: mRoster. */
export function slimEspn(id: string, league: any, rosters: any): EspnRaw {
  const st = league?.settings ?? {};
  const members = new Map((league?.members ?? []).map((m: any) => [m?.id, String(m?.displayName ?? "")]));
  const entries = new Map<number, any[]>((rosters?.teams ?? []).map((t: any) => [Number(t?.id), t?.roster?.entries ?? []]));
  const schedule = st.scheduleSettings ?? {};
  const acq = st.acquisitionSettings ?? {};
  const periods = Object.fromEntries(Object.entries(schedule.matchupPeriods ?? {}).map(([k, v]) => [k, (v as any[]).map(Number)]));
  const last = Math.max(0, ...Object.keys(periods).map(Number));
  const current = Number(league?.status?.currentMatchupPeriod) || 1;
  const seen = new Map<string, number>();
  return {
    id,
    name: String(st.name ?? "ESPN league").trim(),
    scoringType: String(st.scoringSettings?.scoringType ?? ""),
    items: (st.scoringSettings?.scoringItems ?? []).map((it: any) => [Number(it?.statId), Number(it?.pointsOverrides?.["16"] ?? it?.points) || 0]),
    slots: numbers(st.rosterSettings?.lineupSlotCounts),
    playoffTeams: Number(schedule.playoffTeamCount) || 4,
    regular: Number(schedule.matchupPeriodCount) || 0,
    periods,
    roundWeeks: Number(schedule.playoffMatchupPeriodLength) || 1,
    addLimit: Number(acq.matchupAcquisitionLimit) > 0 ? Number(acq.matchupAcquisitionLimit) : null,
    addLimitDaily: acq.matchupLimitPerScoringPeriod !== false,
    current,
    over: (last > 0 && current > last) || Number(league?.scoringPeriodId) > (Number(league?.status?.finalScoringPeriod) || Infinity),
    teams: (league?.teams ?? []).map((t: any): EspnTeam => {
      const named = String(t?.name ?? `${t?.location ?? ""} ${t?.nickname ?? ""}`).trim() || `Team ${t?.id}`;
      // Players are matched to teams by name, so two teams may not share one.
      const n = (seen.get(named) ?? 0) + 1;
      seen.set(named, n);
      const c = t?.transactionCounter ?? {};
      return {
        id: Number(t?.id),
        name: n > 1 ? `${named} (${n})` : named,
        abbrev: String(t?.abbrev ?? "").slice(0, 4),
        manager: String(members.get(t?.primaryOwner ?? t?.owners?.[0]) ?? ""),
        counters: numbers({
          acquisitions: c.acquisitions, drops: c.drops, trades: c.trades, moveToActive: c.moveToActive, moveToIR: c.moveToIR,
        }),
        adds: numbers(c.matchupAcquisitionTotals),
        ...(t?.valuesByStat ? { values: numbers(t.valuesByStat) } : {}),
        roster: (entries.get(Number(t?.id)) ?? []).map((e: any): EspnPlayer => {
          const p = e?.playerPoolEntry?.player ?? {};
          const line = (p.stats ?? []).filter((s: any) => s?.averageStats && s?.statSplitTypeId === 0);
          // This season's averages; ESPN's projection for someone yet to play.
          const s = line.find((x: any) => x.statSourceId === 0 && Number(x.averageStats["42"] ?? x.stats?.["42"]) > 0) ?? line.find((x: any) => x.statSourceId === 1);
          return {
            id: Number(p.id ?? e?.playerId) || 0,
            name: String(p.fullName ?? ""),
            slot: Number(e?.lineupSlotId),
            status: String(p.injuryStatus ?? ""),
            team: Number(p.proTeamId) || 0,
            eligible: (p.eligibleSlots ?? []).map(Number),
            gp: s?.statSourceId === 0 ? Number(s.stats?.["42"]) || 0 : 0,
            avg: numbers(s?.averageStats),
          };
        }).filter((p: EspnPlayer) => p.name),
      };
    }),
    games: (league?.schedule ?? []).flatMap((m: any) => {
      const h = slimSide(m?.home);
      const a = slimSide(m?.away);
      return h ? [{ p: Number(m.matchupPeriodId), h, a }] : [];
    }),
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** ESPN's stat ids that are not in the export's own map. */
const EXTRA: Record<number, string> = { 8: "FF", 10: "TF", 19: "FG%", 20: "FT%", 21: "3P%", 38: "TD" };
/** Misses are attempts less makes. */
const MISS: Record<number, [string, string]> = { 23: ["FGA", "FGM"], 24: ["FTA", "FTM"], 25: ["3PA", "3PM"] };
/** Names for what the site cannot score, to say so. */
const OTHER: Record<number, string> = {
  4: "offensive rebounds", 5: "defensive rebounds", 7: "ejections", 9: "fouls", 12: "disqualifications", 22: "adjusted FG%",
  35: "assist/turnover ratio", 36: "steal/turnover ratio", 38: "triple-doubles", 39: "quadruple-doubles", 40: "minutes", 41: "games started", 42: "games played",
};
const KIND: Record<string, FormatKind> = { H2H_CATEGORY: "each", H2H_MOST_CATEGORIES: "most", H2H_POINTS: "points", ROTO: "roto" };

/** ESPN's NBA teams, by the export's abbreviations. */
const NBA = [
  "FA", "ATL", "BOS", "NOP", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "HOU", "IND", "LAC", "LAL", "MIA", "MIL", "MIN", "BKN", "NYK", "ORL",
  "PHL", "PHO", "POR", "SAC", "SAS", "OKC", "UTA", "WAS", "TOR", "MEM", "CHA",
];

/** The league's scoring and roster spots, and the names of anything the site cannot score. */
export function espnFormat(raw: EspnRaw, statIds: Record<string, number>, teamId: number | null): { format: LeagueFormat; unsupported: string[] } {
  const kind = KIND[raw.scoringType];
  if (!kind) throw new LeagueError("FBBSim can't read that ESPN league's scoring type yet");
  const name = new Map(Object.entries(statIds).map(([s, n]) => [Number(n), s]));
  const weights: Record<string, number> = {};
  const categories: string[] = [];
  const unsupported: string[] = [];
  const miss = (id: number) => unsupported.push(OTHER[id] ?? `ESPN stat ${id}`);
  for (const [id, pts] of raw.items) {
    const stat = name.get(id) ?? EXTRA[id];
    if (kind !== "points") {
      if (stat && ALL_CATEGORIES.includes(stat)) categories.push(stat);
      else miss(id);
    } else if (stat) weights[stat] = (weights[stat] ?? 0) + pts;
    else if (MISS[id]) {
      const [a, m] = MISS[id];
      weights[a] = (weights[a] ?? 0) + pts;
      weights[m] = (weights[m] ?? 0) - pts;
    } else if (pts) miss(id);
  }
  const slots = Object.entries(raw.slots).flatMap(([slot, n]) =>
    // The combined spots this site has no name for (SG/SF, PF/C...) seat anyone.
    Array.from({ length: n }, () => SLOT_LABEL[Number(slot)] ?? "UTIL")
  );
  const clean = cleanManual({ name: raw.name, kind, weights, categories, slots });
  if (!clean) throw new LeagueError("Couldn't read that ESPN league's scoring");
  return {
    unsupported,
    format: {
      ...clean,
      id: `espn:${raw.id}`,
      leagueId: raw.id,
      playoffTeams: raw.playoffTeams,
      weeklyAdds: raw.addLimit && Math.round(raw.addLimit * (raw.addLimitDaily ? 7 : 1)),
      ...(teamId != null ? { teamId } : {}),
    },
  };
}

export function espnLeague(home: LeagueData, raw: EspnRaw, teamId: number | null, now?: Date): VisitorLeague {
  const { format } = espnFormat(raw, home.statIds, teamId);
  if (!raw.teams.some((t) => t.roster.length)) throw new LeagueError("That ESPN league hasn't drafted yet");
  const roto = format.kind === "roto";
  const today = etDate(now);

  // ---- Weeks: the site counts a playoff round week by week, as the export does ---------
  const calendar = fantasyWeeks(home);
  const cover = (weeks: number[]): Span => {
    const [a, b] = [calendar.get(weeks[0]), calendar.get(weeks[weeks.length - 1])];
    if (!a || !b) throw new LeagueError("Couldn't read that ESPN league's schedule");
    return [a[0], b[1]];
  };
  const spans = new Map<number, Span>();
  const playoffWeeks: number[][] = [];
  /** ESPN's matchup period -> the site's weeks. */
  const weeksOf = new Map<number, number[]>();
  let regular = raw.regular;
  if (roto) {
    // One season-long standing, so every week left counts the same.
    for (const [w, s] of calendar) spans.set(w, s);
    regular = Math.max(...calendar.keys());
  } else {
    for (let p = 1; p <= regular; p++) {
      spans.set(p, cover(raw.periods[p] ?? [p]));
      weeksOf.set(p, [p]);
    }
    const rounds = Math.ceil(Math.log2(Math.max(2, raw.playoffTeams)));
    let week = Math.max(...(raw.periods[regular] ?? [regular])) + 1;
    let at = regular + 1;
    for (let r = 0; r < rounds; r++) {
      const espn = raw.periods[regular + 1 + r] ?? Array.from({ length: raw.roundWeeks }, (_, i) => week + i);
      week = Math.max(...espn) + 1;
      const mine = espn.filter((w) => calendar.has(w)).map((w) => {
        spans.set(at, cover([w]));
        return at++;
      });
      if (!mine.length) break;
      playoffWeeks.push(mine);
      weeksOf.set(regular + 1 + r, mine);
    }
  }
  const holds = (w: number) => spans.get(w)![0] <= today && today <= spans.get(w)![1];
  const weeks = [...spans.keys()].sort((a, b) => a - b);
  const now_ = roto ? weeks : (weeksOf.get(raw.current) ?? []);
  const over = raw.over || home.seasonOver || !now_.length;
  const week = now_.find(holds) ?? (roto || over ? weeks[weeks.length - 1] : now_[0]);

  // ---- Results --------------------------------------------------------------------------
  const line = (s: Record<string, number> | undefined) => home.stats.map((k) => s?.[String(home.statIds[k])] ?? 0);
  const teamOf = new Map(raw.teams.map((t) => [t.id, t]));
  const side = (s: EspnSide, period: number): VisitorSide => {
    const days = spans.has(period) ? (Date.parse(spans.get(period)![1]) - Date.parse(spans.get(period)![0])) / 86_400_000 + 1 : 7;
    const used = teamOf.get(s.id)?.adds[String(period)] ?? 0;
    return {
      id: s.id,
      total: line(s.stats),
      ...(format.kind === "points" ? { points: s.points ?? 0 } : {}),
      ...(raw.addLimit ? { acq: { used, max: Math.round(raw.addLimit * (raw.addLimitDaily ? days : 1)) } } : {}),
    };
  };
  const pairs = new Map<number, Pair[]>();
  const results: VisitorLeague["results"] = new Map();
  if (roto) {
    // No matchups: the season so far stands as one finished "week", teams two by two.
    const two: Array<[EspnTeam, EspnTeam | undefined]> = [];
    for (let i = 0; i < raw.teams.length; i += 2) two.push([raw.teams[i], raw.teams[i + 1]]);
    results.set(week - 1, two.map(([h, a]) => [{ id: h.id, total: line(h.values) }, { id: a?.id ?? 0, total: line(a?.values) }]));
    pairs.set(week, two.map(([h, a]) => [h.id, a?.id ?? 0]));
  } else {
    for (const g of raw.games) {
      const at = weeksOf.get(g.p);
      // A bye has no opponent, and a bracket nobody has reached yet has neither.
      if (!at || !g.a || !teamOf.has(g.h.id) || !teamOf.has(g.a.id)) continue;
      const pair: Pair = [g.h.id, g.a.id];
      for (const w of at) pairs.set(w, [...(pairs.get(w) ?? []), pair]);
      if (g.p > raw.current) continue;
      const w = g.p === raw.current ? week : at[0];
      results.set(w, [...(results.get(w) ?? []), [side(g.h, w), side(g.a, w)]]);
    }
  }

  return {
    format,
    week,
    over,
    regularWeeks: regular,
    playoffWeeks,
    spans,
    pairs,
    results,
    statTotals: format.kind !== "points" || raw.games.some((g) => g.p < raw.current && g.h.stats?.[String(home.statIds.PTS)]),
    teams: raw.teams.map((t) => ({
      id: t.id,
      name: t.name,
      abbrev: t.abbrev,
      manager: t.manager,
      counters: t.counters,
      players: t.roster.map((p): VisitorPlayer => ({
        name: p.name,
        id: p.id || null,
        slot: SLOT_LABEL[p.slot] ?? "UTIL",
        status: p.status || undefined,
        row: poolRow(home, p),
      })),
    })),
  };
}

const POSITIONS = [0, 1, 2, 3, 4, 5, 6];

/** A deep-bench player the export does not follow, on ESPN's own averages. */
function poolRow(home: LeagueData, p: EspnPlayer): PoolPlayer {
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const line = Object.fromEntries(home.stats.map((s) => [s, r3(p.avg[String(home.statIds[s])] ?? 0)]));
  const pct = (m: string, a: string) => (line[a] ? r3(line[m] / line[a]) : 0);
  const eligible = POSITIONS.filter((s) => p.eligible.includes(s)).map((s) => SLOT_LABEL[s]);
  return {
    name: p.name,
    playerId: p.id || null,
    nbaTeam: NBA[p.team] ?? "FA",
    position: eligible[0] ?? "",
    eligibleSlots: eligible,
    owner: "",
    status: p.status || "ACTIVE",
    value: 0, recent: 0, trend: 0, recent15: 0, trend15: 0,
    fgPct: pct("FGM", "FGA"), ftPct: pct("FTM", "FTA"), tpPct: pct("3PM", "3PA"),
    gp: p.gp,
    statSource: p.gp ? "current" : "proj",
    ...line,
  } as unknown as PoolPlayer;
}
