import TradeView from "@/components/TradeView";
import { dynastyValues } from "@/lib/dynasty";
import { loadLeague, myTeam, trimLeague } from "@/lib/loadLeague";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/trade");

export default async function Page() {
  const league = await loadLeague();
  const me = await myTeam(league);
  // Only what this page's client component needs — see trimLeague.
  const slim = trimLeague(league, { playerPool: true });
  return (
    <>
      <h1>Trade Simulator</h1>
      <TradeView league={slim} myTeamName={me.name} dynasty={dynastyValues(league)} />
    </>
  );
}
