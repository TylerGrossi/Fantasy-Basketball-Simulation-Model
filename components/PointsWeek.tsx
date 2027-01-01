"use client";

import PlayerLink from "./PlayerLink";
import type { LeagueData, PlayerRow } from "@/lib/league";
import { playerStatus } from "@/lib/playerPool";
import { FPTS } from "@/lib/format";

/**
 * The detail under the odds in a points league (lib/format.ts), in place of the category
 * bars: where the projected points come from, or, in a one-game-a-week league, who to
 * start and the score to lock each player at (lib/oneGame.ts).
 */


/** Both rosters' points still to come, player by player. */
export function PlayerProjections({
  league, you, opp, youName, oppName,
}: { league: LeagueData; you: PlayerRow[]; opp: PlayerRow[]; youName: string; oppName: string }) {
  const f = league.stats.indexOf(FPTS);
  const side = (name: string, players: PlayerRow[]) => {
    const rows = players.filter((p) => p.gamesLeft > 0).sort((a, b) => b.gamesLeft * b.avg[f] - a.gamesLeft * a.avg[f]);
    return (
      <div className="table-scroll" key={name}>
        <table className="sheet">
          <thead>
            <tr>
              <th>{name}</th>
              <th className="num">FP/G</th>
              <th className="num">Games left</th>
              <th className="num">Projected</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const [code, sev] = playerStatus(p.status);
              return (
                <tr key={p.name}>
                  <td>
                    <PlayerLink name={p.name} />
                    {code && <span className={`ws-st ${sev}`}> {code}</span>}
                  </td>
                  <td className="num">{p.avg[f].toFixed(1)}</td>
                  <td className="num">{Math.round(p.gamesLeft * 10) / 10}</td>
                  <td className="num">{(p.gamesLeft * p.avg[f]).toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };
  return (
    <div className="pp-two">
      {side(youName, you)}
      {side(oppName, opp)}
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
