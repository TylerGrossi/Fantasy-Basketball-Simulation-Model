import WillTheyPlayView from "@/components/WillTheyPlayView";
import { loadAvailability, loadLeague, myTeam } from "@/lib/loadLeague";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/will-they-play");

/**
 * Will They Play (owner, 2026-11-03): each player's chance of playing, from the injury
 * report models in scripts/injury/. Reads public/data/availability.json only — the page
 * carries no league data beyond the team name.
 */
export default async function Page() {
  const [league, exported] = await Promise.all([loadLeague(), loadAvailability()]);
  const me = await myTeam(league);
  // A Sleeper league has its own rosters, not the export's owners.
  const owners =
    league.format?.platform === "sleeper"
      ? new Map((league.seasonData?.playerPool ?? []).map((p) => [p.name, p.owner === "FA" ? "" : p.owner] as const))
      : null;
  const data =
    exported && owners
      ? { ...exported, players: exported.players.map((p) => ({ ...p, owner: owners.get(p.name) ?? "" })) }
      : exported;
  return (
    <>
      <h1>Will They Play</h1>
      <WillTheyPlayView data={data} myTeamName={me.name} />
    </>
  );
}
