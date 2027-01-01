/**
 * The live ESPN feed under a picked format. ESPN reports the raw box totals whatever the
 * scoring is, so a category format needs nothing and a points format needs fantasy points
 * added to every vector. A Sleeper league has no ESPN feed: the pages are rendered with
 * Sleeper's current scores and refresh themselves (components/LeagueRefresh.tsx).
 */

import { liveSeed } from "./liveMatchup";
import { fantasyPoints, FPTS } from "./format";
import { totalWithPoints, withPoints } from "./formatLeague";
import type { LeagueData } from "./league";

/** An /api/live body with fantasy points on every vector. Unchanged for category formats. */
export function formatLiveBody(league: LeagueData, body: any): any {
  if (league.format?.kind !== "points" || !Array.isArray(body?.you)) return body;
  const w = league.format.weights ?? {};
  const raw = league.stats.filter((s) => s !== FPTS);
  const r = league.format.replacement ?? { off: 0, def: 0, other: 0 };
  const total = (v: number[]) => totalWithPoints(league, v);
  const line = (v: number[]) => Object.fromEntries(raw.map((s, i) => [s, v[i] ?? 0]));
  const lines = (rows: any) => (Array.isArray(rows) ? rows.map((x) => (x.v ? { ...x, v: total(x.v) } : x)) : rows);
  const today = (rows: any) =>
    Array.isArray(rows) ? rows.map((x) => (x.v ? { ...x, v: [...x.v, fantasyPoints(w, line(x.v), true)] } : x)) : rows;
  const added = (rows: any) =>
    Array.isArray(rows)
      ? rows.map((x) => {
          const avg = withPoints(league, x.avg);
          return { ...x, avg, value: avg[avg.length - 1] - r.off - r.def - r.other };
        })
      : rows;
  return {
    ...body,
    stats: league.stats,
    you: total(body.you),
    opp: total(body.opp),
    youLines: lines(body.youLines),
    oppLines: lines(body.oppLines),
    games: (body.games ?? []).map((g: any) => ({ ...g, home: total(g.home), away: total(g.away) })),
    youToday: today(body.youToday),
    oppToday: today(body.oppToday),
    youAdded: added(body.youAdded),
    oppAdded: added(body.oppAdded),
  };
}

/** The live totals a page is rendered with (see liveSeed), in the league's own scoring. */
export async function seedFor(league: LeagueData, period: number, teamId: number): Promise<any | null> {
  if (league.format?.platform === "sleeper") return null;
  const body = await liveSeed(period, teamId);
  return body ? formatLiveBody(league, body) : null;
}
