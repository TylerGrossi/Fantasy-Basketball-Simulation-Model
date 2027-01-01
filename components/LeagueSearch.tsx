"use client";

import { useState, type ReactNode } from "react";
import { POINT_STATS, type LeagueFormat } from "@/lib/format";
import type { LookupResult } from "@/app/api/league-lookup/route";

/**
 * Find a league by its link, id or Sleeper username, pick your team in it, and hand back the
 * value to save (lib/formatClient.ts saveFormat). Settings and the home page's first visit.
 */
export default function LeagueSearch({
  placeholder,
  busy,
  pick,
  more,
}: {
  placeholder: string;
  busy: boolean;
  pick: (value: string) => void;
  /** Rows listed under what was found, for what is typed so far. Null when none match. */
  more?: (q: string) => ReactNode[];
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<LookupResult[] | null>(null);
  const [note, setNote] = useState("");
  const [searching, setSearching] = useState(false);
  const [team, setTeam] = useState<Record<string, number>>({});
  const extra = more?.(q) ?? [];

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setNote("");
    try {
      const res = await fetch(`/api/league-lookup?q=${encodeURIComponent(q.trim())}`);
      const data = (await res.json()) as { results: LookupResult[]; error?: string };
      setFound(data.results);
      if (data.error) setNote(`${data.error}.`);
      else if (!data.results.length && !extra.length) setNote("Nothing found. Paste an ESPN or Sleeper league link, or a Sleeper username.");
    } catch {
      setNote("Couldn't search right now.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <>
      <form className="fmt-search" onSubmit={search}>
        <input
          className="field"
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setFound(null);
            setNote("");
          }}
          placeholder={placeholder}
          aria-label="Find your league"
        />
        <button type="submit" className="chip chip-on" disabled={searching || !q.trim()}>
          {searching ? "Searching" : "Search"}
        </button>
      </form>
      {note && (
        <p className="caption" role="alert">
          {note}
        </p>
      )}
      {((found?.length ?? 0) > 0 || extra.length > 0) && (
        <ul className="fmt-list">
          {(found ?? []).map((r) => {
            const mine = team[r.value] ?? r.mine;
            return (
              <li key={r.value} className="fmt-row">
                <div className="fmt-main">
                  <strong>{r.name}</strong>
                  <span className="fmt-kind">
                    {r.source} · {r.kind} · {r.teams.length} teams
                  </span>
                  <Rules format={r.format} />
                  {r.unsupported.length > 0 && <span className="fmt-kind">Not counted: {r.unsupported.join(", ")}</span>}
                </div>
                <select
                  className="field field-select"
                  value={mine ?? ""}
                  onChange={(e) => setTeam({ ...team, [r.value]: Number(e.target.value) })}
                  aria-label={`Your team in ${r.name}`}
                >
                  <option value="" disabled>
                    Your team
                  </option>
                  {r.teams.map((t) => (
                    <option key={t.rosterId} value={t.rosterId}>
                      {t.name}
                      {t.manager && t.manager !== t.name ? ` (${t.manager})` : ""}
                    </option>
                  ))}
                </select>
                <button type="button" className="chip chip-on" disabled={busy || mine == null} onClick={() => pick(`${r.value}:${mine}${r.tail ?? ""}`)}>
                  Use
                </button>
              </li>
            );
          })}
          {extra}
        </ul>
      )}
    </>
  );
}

/** "PTS 1 · REB 1.2 · TO -1", or the categories. */
export function Rules({ format }: { format: LeagueFormat }) {
  const text = format.weights
    ? POINT_STATS.filter((k) => format.weights![k]).map((k) => `${k} ${format.weights![k]}`).join(" · ")
    : (format.categories ?? []).join(" · ");
  return <span className="fmt-rules mono">{text}</span>;
}
