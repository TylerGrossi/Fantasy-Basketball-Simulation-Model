"use client";

import type { LeagueData } from "@/lib/league";
import { categoryProbabilities, type Moments } from "@/lib/probability";

/**
 * CATEGORY ANSWER (owner, 2026-12-20): your chance of winning each category before and
 * after a scenario (a Streamers move, a planner plan), biggest change first. Categories
 * that move by less than half a point collapse into one line, so the table only holds
 * what the scenario actually changes. Shared by Streamers and the Week Planner so both
 * read the same way.
 */
export default function CategoryImpact({
  league,
  before,
  after,
  opp,
  beforeLabel = "Now",
  afterLabel = "After",
  focus,
}: {
  league: LeagueData;
  before: Moments;
  after: Moments;
  opp: Moments;
  beforeLabel?: string;
  afterLabel?: string;
  /** Categories the owner said he needs: always listed, marked, and listed first. */
  focus?: string[];
}) {
  const pBefore = categoryProbabilities(league, before, opp);
  const pAfter = categoryProbabilities(league, after, opp);
  const need = new Set(focus ?? []);
  const rows = league.categories
    .map((c, i) => ({ c, b: pBefore[i], a: pAfter[i], d: pAfter[i] - pBefore[i] }))
    .sort((x, y) => Number(need.has(y.c)) - Number(need.has(x.c)) || Math.abs(y.d) - Math.abs(x.d));
  const shown = rows.filter((r) => need.has(r.c) || Math.abs(r.d) >= 0.005);
  const still = rows.filter((r) => !shown.includes(r)).map((r) => r.c);
  const pct = (p: number) => `${(p * 100).toFixed(0)}%`;
  const chg = (d: number) => {
    const v = Math.abs(d * 100);
    if (v < 0.05) return "±0.0";
    return `${d > 0 ? "+" : "−"}${v.toFixed(1)}`;
  };
  const tally = (ps: number[]) => ps.filter((p) => p >= 0.5).length;

  return (
    <div className="ci">
      <div className="ci-head">
        <span className="eyebrow">Category win chance</span>
        <span className="ci-tally mono">
          Favored in {tally(pBefore)} → {tally(pAfter)} of {league.categories.length}
        </span>
      </div>
      {shown.length > 0 ? (
        <table className="ci-table">
          <thead>
            <tr>
              <th>Cat</th>
              <th className="num">{beforeLabel}</th>
              <th className="num">{afterLabel}</th>
              <th className="num">Change, pts</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.c} className={need.has(r.c) ? "ci-need" : undefined}>
                <td className="ci-cat">{r.c}</td>
                <td className="num mono">{pct(r.b)}</td>
                <td className="num mono">{pct(r.a)}</td>
                <td className={`num mono ${r.d >= 0.005 ? "ci-up" : r.d <= -0.005 ? "ci-down" : "ci-flat"}`}>
                  {chg(r.d)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="caption ci-still">No category moves by half a point or more.</p>
      )}
      {still.length > 0 && shown.length > 0 && (
        <p className="ci-still">No change: {still.join(", ")}</p>
      )}
    </div>
  );
}
