import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

/**
 * Is this browser the owner's? (2027-01-01: past seasons are his, not every visitor's.)
 *
 * One person, so one key rather than accounts: OWNER_KEY in Vercel's environment variables,
 * typed once per device on /owner. The browser then holds a cookie derived from the key,
 * never the key itself, and changing OWNER_KEY signs every device out. With no OWNER_KEY set
 * nobody is the owner, so private pages stay closed.
 *
 * Server only. The menus read OWNER_HINT instead (lib/ownerCookie.ts), which grants nothing.
 */
export const OWNER_COOKIE = "fbb_owner";

const ownerKey = () => process.env.OWNER_KEY?.trim() ?? "";
const digest = (text: string, key: string) => createHmac("sha256", key).update(text).digest();

export const ownerConfigured = () => ownerKey().length > 0;

/** The cookie's value for the key in force. */
export const ownerToken = () => digest("fbb-owner-v1", ownerKey()).toString("base64url");

/** Hashed first, so the comparison takes the same time whatever was typed. */
function same(a: string, b: string): boolean {
  return timingSafeEqual(digest(a, "compare"), digest(b, "compare"));
}

export const isOwnerKey = (typed: string) => ownerConfigured() && same(typed.trim(), ownerKey());

export async function isOwner(): Promise<boolean> {
  // Cookies first, and uncaught: reading them is what tells Next to render the page per visitor.
  const token = (await cookies()).get(OWNER_COOKIE)?.value ?? "";
  return ownerConfigured() && same(token, ownerToken());
}

/**
 * The key in the owner's private Claude address (/api/mcp?key=...), which answers about his
 * league. Not the cookie's value, so the address can't unlock the site's private pages.
 */
export const mcpKey = {
  value: () => digest("fbb-mcp-v1", ownerKey()).toString("base64url").slice(0, 32),
  matches: (given: string) => ownerConfigured() && given.length > 0 && same(given, mcpKey.value()),
};
