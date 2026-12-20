import type { LeagueData } from "@/lib/league";
import { categoryProbabilities, type Moments } from "@/lib/probability";

/**
 * One line on what a move or a plan does by category (owner, 2026-12-20 rework): the
 * categories whose win chance moves by a point or more, biggest first, in points.
 *   Helps BLK +21, STL +15 · Hurts 3P% −1
 * Shared by Streamers and the Week Planner so both say it the same way.
 */
export default function HelpsHurts({
  league,
  before,
  after,
  opp,
}: {
  league: LeagueData;
  before: Moments;
  after: Moments;
  opp: Moments;
}) {
  const b = categoryProbabilities(league, before, opp);
  const a = categoryProbabilities(league, after, opp);
  const moves = league.categories
    .map((c, i) => ({ c, d: (a[i] - b[i]) * 100 }))
    .filter((x) => Math.abs(x.d) >= 1)
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
  const helps = moves.filter((x) => x.d > 0).slice(0, 5);
  const hurts = moves.filter((x) => x.d < 0).slice(0, 4);
  const fmt = (x: { c: string; d: number }) =>
    `${x.c} ${x.d > 0 ? "+" : "−"}${Math.abs(x.d).toFixed(0)}`;
  if (!helps.length && !hurts.length) {
    return <p className="hh">No category moves by a point or more.</p>;
  }
  return (
    <p className="hh" title="Change in your chance of winning each category, in percentage points">
      {helps.length > 0 && (
        <>
          <span className="hh-l">Helps</span> <span className="hh-up mono">{helps.map(fmt).join(", ")}</span>
        </>
      )}
      {helps.length > 0 && hurts.length > 0 && <span className="hh-sep"> · </span>}
      {hurts.length > 0 && (
        <>
          <span className="hh-l">Hurts</span> <span className="hh-down mono">{hurts.map(fmt).join(", ")}</span>
        </>
      )}
    </p>
  );
}
