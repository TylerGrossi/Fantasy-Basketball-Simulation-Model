"use client";

import { FORMAT_COOKIE } from "./format";

/** The picked format's cookie value in this browser, or "" on the site's own league. */
export function formatCookie(): string {
  if (typeof document === "undefined") return "";
  const m = new RegExp(`(?:^|; )${FORMAT_COOKIE}=([^;]*)`).exec(document.cookie);
  try {
    return m ? decodeURIComponent(m[1]) : "";
  } catch {
    return "";
  }
}

/**
 * The format as a query for this site's own feeds. They are cached by URL at the edge, so
 * the format has to be IN the URL; the site's own league adds nothing and keeps its URLs.
 */
export function formatQuery(): string {
  const v = formatCookie();
  return v ? `&fmt=${encodeURIComponent(v)}` : "";
}

/** The picked Sleeper league's id, or "": it has its own roster, so its own saved settings. */
export const sleeperLeagueId = () => /^sleeper:(\d+)/.exec(formatCookie())?.[1] ?? "";

export const isSleeper = () => formatCookie().startsWith("sleeper:");
