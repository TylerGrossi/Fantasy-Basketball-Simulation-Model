"use client";

import { useMemo, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { analyzeStreamers } from "@/lib/streamers";
import { evaluatePlan } from "@/lib/planner";
import { matchupOutcome } from "@/lib/probability";
import { gamesPerWeek, type SeasonPack } from "@/lib/seasonOdds";
import { dayLabel } from "@/lib/dates";
import { usePlanPrep } from "@/lib/usePlanPrep";
import { tryouts, useTryouts } from "@/lib/tryouts";
import { words } from "@/lib/format";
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
 * tapping a day keeps only the players who play it. Each row ends in two numbers (starts
 * gained, win chance change), the drop that makes room, and Try, which puts him on the
 * Week Planner's grid to test against your roster (lib/tryouts.ts).
 *
 * Every number comes from the planner engine (lib/planner.ts evaluatePlan), so a row here
 * and the same try-out on the planner always agree. analyzeStreamers only picks each
 * pickup's drop.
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
type SortKey = "win" | "starts";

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

  // The schedule rows: each pickup with his drop, scored by the planner from the first day
  // a move made now counts.
  const rows = useMemo(() => {
    const first = win.dates[0];
    if (!first) return [];
    return picks.map((r) => {
      const e = evaluatePlan(prep, [{ id: "", kind: "add", date: first, add: r.add.name, drop: r.drop?.name ?? null }]);
      const me = e.rows.find((x) => x.name === r.add.name);
      return {
        name: r.add.name,
        team: r.add.nbaTeam,
        drop: r.drop?.name ?? null,
        plays: me?.playing ?? new Set<string>(),
        starts: me?.starts ?? new Set<string>(),
        fpg: t.points ? r.add.avg[league.stats.indexOf("FPTS")] : 0,
        gained: t.points ? round1(e.expectedCats - base.expectedCats) : e.started - base.started,
        win: matchupOutcome(league, e.moments, oppMoments).win,
      };
    });
  }, [picks, prep, base.started, base.expectedCats, t.points, league, oppMoments, win.dates]);

  const q = foldName(query.trim());
  const filtered = rows
    .filter((r) => days.every((d) => r.plays.has(d)))
    .filter((r) => !q || foldName(r.name).includes(q))
    .sort((a, b) =>
      sort === "starts" ? b.gained - a.gained || b.win - a.win : b.win - a.win || b.gained - a.gained
    );
  const shown = all || q ? filtered : filtered.slice(0, PAGE);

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
  const pts = (w: number) => {
    const v = Math.round((w - baseWin) * 1000) / 10;
    return `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)}`;
  };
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

      <div className="table-scroll">
        <table className="sheet fs-table">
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
              {t.points && <th className="num" title="Fantasy points a game">FP/G</th>}
              <th className="num">
                <button type="button" className="th-sort" onClick={() => setSort("starts")} title={t.points ? "Points he adds to your projected week, after the drop" : "Games he adds to your lineup, after the drop and anyone he pushes to the bench"}>
                  {t.points ? "Points" : "Starts"}{sort === "starts" ? " ▾" : ""}
                </button>
              </th>
              <th className="num">
                <button type="button" className="th-sort" onClick={() => setSort("win")} title={`Change in your chance of winning this matchup, in points (now ${(baseWin * 100).toFixed(1)}%)`}>
                  Win{sort === "win" ? " ▾" : ""}
                </button>
              </th>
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
                <td className={`num mono ${r.gained > 0 ? "fs-up" : r.gained < 0 ? "fs-down" : ""}`}>
                  {r.gained > 0 ? "+" : ""}
                  {t.points ? r.gained.toFixed(t.dp) : r.gained}
                </td>
                <td className={`num mono ${r.win - baseWin > 0.0005 ? "fs-up" : r.win - baseWin < -0.0005 ? "fs-down" : ""}`}>
                  {pts(r.win)}
                </td>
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

/** Lower case, accents off: "jokic" finds Jokić. */
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
