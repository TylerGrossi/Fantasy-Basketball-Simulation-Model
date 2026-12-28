import PlayerLink from "./PlayerLink";
import { categoryValue, type LeagueData } from "@/lib/league";
import { FPTS } from "@/lib/format";
import type { RecapPlayer, WeekRecapData } from "@/lib/weekRecap";

/**
 * The Weekly Recap's head-to-head parts in a points league: each matchup as its score and
 * the players who made it, and the week's highs and lows.
 */
const pts = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function PointsMatchups({ league, r, teamName, me }: {
  league: LeagueData; r: WeekRecapData; teamName: (id: number) => string; me: number;
}) {
  const score = (v: number[]) => categoryValue(league.stats, v, FPTS);
  const of = new Map<number, RecapPlayer[]>();
  for (const p of r.players) of.set(p.teamId, [...(of.get(p.teamId) ?? []), p]);
  return (
    <div className="pr-cards">
      {r.matchups.map((m) => {
        const sides = [
          { id: m.homeId, pts: score(m.home), other: score(m.away) },
          { id: m.awayId, pts: score(m.away), other: score(m.home) },
        ].sort((a, b) => b.pts - a.pts);
        const max = sides[0].pts || 1;
        return (
          <div key={m.homeId} className={`wr-card pr-card${m.homeId === me || m.awayId === me ? " wr-card-me" : ""}`}>
            {sides.map((s) => {
              const players = of.get(s.id) ?? [];
              const best = [...players].sort((a, b) => b.week * b.gp - a.week * a.gp)[0];
              const gp = players.reduce((a, p) => a + p.gp, 0);
              return (
                <div className={`pr-side${s.pts > s.other ? " pr-won" : ""}`} key={s.id}>
                  <div className="pr-line">
                    <span className={`pr-name${s.id === me ? " wr-me-cell" : ""}`}>{teamName(s.id)}</span>
                    <span className="pr-pts mono">{pts(s.pts)}</span>
                  </div>
                  <div className="pr-track"><span style={{ width: `${((s.pts / max) * 100).toFixed(1)}%` }} /></div>
                  {best && (
                    <div className="pr-sub">
                      <span><PlayerLink name={best.name} /> <span className="mono">{(best.week * best.gp).toFixed(1)}</span></span>
                      {gp > 0 && !league.format?.oneGame && <span className="mono">{gp} GP</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export function HighsAndLows({ league, r, teamName, me }: {
  league: LeagueData; r: WeekRecapData; teamName: (id: number) => string; me: number;
}) {
  const score = (v: number[]) => categoryValue(league.stats, v, FPTS);
  const teams = r.matchups
    .flatMap((m) => [
      { id: m.homeId, pts: score(m.home), won: score(m.home) > score(m.away) },
      { id: m.awayId, pts: score(m.away), won: score(m.away) > score(m.home) },
    ])
    .sort((a, b) => b.pts - a.pts);
  const games = r.matchups
    .map((m) => {
      const d = score(m.home) - score(m.away);
      return { win: d >= 0 ? m.homeId : m.awayId, lose: d >= 0 ? m.awayId : m.homeId, by: Math.abs(d) };
    })
    .sort((a, b) => a.by - b.by);
  if (!teams.length) return null;
  const loser = teams.find((t) => !t.won);
  const winner = [...teams].reverse().find((t) => t.won);
  const team = (id: number) => <span className={id === me ? "wr-me-cell" : undefined}>{teamName(id)}</span>;
  const game = (g: (typeof games)[number]) => <>{team(g.win)} over {team(g.lose)}</>;
  const rows: Array<[string, React.ReactNode, string]> = [
    ["Highest score", team(teams[0].id), pts(teams[0].pts)],
    ["Lowest score", team(teams[teams.length - 1].id), pts(teams[teams.length - 1].pts)],
    ["Closest game", game(games[0]), `by ${pts(games[0].by)}`],
    ["Biggest win", game(games[games.length - 1]), `by ${pts(games[games.length - 1].by)}`],
    ...(loser ? [["Most points in a loss", team(loser.id), pts(loser.pts)] as [string, React.ReactNode, string]] : []),
    ...(winner ? [["Fewest points in a win", team(winner.id), pts(winner.pts)] as [string, React.ReactNode, string]] : []),
  ];
  return (
    <div className="table-scroll">
      <table className="sheet">
        <tbody>
          {rows.map(([k, who, v]) => (
            <tr key={k}>
              <td className="pr-k">{k}</td>
              <td>{who}</td>
              <td className="num">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
