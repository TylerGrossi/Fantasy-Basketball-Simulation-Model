/**
 * The season-wide tables for a league in ANY format: standings, all-play power rankings,
 * schedules. The site's own league gets these from the daily export (engine/season.py);
 * a picked format cannot, so this is the same arithmetic over the same weekly totals, with
 * the week scored the way the format scores it. Checked against the export: run on the
 * site's own format it reproduces the exported standings, rankings and results.
 */

import { categoryRecord, categoryValue, scoreboardRows, scoreText, weekRecord } from "./league";
import type { LeagueData, PeriodResult, PowerRankingRow, ScheduleRow, StandingRow } from "./league";
import { RATIO_PAIRS, type StatVector } from "./probability";
import { FPTS } from "./format";

type Rec = [number, number, number];
const pct = ([w, l, t]: Rec) => (w + l + t ? (w + t / 2) / (w + l + t) : 0);
const add = (a: Rec, b: { win: number; loss: number; tie: number }) => {
  a[0] += b.win;
  a[1] += b.loss;
  a[2] += b.tie;
};

export interface SeasonTables {
  record: Map<number, Rec>;
  allPlay: Map<number, Rec>;
  totals: Map<number, StatVector>;
  against: Map<number, StatVector>;
  power: { weeks: number[]; teams: PowerRankingRow[] };
  roto: Map<number, number>;
}

/** Every finished regular-season week scored in `league`'s format. */
export function seasonTables(league: LeagueData, results: PeriodResult[]): SeasonTables {
  const ids = league.teams.map((t) => t.id);
  const zero = () => new Map<number, Rec>(ids.map((i) => [i, [0, 0, 0]]));
  const vec = () => new Map<number, StatVector>(ids.map((i) => [i, league.stats.map(() => 0)]));
  const record = zero();
  const allPlay = zero();
  const totals = vec();
  const against = vec();
  const weekly = new Map<number, number[]>(ids.map((i) => [i, []]));
  const opps = new Map<number, number[]>(ids.map((i) => [i, []]));
  const hist = new Map<number, number[]>(ids.map((i) => [i, []]));
  const weeks: number[] = [];
  const last = league.regularSeasonWeeks ?? 19;
  const done = [...results].filter((p) => p.period <= last).sort((a, b) => a.period - b.period);
  for (const p of done) {
    const lines = new Map<number, StatVector>();
    for (const g of p.games) {
      lines.set(g.homeId, g.home);
      lines.set(g.awayId, g.away);
      const h = record.get(g.homeId);
      const a = record.get(g.awayId);
      if (h && !a) g.home.forEach((x, i) => (totals.get(g.homeId)![i] += x));
      if (!h || !a) continue;
      const r = weekRecord(league, scoreboardRows(league, g.home, g.away));
      add(h, r);
      add(a, { win: r.loss, loss: r.win, tie: r.tie });
      opps.get(g.homeId)!.push(g.awayId);
      opps.get(g.awayId)!.push(g.homeId);
      g.home.forEach((x, i) => ((totals.get(g.homeId)![i] += x), (against.get(g.awayId)![i] += x)));
      g.away.forEach((x, i) => ((totals.get(g.awayId)![i] += x), (against.get(g.homeId)![i] += x)));
    }
    if (lines.size < Math.max(4, Math.floor(ids.length / 2))) continue;
    for (const [id, mine] of lines) {
      const wk: Rec = [0, 0, 0];
      for (const [other, theirs] of lines) {
        if (other !== id) add(wk, weekRecord(league, scoreboardRows(league, mine, theirs)));
      }
      allPlay.get(id)?.forEach((_, i, r) => (r[i] += wk[i]));
      weekly.get(id)?.push(pct(wk));
    }
    // Stable on ties, in the week's own order, as the export's sort is.
    const order = [...lines.keys()].filter((i) => allPlay.has(i)).sort((a, b) => pct(allPlay.get(b)!) - pct(allPlay.get(a)!));
    ids.forEach((i) => {
      const at = order.indexOf(i);
      const h = hist.get(i)!;
      h.push(at >= 0 ? at + 1 : (h[h.length - 1] ?? ids.length));
    });
    weeks.push(p.period);
  }
  const names = new Map(league.teams.map((t) => [t.id, t.name]));
  const teams = ids.map((id): PowerRankingRow => {
    const h = hist.get(id)!;
    const cur = h[h.length - 1] ?? 0;
    const prev = h.length > 1 ? h[h.length - 2] : cur;
    const power = pct(allPlay.get(id)!);
    const lastWeeks = weekly.get(id)!.slice(-3);
    const recent = lastWeeks.length ? lastWeeks.reduce((a, b) => a + b, 0) / lastWeeks.length : power;
    const faced = opps.get(id)!;
    return {
      teamId: id,
      teamName: names.get(id) ?? "",
      rank: cur,
      prevRank: prev,
      delta: cur ? prev - cur : 0,
      powerPct: power,
      recentPct: recent,
      form: recent - power > 0.05 ? "Hot" : recent - power < -0.05 ? "Cold" : "Steady",
      sos: faced.length ? faced.reduce((a, o) => a + pct(allPlay.get(o) ?? [0, 0, 0]), 0) / faced.length : 0,
      record: allPlay.get(id)!,
      rankHistory: h,
    };
  });
  teams.sort((a, b) => (a.rank || 999) - (b.rank || 999));
  return { record, allPlay, totals, against, power: { weeks, teams }, roto: rotoPoints(league, totals) };
}

/** Season-long roto: last place in a category earns 1 point, first earns one per team. Ties share. */
export function rotoPoints(league: LeagueData, totals: Map<number, StatVector>): Map<number, number> {
  const out = new Map<number, number>([...totals.keys()].map((i) => [i, 0]));
  for (const cat of league.categories) {
    const low = league.lowerIsBetter.includes(cat) ? -1 : 1;
    const v = [...totals].map(([id, t]) => ({ id, x: low * categoryValue(league.stats, t, cat) }));
    for (const a of v) {
      let pts = 1;
      for (const b of v) if (b.id !== a.id) pts += a.x > b.x ? 1 : a.x === b.x ? 0.5 : 0;
      out.set(a.id, out.get(a.id)! + pts);
    }
  }
  return out;
}

/** Team ids in standings order. */
export function standingsOrder(league: LeagueData, t: SeasonTables): number[] {
  const roto = league.format?.kind === "roto";
  const f = league.stats.indexOf(FPTS);
  return [...t.record.keys()].sort((a, b) => {
    if (roto) return t.roto.get(b)! - t.roto.get(a)!;
    const d = pct(t.record.get(b)!) - pct(t.record.get(a)!);
    // Points leagues break ties on points scored, category leagues on all-play.
    return d || (f >= 0 ? t.totals.get(b)![f] - t.totals.get(a)![f] : pct(t.allPlay.get(b)!) - pct(t.allPlay.get(a)!));
  });
}

/** Standings rows; `extra` carries what only the source league knows (moves, games missed). */
export function standingRows(league: LeagueData, t: SeasonTables, extra: Map<number, Partial<StandingRow>>): StandingRow[] {
  const names = new Map(league.teams.map((x) => [x.id, x.name]));
  const f = league.stats.indexOf(FPTS);
  return standingsOrder(league, t).map((id, i) => {
    const [wins, losses, ties] = t.record.get(id)!;
    const [aw, al, at] = t.allPlay.get(id)!;
    const winPct = pct([wins, losses, ties]);
    const allPlayPct = pct([aw, al, at]);
    const tot = t.totals.get(id)!;
    const cats: Record<string, number> = Object.fromEntries(league.stats.map((s, k) => [s, tot[k]]));
    for (const r of Object.keys(RATIO_PAIRS)) cats[r] = categoryValue(league.stats, tot, r);
    return {
      ...extra.get(id),
      teamId: id,
      teamName: names.get(id) ?? "",
      standing: i + 1,
      finalStanding: 0,
      wins,
      losses,
      ties,
      winPct,
      allPlayWins: aw,
      allPlayLosses: al,
      allPlayTies: at,
      allPlayPct,
      luck: (winPct - allPlayPct) * 100,
      ...(f >= 0 ? { pointsFor: tot[f], pointsAgainst: t.against.get(id)![f] } : {}),
      ...(league.format?.kind === "roto" ? { rotoPoints: t.roto.get(id)! } : {}),
      catTotals: cats,
    };
  });
}

/** Chance of beating an opponent from the two records alone (the export's fallback). */
const log5 = (a: number, b: number) => (a + b - 2 * a * b > 0 ? (a - a * b) / (a + b - 2 * a * b) : 0.5);

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (iso: string) => `${MONTH[Number(iso.slice(5, 7)) - 1]} ${iso.slice(8, 10)}`;

/** Every team's schedule: results for finished weeks, a record-based chance for the rest. */
export function scheduleRows(
  league: LeagueData,
  t: SeasonTables,
  weeks: Array<{ period: number; label: string; dates?: [string, string]; pairs: Array<[number, number]> }>,
  results: PeriodResult[],
  managers: Map<number, string>
): Record<string, ScheduleRow[]> {
  const names = new Map(league.teams.map((x) => [x.id, x.name]));
  const played = new Map(results.map((p) => [p.period, p]));
  const recText = (id: number) => (t.record.get(id) ?? [0, 0, 0]).join("-");
  const rate = (id: number) => {
    const r = t.record.get(id) ?? [0, 0, 0];
    return r[0] + r[1] + r[2] ? pct(r) : 0.5;
  };
  const out: Record<string, ScheduleRow[]> = Object.fromEntries(league.teams.map((x) => [String(x.id), []]));
  for (const w of weeks) {
    const dates = w.dates ? ` (${md(w.dates[0])} - ${md(w.dates[1])})` : "";
    for (const [h, a] of w.pairs) {
      for (const [me, opp, home] of [[h, a, true], [a, h, false]] as const) {
        const g = played.get(w.period)?.games.find((x) => x.homeId === me || x.awayId === me);
        const mine = g ? (g.homeId === me ? g.home : g.away) : null;
        const theirs = g ? (g.homeId === me ? g.away : g.home) : null;
        const r = mine && theirs ? categoryRecord(scoreboardRows(league, mine, theirs)) : null;
        out[String(me)]?.push({
          period: w.period,
          matchup: `${w.label}${dates}`,
          result: r ? (r.win > r.loss ? "W" : r.win < r.loss ? "L" : "T") : "",
          score: mine && theirs ? scoreText(league, mine, theirs) : "",
          winPct: r ? "" : `${(log5(rate(me), rate(opp)) * 100).toFixed(0)}%`,
          opponent: `${home ? "" : "@ "}${names.get(opp) ?? ""} (${recText(opp)})`,
          manager: managers.get(opp) ?? "",
        });
      }
    }
  }
  return out;
}
