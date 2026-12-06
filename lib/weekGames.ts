import type { LeagueData } from "@/lib/league";
import type { BoxScores } from "@/lib/loadLeague";
import { countedGames, type SeasonInputs, type SeasonPlayer } from "@/lib/seasonOdds";

/**
 * Games played per team in one matchup week: yours, your opponent's, and the league
 * average. Feeds the Schedule page's GP columns.
 *
 * - A FINISHED week is the box scores' count (boxscores.json): counted lines only, so a
 *   benched or IR player's game is not in it, the same as ESPN's own GP.
 * - A FUTURE week is a projection by the season engine's own rule (`countedGames`:
 *   13 active by value, 10 starters a day, injury-aware game days), so it is the same
 *   games the projected scores and win % on that row were built from.
 * - The CURRENT week follows Current Matchup (owner, 2026-12-06): games played so far plus
 *   Current Matchup's games LEFT, where today's games stay "left" until they are played.
 *   Live on the page (components/ScheduleLiveWeek.tsx: ESPN's live per-player GP + the
 *   gauge's live games left); here, the export's snapshot of the same two numbers, for
 *   the first paint. (Replaced an 18:00 ET cut-off guess that dropped tonight's games
 *   from the 7, 9 and 11 PM exports.)
 */
export interface WeekGames {
  mine: number | null;
  opp: number | null;
  /** Mean over every team that played (or is scheduled) that week. */
  avg: number | null;
  /** True when any part of it is a projection. */
  proj: boolean;
}

const sumGp = (lines: Array<{ gp: number }> | undefined) =>
  lines ? lines.reduce((s, l) => s + (Number(l.gp) || 0), 0) : null;

export function weekGames(
  league: LeagueData,
  box: BoxScores | null,
  teamId: number,
  periods: number[]
): Map<number, WeekGames> {
  const out = new Map<number, WeekGames>();
  const inputs = league.seasonData?.seasonInputs as SeasonInputs | undefined;

  // Opponent per period: finished weeks from the results, future ones from the schedule.
  const oppOf = new Map<number, number>();
  for (const p of league.periodResults ?? []) {
    for (const g of p.games) {
      if (g.homeId === teamId) oppOf.set(p.period, g.awayId);
      if (g.awayId === teamId) oppOf.set(p.period, g.homeId);
    }
  }
  for (const w of inputs?.schedule ?? []) {
    for (const [a, b] of w.pairs) {
      if (a === teamId) oppOf.set(w.period, b);
      if (b === teamId) oppOf.set(w.period, a);
    }
  }

  // The weeks a period's projection spans: a playoff round is two NBA weeks.
  const spanOf = (period: number) =>
    inputs?.playoffWeeks.find((r) => r[0] === period) ?? [period];

  // Projected counted games per team over `weeks`, optionally only days after `afterDay`
  // in the current week.
  const projected = (weeks: number[], afterDay: number | null) => {
    const res = new Map<number, number>();
    if (!inputs) return res;
    for (const t of inputs.teams) {
      let total = 0;
      for (const w of weeks) {
        const key = String(w);
        const players: SeasonPlayer[] =
          afterDay == null || w !== inputs.currentWeek
            ? t.players
            : t.players.map((p) => ({
                ...p,
                days: { ...p.days, [key]: (p.days[key] ?? []).filter((d) => d > afterDay) },
              }));
        for (const n of countedGames(players, w, inputs.rosterCap, inputs.dailyCap).values()) total += n;
      }
      res.set(t.id, total);
    }
    return res;
  };

  // The current week's games LEFT per team, Current Matchup's count at the export: each
  // side's `gamesLeft` (today's games still to play until they are played - the export's
  // window starts today). The live page replaces this (ScheduleLiveWeek); this is its
  // first paint / no-live fallback, the same snapshot Current Matchup falls back to.
  const exportLeft = new Map<number, number>();
  for (const m of league.matchups) {
    for (const [id, side] of [[m.homeId, m.home], [m.awayId, m.away]] as const) {
      exportLeft.set(id, side.players.reduce((a, p) => a + (p.gamesLeft || 0), 0));
    }
  }

  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

  for (const period of periods) {
    const opp = oppOf.get(period) ?? null;
    const banked = box?.periods?.[String(period)];
    const isCurrent = !league.seasonOver && inputs != null && period === inputs.currentWeek;
    const isFuture = !league.seasonOver && inputs != null && period > inputs.currentWeek;

    if (banked && !isCurrent) {
      // Finished week: actual counts.
      const per = Object.entries(banked).map(([id, lines]) => [Number(id), sumGp(lines) ?? 0] as const);
      const by = new Map(per);
      out.set(period, {
        mine: by.get(teamId) ?? null,
        opp: opp == null ? null : (by.get(opp) ?? null),
        avg: mean(per.map(([, n]) => n)),
        proj: false,
      });
      continue;
    }

    if (isCurrent) {
      // Played so far (the box scores) + left (Current Matchup's games left).
      const ids = inputs!.teams.map((t) => t.id);
      const total = (id: number) => Math.round((sumGp(banked?.[String(id)]) ?? 0) + (exportLeft.get(id) ?? 0));
      out.set(period, {
        mine: total(teamId),
        opp: opp == null ? null : total(opp),
        avg: mean(ids.map(total)),
        proj: exportLeft.size > 0,
      });
      continue;
    }

    if (isFuture) {
      const by = projected(spanOf(period), null);
      if (!by.size) continue;
      out.set(period, {
        mine: by.get(teamId) ?? null,
        opp: opp == null ? null : (by.get(opp) ?? null),
        avg: mean([...by.values()]),
        proj: true,
      });
    }
  }
  return out;
}
