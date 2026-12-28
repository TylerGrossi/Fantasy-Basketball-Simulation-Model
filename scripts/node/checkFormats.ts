/**
 * Checks the league-format engine (lib/format.ts, lib/formatLeague.ts) against the export:
 * run on the site's OWN format it must reproduce what the export already says - standings,
 * all-play, power rankings, weekly results, player values and this week's odds.
 *
 *   npm run check:formats
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { normaliseLeague } from "../../lib/leagueAttach";
import { applyFormat, slotLines } from "../../lib/formatLeague";
import { PRESETS, type LeagueFormat } from "../../lib/format";
import { matchupOutcome } from "../../lib/probability";
import { sideMoments, type LeagueData } from "../../lib/league";
import { moveWindow, projectedSides, snapshotLive } from "../../lib/gaugeSides";
import { oneGameSide, oneGameStreamers, weekWorth } from "../../lib/oneGame";
import { evaluatePlan, optimizePlan, preparePlan } from "../../lib/planner";
import { etDate } from "../../lib/dates";

const dir = path.join(process.cwd(), "public", "data");
const read = (f: string) => JSON.parse(readFileSync(path.join(dir, f), "utf8"));
const league = normaliseLeague(read("league.json"), read("availability.json")) as LeagueData;
const logs = read("gamelogs.json");
const viewer = 8;
let bad = 0;
const check = (name: string, worst: number, tol: number) => {
  const ok = worst <= tol;
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: worst difference ${worst.toFixed(4)} (allowed ${tol})`);
};
const gauge = (l: LeagueData) => {
  const m = l.matchups.find((x) => x.homeId === viewer || x.awayId === viewer)!;
  const isHome = m.homeId === viewer;
  const name = (id: number) => slotLines(l, l.teams.find((t) => t.id === id)!.name);
  const live = snapshotLive(m, isHome, { you: name(viewer), opp: name(isHome ? m.awayId : m.homeId) });
  const s = projectedSides(l, m, isHome, live, etDate());
  return matchupOutcome(l, sideMoments(s.you, live.you), sideMoments(s.opp, live.opp));
};

const own: LeagueFormat = { id: "own", name: "own", kind: "each", platform: "espn", categories: league.categories };
const same = applyFormat(league, own, logs, viewer);
const max = (xs: number[]) => Math.max(0, ...xs.map(Math.abs));
const a = league.seasonData;
const b = same.seasonData;
const bySt = new Map(b.standings!.map((s) => [s.teamId, s]));
check("standings record", max(a.standings!.flatMap((s) => { const o = bySt.get(s.teamId)!; return [s.wins - o.wins, s.losses - o.losses, s.ties - o.ties, s.standing - o.standing]; })), 0);
check("all-play", max(a.standings!.flatMap((s) => { const o = bySt.get(s.teamId)!; return [s.allPlayWins - o.allPlayWins, s.allPlayLosses - o.allPlayLosses]; })), 0);
check("luck", max(a.standings!.map((s) => s.luck - bySt.get(s.teamId)!.luck)), 0.01);
const pw = new Map(b.powerRankings!.teams.map((t) => [t.teamId, t]));
check("power rankings", max(a.powerRankings!.teams.flatMap((t) => { const o = pw.get(t.teamId)!; return [t.rank - o.rank, ...t.rankHistory.map((x, i) => x - o.rankHistory[i]), t.recentPct - o.recentPct, t.sos - o.sos]; })), 0.0001);
let diff = 0;
for (const [id, rows] of Object.entries(a.schedules!)) rows.forEach((r, i) => { const o = b.schedules![id][i]; if (JSON.stringify(r) !== JSON.stringify(o)) { diff++; if (diff < 3) console.log(r, o); } });
check("schedule rows", diff, 0);
const pv = new Map(b.playerPool!.map((p) => [p.name, p]));
check("player value", max(a.playerPool!.map((p) => p.value - pv.get(p.name)!.value)), 0.15);
const g0 = gauge(league);
const g1 = gauge(same);
check("this week's win chance", Math.abs(g0.win - g1.win), 0.01);
const od = new Map(b.playoffOdds!.map((o) => [o.teamId, o]));
check("playoff odds (points)", max(a.playoffOdds!.map((o) => o.playoffProb - od.get(o.teamId)!.playoffProb)), 5);

console.log("\nEvery preset on this league:");
for (const f of PRESETS) {
  const t0 = Date.now();
  const l = applyFormat(league, f, logs, viewer);
  const ms = Date.now() - t0;
  const st = l.seasonData.standings!;
  const g = f.kind === "roto" ? null : gauge(l);
  const sum = (l.seasonData.playoffOdds ?? []).reduce((s, o) => s + o.championshipProb, 0);
  if (f.kind !== "roto") check(`${f.id} title odds add to 100`, Math.abs(sum - 100), 0.5);
  console.log(
    `  ${f.name.padEnd(30)} ${ms} ms | cv ${l.format?.cv?.toFixed(2) ?? "-"} | 1st ${st[0].teamName} ${st[0].wins}-${st[0].losses}-${st[0].ties}${st[0].pointsFor ? ` ${st[0].pointsFor.toFixed(0)} pts` : ""}${st[0].rotoPoints ? ` ${st[0].rotoPoints} roto` : ""} | top ${l.seasonData.playerPool!.slice(0, 3).map((p) => `${p.name} ${p.value.toFixed(1)}`).join(", ")}` +
      (g ? ` | week ${(g.win * 100).toFixed(1)}% exp ${g.expectedCats.toFixed(1)}` : "")
  );
}

// Lock-In: the closed form against a simulation of the same rule.
const cv = 0.4;
const probs = [0.9, 1, 0.8, 0.9];
const w = weekWorth(30, cv, probs);
const V = probs.map((_, i) => weekWorth(30, cv, probs.slice(i + 1)).mean);
let sum = 0;
const N = 200000;
for (let k = 0; k < N; k++) {
  let got = 0;
  for (let i = 0; i < probs.length; i++) {
    if (Math.random() >= probs[i]) continue;
    const x = 30 + 30 * cv * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
    if (x > V[i]) { got = x; break; }
  }
  sum += got;
}
check("lock-in value vs simulation", Math.abs(w.mean - sum / N), 0.15);

// Lock-In moves: the Week Planner must price a pickup exactly as Streamers does.
{
  const f: LeagueFormat = { ...PRESETS.find((p) => p.id === "sleeper-points")!, oneGame: true };
  const l = applyFormat(league, f, logs, viewer);
  const win = moveWindow(l, null, null);
  const games = (team: string) => win.dates.filter((d) => win.teams[team]?.[d]).length;
  const m = l.matchups.find((x) => x.homeId === viewer || x.awayId === viewer)!;
  const side = (rows: typeof m.home.players) =>
    oneGameSide(l, rows.filter((p) => !p.injured).map((p) => ({ row: p, probs: Array(games(p.nbaTeam)).fill(0.92), banked: 0, starter: false })));
  const [you, opp] = m.homeId === viewer ? [side(m.home.players), side(m.away.players)] : [side(m.away.players), side(m.home.players)];
  const pool = l.freeAgents.filter((p) => !p.status || p.status === "ACTIVE").map((p) => ({ ...p, gamesLeft: games(p.nbaTeam) }));
  const [a, b] = [you, opp].map((s) => ({ mu: s.current.map((c, i) => c + s.projMu[i]), var: s.projVar }));
  const prep = preparePlan({ league: l, roster: you.players, pool, teamMoments: a, oppMoments: b, dates: win.dates, teams: win.teams, slots: win.slots, openSpots: 0 });
  const base = evaluatePlan(prep, []);
  const moves = oneGameStreamers({ ...l, freeAgents: pool }, you.players, a, b, { pick: "week" }).results;
  const off = moves.map((r) => {
    const e = evaluatePlan(prep, [{ id: "x", date: win.dates[0], add: r.add.name, drop: r.drop!.name }]);
    return Math.max(Math.abs(e.expectedCats - base.expectedCats - r.deltaCats), Math.abs(matchupOutcome(l, e.moments, b).win - r.win));
  });
  check("lock-in planner vs streamers", Math.max(...off), 1e-6);
  const t0 = Date.now();
  const plan = optimizePlan(prep, [], { objective: "cats", maxMoves: 3, protect: new Set(), horizon: "week" });
  const gain = evaluatePlan(prep, plan).expectedCats - base.expectedCats;
  const top = Math.max(...moves.map((r) => r.deltaCats));
  check("lock-in plan at least the best single move", Math.max(0, top - gain), 1e-6);
  console.log(`  ${moves.length} pickups, best +${top.toFixed(1)}; ${plan.length}-move plan +${gain.toFixed(1)} in ${Date.now() - t0} ms: ${plan.map((p) => `${p.date.slice(5)} ${p.add} for ${p.drop}`).join(", ")}`);
}
if (bad) process.exit(1);
