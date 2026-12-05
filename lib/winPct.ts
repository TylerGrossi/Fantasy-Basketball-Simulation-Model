/**
 * Display text for a win probability (0-1) that is still a forecast.
 *
 * A model reading that rounds to 100.0% or 0.0% while games remain claims a certainty
 * nothing has earned yet (owner, 2026-12-05: "don't show 100 when the matchup is not
 * over"). Those show as ">99.9%" and "<0.1%" instead. Only a finished week, which the
 * Recap shows as a result rather than a probability, gets to say 100.
 */
export function formatWinPct(win: number): string {
  const pct = win * 100;
  if (pct >= 99.95) return ">99.9%";
  if (pct < 0.05) return "<0.1%";
  return `${pct.toFixed(1)}%`;
}
