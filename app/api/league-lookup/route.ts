import { NextResponse } from "next/server";
import { cleanManual, encodeManual, KIND_LABELS, type FormatKind, type LeagueFormat } from "@/lib/format";
import { loadHome } from "@/lib/loadLeague";
import { SLOT_LABEL } from "@/lib/lineupOrder";
import { isOwner } from "@/lib/owner";
import { sleeperFormat, sleeperTeamName } from "@/lib/sleeper";
import { sleeperLeagueInfo, sleeperRosters, sleeperState, sleeperUser, sleeperUserLeagues, sleeperUsers } from "@/lib/sleeperFetch";

/**
 * Settings' league search: a Sleeper league link, id or username, or an ESPN league link.
 * Returns what Settings needs to offer it: the format, and for Sleeper the teams to pick
 * yours from. Read-only, and it only ever calls Sleeper's and ESPN's own API hosts.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface LookupResult {
  /** The cookie value; a Sleeper one still needs `:<rosterId>`. */
  value: string;
  name: string;
  kind: string;
  source: "Sleeper" | "ESPN";
  format: LeagueFormat;
  teams?: Array<{ rosterId: number; name: string; manager: string }>;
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

/** ESPN's stat ids that are not in the export's own map (espn-api STATS_MAP). */
const ESPN_EXTRA: Record<number, string> = { 8: "FF", 10: "TF", 19: "FG%", 20: "FT%", 21: "3P%", 38: "TD" };
const ESPN_MISS: Record<number, [string, string]> = { 23: ["FGA", "FGM"], 24: ["FTA", "FTM"], 25: ["3PA", "3PM"] };
const ESPN_KIND: Record<string, FormatKind> = {
  H2H_CATEGORY: "each", H2H_MOST_CATEGORIES: "most", H2H_POINTS: "points", TOTAL_SEASON_POINTS: "points", ROTO: "roto",
};

/** Another ESPN league's scoring and roster spots, to play on this site's own teams. */
async function fromEspn(id: string): Promise<LookupResult | { error: string } | null> {
  const season = process.env.ESPN_SEASON_YEAR;
  // The owner's ESPN login only answers for the owner; anyone else gets what ESPN shows the public.
  const mine = await isOwner();
  const s2 = mine ? process.env.ESPN_S2?.trim() : undefined;
  const swid = mine ? process.env.ESPN_SWID?.trim() : undefined;
  if (!season) return { error: "ESPN isn't set up on this site" };
  const res = await fetch(
    `https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/${season}/segments/0/leagues/${id}?view=mSettings`,
    {
      headers: { accept: "application/json", ...(s2 && swid ? { cookie: `espn_s2=${s2}; SWID=${swid}` } : {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    }
  );
  if (res.status === 401 || res.status === 403) return { error: "That ESPN league is private" };
  if (!res.ok) return null;
  const st = (await res.json())?.settings;
  const kind = ESPN_KIND[String(st?.scoringSettings?.scoringType)];
  if (!st || !kind) return { error: "That ESPN league's scoring type isn't supported" };
  const home = await loadHome();
  const name = new Map(Object.entries(home.statIds).map(([s, n]) => [Number(n), s]));
  const weights: Record<string, number> = {};
  const categories: string[] = [];
  const unsupported: string[] = [];
  for (const it of st.scoringSettings.scoringItems ?? []) {
    const statId = Number(it.statId);
    const stat = name.get(statId) ?? ESPN_EXTRA[statId];
    const pts = Number(it.pointsOverrides?.["16"] ?? it.points) || 0;
    if (kind !== "points") {
      if (stat) categories.push(stat);
      else unsupported.push(`stat ${statId}`);
    } else if (stat) weights[stat] = (weights[stat] ?? 0) + pts;
    else if (ESPN_MISS[statId]) {
      const [a, m] = ESPN_MISS[statId];
      weights[a] = (weights[a] ?? 0) + pts;
      weights[m] = (weights[m] ?? 0) - pts;
    } else if (pts) unsupported.push(`stat ${statId}`);
  }
  const slots = Object.entries(st.rosterSettings?.lineupSlotCounts ?? {}).flatMap(([slot, n]) =>
    // The combined spots this site has no name for (SG/SF, PF/C...) seat anyone.
    Array.from({ length: Number(n) || 0 }, () => SLOT_LABEL[Number(slot)] ?? "UTIL")
  );
  const format = cleanManual({ name: st.name, kind, weights, categories, slots, playoffTeams: st.scheduleSettings?.playoffTeamCount });
  if (!format) return { error: "Couldn't read that ESPN league's scoring" };
  return { value: encodeManual(format), name: format.name, kind: KIND_LABELS[kind], source: "ESPN", format, unsupported };
}

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 200);
  const reply = (results: LookupResult[], error?: string) =>
    NextResponse.json({ results, error }, { headers: { "cache-control": "no-store" } });
  try {
    if (/espn\.com/i.test(q)) {
      const id = /leagueId=(\d+)/i.exec(q)?.[1];
      if (!id) return reply([], "That ESPN link has no leagueId in it");
      const r = await fromEspn(id);
      return !r ? reply([], "No ESPN league with that id") : "error" in r ? reply([], r.error) : reply([r]);
    }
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
    return reply([], err instanceof Error ? err.message : "Couldn't look that up");
  }
}
