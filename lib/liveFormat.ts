/**
 * The live ESPN feed under a picked format. ESPN reports the raw box totals whatever the
 * scoring is, so a category format needs nothing and a points format needs fantasy points
 * added to every vector. A Sleeper league has no ESPN feed: the pages are rendered with
 * Sleeper's current scores and refresh themselves (components/LeagueRefresh.tsx). The sample
 * league has none either, because nobody is playing it.
 */

import { liveSeed } from "./liveMatchup";
import { fantasyPoints, FPTS, hasLiveFeed } from "./format";
import { totalWithPoints, withPoints } from "./formatLeague";
import type { LeagueData } from "./league";

/** An /api/live body with fantasy points on every vector. Unchanged for category formats. */
export function formatLiveBody(league: LeagueData, body: any): any {
  if (league.format?.kind !== "points" || !Array.isArray(body?.you)) return body;
  const w = league.format.weights ?? {};
  const raw = league.stats.filter((s) => s !== FPTS);
  const r = league.format.replacement ?? { off: 0, def: 0, other: 0 };
  // A visitor's points league comes with ESPN's own score, bonuses and all.
  const total = (v: number[], real?: number) => {
    const out = totalWithPoints(league, v);
    return real == null ? out : [...out.slice(0, -1), real];
  };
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
    you: total(body.you, body.youPoints),
    opp: total(body.opp, body.oppPoints),
    youLines: lines(body.youLines),
    oppLines: lines(body.oppLines),
    games: (body.games ?? []).map((g: any) => ({ ...g, home: total(g.home, g.homePoints), away: total(g.away, g.awayPoints) })),
    youToday: today(body.youToday),
    oppToday: today(body.oppToday),
    youAdded: added(body.youAdded),
    oppAdded: added(body.oppAdded),
  };
}

/** The live totals a page is rendered with (see liveSeed), in the league's own scoring. */
export async function seedFor(league: LeagueData, period: number, teamId: number): Promise<any | null> {
  if (!hasLiveFeed(league.format)) return null;
  const body = await liveSeed(period, teamId, league.format?.leagueId ? league : undefined);
  return body ? formatLiveBody(league, body) : null;
}
