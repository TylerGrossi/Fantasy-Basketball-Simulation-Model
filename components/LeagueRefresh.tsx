"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { isSleeper } from "@/lib/formatClient";

/**
 * Keeps a Sleeper league's pages current: the server renders them with Sleeper's latest
 * scores, so staying live is asking for the page again. Every 90 s like the ESPN poll, and
 * only while the tab is in view. Does nothing on the ESPN league, which polls /api/live.
 */
export default function LeagueRefresh() {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (!document.hidden && isSleeper()) router.refresh();
    };
    const id = setInterval(tick, 90_000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
