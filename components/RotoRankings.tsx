import RankTrendChart from "./RankTrendChart";
import TeamLink from "./TeamLink";
import type { LeagueData } from "@/lib/league";
import { rotoTable } from "@/lib/roto";

/** Power Rankings in a roto league: the points race, where it ends, and how it moved. */
export default function RotoRankings({ league, meId }: { league: LeagueData; meId: number }) {
  const { weeks, teams } = rotoTable(league);
  const name = new Map(league.teams.map((t) => [t.id, t.name]));
  const lead = teams[0]?.points ?? 0;
  if (!weeks.length) {
    return (
      <>
        <h1>Power Rankings</h1>
        <p className="caption">Starts once week 1 is final.</p>
      </>
    );
  }
  const rank = (points: number) => 1 + teams.filter((t) => t.points > points).length;
  return (
    <>
      <h1>Power Rankings</h1>
      <div className="table-scroll">
        <table className="sheet">
          <thead>
            <tr>
              <th className="num">Rank</th>
              <th>Team</th>
              <th className="num">Points</th>
              <th className="num">Behind</th>
              <th className="num" title="Average final points over 3,000 simulated finishes">Projected</th>
              <th className="num" title="Chance of finishing first">Win league</th>
            </tr>
          </thead>
          <tbody>
            {teams.map((t) => (
              <tr key={t.id} className={t.id === meId ? "row-you" : undefined}>
                <td className="num">{rank(t.points)}</td>
                <td><TeamLink id={t.id} name={name.get(t.id) ?? ""} /></td>
                <td className="num">{t.points.toFixed(1)}</td>
                <td className="num">{t.points === lead ? "—" : (lead - t.points).toFixed(1)}</td>
                <td className="num">{t.projected == null ? "—" : t.projected.toFixed(1)}</td>
                <td className="num">{t.first == null ? "—" : `${(t.first * 100).toFixed(1)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Points by category</h2>
      <RotoGrid league={league} meId={meId} teams={teams} />

      <h2>Rank movement</h2>
      <RankTrendChart
        weeks={weeks}
        teams={teams.map((t) => ({ teamId: t.id, teamName: name.get(t.id) ?? "", rank: rank(t.points), rankHistory: t.rankHistory }))}
        yourTeamId={meId}
      />
    </>
  );
}

function RotoGrid({ league, meId, teams }: { league: LeagueData; meId: number; teams: ReturnType<typeof rotoTable>["teams"] }) {
  const name = new Map(league.teams.map((t) => [t.id, t.name]));
  const n = teams.length;
  return (
    <div className="table-scroll">
      <table className="sheet">
        <thead>
          <tr>
            <th>Team</th>
            {league.categories.map((c) => <th className="num" key={c}>{c}</th>)}
            <th className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {teams.map((t) => (
            <tr key={t.id} className={t.id === meId ? "row-you" : undefined}>
              <td>{name.get(t.id)}</td>
              {league.categories.map((c) => {
                const p = t.byCat[c];
                return (
                  <td className={`num dg-heat${p >= n - 1 ? " top" : p <= 2 ? " low" : ""}`} key={c}>
                    {Number.isInteger(p) ? p : p.toFixed(1)}
                  </td>
                );
              })}
              <td className="num"><strong>{t.points.toFixed(1)}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
