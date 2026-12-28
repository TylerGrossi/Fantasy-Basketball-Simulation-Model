"use client";

import { useMemo } from "react";
import type { LeagueData, Matchup } from "./league";
import { sideMoments } from "./league";
import { lineupOrder } from "./lineupOrder";
import { preparePlan } from "./planner";
import { useProjectedSides } from "./useLiveSides";
import { useMoveWindow } from "./useMoveWindow";
import { useSettings } from "./useSettings";

/**
 * The week as both schedule sections see it (owner, 2026-12-20 rework): the gauge's sides
 * and lineup rule, today's ESPN lineup (who is on IR), the days a move can still change,
 * the live free-agent pool and the planner's prepared context. Streamers and the Week
 * Planner both read it, so their day columns, starts and win chances always agree.
 */
export function usePlanPrep(
  league: LeagueData,
  matchup: Matchup,
  isHome: boolean,
  teamId: number,
  liveEnabled: boolean
) {
  const { live, you, opp, rule } = useProjectedSides(league, matchup, isHome, teamId, liveEnabled);
  const [settings, updateSettings] = useSettings();
  const win = useMoveWindow(league, live.gameLeft);
  const youMoments = useMemo(() => sideMoments(you, live.you), [you, live.you]);
  const oppMoments = useMemo(() => sideMoments(opp, live.opp), [opp, live.opp]);
  // Anyone on either live roster is not a free agent any more, whatever the export says.
  const pool = useMemo(() => {
    const taken = new Set([...(live.youToday ?? []), ...(live.oppToday ?? [])].map((t) => t.name));
    return league.freeAgents.filter((fa) => !taken.has(fa.name));
  }, [league.freeAgents, live.youToday, live.oppToday]);
  const lineup = useMemo(() => lineupOrder(live.youToday), [live.youToday]);
  const ir = useMemo(
    () => new Set([...lineup].filter(([, v]) => v.label === "IR").map(([name]) => name)),
    [lineup]
  );
  const openSpots = settings.hasOpenSpot ? 1 : 0;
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
  return { live, you, opp, rule, settings, updateSettings, win, youMoments, oppMoments, pool, lineup, ir, openSpots, prep };
}
