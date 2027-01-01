import { NextResponse } from "next/server";
import { liveMatchup, visitorMatchup } from "@/lib/liveMatchup";
import { formatLiveBody } from "@/lib/liveFormat";
import { loadFormat } from "@/lib/loadLeague";
import { parseChoice } from "@/lib/format";
import { isOwner } from "@/lib/owner";

/**
 * The LIVE half of the two-tier data split: current banked category totals for one
 * matchup. The ESPN work lives in lib/liveMatchup.ts, shared with the server pages that
 * seed their first paint with it (LiveSeed); this route is the browser's poll.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const period = Number(url.searchParams.get("period"));
  const teamId = Number(url.searchParams.get("teamId"));
  // `fast=1`: Game Day, which polls every 30s during games and wants a fresher shared
  // window. A separate URL, so it does not shorten the cache for the other pages.
  const fast = url.searchParams.get("fast") === "1";
  if (!Number.isFinite(period) || !Number.isFinite(teamId)) {
    return NextResponse.json(
      { error: "period and teamId are required" },
      { status: 400 }
    );
  }

  // Whose league rides in the URL, because this response is cached by it.
  const choice = parseChoice(encodeURIComponent(url.searchParams.get("fmt") ?? ""));
  const visitor = choice.type === "espn" ? await loadFormat(choice, { owner: false }) : null;
  if (visitor?.formatError) return NextResponse.json({ error: visitor.formatError }, { status: 502 });
  // Every other ESPN feed is the owner's league, read with his login: his devices only.
  if (!visitor && !(await isOwner())) return NextResponse.json({ error: "No league picked" }, { status: 403 });

  const live = visitor ? await visitorMatchup(period, teamId, visitor) : await liveMatchup(period, teamId);
  const { status } = live;
  const scored = visitor ?? (choice.type === "preset" || choice.type === "manual" ? await loadFormat(choice, { owner: true }) : null);
  const body = status === 200 && scored ? formatLiveBody(scored, live.body) : live.body;
  return NextResponse.json(body, {
    status,
    // Small cache window: repeated loads within a minute reuse the response, but the numbers
    // still track games finishing through the evening. Game Day's `fast` requests get 15s
    // (owner, 2026-10-21). A visitor's league is shared by everyone watching it; the owner's
    // stays out of any shared cache. Errors are never cached.
    headers:
      status === 200
        ? { "cache-control": visitor ? "public, s-maxage=60, stale-while-revalidate=120" : `private, max-age=${fast ? 15 : 60}` }
        : undefined,
  });
}
