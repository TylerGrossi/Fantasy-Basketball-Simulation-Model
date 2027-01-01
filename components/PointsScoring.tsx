import SortableTable, { type SortCell, type SortCol, type SortRow } from "./SortableTable";
import TeamLink from "./TeamLink";
import { categoryValue, type LeagueData } from "@/lib/league";
import { FPTS } from "@/lib/format";

/** A points league's season: what each team scores in a week, and every week's score. */
export default function PointsScoring({ league, meId, gp }: { league: LeagueData; meId: number; gp: Map<number, number> }) {
  const done = [...(league.periodResults ?? [])]
    .filter((p) => league.seasonOver || p.period < league.leaguePeriod)
    .sort((a, b) => a.period - b.period);
  if (!done.length) return null;
  const score = (v: number[]) => categoryValue(league.stats, v, FPTS);
  const by = new Map<number, Map<number, { pts: number; won: boolean }>>(league.teams.map((t) => [t.id, new Map()]));
  for (const p of done) {
    for (const g of p.games) {
      const [h, a] = [score(g.home), score(g.away)];
      by.get(g.homeId)?.set(p.period, { pts: h, won: h > a });
      by.get(g.awayId)?.set(p.period, { pts: a, won: a > h });
    }
  }
  const top = new Map(done.map((p) => [p.period, Math.max(...p.games.flatMap((g) => [score(g.home), score(g.away)]))]));
  const n = (v: number, dp = 1): SortCell => ({
    sort: v,
    text: v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }),
  });
  const place = new Map((league.seasonData.standings ?? []).map((s) => [s.teamId, s.standing]));
  const team = (id: number, name: string): Record<string, SortCell> => ({
    rank: n(place.get(id) ?? 0, 0),
    team: { sort: name, text: name, node: <TeamLink id={id} name={name} /> },
  });
  const hasGp = gp.size > 0;
  const lead: SortCol[] = [{ key: "rank", label: "Rk", num: true }, { key: "team", label: "Team" }];
  const rows: SortRow[] = league.teams.map((t) => {
    const xs = [...by.get(t.id)!.values()].map((x) => x.pts);
    const sum = xs.reduce((a, b) => a + b, 0);
    const games = gp.get(t.id) ?? 0;
    return {
      id: t.id,
      highlight: t.id === meId,
      cells: {
        ...team(t.id, t.name),
        avg: n(xs.length ? sum / xs.length : 0),
        high: n(xs.length ? Math.max(...xs) : 0),
        low: n(xs.length ? Math.min(...xs) : 0),
        tops: n([...by.get(t.id)!].filter(([p, x]) => x.pts === top.get(p)).length, 0),
        gp: n(games, 0),
        fpg: n(games ? sum / games : 0),
      },
    };
  });
  const grid: SortRow[] = league.teams.map((t) => ({
    id: t.id,
    highlight: t.id === meId,
    cells: {
      ...team(t.id, t.name),
      ...Object.fromEntries(
        done.map((p) => {
          const x = by.get(t.id)!.get(p.period);
          const text = x ? Math.round(x.pts).toLocaleString("en-US") : "—";
          return [`w${p.period}`, {
            sort: x?.pts ?? -1,
            text,
            node: x?.won ? <strong>{text}</strong> : <span className="ps-lost">{text}</span>,
          }];
        })
      ),
    },
  }));
  return (
    <>
      <h2>Weekly Scoring</h2>
      <SortableTable
        cols={[
          ...lead,
          { key: "avg", label: "Average", num: true, leader: true },
          { key: "high", label: "High", num: true, leader: true },
          { key: "low", label: "Low", num: true, leader: true },
          { key: "tops", label: "Top score", num: true, title: "Weeks with the league's highest score" },
          ...(hasGp
            ? [
                { key: "gp", label: league.format?.oneGame ? "Games counted" : "GP", num: true },
                { key: "fpg", label: "Per game", num: true, leader: true, title: "Fantasy points per player game" },
              ]
            : []),
        ]}
        rows={rows}
        defaultKey="avg"
        defaultDesc
        className="sticky-2"
      />
      <h2>Week by Week</h2>
      <SortableTable
        cols={[...lead, ...done.map((p) => ({ key: `w${p.period}`, label: `Wk ${p.period}`, num: true, title: "Bold: won the week" }))]}
        rows={grid}
        defaultKey="rank"
        defaultDesc={false}
        className="sticky-2"
      />
    </>
  );
}
