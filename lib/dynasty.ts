/**
 * Long-term worth in a league where rosters carry over, for the Trade page.
 *
 * Everything is in the league's own scoring. A player's fantasy points a game are aged one
 * season at a time, and each season is worth what he is expected to score ABOVE the last
 * starter in the league (teams x starting spots). Starting spots are the scarce thing: in a
 * one-game week every starter scores once, so a second good player on the bench adds
 * nothing and one star is worth more than two solid players.
 *
 *   level   this season and the last two, weighted by games, older ones aged up to today
 *   aging   AGING: the average of how the same players moved from season to season and how
 *           last season's best 130 moved into this one (public/data, 2024-25 to 2026-27)
 *   spread  a player four years out is a guess, and only the upside starts, so young and
 *           borderline players keep some worth
 *   later   each season on counts KEEP of the one before, SEASONS of them, from next season
 *
 * The best player is 1,000. How it compares with public dynasty rankings: AGENTS.md.
 */

import { FPTS, fantasyPoints } from "./format";
import { normalCdf } from "./probability";
import type { LeagueData, PoolPlayer } from "./league";

/** [age, points a game next season as a share of this one]; straight lines between. */
const AGING: Array<[number, number]> = [
  [18.5, 1.12], [20, 1.1], [22, 1.06], [24, 1.03], [26.5, 1], [29.5, 0.965], [32.5, 0.94], [36, 0.9], [40, 0.86],
];
const KEEP = 0.75;
const SEASONS = 6;
/** How far off a projection is now, and what each further season adds. */
const SPREAD = 0.08;
const DRIFT = 0.15;
const UNKNOWN_AGE = 26;

/** A draft pick that can be traded. `name` is unique in the league. */
export interface DraftPick {
  name: string;
  season: number;
  round: number;
  /** Whose pick it was (his finish sets the slot) and whose it is now. */
  from: string;
  owner: string;
}
export interface PickWorth extends DraftPick {
  long: number;
  /** "early" / "late", when the finish it depends on is close enough to say. */
  slot: string;
}
export interface DynastyValues {
  /** Long-term value by player name. */
  long: Record<string, number>;
  picks: PickWorth[];
}

function growth(age: number): number {
  if (age <= AGING[0][0]) return AGING[0][1];
  for (let i = 1; i < AGING.length; i++) {
    const [a, x] = AGING[i - 1];
    const [b, y] = AGING[i];
    if (age <= b) return x + ((y - x) * (age - a)) / (b - a);
  }
  return AGING[AGING.length - 1][1];
}
/** Chance of another season in the league, past 32. */
const stays = (age: number) => (age <= 32 ? 1 : Math.max(0.3, 1 - 0.05 * (age - 32)));

/** Expected points above the last starter, for a level that is only a guess. */
function above(mu: number, sd: number, bar: number): number {
  const s = Math.max(1e-6, sd);
  const z = (mu - bar) / s;
  return (mu - bar) * normalCdf(z) + (s * Math.exp(-0.5 * z * z)) / Math.sqrt(2 * Math.PI);
}

/** Points a game today, steadied with the last two seasons. */
function level(p: PoolPlayer, weights: Record<string, number>): number {
  const now = Number((p as unknown as Record<string, number>)[FPTS] ?? 0);
  const past = p.history ?? [];
  const age = p.age ?? UNKNOWN_AGE;
  let sum = 0;
  let games = 0;
  for (const h of past) {
    const ago = past[0].season - h.season;
    if (ago > 2) continue;
    let fp = ago === 0 && p.gp ? now : fantasyPoints(weights, h as unknown as Record<string, number>);
    for (let k = 1; k <= ago; k++) fp *= growth(age - k);
    const w = h.gp * [1, 0.4, 0.15][ago] * (h.min < 8 ? 0.3 : 1);
    sum += w * fp;
    games += w;
  }
  return games > 5 ? sum / games : now;
}

/** Share of the weeks he is around for, from the last seasons' games. A short absence costs
 *  nothing in a one-game week, so there it counts half. */
function around(p: PoolPlayer, oneGame: boolean): number {
  const past = (p.history ?? []).slice(1);
  const share = (past.reduce((a, h) => a + Math.min(82, h.gp), 0) + 0.8 * 82 * 1.5) / (82 * (past.length + 1.5));
  return oneGame ? (1 + share) / 2 : share;
}

/** What he is worth this season and in each after it, before the later ones are marked down. */
function seasons(p: PoolPlayer, mu: number, bar: number, oneGame: boolean): number[] {
  const age = p.age ?? UNKNOWN_AGE;
  const a = around(p, oneGame);
  let lasts = 1;
  const out = [a * above(mu, SPREAD * mu, bar)];
  for (let t = 1; t <= SEASONS; t++) {
    mu *= growth(age + t - 1);
    lasts *= stays(age + t - 1);
    out.push(a * lasts * above(mu, Math.min(0.35, Math.hypot(SPREAD, DRIFT * Math.sqrt(t))) * mu, bar));
  }
  return out;
}

const discounted = (ys: number[], from: number) => ys.reduce((a, y, t) => (t >= from ? a + y * KEEP ** t : a), 0);

export function dynastyValues(league: LeagueData): DynastyValues | null {
  const f = league.format;
  const pool = league.seasonData.playerPool ?? [];
  if (!f?.dynasty || f.kind !== "points" || !pool.length) return null;
  const weights = f.weights ?? {};
  const starters = (league.rosterSlots ?? []).filter((s) => s !== "Bench" && s !== "IR").length;
  const levels = new Map(pool.map((p) => [p.name, level(p, weights)]));
  const sorted = [...levels.values()].sort((a, b) => b - a);
  const bar = sorted[Math.min(sorted.length, league.teams.length * starters) - 1] ?? 0;
  const worth = new Map(pool.map((p) => [p.name, seasons(p, levels.get(p.name)!, bar, !!f.oneGame)]));
  const best = Math.max(1e-6, ...[...worth.values()].map((y) => discounted(y, 1)));
  const scale = 1000 / best;
  const long = Object.fromEntries([...worth].map(([n, y]) => [n, Math.round(discounted(y, 1) * scale)]));

  /*
   * Picks: what the last three rookie classes are worth in this league, best first (a season's
   * worth counts from the year they are drafted). A slot is worth the average of the players
   * around it, because nobody drafts in the order it turns out.
   */
  const byClass = [0, 2, 3].map((exp) =>
    // The feed counts this season for everyone but rookies: 0, 2, 3.
    pool.filter((p) => p.exp === exp).map((p) => discounted(worth.get(p.name)!, 0) * scale).sort((a, b) => b - a)
  );
  const classes = byClass.filter((c) => c.length);
  const slotWorth = (slot: number) => {
    let sum = 0;
    let of = 0;
    for (let r = 1; r <= 60; r++) {
      const w = Math.exp(-0.5 * (Math.log(r / slot) / 0.8) ** 2) / r;
      of += w;
      for (const c of classes) sum += (w * (c[r - 1] ?? 0)) / classes.length;
    }
    return sum / of;
  };
  // Worst roster picks first. Next season's order is a fair guess; after that it fades to the round's average.
  const n = league.teams.length;
  const held = new Map<string, number[]>(league.teams.map((t) => [t.name, []]));
  for (const p of pool) held.get(p.owner)?.push(levels.get(p.name)!);
  const strength = (t: string) => (held.get(t) ?? []).sort((a, b) => b - a).slice(0, starters + 2).reduce((a, x) => a + x, 0);
  const order = league.teams.map((t) => t.name).sort((a, b) => strength(a) - strength(b));
  const first = (league.format?.season ?? 0) + 1;
  const picks = (league.seasonData.draftPicks ?? []).map((d): PickWorth => {
    const years = Math.max(1, d.season - first + 1);
    const round = Array.from({ length: n }, (_, i) => slotWorth((d.round - 1) * n + i + 1));
    const mean = round.reduce((a, x) => a + x, 0) / n;
    const at = order.indexOf(d.from);
    const known = at < 0 ? 0 : ([0.7, 0.35][years - 1] ?? 0);
    const worth = (known * (round[at] ?? 0) + (1 - known) * mean) * KEEP ** years;
    const slot = years > 1 || at < 0 ? "" : at < n / 3 ? "early" : at >= (2 * n) / 3 ? "late" : "mid";
    return { ...d, long: Math.round(worth), slot };
  });
  picks.sort((a, b) => a.season - b.season || a.round - b.round || b.long - a.long);
  return { long, picks };
}
