import type { LeagueData, Team } from "./league";

/**
 * The team the app analyses when nothing has been chosen: the one this PERSON manages.
 *
 * It was a team name ("VJ Maxx", then "Team Grossi"), and every rename in ESPN silently
 * opened the site on the first team in the league instead (owner, 2026-12-29).
 *
 * Its own module because it is needed on BOTH sides: `lib/team.ts` resolves the cookie on
 * the server and imports `next/headers`, which a client component may not touch, so the
 * Settings panel reads its "Default (…)" label from here.
 */
export const DEFAULT_MANAGER = "Tyler Grossi";

export function defaultTeam(league: LeagueData): Team {
  // Co-owned teams list every manager: "Matt Taj, Greg Lee".
  const mine = league.teams.find((t) => t.manager?.split(", ").includes(DEFAULT_MANAGER));
  return mine ?? league.teams[0];
}

/** The old default, which matches no team now. Only the MCP server (PR 5) still reads it. */
export const DEFAULT_TEAM_NAME = "Team Grossi";
