"use client";

import { useEffect, useMemo, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { categoryValue, formatValue, sideMoments, winPctText } from "@/lib/league";
import { categoryProbabilities, matchupOutcome, type Moments } from "@/lib/probability";
import { playerStatus } from "@/lib/playerPool";
import {
  evaluatePlan,
  INACTIVE,
  isAdd,
  newMoveId,
  optimizePlan,
  planScore,
  preparePlan,
  type PlanObjective,
  type PlannedMove,
  type PlanRow,
  type PlanHorizon,
} from "@/lib/planner";
import { dayLabel } from "@/lib/dates";
import { byLineup, lineupOrder, type LineupOrder } from "@/lib/lineupOrder";
import { useProjectedSides } from "@/lib/useLiveSides";
import { useMoveWindow } from "@/lib/useMoveWindow";
import { useSettings } from "@/lib/useSettings";
import { remotePut, useRemotePull } from "@/lib/remoteSync";
import FilterBar from "./FilterBar";
import { ShuffleIcon, StarIcon } from "./Icons";
import PlayerLink from "./PlayerLink";
import CategoryImpact from "./CategoryImpact";

/**
 * WEEK PLANNER (owner, 2026-10-29) — the add/drop spreadsheet the owner kept by hand,
 * built from live data: the moves for the week on the left, the roster x day grid with
 * every pickup's span and every drop's cut-off, and the started games each day against
 * the slot cap underneath. Moves can be entered by hand, and Optimize fills the rest of
 * the week's acquisitions around them (lib/planner.ts).
 *
 * The plan is kept in localStorage per season / week / team, so it survives a reload
 * and a new week starts empty. Moves that stop applying — the pickup is already on your
 * roster because you made the move, or the day has passed — are flagged, not deleted.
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
  /**
   * Long-term values (lib/longTermValue.ts) for your roster and the free agents, computed
   * on the server: the page's league is trimmed and carries no player pool to value from.
   */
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
const DEFAULTS: Stored = { moves: [], objective: "cats", horizon: "season", maxMoves: null };

/**
 * SCENARIOS (owner, 2026-12-20): up to four plans side by side for the same week - "what
 * if I stream Thursday" next to "what if I hold" - each with its own moves and settings,
 * compared against no moves in one table. Stored under the same week key; a plan saved
 * before this (a bare Stored) reads as a book of one.
 */
interface Book {
  plans: Stored[];
  active: number;
}
const MAX_PLANS = 4;
const EMPTY_BOOK: Book = { plans: [DEFAULTS], active: 0 };
const planName = (i: number) => `Plan ${String.fromCharCode(65 + i)}`;

function toBook(v: unknown): Book {
  if (!v || typeof v !== "object") return EMPTY_BOOK;
  const o = v as Partial<Book> & Partial<Stored>;
  if (Array.isArray(o.plans) && o.plans.length) {
    const plans = o.plans.slice(0, MAX_PLANS).map((p) => ({ ...DEFAULTS, ...p }));
    const active = Math.min(Math.max(0, Number(o.active) || 0), plans.length - 1);
    return { plans, active };
  }
  return { plans: [{ ...DEFAULTS, ...(o as Partial<Stored>) }], active: 0 };
}

function readStore(): Record<string, unknown> {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export default function WeekPlanner({
  league,
  matchup,
  isHome,
  teamId,
  live: liveEnabled = true,
  acq,
  longTermValues: ltValues,
}: Props) {
  // The win probability's sides and lineup rule (see StreamersView): the plan's "no moves"
  // is the gauge's number, and every planned day is re-seated by the same rule.
  const { live, you, opp, rule } = useProjectedSides(league, matchup, isHome, teamId, liveEnabled);
  const [settings, updateSettings] = useSettings();
  const win = useMoveWindow(league, live.gameLeft);

  // ---- persisted plan, one per season / week / team ----
  const storeKey = `${league.season}:${league.period}:${teamId}`;
  const [book, setBook] = useState<Book>(EMPTY_BOOK);
  const state = book.plans[book.active] ?? DEFAULTS;
  // Read after mount: server and first client render must match.
  useEffect(() => {
    setBook(toBook(readStore()[storeKey]));
  }, [storeKey]);
  const saveLocal = (next: Book) => {
    try {
      // Only this week's entry is kept: last week's plan is of no further use.
      window.localStorage.setItem(KEY, JSON.stringify({ [storeKey]: next }));
    } catch {
      // Storage blocked — the plan still works for this visit.
    }
  };
  // CROSS-DEVICE (owner, 2026-10-29): the server copy (/api/sync, `plan:<week key>`) wins
  // when it exists — on load and whenever the page comes back into view, so the plan made
  // on the laptop is the one the phone shows. Nothing stored yet: this device's plan seeds it.
  useRemotePull(`plan:${storeKey}`, (got) => {
    if (!got?.configured) return;
    const local = toBook(readStore()[storeKey]);
    if (got.value && typeof got.value === "object") {
      const remote = toBook(got.value);
      if (JSON.stringify(remote) !== JSON.stringify(local)) {
        saveLocal(remote);
        setBook(remote);
      }
    } else if (JSON.stringify(local) !== JSON.stringify(EMPTY_BOOK)) {
      remotePut(`plan:${storeKey}`, local);
    }
  });
  // Written through on every change, never from an effect — an effect would run once
  // with the old week's state under the new week's key.
  const writeBook = (fn: (b: Book) => Book) =>
    setBook((b) => {
      const next = fn(b);
      saveLocal(next);
      remotePut(`plan:${storeKey}`, next);
      return next;
    });
  // Changes the plan on screen only.
  const update = (patch: Partial<Stored>) =>
    writeBook((b) => ({
      ...b,
      plans: b.plans.map((p, i) => (i === b.active ? { ...p, ...patch } : p)),
    }));
  const addPlan = (copy: boolean) =>
    writeBook((b) =>
      b.plans.length >= MAX_PLANS
        ? b
        : {
            plans: [
              ...b.plans,
              copy
                ? { ...b.plans[b.active], moves: b.plans[b.active].moves.map((m) => ({ ...m, id: newMoveId() })) }
                : { ...DEFAULTS, objective: b.plans[b.active].objective, horizon: b.plans[b.active].horizon },
            ],
            active: b.plans.length,
          }
    );
  const deletePlan = () =>
    writeBook((b) =>
      b.plans.length <= 1
        ? { plans: [{ ...DEFAULTS }], active: 0 }
        : { plans: b.plans.filter((_, i) => i !== b.active), active: Math.max(0, b.active - 1) }
    );

  // ---- the context the engine plans against ----
  const youMoments = useMemo(() => sideMoments(you, live.you), [you, live.you]);
  const oppMoments = useMemo(() => sideMoments(opp, live.opp), [opp, live.opp]);
  const pool = useMemo(() => {
    // Anyone on either live roster is not a free agent any more, whatever the export says.
    const taken = new Set([...(live.youToday ?? []), ...(live.oppToday ?? [])].map((t) => t.name));
    return league.freeAgents.filter((fa) => !taken.has(fa.name));
  }, [league.freeAgents, live.youToday, live.oppToday]);
  const openSpots = settings.hasOpenSpot ? 1 : 0;

  // Today's ESPN lineup: the roster rows read PG first, IR last (lib/lineupOrder.ts). It
  // also says who is in the IR slot — inactive in the plan until an Activate move.
  const lineup = useMemo(() => lineupOrder(live.youToday), [live.youToday]);
  const ir = useMemo(
    () => new Set([...lineup].filter(([, v]) => v.label === "IR").map(([name]) => name)),
    [lineup]
  );

  const prep = useMemo(
    () =>
      preparePlan({
        league,
        roster: you.players,
        pool,
        teamMoments: youMoments,
        oppMoments,
        dates: win.dates,
        teams: win.teams,
        slots: win.slots,
        openSpots,
        ir,
        rule,
      }),
    [league, you.players, pool, youMoments, oppMoments, win.dates, win.teams, win.slots, openSpots, ir, rule]
  );

  // The one protect list: Streamers' "Protect from dropping" chips (owner, 2026-10-29) —
  // protect a player there and neither section will ever suggest dropping him.
  const protect = useMemo(() => new Set(settings.untouchables), [settings.untouchables]);

  const evaluation = useMemo(() => evaluatePlan(prep, state.moves), [prep, state.moves]);
  const horizon: PlanHorizon = state.horizon ?? "season";
  const longTerm = useMemo(() => new Map(Object.entries(ltValues ?? {})), [ltValues]);
  // "No moves" starts from the plan's own baseline, which takes IR players' games out.
  const baseWin = useMemo(
    () => matchupOutcome(league, prep.teamMoments, oppMoments).win,
    [league, prep.teamMoments, oppMoments]
  );
  const planWin = useMemo(
    () => matchupOutcome(league, evaluation.moments, oppMoments).win,
    [league, evaluation.moments, oppMoments]
  );

  // Every plan in the book, scored the same way, for the comparison table.
  const compare = useMemo(
    () =>
      book.plans.map((p, i) => {
        const e = i === book.active ? evaluation : evaluatePlan(prep, p.moves);
        return {
          name: planName(i),
          moves: e.applied.filter(isAdd).length,
          started: e.started,
          cats: e.expectedCats,
          win: i === book.active ? planWin : matchupOutcome(league, e.moments, oppMoments).win,
        };
      }),
    [book, prep, evaluation, planWin, league, oppMoments]
  );

  // What each move is worth on its own: the plan with and without it. A move a later
  // one depends on (that one drops his pickup) cannot be taken out alone — no number.
  const marginal = useMemo(() => {
    const out = new Map<
      string,
      { games: number; cats: number; without: Moments; addGames: number; dropGames: number } | null
    >();
    for (const m of evaluation.applied) {
      const without = evaluatePlan(prep, state.moves.filter((x) => x.id !== m.id));
      const startsOf = (e: typeof evaluation, name: string | null | undefined) =>
        name ? (e.rows.find((r) => r.name === name)?.starts.size ?? 0) : 0;
      out.set(
        m.id,
        without.invalid.size > evaluation.invalid.size
          ? null
          : {
              games: evaluation.started - without.started,
              cats: evaluation.expectedCats - without.expectedCats,
              without: without.moments,
              // His started games WITH the move, and what the dropped player loses by it.
              addGames: startsOf(evaluation, m.add) - startsOf(without, m.add),
              dropGames: startsOf(without, m.drop) - startsOf(evaluation, m.drop),
            }
      );
    }
    return out;
  }, [prep, state.moves, evaluation]);

  const movesLeft = acq ? Math.max(0, acq.max - acq.used) : 7;
  const maxMoves = state.maxMoves ?? movesLeft;
  // Only pickups count against ESPN's acquisition limit; activations are free.
  const planned = evaluation.applied.filter(isAdd).length;
  const activations = evaluation.applied.length - planned;

  const [busy, setBusy] = useState(false);
  function optimize() {
    setBusy(true);
    // Let the button repaint as busy before the synchronous search runs.
    setTimeout(() => {
      const moves = optimizePlan(prep, state.moves, {
        objective: state.objective,
        maxMoves,
        protect,
        horizon,
        longTerm,
      });
      update({ moves });
      setBusy(false);
    }, 20);
  }

  // ---- the add-a-move form ----
  const [formDate, setFormDate] = useState("");
  const [formAdd, setFormAdd] = useState("");
  const [formKind, setFormKind] = useState<"add" | "activate">("add");
  const [formDrop, setFormDrop] = useState("");
  // Search over every pickup (owner, 2026-11-25): the ranked list runs ~120 names deep.
  const [formQuery, setFormQuery] = useState("");
  const date = win.dates.includes(formDate) ? formDate : (win.dates[0] ?? "");
  const dropOptions = useMemo(
    () =>
      evaluation.rows.filter(
        (r) => (r.from == null || r.from < date) && r.until == null
      ),
    [evaluation.rows, date]
  );
  const openLeft = openSpots - evaluation.applied.filter((m) => m.drop == null).length;
  const dropName =
    formDrop === "__open" && openLeft > 0
      ? "__open"
      : dropOptions.some((r) => r.name === formDrop)
        ? formDrop
        : (lowestDroppable(dropOptions, protect)?.name ?? "");
  // Players still in the IR slot (no Activate move yet) — the Activate form's choices.
  const stillOnIr = evaluation.rows.filter((r) => r.ir && r.from === INACTIVE);
  const kind = formKind === "activate" && stillOnIr.length > 0 ? "activate" : "add";
  /*
   * Every pickup (or IR player) with a game from the chosen day, RANKED by what the move
   * would add to the plan as it stands — with the chosen drop, in the objective's own
   * units — so the list reads like the Streamers table for that day. ~130 evaluations.
   */
  const addOptions = useMemo(() => {
    if (!date || !dropName) return [];
    const drop = dropName === "__open" ? null : dropName;
    const used = new Set(evaluation.rows.map((r) => r.name));
    const now = planScore(evaluation, state.objective);
    const seats =
      kind === "activate"
        ? prep.roster.filter((s) => stillOnIr.some((r) => r.name === s.name))
        : [...prep.pool.values()].filter((s) => !used.has(s.name));
    return seats
      .map((s) => ({ s, games: [...s.days].filter((d) => d >= date).length }))
      .filter((x) => x.games > 0)
      .map((x) => {
        const e = evaluatePlan(prep, [...state.moves, { id: "", kind, date, add: x.s.name, drop }]);
        return { ...x, gain: e.invalid.size > evaluation.invalid.size ? -Infinity : planScore(e, state.objective) - now };
      })
      .filter((x) => x.gain > -Infinity)
      .sort((a, b) => b.gain - a.gain || b.s.rank - a.s.rank);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prep, evaluation, state.moves, state.objective, date, dropName, kind]);
  const shownAdds = useMemo(() => {
    const q = foldName(formQuery.trim());
    return q ? addOptions.filter((x) => foldName(x.s.name).includes(q)) : addOptions;
  }, [addOptions, formQuery]);
  const addName = shownAdds.some((x) => x.s.name === formAdd) ? formAdd : (shownAdds[0]?.s.name ?? "");

  function addMove() {
    if (!date || !addName || !dropName) return;
    const move: PlannedMove = {
      id: newMoveId(),
      kind,
      date,
      add: addName,
      drop: dropName === "__open" ? null : dropName,
    };
    update({ moves: [...state.moves, move] });
    setFormAdd("");
    setFormDrop("");
    setFormQuery("");
  }

  // ---- render ----
  if (!league.weekSchedule) {
    return (
      <p className="caption">
        No schedule for this week in the export yet — the planner appears after the next
        data refresh.
      </p>
    );
  }
  if (win.dates.length === 0) {
    return (
      <p className="caption">
        No days left in this matchup that a move could still change.
        {league.seasonOver ? " The season is over." : ""}
      </p>
    );
  }

  // Move numbers follow the order the moves happen, as in the moves list.
  const moveNo = new Map(evaluation.applied.map((m, i) => [m.id, i + 1]));
  const addedBy = new Map(evaluation.applied.map((m) => [m.add, m]));
  const droppedBy = new Map(
    evaluation.applied.filter((m) => m.drop).map((m) => [m.drop as string, m])
  );
  // One colour per move, in the order they happen — on the list, on the pickup's days and
  // on the days the dropped player loses (owner, 2026-10-29: the spreadsheet's colours).
  const colorOf = (id: string) => ((moveNo.get(id) ?? 1) - 1) % MOVE_COLORS;
  const plannable = new Set(win.dates);
  const { kept, moved } = orderRows(evaluation.rows, evaluation.applied, lineup);
  const colSpan = win.days.length + 4;
  // Protect / unprotect from the grid itself: the same list as Streamers' chips, so a
  // change here moves both sections (owner, 2026-10-29).
  const toggleProtect = (name: string) => {
    const next = new Set(settings.untouchables);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    updateSettings({ untouchables: [...next] });
  };
  const signed = (v: number, dp = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(dp)}`;
  const invalidMoves = state.moves.filter((m) => evaluation.invalid.has(m.id));

  function renderRow(r: PlanRow) {
    const [code, sev] = playerStatus(r.status);
    const addM = addedBy.get(r.name);
    const dropM = droppedBy.get(r.name);
    const delta = r.starts.size - r.baseStarted;
    return (
      <tr key={r.name}>
        <td className="pl-slot">{r.added ? "+" : (lineup.get(r.name)?.label ?? "")}</td>
        <td className="pl-can">
          {/* Star = keeper (protected, never dropped); crossing arrows = a streaming slot
              Optimize may drop. A pickup from the plan is always a streaming slot. */}
          {r.added ? (
            <span className="pl-can-ic is-droppable" title={`${r.name} is a streamer`}>
              <ShuffleIcon size={14} />
            </span>
          ) : (
            <button
              type="button"
              className={`pl-can-ic ${protect.has(r.name) ? "is-keeper" : "is-droppable"}`}
              aria-pressed={protect.has(r.name)}
              aria-label={
                protect.has(r.name)
                  ? `${r.name}: keeper — click to make droppable`
                  : `${r.name}: droppable — click to keep`
              }
              title={
                protect.has(r.name)
                  ? "Keeper — never dropped. Click to make droppable."
                  : "Droppable — a streaming slot. Click to keep."
              }
              onClick={() => toggleProtect(r.name)}
            >
              {protect.has(r.name) ? <StarIcon size={14} /> : <ShuffleIcon size={14} />}
            </button>
          )}
        </td>
        <td className="ws-player">
          <PlayerLink name={r.name} />
          {code && <span className={`ws-st ${sev}`}> {code}</span>}
          {code && r.statusNote && <span className="ws-st-exp" title="Expected status for this week: today's ESPN status against his expected return date"> {r.statusNote}</span>}
          {addM && (
            <span className={`pl-chip pl-c${colorOf(addM.id)}`}>
              #{moveNo.get(addM.id)} {isAdd(addM) ? "added" : "activated"}{" "}
              {dayLabel(addM.date).split(" ")[0]}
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
          {delta !== 0 && (
            <span className={`pl-delta ${delta > 0 ? "up" : "down"}`}> {signed(delta)}</span>
          )}
        </td>
      </tr>
    );
  }

  return (
    <div className="pl">
      <p className="caption ctx">
        Build up to four plans for the week and compare them. Each day the legal lineup is
        re-seated with the plan applied, so a pickup only counts on nights he would start.
      </p>

      {/* 1. Which scenario: the plans in this week's book. */}
      <div className="pl-plans" role="group" aria-label="Plans">
        <div className="segmented" role="radiogroup" aria-label="Plan">
          {book.plans.map((_, i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={i === book.active}
              className={`seg${i === book.active ? " seg-on" : ""}`}
              onClick={() => writeBook((b) => ({ ...b, active: i }))}
            >
              {planName(i)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="dg-btn"
          onClick={() => addPlan(true)}
          disabled={book.plans.length >= MAX_PLANS}
          title="A new plan starting from this one's moves"
        >
          Copy {planName(book.active)}
        </button>
        <button
          type="button"
          className="dg-btn"
          onClick={() => addPlan(false)}
          disabled={book.plans.length >= MAX_PLANS}
        >
          New blank plan
        </button>
        {book.plans.length > 1 && (
          <button type="button" className="dg-btn" onClick={deletePlan}>
            Delete {planName(book.active)}
          </button>
        )}
      </div>

      {/* The settings fold away behind "Filters" on a phone; the two actions never do. */}
      <div className="pl-bar">
        <FilterBar
          className="controls pl-controls"
          summary={`${state.objective === "cats" ? "Win the matchup" : "Most games"} · ${horizon === "season" ? "Long term" : "Must win"} · ${maxMoves} moves`}
        >
          <div
            className="segmented"
            role="radiogroup"
            aria-label="Drops"
            title="Long term: only drops a player for a pickup who is at least as good over the season. Must win: drops anyone not protected."
          >
            {(
              [
                ["season", "Long term"],
                ["week", "Must win"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={horizon === k}
                className={`seg${horizon === k ? " seg-on" : ""}`}
                onClick={() => update({ horizon: k })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="segmented" role="radiogroup" aria-label="Optimize for">
            {(
              [
                ["cats", "Win the matchup"],
                ["games", "Most games"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={state.objective === k}
                className={`seg${state.objective === k ? " seg-on" : ""}`}
                onClick={() => update({ objective: k })}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="pl-inline">
            Moves to plan
            <select
              className="field field-select"
              value={maxMoves}
              onChange={(e) => update({ maxMoves: Number(e.target.value) })}
            >
              {Array.from({ length: Math.max(15, maxMoves + 1) }, (_, i) => (
                <option key={i} value={i}>
                  {i}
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
        </FilterBar>
        <div className="pl-actions">
          <button
            type="button"
            className="dg-btn on"
            onClick={optimize}
            disabled={busy}
          >
            {busy ? "Optimizing…" : planned ? "Optimize remaining" : "Optimize"}
          </button>
          <button
            type="button"
            className="dg-btn"
            onClick={() => update({ moves: [] })}
            disabled={state.moves.length === 0}
          >
            Clear plan
          </button>
        </div>
      </div>
      {win.rosterLocked && (
        <p className="caption">
          Today&rsquo;s games have started, so the earliest a move can count is tomorrow.
        </p>
      )}

      {/* 2. The answer for the plan on screen. */}
      <div className="metrics metrics-slim">
        <Tile
          label="Started games"
          value={String(evaluation.started)}
          sub={`${signed(evaluation.started - evaluation.baseStarted)} vs no moves`}
        />
        <Tile
          label="Expected cats"
          value={evaluation.expectedCats.toFixed(2)}
          sub={`${signed(evaluation.expectedCats - evaluation.baseCats, 2)} vs no moves`}
        />
        <Tile
          label="Win chance"
          value={winPctText(planWin)}
          sub={`${signed((planWin - baseWin) * 100, 1)} pts vs no moves`}
        />
        <Tile
          label="Moves"
          value={`${planned} / ${maxMoves}`}
          sub={`${acq ? `${acq.used} of ${acq.max} already used` : "limit unknown"}${
            activations ? ` · ${activations} activation${activations > 1 ? "s" : ""}` : ""
          }`}
        />
      </div>

      {/* 3. Every plan against no moves, when there is more than one to weigh. */}
      {compare.length > 1 && (
        <div className="table-scroll pl-compare-wrap">
          <table className="sheet pl-compare">
            <thead>
              <tr>
                <th>Scenario</th>
                <th className="num">Moves</th>
                <th className="num">Starts</th>
                <th className="num">Exp. cats</th>
                <th className="num">Win</th>
              </tr>
            </thead>
            <tbody>
              <tr className="pl-compare-base">
                <td>No moves</td>
                <td className="num mono">0</td>
                <td className="num mono">{evaluation.baseStarted}</td>
                <td className="num mono">{evaluation.baseCats.toFixed(2)}</td>
                <td className="num mono">{winPctText(baseWin)}</td>
              </tr>
              {compare.map((c, i) => {
                const best = Math.max(...compare.map((x) => (state.objective === "games" ? x.started : x.win)));
                const lead = (state.objective === "games" ? c.started : c.win) === best;
                return (
                  <tr
                    key={c.name}
                    className={`row-pick${i === book.active ? " row-sel" : ""}`}
                    tabIndex={0}
                    aria-selected={i === book.active}
                    onClick={() => writeBook((b) => ({ ...b, active: i }))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        writeBook((b) => ({ ...b, active: i }));
                      }
                    }}
                  >
                    <td>
                      {lead ? <strong>{c.name}</strong> : c.name}
                    </td>
                    <td className="num mono">{c.moves}</td>
                    <td className="num mono">
                      {c.started} <span className="pl-cmp-d">{signed(c.started - evaluation.baseStarted)}</span>
                    </td>
                    <td className="num mono">
                      {c.cats.toFixed(2)} <span className="pl-cmp-d">{signed(c.cats - evaluation.baseCats, 2)}</span>
                    </td>
                    <td className="num mono">
                      {winPctText(c.win)} <span className="pl-cmp-d">{signed((c.win - baseWin) * 100, 1)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <CategoryImpact
        league={league}
        before={prep.teamMoments}
        after={evaluation.moments}
        opp={oppMoments}
        beforeLabel="No moves"
        afterLabel={planName(book.active)}
      />

      <div className="pl-layout">
        <div className="pl-moves-col">
          <h3 className="pl-h">Moves</h3>
          {evaluation.applied.length === 0 && invalidMoves.length === 0 ? (
            <p className="caption">
              No moves planned. Press Optimize, or add one below.
            </p>
          ) : (
            <ol className="pl-moves">
              {evaluation.applied.map((m) => {
                const mg = marginal.get(m.id);
                const fa = prep.pool.get(m.add);
                return (
                  <li key={m.id} className={`pl-move pl-c${colorOf(m.id)}`}>
                    <span className="pl-num">{moveNo.get(m.id)}</span>
                    <div className="pl-move-body">
                      <div>
                        <span className="pl-date">{dayLabel(m.date)}</span>{" "}
                        {isAdd(m) ? "Add" : "Activate"} <PlayerLink name={m.add} />{" "}
                        <span className="pl-team">{isAdd(m) ? fa?.nbaTeam : "from IR"}</span>
                        {", "}
                        {m.drop ? (
                          <>
                            drop <PlayerLink name={m.drop} />
                          </>
                        ) : (
                          <em>open spot</em>
                        )}
                      </div>
                      <div className="pl-move-gain">
                        {mg
                          ? `${signed(mg.games)} games · ${signed(mg.cats, 2)} cats`
                          : "a later move depends on this one"}
                      </div>
                      {mg && (
                        <MoveImpact
                          league={league}
                          add={{ name: m.add, avg: (prep.pool.get(m.add) ?? prep.roster.find((r) => r.name === m.add))?.avg, games: mg.addGames }}
                          drop={m.drop ? { name: m.drop, avg: prep.roster.find((r) => r.name === m.drop)?.avg, games: mg.dropGames } : null}
                          without={mg.without}
                          withMove={evaluation.moments}
                          opp={oppMoments}
                        />
                      )}
                    </div>
                    <button
                      type="button"
                      className="dg-btn sm"
                      aria-label={`Remove move ${moveNo.get(m.id)}`}
                      onClick={() => update({ moves: state.moves.filter((x) => x.id !== m.id) })}
                    >
                      Remove
                    </button>
                  </li>
                );
              })}
              {invalidMoves.map((m) => (
                <li key={m.id} className="pl-move pl-move-bad">
                  <span className="pl-num">!</span>
                  <div className="pl-move-body">
                    <div>
                      <span className="pl-date">{dayLabel(m.date)}</span>{" "}
                      {isAdd(m) ? "Add" : "Activate"} {m.add}
                      {m.drop ? `, drop ${m.drop}` : ""}
                    </div>
                    <div className="pl-move-gain">{evaluation.invalid.get(m.id)}</div>
                  </div>
                  <button
                    type="button"
                    className="dg-btn sm"
                    onClick={() => update({ moves: state.moves.filter((x) => x.id !== m.id) })}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ol>
          )}

          <h3 className="pl-h">Add a move</h3>
          <div className="pl-form">
            {stillOnIr.length > 0 && (
              <div className="segmented" role="radiogroup" aria-label="Move type">
                {(
                  [
                    ["add", "Pick up"],
                    ["activate", "Activate from IR"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={kind === k}
                    className={`seg${kind === k ? " seg-on" : ""}`}
                    onClick={() => {
                      setFormKind(k);
                      setFormAdd("");
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <label>
              <span>Day</span>
              <select
                className="field field-select"
                value={date}
                onChange={(e) => setFormDate(e.target.value)}
              >
                {win.dates.map((d) => (
                  <option key={d} value={d}>
                    {dayLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{kind === "activate" ? "Activate" : "Add"}</span>
              <input
                type="search"
                className="field"
                placeholder={`Search ${addOptions.length} players`}
                value={formQuery}
                onChange={(e) => {
                  setFormQuery(e.target.value);
                  setFormAdd("");
                }}
              />
              {formQuery.trim() && shownAdds.length === 0 && (
                <span className="caption" style={{ margin: 0 }}>
                  No one by that name with a game from {dayLabel(date)}.
                </span>
              )}
              <select
                className="field field-select"
                value={addName}
                onChange={(e) => setFormAdd(e.target.value)}
              >
                {shownAdds.map(({ s, games, gain }) => (
                  <option key={s.name} value={s.name}>
                    {s.name} · {s.nbaTeam} · {games}g ·{" "}
                    {state.objective === "games"
                      ? `${signed(Math.round(gain))} starts`
                      : `${signed(gain, 2)} cats`}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Drop</span>
              <select
                className="field field-select"
                value={dropName}
                onChange={(e) => setFormDrop(e.target.value)}
              >
                {openLeft > 0 && <option value="__open">Open roster spot</option>}
                {dropOptions.map((r) => (
                  <option key={r.name} value={r.name}>
                    {r.name}
                    {protect.has(r.name) && !r.added ? " (protected)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="dg-btn"
              onClick={addMove}
              disabled={!addName || !dropName}
            >
              Add move
            </button>
          </div>
        </div>

        <div className="pl-grid-col">
          <div className="table-scroll">
            <table className="sheet ws-table pl-table">
              <thead>
                <tr>
                  <th className="pl-slot">Slot</th>
                  <th
                    className="pl-can"
                    title="Star = keeper, never dropped. Arrows = droppable streaming slot. Click to switch — shared with Streamers' Protect list."
                  >
                    Keep
                  </th>
                  <th>Player</th>
                  {win.days.map((d) => (
                    <th
                      key={d}
                      className={`ws-day${d === win.today ? " ws-today" : ""}${
                        plannable.has(d) ? "" : " ws-past"
                      }`}
                    >
                      {dayLabel(d)}
                    </th>
                  ))}
                  <th className="num" title="Started games from the first day a move can change">
                    Starts
                  </th>
                </tr>
              </thead>
              <tbody>
                {kept.map((r) => renderRow(r))}
                {moved.length > 0 && (
                  <tr className="pl-group">
                    <td colSpan={colSpan}>Moves — who goes out, who comes in</td>
                  </tr>
                )}
                {moved.map((r) => renderRow(r))}
              </tbody>
              <tfoot>
                <tr>
                  <td />
                  <td />
                  <td className="ws-foot-l">Starts, with plan</td>
                  {win.days.map((d) => {
                    const x = evaluation.perDay.find((p) => p.date === d);
                    return (
                      <td
                        key={d}
                        className={`ws-count${x && x.playing > win.slots ? " ws-over" : ""}${
                          x && x.started > x.baseStarted ? " pl-gain" : ""
                        }`}
                        title={
                          x && x.playing > win.slots
                            ? `${x.playing} players have games for ${win.slots} spots`
                            : undefined
                        }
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
              </tfoot>
            </table>
          </div>
        </div>
      </div>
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
  /** Colour of the move that added him, or null. */
  addColor: number | null;
  /** Colour of the move that dropped him, or null. */
  dropColor: number | null;
}) {
  const onRoster = (row.from == null || row.from <= d) && (row.until == null || d < row.until);
  let cls = "ws-cell";
  let title: string | undefined;
  if (!plannable) {
    // A day already played (or locked): what happened then is banked, not planned.
    // A pickup was not on the roster yet, so his row stays empty.
    cls += " ws-past";
    if (row.added) return <td className={cls}>—</td>;
    if (game) cls += " ws-game";
  } else if (!onRoster) {
    cls += " pl-off";
  } else if (row.starts.has(d)) {
    cls += " ws-game";
  } else if (row.playing.has(d)) {
    cls += " ws-sits";
    title = `${row.name} has a game but sits — more players than starting spots`;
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

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div className="metric-value mono">{value}</div>
      {sub && <div className="metric-delta mono">{sub}</div>}
    </div>
  );
}

const MOVE_COLORS = 8;


/**
 * The grid's two groups: players no move touches, in today's lineup order (by value when
 * the live feed has no slots yet); then, move by move, the
 * player going out above the one coming in, so each pair reads together. A pickup who is
 * later dropped himself appears once, at his own add.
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

/** The form's default drop: the lowest-value player you have not protected. */
function lowestDroppable(rows: PlanRow[], protect: Set<string>): PlanRow | undefined {
  const ok = rows.filter((r) => r.added || !protect.has(r.name));
  return ok.sort((a, b) => a.value - b.value)[0];
}

/**
 * What one move does, in plain terms (owner, 2026-11-21): which categories it helps and
 * hurts (your chance of winning each, without the move -> with it), the added and dropped
 * players' per-game lines in those categories, and the games each gains or loses. Only the
 * categories that move are listed; the rest collapse into one line. Fits a phone without
 * sideways scrolling. "Without" is the plan minus this move only - the same pair as its
 * cats figure.
 */
function MoveImpact({
  league,
  add,
  drop,
  without,
  withMove,
  opp,
}: {
  league: LeagueData;
  add: { name: string; avg?: number[]; games: number };
  drop: { name: string; avg?: number[]; games: number } | null;
  without: Moments;
  withMove: Moments;
  opp: Moments;
}) {
  const pBefore = categoryProbabilities(league, without, opp);
  const pAfter = categoryProbabilities(league, withMove, opp);
  const att: Record<string, string> = { "FG%": "FGA", "FT%": "FTA", "3P%": "3PA" };
  const perGame = (avg: number[] | undefined, c: string) => {
    if (!avg) return "—";
    if (att[c] && !(avg[league.stats.indexOf(att[c])] > 0)) return "—";
    const v = categoryValue(league.stats, avg, c);
    return c.includes("%") ? `${(v * 100).toFixed(0)}%` : v.toFixed(1);
  };
  const rows = league.categories
    .map((c, i) => ({ c, before: pBefore[i], after: pAfter[i], d: pAfter[i] - pBefore[i] }))
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const moved = rows.filter((r) => Math.abs(r.d) >= 0.01);
  const still = rows.filter((r) => Math.abs(r.d) < 0.01).map((r) => r.c);
  const pct = (p: number) => `${(p * 100).toFixed(1)}%`;
  const chg = (d: number) => `${d > 0 ? "+" : "−"}${Math.abs(d * 100).toFixed(1)}%`;
  const last = (n: string) => n.split(" ").slice(-1)[0];
  const gamesText = (g: number) => `${g > 0 ? "+" : g < 0 ? "−" : "±"}${Math.abs(g)} game${Math.abs(g) === 1 ? "" : "s"}`;
  return (
    <details className="pl-impact">
      <summary>Impact</summary>
      <p className="pl-impact-line">
        {add.name} {gamesText(add.games)}
        {drop && ` · ${drop.name} ${gamesText(-drop.games)}`}
      </p>
      {moved.length > 0 ? (
        <table className="pl-impact-table">
          <thead>
            <tr>
              <th>Cat</th>
              <th className="num">
                {last(add.name)}
                {drop ? ` / ${last(drop.name)}` : ""}
              </th>
              <th className="num">Win</th>
              <th className="num">Change</th>
            </tr>
          </thead>
          <tbody>
            {moved.map((r) => (
              <tr key={r.c}>
                <td className="pl-impact-cat">{r.c}</td>
                <td className="num mono">
                  {perGame(add.avg, r.c)}
                  {drop ? ` / ${perGame(drop.avg, r.c)}` : ""}
                </td>
                <td className="num mono">{pct(r.after)}</td>
                <td className={`num mono ${r.d > 0 ? "pl-impact-up" : "pl-impact-down"}`}>{chg(r.d)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="pl-impact-line">No category changes by a point or more.</p>
      )}
      {still.length > 0 && moved.length > 0 && <p className="pl-impact-still">No change: {still.join(", ")}</p>}
    </details>
  );
}