"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  ALL_CATEGORIES, encodeManual, FORMAT_COOKIE, KIND_LABELS, POINT_STATS, PRESETS, SLOT_OPTIONS, STAT_LABELS,
  type FormatKind, type LeagueFormat,
} from "@/lib/format";
import type { LookupResult } from "@/app/api/league-lookup/route";

/**
 * Settings' League section: find a format by name, link or username, or type one in. The
 * pick is a cookie (lib/format.ts) because every page scores itself on the server; clearing
 * it is the site's own league again.
 */
export default function FormatPicker({ format, leagueName, error }: { format?: LeagueFormat; leagueName: string; error?: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<LookupResult[] | null>(null);
  const [note, setNote] = useState("");
  const [searching, setSearching] = useState(false);
  const [team, setTeam] = useState<Record<string, number>>({});

  function choose(value: string) {
    document.cookie = `${FORMAT_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=${value ? 31_536_000 : 0}; samesite=lax`;
    start(() => router.refresh());
  }

  const terms = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const isLink = /[/.]/.test(q) || /^\d{12,}$/.test(q.trim());
  const presets = isLink
    ? []
    : PRESETS.filter((p) => {
        const text = `${p.name} ${KIND_LABELS[p.kind]} ${p.kind} head to head category categories cat rotisserie`.toLowerCase();
        return terms.every((t) => text.includes(t));
      });

  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setNote("");
    try {
      const res = await fetch(`/api/league-lookup?q=${encodeURIComponent(q.trim())}`);
      const data = (await res.json()) as { results: LookupResult[]; error?: string };
      setFound(data.results);
      if (data.error) setNote(data.error);
      else if (!data.results.length && !presets.length) setNote("Nothing found. Paste a Sleeper or ESPN league link, or enter it manually.");
    } catch {
      setNote("Couldn't search right now.");
    } finally {
      setSearching(false);
    }
  }

  return (
    <>
      <h2>League</h2>
      <div className="fmt-now">
        <div>
          <strong>{leagueName}</strong>
          <span className="fmt-kind">
            {format ? KIND_LABELS[format.kind] : KIND_LABELS.each}
            {format && format.platform === "espn" ? ` · ${format.name}` : ""}
            {format?.oneGame ? " · one game a week" : ""}
          </span>
        </div>
        {(format || error) && (
          <button type="button" className="chip" onClick={() => choose("")} disabled={busy}>
            Back to my ESPN league
          </button>
        )}
      </div>
      {error && <p className="notice">Couldn&rsquo;t load the league you picked: {error}. Showing your ESPN league.</p>}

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
          placeholder="ESPN points, 9-category, Sleeper link or username"
          aria-label="Find a league or scoring format"
        />
        <button type="submit" className="chip chip-on" disabled={searching || !q.trim()}>
          {searching ? "Searching" : "Search"}
        </button>
      </form>
      {note && <p className="caption">{note}</p>}

      <ul className="fmt-list">
        {(found ?? []).map((r) => {
          const pick = team[r.value] ?? r.mine;
          return (
            <li key={r.value} className="fmt-row">
              <div className="fmt-main">
                <strong>{r.name}</strong>
                <span className="fmt-kind">
                  {r.source} · {r.kind}
                  {r.teams ? ` · ${r.teams.length} teams` : " · your teams"}
                </span>
                <Rules format={r.format} />
                {r.unsupported.length > 0 && <span className="fmt-kind">Not counted: {r.unsupported.join(", ")}</span>}
              </div>
              {r.teams && (
                <select
                  className="field field-select"
                  value={pick ?? ""}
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
              )}
              <button
                type="button"
                className="chip chip-on"
                disabled={busy || (!!r.teams && pick == null)}
                onClick={() => choose(r.teams ? `${r.value}:${pick}` : r.value)}
              >
                Use
              </button>
            </li>
          );
        })}
        {presets.map((p) => (
          <li key={p.id} className="fmt-row">
            <div className="fmt-main">
              <strong>{p.name}</strong>
              <Rules format={p} />
            </div>
            <button type="button" className={`chip${format?.id === p.id ? " chip-on" : ""}`} disabled={busy} onClick={() => choose(p.id)}>
              {format?.id === p.id ? "In use" : "Use"}
            </button>
          </li>
        ))}
      </ul>

      <details className="fmt-manual" open={format?.id === "manual"}>
        <summary>Enter it manually</summary>
        <Manual key={format?.id ?? "home"} start={format?.platform === "espn" ? format : undefined} busy={busy} apply={(f) => choose(encodeManual(f))} />
      </details>
    </>
  );
}

/** "PTS 1 · REB 1.2 · TO -1", or the categories. */
function Rules({ format }: { format: LeagueFormat }) {
  const text = format.weights
    ? POINT_STATS.filter((k) => format.weights![k]).map((k) => `${k} ${format.weights![k]}`).join(" · ")
    : (format.categories ?? []).join(" · ");
  return <span className="fmt-rules mono">{text}</span>;
}

const DEFAULT_SLOTS: Record<string, number> = { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, G: 1, F: 1, UTIL: 3, Bench: 3, IR: 3 };

function Manual({ start, busy, apply }: { start?: LeagueFormat; busy: boolean; apply: (f: LeagueFormat) => void }) {
  const [name, setName] = useState(start?.id === "manual" ? start.name : "");
  const [kind, setKind] = useState<FormatKind>(start?.kind ?? "points");
  const [weights, setWeights] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(start?.weights ?? PRESETS[0].weights!).map(([k, v]) => [k, String(v)]))
  );
  const [cats, setCats] = useState<string[]>(start?.categories ?? ["FG%", "FT%", "3PM", "REB", "AST", "STL", "BLK", "TO", "PTS"]);
  const [slots, setSlots] = useState<Record<string, number>>(
    start?.slots ? Object.fromEntries(SLOT_OPTIONS.map((s) => [s, start.slots!.filter((x) => x === s).length])) : DEFAULT_SLOTS
  );
  const [playoffs, setPlayoffs] = useState(start?.playoffTeams ?? 4);

  const parsed = Object.fromEntries(POINT_STATS.map((k) => [k, Number(weights[k])] as const).filter(([, v]) => Number.isFinite(v) && v !== 0));
  const scores = kind === "points" ? Object.keys(parsed).length > 0 : cats.length > 0;
  const starters = SLOT_OPTIONS.filter((s) => s !== "Bench" && s !== "IR").reduce((a, s) => a + (slots[s] || 0), 0);

  return (
    <form
      className="fmt-form"
      onSubmit={(e) => {
        e.preventDefault();
        apply({
          id: "manual", platform: "espn", name: name.trim() || "Manual", kind,
          ...(kind === "points" ? { weights: parsed } : { categories: ALL_CATEGORIES.filter((c) => cats.includes(c)) }),
          slots: SLOT_OPTIONS.flatMap((s) => Array.from({ length: slots[s] || 0 }, () => s)),
          playoffTeams: playoffs,
        });
      }}
    >
      <div className="fmt-line">
        <label>
          <span className="eyebrow">Name</span>
          <input className="field" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="My league" />
        </label>
        <label>
          <span className="eyebrow">Scoring</span>
          <select className="field field-select" value={kind} onChange={(e) => setKind(e.target.value as FormatKind)}>
            {(Object.keys(KIND_LABELS) as FormatKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        {kind !== "roto" && (
          <label>
            <span className="eyebrow">Playoff teams</span>
            <select className="field field-select" value={playoffs} onChange={(e) => setPlayoffs(Number(e.target.value))}>
              {[4, 6, 8].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {kind === "points" ? (
        <fieldset className="fmt-grid">
          <legend className="eyebrow">Points per stat</legend>
          {POINT_STATS.map((k) => (
            <label key={k} title={STAT_LABELS[k]}>
              <span>{STAT_LABELS[k]}</span>
              <input
                className="field mono"
                type="number"
                step="any"
                inputMode="decimal"
                value={weights[k] ?? ""}
                onChange={(e) => setWeights({ ...weights, [k]: e.target.value })}
                placeholder="0"
              />
            </label>
          ))}
        </fieldset>
      ) : (
        <fieldset className="fmt-cats">
          <legend className="eyebrow">Categories</legend>
          <div className="chips">
            {ALL_CATEGORIES.map((c) => {
              const on = cats.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  className={`chip${on ? " chip-on" : ""}`}
                  aria-pressed={on}
                  onClick={() => setCats(on ? cats.filter((x) => x !== c) : [...cats, c])}
                >
                  {c}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      <fieldset className="fmt-grid fmt-slots">
        <legend className="eyebrow">Roster spots</legend>
        {SLOT_OPTIONS.map((s) => (
          <label key={s}>
            <span>{s}</span>
            <input
              className="field mono"
              type="number"
              min={0}
              max={15}
              value={slots[s] ?? 0}
              onChange={(e) => setSlots({ ...slots, [s]: Math.max(0, Math.min(15, Math.floor(Number(e.target.value) || 0))) })}
            />
          </label>
        ))}
      </fieldset>
      <button type="submit" className="chip chip-on" disabled={busy || !scores || !starters}>
        Use this format
      </button>
    </form>
  );
}
