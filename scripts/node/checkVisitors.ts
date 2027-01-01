/**
 * Checks the leagues visitors see (lib/visitorLeague.ts): a public ESPN league in each
 * scoring type and the sample, built from fixtures, with nothing of the owner's league in them.
 *
 *   npm run check:visitors
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { normaliseLeague } from "../../lib/leagueAttach";
import { etDate } from "../../lib/dates";
import { espnFormat, espnLeague, slimEspn } from "../../lib/espnLeague";
import { sampleLeague } from "../../lib/sampleLeague";
import { buildVisitorLeague, fantasyWeeks } from "../../lib/visitorLeague";
import { rotoTable } from "../../lib/roto";
import { PRESETS } from "../../lib/format";
import { futureWeekOutcome } from "../../lib/futureWeek";
import type { LeagueData } from "../../lib/league";
import { espnFixture } from "./espnFixture";

const dir = path.join(process.cwd(), "public", "data");
const read = (f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8"));
const home = normaliseLeague(read("league.json"), read("availability.json")) as LeagueData;
const logs = read("gamelogs.json");
// The export's own day, so the check passes however old the export is.
const now = new Date(home.generatedAt);

let bad = 0;
const ok = (name: string, pass: boolean, note = "") => {
  if (!pass) bad++;
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${note ? `: ${note}` : ""}`);
};
const his = [home.leagueName ?? "", ...home.teams.map((t) => t.name), ...new Set(Object.values(home.seasonData.schedules ?? {}).flat().map((r) => r.manager))].filter(Boolean);

function check(name: string, l: LeagueData, kind: string) {
  const text = JSON.stringify(l);
  const leaks = his.filter((x) => text.includes(JSON.stringify(x).slice(1, -1)));
  ok(`${name}: nothing of the owner's league`, leaks.length === 0, leaks.join(", "));
  ok(`${name}: ${kind}`, l.format?.kind === kind, l.format?.kind);
  ok(`${name}: no missing numbers`, !/NaN|Infinity/.test(text) && !l.matchups.some((m) => [...m.home.current, ...m.home.projMu, ...m.home.projVar].some((x) => !Number.isFinite(x))));
  const st = l.seasonData.standings ?? [];
  ok(`${name}: every team in the standings`, st.length === l.teams.length && st.every((s, i) => s.standing === i + 1));
  if (kind === "roto") {
    const t = rotoTable(l);
    const n = l.teams.length;
    ok(`${name}: roto points add up`, Math.abs(t.teams.reduce((a, x) => a + x.points, 0) - (l.categories.length * n * (n + 1)) / 2) < 1e-6);
    return;
  }
  const odds = l.seasonData.playoffOdds ?? [];
  ok(`${name}: title odds add to 100`, Math.abs(odds.reduce((a, o) => a + o.championshipProb, 0) - 100) < 0.5);
  const P = l.seasonData.seasonInputs!.playoffTeams;
  ok(`${name}: playoff odds add to ${P} places`, Math.abs(odds.reduce((a, o) => a + o.playoffProb, 0) - P * 100) < 1);
  ok(`${name}: this week has games and projections`, l.matchups.length === l.teams.length / 2 && l.matchups.every((m) => m.home.players.length > 0 && m.home.projMu.some((x) => x > 0)));
  const next = futureWeekOutcome(l, l.teams[0].id, l.period + 1, null);
  ok(`${name}: next week has a win chance`, !!next && next.win > 0 && next.win < 1);
}

ok("the fantasy calendar runs day to day", (() => {
  const w = [...fantasyWeeks(home)].sort(([a], [b]) => a - b);
  return w.every(([, [s, e]], i) => s <= e && (i === 0 || Date.parse(s) - Date.parse(w[i - 1][1][1]) === 86_400_000));
})());

for (const [type, kind] of [["H2H_CATEGORY", "each"], ["H2H_MOST_CATEGORIES", "most"], ["H2H_POINTS", "points"], ["ROTO", "roto"]] as const) {
  const f = espnFixture(home, type, now);
  const raw = slimEspn("1", f.league, f.rosters);
  const { unsupported } = espnFormat(raw, home.statIds, 2);
  const l = buildVisitorLeague(home, espnLeague(home, raw, 2, now), logs, { viewer: 2, now });
  const name = `ESPN ${type}`;
  check(name, l, kind);
  ok(`${name}: two teams of one name kept apart`, l.teams.some((t) => t.name === "Hoops Team A (2)"));
  ok(`${name}: a player the export lacks is on his team`, l.seasonData.playerPool!.some((p) => p.name === "Deep Bench" && p.owner === "Hoops Team A" && p.nbaTeam === "PHL"));
  ok(`${name}: says what it can't score`, kind === "points" ? !unsupported.length : unsupported.join() === "triple-doubles");
  if (kind === "roto") continue;
  const m = l.matchups[0];
  const sent = f.league.schedule.find((x) => x.matchupPeriodId === l.period && x.home.teamId === m.homeId)!;
  const at = kind === "points" ? l.stats.indexOf("FPTS") : l.stats.indexOf("PTS");
  const want = kind === "points" ? sent.home.totalPointsLive : sent.home.cumulativeScoreLive?.scoreByStat[String(home.statIds.PTS)].score;
  ok(`${name}: the live score, games in progress included`, want != null && Math.abs(m.home.current[at] - want) < 1e-9, `${want}`);
  const past = l.periodResults!.find((p) => p.period === 1)!.games[0];
  const old = f.league.schedule.find((x) => x.matchupPeriodId === 1 && x.home.teamId === past.homeId)!;
  ok(`${name}: finished weeks as ESPN scored them`, past.home[at] === (kind === "points" ? old.home.totalPoints : old.home.cumulativeScore?.scoreByStat?.[String(home.statIds.PTS)].score));
  ok(`${name}: three playoff rounds of a week`, JSON.stringify(l.seasonData.seasonInputs!.playoffWeeks) === "[[20],[21],[22]]");
  const acq = l.periodResults!.find((p) => p.period === l.period)!.games[0].homeAcq;
  ok(`${name}: adds`, kind === "points" ? !acq && l.format!.weeklyAdds === null : acq?.used === 2 && acq.max === 4);
}
for (const p of [null, ...PRESETS]) check(`sample ${p?.id ?? "league"}`, buildVisitorLeague(home, sampleLeague(home, p, now), logs, { viewer: 1, now }), p?.kind ?? "each");

console.log(`\n${bad ? `${bad} failed` : "All passed"} (export of ${etDate(now)})`);
process.exit(bad ? 1 : 0);
