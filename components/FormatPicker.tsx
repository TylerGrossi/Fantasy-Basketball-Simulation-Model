"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  ALL_CATEGORIES, encodeManual, KIND_LABELS, POINT_STATS, PRESETS, SAMPLE, SLOT_OPTIONS, STAT_LABELS,
  type FormatKind, type LeagueFormat,
} from "@/lib/format";
import { saveFormat } from "@/lib/formatClient";
import LeagueSearch, { Rules } from "./LeagueSearch";

/**
 * Settings' League section: find a league or a scoring format, or type one in. The pick is a
 * cookie (lib/format.ts) because every page scores itself on the server. With none, the owner
 * has his own league and anyone else the sample (lib/loadLeague.ts).
 */
export default function FormatPicker({
  format,
  leagueName,
  error,
  owner,
}: {
  format?: LeagueFormat;
  leagueName: string;
  error?: string;
  owner: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const sample = format?.leagueId === SAMPLE;
  const own = !format || (format.platform === "espn" && (!format.leagueId || sample));

  function choose(value: string) {
    saveFormat(value);
    start(() => router.refresh());
  }

  function presets(q: string) {
    const terms = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (/[/.]/.test(q) || /^\d{4,}$/.test(q.trim())) return [];
    return PRESETS.filter((p) => {
      const text = `${p.name} ${KIND_LABELS[p.kind]} ${p.kind} head to head category categories cat rotisserie`.toLowerCase();
      return terms.every((t) => text.includes(t));
    }).map((p) => (
      <li key={p.id} className="fmt-row">
        <div className="fmt-main">
          <strong>{p.name}</strong>
          <Rules format={p} />
        </div>
        <button type="button" className={`chip${format?.id === p.id ? " chip-on" : ""}`} disabled={busy} onClick={() => choose(p.id)}>
          {format?.id === p.id ? "In use" : "Use"}
        </button>
      </li>
    ));
  }

  return (
    <>
      <h2>League</h2>
      {error && (
        <p className="notice" role="alert">
          {error}.{owner ? " Showing your ESPN league." : ""}
        </p>
      )}
      <div className="fmt-now">
        <div>
          <strong>{leagueName}</strong>
          <span className="fmt-kind">
            {format ? KIND_LABELS[format.kind] : KIND_LABELS.each}
            {format && format.platform === "espn" && !format.leagueId ? ` · ${format.name}` : ""}
            {format?.oneGame ? " · one game a week" : ""}
          </span>
        </div>
        {owner && (format || error) && (
          <button type="button" className="chip" onClick={() => choose("")} disabled={busy}>
            Back to my ESPN league
          </button>
        )}
        {!owner && (!sample || error) && (
          <button type="button" className="chip" onClick={() => choose(SAMPLE)} disabled={busy}>
            Use the sample league
          </button>
        )}
      </div>

      <LeagueSearch placeholder="ESPN or Sleeper league link, or a format" busy={busy} pick={choose} more={presets} />

      <details className="fmt-manual" open={format?.id === "manual"}>
        <summary>Enter it manually</summary>
        <Manual key={format?.id ?? "home"} start={own ? format : undefined} busy={busy} apply={(f) => choose(encodeManual(f))} />
      </details>
    </>
  );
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
