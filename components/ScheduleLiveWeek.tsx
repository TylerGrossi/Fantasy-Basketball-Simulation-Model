"use client";

import { useMemo } from "react";
import { expectedText, winPctText, type LeagueData, type Matchup, type TeamSide } from "@/lib/league";
import { remainingSide } from "@/lib/liveAdjust";
import { useLiveWin } from "@/lib/useLiveSides";
import type { WeekGames } from "@/lib/weekGames";

/**
 * The CURRENT week's row on the Schedule, live: the most likely final score and the
 * chance to win, from `useLiveWin` — the one live number Current Matchup, League Home and
 * Game Day show — instead of the export's snapshot, which read as a different (stale)
 * figure from every other page (owner, 2026-10-21).
 *
 * `cells` renders the desktop table's score, win % and three GP cells; `mobile` the phone
 * row's preview text.
 *
 * GP (owner, 2026-12-06: "the same logic as the current matchup for games played"): games
 * played so far (ESPN's live GP over the counted lines) + Current Matchup's games LEFT
 * (the gauge's live sides - today's games stay left until they are played, then the
 * unplayed share of a game in progress). A game in progress is in ESPN's GP already, so
 * its unplayed share is taken back out of "left" to count it once. Other teams (the
 * league average): League Home's live sides (remainingSide on the export's rosters).
 * Before the live data lands, or without it, the export's snapshot (`games`).
 */
export default function ScheduleLiveWeek({
  league,
  matchup,
  isHome,
  teamId,
  variant,
  allMatchups,
  games,
}: {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  teamId: number;
  variant: "cells" | "mobile";
  /** Every matchup this week (export rosters), for the league average's games left. */
  allMatchups?: Matchup[];
  /** The export's snapshot of this week's GP, the fallback. */
  games?: WeekGames;
}) {
  const { outcome, live, you, opp } = useLiveWin(league, matchup, isHome, teamId);

  const gp = useMemo(() => {
    const gl = live.gameLeft;
    // Games left, minus the unplayed share of games already in ESPN's GP.
    const left = (side: TeamSide, playedToday: string[] | null) => {
      const played = new Set(playedToday ?? []);
      return side.players.reduce((a, p) => {
        let n = p.gamesLeft;
        if (gl && played.has(p.name) && (p.nbaGamesLeft ?? 0) > 0) {
          n -= (p.gamesLeft * (gl[p.nbaTeam] ?? 0)) / (p.nbaGamesLeft ?? 1);
        }
        return a + Math.max(0, n);
      }, 0);
    };
    const oppId = isHome ? matchup.awayId : matchup.homeId;
    const g = (live.games ?? []).find((x) => x.homeId === teamId || x.awayId === teamId);
    const playedOf = (id: number) => {
      const x = (live.games ?? []).find((m) => m.homeId === id || m.awayId === id);
      if (!x) return null;
      return (x.homeId === id ? x.homeGp : x.awayGp) ?? null;
    };
    const mineP = live.youLines ? live.youLines.reduce((a, l) => a + l.gp, 0) : playedOf(teamId);
    const oppP = live.oppLines ? live.oppLines.reduce((a, l) => a + l.gp, 0) : playedOf(oppId);
    if (mineP == null || oppP == null || !g) return null;
    const mine = mineP + left(you, live.youPlayed);
    const theirs = oppP + left(opp, live.oppPlayed);

    // League average: every team, yours and your opponent's from the gauge above.
    const totals: number[] = [mine, theirs];
    for (const m of allMatchups ?? []) {
      if ([m.homeId, m.awayId].includes(teamId)) continue;
      const x = (live.games ?? []).find((y) => y.homeId === m.homeId && y.awayId === m.awayId);
      if (!x || x.homeGp == null || x.awayGp == null) return { mine, theirs, avg: null };
      const h = remainingSide(league, m.home, x.homePlayedToday, gl);
      const w = remainingSide(league, m.away, x.awayPlayedToday, gl);
      totals.push(x.homeGp + left(h, x.homePlayedToday), x.awayGp + left(w, x.awayPlayedToday));
    }
    return { mine, theirs, avg: totals.reduce((a, b) => a + b, 0) / totals.length };
  }, [live, you, opp, allMatchups, league, matchup, isHome, teamId]);

  if (variant === "mobile") return <>{winPctText(outcome.win)} win</>;

  const mineGp = gp ? Math.round(gp.mine) : games?.mine;
  const oppGp = gp ? Math.round(gp.theirs) : games?.opp;
  const avgGp = gp?.avg ?? games?.avg ?? null;
  const n = (x: number | null | undefined) => (x == null ? "—" : String(x));

  // Expected categories won (owner, 2026-12-06), shown "5.9-9.1" like the later weeks.
  return (
    <>
      <td className="num sched-proj">
        {expectedText(outcome)}
      </td>
      <td
        className="num"
        style={{ fontWeight: 700, color: outcome.win >= 0.5 ? "var(--good)" : "var(--bad)" }}
      >
        {winPctText(outcome.win)}
      </td>
      {!league.format?.oneGame && (
        <>
      <td className="num sched-proj">{n(mineGp)}</td>
      <td className="num sched-proj">{n(oppGp)}</td>
      <td className="num sched-proj">{avgGp == null ? "—" : avgGp.toFixed(1)}</td>
        </>
      )}
    </>
  );
}
