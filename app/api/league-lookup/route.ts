import { NextResponse } from "next/server";
import { espnLink, fetchEspn } from "@/lib/espnFetch";
import { espnFormat } from "@/lib/espnLeague";
import { KIND_LABELS, type LeagueFormat } from "@/lib/format";
import { loadHome } from "@/lib/loadLeague";
import { sleeperFormat, sleeperTeamName } from "@/lib/sleeper";
import { sleeperLeagueInfo, sleeperRosters, sleeperState, sleeperUser, sleeperUserLeagues, sleeperUsers } from "@/lib/sleeperFetch";

/**
 * Settings' league search: a Sleeper league link, id or username, or an ESPN league link.
 * Returns what Settings needs to offer it: the format and the teams to pick yours from.
 * Read-only, and it only ever calls Sleeper's and ESPN's own API hosts.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface LookupResult {
  /** The cookie value, before `:<rosterId>` and then `tail`. */
  value: string;
  tail?: string;
  name: string;
  kind: string;
  source: "Sleeper" | "ESPN";
  format: LeagueFormat;
  teams: Array<{ rosterId: number; name: string; manager: string }>;
  /** The team of the username that was searched. */
  mine?: number;
  unsupported: string[];
}

async function fromSleeper(id: string, userId?: string): Promise<LookupResult | null> {
  const league = await sleeperLeagueInfo(id);
  if (!league || league.sport !== "nba") return null;
  const [users, rosters] = await Promise.all([sleeperUsers(id), sleeperRosters(id)]);
  const byId = new Map((users ?? []).map((u) => [String(u.user_id), u]));
  const { unsupported, ...format } = sleeperFormat(league, null);
  return {
    value: `sleeper:${id}`,
    name: format.name,
    kind: `${KIND_LABELS[format.kind]}, one game a week`,
    source: "Sleeper",
    format,
    teams: (rosters ?? []).map((r) => {
      const u = byId.get(String(r.owner_id));
      return { rosterId: r.roster_id, name: sleeperTeamName(u, r.roster_id), manager: String(u?.display_name ?? "") };
    }),
    mine: userId ? (rosters ?? []).find((r) => String(r.owner_id) === userId || (r.co_owners ?? []).includes(userId))?.roster_id : undefined,
    unsupported,
  };
}

/** A public ESPN league and its teams. Read with no login, so only what ESPN shows everyone. */
async function fromEspn(id: string, teamId: number | null): Promise<LookupResult> {
  const raw = await fetchEspn(id);
  const { format, unsupported } = espnFormat(raw, (await loadHome()).statIds, null);
  return {
    value: `espn:${id}`,
    tail: format.kind === "roto" ? ":roto" : "",
    name: format.name,
    kind: KIND_LABELS[format.kind],
    source: "ESPN",
    format,
    teams: raw.teams.map((t) => ({ rosterId: t.id, name: t.name, manager: t.manager })),
    mine: raw.teams.find((t) => t.id === teamId)?.id,
    unsupported,
  };
}

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 200);
  const reply = (results: LookupResult[], error?: string) =>
    NextResponse.json({ results, error }, { headers: { "cache-control": "no-store" } });
  try {
    const espn = espnLink(q);
    if (espn) return reply([await fromEspn(espn.leagueId, espn.teamId)]);
    if (/espn\.com/i.test(q)) return reply([], "That ESPN link has no leagueId in it. Open your league on ESPN and copy its address");
    const id = /sleeper\.(?:com|app)\/(?:leagues|i)\/(\d{6,24})/i.exec(q)?.[1] ?? /^\d{12,24}$/.exec(q)?.[0];
    if (id) {
      const r = await fromSleeper(id);
      return r ? reply([r]) : reply([], "No Sleeper basketball league with that id");
    }
    if (!/^[\w.-]{2,40}$/.test(q)) return reply([]);
    const user = await sleeperUser(q);
    if (!user?.user_id) return reply([]);
    const season = String((await sleeperState())?.league_season ?? new Date().getFullYear());
    const leagues = (await sleeperUserLeagues(String(user.user_id), season)) ?? [];
    const found = await Promise.all(leagues.slice(0, 6).map((l) => fromSleeper(String(l.league_id), String(user.user_id))));
    return reply(found.filter((x): x is LookupResult => !!x));
  } catch (err) {
    return reply([], err instanceof Error ? err.message : "Couldn't look that up right now");
  }
}
