import PlayerLink from "./PlayerLink";
import SortableTable, { type SortCell } from "./SortableTable";
import { pointsColumns } from "@/lib/format";
import type { SeasonPlayer } from "./SeasonStatsView";

/** Season Stats in a points league: who scored your points, then the stats behind them. */
export default function SeasonPoints({ players, weights, oneGame = false }: {
  players: SeasonPlayer[]; weights: Record<string, number>;
  /** One counted game a week: weeks started, and no box line behind the score. */
  oneGame?: boolean;
}) {
  const all = players.reduce((a, p) => a + (p.stats.FPTS ?? 0), 0);
  const stats = pointsColumns(weights, ["PTS", "REB", "AST", "STL", "BLK", "3PM", "FGM", "FGA", "FTM", "FTA", "TO", "DD"]).slice(1).filter(() => !oneGame);
  const n = (v: number, dp = 0, suffix = ""): SortCell => ({
    sort: v,
    text: `${v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}${suffix}`,
  });
  const most = Math.max(0, ...players.map((p) => p.gp));
  return (
    <SortableTable
      cols={[
        { key: "name", label: "Player" },
        { key: "gp", label: oneGame ? "Weeks" : "GP", num: true, leader: true },
        { key: "fpts", label: "FPTS", num: true, leader: true },
        { key: "fpg", label: oneGame ? "Per week" : "FP/G", num: true, leader: true },
        { key: "share", label: "% of team", num: true, leader: true },
        ...stats.map((s) => ({ key: s, label: s, num: true, leader: (weights[s] ?? 0) > 0 })),
      ]}
      rows={players.map((p) => {
        const f = p.stats.FPTS ?? 0;
        const fpg = p.gp ? f / p.gp : 0;
        return {
          id: p.name,
          cells: {
            name: { sort: p.name, text: p.name, node: <PlayerLink name={p.name} /> },
            gp: n(p.gp),
            fpts: n(f),
            // A few games do not lead a rate: a fifth of the most played, as on the category page.
            fpg: { ...n(fpg, 1), lead: p.gp >= most * 0.2 ? fpg : null },
            share: n(all ? (f / all) * 100 : 0, 1, "%"),
            ...Object.fromEntries(stats.map((s) => [s, n(p.stats[s] ?? 0)])),
          },
        };
      })}
      defaultKey="fpts"
      defaultDesc
      className="sticky-1"
    />
  );
}
