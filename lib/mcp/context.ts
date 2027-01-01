/**
 * The FBBSim MCP server's view of one league: which league, which team, and that team's
 * week as the site's pages see it.
 *
 * The pages pick the league and the team off two cookies (lib/format.ts FORMAT_COOKIE,
 * lib/teamCookie.ts). A connector in Claude has no cookies, so every tool takes them as
 * arguments instead and this module resolves them the same way: `league` is the cookie's
 * own codec ("espn-points", "sleeper:<id>[:<roster>]", a preset id, or nothing for the
 * site's own league) and `team` a team name. Everything after that is the pages' own code:
 * loadHome / loadFormat, the gauge pipeline (lib/gaugeSides.ts) on the live ESPN feed
 * (lib/liveFormat.ts seedFor), and the planner's prepared week (lib/usePlanPrep.ts, as plain
 * functions here because hooks cannot run on the server).
 */

import type { LeagueData, Matchup, Team } from "../league";
import { sideMoments } from "../league";
import { PRESETS, parseChoice, type FormatChoice } from "../format";
import { loadFormat, loadHome, resolveMatchup } from "../loadLeague";
import { DEFAULT_TEAM_NAME } from "../defaultTeam";
import { moveWindow, projectedSides, snapshotLive, type GaugeLive } from "../gaugeSides";
import { lineupOrder } from "../lineupOrder";
import { preparePlan } from "../planner";
import { seedFor } from "../liveFormat";
import { etDate } from "../dates";
import { TEAM_BASE } from "../sleeperIds";
import { slotLines } from "../formatLeague";

export class ToolError extends Error {}

/** Readable names for the league argument, as the Settings page lists them. */
export const LEAGUE_HELP =
  'Which league: leave empty for the site\'s own ESPN league; a Sleeper league ID (or "sleeper:<id>"); ' +
  `or the site's ESPN league re-scored under a preset: ${PRESETS.map((p) => `"${p.id}"`).join(", ")}.`;

/** The `league` argument as a format choice. A bare number is a Sleeper league. */
export function choiceOf(raw: unknown): FormatChoice {
  const v = String(raw ?? "").trim();
  if (!v || /^(home|espn|site|default)$/i.test(v)) return { type: "home" };
  const id = /^\d{6,24}$/.test(v) ? `sleeper:${v}` : v;
  const choice = parseChoice(encodeURIComponent(id));
  if (choice.type === "home") throw new ToolError(`Unknown league "${v}". ${LEAGUE_HELP}`);
  return choice;
}

/**
 * engine/config.py DEFAULT_TEAM_ID. The team's NAME there ("Team Grossi") no longer matches
 * the league (the team was renamed), so the MCP falls back on the id the export uses.
 */
const DEFAULT_TEAM_ID = 8;
const homeDefault = (league: LeagueData): Team =>
  league.teams.find((t) => t.name.trim() === DEFAULT_TEAM_NAME) ??
  league.teams.find((t) => t.id === DEFAULT_TEAM_ID) ??
  league.teams[0];

const fold = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** A team by name or abbreviation: exact first, then a unique partial match. */
export function findTeam(league: LeagueData, raw: unknown): Team | null {
  const q = fold(String(raw ?? ""));
  if (!q) return null;
  const exact = league.teams.find((t) => fold(t.name) === q || fold(t.abbrev ?? "") === q);
  if (exact) return exact;
  const part = league.teams.filter((t) => fold(t.name).includes(q));
  if (part.length === 1) return part[0];
  if (part.length > 1) {
    throw new ToolError(`"${raw}" matches ${part.map((t) => t.name).join(", ")}. Which one?`);
  }
  throw new ToolError(`No team called "${raw}". Teams: ${league.teams.map((t) => t.name).join(", ")}.`);
}

/** The site's saved Settings (app/api/sync/route.ts): the owner's team, protected players, open spot. */
export interface Saved {
  teamName: string;
  untouchables: string[];
  hasOpenSpot: boolean;
}

const KV_URL = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
const savedCache = new Map<string, { at: number; value: Promise<Saved | null> }>();

/**
 * The Settings the site has saved for this league, read the way /api/sync serves them to the
 * pages (key `settings`, or `settings:<sleeper league>`), so a tool protects the same players
 * and analyses the same team as the site does for its owner. Null without the store.
 */
export function savedSettings(choice: FormatChoice): Promise<Saved | null> {
  if (!KV_URL || !KV_TOKEN) return Promise.resolve(null);
  const key = `fbb:settings${choice.type === "sleeper" ? `:${choice.leagueId}` : ""}`;
  const hit = savedCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = (async () => {
    try {
      const res = await fetch(KV_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${KV_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(["GET", key]),
        cache: "no-store",
        signal: AbortSignal.timeout(2_000),
      });
      const { result } = (await res.json()) as { result: unknown };
      const raw = typeof result === "string" ? (JSON.parse(result) as Partial<Saved>) : null;
      if (!raw) return null;
      return {
        teamName: String(raw.teamName ?? ""),
        untouchables: Array.isArray(raw.untouchables) ? raw.untouchables.map(String) : [],
        hasOpenSpot: raw.hasOpenSpot === true,
      };
    } catch {
      return null;
    }
  })();
  savedCache.set(key, { at: Date.now(), value });
  return value;
}

export interface Scope {
  /** The site's saved Settings, when they are for this team. */
  saved?: Saved | null;
  league: LeagueData;
  team: Team;
  /** What the league argument resolved to, for the answer's header. */
  choice: FormatChoice;
  /** No team was named in a Sleeper league: the answer is for its first roster. */
  guessed?: boolean;
}

/**
 * The league and team a call is about. With no team: the site's default (the ESPN league)
 * or the roster named in a "sleeper:<id>:<roster>" argument, else the Sleeper league's
 * first team, and the answer says which.
 */
export async function scopeOf(args: Record<string, unknown>): Promise<Scope> {
  const choice = choiceOf(args.league);
  const saved = await savedSettings(choice);
  const savedTeam = (l: LeagueData) => (saved?.teamName ? l.teams.find((t) => t.name.trim() === saved.teamName.trim()) : undefined);
  if (choice.type === "home") {
    const league = await loadHome();
    const team = findTeam(league, args.team) ?? savedTeam(league) ?? homeDefault(league);
    return { league, team, choice, saved: mine(saved, team, savedTeam(league) ?? homeDefault(league)) };
  }
  if (choice.type === "sleeper") {
    let league = await loadFormat(choice);
    failed(league);
    const wanted = findTeam(league, args.team);
    const rosterId = wanted ? wanted.id - TEAM_BASE : choice.rosterId;
    if (rosterId != null && rosterId !== choice.rosterId) {
      const picked: FormatChoice = { ...choice, rosterId };
      league = await loadFormat(picked);
      failed(league);
      return { league, team: pickSleeper(league), choice: picked, saved };
    }
    return { league, team: pickSleeper(league), choice, guessed: rosterId == null, saved: rosterId == null ? null : saved };
  }
  // A preset or manual format over the ESPN league: the team decides whose week is
  // simulated first (lib/formatLeague.ts withOdds), so it is resolved on the site's league.
  const home = await loadHome();
  const team = findTeam(home, args.team) ?? savedTeam(home) ?? homeDefault(home);
  const league = await loadFormat(choice, team.id);
  failed(league);
  return {
    league,
    team: league.teams.find((t) => t.id === team.id) ?? team,
    choice,
    saved: mine(saved, team, savedTeam(home) ?? homeDefault(home)),
  };
}

/** Saved Settings belong to the owner's team: other teams get none of his protected players. */
const mine = (saved: Saved | null, team: Team, owners: Team) => (saved && team.id === owners.id ? saved : null);

const pickSleeper = (league: LeagueData) =>
  league.teams.find((t) => t.id === league.format?.teamId) ?? league.teams[0];

function failed(league: LeagueData) {
  if (league.formatError) throw new ToolError(`Couldn't load that league: ${league.formatError}`);
}

/** The answer's header: what was read, so Claude can say it. */
export function about(s: Scope) {
  const f = s.league.format;
  return {
    league: f ? f.name : "FBBSim home league (ESPN, H2H each category)",
    format: f
      ? { kind: f.kind, platform: f.platform, ...(f.oneGame ? { one_game_a_week: true } : {}), ...(f.dynasty ? { dynasty: true } : {}) }
      : { kind: "each", platform: "espn" },
    scoring: scoringOf(s.league),
    team: s.team.name,
    ...(s.guessed ? { team_note: "No team was named, so this is the league's first roster. Pass `team` for theirs." } : {}),
    week: s.league.period,
    season_over: s.league.seasonOver,
    data_as_of: s.league.generatedAt,
  };
}

/** What a week is decided on, in the league's own terms. */
export function scoringOf(league: LeagueData) {
  const f = league.format;
  if (f?.kind === "points") return { points_per_stat: f.weights ?? {} };
  return { categories: league.categories, lower_is_better: league.lowerIsBetter };
}

/** Your matchup this week: the gauge's live sides and everything Streamers and the planner share. */
export interface Week {
  matchup: Matchup;
  isHome: boolean;
  oppId: number;
  oppName: string;
  live: GaugeLive;
  liveState: "live" | "snapshot";
  today: string;
  sides: ReturnType<typeof projectedSides>;
  youMoments: ReturnType<typeof sideMoments>;
  oppMoments: ReturnType<typeof sideMoments>;
  win: ReturnType<typeof moveWindow>;
  ir: Set<string>;
  prep: ReturnType<typeof preparePlan>;
  rule: { layout: string[]; eligibility?: Record<string, string[]>; sits: Map<string, Set<string>> };
}

export async function weekOf(s: Scope): Promise<Week> {
  const { league, team } = s;
  const r = resolveMatchup(league, team.id);
  if (!r) throw new ToolError(`${team.name} has no matchup in week ${league.period}${league.seasonOver ? " (the season is over)" : ""}.`);
  const seed = league.format?.platform === "sleeper" ? null : await seedFor(league, league.period, team.id);
  // No live feed: the export's lineups (who is on IR), as the export's own season engine
  // reads them (lib/formatLeague.ts withOdds), rather than nobody on IR.
  const live = seed
    ? liveOf(seed, r.matchup, r.isHome)
    : league.format?.platform === "sleeper"
      ? snapshotLive(r.matchup, r.isHome)
      : snapshotLive(r.matchup, r.isHome, { you: slotLines(league, team.name), opp: slotLines(league, r.oppName) });
  const today = etDate();
  const sides = projectedSides(league, r.matchup, r.isHome, live, today);
  const youMoments = sideMoments(sides.you, live.you);
  const oppMoments = sideMoments(sides.opp, live.opp);
  const win = moveWindow(league, live.gameLeft, today);
  const rule = {
    layout: (league.rosterSlots ?? []).filter((x) => x !== "Bench" && x !== "IR"),
    eligibility: league.eligibility,
    sits: new Map((sides.crowded ?? []).map((c) => [c.date, new Set(c.players.filter((x) => x.recSit).map((x) => x.name))])),
  };
  // As lib/usePlanPrep.ts: anyone on either live roster is no longer a free agent.
  const taken = new Set([...(live.youToday ?? []), ...(live.oppToday ?? [])].map((t) => t.name));
  const pool = league.freeAgents.filter((fa) => !taken.has(fa.name));
  const ir = new Set([...lineupOrder(live.youToday)].filter(([, v]) => v.label === "IR").map(([n]) => n));
  return {
    matchup: r.matchup,
    isHome: r.isHome,
    oppId: r.oppId,
    oppName: r.oppName,
    live,
    liveState: seed ? "live" : "snapshot",
    today,
    sides,
    youMoments,
    oppMoments,
    win,
    ir,
    rule,
    prep: preparePlan({
      league,
      roster: sides.you.players,
      pool,
      teamMoments: youMoments,
      oppMoments,
      dates: win.dates,
      teams: win.teams,
      slots: win.slots,
      openSpots: 0,
      ir,
      rule,
    }),
  };
}

/** The /api/live body as the gauge's inputs (lib/useLiveTotals.ts, minus the polling). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function liveOf(seed: any, m: Matchup, isHome: boolean): GaugeLive {
  const snap = snapshotLive(m, isHome);
  return {
    you: Array.isArray(seed.you) ? seed.you : snap.you,
    opp: Array.isArray(seed.opp) ? seed.opp : snap.opp,
    youToday: seed.youToday ?? null,
    oppToday: seed.oppToday ?? null,
    youAdded: seed.youAdded ?? null,
    oppAdded: seed.oppAdded ?? null,
    youPlayed: seed.youPlayed ?? null,
    oppPlayed: seed.oppPlayed ?? null,
    gameLeft: seed.gameLeft ?? null,
  };
}

/** A week with `openSpots` / protected players changed (Streamers' and the planner's settings). */
export function withOpenSpot(league: LeagueData, w: Week, openSpots: number): Week {
  if (!openSpots) return w;
  return {
    ...w,
    prep: preparePlan({ ...w.prep.ctx, league, openSpots }),
  };
}
