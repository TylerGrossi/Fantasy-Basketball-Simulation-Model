"use client";

import { FORMAT_COOKIE } from "./format";
import { ownerHint } from "./ownerCookie";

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

/** A visitor's league, Sleeper or ESPN, by id, or "": its own roster, so its own saved settings. */
export const pickedLeagueId = () => /^(?:sleeper|espn):(\d+)/.exec(formatCookie())?.[1] ?? "";

export const isSleeper = () => formatCookie().startsWith("sleeper:");

/** No league of their own yet: what shows is the made-up sample (lib/loadLeague.ts). */
export const onSample = () => !ownerHint() && !pickedLeagueId();

/**
 * Keep a pick, for every page to render by, and mark the page for the sample bar. "" is no
 * league picked. The layout's script sets the same mark before first paint.
 */
export function saveFormat(value: string) {
  document.cookie = `${FORMAT_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=${value ? 31_536_000 : 0}; samesite=lax`;
  markSample();
}

export const markSample = () => document.documentElement.toggleAttribute("data-sample", onSample());
