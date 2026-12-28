"use client";

import PlayerLink from "./PlayerLink";
import { formatValue, type LeagueData, type PlayerRow } from "@/lib/league";
import { playerStatus } from "@/lib/playerPool";
import { BONUS_KEYS, FPTS, STAT_LABELS } from "@/lib/format";

/**
 * The detail under the odds in a points league (lib/format.ts), in place of the category
 * bars: where the projected points come from, or, in a one-game-a-week league, who to
 * start and the score to lock each player at (lib/oneGame.ts).
 */

const signed = (v: number, dp = 1) => `${v >= 0 ? "+" : ""}${v.toFixed(dp)}`;
const perUnit = (w: number) => (Number.isInteger(w) ? String(w) : String(Math.round(w * 100) / 100));

export function PointsTable({ league, you, opp }: { league: LeagueData; you: number[]; opp: number[] }) {
  const w = league.format?.weights ?? {};
  const total = league.stats.indexOf(FPTS);
  const scored = [...league.categories, ...BONUS_KEYS].filter(
    (s, i, all) => s !== FPTS && w[s] && league.stats.includes(s) && all.indexOf(s) === i
  );
  const rows = scored.map((s) => {
    const i = league.stats.indexOf(s);
    return { s, a: you[i], b: opp[i], pa: you[i] * w[s], pb: opp[i] * w[s] };
  });
  // Scoring events with no stat column (triple-doubles, 40-point games).
  const rest = [you[total] - rows.reduce((t, r) => t + r.pa, 0), opp[total] - rows.reduce((t, r) => t + r.pb, 0)];
  const row = (key: string, label: string, each: string, a: string, b: string, pa: number, pb: number) => (
    <tr key={key} className={key === FPTS ? "rc-totals" : undefined}>
      <td>{label}</td>
      <td className="num">{each}</td>
      <td className="num">{a}</td>
      <td className="num">{b}</td>
      <td className="num">{pa.toFixed(1)}</td>
      <td className="num">{pb.toFixed(1)}</td>
      <td className="num" style={{ color: pa >= pb ? "var(--good)" : "var(--bad)" }}>{signed(pa - pb)}</td>
    </tr>
  );
  return (
    <div className="table-scroll">
      <table className="sheet">
        <thead>
          <tr>
            <th>Stat</th>
            <th className="num">Points each</th>
            <th className="num">Your proj</th>
            <th className="num">Opp proj</th>
            <th className="num">Your points</th>
            <th className="num">Opp points</th>
            <th className="num">Edge</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) =>
            row(r.s, STAT_LABELS[r.s] ?? r.s, perUnit(w[r.s]), formatValue(r.s, r.a), formatValue(r.s, r.b), r.pa, r.pb)
          )}
          {Math.max(...rest.map(Math.abs)) >= 0.05 && row("rest", "Bonuses", "", "", "", rest[0], rest[1])}
          {row(FPTS, "Total", "", "", "", you[total], opp[total])}
        </tbody>
      </table>
    </div>
  );
}

/** A one-game week, player by player: who starts, what he is worth, and when to lock him. */
export function LockTable({ league, players }: { league: LeagueData; players: PlayerRow[] }) {
  const f = league.stats.indexOf(FPTS);
  const rows = players
    .filter((p) => p.week)
    .sort((a, b) => Number(b.week!.starting) - Number(a.week!.starting) || b.week!.exp - a.week!.exp);
  if (!rows.length) return null;
  return (
    <div className="table-scroll">
      <table className="sheet">
        <thead>
          <tr>
            <th>Player</th>
            <th>Call</th>
            <th className="num" title="Lock his next game at this score or better; below it, waiting is worth more">
              Lock at
            </th>
            <th className="num">Score now</th>
            <th className="num" title="Expected counted score, waiting for the right game">Week worth</th>
            <th className="num">Per game</th>
            <th className="num">Games left</th>
            <th>Tm</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const w = p.week!;
            const [code, sev] = playerStatus(p.status);
            const keep = w.starting && w.banked > 0 && w.banked >= w.exp;
            return (
              <tr key={p.name} className={w.starting ? undefined : "row-muted"}>
                <td>
                  <PlayerLink name={p.name} />
                  {code && <span className={`ws-st ${sev}`}> {code}</span>}
                </td>
                <td className={`bn-better ${w.starting ? "play" : "bench"}`}>
                  {!w.starting ? "Sit" : keep ? "Lock" : w.banked ? "Wait" : "Start"}
                </td>
                <td className="num">{!w.games ? "—" : w.games === 1 ? "last game" : w.lockAt.toFixed(1)}</td>
                <td className="num">{w.banked ? w.banked.toFixed(1) : "—"}</td>
                <td className="num">{w.exp.toFixed(1)}</td>
                <td className="num">{p.avg[f].toFixed(1)}</td>
                <td className="num">{w.games}</td>
                <td>{p.nbaTeam}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
