/**
 * The made-up league a visitor looks around in before loading theirs (2027-01-01): real
 * players on invented teams, drafted by value, with a season played out on their averages.
 * The same all day for the same export, so pages agree with each other. Nobody's league.
 */

import { etDate } from "./dates";
import { PRESETS, SAMPLE, type LeagueFormat } from "./format";
import { gaussFrom, rng } from "./seasonOdds";
import { fantasyWeeks, type Pair, type VisitorLeague, type VisitorPlayer, type VisitorSide } from "./visitorLeague";
import type { LeagueData, PoolPlayer } from "./league";

const TEAMS: Array<[string, string]> = [
  ["Sample Squad", "SMPL"], ["Glass Cleaners", "GLAS"], ["Corner Threes", "CRNR"], ["Backdoor Cutters", "BACK"], ["Full Court Press", "FCP"],
  ["Sixth Men", "SIX"], ["Buzzer Beaters", "BUZZ"], ["Pick and Rollers", "PICK"], ["Box Out Boys", "BOX"], ["Garbage Time", "TIME"],
];
const REGULAR = 19;
const SLOTS = ["PG", "SG", "SF", "PF", "C", "G", "F", "UTIL", "UTIL", "UTIL", "Bench", "Bench", "Bench", "IR"];

/** Everyone plays everyone in turn (the circle method). */
function roundRobin(week: number, ids: number[]): Pair[] {
  const rest = ids.slice(1);
  const turned = rest.map((_, i) => rest[(i + week - 1) % rest.length]);
  const ring = [ids[0], ...turned];
  return ring.slice(0, ring.length / 2).map((h, i) => [h, ring[ring.length - 1 - i]]);
}

export function sampleLeague(home: LeagueData, picked: LeagueFormat | null, now?: Date): VisitorLeague {
  const base = picked ?? PRESETS.find((p) => p.id === "9cat-each")!;
  const format: LeagueFormat = {
    ...base,
    id: picked?.id ?? SAMPLE,
    name: "Sample league",
    leagueId: SAMPLE,
    slots: base.slots ?? SLOTS,
    playoffTeams: base.playoffTeams ?? 4,
    weeklyAdds: null,
  };
  const today = etDate(now);
  const calendar = fantasyWeeks(home);
  const weeks = [...calendar.keys()].sort((a, b) => a - b);
  const week = weeks.find((w) => today >= calendar.get(w)![0] && today <= calendar.get(w)![1]) ?? home.leaguePeriod;
  const ids = TEAMS.map((_, i) => i + 1);

  // ---- A snake draft by the export's value -------------------------------------------
  const size = format.slots!.filter((s) => s !== "IR").length;
  const ranked = [...(home.seasonData.playerPool ?? [])].sort((a, b) => b.value - a.value).slice(0, size * ids.length);
  const rosters = new Map<number, PoolPlayer[]>(ids.map((i) => [i, []]));
  ranked.forEach((p, i) => {
    const round = Math.floor(i / ids.length);
    const at = i % ids.length;
    rosters.get(ids[round % 2 ? ids.length - 1 - at : at])!.push(p);
  });
  /** Each player in the first open spot he can fill, best first. */
  const seat = (ps: PoolPlayer[]): VisitorPlayer[] => {
    const open = [...format.slots!];
    return ps.map((p) => {
      const fits = (s: string) => s === "UTIL" || s === "Bench" || (p.eligibleSlots ?? [p.position]).includes(s);
      const k = open.findIndex(fits);
      const slot = k >= 0 ? open.splice(k, 1)[0] : "Bench";
      return { name: p.name, id: p.playerId ?? null, slot };
    });
  };

  // ---- Weeks played out: each man's average over his games, with a game's usual noise --
  const starters = format.slots!.filter((s) => s !== "Bench" && s !== "IR").length;
  const sched = home.seasonData.seasonInputs?.weekSchedules?.[String(week)]?.teams ?? home.weekSchedule?.teams ?? {};
  const total = (id: number, w: number): number[] => {
    const r = rng(w * 1009 + id * 97);
    const sum = home.stats.map(() => 0);
    rosters.get(id)!.slice(0, starters + 2).forEach((p) => {
      const games = w === week ? Object.keys(sched[p.nbaTeam] ?? {}).filter((d) => d < today).length : 3 + (r() < 0.4 ? 1 : 0) - (r() < 0.3 ? 1 : 0);
      if (w === week && p.status === "OUT") return;
      home.stats.forEach((s, k) => {
        const avg = Number((p as unknown as Record<string, number>)[s] ?? 0) || 0;
        if (games) sum[k] += Math.max(0, games * avg * (1 + gaussFrom(r) * (home.variance[k] / Math.sqrt(games))));
      });
    });
    // Makes follow from the attempts: the roster's own percentage, give or take a little.
    const at = (s: string) => home.stats.indexOf(s);
    for (const [m, a] of [["FGM", "FGA"], ["FTM", "FTA"], ["3PM", "3PA"]]) {
      const own = (k: string) => rosters.get(id)!.reduce((x, p) => x + (Number((p as unknown as Record<string, number>)[k]) || 0), 0);
      const n = Math.max(1, sum[at(a)]);
      const pct = own(m) / Math.max(0.1, own(a));
      sum[at(m)] = n * Math.min(0.99, Math.max(0, pct + gaussFrom(r) * Math.sqrt((pct * (1 - pct)) / n)));
    }
    return sum.map(Math.round);
  };
  const pairs = new Map<number, Pair[]>();
  const results: VisitorLeague["results"] = new Map();
  const regular = Math.min(REGULAR, weeks[weeks.length - 1]);
  for (let w = 1; w <= regular; w++) pairs.set(w, roundRobin(w, ids));
  for (let w = 1; w <= Math.min(week, regular); w++) {
    const side = (id: number): VisitorSide => ({ id, total: total(id, w) });
    results.set(w, pairs.get(w)!.map(([h, a]) => [side(h), side(a)]));
  }
  const after = weeks.filter((w) => w > regular);
  const rounds = Math.ceil(Math.log2(Math.max(2, format.playoffTeams ?? 4)));
  const len = Math.max(1, Math.floor(after.length / rounds));
  return {
    format,
    week,
    over: home.seasonOver || week > regular,
    regularWeeks: regular,
    playoffWeeks: Array.from({ length: rounds }, (_, i) => after.slice(i * len, (i + 1) * len)).filter((r) => r.length),
    spans: calendar,
    pairs,
    results,
    statTotals: true,
    teams: TEAMS.map(([name, abbrev], i) => ({ id: i + 1, name, abbrev, manager: "", players: seat(rosters.get(i + 1)!) })),
  };
}
