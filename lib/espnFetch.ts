/**
 * Reads a PUBLIC ESPN league for a visitor (server only).
 *
 * No login is ever sent, the owner's included: a league loads only if ESPN shows it to
 * everyone. When ESPN refuses, the visitor is told and the site stops asking for a while.
 * Nothing here may try another way round a refusal (owner's rule, 2027-01-01).
 */

import { unstable_cache } from "next/cache";
import { LeagueError, slimEspn, type EspnRaw } from "./espnLeague";

/** Rosters and results are good for this long; live scores come from /api/live. */
export const ESPN_TTL = 300;

export const espnSeason = () => process.env.ESPN_SEASON_YEAR;
const API = () => process.env.ESPN_API ?? "https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba";
export const publicLeagueUrl = (id: string) => `${API()}/seasons/${espnSeason()}/segments/0/leagues/${id}`;

const PRIVATE = "That ESPN league is private. Its league manager can make it viewable to the public in ESPN's league settings";
const MISSING = "No ESPN basketball league with that id this season";
const BUSY = "ESPN isn't letting FBBSim load leagues right now. Try again later";

/** Refusals, remembered so one failing league is not asked for on every page. */
const refused = new Map<string, { until: number; message: string }>();
/** ESPN told the whole site to slow down: no visitor's league is read until then. */
let paused = 0;

export async function publicLeague(id: string, query: string, headers: Record<string, string> = {}): Promise<unknown> {
  if (!espnSeason()) throw new LeagueError("ESPN isn't set up on this site");
  if (Date.now() < paused) throw new LeagueError(BUSY);
  const no = refused.get(id);
  if (no && Date.now() < no.until) throw new LeagueError(no.message);
  const refuse = (message: string, minutes: number): never => {
    if (refused.size > 500) refused.clear();
    refused.set(id, { until: Date.now() + minutes * 60_000, message });
    throw new LeagueError(message);
  };
  let res: Response;
  try {
    res = await fetch(`${publicLeagueUrl(id)}?${query}`, {
      headers: { accept: "application/json", ...headers },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return refuse("ESPN didn't answer. Try again in a few minutes", 1);
  }
  if (res.ok) return res.json().catch(() => refuse("ESPN didn't answer. Try again in a few minutes", 1));
  if (res.status === 404) return refuse(MISSING, 5);
  // ESPN answers a private league with 401, and says so in the body; a bare 403 is a block.
  if (res.status === 401) return refuse(PRIVATE, 2);
  if (res.status === 403 || res.status === 429) {
    const text = await res.text().catch(() => "");
    if (/not authorized to view|private/i.test(text)) return refuse(PRIVATE, 2);
    paused = Date.now() + 10 * 60_000;
    throw new LeagueError(BUSY);
  }
  return refuse("ESPN had a problem loading that league. Try again in a few minutes", 1);
}

/** A public league, cut down and kept for ESPN_TTL across every visitor and page. */
export const fetchEspn = unstable_cache(
  async (id: string): Promise<EspnRaw> => {
    const [league, rosters] = await Promise.all([
      publicLeague(id, "view=mSettings&view=mStatus&view=mTeam&view=mMatchupScore"),
      publicLeague(id, "view=mRoster"),
    ]);
    return slimEspn(id, league, rosters);
  },
  ["espn-public-league-v1"],
  { revalidate: ESPN_TTL }
);

/** A league id from a pasted ESPN link or a bare id, with the team if the link names one. */
export function espnLink(text: string): { leagueId: string; teamId: number | null } | null {
  const bare = /^\d{4,11}$/.exec(text.trim());
  if (bare) return { leagueId: bare[0], teamId: null };
  if (!/espn\.com/i.test(text)) return null;
  const id = /leagueId=(\d{1,12})/i.exec(text)?.[1];
  return id ? { leagueId: id, teamId: Number(/teamId=(\d{1,3})/i.exec(text)?.[1]) || null } : null;
}
