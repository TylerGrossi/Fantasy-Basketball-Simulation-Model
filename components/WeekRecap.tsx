import { boxColumns } from "@/lib/format";
import type { ReactNode } from "react";
import Link from "next/link";
import { AcquisitionLine, CategorySheet, PlayerBoxTable, boardScore, tally } from "./BoxScoreSheet";
import Board from "./Board";
import WeekStory, { DayGrid } from "./WeekStory";
import BoxDayToggle from "./BoxDayToggle";
import { type LeagueData } from "@/lib/league";
import type { BoxScores, GameLogs } from "@/lib/loadLeague";
import { buildWeekStory } from "@/lib/weekStory";
import type { PreWeekLog } from "@/lib/predictions";

/**
 * A completed week, laid out the way ESPN's box-score page lays it out: the head-to-head
 * category sheet, the acquisition line, and a per-player box table for each side.
 *
 * NOT a component — a plain function returning the three panels the mobile 3-tab control
 * (You / Matchup / Opponent) and the desktop continuous layout both need, so a server
 * page can distribute them into `<ScoreboardTabs>` without this file knowing tabs exist.
 * `CategorySheet`/`AcquisitionLine`/`PlayerBoxTable` are shared with Scoreboard.tsx (the
 * CURRENT week, which needs the same three panels built from live totals) — see
 * components/BoxScoreSheet.tsx.
 *
 * The player tables come from `boxscores.json` — ESPN's own per-player weekly totals,
 * collected in the loop `build_period_results` already runs, so they cost no extra
 * requests. Summing them reproduces the team's category totals exactly, which is worth
 * knowing: there is no bench to separate out, because ESPN only lists the players whose
 * stats counted.
 *
 * Called from a server component, so the browser never receives `periodResults`.
 */
export function buildWeekRecap({
  league,
  period,
  teamId,
  myTeamId,
  box,
  logs = null,
  preLog = null,
  gameSpread = {},
}: {
  league: LeagueData;
  period: number;
  /**
   * Whose game to show. Defaults to your own team upstream, but the strip's links can
   * point it at ANY team in the period — the panels are built from that team's side, so
   * "mine"/"opp" mean the selected game's two teams, not necessarily you.
   */
  teamId: number;
  /**
   * YOUR team, which is not necessarily the one being shown. Only used to keep your own
   * game marked in the strip while you're looking at somebody else's — otherwise it
   * becomes one anonymous card among five.
   */
  myTeamId: number;
  /** Per-player lines, or null when the export predates them. */
  box: BoxScores | null;
  /** Each counted player-day of finished weeks (gamelogs.json), for the day-by-day
   *  charts; null leaves those charts out. */
  logs?: GameLogs | null;
  /** The pre-week forecast log, for forecast vs result; null leaves it out. */
  preLog?: PreWeekLog | null;
  /** Single-game spreads (game-spread.json) for Game Score. */
  gameSpread?: Record<string, number>;
}): {
  oppId: number;
  /** The scoreline on its own, for the mobile slot above the tabs — see Board.tsx. */
  board: ReactNode;
  matchup: ReactNode;
  mine: ReactNode;
  opp: ReactNode;
} | null {
  const result = (league.periodResults ?? []).find((p) => p.period === period);
  const mine = result?.games.find((g) => g.homeId === teamId || g.awayId === teamId);
  if (!result || !mine) return null;

  const byId = new Map(league.teams.map((t) => [t.id, t]));
  const name = (id: number) => byId.get(id)?.name ?? "Unknown";
  const abbrev = (id: number) => byId.get(id)?.abbrev || name(id).slice(0, 4);
  const record = (id: number) => {
    const t = byId.get(id);
    return t ? `${t.wins}-${t.losses}-${t.ties}` : "";
  };

  const isHome = mine.homeId === teamId;
  const you = isHome ? mine.home : mine.away;
  const opp = isHome ? mine.away : mine.home;
  const oppId = isHome ? mine.awayId : mine.homeId;
  const youAcq = isHome ? mine.homeAcq : mine.awayAcq;
  const oppAcq = isHome ? mine.awayAcq : mine.homeAcq;

  const score = boardScore(league, you, opp);

  const linesFor = (id: number) => box?.periods[String(period)]?.[String(id)] ?? [];
  // Unknown, not zero, in a league whose player lines the site does not have.
  const gp = (id: number) => (box ? linesFor(id).reduce((a, l) => a + (l.gp || 0), 0) : undefined);

  // The analysis (charts, day grids, box-score heat) — lib/weekStory.ts.
  const story = buildWeekStory({
    league,
    period,
    focusId: teamId,
    oppId,
    focusVec: you,
    oppVec: opp,
    logs,
    box: box ? { stats: box.stats, focus: linesFor(teamId), opp: linesFor(oppId) } : null,
    preLog,
    gameSpread,
  });

  const board = (
    <Board
      youName={name(teamId)}
      oppName={name(oppId)}
      youScore={score.you}
      oppScore={score.opp}
      tie={score.tie}
      status="Final"
      youMeta={record(teamId)}
      oppMeta={record(oppId)}
    />
  );

  const matchup = (
    <>
      {/*
        Every matchup in the league that week — the strip ESPN puts above the box score,
        so a week reads as a league event rather than just your own game.

        Each card SELECTS its game: the whole page below re-renders for whichever one is
        showing. Links carrying `?game=`, not client state, so the choice survives a
        reload and is shareable, and so the panels stay server-rendered — the alternative
        was shipping every game's box tables to the browser to switch between them.
      */}
      <div className="rc-strip">
        {result.games.map((g) => {
          const home = tally(league, g.home, g.away);
          const pts = league.format?.kind === "points" ? boardScore(league, g.home, g.away) : null;
          const shown = g.homeId === teamId || g.awayId === teamId;
          const yours = g.homeId === myTeamId || g.awayId === myTeamId;
          return (
            <Link
              href={`/scoreboard?period=${period}&game=${g.homeId}`}
              scroll={false}
              aria-current={shown ? "true" : undefined}
              className={`rc-game ${shown ? "rc-game-on" : ""} ${yours ? "rc-game-you" : ""}`}
              key={g.homeId}
            >
              <RcSide
                name={name(g.homeId)}
                score={pts ? pts.you.toFixed(1) : `${home.win}-${home.loss}-${home.tie}`}
                won={home.win > home.loss}
              />
              <RcSide
                name={name(g.awayId)}
                score={pts ? pts.opp.toFixed(1) : `${home.loss}-${home.win}-${home.tie}`}
                won={home.loss > home.win}
              />
            </Link>
          );
        })}
      </div>

      {/* The head-to-head, in the app's own board rather than a copy of ESPN's chrome.
          Board, acquisition/GP line and category sheet share ONE panel on desktop — see
          the note in Scoreboard.tsx. */}
      <div className="sb-panel">
      {board}

      <CategorySheet
        league={league}
        youName={name(teamId)}
        oppName={name(oppId)}
        youVec={you}
        oppVec={opp}
      />

      {/* Under the sheet, matching Scoreboard.tsx — a footnote about how the week was
          managed, after the categories rather than between them and the score. */}
      <AcquisitionLine
        youName={name(teamId)}
        oppName={name(oppId)}
        youAcq={youAcq}
        oppAcq={oppAcq}
        youGp={gp(teamId)}
        oppGp={gp(oppId)}
      />
      </div>

      {/* How the week played out (components/WeekStory.tsx). */}
      <WeekStory
        data={story}
        focus={{ name: name(teamId), abbrev: abbrev(teamId) }}
        opp={{ name: name(oppId), abbrev: abbrev(oppId) }}
        points={league.format?.kind === "points"}
      />
    </>
  );

  const columns = boxColumns(league.format, league.categories);
  const lines = (id: number) => box?.periods[String(period)]?.[String(id)] ?? [];

  return {
    oppId,
    board,
    matchup,
    // One counted score a player: Points by player above already lists them all.
    // Each team panel: the box score, or the same players day by day (owner, 2026-11-10).
    mine: league.format?.oneGame ? null : (
      <BoxDayToggle
        box={
          <PlayerBoxTable
            title={`${name(teamId)} box score`}
            stats={box?.stats ?? league.stats}
            lines={lines(teamId)}
            columns={columns}
            heat={story.focus.heat}
          />
        }
        days={
          <DayGrid
            title={`${name(teamId)} day by day`}
            detail={story.focus}
            dates={story.gameDates}
            vsCap={story.vsCap}
            side="focus"
          />
        }
        hasDays={story.gameDates.length > 0 && story.focus.players.length > 0}
      />
    ),
    opp: league.format?.oneGame ? null : (
      <BoxDayToggle
        box={
          <PlayerBoxTable
            title={`${name(oppId)} box score`}
            stats={box?.stats ?? league.stats}
            lines={lines(oppId)}
            columns={columns}
            heat={story.opp.heat}
          />
        }
        days={
          <DayGrid
            title={`${name(oppId)} day by day`}
            detail={story.opp}
            dates={story.gameDates}
            vsCap={story.vsCap}
            side="opp"
          />
        }
        hasDays={story.gameDates.length > 0 && story.opp.players.length > 0}
      />
    ),
  };
}

function RcSide({ name, score, won }: { name: string; score: string; won: boolean }) {
  return (
    <div className={`rc-row ${won ? "rc-row-won" : ""}`}>
      <span className="rc-name">{name}</span>
      <span className="rc-score mono">{score}</span>
    </div>
  );
}
