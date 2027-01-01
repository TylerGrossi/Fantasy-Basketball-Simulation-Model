import { NextResponse } from "next/server";
import { isOwnerKey, OWNER_COOKIE, ownerConfigured, ownerToken } from "@/lib/owner";
import { OWNER_HINT } from "@/lib/ownerCookie";

/** Sign a device in as the owner (POST {key}) or out (DELETE). See lib/owner.ts. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const YEAR = 60 * 60 * 24 * 365;

export async function POST(request: Request) {
  if (!ownerConfigured()) return NextResponse.json({ error: "OWNER_KEY isn't set in Vercel yet." }, { status: 503 });
  const { key } = (await request.json().catch(() => ({}))) as { key?: unknown };
  if (typeof key !== "string" || !isOwnerKey(key)) {
    // Slow enough that guessing is hopeless against any decent key.
    await new Promise((r) => setTimeout(r, 1000));
    return NextResponse.json({ error: "That isn't the key." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  const base = { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: YEAR } as const;
  res.cookies.set(OWNER_COOKIE, ownerToken(), { ...base, httpOnly: true });
  res.cookies.set(OWNER_HINT, "1", base);
  return res;
}

export function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(OWNER_COOKIE);
  res.cookies.delete(OWNER_HINT);
  return res;
}
