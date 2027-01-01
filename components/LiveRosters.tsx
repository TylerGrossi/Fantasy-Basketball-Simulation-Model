"use client";

import { useMemo } from "react";
import type { LeagueData, Matchup, TeamSide } from "@/lib/league";
import { playerExpectedGames, sideMoments } from "@/lib/league";
import { useLiveSides, useProjectedSides } from "@/lib/useLiveSides";
import { startingLayout, useCrowdedDays } from "@/lib/useCrowdedDays";
import { liveRoster } from "@/lib/liveAdjust";
import { lineupOrder } from "@/lib/lineupOrder";
import { useLiveTotals } from "@/lib/useLiveTotals";
import RosterView from "./RosterView";
import WeekSchedule from "./WeekSchedule";

/**
 * Current Matchup's Roster and Schedule tabs on TODAY's ESPN rosters (owner, 2026-10-27):
 * a pickup shows the moment ESPN has him, not at the next scheduled export. Only the
 * roster moves — games left stay the export's week counts, as they always read on these
 * two tabs. Shares the page's one live poller (lib/useLiveTotals).
 */
interface Props {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  teamId: number;
  youName: string;
  oppName: string;
  /** false = the export's rosters, never fetch (?demo=1). */
  live?: boolean;
  /** Both rosters' ESPN eligible slots - the Schedule's crowded-day lineups check positions. */
  eligibility?: Record<string, string[]>;
  /** A future week (lib/futureWeek.ts): the grid drops its crowded-days line. */
  preview?: boolean;
}

function useLiveRosters({ league, matchup, isHome, teamId, live = true }: Props) {
  const youRaw = isHome ? matchup.home : matchup.away;
  const oppRaw = isHome ? matchup.away : matchup.home;
  const t = useLiveTotals(league.period, teamId, youRaw.current, oppRaw.current, live);
  const you = useMemo(
    () => liveRoster(league, youRaw, t.youToday, t.youAdded),
    [league, youRaw, t.youToday, t.youAdded]
  );
  const opp = useMemo(
    () => liveRoster(league, oppRaw, t.oppToday, t.oppAdded),
    [league, oppRaw, t.oppToday, t.oppAdded]
  );
  // Today's ESPN lineup per side, for display order (lib/lineupOrder.ts).
  const youLineup = useMemo(() => lineupOrder(t.youToday), [t.youToday]);
  const oppLineup = useMemo(() => lineupOrder(t.oppToday), [t.oppToday]);
  return { you, opp, youLineup, oppLineup };
}

/**
 * xGL per player (owner, 2026-12-06), for the Schedule and Roster tabs: on the win
 * probability's sides, the same number Matchup Odds' xGames sums - starts still to play x
 * Will They Play, + bench fill. Will They Play covers the current week only, so on a
 * future week it is his starts after crowded-day sits.
 */
function useXgl({ league, matchup, isHome, teamId, live = true }: Props) {
  const projected = useProjectedSides(league, matchup, isHome, teamId, live);
  const xOf = (side: TeamSide) => new Map(side.players.map((p) => [p.name, playerExpectedGames(league, p)]));
  const youX = useMemo(() => xOf(projected.you), [league, projected.you]); // eslint-disable-line react-hooks/exhaustive-deps
  const oppX = useMemo(() => xOf(projected.opp), [league, projected.opp]); // eslint-disable-line react-hooks/exhaustive-deps
  return { youX, oppX, projected };
}

/**
 * A side's rows with COUNTED games from the recounted sides (owner, 2026-12-06): the
 * Roster's "GL (counted)" used the export's by-value rule while the Schedule greys the
 * Bench recommendation's sits, so the two tabs sat different players on one crowded day.
 */
function withCounted(side: TeamSide, recounted: TeamSide): TeamSide {
  const counted = new Map(recounted.players.map((p) => [p.name, p.gamesLeft]));
  return {
    ...side,
    players: side.players.map((p) => (counted.has(p.name) ? { ...p, gamesLeft: counted.get(p.name)! } : p)),
  };
}

export function LiveRosterView(props: Props) {
  const rosters = useLiveRosters(props);
  const { youLineup, oppLineup } = rosters;
  const { youX, oppX, projected } = useXgl(props);
  const you = useMemo(() => withCounted(rosters.you, projected.you), [rosters.you, projected.you]);
  const opp = useMemo(() => withCounted(rosters.opp, projected.opp), [rosters.opp, projected.opp]);
  // One counted game a week: the games he can still play, not the one that will count.
  const oneGame = !!props.league.format?.oneGame;
  const all = (s: TeamSide): TeamSide =>
    oneGame ? { ...s, players: s.players.map((p) => ({ ...p, gamesLeft: p.week?.games ?? 0 })) } : s;
  return (
    <RosterView
      youXgl={oneGame ? undefined : youX}
      oppXgl={oneGame ? undefined : oppX}
      league={props.league}
      you={all(you)}
      opp={all(opp)}
      youLineup={youLineup}
      oppLineup={oppLineup}
      youName={props.youName}
      oppName={props.oppName}
    />
  );
}

export function LiveWeekSchedule(props: Props) {
  const { you, opp, youLineup, oppLineup } = useLiveRosters(props);
  // Who sits on a crowded day still to play: the Bench section's recommendation
  // (lib/crowdedDays.ts), each side scored against the other (owner, 2026-11-03).
  const { league, matchup, isHome, teamId, live = true, eligibility } = props;
  const sides = useLiveSides(league, matchup, isHome, teamId, live);
  const youM = useMemo(() => sideMoments(sides.you, sides.live.you), [sides.you, sides.live.you]);
  const oppM = useMemo(() => sideMoments(sides.opp, sides.live.opp), [sides.opp, sides.live.opp]);
  const youCrowded = useCrowdedDays(
    league, sides.you.players, youM, oppM, sides.live.youToday, sides.live.gameLeft, eligibility
  );
  const oppCrowded = useCrowdedDays(
    league, sides.opp.players, oppM, youM, sides.live.oppToday, sides.live.gameLeft, eligibility
  );
  const xgl = useXgl(props);
  const { youX, oppX } = league.format?.oneGame ? { youX: undefined, oppX: undefined } : xgl;
  return (
    <WeekSchedule
      league={league}
      layout={startingLayout(league)}
      eligibility={eligibility}
      preview={props.preview}
      sides={[
        { label: props.youName, players: you.players, lineup: youLineup, crowded: youCrowded, xGames: youX },
        { label: props.oppName, players: opp.players, lineup: oppLineup, crowded: oppCrowded, xGames: oppX },
      ]}
    />
  );
}

