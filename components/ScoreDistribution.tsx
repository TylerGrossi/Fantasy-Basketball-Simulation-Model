/**
 * Distribution of likely final category scores.
 *
 * This is the EXACT Poisson-binomial distribution, not a histogram of simulated
 * outcomes — so there is no sampling noise in it. Ties are absent by construction:
 * two continuous projections are equal with probability zero, so every outcome is
 * k-(n-k).
 */

import { normalCdf } from "@/lib/probability";

interface Props {
  /** dist[k] = P(exactly k categories won). */
  distribution: number[];
  /** Total scored categories. */
  total: number;
  /** How many columns to show, centred on the most likely outcomes. */
  show?: number;
}

const PLOT_H = 190;
/** Room above the tallest bar for its percentage. */
const LABEL_H = 18;
/** Smallest probability that still rounds to 0.1% in the label. */
const MIN_SHOWN = 0.0005;

export default function ScoreDistribution({ distribution, total, show = 10 }: Props) {
  // Drop outcomes that would print as 0.0% (owner, 2026-11-01): a row of empty bars
  // reads as noise, so only the outcomes still in play are shown.
  const all = distribution
    .map((p, k) => ({ k, p }))
    .filter(({ p }) => p >= MIN_SHOWN);
  // Keep the `show` most likely, then order them left-to-right by score so the shape
  // reads as a distribution rather than a ranking.
  const top = [...all]
    .sort((a, b) => b.p - a.p)
    .slice(0, show)
    .sort((a, b) => a.k - b.k);
  const peak = Math.max(...top.map((o) => o.p)) || 1;

  return (
    <div className="dist">
      <div className="dist-plot">
        {top.map(({ k, p }) => {
          const lost = total - k;
          const color =
            k > lost ? "var(--good)" : k < lost ? "var(--bad)" : "var(--ink-3)";
          return (
            <div className="dist-col" key={k}>
              {/* The label rides on the bar (owner, 2026-10-21): it sits directly on top
                  of it and moves with its height, rather than in a fixed row above the
                  plot. The slot is taller than the tallest bar by the label's height. */}
              <div className="dist-slot" style={{ height: PLOT_H + LABEL_H }}>
                <div className="dist-pct">{(p * 100).toFixed(1)}%</div>
                <div
                  className="dist-bar"
                  style={{
                    /*
                     * Rounded, and with an explicit unit, because a bare float here is a
                     * HYDRATION MISMATCH. React serialises a unitless number to px at
                     * limited precision on the server ("3.8469px") while the client keeps
                     * the full double (3.8468979199764077), so the two disagree and React
                     * refuses to patch it. Invisible while the season was over — every
                     * probability was 0 or 1, so every bar was flat at the 2px floor — and
                     * it surfaced the moment a real distribution was rendered.
                     */
                    height: `${Math.max(2, (p / peak) * PLOT_H).toFixed(2)}px`,
                    background: color,
                  }}
                  title={`${k}-${lost}: ${(p * 100).toFixed(1)}%`}
                />
              </div>
              <div className="dist-label">
                {k}-{lost}
              </div>
            </div>
          );
        })}
      </div>
      <div className="dist-axis eyebrow">score outcome (you – opponent)</div>
    </div>
  );
}

/** A points league's version: the final margin, in even steps, from the two projections. */
export function MarginDistribution({ mean, sd }: { mean: number; sd: number }) {
  if (!(sd > 0)) return <p className="caption">Every score is in.</p>;
  const raw = (5 * sd) / 9;
  const unit = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= raw) ?? raw;
  const cols: Array<{ from: number; p: number }> = [];
  for (let k = Math.floor((mean - 2.6 * sd) / step); k * step < mean + 2.6 * sd; k++) {
    const p = normalCdf(((k + 1) * step - mean) / sd) - normalCdf((k * step - mean) / sd);
    if (p >= 0.005) cols.push({ from: k * step, p });
  }
  const peak = Math.max(...cols.map((c) => c.p));
  const n = (v: number) => `${v > 0 ? "+" : ""}${Number(v.toFixed(1))}`;
  return (
    <div className="dist">
      <div className="dist-plot">
        {cols.map(({ from, p }) => (
          <div className="dist-col" key={from}>
            <div className="dist-slot" style={{ height: PLOT_H + LABEL_H }}>
              <div className="dist-pct">{(p * 100).toFixed(1)}%</div>
              <div
                className="dist-bar"
                style={{
                  height: `${Math.max(2, (p / peak) * PLOT_H).toFixed(2)}px`,
                  background: from >= 0 ? "var(--good)" : "var(--bad)",
                }}
                title={`${n(from)} to ${n(from + step)}: ${(p * 100).toFixed(1)}%`}
              />
            </div>
            <div className="dist-label">{n(from + step / 2)}</div>
          </div>
        ))}
      </div>
      <div className="dist-axis eyebrow">final margin (you – opponent)</div>
    </div>
  );
}
