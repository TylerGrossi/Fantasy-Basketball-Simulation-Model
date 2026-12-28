/**
 * One counted game per starter per week (Sleeper's Lock-In and Game Pick).
 *
 * Every other format adds up a player's week. Here you watch his games one at a time and
 * keep ONE: lock tonight's score, or wait for the next game and give it up. The best rule
 * is to lock a score only when it beats what waiting is worth, so his week is worth
 *
 *   V(no games left) = 0
 *   V(n) = E[ max(tonight, V(n - 1)) ]      with `p` the chance he plays tonight
 *
 * which is closed form for a normal game score. The team's week is the best legal lineup
 * by that number, so depth and a fourth game matter far less than a player's ceiling.
 */

import { legalStarters } from "./seatRule";
import { normalCdf } from "./probability";
import type { LeagueData, PlayerRow, TeamSide } from "./league";

const pdf = (z: number) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

export interface WeekWorth {
  /** Expected counted score, playing the week right. */
  mean: number;
  var: number;
  /** Lock the next game at this score or better: what waiting after it is worth. */
  lockAt: number;
}

/**
 * A player's week: `mu` points a game, `cv` its spread, `probs` his chance of playing each
 * game still to come (in order), `banked` the score he could keep now.
 */
export function weekWorth(mu: number, cv: number, probs: number[], banked = 0): WeekWorth {
  const s = Math.max(1e-6, Math.abs(mu) * cv);
  let v = 0; // value and second moment of what is left after the current game
  let m2 = 0;
  let lockAt = 0;
  for (let i = probs.length - 1; i >= 0; i--) {
    const p = Math.min(1, Math.max(0, probs[i]));
    lockAt = v;
    const z = (v - mu) / s;
    const up = 1 - normalCdf(z);
    const keep = mu * up + s * pdf(z); // E[X; X > v]
    const keep2 = (mu * mu + s * s) * up + s * (mu + v) * pdf(z);
    const nextV = p * (keep + v * (1 - up)) + (1 - p) * v;
    const nextM2 = p * (keep2 + m2 * (1 - up)) + (1 - p) * m2;
    v = nextV;
    m2 = nextM2;
  }
  // A score already in hand is worth keeping when it beats waiting.
  if (banked >= v) return { mean: banked, var: 0, lockAt };
  return { mean: v, var: Math.max(0, m2 - v * v), lockAt };
}

/** The best legal lineup for a week by expected counted score. */
export function weekLineup<T extends { name: string; worth: WeekWorth }>(
  players: T[],
  layout: string[],
  eligibility: Record<string, string[]> | undefined
): T[] {
  const live = players.filter((p) => p.worth.mean > 0);
  const seated = legalStarters(live.map((p) => ({ name: p.name, value: p.worth.mean })), layout, eligibility);
  return live.filter((p) => seated.has(p.name));
}

/** Chance of playing used when a player has no Will They Play row (league average, 2026-27). */
export const PLAY_RATE = 0.92;

/** One player as a one-game week needs him. */
export interface OneGamePlayer {
  row: Omit<PlayerRow, "gamesLeft" | "nbaGamesLeft" | "week">;
  /** Chance of playing each game still to come this week, in order. */
  probs: number[];
  /** The score he holds now. Counts only from a starting spot. */
  banked: number;
  starter: boolean;
}

/**
 * A side of a one-game week. `current` is what the league shows now (the starters' scores);
 * the projection is what playing the week right adds to it, so the two sum to the expected
 * final. A bench player already used this week is only worth the games he has left.
 */
export function oneGameSide(league: LeagueData, players: OneGamePlayer[]): TeamSide {
  const f = league.stats.indexOf("FPTS");
  const cv = league.format?.cv ?? league.variance[f] ?? 0.4;
  const err = league.projectionError?.[f] ?? 0;
  const pool = players.map((p) => {
    const banked = p.starter ? p.banked : 0;
    return { name: p.row.name, p, banked, worth: weekWorth(p.row.avg[f] ?? 0, cv, p.probs, banked) };
  });
  const layout = (league.rosterSlots ?? []).filter((s) => s !== "Bench" && s !== "IR");
  const lineup = new Set(weekLineup(pool, layout, league.eligibility).map((x) => x.name));
  const projMu = league.stats.map(() => 0);
  const projVar = league.stats.map(() => 0);
  let total = 0;
  let current = 0;
  const rows = pool.map(({ name, p, banked, worth }): PlayerRow => {
    const starting = lineup.has(name);
    current += banked;
    if (starting) {
      total += worth.mean;
      const open = worth.mean > banked;
      projVar[f] += worth.var + (open ? (worth.mean * err) ** 2 : 0);
      if (open && !banked) {
        const q = 1 - p.probs.reduce((a, x) => a * (1 - x), 1); // he plays at least once
        p.row.avg.forEach((a, i) => {
          if (i === f) return;
          projMu[i] += a * q;
          projVar[i] += q * (a * league.variance[i]) ** 2 + a * a * q * (1 - q);
        });
      }
    }
    return {
      ...p.row,
      gamesLeft: starting && worth.mean > banked ? 1 : 0,
      nbaGamesLeft: p.probs.length,
      week: { banked: p.banked, exp: worth.mean, sd: Math.sqrt(worth.var), lockAt: worth.lockAt, starting, games: p.probs.length },
    };
  });
  projMu[f] = Math.max(0, total - current);
  const cur = league.stats.map((_, i) => (i === f ? current : 0));
  return { players: rows, projMu, projVar, current: cur };
}
