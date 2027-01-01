import { NextResponse } from "next/server";
import { etDate } from "@/lib/dates";
import { publicLeague } from "@/lib/espnFetch";
import { parseChoice } from "@/lib/format";
import { isOwner } from "@/lib/owner";

/**
 * Lineup slots for a FUTURE day (Game Day, 2026-12-09).
 *
 * On a day with no NBA games, ESPN's scoreboard serves the next slate, so Game Day shows
 * tomorrow's games. `/api/live` only knows TODAY's lineup, which tagged players "Bench"
 * who are benched today but set to start tomorrow. This reads ESPN's roster for the day
 * actually on screen: `?day=YYYY-MM-DD&teams=1,2` -> each team's lineupSlotId by player.
 *
 * ESPN's scoringPeriodId is one per calendar day, so the target period is today's plus
 * the days between. Two requests: a tiny mStatus for today's period, then mRoster.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How far ahead a day may be. Off days run one or two (All-Star break is longer). */
const MAX_AHEAD = 7;

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const day = url.searchParams.get("day") ?? "";
  const teams = new Set(
    (url.searchParams.get("teams") ?? "").split(",").map(Number).filter(Number.isFinite)
  );
  const ahead = /^\d{4}-\d{2}-\d{2}$/.test(day) ? daysBetween(etDate(), day) : NaN;
  if (!(ahead >= 1 && ahead <= MAX_AHEAD) || teams.size === 0) {
    return NextResponse.json({ error: "day (1-7 days ahead) and teams are required" }, { status: 400 });
  }

  const choice = parseChoice(encodeURIComponent(url.searchParams.get("fmt") ?? ""));
  const visitor = choice.type === "espn" ? choice.leagueId : null;
  // Without a visitor's league this is the owner's, read with his login: his devices only.
  if (!visitor && !(await isOwner())) return NextResponse.json({ error: "No league picked" }, { status: 403 });
  const leagueId = process.env.ESPN_LEAGUE_ID;
  const season = process.env.ESPN_SEASON_YEAR;
  const s2 = process.env.ESPN_S2?.trim();
  const swid = process.env.ESPN_SWID?.trim();
  if (!visitor && (!leagueId || !season)) {
    return NextResponse.json({ error: "ESPN_LEAGUE_ID / ESPN_SEASON_YEAR not configured" }, { status: 500 });
  }
  const base = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/${season}/segments/0/leagues/${leagueId}`;
  const get = async (query: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (visitor) return (await publicLeague(visitor, query)) as any;
    const res = await fetch(`${base}?${query}`, {
      headers: {
        accept: "application/json",
        ...(s2 && swid ? { cookie: `espn_s2=${s2}; SWID=${swid}` } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ESPN returned ${res.status}`);
    return res.json();
  };

  try {
    const status = await get("view=mStatus");
    const today = Number(status?.scoringPeriodId);
    if (!Number.isFinite(today) || today < 1) throw new Error("no scoringPeriodId");
    const period = today + ahead;
    const roster = await get(`view=mRoster&scoringPeriodId=${period}`);

    /** Team id -> its players and their lineupSlotId that day. */
    const slots: Record<string, { playerId: number; name: string; slot: number }[]> = {};
    for (const tm of roster?.teams ?? []) {
      if (!teams.has(Number(tm?.id))) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      slots[String(tm.id)] = (tm?.roster?.entries ?? []).map((e: any) => ({
        playerId: Number(e?.playerId ?? e?.playerPoolEntry?.player?.id) || 0,
        name: String(e?.playerPoolEntry?.player?.fullName ?? ""),
        slot: Number(e?.lineupSlotId),
      }));
    }
    return NextResponse.json(
      { day, scoringPeriodId: period, slots, fetchedAt: new Date().toISOString() },
      { headers: { "cache-control": visitor ? "public, s-maxage=60, stale-while-revalidate=120" : "private, max-age=60" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "fetch failed" },
      { status: 502 }
    );
  }
}
