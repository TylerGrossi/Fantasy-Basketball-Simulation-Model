/**
 * A roto league's own numbers (lib/format.ts): standings points by category, how the
 * order has moved week by week, and where the season is likely to finish.
 *
 * The finish is simulated from the season engine's own team-weeks (`teamWeekMoments`):
 * totals so far, plus every remaining week's projected line and spread, plus the same
 * once-a-season team shift the head-to-head odds use. Every category is then ranked.
 */

import { categoryValue, sideMoments, type LeagueData } from "./league";
import { RATIO_PAIRS, ratioMoments, shotCorrelation, type Moments, type StatVector } from "./probability";
import { DEFAULT_TEAM_SIGMA, gaussFrom, rng, teamWeekMoments } from "./seasonOdds";

export interface RotoTeam {
  id: number;
  points: number;
  byCat: Record<string, number>;
  /** Standings place after each finished week. */
  rankHistory: number[];
  /** Expected final points, and the chance of finishing first; null once the season is over. */
  projected: number | null;
  first: number | null;
}

/** Points per category for a set of values: last place 1, ties shared. */
const award = (xs: number[], low: boolean): number[] =>
  xs.map((x, i) => xs.reduce((p, y, j) => (j === i ? p : p + (x === y ? 0.5 : (low ? x < y : x > y) ? 1 : 0)), 1));

export function rotoTable(league: LeagueData): { weeks: number[]; teams: RotoTeam[] } {
  const ids = league.teams.map((t) => t.id);
  const at = new Map(ids.map((id, i) => [id, i]));
  const cats = league.categories;
  const low = cats.map((c) => league.lowerIsBetter.includes(c));
  const totals: StatVector[] = ids.map(() => league.stats.map(() => 0));
  // No such team: the empty side an odd team is paired with (lib/visitorLeague.ts).
  const add = (id: number, v: StatVector) => at.has(id) && v.forEach((x, k) => (totals[at.get(id)!][k] += x));
  const table = () => cats.map((c, k) => award(totals.map((v) => categoryValue(league.stats, v, c)), low[k]));
  const sum = (t: number[][], i: number) => t.reduce((a, row) => a + row[i], 0);

  const weeks: number[] = [];
  const history: number[][] = ids.map(() => []);
  const done = [...(league.periodResults ?? [])]
    .filter((p) => league.seasonOver || p.period < league.leaguePeriod)
    .sort((a, b) => a.period - b.period);
  for (const p of done) {
    for (const g of p.games) {
      add(g.homeId, g.home);
      add(g.awayId, g.away);
    }
    const t = table();
    const pts = ids.map((_, i) => sum(t, i));
    weeks.push(p.period);
    pts.forEach((x, i) => history[i].push(1 + pts.filter((y) => y > x).length));
  }
  const now = table();
  const finish = league.seasonOver ? null : simulate(league, totals);
  const teams = ids.map((id, i) => ({
    id,
    points: sum(now, i),
    byCat: Object.fromEntries(cats.map((c, k) => [c, now[k][i]])),
    rankHistory: history[i],
    projected: finish ? finish.points[i] : null,
    first: finish ? finish.first[i] : null,
  }));
  return { weeks, teams: teams.sort((a, b) => b.points - a.points) };
}

const SIMS = 3000;

function simulate(league: LeagueData, totals: StatVector[]) {
  const inputs = league.seasonData.seasonInputs;
  if (!inputs) return null;
  const n = totals.length;
  const cats = league.categories;
  const later = [...inputs.schedule.map((w) => w.period), ...inputs.playoffWeeks.flat()].filter((w) => w > league.leaguePeriod);
  const sideOf = (id: number) => league.matchups.flatMap((m) => (m.homeId === id ? [m.home] : m.awayId === id ? [m.away] : []))[0];
  const sigma = league.teamSigma ?? DEFAULT_TEAM_SIGMA;

  // Each team's season line by category: its mean, its spread, and one team-shift unit.
  const rows = league.teams.map((t, i) => {
    const m: Moments = { mu: [...totals[i]], var: totals[i].map(() => 0) };
    const plus = (x: Moments) => x.mu.forEach((v, k) => ((m.mu[k] += v), (m.var[k] += x.var[k])));
    const side = sideOf(t.id);
    if (side) plus(sideMoments(side, side.current));
    const players = inputs.teams.find((x) => x.id === t.id)?.players ?? [];
    for (const w of later) plus(teamWeekMoments(league, inputs, players, [w]).moments);
    const weeks = later.length + 1;
    return cats.map((c) => {
      const pair = RATIO_PAIRS[c];
      const [mean, sd] = pair
        ? ratioMoments(m, league.stats.indexOf(pair[0]), league.stats.indexOf(pair[1]), shotCorrelation(league, c))
        : [m.mu[league.stats.indexOf(c)], Math.sqrt(m.var[league.stats.indexOf(c)])];
      // The weekly shift is `sigma` margins in every week left, so it grows with the weeks
      // while the week-to-week noise grows with their root.
      return { mean, sd, shift: sigma * Math.SQRT2 * sd * Math.sqrt(weeks) };
    });
  });
  const low = cats.map((c) => league.lowerIsBetter.includes(c));
  const points = new Array(n).fill(0);
  const first = new Array(n).fill(0);
  const x = new Array(n).fill(0);
  for (let s = 0; s < SIMS; s++) {
    const r = rng(s * 7919 + 17);
    const shift = rows.map(() => gaussFrom(r));
    const pts = new Array(n).fill(0);
    cats.forEach((_, k) => {
      for (let i = 0; i < n; i++) {
        const c = rows[i][k];
        x[i] = c.mean + gaussFrom(r) * c.sd + (low[k] ? -1 : 1) * shift[i] * c.shift;
      }
      award(x, low[k]).forEach((p, i) => (pts[i] += p));
    });
    const top = Math.max(...pts);
    const winners = pts.filter((p) => p === top).length;
    pts.forEach((p, i) => {
      points[i] += p / SIMS;
      if (p === top) first[i] += 1 / winners / SIMS;
    });
  }
  return { points, first };
}
