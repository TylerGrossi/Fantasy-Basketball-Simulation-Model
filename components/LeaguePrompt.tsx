"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { SAMPLE } from "@/lib/format";
import { saveFormat } from "@/lib/formatClient";
import LeagueSearch from "./LeagueSearch";

/** The home page's first visit: whose league? (2027-01-01: the site used to open on the owner's.) */
export default function LeaguePrompt() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const open = (value: string) => {
    saveFormat(value);
    start(() => {
      router.push("/league");
      router.refresh();
    });
  };
  return (
    <section className="lg-prompt" aria-label="Your league">
      <h2>Load your league</h2>
      <LeagueSearch placeholder="ESPN or Sleeper league link" busy={busy} pick={open} />
      <button type="button" className="lg-look" onClick={() => open(SAMPLE)} disabled={busy}>
        Look around a sample league first
      </button>
    </section>
  );
}
