"use client";

import type { PoolPlayer } from "@/lib/league";
import { useFormat } from "@/lib/formatContext";
import { shownValue } from "@/lib/format";
import { usePlayerGames } from "@/lib/playerGames";

/**
 * Points leagues, in place of Category Shape: how his nights spread out. One bar per
 * five fantasy points, with his bad, typical and big nights named.
 */
const STEP = 5;

export default function GameSpread({ playerId, pool, season }: { playerId: number | null; pool: PoolPlayer[]; season?: number }) {
  const format = useFormat();
  const { games, loading } = usePlayerGames(playerId, pool, season);
  const xs = games.map((g) => shownValue(format, g.value)).sort((a, b) => a - b);
  const at = (q: number) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))];
  const lo = Math.floor(Math.min(0, xs[0] ?? 0) / STEP);
  const hi = Math.max(lo + 1, Math.floor((xs[xs.length - 1] ?? 0) / STEP) + 1);
  const bins = Array.from({ length: hi - lo }, (_, i) => xs.filter((x) => Math.floor(x / STEP) === lo + i).length);
  const top = Math.max(1, ...bins);
  return (
    <section className="pd-sheet">
      <div className="pd-sheet-h">
        <h2>Game Scores</h2>
      </div>
      {loading && <p className="pd-sheet-note">Loading…</p>}
      {!loading && xs.length < 5 && <p className="pd-sheet-note">Not enough games to show a spread.</p>}
      {xs.length >= 5 && (
        <>
          <div className="gs-bars" role="img" aria-label={`Bad night ${at(0.1).toFixed(0)}, typical ${at(0.5).toFixed(0)}, big night ${at(0.9).toFixed(0)} fantasy points`}>
            {bins.map((n, i) => {
              const from = (lo + i) * STEP;
              return (
                <div className="gs-col" key={from} title={`${from} to ${from + STEP}: ${n} ${n === 1 ? "game" : "games"}`}>
                  <span className="gs-bar" style={{ height: `${(n / top) * 100}%` }} />
                  <span className="gs-x mono">{(lo + i) % 2 === 0 ? from : ""}</span>
                </div>
              );
            })}
          </div>
          <div className="gs-key">
            {([["Bad night", 0.1], ["Typical", 0.5], ["Big night", 0.9]] as const).map(([k, q]) => (
              <span key={k}>{k} <b className="mono">{at(q).toFixed(0)}</b></span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
