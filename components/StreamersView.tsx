"use client";

import { useMemo, useRef, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { analyzeStreamers } from "@/lib/streamers";
import { evaluatePlan } from "@/lib/planner";
import { matchupOutcome } from "@/lib/probability";
import { gamesPerWeek, type SeasonPack } from "@/lib/seasonOdds";
import { dayLabel } from "@/lib/dates";
import { usePlanPrep } from "@/lib/usePlanPrep";
import { tryouts, useTryouts } from "@/lib/tryouts";
import { shownValue, valueLabel, words } from "@/lib/format";
import { useMoveOdds } from "@/lib/useMoveOdds";
import LiveBadge from "./LiveBadge";
import PlayerLink from "./PlayerLink";

/**
 * STREAMERS as a schedule (owner, 2026-12-20, third rework: "I like the schedule, but I
 * don't like the way we test people"; no KPI tiles, no category table).
 *
 * Built the way the schedule-grid tools work (Hashtag Basketball's streaming grid,
 * Basketball Monster / Rotowire schedule grids): days across the top, one free agent per
 * row, and each day's cell says whether he would START for you that night. The day
 * headers carry your open lineup spots, so the light nights are the first thing you see;
 * tapping a day keeps only the players who play it. Each row ends in four numbers, the
 * drop that makes room, and Try, which puts him on the Week Planner's grid to test against
 * your roster (lib/tryouts.ts).
 *
 * Starts and Win come from the planner engine (lib/planner.ts evaluatePlan), so a row here
 * and the same try-out on the planner always agree. Δ Value and Δ Playoff (owner,
 * 2027-01-01) look past this week: the pickup's Value less the drop's for the weeks ahead, and the season engine's change in your playoff chance (lib/useMoveOdds.ts).
 * analyzeStreamers only picks each pickup's drop.
 */

interface Props {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  teamId: number;
  /** false = freeze on the snapshot, never fetch (?demo=1). */
  live?: boolean;
  /** This matchup's acquisitions, used of allowed. */
  acq?: AcquisitionSummary;
  /** The season engine's inputs (a typical week's games, for the season guard). */
  season?: SeasonPack | null;
}

const PAGE = 25;
type SortKey = "starts" | "win" | "value" | "playoff";

export default function StreamersView({
  league,
  matchup,
  isHome,
  teamId,
  live: liveEnabled = true,
  acq,
  season,
}: Props) {
  const { live, you, rule, settings, win, youMoments, oppMoments, ir, prep } = usePlanPrep(
    league,
    matchup,
    isHome,
    teamId,
    liveEnabled
  );
  const tried = useTryouts();
  // One counted game a week: points gained, not nights started (lib/oneGame.ts).
  const oneGame = !!league.format?.oneGame;
  const t = words(league);
  const protect = useMemo(() => new Set(settings.untouchables), [settings.untouchables]);

  const [query, setQuery] = useState("");
  const [days, setDays] = useState<string[]>([]);
  const [safe, setSafe] = useState(true);
  const [sort, setSort] = useState<SortKey>("win");
  const [all, setAll] = useState(false);

  // No moves: the plan engine's own baseline, the same one the Week Planner starts from.
  const base = useMemo(() => evaluatePlan(prep, []), [prep]);
  const baseWin = useMemo(() => matchupOutcome(league, base.moments, oppMoments).win, [league, base.moments, oppMoments]);
  const open = (d: string) => {
    const x = base.perDay.find((p) => p.date === d);
    return x ? Math.max(0, win.slots - x.started) : 0;
  };

  // Each pickup's drop: the most this week, among drops that cost nothing over the season
  // when "Keep my season safe" is on (lib/streamers.ts pick).
  const picks = useMemo(() => {
    const poolNames = new Set(prep.pool.keys());
    const candidates = { ...league, freeAgents: league.freeAgents.filter((f) => poolNames.has(f.name)) };
    return analyzeStreamers(candidates, you.players, youMoments, oppMoments, {
      hasOpenSpot: settings.hasOpenSpot,
      untouchables: new Set([...protect, ...ir]),
      daily: { dates: win.dates, teams: win.teams, slots: win.slots, rule },
      horizon: {
        weeks: Math.max(0, (league.regularSeasonWeeks ?? 0) - league.period),
        gamesPerWeek: season ? gamesPerWeek(season.inputs) : 3.5,
      },
      pick: safe ? "safe" : "week",
    }).results;
  }, [league, prep.pool, you.players, youMoments, oppMoments, settings.hasOpenSpot, protect, ir, win.dates, win.teams, win.slots, rule, season, safe]);

  // Your roster's values for the weeks ahead (the season engine's lines). This week's row of
  // a player who is OUT carries a cut-down line: Jalen Johnson read 14.5 points a game, not
  // 20.5, which made every pickup look like an upgrade on him.
  const seasonValue = useMemo(
    () => new Map(season?.inputs.teams.find((x) => x.id === teamId)?.players.map((p) => [p.name, p.value]) ?? []),
    [season, teamId]
  );

  // The schedule rows: each pickup with his drop, scored by the planner from the first day
  // a move made now counts.
  const rows = useMemo(() => {
    const first = win.dates[0];
    if (!first) return [];
    return picks.map((r) => {
      const e = evaluatePlan(prep, [{ id: "", kind: "add", date: first, add: r.add.name, drop: r.drop?.name ?? null }]);
      const me = e.rows.find((x) => x.name === r.add.name);
      const dropped = r.drop ? (seasonValue.get(r.drop.name) ?? r.drop.value) : 0;
      return {
        key: `${r.add.name}|${r.drop?.name ?? ""}`,
        add: r.add,
        name: r.add.name,
        team: r.add.nbaTeam,
        drop: r.drop?.name ?? null,
        plays: me?.playing ?? new Set<string>(),
        starts: me?.starts ?? new Set<string>(),
        fpg: t.points ? r.add.avg[league.stats.indexOf("FPTS")] : 0,
        gained: t.points ? round1(e.expectedCats - base.expectedCats) : e.started - base.started,
        moments: e.moments,
        win: matchupOutcome(league, e.moments, oppMoments).win,
        // An open spot costs nobody, so the pickup brings his own value.
        value: r.add.value == null || dropped == null ? null : r.drop ? r.add.value - dropped : shownValue(league.format, r.add.value),
      };
    });
  }, [picks, prep, base.started, base.expectedCats, t.points, league, oppMoments, win.dates, seasonValue]);

  const q = foldName(query.trim());
  const byWin = rows
    .filter((r) => days.every((d) => r.plays.has(d)))
    .filter((r) => !q || foldName(r.name).includes(q))
    .sort((a, b) => b.win - a.win || b.gained - a.gained);
  const top = <T,>(list: T[]) => (all || q ? list : list.slice(0, PAGE));

  const tableRef = useRef<HTMLDivElement>(null);
  const odds = useMoveOdds({
    league,
    season,
    teamId,
    oppId: matchup.homeId === teamId ? matchup.awayId : matchup.homeId,
    you: base.moments,
    opp: oppMoments,
    moves: rows,
    first: top(byWin).map((r) => r.key),
    near: tableRef,
    ready: win.today != null,
  });
  const score = (r: (typeof rows)[number]) =>
    sort === "starts" ? r.gained : sort === "value" ? (r.value ?? -Infinity) : sort === "playoff" ? (odds.get(r.key) ?? -Infinity) : r.win;
  // Ties keep the win order. The playoff order waits for every row, so none jump about.
  const filtered = sort === "playoff" && !odds.done ? byWin : [...byWin].sort((a, b) => score(b) - score(a) || 0);
  const shown = top(filtered);

  if (!league.weekSchedule || win.dates.length === 0 || rows.length === 0) {
    return (
      <>
        <LiveBadge {...live} generatedAt={league.generatedAt} />
        <p className="caption">
          No free agent has a game left this matchup, so there is nothing to stream.
          {league.seasonOver ? " The season is over." : ""}
        </p>
      </>
    );
  }

  const toggleDay = (d: string) => setDays((xs) => (xs.includes(d) ? xs.filter((x) => x !== d) : [...xs, d]));
  const head = (key: SortKey, label: string, title: string) => (
    <th className="num" aria-sort={sort === key ? "descending" : undefined}>
      <button type="button" className="th-sort" onClick={() => setSort(key)} title={title}>
        {sort === key && <span aria-hidden="true">▾</span>}
        {label}
      </button>
    </th>
  );
  const addsLeft = acq ? Math.max(0, acq.max - acq.used) : null;

  return (
    <>
      <LiveBadge {...live} generatedAt={league.generatedAt} />
      <div className="fs-bar">
        <input
          type="search"
          className="field fs-search"
          placeholder="Find a free agent"
          aria-label="Find a free agent"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="check" title="Only drop a player the pickup is at least as good as over the rest of the season">
          <input type="checkbox" checked={safe} onChange={(e) => setSafe(e.target.checked)} />
          Keep my season safe
        </label>
        <span className="fs-meta">
          {addsLeft != null && `${addsLeft} add${addsLeft === 1 ? "" : "s"} left this week · `}
          {win.rosterLocked ? "today is locked · " : ""}
          tap a day to filter
        </span>
      </div>

      <div className="table-scroll" ref={tableRef}>
        <table className="sheet fs-table sticky-1">
          <thead>
            <tr>
              <th className="fs-name">Free agent</th>
              {win.dates.map((d) => {
                const n = oneGame ? 0 : open(d);
                const on = days.includes(d);
                return (
                  <th key={d} className="fs-day">
                    <button
                      type="button"
                      className={`fs-dayb${on ? " on" : ""}${n > 0 ? " has-open" : ""}`}
                      aria-pressed={on}
                      title={`${oneGame ? "" : `${n} open lineup spot${n === 1 ? "" : "s"} for you on ${dayLabel(d)}. `}Tap to show only players with a game that day.`}
                      onClick={() => toggleDay(d)}
                    >
                      <span>{dayLabel(d).split(" ")[0]}</span>
                      {!oneGame && <span className="fs-open">{n > 0 ? `${n} open` : "full"}</span>}
                    </button>
                  </th>
                );
              })}
              {t.points && <th className="num" title="Fantasy points a game"><span className="th-sort">FP/G</span></th>}
              {t.points
                ? head("starts", "Points", "Points he adds to your projected week, after the drop")
                : head("starts", "Starts", "Games he adds to your lineup, after the drop and anyone he pushes to the bench")}
              {head("win", "Win", `Change in your chance of winning this matchup, in points (now ${(baseWin * 100).toFixed(1)}%)`)}
              {head(
                "value",
                `Δ ${valueLabel(league.format)}`,
                t.points ? "His fantasy points a game minus the dropped player's" : "His Value minus the dropped player's, over the weeks ahead"
              )}
              {odds.has && head("playoff", "Δ Playoff", "Change in your chance of making the playoffs, in points, with him on your roster instead of the dropped player")}
              <th className="fs-drop">Drops</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.name}>
                <td className="fs-name">
                  <PlayerLink name={r.name} /> <span className="fs-team">{r.team}</span>
                </td>
                {win.dates.map((d) => {
                  const opp = win.teams[r.team]?.[d];
                  const cls = !opp ? "fs-none" : r.starts.has(d) ? "fs-start" : oneGame ? "" : "fs-sit";
                  return (
                    <td
                      key={d}
                      className={`fs-cell ${cls}`}
                      title={!opp ? "No game" : r.starts.has(d) ? `Starts for you vs ${opp}` : oneGame ? `Plays vs ${opp}, but would not make your lineup` : `Plays vs ${opp}, but your lineup is full`}
                    >
                      {opp ?? ""}
                    </td>
                  );
                })}
                {t.points && <td className="num mono">{r.fpg.toFixed(1)}</td>}
                <Delta v={r.gained} dp={t.points ? t.dp : 0} />
                <Delta v={(r.win - baseWin) * 100} />
                <Delta v={r.value} />
                {odds.has && <Delta v={odds.get(r.key)} wait="…" />}
                <td className="fs-drop">{r.drop ?? <em>open spot</em>}</td>
                <td className="fs-try">
                  <button
                    type="button"
                    className="dg-btn sm"
                    disabled={tried.includes(r.name)}
                    onClick={() => {
                      tryouts.add(r.name);
                      document.getElementById("planner")?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                  >
                    {tried.includes(r.name) ? "Trying" : "Try"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filtered.length === 0 ? (
        <p className="caption">
          {q ? `No free agent named "${query.trim()}" has a game left.` : `No free agent plays on all of ${days.map(dayLabel).join(", ")}.`}
        </p>
      ) : (
        !q &&
        filtered.length > PAGE && (
          <button type="button" className="dg-btn fs-more" onClick={() => setAll((v) => !v)}>
            {all ? `Show top ${PAGE}` : `Show all ${filtered.length}`}
          </button>
        )
      )}
    </>
  );
}

const round1 = (v: number) => Math.round(v * 10) / 10 || 0;

/** A change, signed and colored by what it reads as once rounded. */
function Delta({ v, dp = 1, wait = "–" }: { v: number | null; dp?: number; wait?: string }) {
  if (v == null) return <td className="num mono">{wait}</td>;
  const x = Number(v.toFixed(dp));
  return (
    <td className={`num mono ${x > 0 ? "fs-up" : x < 0 ? "fs-down" : ""}`}>
      {x > 0 ? "+" : x < 0 ? "−" : ""}
      {Math.abs(x).toFixed(dp)}
    </td>
  );
}

/** Lower case, accents off: "jokic" finds Jokić. */
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
