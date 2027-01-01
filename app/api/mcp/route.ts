import { NextResponse } from "next/server";
import { CALLS_PER_HOUR, handleMcp, isOwnerCall, takeToolCall } from "@/lib/mcp/server";
import { callTool } from "@/lib/mcp/tools";

/**
 * FBBSim's MCP server, for Claude (lib/mcp/server.ts). POST = the protocol. GET with
 * `?tool=<name>&args=<json>` runs one tool as plain JSON, for checking a tool in a browser
 * or a preview; same tools and the same hourly limit. Plain GET answers what this is.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A cold Sleeper league plus the planner's optimiser can take a few seconds; nothing here
// should take a minute.
export const maxDuration = 60;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version, mcp-session-id",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function POST(req: Request) {
  const res = await handleMcp(req);
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const tool = url.searchParams.get("tool");
  if (!tool) {
    return NextResponse.json(
      {
        name: "FBBSim MCP server",
        use: "Add this address in Claude as a custom connector. The protocol is POST only.",
        limit: `${CALLS_PER_HOUR} tool calls an hour`,
      },
      { headers: { ...CORS, "cache-control": "no-store" } }
    );
  }
  let args: unknown = {};
  try {
    args = url.searchParams.get("args") ? JSON.parse(url.searchParams.get("args")!) : {};
  } catch {
    return NextResponse.json({ error: "args must be JSON." }, { status: 400, headers: CORS });
  }
  if (!(await takeToolCall(req, args))) return NextResponse.json({ error: "Too many tool calls this hour." }, { status: 429, headers: CORS });
  const out = await callTool(tool, args, isOwnerCall(req));
  return NextResponse.json(out, { status: out.isError ? 400 : 200, headers: { ...CORS, "cache-control": "no-store" } });
}
