"use client";

import { useEffect, useMemo, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { winPctText } from "@/lib/league";
import { matchupOutcome } from "@/lib/probability";
import { playerStatus } from "@/lib/playerPool";
import {
  evaluatePlan,
  INACTIVE,
  isAdd,
  newMoveId,
  optimizePlan,
  type PlanEvaluation,
  type PlanObjective,
  type PlannedMove,
  type PlanRow,
  type PlanHorizon,
} from "@/lib/planner";
import { dayLabel } from "@/lib/dates";
import { byLineup, type LineupOrder } from "@/lib/lineupOrder";
import { usePlanPrep } from "@/lib/usePlanPrep";
import { remotePut, useRemotePull } from "@/lib/remoteSync";
import { tryouts, useTryouts } from "@/lib/tryouts";
import { words } from "@/lib/format";
import { ShuffleIcon, StarIcon } from "./Icons";
import PlayerLink from "./PlayerLink";

/**
 * WEEK PLANNER (owner, 2026-10-29) — the add/drop spreadsheet the owner kept by hand: your
 * roster x the week's days, every pickup's span and every drop's cut-off, and the started
 * games each day against the slot cap. Optimize fills the week's acquisitions
 * (lib/planner.ts).
 *
 * THIRD REWORK (owner, 2026-12-20: "I like the schedule, but I don't like the way we test
 * people"; no category table). The grid is the section, under the four KPI tiles it had
 * before the rework (owner, 2027-01-01: put the original ones back). Testing a
 * player happens ON it, the way the schedule-grid tools do it (Hashtag Basketball's
 * streaming grid adds a player as a row to compare): "Try a player" (or Try on a Streamers
 * row) adds him as a dashed row under your roster, showing the nights he would start for
 * you. On that row you pick the day and the drop, read what it does (starts, win chance),
 * and Add it to the plan or remove it. Day headers carry your open lineup spots.
 *
 * The plan is kept in localStorage per season / week / team (and /api/sync across devices).
 * Moves that stop applying are flagged, not deleted.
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
  /** Long-term values (lib/longTermValue.ts) for your roster and the free agents. */
  longTermValues?: Record<string, number>;
}

interface Stored {
  moves: PlannedMove[];
  objective: PlanObjective;
  /** Long term (default) or must win; plans saved before it have none = long term. */
  horizon?: PlanHorizon;
  /** Moves to plan; null = what ESPN says is left this week. */
  maxMoves: number | null;
}

const KEY = "fbb.planner.v1";
/** The Moves menu's last entry, where a league sets no weekly limit. */
const NO_LIMIT = 14;
const DEFAULTS: Stored = { moves: [], objective: "cats", horizon: "season", maxMoves: null };

function readStore(): Record<string, Stored> {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

/** This week's other plans (another team or league format); older weeks are let go. */
const sameWeek = (key: string) => {
  const week = key.split(":").slice(0, 2).join(":") + ":";
  return Object.fromEntries(Object.entries(readStore()).filter(([k]) => k.startsWith(week)));
};

export default function WeekPlanner({
  league,
  matchup,
  isHome,
  teamId,
  live: liveEnabled = true,
  acq,
  longTermValues: ltValues,
}: Props) {
  const { settings, updateSettings, win, oppMoments, lineup, prep } = usePlanPrep(
    league,
    matchup,
    isHome,
    teamId,
    liveEnabled
  );

  // ---- persisted plan, one per season / week / team ----
  // Another league format keeps its own plan.
  const storeKey = `${league.season}:${league.period}:${teamId}${league.format ? `:${league.format.id.replace("sleeper:", "")}` : ""}`;
  const [state, setState] = useState<Stored>(DEFAULTS);
  useEffect(() => {
    setState({ ...DEFAULTS, ...readStore()[storeKey] });
  }, [storeKey]);
  const saveLocal = (next: Stored) => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify({ ...sameWeek(storeKey), [storeKey]: next }));
    } catch {
      // Storage blocked — the plan still works for this visit.
    }
  };
  // CROSS-DEVICE (owner, 2026-10-29): the server copy wins when it exists.
  useRemotePull(`plan:${storeKey}`, (got) => {
    if (!got?.configured) return;
    const local = { ...DEFAULTS, ...readStore()[storeKey] };
    if (got.value && typeof got.value === "object") {
      const remote = { ...DEFAULTS, ...(got.value as Partial<Stored>) };
      if (JSON.stringify(remote) !== JSON.stringify(local)) {
        saveLocal(remote);
        setState(remote);
      }
    } else if (JSON.stringify(local) !== JSON.stringify(DEFAULTS)) {
      remotePut(`plan:${storeKey}`, local);
    }
  });
  const update = (patch: Partial<Stored>) =>
    setState((s) => {
      const next = { ...s, ...patch };
      saveLocal(next);
      remotePut(`plan:${storeKey}`, next);
      return next;
    });

  // What a move is measured in: games started, or projected points in a points league.
  const oneGame = !!league.format?.oneGame;
  const word = words(league);
  const total = (e: PlanEvaluation) => (word.points ? e.expectedCats : e.started);
  const gainText = (v: number) => (word.points ? `${signed(Math.round(v * 10) / 10 || 0, word.dp)} ${word.unit}` : `${signed(v)} starts`);
  const protect = useMemo(() => new Set(settings.untouchables), [settings.untouchables]);
  const evaluation = useMemo(() => evaluatePlan(prep, state.moves), [prep, state.moves]);
  const horizon: PlanHorizon = state.horizon ?? "season";
  const longTerm = useMemo(() => new Map(Object.entries(ltValues ?? {})), [ltValues]);
  const planWin = useMemo(
    () => matchupOutcome(league, evaluation.moments, oppMoments).win,
    [league, evaluation.moments, oppMoments]
  );

  // "No moves" starts from the plan's own baseline, which takes IR players' games out.
  const baseWin = useMemo(
    () => matchupOutcome(league, prep.teamMoments, oppMoments).win,
    [league, prep.teamMoments, oppMoments]
  );

  // What each planned move adds on its own: the plan with and without it.
  const gainOf = useMemo(() => {
    const out = new Map<string, number | null>();
    for (const m of evaluation.applied) {
      const without = evaluatePlan(prep, state.moves.filter((x) => x.id !== m.id));
      out.set(m.id, without.invalid.size > evaluation.invalid.size ? null : total(evaluation) - total(without));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep, state.moves, evaluation]);

  // No weekly limit (Sleeper): as many as help.
  const noLimit = !acq && league.format?.weeklyAdds === null;
  const weekly = league.format?.weeklyAdds;
  const movesLeft = acq ? Math.max(0, acq.max - acq.used) : noLimit ? NO_LIMIT : (league.format?.weeklyAdds ?? 7);
  const maxMoves = state.maxMoves ?? movesLeft;
  const planned = evaluation.applied.filter(isAdd).length;
  // Only pickups count against the limit; activations are free.
  const activations = evaluation.applied.length - planned;

  const [busy, setBusy] = useState(false);
  function optimize() {
    setBusy(true);
    setTimeout(() => {
      const moves = optimizePlan(prep, state.moves, {
        objective: oneGame ? "cats" : state.objective,
        maxMoves,
        protect,
        horizon,
        longTerm,
      });
      update({ moves });
      setBusy(false);
    }, 20);
  }

  // ---- try-outs: players being tested on the grid ----
  const tried = useTryouts();
  const [tryQuery, setTryQuery] = useState("");
  const [tryOpts, setTryOpts] = useState<Record<string, { date?: string; drop?: string }>>({});
  const stillOnIr = useMemo(
    () => new Set(evaluation.rows.filter((r) => r.ir && r.from === INACTIVE).map((r) => r.name)),
    [evaluation.rows]
  );
  const onPlan = useMemo(() => new Set(evaluation.rows.map((r) => r.name)), [evaluation.rows]);
  // Who can be tried: free agents with a game left, and your IR players (an activation).
  const tryable = useMemo(() => {
    const out: { name: string; nbaTeam: string; ir: boolean; days: Set<string>; rank: number }[] = [];
    for (const s of prep.roster) if (stillOnIr.has(s.name)) out.push({ name: s.name, nbaTeam: s.nbaTeam, ir: true, days: s.days, rank: s.rank });
    for (const s of prep.pool.values()) if (!onPlan.has(s.name) && s.days.size) out.push({ name: s.name, nbaTeam: s.nbaTeam, ir: false, days: s.days, rank: s.rank });
    return out;
  }, [prep, stillOnIr, onPlan]);
  const matches = useMemo(() => {
    const q = foldName(tryQuery.trim());
    if (!q) return [];
    return tryable
      .filter((t) => !tried.includes(t.name) && foldName(t.name).includes(q))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 6);
  }, [tryQuery, tryable, tried]);

  const dropsOn = (date: string, rows: PlanRow[]) =>
    rows.filter((r) => (r.from == null || r.from < date) && r.until == null);
  const openLeft = (settings.hasOpenSpot ? 1 : 0) - evaluation.applied.filter((m) => m.drop == null).length;

  // Each try-out, scored as one more move on top of the plan.
  const trials = useMemo(
    () =>
      tried
        .map((name) => tryable.find((t) => t.name === name))
        .filter((t): t is (typeof tryable)[number] => !!t)
        .map((t) => {
          const firstGame = win.dates.find((d) => t.days.has(d)) ?? win.dates[0];
          const date = tryOpts[t.name]?.date && win.dates.includes(tryOpts[t.name]!.date!) ? tryOpts[t.name]!.date! : firstGame;
          const options = dropsOn(date, evaluation.rows).filter((r) => r.name !== t.name);
          const want = tryOpts[t.name]?.drop;
          const drop =
            want === "__open" && openLeft > 0
              ? null
              : want && options.some((r) => r.name === want)
                ? want
                : openLeft > 0 && !want
                  ? null
                  : (lowestDroppable(options, protect)?.name ?? null);
          const move: PlannedMove = { id: "try", kind: t.ir ? "activate" : "add", date, add: t.name, drop };
          const e: PlanEvaluation = evaluatePlan(prep, [...state.moves, move]);
          const bad = e.invalid.get("try");
          return {
            t,
            date,
            drop,
            options,
            move,
            bad,
            row: e.rows.find((r) => r.name === t.name),
            gained: total(e) - total(evaluation),
            win: matchupOutcome(league, e.moments, oppMoments).win,
          };
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tried, tryable, tryOpts, win.dates, evaluation, prep, state.moves, protect, openLeft, league, oppMoments]
  );

  // ---- render ----
  if (!league.weekSchedule) {
    return <p className="caption">No schedule for this week in the export yet; the planner appears after the next data refresh.</p>;
  }
  if (win.dates.length === 0) {
    return (
      <p className="caption">
        No days left in this matchup that a move could still change.
        {league.seasonOver ? " The season is over." : ""}
      </p>
    );
  }

  const moveNo = new Map(evaluation.applied.map((m, i) => [m.id, i + 1]));
  const addedBy = new Map(evaluation.applied.map((m) => [m.add, m]));
  const droppedBy = new Map(evaluation.applied.filter((m) => m.drop).map((m) => [m.drop as string, m]));
  const colorOf = (id: string) => ((moveNo.get(id) ?? 1) - 1) % MOVE_COLORS;
  const plannable = new Set(win.dates);
  const { kept, moved } = orderRows(evaluation.rows, evaluation.applied, lineup);
  const colSpan = win.days.length + 4;
  const toggleProtect = (name: string) => {
    const next = new Set(settings.untouchables);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    updateSettings({ untouchables: [...next] });
  };
  const invalidMoves = state.moves.filter((m) => evaluation.invalid.has(m.id));
  const setOpt = (name: string, patch: { date?: string; drop?: string }) =>
    setTryOpts((o) => ({ ...o, [name]: { ...o[name], ...patch } }));

  function renderRow(r: PlanRow) {
    const [code, sev] = playerStatus(r.status);
    const addM = addedBy.get(r.name);
    const dropM = droppedBy.get(r.name);
    const delta = r.starts.size - r.baseStarted;
    return (
      <tr key={r.name}>
        <td className="pl-slot">{r.added ? "+" : (lineup.get(r.name)?.label ?? "")}</td>
        <td className="pl-can">
          {r.added ? (
            <span className="pl-can-ic is-droppable" title={`${r.name} is a streamer`}>
              <ShuffleIcon size={14} />
            </span>
          ) : (
            <button
              type="button"
              className={`pl-can-ic ${protect.has(r.name) ? "is-keeper" : "is-droppable"}`}
              aria-pressed={protect.has(r.name)}
              aria-label={protect.has(r.name) ? `${r.name}: keeper, click to make droppable` : `${r.name}: droppable, click to keep`}
              title={protect.has(r.name) ? "Keeper: never dropped. Click to make droppable." : "Droppable: a streaming slot. Click to keep."}
              onClick={() => toggleProtect(r.name)}
            >
              {protect.has(r.name) ? <StarIcon size={14} /> : <ShuffleIcon size={14} />}
            </button>
          )}
        </td>
        <td className="ws-player">
          <PlayerLink name={r.name} />
          {code && <span className={`ws-st ${sev}`}> {code}</span>}
          {addM && (
            <span className={`pl-chip pl-c${colorOf(addM.id)}`}>
              #{moveNo.get(addM.id)} {isAdd(addM) ? "added" : "activated"} {dayLabel(addM.date).split(" ")[0]}
            </span>
          )}
          {dropM && (
            <span className={`pl-chip pl-chip-drop pl-c${colorOf(dropM.id)}`}>
              #{moveNo.get(dropM.id)} dropped {dayLabel(dropM.date).split(" ")[0]}
            </span>
          )}
        </td>
        {win.days.map((d) => (
          <GridCell
            key={d}
            row={r}
            d={d}
            game={win.teams[r.nbaTeam]?.[d]}
            plannable={plannable.has(d)}
            today={d === win.today}
            addColor={addM ? colorOf(addM.id) : null}
            dropColor={dropM ? colorOf(dropM.id) : null}
          />
        ))}
        <td className="num mono">
          {r.starts.size}
          {delta !== 0 && <span className={`pl-delta ${delta > 0 ? "up" : "down"}`}> {signed(delta)}</span>}
        </td>
      </tr>
    );
  }

  return (
    <div className="pl pl3">
      <div className="metrics metrics-slim">
        <Tile
          label={oneGame ? "Games to pick from" : "Started games"}
          value={String(evaluation.started)}
          sub={vsNoMoves(evaluation.started - evaluation.baseStarted)}
        />
        <Tile
          label={word.expected}
          value={evaluation.expectedCats.toFixed(word.dp)}
          sub={vsNoMoves(evaluation.expectedCats - evaluation.baseCats, word.dp)}
        />
        <Tile
          label="Win chance"
          value={winPctText(planWin)}
          sub={vsNoMoves((planWin - baseWin) * 100, 1, word.points ? "%" : " pts")}
        />
        <Tile
          label="Moves"
          value={noLimit && maxMoves === NO_LIMIT ? String(planned) : `${planned} / ${maxMoves}`}
          sub={`${acq ? `${acq.used} of ${acq.max} already used` : weekly ? `${weekly} a week allowed` : noLimit ? "no weekly limit" : "limit unknown"}${
            activations ? ` · ${activations} activation${activations > 1 ? "s" : ""}` : ""
          }`}
        />
      </div>

      {/* Build: Optimize, or try a player on the grid. */}
      <div className="pl3-bar">
        <button type="button" className="dg-btn on" onClick={optimize} disabled={busy}>
          {busy ? "Optimizing…" : planned ? "Optimize the rest" : "Optimize my week"}
        </button>
        <button type="button" className="dg-btn" onClick={() => update({ moves: [] })} disabled={state.moves.length === 0}>
          Clear plan
        </button>
        <div className="pl3-try">
          <input
            type="search"
            className="field"
            placeholder="Try a player"
            aria-label="Try a player on your schedule"
            value={tryQuery}
            onChange={(e) => setTryQuery(e.target.value)}
          />
          {matches.length > 0 && (
            <ul className="pl3-matches" role="listbox" aria-label="Players to try">
              {matches.map((m) => (
                <li key={m.name}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    onClick={() => {
                      tryouts.add(m.name);
                      setTryQuery("");
                    }}
                  >
                    {m.name} <span className="fs-team">{m.ir ? "IR" : m.nbaTeam}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <details className="sx-more">
          <summary>Options</summary>
          <div className="sx-more-body">
            <label className="check" title="On: Optimize only drops a player for a pickup at least as good over the season.">
              <input
                type="checkbox"
                checked={horizon === "season"}
                onChange={(e) => update({ horizon: e.target.checked ? "season" : "week" })}
              />
              Keep my season safe
            </label>
            {!oneGame && <label className="pl3-opt">
              Optimize for
              <select
                className="field field-select"
                value={state.objective}
                onChange={(e) => update({ objective: e.target.value as PlanObjective })}
              >
                <option value="cats">Winning the matchup</option>
                <option value="games">Most games started</option>
              </select>
            </label>}
            <label className="pl3-opt">
              Moves
              <select className="field field-select" value={maxMoves} onChange={(e) => update({ maxMoves: Number(e.target.value) })}>
                {Array.from({ length: Math.max(15, maxMoves + 1) }, (_, i) => (
                  <option key={i} value={i}>
                    {noLimit && i === NO_LIMIT ? "No limit" : i}
                    {i === movesLeft && acq ? " (left this week)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.hasOpenSpot}
                onChange={(e) => updateSettings({ hasOpenSpot: e.target.checked })}
              />
              I have an open roster spot
            </label>
          </div>
        </details>
      </div>

      {/* The plan, in one line per move. */}
      {(evaluation.applied.length > 0 || invalidMoves.length > 0) && (
        <ol className="pl3-moves">
          {evaluation.applied.map((m) => {
            const g = gainOf.get(m.id);
            return (
              <li key={m.id} className={`pl-c${colorOf(m.id)}`}>
                <span className="pl-num">{moveNo.get(m.id)}</span>
                <span className="pl-date">{dayLabel(m.date).split(" ")[0]}</span> {isAdd(m) ? "Add" : "Activate"}{" "}
                <PlayerLink name={m.add} />, {m.drop ? <>drop <PlayerLink name={m.drop} /></> : <em>open spot</em>}
                <span className="pl3-gain mono">{g == null ? "later move needs it" : gainText(g)}</span>
                <button
                  type="button"
                  className="pl3-x"
                  aria-label={`Remove move ${moveNo.get(m.id)}`}
                  onClick={() => update({ moves: state.moves.filter((x) => x.id !== m.id) })}
                >
                  ×
                </button>
              </li>
            );
          })}
          {invalidMoves.map((m) => (
            <li key={m.id} className="pl3-bad">
              <span className="pl-num">!</span>
              {dayLabel(m.date).split(" ")[0]} {isAdd(m) ? "Add" : "Activate"} {m.add}
              {m.drop ? `, drop ${m.drop}` : ""}: {evaluation.invalid.get(m.id)}
              <button type="button" className="pl3-x" aria-label="Remove move" onClick={() => update({ moves: state.moves.filter((x) => x.id !== m.id) })}>
                ×
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="table-scroll">
        <table className="sheet ws-table pl-table">
          <thead>
            <tr>
              <th className="pl-slot">Slot</th>
              <th className="pl-can" title="Star = keeper, never dropped. Arrows = droppable. Click to switch.">
                Keep
              </th>
              <th>Player</th>
              {win.days.map((d) => {
                const x = evaluation.perDay.find((p) => p.date === d);
                const open = x ? Math.max(0, win.slots - x.started) : null;
                return (
                  <th key={d} className={`ws-day${d === win.today ? " ws-today" : ""}${plannable.has(d) ? "" : " ws-past"}`}>
                    {dayLabel(d)}
                    {open != null && !oneGame && (
                      <span className={`pl3-open${open > 0 ? " has-open" : ""}`}>{open > 0 ? `${open} open` : "full"}</span>
                    )}
                  </th>
                );
              })}
              <th className="num" title={oneGame ? "Games a lineup player can take his one score from" : "Started games from the first day a move can change"}>
                {oneGame ? "Games" : "Starts"}
              </th>
            </tr>
          </thead>
          <tbody>
            {kept.map((r) => renderRow(r))}
            {moved.length > 0 && (
              <tr className="pl-group">
                <td colSpan={colSpan}>Moves: who goes out, who comes in</td>
              </tr>
            )}
            {moved.map((r) => renderRow(r))}
            {trials.length > 0 && (
              <tr className="pl-group pl3-group">
                <td colSpan={colSpan}>Trying out: not in your plan until you add them</td>
              </tr>
            )}
            {trials.map((x) => (
              <tr key={x.t.name} className="pl3-trial">
                <td className="pl-slot">?</td>
                <td className="pl-can">
                  <button type="button" className="pl3-x" aria-label={`Stop trying ${x.t.name}`} onClick={() => tryouts.remove(x.t.name)}>
                    ×
                  </button>
                </td>
                <td className="ws-player pl3-who">
                  <div>
                    <PlayerLink name={x.t.name} /> <span className="fs-team">{x.t.ir ? "from IR" : x.t.nbaTeam}</span>
                  </div>
                  <div className="pl3-ctl">
                    <select
                      className="field field-select dg-compact"
                      aria-label="From day"
                      value={x.date}
                      onChange={(e) => setOpt(x.t.name, { date: e.target.value })}
                    >
                      {win.dates.map((d) => (
                        <option key={d} value={d}>
                          from {dayLabel(d).split(" ")[0]}
                        </option>
                      ))}
                    </select>
                    <select
                      className="field field-select dg-compact"
                      aria-label="Drop"
                      value={x.drop ?? "__open"}
                      onChange={(e) => setOpt(x.t.name, { drop: e.target.value })}
                    >
                      {openLeft > 0 && <option value="__open">open spot</option>}
                      {x.options.map((r) => (
                        <option key={r.name} value={r.name}>
                          drop {r.name}
                          {protect.has(r.name) && !r.added ? " (kept)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="pl3-read mono">
                    {x.bad ? (
                      <span className="pl3-badtxt">{x.bad}</span>
                    ) : (
                      <>
                        <b className={x.gained > 0 ? "fs-up" : x.gained < 0 ? "fs-down" : ""}>{gainText(x.gained)}</b>
                        {" · win "}
                        {winPctText(planWin)} → <b className={x.win > planWin + 0.0005 ? "fs-up" : x.win < planWin - 0.0005 ? "fs-down" : ""}>{winPctText(x.win)}</b>
                      </>
                    )}
                    <button
                      type="button"
                      className="dg-btn sm on"
                      disabled={!!x.bad}
                      onClick={() => {
                        update({ moves: [...state.moves, { ...x.move, id: newMoveId() }] });
                        tryouts.remove(x.t.name);
                      }}
                    >
                      Add to plan
                    </button>
                  </div>
                </td>
                {win.days.map((d) => {
                  const game = win.teams[x.t.nbaTeam]?.[d];
                  const r = x.row;
                  let cls = "ws-cell";
                  let title: string | undefined;
                  if (!plannable.has(d) || d < x.date) {
                    cls += " ws-past";
                  } else if (r?.starts.has(d)) {
                    cls += " ws-game pl3-start";
                    title = "Starts for you";
                  } else if (game) {
                    cls += " ws-sits";
                    title = oneGame ? "Would not make your lineup" : "Has a game but your lineup is full";
                  }
                  if (d === win.today) cls += " ws-today";
                  return (
                    <td key={d} className={cls} title={title}>
                      {game ?? "—"}
                    </td>
                  );
                })}
                <td className="num mono">{x.row?.starts.size ?? 0}</td>
              </tr>
            ))}
          </tbody>
          {!oneGame && <tfoot>
            <tr>
              <td />
              <td />
              <td className="ws-foot-l">Starts, with plan</td>
              {win.days.map((d) => {
                const x = evaluation.perDay.find((p) => p.date === d);
                return (
                  <td
                    key={d}
                    className={`ws-count${x && x.playing > win.slots ? " ws-over" : ""}${x && x.started > x.baseStarted ? " pl-gain" : ""}`}
                    title={x && x.playing > win.slots ? `${x.playing} players have games for ${win.slots} spots` : undefined}
                  >
                    {x ? `${x.started}/${win.slots}` : ""}
                  </td>
                );
              })}
              <td className="num mono">{evaluation.started}</td>
            </tr>
            <tr className="pl-foot-base">
              <td />
              <td />
              <td className="ws-foot-l">Starts, no moves</td>
              {win.days.map((d) => {
                const x = evaluation.perDay.find((p) => p.date === d);
                return (
                  <td key={d} className="ws-count">
                    {x ? `${x.baseStarted}/${win.slots}` : ""}
                  </td>
                );
              })}
              <td className="num mono">{evaluation.baseStarted}</td>
            </tr>
          </tfoot>}
        </table>
      </div>
      {win.rosterLocked && <p className="pl3-foot">Today is locked, moves count from tomorrow</p>}
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div className="metric-value mono">{value}</div>
      <div className="metric-delta mono">{sub}</div>
    </div>
  );
}

function GridCell({
  row,
  d,
  game,
  plannable,
  today,
  addColor,
  dropColor,
}: {
  row: PlanRow;
  d: string;
  game: string | undefined;
  plannable: boolean;
  today: boolean;
  addColor: number | null;
  dropColor: number | null;
}) {
  const onRoster = (row.from == null || row.from <= d) && (row.until == null || d < row.until);
  let cls = "ws-cell";
  let title: string | undefined;
  if (!plannable) {
    cls += " ws-past";
    if (row.added) return <td className={cls}>—</td>;
    if (game) cls += " ws-game";
  } else if (!onRoster) {
    cls += " pl-off";
  } else if (row.starts.has(d)) {
    cls += " ws-game";
  } else if (row.playing.has(d)) {
    cls += " ws-sits";
    title = `${row.name} has a game but sits: more players than starting spots`;
  } else if (game) {
    cls += " ws-out";
    title = `${row.name} is not expected to play`;
  }
  if (plannable && onRoster && addColor != null) cls += ` pl-span pl-c${addColor}`;
  if (plannable && !onRoster && dropColor != null && row.until != null && d >= row.until) {
    cls += ` pl-lost pl-c${dropColor}`;
  }
  if (today) cls += " ws-today";
  return (
    <td className={cls} title={title}>
      {game ?? "—"}
    </td>
  );
}

const MOVE_COLORS = 8;
/** A tile's second line. Rounded first, so a hair under zero does not read as a loss. */
const vsNoMoves = (v: number, dp = 0, unit = "") => `${signed(Number(v.toFixed(dp)), dp)}${unit} vs no moves`;
const signed = (v: number, dp = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(dp)}`;

/**
 * The grid's two groups: players no move touches, in today's lineup order; then, move by
 * move, the player going out above the one coming in.
 */
function orderRows(rows: PlanRow[], moves: PlannedMove[], lineup: LineupOrder) {
  const byName = new Map(rows.map((r) => [r.name, r]));
  const touched = new Set(moves.flatMap((m) => [m.add, m.drop ?? ""]));
  const kept = byLineup(
    rows.filter((r) => !touched.has(r.name)),
    lineup,
    (a, b) => b.value - a.value
  );
  const moved: PlanRow[] = [];
  const seen = new Set<string>();
  for (const m of moves) {
    for (const name of [m.drop, m.add]) {
      const r = name ? byName.get(name) : undefined;
      if (r && !seen.has(r.name)) {
        seen.add(r.name);
        moved.push(r);
      }
    }
  }
  return { kept, moved };
}

/** Lower case, accents off: "jokic" finds Jokić. */
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The default drop: the lowest-value player you have not protected. */
function lowestDroppable(rows: PlanRow[], protect: Set<string>): PlanRow | undefined {
  const ok = rows.filter((r) => r.added || !protect.has(r.name));
  return ok.sort((a, b) => a.value - b.value)[0];
}
