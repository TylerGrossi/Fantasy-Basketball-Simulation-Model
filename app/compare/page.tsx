import CompareView from "@/components/CompareView";
import { loadLeague, trimLeague } from "@/lib/loadLeague";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/compare");

export default async function Page() {
  const league = await loadLeague();
  // Only what this page's client component needs — see trimLeague.
  const slim = trimLeague(league, { playerPool: true });
  return (
    <>
      <h1>Compare</h1>
      <CompareView league={slim} />
    </>
  );
}
