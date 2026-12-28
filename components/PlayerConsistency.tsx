"use client";

import { valueText } from "@/lib/format";
import { useFormat } from "@/lib/formatContext";
import { useMemo } from "react";
import type { PoolPlayer } from "@/lib/league";
import { consistency, usePlayerGames, type PlayerGame } from "@/lib/playerGames";

/**
 * How RELIABLE a player was, and his best and worst nights.
 *
 * Two players averaging the same value are not the same asset. One who alternates 30-point
 * games with 4-point games wins you a category some weeks and loses it others; one who
 * posts the same line every night is a floor you can build a roster around. The season
 * average — the only thing the card above shows — is identical for both.
 *
 * Every figure here is the per-game value from `usePlayerGames`, scored on the same
 * scale as everything else on the page, so "his median night was +2.1" is directly
 * comparable to the Total Value bar.
 */

const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** How many games each extremes list shows. */
const EXTREMES = 5;

export default function PlayerConsistency({
  playerId,
  pool,
  season,
}: {
  playerId: number | null;
  pool: PoolPlayer[];
  /** The season the card is set to (ESPN year); ESPN's default when omitted. */
  season?: number;
}) {
  const format = useFormat();
  const { games, loading } = usePlayerGames(playerId, pool, season);

  /*
   * The maths lives in lib/espnLive.ts, not here.
   *
   * The Agent quotes these same four numbers, and a panel that computed its own copy
   * would eventually disagree with what the assistant says about the same player —
   * which is worse than either one being slightly off.
   *
   * "Above own avg" is deliberately measured against HIS average, not the league's: a
   * player can beat his own average most nights and still have a middling season, which
   * is exactly the signature of a steady floor with a few disasters. Against the league
   * it would just restate his value.
   */
  const stats = useMemo(() => consistency(games), [games]);

  const ranked = useMemo(() => [...games].sort((a, b) => b.value - a.value), [games]);

  if (!playerId) return null;

  return (
    <section className="pd-sheet">
      <div className="pd-sheet-h">
        <h2>Consistency</h2>
      </div>

      {loading && <p className="pd-sheet-note">Loading…</p>}
      {!loading && !stats && (
        <p className="pd-sheet-note">Not enough games to measure a spread.</p>
      )}

      {stats && (
        <>
          <div className="pd-con-metrics">
            <Metric
              label="Median night"
              value={valueText(format, stats.median, 1)}
            />
            <Metric
              label="Spread"
              value={`± ${stats.sd.toFixed(1)}`}
            />
            <Metric
              label="Above own avg"
              value={`${Math.round(stats.aboveOwn * 100)}%`}
            />
            <Metric
              label="Above pool avg"
              value={`${Math.round(stats.abovePool * 100)}%`}
            />
          </div>

          <div className="pd-split-cols">
            <Extremes title="Best games" rows={ranked.slice(0, EXTREMES)} />
            <Extremes title="Worst games" rows={ranked.slice(-EXTREMES).reverse()} />
          </div>
        </>
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="pd-con-metric">
      <div className="pd-con-l">{label}</div>
      <div className="pd-con-v">{value}</div>
    </div>
  );
}

function Extremes({ title, rows }: { title: string; rows: PlayerGame[] }) {
  const format = useFormat();
  if (!rows.length) return null;
  return (
    <div className="pd-split-block">
      <h3 className="pd-split-h">{title}</h3>
      <div className="table-scroll">
        <table className="sheet sheet-tight">
          <thead>
            <tr>
              <th>Date</th>
              <th>Opp</th>
              <th className="num">PTS</th>
              <th className="num">REB</th>
              <th className="num">AST</th>
              <th className="num">{format?.kind === "points" ? "FPTS" : "Val"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => {
              const c = (k: string) => Number(g.line[k] ?? 0).toFixed(0);
              return (
                <tr key={g.id}>
                  <td>{DATE_FMT.format(new Date(g.date))}</td>
                  <td>
                    {g.home ? "vs " : "@ "}
                    {g.opp}
                  </td>
                  <td className="num">{c("PTS")}</td>
                  <td className="num">{c("REB")}</td>
                  <td className="num">{c("AST")}</td>
                  <td className="num pd-split-v">
                    {valueText(format, g.value, 1)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
