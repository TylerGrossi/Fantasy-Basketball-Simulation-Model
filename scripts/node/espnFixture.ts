/**
 * An invented public league in the shape ESPN answers with, for checking the visitor loader
 * without ESPN (checkVisitors.ts). Teams and results are the sample's (lib/sampleLeague.ts);
 * the awkward parts are on purpose: two teams with one name, a player the export does not
 * follow, a category the site cannot score, and a points league with no stats behind a score.
 */
import { sampleLeague } from "../../lib/sampleLeague";
import { SLOT_LABEL } from "../../lib/lineupOrder";
import { fantasyPoints } from "../../lib/format";
import type { LeagueData } from "../../lib/league";

const slotId = (label: string) => Number(Object.entries(SLOT_LABEL).find(([, l]) => l === label)?.[0] ?? 12);
const POINTS: Record<string, number> = { PTS: 1, "3PM": 1, FGA: -1, FGM: 2, FTA: -1, FTM: 1, REB: 1, AST: 2, STL: 4, BLK: 4, TO: -2 };

export function espnFixture(home: LeagueData, type: "H2H_CATEGORY" | "H2H_MOST_CATEGORIES" | "H2H_POINTS" | "ROTO", now: Date) {
  const s = sampleLeague(home, null, now);
  const points = type === "H2H_POINTS";
  const ids = home.statIds;
  const by = (v: number[]) => Object.fromEntries(home.stats.map((k, i) => [String(ids[k]), { score: v[i], result: null, rank: 0, ineligible: false }]));
  const score = (v: number[]) => Math.round(fantasyPoints(POINTS, { TD: 0, PT40: 0, PT50: 0, ...Object.fromEntries(home.stats.map((k, i) => [k, v[i]])) }) * 10) / 10;
  const side = (id: number, v: number[] | undefined, current: boolean) => ({
    teamId: id,
    ...(v && points ? { totalPoints: current ? 0 : score(v), ...(current ? { totalPointsLive: score(v) } : {}), cumulativeScore: { wins: 0, losses: 0, ties: 0, scoreByStat: null } } : {}),
    // ESPN moves a day into cumulativeScore only once it is over; Live has all of it.
    ...(v && !points ? { cumulativeScore: { scoreByStat: by(current ? v.map(() => 0) : v) }, ...(current ? { cumulativeScoreLive: { scoreByStat: by(v) } } : {}) } : {}),
  });
  const schedule = [...s.pairs].flatMap(([w, pairs]) =>
    pairs.map(([h, a]) => {
      const r = s.results.get(w)?.flat();
      const v = (id: number) => r?.find((x) => x.id === id)?.total;
      return { matchupPeriodId: w, playoffTierType: "NONE", home: side(h, v(h), w === s.week), away: side(a, v(a), w === s.week) };
    })
  );
  const totals = (id: number) =>
    home.stats.map((_, i) => [...s.results.values()].flat(2).filter((x) => x.id === id).reduce((a, x) => a + x.total[i], 0));
  const cats = ["FG%", "FT%", "3PM", "REB", "AST", "STL", "BLK", "TO", "PTS"];
  const extra: Record<string, number> = { "FG%": 19, "FT%": 20 };
  const entry = (name: string, id: number, slot: string, team: number, eligible: number[], avg?: number[]) => ({
    playerId: id,
    lineupSlotId: slotId(slot),
    playerPoolEntry: {
      player: {
        id, fullName: name, proTeamId: team, injuryStatus: "ACTIVE", eligibleSlots: [...eligible, 11, 12, 13],
        stats: avg ? [{ statSourceId: 0, statSplitTypeId: 0, seasonId: home.season, scoringPeriodId: 0, stats: { "42": 30 }, averageStats: Object.fromEntries(home.stats.map((k, i) => [String(ids[k]), avg[i]])) }] : [],
      },
    },
  });
  const deep = [3, 7, 1, 1.4, 1, 3, 4, 2, 0.6, 0.4, 1, 8, 0.02, 0.5];
  return {
    league: {
      id: 1, scoringPeriodId: 74, seasonId: home.season,
      status: { currentMatchupPeriod: type === "ROTO" ? 1 : s.week, finalScoringPeriod: 167, isActive: true },
      members: s.teams.map((t) => ({ id: `{m${t.id}}`, displayName: `manager${t.id}`, firstName: "First", lastName: "Last" })),
      settings: {
        name: "Visitor Hoops", size: s.teams.length,
        scoringSettings: {
          scoringType: type,
          scoringItems: points
            ? Object.entries(POINTS).map(([k, p]) => ({ statId: ids[k], points: 0, pointsOverrides: { "16": p } }))
            : [...cats.map((c) => ({ statId: extra[c] ?? ids[c], points: 1 })), { statId: 38, points: 1 }],
        },
        rosterSettings: { lineupSlotCounts: { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 0, 11: 3, 12: 3, 13: 1 } },
        scheduleSettings: {
          matchupPeriodCount: type === "ROTO" ? 1 : 19, playoffTeamCount: 6, playoffMatchupPeriodLength: 1,
          matchupPeriods: type === "ROTO" ? { 1: [1] } : Object.fromEntries([...Array.from({ length: 22 }, (_, i) => [i + 1, [i + 1]])]),
        },
        acquisitionSettings: { matchupAcquisitionLimit: type === "H2H_POINTS" ? -1 : 4, matchupLimitPerScoringPeriod: false },
      },
      teams: s.teams.map((t) => ({
        id: t.id, abbrev: t.abbrev, name: t.id === 9 ? "Hoops Team A" : `Hoops Team ${"ABCDEFGHIJ"[t.id - 1]}`, owners: [`{m${t.id}}`], primaryOwner: `{m${t.id}}`,
        transactionCounter: { acquisitions: 5 + t.id, drops: 4, trades: 1, moveToActive: 20, moveToIR: 1, matchupAcquisitionTotals: { [s.week]: 2 } },
        ...(type === "ROTO" ? { valuesByStat: Object.fromEntries(home.stats.map((k, i) => [String(ids[k]), totals(t.id)[i]])) } : {}),
      })),
      schedule: type === "ROTO" ? [] : schedule,
    },
    rosters: {
      teams: s.teams.map((t) => ({
        id: t.id,
        roster: { entries: [...t.players.map((p) => entry(p.name, p.id ?? 0, p.slot, 2, [0, 1])), ...(t.id === 1 ? [entry("Deep Bench", 999999, "IR", 20, [3, 4], deep)] : [])] },
      })),
    },
  };
}
