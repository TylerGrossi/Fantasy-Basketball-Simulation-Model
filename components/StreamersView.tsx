"use client";

import { useEffect, useMemo, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { sideMoments, winPctText } from "@/lib/league";
import { analyzeStreamers } from "@/lib/streamers";
import { gamesPerWeek, makeSeasonEngine, packCurrent, pickupPlayer, type SeasonPack } from "@/lib/seasonOdds";
import { categoryProbabilities } from "@/lib/probability";
import { dayLabel } from "@/lib/dates";
import { useMoveWindow } from "@/lib/useMoveWindow";
import { useProjectedSides } from "@/lib/useLiveSides";
import { useSettings } from "@/lib/useSettings";
import LiveBadge from "./LiveBadge";
import PlayerLink from "./PlayerLink";
import RecLine from "./RecLine";
import FilterBar from "./FilterBar";
import MultiSelect from "./MultiSelect";
import SortableTable, { type SortCol, type SortRow } from "./SortableTable";
import CategoryImpact from "./CategoryImpact";

interface Props {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  teamId: number;
  /** false = freeze on the snapshot, never fetch (?demo=1). */
  live?: boolean;
  /**
   * This matchup's acquisitions, used of allowed — ESPN's "Matchup Acquisition Limit",
   * one per day of the matchup (6 in a six-day week, 7 in a normal one). Absent when the
   * export could not work it out.
   */
  acq?: AcquisitionSummary;
  /** The season engine's inputs for the playoff / title odds (lib/seasonOdds.ts). */
  season?: SeasonPack | null;
}

const SHOWN = ["PTS", "REB", "AST", "3PM", "STL", "BLK"];

/**
 * SCENARIOS (owner, 2026-12-20: "a bunch of scenarios I would like to test"). The
 * question the section answers, picked at the top:
 *   best - the best pickup, each with his best drop (the old table)
 *   add  - "if I add X, what does each drop do?" - every drop for one free agent
 *   drop - "if I have to drop Y, who is the best pickup?" - every pickup for one drop
 * and how the rows are ranked: this week's cats, week + season (Net), or the categories
 * picked under "Need help in".
 */
type Question = "best" | "add" | "drop";
type RankBy = "week" | "net" | "need";

// Every header explains itself on hover (owner, 2026-10-30).
const STREAMER_COLS: SortCol[] = [
  {
    key: "rank",
    label: "#",
    num: true,
    title: "Best move first by this week's ΔCat.",
  },
  { key: "add", label: "Add", title: "The free agent to pick up." },
  { key: "nba", label: "Tm", title: "Team: his NBA team." },
  {
    key: "gl",
    label: "GL",
    num: true,
    title: "Games left: the games he can still play this week if you add him now.",
  },
  {
    key: "netGames",
    label: "ΔG",
    num: true,
    title:
      "Δ games: change in games your lineup actually plays this week: his starts, minus the drop's, minus any starter he pushes to the bench on a full day.",
  },
  { key: "games", label: "Days", title: "The days he plays this week." },
  {
    key: "deltaCats",
    label: "ΔCat",
    num: true,
    title:
      "Δ cats, this week only: how many more categories you are expected to win this matchup if you make the move. +0.30 = about a third of a category.",
  },
  {
    key: "season",
    label: "ΔSzn",
    num: true,
    title:
      "Season Δ cats, the rest of the regular season: how many more categories you are expected to win, in total over every week after this one, with the pickup on your roster instead of the drop. Negative = the drop is the better player, and you lose that much by letting him go.",
  },
  {
    key: "deltaWin",
    label: "ΔWin",
    num: true,
    title: "Δ win %: change in your chance of winning this week's matchup, in percentage points.",
  },
  {
    key: "dPlayoff",
    label: "ΔPO",
    num: true,
    title:
      "Δ playoff: how much the move changes your playoff chance, in percentage points: this week's result and every week after it, with the pickup instead of the drop.",
  },
  {
    key: "dChamp",
    label: "ΔTitle",
    num: true,
    title: "Δ title: how much the move changes your title chance, in percentage points.",
  },
  {
    key: "drop",
    label: "Drop",
    title: "Who to release to make room: the one that leaves you best off this week and for the season.",
  },
  {
    key: "value",
    label: "Val",
    num: true,
    title: "Value: the pickup's season value, the same scale as the Roster and Player Value pages.",
  },
  ...SHOWN.map((s) => ({ key: s, label: s, num: true, title: `The pickup's ${s} per game.` })),
];

const NEED_COL: SortCol = {
  key: "need",
  label: "ΔNeed",
  num: true,
  title:
    "Δ need: change in your win chance summed over the categories under Need help in, in percentage points.",
};

export default function StreamersView({
  league,
  matchup,
  isHome,
  teamId,
  live: liveEnabled = true,
  acq,
  season,
}: Props) {
  // Live totals + each side's projection minus the games those totals already count, with
  // the win probability's lineups (your Bench recommendation, his ESPN lineup) - and the
  // same rule re-seats your week for each move below, so "no move" IS the gauge.
  const { live, you, opp, rule } = useProjectedSides(league, matchup, isHome, teamId, liveEnabled);
  // Persisted in localStorage so protected players and the open-spot flag survive a
  // reload — in the Streamlit version these lived in server session state and were lost
  // whenever the host spun down.
  const [settings, updateSettings] = useSettings();
  const openSpot = settings.hasOpenSpot;
  const untouchable = useMemo(
    () => new Set(settings.untouchables),
    [settings.untouchables]
  );

  const youMoments = useMemo(() => sideMoments(you, live.you), [you, live.you]);
  const oppMoments = useMemo(() => sideMoments(opp, live.opp), [opp, live.opp]);

  // Today, ESPN's roster lock and the days a move made now still affects — shared with
  // the Week Planner (lib/useMoveWindow.ts).
  const { today, rosterLocked, dates: moveDates, teams, slots } = useMoveWindow(
    league,
    live.gameLeft
  );
  /*
   * The games a pickup made NOW could still play: later days, plus today's only while
   * the day is unlocked. Before the first tip-off no game today has started, so every
   * game today is still addable.
   */
  const gameDates = (nbaTeam: string): string[] =>
    Object.keys(league.weekSchedule?.teams[nbaTeam] ?? {})
      .filter((d) => !today || d > today || (d === today && !rosterLocked))
      .sort();
  const pickupLeague = useMemo(() => {
    // Anyone already on either live roster is not a free agent any more, whatever the
    // export (which can be hours old) says.
    const taken = new Set([...(live.youToday ?? []), ...(live.oppToday ?? [])].map((t) => t.name));
    const pool = league.freeAgents.filter((fa) => !taken.has(fa.name));
    if (!today || !league.weekSchedule) return { ...league, freeAgents: pool };
    return {
      ...league,
      freeAgents: pool.map((fa) =>
        league.weekSchedule!.teams[fa.nbaTeam]
          ? { ...fa, gamesLeft: Math.min(fa.gamesLeft, gameDates(fa.nbaTeam).length) }
          : fa
      ),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league, today, rosterLocked, live.youToday, live.oppToday]);
  /*
   * The days a move made now affects, for the day-by-day lineup (lib/streamers.ts
   * DailyLineup): the rest of the week, starting today while the roster is unlocked and
   * tomorrow once it is.
   */
  const daily = useMemo(
    () => (league.weekSchedule ? { dates: moveDates, teams, slots, rule } : undefined),
    [league.weekSchedule, moveDates, teams, slots, rule]
  );

  /*
   * The rest of the season, so a drop is charged for every week after this one (see
   * SeasonHorizon in lib/streamers.ts). 3.5 games is a typical NBA week.
   */
  const horizon = useMemo(
    () => ({
      weeks: Math.max(0, (league.regularSeasonWeeks ?? 0) - league.period),
      // League-wide NBA games per team-week from the exported schedules (the season
      // engine's own inputs), not a constant.
      gamesPerWeek: season ? gamesPerWeek(season.inputs) : 3.5,
    }),
    [league.regularSeasonWeeks, league.period, season]
  );
  /*
   * Never a drop: players you protected, and anyone in an IR slot — dropping him frees
   * an IR spot, not a bench spot, so there is still nowhere to put the pickup.
   */
  const noDrop = useMemo(() => {
    const out = new Set(untouchable);
    for (const t of live.youToday ?? []) if (t.slot === 13) out.add(t.name);
    return out;
  }, [untouchable, live.youToday]);

  // ---- the scenario being asked ----
  const [question, setQuestion] = useState<Question>("best");
  const [rankBy, setRankBy] = useState<RankBy>("week");
  const [need, setNeed] = useState<string[]>([]);
  const [addPick, setAddPick] = useState("");
  const [addQuery, setAddQuery] = useState("");
  const [dropPick, setDropPick] = useState("");
  // Pickups for the "Add a player" picker: everyone with a game left, best value first.
  const addChoices = useMemo(
    () =>
      pickupLeague.freeAgents
        .filter((f) => f.gamesLeft > 0)
        .sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
    [pickupLeague]
  );
  const addShown = useMemo(() => {
    const q = foldName(addQuery.trim());
    return q ? addChoices.filter((f) => foldName(f.name).includes(q)) : addChoices;
  }, [addChoices, addQuery]);
  const addName = addShown.some((f) => f.name === addPick) ? addPick : (addShown[0]?.name ?? "");
  // Drops for the "Drop a player" picker: your roster, least valuable first; an IR-slot
  // player frees no bench spot, so he is not offered.
  const dropChoices = useMemo(() => {
    const ir = new Set((live.youToday ?? []).filter((t) => t.slot === 13).map((t) => t.name));
    return [...you.players].filter((p) => !ir.has(p.name)).sort((a, b) => (a.value ?? 0) - (b.value ?? 0));
  }, [you.players, live.youToday]);
  const dropName = dropChoices.some((p) => p.name === dropPick) ? dropPick : (dropChoices[0]?.name ?? "");

  // Recomputed on every toggle, in milliseconds, with no server round trip. This is the
  // whole point of moving the maths client-side.
  const { baseline, results } = useMemo(
    () =>
      analyzeStreamers(pickupLeague, you.players, youMoments, oppMoments, {
        hasOpenSpot: openSpot,
        untouchables: noDrop,
        daily,
        horizon,
        ...(question === "add" && addName ? { onlyAdd: addName, allDrops: true } : {}),
        ...(question === "drop" && dropName ? { onlyDrop: dropName } : {}),
      }),
    [pickupLeague, you.players, youMoments, oppMoments, openSpot, noDrop, daily, horizon, question, addName, dropName]
  );
  const addsLeft = acq ? Math.max(0, acq.max - acq.used) : null;
  // Your chance in each category now, and each move's change summed over "Need help in".
  const baseProbs = useMemo(
    () => categoryProbabilities(league, youMoments, oppMoments),
    [league, youMoments, oppMoments]
  );
  const needIdx = useMemo(
    () => need.map((c) => league.categories.indexOf(c)).filter((i) => i >= 0),
    [need, league.categories]
  );
  const needGain = useMemo(() => {
    const out = new Map<string, number>();
    if (!needIdx.length) return out;
    for (const r of results) {
      const p = categoryProbabilities(league, r.weekMoments, oppMoments);
      out.set(moveKeyOf(r), needIdx.reduce((a, i) => a + (p[i] - baseProbs[i]) * 100, 0));
    }
    return out;
  }, [results, needIdx, league, oppMoments, baseProbs]);
  const rankKey: RankBy = rankBy === "need" && !needIdx.length ? "week" : rankBy;

  /*
   * GAME DATE filter (owner, 2026-10-29): keep only pickups who play on EVERY picked day —
   * Fri + Sun finds the players who cover both nights. Options are the days a move made
   * now can still affect; a picked day that has since passed or locked drops out.
   */
  const [pickedDays, setPickedDays] = useState<string[]>([]);
  const dayOptions = moveDates.filter((d) =>
    Object.values(league.weekSchedule?.teams ?? {}).some((t) => t[d])
  );
  const activeDays = pickedDays.filter((d) => dayOptions.includes(d));
  const onDays = activeDays.length
    ? results.filter((r) => {
        const plays = new Set(gameDates(r.add.nbaTeam));
        return activeDays.every((d) => plays.has(d));
      })
    : results;
  // Ranked by THIS WEEK's Δ Cats (owner, 2026-11-09): # is that rank and the table opens
  // on it. Ties fall back to analyzeStreamers' Net order (the sort is stable).
  const metric = (r: (typeof results)[number]) =>
    rankKey === "net" ? r.net : rankKey === "need" ? (needGain.get(moveKeyOf(r)) ?? 0) : r.deltaCats;
  const shown = [...onDays].sort((a, b) => metric(b) - metric(a));

  /*
   * PLAYOFF / TITLE ODDS per move (lib/seasonOdds.ts). The engine is built once per
   * roster set; the baseline and each move are then ~10ms apiece, run in small batches
   * after paint so the table appears at once and the odds fill in over about a second.
   */
  const engine = useMemo(() => (season ? makeSeasonEngine(league, season.inputs) : null), [season, league]);
  type Odds = { playoff: number; champ: number };
  const [odds, setOdds] = useState<{ base: Odds; byMove: Map<string, Odds> } | null>(null);
  const moveKey = moveKeyOf;
  useEffect(() => {
    if (!engine || !season) return;
    let alive = true;
    // This week: the export's gauge sides for every team, with YOUR matchup's replaced by
    // the live ones on this page (yours with the move, his as now) - the same sides the
    // gauge shows. Later weeks: the exported rosters, the move applied to yours.
    const exportSides = packCurrent(season);
    const oppId = matchup.homeId === teamId ? matchup.awayId : matchup.homeId;
    const pick = (o: ReturnType<typeof engine.run>) => {
      const m = o.get(teamId);
      return { playoff: m?.playoff ?? 0, champ: m?.champ ?? 0 };
    };
    // A FUTURE week's preview (league.period past the sim's current week, lib/futureWeek.ts):
    // this week stays the export's, and a move starts in the previewed week.
    const future = league.period > season.inputs.currentWeek;
    const thisWeek = future ? exportSides : { ...exportSides, [teamId]: youMoments, [oppId]: oppMoments };
    const base = pick(engine.run({ current: thisWeek }));
    const byMove = new Map<string, Odds>();
    setOdds({ base, byMove: new Map(byMove) });
    const nextWeek = future ? league.period : season.inputs.currentWeek + 1;
    let i = 0;
    let timer = 0 as unknown as ReturnType<typeof setTimeout>;
    const step = () => {
      if (!alive) return;
      for (const end = Math.min(results.length, i + 4); i < end; i++) {
        const r = results[i];
        // The free-agent row's own line and value: the same blend and the same value scale
        // as the rostered players in the season inputs.
        const add = pickupPlayer(
          season.inputs,
          { name: r.add.name, nbaTeam: r.add.nbaTeam, avg: r.add.avg, value: r.add.value ?? season.players[r.add.name]?.value ?? 0 },
          nextWeek
        );
        byMove.set(
          moveKey(r),
          pick(
            engine.run({
              current: future ? exportSides : { ...exportSides, [teamId]: r.weekMoments, [oppId]: oppMoments },
              changes: [{ teamId, drop: r.drop ? [r.drop.name] : [], add: [add], ...(future ? { fromWeek: league.period } : {}) }],
            })
          )
        );
      }
      setOdds({ base, byMove: new Map(byMove) });
      if (i < results.length) timer = setTimeout(step, 0);
    };
    timer = setTimeout(step, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, results, oppMoments, youMoments]);
  // The change this model's simulation measures for the move, in percentage points.
  const shownOdds = (r: (typeof results)[number]) => {
    const o = odds?.byMove.get(moveKey(r));
    if (!o || !odds) return null;
    const dP = o.playoff - odds.base.playoff;
    const dC = o.champ - odds.base.champ;
    return { dP, dC };
  };

  const anyGamesLeft = pickupLeague.freeAgents.some((f) => f.gamesLeft > 0);

  function toggleUntouchable(name: string) {
    const next = new Set(settings.untouchables);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    updateSettings({ untouchables: [...next] });
  }

  // ---- the answer: the call, and the move whose numbers sit under it ----
  // Best pickup: the call is the top move by Net (owner, 2026-11-03). Add / drop: the
  // best row of that scenario by Net too, so a drop is never picked on this week alone.
  const byNet = [...onDays].sort((a, b) => b.net - a.net);
  const call = question === "best" ? results[0] : byNet[0];
  const [picked, setPicked] = useState<string | null>(null);
  const selected =
    shown.find((r) => moveKeyOf(r) === picked) ??
    (call && shown.includes(call) ? call : shown[0]);
  const selOdds = selected ? shownOdds(selected) : null;
  const signed = (v: number, dp: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(dp)}`;
  const pts = (v: number) => `${signed(v, 1)} pts`;
  const tone = (v: number) => (v > 0.05 ? "var(--good)" : v < -0.05 ? "var(--bad)" : undefined);
  const cols = needIdx.length ? [...STREAMER_COLS.slice(0, 7), NEED_COL, ...STREAMER_COLS.slice(7)] : STREAMER_COLS;
  const rankLabel = { week: "this week's cats", net: "week + season", need: "the categories you need" }[rankKey];

  return (
    <>
      <LiveBadge {...live} generatedAt={league.generatedAt} />

      {!anyGamesLeft ? (
        <p className="caption">
          No free agent has games remaining in this matchup window, so there is nothing to
          stream. {league.seasonOver ? "The season is over." : ""}
        </p>
      ) : (
        <>
          {/* 1. The question. */}
          <div className="sx-ask" role="group" aria-label="Scenario">
            <div className="sx-field">
              <span className="eyebrow">Question</span>
              <div className="segmented" role="radiogroup" aria-label="Question">
                {(
                  [
                    ["best", "Best pickup"],
                    ["add", "Add a player"],
                    ["drop", "Drop a player"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={question === k}
                    className={`seg${question === k ? " seg-on" : ""}`}
                    onClick={() => {
                      setQuestion(k);
                      setPicked(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {question === "add" && (
              <div className="sx-field sx-grow">
                <span className="eyebrow">Pickup</span>
                <div className="sx-pick">
                  <input
                    type="search"
                    className="field"
                    placeholder={`Search ${addChoices.length} free agents`}
                    aria-label="Search free agents"
                    value={addQuery}
                    onChange={(e) => {
                      setAddQuery(e.target.value);
                      setAddPick("");
                      setPicked(null);
                    }}
                  />
                  <select
                    className="field field-select"
                    aria-label="Free agent to add"
                    value={addName}
                    onChange={(e) => {
                      setAddPick(e.target.value);
                      setPicked(null);
                    }}
                  >
                    {addShown.map((f) => (
                      <option key={f.name} value={f.name}>
                        {f.name} · {f.nbaTeam} · {f.gamesLeft}g
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            {question === "drop" && (
              <div className="sx-field sx-grow">
                <span className="eyebrow">Drop</span>
                <select
                  className="field field-select"
                  aria-label="Roster player to drop"
                  value={dropName}
                  onChange={(e) => {
                    setDropPick(e.target.value);
                    setPicked(null);
                  }}
                >
                  {dropChoices.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                      {untouchable.has(p.name) ? " (protected)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="sx-field">
              <span className="eyebrow">Rank by</span>
              <div className="segmented" role="radiogroup" aria-label="Rank by">
                {(
                  [
                    ["week", "This week"],
                    ["net", "Week + season"],
                    ["need", "Cats I need"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={rankBy === k}
                    className={`seg${rankBy === k ? " seg-on" : ""}`}
                    onClick={() => setRankBy(k)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {rankBy === "need" && (
              <div className="sx-field">
                <span className="eyebrow">Need help in</span>
                <MultiSelect
                  label="Categories"
                  options={league.categories}
                  selected={need}
                  onChange={setNeed}
                  placeholder="Pick categories"
                />
              </div>
            )}
          </div>

          <FilterBar
            className="controls sx-filters"
            summary={`${activeDays.length ? activeDays.map(dayLabel).join(", ") : "Any day"}${openSpot ? " · open spot" : ""}`}
          >
            <MultiSelect
              label="Plays on"
              options={dayOptions.map(dayLabel)}
              selected={activeDays.map(dayLabel)}
              onChange={(labels) =>
                setPickedDays(dayOptions.filter((d) => labels.includes(dayLabel(d))))
              }
            />
            <label className="check">
              <input
                type="checkbox"
                checked={openSpot}
                onChange={(e) => updateSettings({ hasOpenSpot: e.target.checked })}
              />
              I have an open roster spot
            </label>
            {acq && (
              <span
                className="caption"
                style={{ margin: 0, color: addsLeft === 0 ? "var(--bad)" : undefined }}
              >
                Adds: {acq.used} of {acq.max} used this week
                {addsLeft === 0 ? ", none left" : ""}
              </span>
            )}
            {rosterLocked && (
              <span className="caption" style={{ margin: 0 }}>
                Today&rsquo;s games have started, so a move made now counts from tomorrow.
              </span>
            )}
          </FilterBar>

          {/* 2. The answer. */}
          {question === "best" ? (
            <StreamerCall results={results} addsLeft={addsLeft} />
          ) : call ? (
            <RecLine
              label="Answer"
              tone={call.net > 0 ? "go" : "hold"}
              why={`${signed(call.deltaCats, 2)} cats this week${call.drop ? `, ${signed(-call.seasonCost, 2)} over the season` : ""}; net ${signed(call.net, 2)}`}
            >
              {question === "add" ? (
                <>
                  Add <PlayerLink name={call.add.name} />,{" "}
                  {call.drop ? (
                    <>
                      drop <PlayerLink name={call.drop.name} />
                    </>
                  ) : (
                    "into your open spot"
                  )}
                </>
              ) : (
                <>
                  Drop <PlayerLink name={dropName} /> for <PlayerLink name={call.add.name} />
                </>
              )}
            </RecLine>
          ) : (
            <p className="caption">
              {question === "add"
                ? "That player has no game left you could still use, or there is no one you can drop."
                : "No free agent has a game left to add for that drop."}
            </p>
          )}

          {selected && (
            <div className="sx-answer">
              <p className="sx-sel">
                <span className="eyebrow">{selected === call ? "Recommended move" : "Selected move"}</span>{" "}
                Add <b>{selected.add.name}</b>
                {selected.drop ? (
                  <>
                    , drop <b>{selected.drop.name}</b>
                  </>
                ) : (
                  ", open spot"
                )}
                {selected !== call && call && (
                  <button type="button" className="dg-btn sm sx-reset" onClick={() => setPicked(null)}>
                    Back to recommended
                  </button>
                )}
              </p>
              <div className="metrics metrics-slim sx-tiles">
                <Tile
                  label="Win chance"
                  value={winPctText(selected.win)}
                  sub={`${pts(selected.deltaWinPct)} from ${winPctText(baseline.win)}`}
                  color={tone(selected.deltaWinPct)}
                />
                <Tile
                  label="Expected cats"
                  value={(baseline.expectedCats + selected.deltaCats).toFixed(2)}
                  sub={`${signed(selected.deltaCats, 2)} this week`}
                  color={tone(selected.deltaCats)}
                />
                <Tile
                  label="Started games"
                  value={`${selected.netGames > 0 ? "+" : ""}${Number.isInteger(selected.netGames) ? selected.netGames : selected.netGames.toFixed(1)}`}
                  sub="for your lineup"
                  color={tone(selected.netGames)}
                />
                <Tile
                  label="Season cats"
                  value={selected.drop ? signed(-selected.seasonCost, 2) : "0.00"}
                  sub={selected.drop ? `rest of season` : "nobody dropped"}
                  color={tone(-selected.seasonCost)}
                />
                <Tile
                  label="Playoff odds"
                  value={odds && selOdds ? `${(odds.base.playoff + selOdds.dP).toFixed(1)}%` : "…"}
                  sub={selOdds ? pts(selOdds.dP) : season ? "working" : "not available"}
                  color={selOdds ? tone(selOdds.dP) : undefined}
                />
                <Tile
                  label="Title odds"
                  value={odds && selOdds ? `${(odds.base.champ + selOdds.dC).toFixed(1)}%` : "…"}
                  sub={selOdds ? pts(selOdds.dC) : season ? "working" : "not available"}
                  color={selOdds ? tone(selOdds.dC) : undefined}
                />
              </div>
              <CategoryImpact
                league={league}
                before={youMoments}
                after={selected.weekMoments}
                opp={oppMoments}
                beforeLabel="No move"
                afterLabel="With move"
                focus={rankKey === "need" ? need : undefined}
              />
            </div>
          )}

          {/* 3. Every option behind it. */}
          <h3 className="sx-h">
            {question === "add"
              ? `Every drop for ${addName}`
              : question === "drop"
                ? `Every pickup for ${dropName}`
                : "Every pickup"}
            <span className="sx-h-sub">
              {" "}
              · {shown.length} ranked by {rankLabel} · tap a row to see its numbers
            </span>
          </h3>
          {activeDays.length > 0 && onDays.length === 0 && (
            <p className="caption">
              No free agent plays on all of {activeDays.map(dayLabel).join(", ")}.
            </p>
          )}
          <SortableTable
            scrollClassName="st-scroll"
            className="st-table"
            defaultKey="rank"
            defaultDesc={false}
            cols={cols}
            onRowClick={(id) => setPicked(String(id))}
            selectedId={selected ? moveKeyOf(selected) : null}
            rows={shown.map((r, i): SortRow => {
              const netGames = r.netGames;
              const iso = gameDates(r.add.nbaTeam);
              // Weekday only (owner, 2026-11-25: no sideways scroll); the full dates are
              // in the cell's tooltip.
              const dates = iso.map((d) => dayLabel(d).split(" ")[0]).join(" ") || "-";
              const o = shownOdds(r);
              const wait = { sort: -Infinity, text: "…", color: "var(--ink-3)" };
              const ng = needGain.get(moveKeyOf(r)) ?? 0;
              return {
                id: moveKeyOf(r),
                cells: {
                  rank: { sort: i + 1, text: String(i + 1) },
                  add: { sort: r.add.name, text: r.add.name, node: <PlayerLink name={r.add.name} /> },
                  nba: { sort: r.add.nbaTeam, text: r.add.nbaTeam },
                  gl: { sort: r.add.gamesLeft, text: String(r.add.gamesLeft) },
                  netGames: {
                    sort: netGames,
                    text: `${netGames > 0 ? "+" : ""}${
                      Number.isInteger(netGames) ? netGames : netGames.toFixed(1)
                    }`,
                    color: netGames > 0 ? "var(--good)" : netGames < 0 ? "var(--bad)" : "var(--ink-3)",
                  },
                  games: {
                    sort: iso.join(" ") || "~",
                    text: dates,
                    node: <span title={iso.map(dayLabel).join(" · ")}>{dates}</span>,
                  },
                  need: { sort: ng, text: signed(ng, 1), color: tone(ng) ?? "var(--ink-3)" },
                  dPlayoff: o ? { sort: o.dP, text: signed(o.dP, 1), color: tone(o.dP) ?? "var(--ink-3)" } : wait,
                  dChamp: o ? { sort: o.dC, text: signed(o.dC, 1), color: tone(o.dC) ?? "var(--ink-3)" } : wait,
                  deltaCats: {
                    sort: r.deltaCats,
                    text: signed(r.deltaCats, 2),
                    color: r.deltaCats > 0 ? "var(--good)" : "var(--ink-3)",
                  },
                  // Shown as a GAIN, same sign as Δ Cats, so Net is simply the sum of the two.
                  season: {
                    sort: -r.seasonCost,
                    text: r.drop ? signed(-r.seasonCost, 2) : "—",
                    color: r.seasonCost < 0 ? "var(--good)" : r.seasonCost > 0 ? "var(--bad)" : "var(--ink-3)",
                  },
                  deltaWin: {
                    sort: r.deltaWinPct,
                    text: signed(r.deltaWinPct, 1),
                    color: r.deltaWinPct > 0 ? "var(--good)" : "var(--ink-3)",
                  },
                  drop: {
                    sort: r.drop?.name ?? "",
                    text: r.drop?.name ?? "open spot",
                    node: r.drop ? undefined : <em>open spot</em>,
                  },
                  value:
                    typeof r.add.value === "number"
                      ? {
                          sort: r.add.value,
                          text: `${r.add.value > 0 ? "+" : ""}${r.add.value.toFixed(1)}`,
                          color: r.add.value > 0 ? "var(--good)" : r.add.value < 0 ? "var(--bad)" : undefined,
                        }
                      : { sort: -Infinity, text: "—" },
                  ...Object.fromEntries(
                    SHOWN.map((s) => {
                      const v = r.add.avg[league.stats.indexOf(s)];
                      return [s, { sort: v, text: v.toFixed(1) }];
                    })
                  ),
                },
              };
            })}
          />

          <h3 className="sx-h">Protect from dropping</h3>
          <p className="caption">
            Protected players are never suggested as a drop, here or in the Week Planner.
          </p>
          <div className="chips">
            {/* Best first by value (owner, 2026-10-29): the players you are most likely to
                protect lead the list. */}
            {[...you.players].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).map((p) => (
              <button
                key={p.name}
                type="button"
                className={`chip ${untouchable.has(p.name) ? "chip-on" : ""}`}
                onClick={() => toggleUntouchable(p.name)}
                aria-pressed={untouchable.has(p.name)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

const moveKeyOf = (r: { add: { name: string }; drop: { name: string } | null }) =>
  `${r.add.name}|${r.drop?.name ?? ""}`;

/** Lower case, accents off: "jokic" finds Jokić. */
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function Tile({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div className="metric-value mono" style={color ? { color } : undefined}>
        {value}
      </div>
      {sub && <div className="metric-delta mono">{sub}</div>}
    </div>
  );
}

/**
 * The streaming call on one line (owner, 2026-11-03): the top move by Net, with this
 * week's gain, the season cost of the drop, and its margin over the next-best move — or
 * "No move" when nothing nets a gain, which is as useful to know as a pickup.
 */
function StreamerCall({
  results,
  addsLeft,
}: {
  results: ReturnType<typeof analyzeStreamers>["results"];
  addsLeft: number | null;
}) {
  const signed = (v: number, dp: number) => `${v >= 0 ? "+" : ""}${v.toFixed(dp)}`;
  const [best, next] = results;
  if (addsLeft === 0) {
    return (
      <RecLine tone="hold" why="every acquisition for this matchup is used">
        No move
      </RecLine>
    );
  }
  if (!best || best.net <= 0) {
    return (
      <RecLine
        tone="hold"
        why={
          best
            ? `the best option, ${best.add.name}${best.drop ? ` for ${best.drop.name}` : ""}, nets ${signed(best.net, 2)} cats once the season cost is counted`
            : "no free agent has a game left"
        }
      >
        No move
      </RecLine>
    );
  }
  return (
    <RecLine
      tone="go"
      why={
        <>
          {signed(best.deltaCats, 2)} cats and {signed(best.deltaWinPct, 1)}% win this week
          {best.drop ? `; ${signed(-best.seasonCost, 2)} cats over the rest of the season` : ""}
          {next ? `; ${(best.net - next.net).toFixed(2)} cats better than the next-best move` : ""}
        </>
      }
    >
      Add <PlayerLink name={best.add.name} />
      {best.drop ? (
        <>
          , drop <PlayerLink name={best.drop.name} />
        </>
      ) : (
        " into your open spot"
      )}
    </RecLine>
  );
}
