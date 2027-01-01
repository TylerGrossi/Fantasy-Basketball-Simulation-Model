"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { FreeAgent, LeagueData } from "./league";
import type { Moments } from "./probability";
import { makeSeasonEngine, packCurrent, pickupPlayer, type SeasonPack } from "./seasonOdds";

export interface OddsMove {
  /** Pickup and drop together: a different drop is a different move. */
  key: string;
  add: FreeAgent;
  drop: string | null;
  /** Your projected week with the move (lib/planner.ts evaluatePlan). */
  moments: Moments;
}

/**
 * Δ PLAYOFF per move (owner, 2027-01-01): the change in your chance of making the playoffs,
 * in percentage points, by the season engine (lib/seasonOdds.ts), the one behind the
 * Playoffs page and Recent Moves. Your matchup this week uses the page's live sides; every
 * later week plays with the pickup on your roster instead of the drop.
 *
 * A run is ~20ms and there are ~120 moves, so nothing runs until the table is near the
 * screen, `first` (the rows showing) goes before the rest, and it is one run per task so
 * the page never stalls. The 90-second live poll hands over new objects even when nothing
 * changed; the work restarts only when a number did, and the last answers stay up meanwhile.
 *
 * It waits for `ready` because the page is hydrated at idle priority: today's date, set on
 * mount, lands only once nothing else is queued. Runs started before it held it back for
 * ~15 seconds, with the days already played still in the table.
 */
export function useMoveOdds(opts: {
  league: LeagueData;
  season: SeasonPack | null | undefined;
  teamId: number;
  oppId: number;
  /** Your week with no move, and your opponent's. */
  you: Moments;
  opp: Moments;
  moves: OddsMove[];
  /** Keys to work out first. */
  first: string[];
  /** The table: the runs wait until it is near the screen. */
  near: RefObject<HTMLElement | null>;
  /** False until the page knows today's date (see below). */
  ready: boolean;
}): { has: boolean; done: boolean; get: (key: string) => number | null } {
  const { league, season, teamId, oppId, you: mine, opp: theirs, moves, near, ready } = opts;
  // Once the regular season is over the chance is 0 or 100 whatever you do, and a league
  // that sends every team to the playoffs has nothing to change.
  const has =
    !!season &&
    season.inputs.currentWeek <= season.inputs.regularSeasonWeeks &&
    season.inputs.playoffTeams < season.inputs.teams.length;
  const any = moves.length > 0;
  const [seen, setSeen] = useState(false);
  const [deltas, setDeltas] = useState<Map<string, number>>(new Map());
  const engine = useRef<{ season: SeasonPack; league: LeagueData; e: ReturnType<typeof makeSeasonEngine> } | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  useEffect(() => {
    const el = near.current;
    if (!has || !any || seen || !el) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const io = new IntersectionObserver((xs) => xs.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near, has, any, seen]);

  const sig = useMemo(
    () =>
      has
        ? [mine, theirs, ...moves.map((m) => m.moments)].map((m) => `${m.mu.join()}/${m.var.join()}`).join("|") +
          moves.map((m) => m.key).join("|")
        : "",
    [has, mine, theirs, moves]
  );

  useEffect(() => {
    if (!has || !season || !seen || !ready) return;
    const { you, opp, moves, first } = latest.current;
    const out = new Map<string, number>();
    const ahead = new Set(first);
    const queue = [...moves.filter((m) => ahead.has(m.key)), ...moves.filter((m) => !ahead.has(m.key))];
    const exported = packCurrent(season);
    // A future week's preview: this week stays the export's and the move starts that week.
    const future = league.period > season.inputs.currentWeek;
    const from = future ? league.period : season.inputs.currentWeek + 1;
    const sides = (mine: Moments) => (future ? exported : { ...exported, [teamId]: mine, [oppId]: opp });
    let base = 0;
    let i = -1;
    let painted = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      if (engine.current?.season !== season || engine.current.league !== league) {
        engine.current = { season, league, e: makeSeasonEngine(league, season.inputs) };
      }
      const e = engine.current.e;
      if (i < 0) {
        base = e.run({ current: sides(you) }).get(teamId)?.playoff ?? 0;
      } else if (i < queue.length) {
        const m = queue[i];
        const add = pickupPlayer(
          season.inputs,
          { name: m.add.name, nbaTeam: m.add.nbaTeam, avg: m.add.avg, value: m.add.value ?? season.players[m.add.name]?.value ?? 0 },
          from
        );
        const odds = e.run({
          current: sides(m.moments),
          changes: [{ teamId, drop: m.drop ? [m.drop] : [], add: [add], ...(future ? { fromWeek: from } : {}) }],
        });
        out.set(m.key, (odds.get(teamId)?.playoff ?? 0) - base);
      }
      i++;
      const end = i >= queue.length;
      // Repaint a few times a second, not once per move.
      if (end || performance.now() - painted > 250) {
        painted = performance.now();
        const snap = new Map(out);
        setDeltas((old) => (end ? snap : new Map([...old, ...snap])));
      }
      if (!end) timer = setTimeout(step, 0);
    };
    timer = setTimeout(step, 0);
    return () => clearTimeout(timer);
  }, [has, seen, ready, sig, season, league, teamId, oppId]);

  return {
    has,
    done: has && moves.every((m) => deltas.has(m.key)),
    get: (key) => deltas.get(key) ?? null,
  };
}
