/**
 * League formats: how a league keeps score, and everything derived from that one choice.
 *
 * `LeagueData.format` is UNDEFINED for the site's own league (H2H each category, 15
 * categories). That is deliberate: every branch in the app reads "no format" as "exactly
 * what the site has always done", so the owner's league cannot drift. A format is attached
 * only when Settings has picked another one (cookie FORMAT_COOKIE, read by loadLeague).
 *
 * A POINTS league is scored through one extra stat, FPTS, appended to the stat vectors: a
 * player's fantasy points per game. Being an ordinary counting stat it flows through every
 * moment, swap and simulation unchanged; only the last step (lib/probability.ts
 * matchupOutcome) knows that FPTS alone decides the week.
 *
 * No server or React imports: the pages, the client and the tests all use it.
 */

import { normalCdf } from "./probability";
import { careerOrder } from "./catOrder";

/** each = every category is a win or loss; most = one win a week, to whoever takes more. */
export type FormatKind = "each" | "most" | "points" | "roto";

export interface LeagueFormat {
  /** Stable id: the preset's, `sleeper:<league>`, `espn:<league>`, `sample`, or `manual`. */
  id: string;
  name: string;
  kind: FormatKind;
  /** Where the league is played. */
  platform: "espn" | "sleeper";
  /**
   * Set when the teams are NOT the owner's ESPN league's: a public ESPN league's id, or
   * SAMPLE for the made-up one. The owner's own files (box scores, forecasts) never apply.
   */
  leagueId?: string;
  /** Points per stat. Keys are the site's stats plus BONUS_KEYS. Points leagues only. */
  weights?: Record<string, number>;
  /** Category leagues: the scored categories. */
  categories?: string[];
  /** Roster slots, starters first ("Bench" / "IR" for the rest). Absent = the ESPN league's. */
  slots?: string[];
  /** Sleeper's Lock-In / Game Pick: each starter counts ONE game a week. */
  oneGame?: boolean;
  playoffTeams?: number;
  /** Rosters carry over: ages matter, and there is no season to save players for. */
  dynasty?: boolean;
  /** The season being played, by the year it starts (Sleeper). */
  season?: number;
  /** Adds allowed in a week; null = no limit. Absent = the ESPN league's own. */
  weeklyAdds?: number | null;
  /** A replacement-level player's points, by side of the ball (set by the loader). */
  replacement?: { off: number; def: number; other: number };
  /** Game-to-game spread of fantasy points, as a share of the average (set by the loader). */
  cv?: number;
  /** The team that is yours, in a Sleeper or public ESPN league. */
  teamId?: number;
  /** Weeks in one playoff round. Absent = two in an ESPN league, one in a Sleeper one. */
  roundWeeks?: number;
}

/** The made-up league a visitor looks around in before loading theirs. */
export const SAMPLE = "sample";

/** Another league's teams, not the owner's: nothing he logged for his league applies. */
export const otherLeague = (f: LeagueFormat | undefined): boolean => f?.platform === "sleeper" || !!f?.leagueId;
/** ESPN's live scores: every ESPN league has them, Sleeper's and the sample do not. */
export const hasLiveFeed = (f: LeagueFormat | undefined): boolean => f?.platform !== "sleeper" && f?.leagueId !== SAMPLE;

export const FORMAT_COOKIE = "fbb_format";
export const FPTS = "FPTS";

/** Scoring events that are not box-score averages; see `bonusRates`. */
export const BONUS_KEYS = ["DD", "TD", "PT40", "PT50", "TF", "FF"] as const;
export const STAT_LABELS: Record<string, string> = {
  FPTS: "Fantasy points", PTS: "Points", REB: "Rebounds", AST: "Assists", STL: "Steals", BLK: "Blocks",
  TO: "Turnovers", FGM: "Field goals made", FGA: "Field goals attempted", FTM: "Free throws made",
  FTA: "Free throws attempted", "3PM": "Threes made", "3PA": "Threes attempted", DD: "Double-doubles",
  TD: "Triple-doubles", PT40: "40+ point game", PT50: "50+ point game", TF: "Technical fouls", FF: "Flagrant fouls",
  TW: "Team wins", "FG%": "FG%", "FT%": "FT%", "3P%": "3P%",
};
export const POINT_STATS = [
  "PTS", "REB", "AST", "STL", "BLK", "TO", "FGM", "FGA", "FTM", "FTA", "3PM", "3PA", "DD", "TD", "PT40", "PT50", "TF", "FF",
];
export const ALL_CATEGORIES = [
  "FGM", "FGA", "FG%", "FTM", "FTA", "FT%", "3PM", "3PA", "3P%", "REB", "AST", "STL", "BLK", "TO", "DD", "PTS", "TW",
];
export const SLOT_OPTIONS = ["PG", "SG", "SF", "PF", "C", "G", "F", "UTIL", "Bench", "IR"];

const NINE_CAT = ["FG%", "FT%", "3PM", "REB", "AST", "STL", "BLK", "TO", "PTS"];
const EIGHT_CAT = NINE_CAT.filter((c) => c !== "TO");

/** The formats Settings can find by name. Scoring as each platform sets it by default. */
export const PRESETS: LeagueFormat[] = [
  {
    id: "espn-points", name: "ESPN points", kind: "points", platform: "espn",
    weights: { PTS: 1, "3PM": 1, FGA: -1, FGM: 2, FTA: -1, FTM: 1, REB: 1, AST: 2, STL: 4, BLK: 4, TO: -2 },
  },
  {
    id: "yahoo-points", name: "Yahoo points", kind: "points", platform: "espn",
    weights: { PTS: 1, REB: 1.2, AST: 1.5, STL: 3, BLK: 3, TO: -1 },
  },
  {
    id: "sleeper-points", name: "Sleeper points", kind: "points", platform: "espn",
    weights: { PTS: 0.5, REB: 1, AST: 1, STL: 2, BLK: 2, TO: -1, "3PM": 0.5, DD: 1, TD: 2, PT40: 2, PT50: 2, TF: -2, FF: -2 },
  },
  { id: "9cat-each", name: "9-category, each category", kind: "each", platform: "espn", categories: NINE_CAT },
  { id: "9cat-most", name: "9-category, most categories", kind: "most", platform: "espn", categories: NINE_CAT },
  { id: "8cat-each", name: "8-category, each category", kind: "each", platform: "espn", categories: EIGHT_CAT },
  { id: "8cat-most", name: "8-category, most categories", kind: "most", platform: "espn", categories: EIGHT_CAT },
  { id: "9cat-roto", name: "9-category roto", kind: "roto", platform: "espn", categories: NINE_CAT },
  { id: "8cat-roto", name: "8-category roto", kind: "roto", platform: "espn", categories: EIGHT_CAT },
];

export const KIND_LABELS: Record<FormatKind, string> = {
  each: "H2H each category",
  most: "H2H most categories",
  points: "H2H points",
  roto: "Roto",
};

// ---------------------------------------------------------------------------
// The cookie. Short and readable: `espn-points`, `sleeper:<league id>:<roster id>`,
// `espn:<league id>:<team id>` (`:roto` on the end when it is one, so the menus know without
// loading it), `sample`, or `manual:<json>`. Anything unrecognised means no league picked: the
// owner's league for the owner, the sample for anyone else (lib/loadLeague.ts).
// ---------------------------------------------------------------------------

export type FormatChoice =
  | { type: "home" }
  | { type: "preset"; format: LeagueFormat }
  | { type: "manual"; format: LeagueFormat }
  | { type: "sample" }
  | { type: "espn"; leagueId: string; teamId: number | null; roto: boolean }
  | { type: "sleeper"; leagueId: string; rosterId: number | null };

const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(-100, Math.min(100, x)) : 0);

/** A manual format as typed, reduced to values the app knows. Null when it scores nothing. */
export function cleanManual(raw: unknown): LeagueFormat | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = (["each", "most", "points", "roto"] as const).find((k) => k === r.kind);
  if (!kind) return null;
  const f: LeagueFormat = { id: "manual", name: String(r.name ?? "").slice(0, 40).trim() || "Manual", kind, platform: "espn" };
  if (kind === "points") {
    const w = (r.weights ?? {}) as Record<string, unknown>;
    f.weights = Object.fromEntries(POINT_STATS.map((k) => [k, num(w[k])] as const).filter(([, v]) => v !== 0));
    if (!Object.keys(f.weights).length) return null;
  } else {
    const list = Array.isArray(r.categories) ? r.categories : [];
    f.categories = ALL_CATEGORIES.filter((c) => list.includes(c));
    if (!f.categories.length) return null;
  }
  if (Array.isArray(r.slots)) {
    const s = r.slots.filter((x): x is string => SLOT_OPTIONS.includes(x as string)).slice(0, 40);
    if (s.some((x) => x !== "Bench" && x !== "IR")) f.slots = SLOT_OPTIONS.flatMap((o) => s.filter((x) => x === o));
  }
  if (r.playoffTeams === 4 || r.playoffTeams === 6 || r.playoffTeams === 8) f.playoffTeams = r.playoffTeams;
  return f;
}

export function parseChoice(cookie: string | undefined | null): FormatChoice {
  if (!cookie) return { type: "home" };
  let v = cookie;
  try {
    v = decodeURIComponent(cookie);
  } catch {
    return { type: "home" };
  }
  const preset = PRESETS.find((p) => p.id === v);
  if (preset) return { type: "preset", format: preset };
  if (v === SAMPLE) return { type: "sample" };
  const es = /^espn:(\d{1,12})(?::(\d{1,3}))?(:roto)?$/.exec(v);
  if (es) return { type: "espn", leagueId: es[1], teamId: es[2] ? Number(es[2]) : null, roto: !!es[3] };
  const sl = /^sleeper:(\d{6,24})(?::(\d{1,3}))?$/.exec(v);
  if (sl) return { type: "sleeper", leagueId: sl[1], rosterId: sl[2] ? Number(sl[2]) : null };
  if (v.startsWith("manual:")) {
    try {
      const format = cleanManual(JSON.parse(v.slice(7)));
      if (format) return { type: "manual", format };
    } catch {
      // Not a format: the site's own league.
    }
  }
  return { type: "home" };
}

export const encodeManual = (f: LeagueFormat): string =>
  `manual:${JSON.stringify({ name: f.name, kind: f.kind, weights: f.weights, categories: f.categories, slots: f.slots, playoffTeams: f.playoffTeams })}`;

// ---------------------------------------------------------------------------
// Fantasy points
// ---------------------------------------------------------------------------

type Line = Partial<Record<string, number>>;
const at = (l: Line, k: string) => Number(l[k] ?? 0) || 0;

/** Game-to-game spread of the stats the bonuses turn on (engine/config.py CATEGORY_VARIANCE). */
const GAME_CV: Record<string, number> = { PTS: 0.38, REB: 0.43, AST: 0.51 };
/** Chance one game reaches `t`, for a player averaging `avg`. */
const reach = (avg: number, t: number, cv: number) => (avg > 0 ? 1 - normalCdf((t - 0.5 - avg) / (avg * cv)) : 0);

/**
 * How often the bonus events happen. `single` = the line IS one game, so they are read off
 * it. For an average they are estimated from the averages, unless the line carries a real
 * rate (Sleeper's season stats give DD, TD, TF and FF).
 */
export function bonusRate(line: Line, key: string, single = false): number {
  if (line[key] != null && !(key === "DD" && single)) return at(line, key);
  if (single) {
    const tens = ["PTS", "REB", "AST", "STL", "BLK"].filter((k) => at(line, k) >= 10).length;
    if (key === "DD") return tens >= 2 ? 1 : 0;
    if (key === "TD") return tens >= 3 ? 1 : 0;
    if (key === "PT40") return at(line, "PTS") >= 40 ? 1 : 0;
    if (key === "PT50") return at(line, "PTS") >= 50 ? 1 : 0;
    return 0;
  }
  if (key === "PT40") return reach(at(line, "PTS"), 40, GAME_CV.PTS);
  if (key === "PT50") return reach(at(line, "PTS"), 50, GAME_CV.PTS);
  if (key === "TD") return ["PTS", "REB", "AST"].reduce((p, k) => p * reach(at(line, k), 10, GAME_CV[k]), 1);
  return 0; // no source for technicals and flagrants outside Sleeper's stats
}

const isBonus = (k: string) => (BONUS_KEYS as readonly string[]).includes(k);

/** One stat's fantasy points in a line. */
export function statPoints(weights: Record<string, number>, line: Line, key: string, single = false): number {
  const w = weights[key] ?? 0;
  return w ? w * (isBonus(key) ? bonusRate(line, key, single) : at(line, key)) : 0;
}

/** A line's fantasy points. `single`: the line is one real game, not an average. */
export function fantasyPoints(weights: Record<string, number>, line: Line, single = false): number {
  let sum = 0;
  for (const k of Object.keys(weights)) sum += statPoints(weights, line, k, single);
  return sum;
}

const DEF = new Set(["REB", "STL", "BLK"]);
/** Fantasy points by side of the ball, the same split as the category value's. */
export function pointsSplit(weights: Record<string, number>, line: Line, single = false) {
  const v = { off: 0, def: 0, other: 0 };
  for (const k of Object.keys(weights)) v[isBonus(k) ? "other" : DEF.has(k) ? "def" : "off"] += statPoints(weights, line, k, single);
  return v;
}

/** What a points league's sheets list: the total, then the stats that score, table order. */
export function pointsColumns(weights: Record<string, number>, stats: string[]): string[] {
  return [FPTS, ...careerOrder(Object.keys(weights).filter((k) => weights[k] && stats.includes(k)))];
}

// ---------------------------------------------------------------------------
// Wording. One place, so a page never says "cats" to a points league.
// ---------------------------------------------------------------------------

export interface Words {
  points: boolean;
  /** "cats" / "pts", after a number. */
  unit: string;
  /** "Expected cats" / "Projected points". */
  expected: string;
  /** "Category" / "Stat": a table's first column. */
  cat: string;
  /** Decimals a change in the unit is shown to. */
  dp: number;
}

export function words(league: { format?: LeagueFormat }): Words {
  return league.format?.kind === "points"
    ? { points: true, unit: "pts", expected: "Projected points", cat: "Stat", dp: 1 }
    : { points: false, unit: "cats", expected: "Expected cats", cat: "Category", dp: 2 };
}

/**
 * A points league reads a player by his fantasy points a game. The engine's `value` is that
 * figure less a replacement player's, so this puts the replacement level back for display.
 */
export const isPoints = (f: LeagueFormat | undefined): boolean => f?.kind === "points";
export const replacementPoints = (f: LeagueFormat | undefined): number =>
  f?.replacement ? f.replacement.off + f.replacement.def + f.replacement.other : 0;
export const shownValue = (f: LeagueFormat | undefined, value: number): number =>
  isPoints(f) ? value + replacementPoints(f) : value;
/** "31.4" in a points league, "+5.21" elsewhere. */
export const valueText = (f: LeagueFormat | undefined, value: number, dp = 2): string =>
  isPoints(f) ? shownValue(f, value).toFixed(1) : `${value >= 0 ? "+" : ""}${value.toFixed(dp)}`;
export const valueLabel = (f: LeagueFormat | undefined): string => (isPoints(f) ? "FP/G" : "Value");

/** Box-score columns off the site's own league: only what the format scores, a points league's total first. */
export function boxColumns(format: LeagueFormat | undefined, categories: string[]): string[] | undefined {
  if (!format) return undefined;
  if (format.kind !== "points") {
    const cat = (...k: string[]) => k.some((x) => categories.includes(x));
    return [
      ...["PTS", "REB", "AST", "STL", "BLK"].filter((k) => cat(k)),
      ...(cat("FG%", "FGM", "FGA") ? ["FGM/FGA"] : []),
      ...(cat("FG%") ? ["FG%"] : []),
      ...(cat("3PM", "3PA", "3P%") ? ["3PM/3PA"] : []),
      ...(cat("3P%") ? ["3P%"] : []),
      ...(cat("FT%", "FTM", "FTA") ? ["FTM/FTA"] : []),
      ...["FT%", "TO", "DD", "TW"].filter((k) => cat(k)),
    ];
  }
  const weights = format.weights ?? {};
  const has = (...k: string[]) => k.some((x) => weights[x]);
  return [
    FPTS,
    ...["PTS", "REB", "AST", "STL", "BLK"].filter((k) => has(k)),
    ...(has("FGM", "FGA") ? ["FGM/FGA"] : []),
    ...(has("3PM", "3PA") ? ["3PM/3PA"] : []),
    ...(has("FTM", "FTA") ? ["FTM/FTA"] : []),
    ...["TO", "DD", "TW"].filter((k) => has(k)),
  ];
}

/** What a Value figure is measured in: standard deviations, or fantasy points. */
export const valueNote = (f: LeagueFormat | undefined, categories: number): string =>
  f?.kind === "points"
    ? "Fantasy points per game"
    : `Value over all ${categories} league categories: standard deviations above a replacement-level player`;

/** Pages that a format has nothing to say on. */
export function hiddenPages(f: LeagueFormat | undefined): string[] {
  const out: string[] = [];
  if (!f) return out;
  // The draft pages grade picks on the site's own categories.
  out.push("/draft", "/draft-recap");
  // Past seasons were played in the site's own league, by its own scoring.
  out.push("/history", "/history/players", "/history/head-to-head", "/history/managers", "/history/matchups");
  if (f.kind === "roto") {
    out.push(
      "/scoreboard", "/scoreboard#schedule", "/scoreboard#odds", "/scoreboard#streamers", "/scoreboard#bench",
      "/scoreboard#roster", "/schedule", "/recap", "/playoffs", "/season", "/gametime"
    );
  }
  if (f.platform === "sleeper") {
    // The nightly ESPN box score: not this league's.
    out.push("/gametime", "/scoreboard#bench");
  }
  // The export reads the owner's transaction log and day-by-day lines; no other league's.
  if (f.leagueId) out.push("/recent-moves", "/season-stats");
  if (f.leagueId === SAMPLE) out.push("/gametime");
  return out;
}
