import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isOwner } from "@/lib/owner";

/** The Draft Guide's player blurbs. ESPN wrote them, so they go to the owner only, like the page. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isOwner())) return NextResponse.json({ error: "This page is private." }, { status: 403 });
  const file = path.join(process.cwd(), "public", "data", "draft-outlooks.json");
  return new NextResponse(await readFile(file, "utf8"), {
    headers: { "content-type": "application/json", "cache-control": "private, max-age=3600" },
  });
}
