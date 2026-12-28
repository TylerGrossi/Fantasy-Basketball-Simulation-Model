/**
 * Reads a league from Sleeper's public API (read-only, no login). Server only.
 *
 * Cached so a page load rarely touches Sleeper: this week's scores for a minute, rosters
 * and settings for five, finished weeks and the big player list for a day. Sleeper asks for
 * the player list at most once a day; it is ~3 MB, over Next's cache limit, so it is cut to
 * the fields used here before it is kept.
 */

import { unstable_cache } from "next/cache";
import type { SleeperPlayer, SleeperRaw, SleeperStat } from "./sleeper";

const API = process.env.SLEEPER_API ?? "https://api.sleeper.app/v1";
const DAY = 86_400;

async function get<T>(path: string, revalidate: number): Promise<T | null> {
  const res = await fetch(`${API}${path}`, { next: { revalidate }, signal: AbortSignal.timeout(12_000) } as RequestInit);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Sleeper returned ${res.status}`);
  return (await res.json()) as T | null;
}

const players = unstable_cache(
  async (): Promise<Record<string, SleeperPlayer>> => {
    const res = await fetch(`${API}/players/nba`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Sleeper returned ${res.status}`);
    const all = (await res.json()) as Record<string, any>;
    const out: Record<string, SleeperPlayer> = {};
    for (const [id, p] of Object.entries(all)) {
      const name = String(p?.full_name ?? `${p?.first_name ?? ""} ${p?.last_name ?? ""}`).trim();
      const pos = (p?.fantasy_positions ?? []) as string[];
      if (!name || !pos.length) continue;
      // Retired and overseas players stay out unless they still carry a team.
      if (!p.team && p.active === false) continue;
      out[id] = { name, team: String(p.team ?? ""), pos, injury: String(p.injury_status ?? ""), espn: Number(p.espn_id) || null, age: Number(p.age) || null };
    }
    return out;
  },
  ["sleeper-nba-players-v2"],
  { revalidate: DAY }
);

const KEEP: Record<string, string> = {
  gp: "gp", min: "min", pts: "PTS", reb: "REB", ast: "AST", stl: "STL", blk: "BLK", to: "TO", fgm: "FGM", fga: "FGA",
  ftm: "FTM", fta: "FTA", tpm: "3PM", tpa: "3PA", dd: "DD", td: "TD", ff: "FF", tf: "TF",
};

const seasonStats = unstable_cache(
  async (season: string): Promise<Record<string, SleeperStat>> => {
    const res = await fetch(`${API}/stats/nba/regular/${season}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Sleeper returned ${res.status}`);
    const all = (await res.json()) as Record<string, any>;
    const out: Record<string, SleeperStat> = {};
    for (const [id, s] of Object.entries(all)) {
      if (!s?.gp || id.startsWith("TEAM")) continue;
      out[id] = Object.fromEntries(Object.entries(KEEP).flatMap(([k, to]) => (s[k] ? [[to, Number(s[k])]] : [])));
    }
    return out;
  },
  ["sleeper-nba-stats-v1"],
  { revalidate: DAY / 2 }
);

export const sleeperLeagueInfo = (id: string) => get<any>(`/league/${id}`, 300);
export const sleeperRosters = (id: string) => get<any[]>(`/league/${id}/rosters`, 300);
export const sleeperUsers = (id: string) => get<any[]>(`/league/${id}/users`, 3600);
export const sleeperUser = (name: string) => get<any>(`/user/${encodeURIComponent(name)}`, 3600);
export const sleeperUserLeagues = (userId: string, season: string) => get<any[]>(`/user/${userId}/leagues/nba/${season}`, 300);
export const sleeperState = () => get<any>(`/state/nba`, 3600);

export async function fetchSleeper(id: string): Promise<SleeperRaw> {
  const league = await sleeperLeagueInfo(id);
  if (!league) throw new Error("No Sleeper league with that id");
  if (league.sport !== "nba") throw new Error("That Sleeper league isn't basketball");
  const st = league.settings ?? {};
  const now = Number(st.leg) || 1;
  const regular = Math.max(1, (Number(st.playoff_week_start) || 20) - 1);
  const weeks = Array.from({ length: Math.max(regular, now) }, (_, i) => i + 1);
  const [users, rosters, playerMap, stats, matchups, moves, tradedPicks] = await Promise.all([
    sleeperUsers(id),
    sleeperRosters(id),
    players(),
    seasonStats(String(league.season)).catch(() => ({})),
    Promise.all(weeks.map((w) => get<any[]>(`/league/${id}/matchups/${w}`, w < now ? DAY : w === now ? 60 : 3600).catch(() => null))),
    Promise.all(
      weeks.filter((w) => w <= now && w > now - 6).map((w) => get<any[]>(`/league/${id}/transactions/${w}`, w === now ? 300 : DAY).catch(() => null))
    ),
    Number(st.type) === 2 ? get<any[]>(`/league/${id}/traded_picks`, 300).catch(() => null) : null,
  ]);
  return {
    league,
    users: users ?? [],
    rosters: rosters ?? [],
    matchups: Object.fromEntries(weeks.map((w, i) => [w, matchups[i] ?? []])),
    transactions: moves.flatMap((m) => m ?? []),
    tradedPicks: tradedPicks ?? [],
    players: playerMap,
    stats,
  };
}
