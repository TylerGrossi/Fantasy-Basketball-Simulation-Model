/**
 * The Agent's LEAGUE DATA tools — a port of the tool functions in the Streamlit app
 * (`lookup_player`, `list_players`, `compare_players`, `team_category_ranks`,
 * `team_roster`, `list_teams`, `power_rankings`).
 *
 * The design intent carries over exactly: **the model never does the basketball maths.**
 * It picks a tool, this code returns the real numbers out of the export, and the model
 * narrates a recommendation grounded in them. That is the whole reason the answers can be
 * trusted — an LLM asked to recall a z-score will happily invent one.
 *
 * Two differences from the Python, both because of where this runs:
 *  - the numbers come from `public/data/league.json`, not a live ESPN call, so a tool is
 *    a dictionary lookup rather than a network round trip;
 *  - every tool returns a plain string, which is what gets fed back to the model. Compact
 *    prose beats JSON here: it costs fewer tokens and the model quotes it more faithfully.
 */

import { poolPoints, shownPoolText } from "./playerPool";
import { KIND_LABELS, STAT_LABELS, type LeagueFormat } from "./format";
import { getDraftSeason, gradeFor, loadDraftData, neutralRows, type DraftedPick } from "./draftSeason";
import type { LeagueData, PoolPlayer, StandingRow, ScoreboardRow } from "./league";
// The same helpers /scoreboard and /matchup use, so the agent's numbers are the page's
// numbers rather than a second implementation that can drift from it.
import {
  allPlayStarted,
  categoryRecord,
  periodLabel,
  scoreboardRows,
  scoreText,
  expectedText,
  winProbability,
} from "./league";
// Live ESPN data — the Player Card's splits panels, reachable from the server.
import {
  averageLine,
  consistency,
  fetchPlayerGames,
  fetchTeamDefense,
  spreadRank,
  type ConsistencyPool,
} from "./espnLive";
import { playerStatus } from "./playerPool";
import { dayLabel, etDate } from "./dates";
import { APP_TOUR } from "./appTour";
import type { AvailabilityData, AvailabilityGame, AvailabilityPlayer } from "./availability";

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

const pct = (v: number | undefined): string => {
  if (v == null || Number.isNaN(v)) return "-";
  const n = v <= 1 ? v * 100 : v;
  return `${n.toFixed(1)}%`;
};

const signed = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;

const ownerLabel = (owner: string) => (owner === "FA" ? "Free Agent" : owner);

/** One-line per-game summary — the `_player_line` format the Python assistant used. */
/** A per-game line from one of the recent-window blobs, in the card's own order. */
function windowLine(w: Partial<Record<string, number>> | undefined): string | null {
  if (!w || !w.gp) return null;
  const n = (k: string) => Number(w[k] ?? 0).toFixed(1);
  return (
    `${w.gp}gp ${n("PTS")}p ${n("REB")}r ${n("AST")}a ` +
    `${n("STL")}s ${n("BLK")}b ${n("3PM")}3 ${n("TO")}to`
  );
}

/**
 * ONE player, with everything the export knows about him.
 *
 * Deliberately the same facts the Player Card shows, because the agent is asked the
 * questions that page answers and was previously working from a third of them — it had
 * the season line and the two trend deltas, and none of the sample size, the recent
 * WINDOWS, the ESPN ranks, the career history, or how the player was acquired. It would
 * say "he is trending up" without being able to say off how many games.
 *
 * NOT here: the card's splits (home/away, rest, by month), the opponent-defence buckets
 * and the game log. Those are not in league.json at all — they come live from ESPN, and
 * the `player_game_detail` tool fetches them on demand. They are kept out of this line
 * deliberately, because it is returned for every player in a list and a network call per
 * row would be ruinous.
 */
function playerLine(p: PoolPlayer): string {
  const bits: string[] = [
    `${p.name} (${p.nbaTeam || "?"}, ${p.position || "?"}${
      p.eligibleSlots?.length ? `; eligible ${p.eligibleSlots.join("/")}` : ""
    }) - owner: ${ownerLabel(p.owner)}`,
  ];

  // Age and experience: the card's bio row, and what separates a breakout from a decline.
  const who = [
    p.age != null ? `age ${p.age}` : null,
    p.exp != null ? `${p.exp} yr${p.exp === 1 ? "" : "s"} exp` : null,
    p.lineupSlot ? `slot ${p.lineupSlot}` : null,
    p.acquisitionType ? `acquired via ${p.acquisitionType}` : null,
  ].filter(Boolean);
  if (who.length) bits.push(who.join(", "));

  // Value in all three windows, each with its trend — the card's three basis tiles.
  bits.push(
    `${poolPoints([p]) ? "fantasy points a game" : "value"} ${shownPoolText(p)} (season), ${shownPoolText(p, "recent")} (30d, trend ${signed(p.trend)}), ` +
      `${shownPoolText(p, "recent15")} (15d, trend ${signed(p.trend15)})`
  );

  bits.push(
    `${p.gp ?? "?"} games: ${p.PTS.toFixed(1)} PTS, ${p.REB.toFixed(1)} REB, ` +
      `${p.AST.toFixed(1)} AST, ${p.STL.toFixed(1)} STL, ${p.BLK.toFixed(1)} BLK, ` +
      `${p["3PM"].toFixed(1)} 3PM, ${p.TO.toFixed(1)} TO, ${p.DD.toFixed(1)} DD/g`
  );
  bits.push(`FG ${pct(p.fgPct)}, FT ${pct(p.ftPct)}, 3P ${pct(p.tpPct)}`);

  const l30 = windowLine(p.last30);
  const l15 = windowLine(p.last15);
  if (l30) bits.push(`last 30 days: ${l30}`);
  if (l15) bits.push(`last 15 days: ${l15}`);

  // ESPN's own opinion, which the draft board is measured against.
  const espn = [
    p.espnRank != null ? `ESPN roto rank ${p.espnRank}` : null,
    p.espnStdRank != null ? `standard rank ${p.espnStdRank}` : null,
    p.adp != null ? `ADP ${p.adp}` : null,
  ].filter(Boolean);
  if (espn.length) bits.push(espn.join(", "));

  if (p.history?.length) {
    bits.push(
      "career: " +
        p.history
          .map(
            (h) =>
              `${h.season - 1}-${String(h.season % 100).padStart(2, "0")} ` +
              `${h.gp}gp ${h.min?.toFixed(1) ?? "?"}min ${Number(h.PTS ?? 0).toFixed(1)}p ` +
              `${Number(h.REB ?? 0).toFixed(1)}r ${Number(h.AST ?? 0).toFixed(1)}a`
          )
          .join("; ")
    );
  }

  bits.push(`status: ${p.status || "active"}`);
  return bits.join("; ");
}

/**
 * A compact one-liner for list results.
 *
 * `playerLine` is the full profile — fourteen numbers per player. Fine for looking up
 * one man, ruinous for a screen of thirty, where it buries the answer and burns the
 * context the model needs to reason with. This keeps the fields a shortlist is judged on.
 */
function shortLine(p: PoolPlayer): string {
  return (
    `${p.name} (${p.position || "?"}, ${p.nbaTeam || "?"}) — ${ownerLabel(p.owner)}; ` +
    `${poolPoints([p]) ? "FP/G" : "val"} ${shownPoolText(p)}, 15d ${signed(p.trend15)}; ` +
    `${p.PTS.toFixed(1)}p ${p.REB.toFixed(1)}r ${p.AST.toFixed(1)}a ` +
    `${p.STL.toFixed(1)}s ${p.BLK.toFixed(1)}b ${p["3PM"].toFixed(1)}3 ${p.TO.toFixed(1)}to ` +
    `${p.DD.toFixed(1)}dd; FG ${pct(p.fgPct)} FT ${pct(p.ftPct)} 3P ${pct(p.tpPct)}; ` +
    `${p.status && p.status !== "ACTIVE" ? p.status : "healthy"}`
  );
}

/** Exact (case-insensitive) → substring → last name. Ties break on value. */
function fuzzyPlayer(pool: PoolPlayer[], name: string): PoolPlayer | null {
  const n = (name || "").trim().toLowerCase();
  if (!n || !pool.length) return null;
  const exact = pool.filter((p) => p.name.toLowerCase() === n);
  if (exact.length) return exact[0];
  const byValue = (a: PoolPlayer, b: PoolPlayer) => b.value - a.value;
  const contains = pool.filter((p) => p.name.toLowerCase().includes(n));
  if (contains.length) return [...contains].sort(byValue)[0];
  const last = pool.filter((p) => p.name.toLowerCase().split(/\s+/).pop() === n);
  if (last.length) return [...last].sort(byValue)[0];
  return null;
}

/**
 * Match a fantasy team name loosely: exact, then substring either way (so "hustle" finds
 * "Hustle and Hart"), then word overlap ("hustle or hart"). People do not type league
 * team names accurately, and a miss here reads to the user as the bot not knowing its
 * own league.
 */
function matchTeam(teams: string[], name: string): string | null {
  const n = (name || "").trim().toLowerCase();
  if (!n || !teams.length) return null;
  const exact = teams.find((t) => t.toLowerCase() === n);
  if (exact) return exact;
  const subs = teams.filter((t) => t.toLowerCase().includes(n) || n.includes(t.toLowerCase()));
  if (subs.length) return subs.reduce((a, b) => (b.length > a.length ? b : a));
  const stop = new Set(["and", "or", "the", "of", "&", "a"]);
  const words = new Set(n.replace(/&/g, " ").split(/\s+/).filter((w) => w && !stop.has(w)));
  let best: string | null = null;
  let bestScore = 0;
  for (const t of teams) {
    const tw = new Set(
      t.toLowerCase().replace(/&/g, " ").split(/\s+/).filter((w) => w && !stop.has(w))
    );
    const score = [...words].filter((w) => tw.has(w)).length;
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : null;
}

const ordinal = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

/** A season-total category value, deriving the percentages from makes/attempts. */
function seasonTotal(totals: Record<string, number>, stat: string): number {
  const ratio: Record<string, [string, string]> = {
    "FG%": ["FGM", "FGA"],
    "FT%": ["FTM", "FTA"],
    "3P%": ["3PM", "3PA"],
  };
  const pair = ratio[stat];
  if (pair) {
    const [made, att] = pair;
    return totals[att] ? (totals[made] ?? 0) / totals[att] : 0;
  }
  return totals[stat] ?? 0;
}

/** 1-based league rank for a category. TO is inverted — fewer turnovers ranks better. */
function leagueRank(rows: StandingRow[], teamId: number, stat: string): number | null {
  const me = rows.find((r) => r.teamId === teamId);
  if (!me) return null;
  const mine = seasonTotal(me.catTotals, stat);
  let better = 0;
  for (const r of rows) {
    const v = seasonTotal(r.catTotals, stat);
    if (stat === "TO" ? v < mine : v > mine) better += 1;
  }
  return better + 1;
}

/** Which pool column a `sort_by` argument means. */
const SORT_COLUMNS: Record<string, keyof PoolPlayer> = {
  value: "value",
  trend_15day: "trend15",
  trend_30day: "trend",
  points: "PTS",
  rebounds: "REB",
  assists: "AST",
  steals: "STL",
  blocks: "BLK",
  threes: "3PM",
  fg_pct: "fgPct",
  ft_pct: "ftPct",
};

export const TOOL_DECLARATIONS: ToolDeclaration[] = [
  {
    name: "draft_recap",
    description:
      "The 2026-27 DRAFT, graded: every team's place, letter grade, projected value (round-weighted value over replacement), projected season category record and playoff odds (10,000 simulated seasons of the real schedule), best pick and biggest reach versus ESPN ADP. Use for 'who won the draft', 'how did my draft go', draft grades, or which team looks strongest after the draft.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "draft_results",
    description:
      "The 2026-27 draft pick by pick. With a team: that team's every pick (round, overall pick, player, position, ESPN ADP, how far before/after ADP, projected value) plus its strongest and weakest projected categories. Without a team: every team's first four picks.",
    parameters: {
      type: "object",
      properties: {
        team: { type: "string", description: "Fantasy team name, full or partial. Omit for all teams." },
      },
    },
  },
  {
    name: "player_projection",
    description:
      "One player's 2026-27 PROJECTION from the draft board: projected per-game line and games, projected value (over replacement) and his actual 2025-26 value on the same scale, board rank on this league's categories, ESPN rank and ADP, FantasyPros rank, any manual adjustment (injury, role) with its reason, and which team drafted him and where. Use for season-long outlook questions; lookup_player is the in-season stats view.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: 'Player name, full or partial (e.g. "Wembanyama").' } },
      required: ["name"],
    },
  },
  {
    name: "lookup_player",
    description:
      "Look up one NBA player's full fantasy profile: league-category value, 15-day and 30-day trend, per-game stats (points, rebounds, assists, steals, blocks, threes, turnovers, double-doubles, shooting %), NBA team, position, fantasy owner, and injury status.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: 'The player\'s name, full or partial (e.g. "Jokic" or "Nikola Jokic").',
        },
      },
      required: ["name"],
    },
  },
  {
    name: "list_players",
    description:
      'List the top players in the league, ranked. Use this for "best available free agents", "who is trending up", "my best players", or leaders in a category.',
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["all", "free_agents", "my_team"],
          description:
            'Which players to include: "all", "free_agents" (unowned/waiver pickups), or "my_team" (the user\'s roster).',
        },
        sort_by: {
          type: "string",
          enum: Object.keys(SORT_COLUMNS),
          description: 'How to rank. "value" is the overall value across all the league categories.',
        },
        limit: { type: "integer", description: "How many players to return (1-25)." },
      },
    },
  },
  {
    name: "find_players",
    description:
      "SEARCH the player pool with filters and get NAMES back. This is the tool for 'who should I trade for', 'which healthy bigs are available', 'who fits my punt build' — anything where the answer is a shortlist of specific players. Filter by who owns them, position, health and per-category minimums, then rank by whichever category matters. Prefer this over list_players whenever the request has any criteria beyond overall value.",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["other_teams", "free_agents", "my_team", "all"],
          description:
            '"other_teams" = rostered by someone else, i.e. TRADE targets. "free_agents" = available on the wire. Defaults to other_teams.',
        },
        positions: {
          type: "array",
          items: { type: "string" },
          description: 'Positions to include, e.g. ["C","PF"] for bigs. Omit for any.',
        },
        healthy_only: {
          type: "boolean",
          description: "Exclude anyone out, on IR or suspended. Default false.",
        },
        sort_by: {
          type: "string",
          enum: Object.keys(SORT_COLUMNS),
          description: 'What to rank by — e.g. "rebounds", "fg_pct", "blocks", "value".',
        },
        min_value: { type: "number", description: "Minimum value." },
        max_value: {
          type: "number",
          description:
            "Maximum value. Use it to skip untouchable stars when looking for a realistic trade — the top ~20 in the league will not be sold at a discount.",
        },
        min_fg_pct: { type: "number", description: "Minimum field-goal %, as 0-1 (0.5 = 50%)." },
        min_ft_pct: { type: "number", description: "Minimum free-throw %, as 0-1." },
        min_rebounds: { type: "number", description: "Minimum rebounds per game." },
        min_blocks: { type: "number", description: "Minimum blocks per game." },
        min_assists: { type: "number", description: "Minimum assists per game." },
        min_points: { type: "number", description: "Minimum points per game." },
        max_turnovers: { type: "number", description: "Maximum turnovers per game." },
        limit: { type: "integer", description: "How many to return (1-30, default 12)." },
      },
    },
  },
  {
    name: "league_rosters",
    description:
      "Every fantasy team's roster in one call, each player with position, value and 15-day trend. Use it to survey the league before proposing a trade — who is deep where, and which manager has a surplus of what. Cheaper than calling team_roster for each team.",
    parameters: {
      type: "object",
      properties: {
        include_my_team: {
          type: "boolean",
          description: "Include the user's own roster too. Default true.",
        },
      },
    },
  },
  {
    name: "compare_players",
    description:
      "Compare two players head-to-head across value, trends, and per-game categories.",
    parameters: {
      type: "object",
      properties: {
        name_a: { type: "string", description: "First player's name." },
        name_b: { type: "string", description: "Second player's name." },
      },
      required: ["name_a", "name_b"],
    },
  },
  {
    name: "team_category_ranks",
    description:
      'Rank a fantasy team against the rest of the league in each scoring category (season totals). Use this for "my weakest/strongest categories" or scouting an opponent. Returns a 1-based rank per category (1 = best in the league; for turnovers, fewer ranks better).',
    parameters: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description: "The fantasy team name. Leave blank to use the user's own team.",
        },
      },
    },
  },
  {
    name: "team_roster",
    description:
      "List a fantasy team's roster with each player's value and 15-day trend, best first.",
    parameters: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description: "The fantasy team name. Leave blank for the user's own team.",
        },
      },
    },
  },
  {
    name: "list_teams",
    description: "List every fantasy team in the league (their names).",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "power_rankings",
    description:
      'League power rankings: each team\'s rank, cumulative all-play win %, record, recent form (Hot/Cold/Steady), and strength of schedule. Use for "who is the best team", standings, or scouting the league.',
    parameters: { type: "object", properties: {} },
  },
  {
    name: "current_matchup",
    description:
      "This week's head-to-head for a team: the category-by-category score, who is winning each category, and the model's win probability. Use for 'am I winning', 'how does my matchup look', or scouting an opponent's week.",
    parameters: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description: "The fantasy team name. Leave blank for the user's own team.",
        },
      },
    },
  },
  {
    name: "team_schedule",
    description:
      "A team's week-by-week results for the season: opponent, manager, win/loss, and the category score of each week. Use for 'how did I do in week 12', streaks, or who beat whom.",
    parameters: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description: "The fantasy team name. Leave blank for the user's own team.",
        },
      },
    },
  },
  {
    name: "recent_moves",
    description:
      "The league transaction feed: adds, drops, waiver claims and trades, newest first. Use for 'who picked up X', 'what has team Y done lately', or roster churn.",
    parameters: {
      type: "object",
      properties: {
        team: {
          type: "string",
          description: "Only this team's moves. Blank for the whole league.",
        },
        player: { type: "string", description: "Only moves involving this player." },
        limit: { type: "number", description: "How many moves to return (default 25)." },
      },
    },
  },
  {
    name: "playoff_odds",
    description:
      "Championship and advancement probabilities from the simulated bracket, per team. Only meaningful while a season is running; once the bracket is decided it reports the actual finalists instead.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "player_game_detail",
    description:
      "One player's GAME-BY-GAME detail, live from ESPN: his last games, monthly splits, home/away and rest splits, how he did against strong versus weak defenses, and his CONSISTENCY — median night, game-to-game spread, how often he beat his own average, and where that spread ranks in the league. Use for 'how consistent is he', 'can I rely on him', 'is he trending up', 'does he show up against good teams', 'how is he on back-to-backs', 'what has he done lately', or any question the season averages cannot answer. Slower than the other tools because it fetches live — call it only when the question is actually about form, splits, consistency or recent games.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: 'The player\'s name, full or partial (e.g. "Jokic").',
        },
      },
      required: ["name"],
    },
  },
  {
    name: "streamers",
    description:
      "STREAMING PICKUPS by date. Returns this matchup week's real NBA slate for the dates asked (which teams play each day, from the league's own schedule) and the free agents whose teams play on those dates, ranked by games on those dates then value, each with his game dates and opponents. Use this for ANY question about streamers, who to pick up for certain days, who plays tonight or on a given date, or how many games a player gets this week. Every player it returns is unowned in this league. Never answer these questions from web_search or memory.",
    parameters: {
      type: "object",
      properties: {
        dates: {
          type: "array",
          items: { type: "string" },
          description:
            'The days the user can use the pickup, as ISO dates ("2026-10-22") or M/D ("10/22"). Leave empty for every remaining day of the matchup week.',
        },
        exclude: {
          type: "array",
          items: { type: "string" },
          description: "Players the user does not want (already rejected, or known to be gone).",
        },
        limit: { type: "integer", description: "How many free agents to return (1-25, default 12)." },
      },
    },
  },
  {
    name: "will_they_play",
    description:
      "WILL HE PLAY - the app's injury-availability models (the Will They Play page). For each player: his chance of playing each game left this matchup week, which model gave it (the official NBA injury report's game-day read, or the look-ahead for games no report covers yet), his injury status and reason, the reasons behind the number (games missed in a row, back-to-back rest habit, availability record) and how often he played before when listed with the same status. Use this for ANY question about whether a player will play, injury odds, who on a team is at risk this week, questionable/doubtful players, load management or back-to-back rest. Prefer it over web_search for the odds; web_search only adds news the report does not have.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "A player to look up (fuzzy). Leave empty to list a team's players." },
        team: {
          type: "string",
          description: "Fantasy team to list: 'mine' for the user's team, 'free agents', or a team name. Ignored when name is given. Default: the user's team.",
        },
        at_risk_only: {
          type: "boolean",
          description: "List only players with doubt (a status, or under 85% for their next game). Default true.",
        },
      },
    },
  },
  {
    name: "web_search",
    description:
      "Search the live web (Google) for real-world basketball information the league data can't answer: current NBA news, injuries, trades, the offseason, standings, awards, schedules, or general basketball facts. Use this whenever the question is about the real NBA rather than this fantasy league's own player pool.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'A focused web search query (e.g. "LeBron James injury status today").',
        },
      },
      required: ["query"],
    },
  },
];

export type ToolArgs = Record<string, unknown>;

/**
 * "10/22", "10-22" or "2026-10-22" -> "2026-10-22"; anything else -> null. A date with no
 * year takes the year that puts it inside [start, end] — a week spanning New Year reads
 * "1/2" as the January in it — else the start's year.
 */
function isoDate(raw: string, start: string, end: string): string | null {
  const t = raw.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?$/);
  if (!m) return null;
  const md = `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const years = [...new Set([start.slice(0, 4), end.slice(0, 4)])];
  const inWeek = years.map((y) => `${y}-${md}`).find((d) => d >= start && d <= end);
  return inWeek ?? `${years[0]}-${md}`;
}

/**
 * Bind the tools to one league snapshot and one "my team".
 *
 * `webSearch` is injected rather than implemented here: it is the only tool that needs
 * the model provider (Google Search grounding runs as its own call), and keeping it out
 * of this module leaves everything here pure and testable against the export alone.
 */
export function createToolRunner(
  league: LeagueData,
  myTeamName: string,
  webSearch: (query: string) => Promise<string>,
  /*
   * The league-wide spread baseline, or null when scripts/build_consistency.mjs has never
   * been run. Optional on purpose: a missing file costs the percentile sentence and
   * nothing else, so a fresh clone still gets a working agent.
   */
  consistencyPool: ConsistencyPool | null = null,
  /* Will They Play (public/data/availability.json); null before the export writes it. */
  availability: AvailabilityData | null = null
) {
  const pool = league.seasonData.playerPool ?? [];
  const standings = league.seasonData.standings ?? [];
  const teamNames = [...new Set(pool.map((p) => p.owner))].filter((t) => t && t !== "FA");

  return async function run(name: string, args: ToolArgs): Promise<string> {
    const str = (k: string) => String(args[k] ?? "").trim();

    switch (name) {
      case "lookup_player": {
        const p = fuzzyPlayer(pool, str("name"));
        return p
          ? playerLine(p)
          : `No player matching "${str("name")}" was found in this league's player pool.`;
      }

      case "list_players": {
        if (!pool.length) return "Player data is unavailable right now.";
        const scope = (str("scope") || "all").toLowerCase();
        let sub = pool;
        if (scope === "free_agents") sub = pool.filter((p) => p.owner === "FA");
        else if (scope === "my_team") sub = pool.filter((p) => p.owner === myTeamName);
        if (!sub.length) return `No players found for scope "${scope}".`;
        const sortBy = (str("sort_by") || "value").toLowerCase();
        const col = SORT_COLUMNS[sortBy] ?? "value";
        const limit = Math.max(1, Math.min(Number(args.limit ?? 10) || 10, 25));
        const top = [...sub]
          .sort((a, b) => Number(b[col] ?? 0) - Number(a[col] ?? 0))
          .slice(0, limit);
        return [
          `Top ${top.length} by ${sortBy} (scope: ${scope}):`,
          ...top.map((p, i) => `${i + 1}. ${playerLine(p)}`),
        ].join("\n");
      }

      case "find_players": {
        if (!pool.length) return "Player data is unavailable right now.";
        const scope = (str("scope") || "other_teams").toLowerCase();
        const positions = (
          Array.isArray(args.positions) ? (args.positions as unknown[]) : []
        ).map((p) => String(p).trim().toUpperCase());
        const num = (k: string) =>
          args[k] == null || args[k] === "" ? null : Number(args[k]);

        let sub = pool.filter((p) => {
          if (scope === "other_teams" && (p.owner === myTeamName || p.owner === "FA" || !p.owner))
            return false;
          if (scope === "free_agents" && p.owner !== "FA") return false;
          if (scope === "my_team" && p.owner !== myTeamName) return false;
          if (positions.length && !positions.includes((p.position || "").toUpperCase()))
            return false;
          if (args.healthy_only && playerStatus(p.status)[1] === "out") return false;
          const gate: Array<[string, number, 1 | -1]> = [
            ["min_value", p.value, 1],
            ["max_value", p.value, -1],
            ["min_fg_pct", p.fgPct, 1],
            ["min_ft_pct", p.ftPct, 1],
            ["min_rebounds", p.REB, 1],
            ["min_blocks", p.BLK, 1],
            ["min_assists", p.AST, 1],
            ["min_points", p.PTS, 1],
            ["max_turnovers", p.TO, -1],
          ];
          for (const [key, actual, dir] of gate) {
            const bound = num(key);
            if (bound == null || Number.isNaN(bound)) continue;
            if (dir === 1 ? actual < bound : actual > bound) return false;
          }
          return true;
        });

        const sortBy = (str("sort_by") || "value").toLowerCase();
        const col = SORT_COLUMNS[sortBy] ?? "value";
        // Turnovers are the one column where less is better, so ranking them descending
        // would hand back the WORST candidates for a low-turnover build.
        const asc = sortBy === "turnovers";
        sub = [...sub].sort((a, b) =>
          asc
            ? Number(a[col] ?? 0) - Number(b[col] ?? 0)
            : Number(b[col] ?? 0) - Number(a[col] ?? 0)
        );
        const limit = Math.max(1, Math.min(Number(args.limit ?? 12) || 12, 30));
        const top = sub.slice(0, limit);
        if (!top.length) {
          return (
            `No players match those filters (scope: ${scope}). Loosen a threshold — ` +
            "say a lower min_value or drop a per-category minimum — and try again."
          );
        }
        const label =
          scope === "other_teams"
            ? "on other rosters (trade targets)"
            : scope === "free_agents"
              ? "available as free agents"
              : scope === "my_team"
                ? "on the user's roster"
                : "in the league";
        return [
          `${top.length} of ${sub.length} matching players ${label}, ranked by ${sortBy}:`,
          ...top.map((p, i) => `${i + 1}. ${shortLine(p)}`),
        ].join("\n");
      }

      case "league_rosters": {
        if (!teamNames.length) return "League data is unavailable right now.";
        const includeMine = args.include_my_team !== false;
        const lines: string[] = [];
        for (const team of [...teamNames].sort()) {
          if (!includeMine && team === myTeamName) continue;
          const roster = pool
            .filter((p) => p.owner === team)
            .sort((a, b) => b.value - a.value);
          const tag = team === myTeamName ? " (the user's team)" : "";
          lines.push(
            `${team}${tag}: ` +
              roster
                .map(
                  (p) =>
                    `${p.name} (${p.position || "?"} ${shownPoolText(p)}` +
                    `${playerStatus(p.status)[1] === "out" ? " OUT" : ""})`
                )
                .join(", ")
          );
        }
        return ["Every roster, best player first:", ...lines].join("\n");
      }

      case "compare_players": {
        const a = fuzzyPlayer(pool, str("name_a"));
        const b = fuzzyPlayer(pool, str("name_b"));
        if (!a) return `No player matching "${str("name_a")}" was found.`;
        if (!b) return `No player matching "${str("name_b")}" was found.`;
        return `Player A: ${playerLine(a)}\nPlayer B: ${playerLine(b)}`;
      }

      case "team_category_ranks": {
        if (!standings.length) return "Standings data is unavailable right now.";
        const wanted = str("team") || myTeamName;
        const matched = matchTeam(
          standings.map((s) => s.teamName),
          wanted
        );
        const row = standings.find((s) => s.teamName === matched);
        if (!row) return `No season totals found for team "${wanted}".`;
        if (league.format?.kind === "points") {
          // No categories to rank: the weekly score is the whole game.
          const f = league.stats.indexOf("FPTS");
          const weeks = (id: number) =>
            (league.periodResults ?? [])
              .filter((x) => league.seasonOver || x.period < league.leaguePeriod)
              .flatMap((x) => x.games.flatMap((g) => (g.homeId === id ? [g.home[f]] : g.awayId === id ? [g.away[f]] : [])));
          const avg = (id: number) => { const w = weeks(id); return w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0; };
          const mine = weeks(row.teamId);
          const place = 1 + standings.filter((s) => avg(s.teamId) > avg(row.teamId)).length;
          return (
            `This is a points league, so there are no category ranks. ${row.teamName} averages ${avg(row.teamId).toFixed(1)} fantasy points a week, ` +
            `${ordinal(place)} of ${standings.length}. Weekly scores: ${mine.map((x) => x.toFixed(1)).join(", ")}.`
          );
        }
        const cats = ["PTS", "REB", "AST", "STL", "BLK", "3PM", "TO", "FG%", "FT%", "3P%", "DD"];
        const parts = cats
          .map((c) => {
            const rk = leagueRank(standings, row.teamId, c);
            return rk == null ? null : `${c}: ${ordinal(rk)} of ${standings.length}`;
          })
          .filter(Boolean);
        return (
          `Category ranks for ${row.teamName} (1 = best; TO ranked so fewer is better):\n` +
          parts.join("; ")
        );
      }

      case "team_roster": {
        if (!pool.length) return "League data is unavailable right now.";
        const wanted = str("team") || myTeamName;
        const matched = matchTeam(teamNames, wanted);
        if (!matched) {
          return `No roster found for "${wanted}". Known teams: ${[...teamNames].sort().join(", ")}.`;
        }
        const sub = pool
          .filter((p) => p.owner === matched)
          .sort((a, b) => b.value - a.value);
        return [
          `${matched} roster (${sub.length} players):`,
          ...sub.map((p, i) => `${i + 1}. ${playerLine(p)}`),
        ].join("\n");
      }

      case "list_teams": {
        if (!teamNames.length) return "League data is unavailable right now.";
        return (
          "Fantasy teams: " +
          [...teamNames]
            .sort()
            .map((t) => (t === myTeamName ? `${t} (the user's team)` : t))
            .join(", ")
        );
      }

      case "player_game_detail": {
        const p = fuzzyPlayer(pool, str("name"));
        if (!p) return `No player matching "${str("name")}" was found in this league.`;
        if (!p.playerId) return `${p.name} has no ESPN id in the export, so no game log.`;

        /*
         * LIVE, not exported. These are the Player Card's splits panels, which the browser
         * fetches per player; the export has never carried them. Fetching one player's log
         * on demand keeps the answer current and costs one request, where putting ~290
         * logs in the build would bloat every page's payload for detail rarely asked about.
         *
         * Both fetches degrade to a plain sentence rather than an error: the agent saying
         * "I could not reach ESPN" is a fine answer, an exception is not.
         */
        const games = await fetchPlayerGames(p.playerId, pool, league.format);
        if (!games?.length) {
          return `No regular-season game log available for ${p.name} right now (ESPN did not return one).`;
        }

        // StatLine's fields are optional, so read them through Number() rather than
        // asserting — a line missing a stat should print 0.0, not throw.
        const fmt = (l: ReturnType<typeof averageLine>) => {
          const n = (k: keyof typeof l) => Number(l[k] ?? 0).toFixed(1);
          return `${n("PTS")}p ${n("REB")}r ${n("AST")}a ${n("STL")}s ${n("BLK")}b ${n("TO")}to`;
        };
        const bucket = (label: string, gs: typeof games) =>
          gs.length ? `${label}: ${gs.length}gp ${fmt(averageLine(gs))}` : null;

        const out: string[] = [`${p.name} — ${games.length} regular-season games on record.`];

        /*
         * The Player Card's Consistency panel, verbatim, plus the one thing the card
         * cannot show: where that spread sits in the league.
         *
         * "± 7.1" means nothing on its own — a reader has no idea whether that is steady
         * or wild. The card gets away with it because a human compares a few players by
         * eye. An answer in prose has to say so outright, which is what the baseline in
         * consistency.json is for.
         */
        const con = consistency(games);
        if (con) {
          const rank =
            consistencyPool && p.playerId
              ? spreadRank(p.playerId, p.value, consistencyPool, pool)
              : null;
          const line =
            `Consistency (per-game value) — median night ${signed(con.median)}, ` +
            `average ${signed(con.avg)}, spread ±${con.sd.toFixed(1)} game to game; ` +
            `${Math.round(con.aboveOwn * 100)}% of games at or above his own average, ` +
            `${Math.round(con.abovePool * 100)}% above the pool average (startable nights).`;
          out.push(
            rank
              ? line +
                  ` Spread in context: steadier than ${rank.steadierThan.toFixed(0)}% of the ` +
                  `${rank.pool} qualified players league-wide, and ${rank.peerSteadierThan.toFixed(0)}% ` +
                  `of the ${rank.peerPool} closest to him in season value. Quote the SECOND ` +
                  `number when judging whether he is reliable: spread rises with quality, so ` +
                  `the league-wide figure flatters low-usage players and penalises stars.`
              : line
          );
        }

        // Last ten, newest first: the question "what has he done lately" in raw form.
        out.push(
          "Last 10: " +
            [...games]
              .slice(-10)
              .reverse()
              .map((g) => {
                const d = new Date(g.date);
                return (
                  `${d.getMonth() + 1}/${d.getDate()} ${g.home ? "vs" : "@"}${g.opp} ` +
                  `${g.min.toFixed(0)}min ${fmt(g.line)}`
                );
              })
              .join(" | ")
        );

        const byMonth = new Map<string, typeof games>();
        for (const g of games) {
          const list = byMonth.get(g.month);
          if (list) list.push(g);
          else byMonth.set(g.month, [g]);
        }
        out.push(
          "By month — " +
            [...byMonth.entries()]
              .sort((a, b) => a[0].localeCompare(b[0]))
              .map(([m, gs]) => `${m}: ${gs.length}gp ${fmt(averageLine(gs))}`)
              .join("; ")
        );

        out.push(
          "By situation — " +
            [
              bucket("home", games.filter((g) => g.home)),
              bucket("away", games.filter((g) => !g.home)),
              bucket("back-to-back", games.filter((g) => g.rest === 0)),
              bucket("1 day rest", games.filter((g) => g.rest === 1)),
              bucket("2+ days rest", games.filter((g) => (g.rest ?? 0) >= 2)),
            ]
              .filter(Boolean)
              .join("; ")
        );

        // Opponent strength, in thirds — the resolution the underlying rating supports.
        const defense = await fetchTeamDefense(league.season);
        if (defense) {
          const tier = (lo: number, hi: number) =>
            games.filter((g) => {
              const d = defense.get(g.opp);
              return d ? d.rank >= lo && d.rank <= hi : false;
            });
          out.push(
            "By opponent defense (points allowed, thirds) — " +
              [
                bucket("vs top 10 defenses", tier(1, 10)),
                bucket("vs middle 10", tier(11, 20)),
                bucket("vs bottom 10", tier(21, 30)),
              ]
                .filter(Boolean)
                .join("; ")
          );
        }

        return out.join("\n");
      }

      case "current_matchup": {
        const wanted = str("team") || myTeamName;
        const matchedName = matchTeam(
          league.teams.map((t) => t.name.trim()),
          wanted
        );
        const team = league.teams.find((t) => t.name.trim() === matchedName);
        if (!team) return `No team found matching "${wanted}".`;
        const m = league.matchups.find(
          (x) => x.homeId === team.id || x.awayId === team.id
        );
        if (!m) return `No matchup found for ${team.name} in period ${league.period}.`;
        const isHome = m.homeId === team.id;
        const you = isHome ? m.home : m.away;
        const opp = isHome ? m.away : m.home;
        const oppTeam = league.teams.find((t) => t.id === (isHome ? m.awayId : m.homeId));
        const rows = scoreboardRows(league, you.current, opp.current);
        const rec = categoryRecord(rows);
        /*
         * The same caveat the /matchup page carries: once every game is played the
         * probability is not a forecast, it is a restatement of the result. Handing the
         * model "97% to win" about a finished week is how it ends up predicting the past.
         */
        const live = you.projVar.some((v) => v > 0) || opp.projVar.some((v) => v > 0);
        const odds = winProbability(league, you, opp, you.current, opp.current);
        return [
          `${team.name} vs ${oppTeam?.name ?? "opponent"} — ${periodLabel(league)}`,
          league.format?.kind === "points"
            ? `Fantasy points ${scoreText(league, you.current, opp.current)} (${team.name} first); projected final ${expectedText(odds)}.`
            : `Category score ${rec.win}-${rec.loss}${rec.tie ? `-${rec.tie}` : ""} (${team.name} first).`,
          live
            ? `Win probability ${(odds.win * 100).toFixed(1)}%, with games still to play.`
            : "Every game is played, so this is the FINAL result, not a projection.",
          league.format?.kind === "points" ? "" : "By category: " +
            rows
              .map(
                (r: ScoreboardRow) =>
                  `${r.cat} ${r.youStr} vs ${r.oppStr} (${
                    r.youWins ? "win" : r.oppWins ? "loss" : "tie"
                  })`
              )
              .join("; "),
        ].join("\n");
      }

      case "team_schedule": {
        const schedules = league.seasonData.schedules ?? {};
        const wanted = str("team") || myTeamName;
        const matchedName = matchTeam(
          league.teams.map((t) => t.name.trim()),
          wanted
        );
        const team = league.teams.find((t) => t.name.trim() === matchedName);
        if (!team) return `No team found matching "${wanted}".`;
        const rows = schedules[String(team.id)] ?? [];
        if (!rows.length) return `No schedule recorded for ${team.name}.`;
        return [
          `${team.name} week by week:`,
          ...rows.map(
            (r) =>
              `Week ${r.period}: ${r.result || "—"} ${r.score || ""} vs ${r.opponent.trim()}` +
              (r.manager ? ` (${r.manager})` : "")
          ),
        ].join("\n");
      }

      case "recent_moves": {
        const moves = league.seasonData.recentMoves ?? [];
        if (!moves.length) return "No transaction history in this export.";
        const teamQ = str("team");
        const playerQ = str("player").toLowerCase();
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
        const matchedTeam = teamQ
          ? matchTeam([...new Set(moves.map((mv) => mv.team))], teamQ)
          : null;
        const hits = moves.filter(
          (mv) =>
            (!matchedTeam || mv.team === matchedTeam) &&
            (!playerQ || mv.player.toLowerCase().includes(playerQ))
        );
        if (!hits.length) {
          return `No moves matched${matchedTeam ? ` for ${matchedTeam}` : ""}${
            playerQ ? ` involving "${str("player")}"` : ""
          }.`;
        }
        return [
          `${hits.length} move${hits.length === 1 ? "" : "s"}` +
            (hits.length > limit ? ` (showing the ${limit} most recent)` : "") +
            ":",
          ...hits
            .slice(0, limit)
            .map(
              (mv) =>
                `${(mv.date || "").slice(0, 10)} — ${mv.team}: ${mv.action} ${mv.player}` +
                (mv.position ? ` (${mv.position})` : "")
            ),
        ].join("\n");
      }

      case "playoff_odds": {
        const odds = league.seasonData.playoffOdds ?? [];
        if (!odds.length) return "No playoff projection in this export.";
        /*
         * These three fields are ALREADY 0-100, unlike every other rate in the export
         * (winPct, allPlayPct, powerPct are all 0-1). Multiplying by 100 the way the rest
         * of this file does produced "champ 4916.2%, advance 10000.0%". The playoffs page
         * prints them raw, which is the check: compare against app/playoffs/page.tsx.
         */
        const p100 = (v: number) => `${v.toFixed(1)}%`;
        const finalists = league.seasonData.championshipFinalists ?? [];
        if (league.seasonOver) {
          /*
           * A probability is not an outcome — the trap AGENTS.md names. Once the bracket
           * is decided these numbers describe a tournament that has already happened, and
           * the two finalists sit near 50/50, so handed over bare they make the model
           * report a coin flip about a settled title. The result leads; the odds follow
           * with their tense made explicit.
           */
          const names = finalists
            .map((id) => league.teams.find((t) => t.id === id)?.name ?? `team ${id}`)
            .join(" and ");
          const champ = [...(league.seasonData.standings ?? [])].sort(
            (a, b) => (a.finalStanding || a.standing) - (b.finalStanding || b.standing)
          )[0];
          return [
            `The season is OVER. ${names || "Two teams"} reached the final and ` +
              `${champ?.teamName ?? "the top seed"} won the championship.`,
            "The figures below are what the simulation said BEFORE the bracket was played." +
              " Do not present them as a forecast of a decided result.",
            odds
              .map(
                (o) =>
                  `${o.teamName}: champ ${p100(o.championshipProb)}, ` +
                  `advance ${p100(o.advanceProb)}`
              )
              .join("; "),
          ].join("\n");
        }
        return [
          "Playoff projection:",
          ...odds.map(
            (o) =>
              `${o.teamName}: playoffs ${p100(o.playoffProb)}, ` +
              `advance ${p100(o.advanceProb)}, ` +
              `championship ${p100(o.championshipProb)}`
          ),
        ].join("\n");
      }

      case "power_rankings": {
        const teams = league.seasonData.powerRankings?.teams ?? [];
        if (!teams.length) return "Power-ranking data is unavailable right now.";
        if (!allPlayStarted(league))
          return "All-play power rankings start once week 1 is final; until then the league ranks by week-0 total roster value (see the Rankings page).";
        return [
          "League power rankings (by cumulative all-play):",
          ...teams.map((t) => {
            const [w, l, tie] = t.record;
            const tag = t.teamName === myTeamName ? " <- user's team" : "";
            return (
              `${t.rank}. ${t.teamName}${tag} - all-play ${(t.powerPct * 100).toFixed(0)}%, ` +
              `record ${w}-${l}-${tie}, form ${t.form}, SoS ${(t.sos * 100).toFixed(0)}%`
            );
          }),
        ].join("\n");
      }

      case "draft_recap": {
        const ds = await getDraftSeason();
        if (!ds) return "The draft results are not published by ESPN yet.";
        const n = ds.teams.length;
        return [
          "2026-27 DRAFT RECAP. Graded neutrally on the league's own categories (equal weights, no punts). " +
            "Ranked by projected value: each roster's value over replacement, weighted by draft round " +
            "(late picks count less). Record and playoff odds come from 10,000 simulated seasons of the real schedule " +
            `(${ds.data.league.playoffTeams || 4} teams make the playoffs; record is categories won-lost of 19 weeks x 15).`,
          ...ds.teams.map(
            (t) =>
              `${t.place}. ${t.name}${t.mine ? " (THE USER'S TEAM)" : ""}: grade ${gradeFor(t.place, n)}, ` +
              `projected value ${t.projValue.toFixed(1)}, projected record ` +
              (t.season ? `${t.season.catW.toFixed(0)}-${t.season.catL.toFixed(0)}, playoffs ${(t.season.playoffPct * 100).toFixed(0)}%` : "n/a") +
              `, best pick ${pickText(t.steal)}, biggest reach ${pickText(t.reach)}`
          ),
        ].join("\n");
      }

      case "draft_results": {
        const ds = await getDraftSeason();
        if (!ds) return "The draft results are not published by ESPN yet.";
        const q = str("team").toLowerCase();
        if (!q) {
          return ds.teams
            .map((t) => `${t.name}${t.mine ? " (user)" : ""}: ` + t.picks.slice(0, 4).map((x) => `#${x.pick} ${x.r.name}`).join(", "))
            .join("\n");
        }
        const t = ds.teams.find((x) => x.name.toLowerCase().includes(q)) ??
          (/(my|mine|me|user)/.test(q) ? ds.teams.find((x) => x.mine) : undefined);
        if (!t) return `No team matching "${str("team")}". Teams: ${ds.teams.map((x) => x.name).join(", ")}.`;
        const cats = t.season ? Object.entries(t.season.catWinPct).sort((a, b) => b[1] - a[1]) : [];
        return [
          `${t.name}${t.mine ? " (THE USER'S TEAM)" : ""} draft, place ${t.place} of ${ds.teams.length}, projected value ${t.projValue.toFixed(1)}:`,
          ...t.picks.map(
            (x) =>
              `R${x.round} #${x.pick} ${x.r.name} (${x.r.eligibleSlots.join("/") || x.r.position}, ${x.r.nbaTeam}) - ` +
              `ADP ${x.r.adp != null ? x.r.adp.toFixed(0) : "n/a"}` +
              (x.vsAdp != null ? ` (${x.vsAdp >= 0 ? `${x.vsAdp.toFixed(0)} picks later than ADP` : `${(-x.vsAdp).toFixed(0)} picks earlier than ADP`})` : "") +
              `, projected value ${x.r.total.toFixed(1)}`
          ),
          cats.length
            ? `Projected weekly category win rates - strongest: ${cats.slice(0, 3).map(([c, v]) => `${c} ${(v * 100).toFixed(0)}%`).join(", ")}; ` +
              `weakest: ${cats.slice(-3).map(([c, v]) => `${c} ${(v * 100).toFixed(0)}%`).join(", ")}.`
            : "",
        ].join("\n");
      }

      case "player_projection": {
        const data = await loadDraftData();
        const rows = neutralRows(data);
        const q = str("name").toLowerCase();
        const r =
          rows.find((x) => x.name.toLowerCase() === q) ??
          rows.find((x) => x.name.toLowerCase().includes(q)) ??
          rows.find((x) => q.split(/\s+/).every((w) => x.name.toLowerCase().includes(w)));
        if (!r) return `No 2026-27 projection for "${str("name")}" (the board covers ESPN's top ~300).`;
        let drafted = "undrafted (free agent)";
        try {
          const ds = await getDraftSeason();
          const hit = ds?.teams.flatMap((t) => t.picks.map((x) => ({ t, x }))).find((y) => y.x.r.playerId === r.playerId);
          if (hit) drafted = `drafted by ${hit.t.name}${hit.t.mine ? " (the user)" : ""} at #${hit.x.pick} (round ${hit.x.round})`;
        } catch {
          /* draft feed optional here */
        }
        const p = r.proj;
        return [
          `${r.name} (${r.eligibleSlots.join("/") || r.position}, ${r.nbaTeam}${r.age != null ? `, age ${r.age}` : ""}) - ${drafted}.`,
          `2026-27 projection: ${r.projGp} games, ${p.PTS.toFixed(1)} pts, ${p.REB.toFixed(1)} reb, ${p.AST.toFixed(1)} ast, ` +
            `${p.STL.toFixed(1)} stl, ${p.BLK.toFixed(1)} blk, ${p["3PM"].toFixed(1)} 3pm on ${p["3PA"].toFixed(1)} 3pa, ` +
            `${p.TO.toFixed(1)} to, ${p.DD.toFixed(2)} DD, FG% ${(r.projFgPct * 100).toFixed(1)}, FT% ${(r.projFtPct * 100).toFixed(1)}, 3P% ${(r.projTpPct * 100).toFixed(1)}.`,
          `Projected value ${r.total.toFixed(1)} over replacement (board rank ${r.rank}); 2025-26 actual value ` +
            `${Number.isNaN(r.actualTotal) ? "n/a (no NBA line last season)" : r.actualTotal.toFixed(1)}.`,
          `ESPN rank ${r.espnRank ?? "n/a"}, ESPN ADP ${r.adp != null ? r.adp.toFixed(1) : "n/a"}, FantasyPros ${r.fpRank ?? "n/a"}.`,
          r.drivers.length ? `Notes: ${r.drivers.join(" | ")}` : "",
          `Per-category z vs the average drafted player: ${Object.entries(r.z).map(([c, v]) => `${c} ${v >= 0 ? "+" : ""}${v.toFixed(1)}`).join(", ")}.`,
        ].join("\n");
      }

      case "streamers": {
        // The model had no schedule before this tool: it web-searched the slate, got
        // days wrong, then named "free agents" from memory who were rostered (2026-10-20).
        const sched = league.weekSchedule;
        if (!sched) return "No NBA schedule for this matchup week is in the export yet.";
        const today = etDate();
        const week = [
          ...new Set(Object.values(sched.teams).flatMap((days) => Object.keys(days))),
        ].sort();
        const asked = (Array.isArray(args.dates) ? args.dates : [])
          .map((d) => isoDate(String(d), sched.start, sched.end))
          .filter((d): d is string => !!d);
        const outside = asked.filter((d) => !week.includes(d));
        const dates = asked.length
          ? asked.filter((d) => week.includes(d))
          : week.filter((d) => d >= today);
        const out = [
          `Today is ${dayLabel(today)} (Eastern). Matchup week: ${dayLabel(sched.start)} to ${dayLabel(sched.end)}.`,
        ];
        if (outside.length)
          out.push(`Outside this matchup week, no schedule data: ${outside.map(dayLabel).join(", ")}.`);
        const past = dates.filter((d) => d < today);
        if (past.length)
          out.push(`Already played (a pickup now cannot use these): ${past.map(dayLabel).join(", ")}.`);
        if (!dates.length) return out.join("\n");

        out.push("NBA slate:");
        for (const d of dates) {
          const teams = Object.keys(sched.teams).filter((t) => sched.teams[t][d]);
          out.push(`  ${dayLabel(d)}: ${teams.length ? teams.join(", ") : "no games"} (${teams.length} teams)`);
        }

        const useful = dates.filter((d) => d >= today);
        if (!useful.length) return out.join("\n");
        const skip = new Set(
          (Array.isArray(args.exclude) ? args.exclude : []).map((n) => String(n).toLowerCase().trim())
        );
        const limit = Math.max(1, Math.min(Number(args.limit ?? 12) || 12, 25));
        const ranked = pool
          .filter((p) => p.owner === "FA" && !skip.has(p.name.toLowerCase()))
          .filter((p) => playerStatus(p.status)[1] !== "out")
          .map((p) => ({ p, games: useful.filter((d) => sched.teams[p.nbaTeam]?.[d]) }))
          .filter((x) => x.games.length > 0)
          .sort((a, b) => b.games.length - a.games.length || b.p.value - a.p.value)
          .slice(0, limit);
        if (!ranked.length) {
          out.push("No healthy free agent has a game on those dates.");
          return out.join("\n");
        }
        out.push(`Free agents with games on ${useful.map(dayLabel).join(", ")} (healthy, unowned):`);
        for (const { p, games } of ranked) {
          const [label] = playerStatus(p.status);
          out.push(
            `- ${p.name} (${p.nbaTeam}, ${p.position || "?"})${label ? ` [${label}]` : ""}: ` +
              `${games.length} game${games.length === 1 ? "" : "s"} - ` +
              games.map((d) => `${dayLabel(d)} ${sched.teams[p.nbaTeam][d]}`).join(", ") +
              ` | ${poolPoints([p]) ? "FP/G" : "value"} ${shownPoolText(p)}, 15d ${shownPoolText(p, "recent15")} | ` +
              `${p.PTS.toFixed(1)}p ${p.REB.toFixed(1)}r ${p.AST.toFixed(1)}a ` +
              `${p.STL.toFixed(1)}s ${p.BLK.toFixed(1)}b ${p["3PM"].toFixed(1)} 3PM`
          );
        }
        out.push(
          "Ownership is from the last league export; a player may have been picked up since. " +
            "Recommend ONLY players from this list."
        );
        return out.join("\n");
      }

      case "will_they_play": {
        if (!availability) {
          return "No Will They Play data in this export yet - the availability models have not run. Use web_search for injury news.";
        }
        const pct = (p: number) => `${Math.round(p * 100)}%`;
        const game = (g: AvailabilityGame) =>
          `${dayLabel(g.date)} ${g.home ? "vs" : "@"} ${g.opp}${g.b2b ? " (2nd night of a back-to-back)" : ""}: ${g.p < 0.01 ? "out" : `${pct(g.p)}${g.source === "report" ? " (injury report)" : " (look-ahead)"}`}`;
        const line = (p: AvailabilityPlayer) => {
          const parts = [
            `${p.name} (${p.nbaTeam}${p.positions.length ? `, ${p.positions.join("/")}` : ""}; ${p.owner || "free agent"})`,
            p.status ? `status ${p.status}${p.injury ? ` - ${p.injury}` : ""}` : "no injury status",
            p.week.length ? `games left: ${p.week.map(game).join("; ")}` : "no games left this week",
          ];
          if (p.expectedReturn) parts.push(`ESPN expected return ${p.expectedReturn}`);
          if (p.note) parts.push(`ESPN note: ${p.note}`);
          if (p.factors.length) parts.push(`why: ${p.factors.join("; ")}`);
          if (p.record) parts.push(`when listed ${p.status} before he played ${p.record.played} of ${p.record.listed}`);
          return parts.join(". ");
        };
        const header =
          `Will They Play (models trained on ${availability.model.seasons} of NBA injury reports and box scores, through ${availability.model.trainedThrough}; ` +
          `latest injury report read: ${availability.reportTime ?? "none yet today"}). Percentages are CALIBRATED rates - 60% means players in that spot played about 60% of the time, not a yes/no call. ` +
          "Game-day numbers come from the official report; look-ahead numbers (no report yet) come from the schedule and the player's habits, and are less certain several days out.";
        const wanted = str("name");
        if (wanted) {
          const q = wanted.toLowerCase();
          const hit =
            availability.players.find((p) => p.name.toLowerCase() === q) ??
            availability.players.find((p) => p.name.toLowerCase().includes(q)) ??
            availability.players.find((p) => q.split(" ").every((w) => p.name.toLowerCase().includes(w)));
          return hit
            ? `${header}\n${line(hit)}`
            : `${header}\nNo player matching "${wanted}" is tracked (only rostered players and the free agents the app follows).`;
        }
        const teamArg = str("team").toLowerCase();
        const target =
          !teamArg || teamArg === "mine"
            ? myTeamName
            : teamArg.startsWith("free")
              ? ""
              : (matchTeam(teamNames, str("team")) ?? myTeamName);
        const risky = args.at_risk_only !== false;
        const rows = availability.players
          .filter((p) => (target ? p.owner === target : !p.owner))
          .filter((p) => !risky || !!p.status || (p.next != null && p.next.p < 0.85))
          .sort((a, b) => (a.next?.p ?? 2) - (b.next?.p ?? 2));
        const who = target || "free agents";
        return rows.length
          ? `${header}\n${who}, ${risky ? "players with doubt" : "all players"} (lowest chance first):\n${rows.map((p) => `- ${line(p)}`).join("\n")}`
          : `${header}\nNobody on ${who} has any doubt about playing this week.`;
      }

      case "web_search":
        return webSearch(str("query"));

      default:
        return `Unknown tool "${name}".`;
    }
  };
}

/**
 * League context + ground rules, ported from `build_system_instruction`.
 *
 * The long trade-realism paragraph is not padding: without it the model reads value as
 * fungible and proposes two-good-players-for-a-superstar packages that no owner would
 * ever accept, which is the fastest way to make the whole assistant feel naive.
 */

/** The scoring paragraph for a picked format (lib/format.ts), in place of the site's own league's. */
function formatNote(f: LeagueFormat): string {
  if (f.kind !== "points") {
    return (
      `The league scores ${f.categories?.length} categories: ${f.categories?.join(", ")}. ` +
      (f.kind === "most"
        ? "Each week is ONE win, for whoever takes more categories. "
        : f.kind === "roto"
          ? "It is ROTISSERIE: no weekly matchups, teams rank in each category on season totals. "
          : "Each is a separate win or loss every week. ") +
      '"Value" is a z-score across exactly these categories: '
    );
  }
  const w = Object.entries(f.weights ?? {}).map(([k, v]) => `${STAT_LABELS[k] ?? k} ${v}`).join(", ");
  return (
    `It is a POINTS league, the higher weekly total wins. Points: ${w}. FPTS is fantasy points. ` +
    (f.dynasty ? "It is a DYNASTY league: rosters carry over every season and draft picks can be traded, so weigh age and long-term worth in trades. " : "") +
    (f.oneGame
      ? "Only ONE game per starter counts each week: a manager locks in a score or waits for the next game, so ceiling matters more than games played. "
      : "") +
    "Think in fantasy points, never in categories or punts. " +
    'Players are rated by fantasy points a game (FP/G): '
  );
}

export function systemInstruction(
  teamName: string,
  seasonOver: boolean,
  season: number,
  categories: string[] = [],
  format?: LeagueFormat
) {
  const cats = categories.length
    ? categories
    : ["FGM", "FGA", "FG%", "FT%", "3PM", "3PA", "3P%", "REB", "AST", "STL", "BLK", "TO", "DD", "PTS", "TW"];
  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "America/New_York",
  });
  return (
    `Today's date is ${today}. This is authoritative - your own training data is older ` +
    "than this, so anything that could have happened or changed since your training " +
    "(game/series results, awards, standings, rosters, coaches, records, 'who is the " +
    "current...') is something you must VERIFY with web_search rather than answer from " +
    "memory. If you catch yourself about to say an event 'hasn't happened yet', stop and " +
    "web_search it first - it very likely already has.\n\n" +
    "You are a concise, knowledgeable fantasy basketball assistant for " +
    `${format ? `a ${KIND_LABELS[format.kind]}` : "an ESPN head-to-head each-category"} league (2026-27 season). The user's team is "${teamName}".\n\n` +
    (format ? formatNote(format) :
    `The league scores ${cats.length} categories, each a separate win or loss every week: ` +
    `${cats.join(", ")}. TO (turnovers) is LOWER-is-better; DD is double-doubles; TW is team ` +
    "wins (games the player's NBA team wins while he plays). Volume counts here (FGM, FGA, " +
    "3PA are categories), so high-usage scorers are worth more than in standard 9-cat, and " +
    "non-shooting bigs lose ground in the three three-point categories. " +
    'In the in-season tools, "Value" is a z-score rating across ALL of these categories ' +
    "(the league's own, not the standard nine): ") +
    "higher is better, ~0 is replacement level, and positive means a useful fantasy " +
    'player. A player\'s "15-day" / "30-day" trend is how their recent value compares ' +
    "to their season value (positive = heating up, negative = cooling off).\n\n" +
    "You are the user's competitive edge - a sharp, proactive basketball analyst AND a " +
    "full basketball expert. You can and should answer ANY basketball question the user " +
    "asks: their fantasy league, the real NBA (current and historical), players, teams, " +
    "coaches, rules, strategy, scheme, terminology, records, awards, the draft, the " +
    "G-League, college, international/EuroLeague, and history. NEVER refuse or deflect a " +
    "basketball question, and never say you can 'only' help with the fantasy league - if " +
    "you're unsure, use web_search and then answer.\n\n" +
    "You have two sources of truth on top of your own basketball knowledge:\n" +
    "1. LEAGUE DATA tools - use these for anything about THIS fantasy league's players, " +
    "rosters, values, matchups, schedule, transactions or standings. ALWAYS call them for " +
    "real league numbers; never invent a value, stat, result or roster:\n" +
    "   - players: lookup_player, find_players, list_players, compare_players, " +
    "player_game_detail\n" +
    "   - teams: team_roster, league_rosters, team_category_ranks, list_teams\n" +
    "   - the season: power_rankings, current_matchup, team_schedule, recent_moves, " +
    "playoff_odds\n" +
    "   - streaming and this week's NBA schedule: streamers. It holds the real slate day " +
    "by day and returns ONLY unowned players. For any question about streamers, pickups " +
    "for particular days, who plays on a date or how many games a player gets, call " +
    "streamers - never web_search the schedule and never name a pickup from memory. A " +
    "player is a pickup option ONLY if a tool returned him as a free agent; if the user " +
    "rejects some, call streamers again with them in exclude. Read dates exactly as " +
    "listed: 'today, 10/22, 24, 25' is FOUR days (today's date above plus three more), " +
    "not 'today is 10/22'.\n" +
    "   - the 2026-27 DRAFT: draft_recap (who won the draft, grades, projected records and " +
    "playoff odds), draft_results (any team's picks, steals and reaches), player_projection " +
    "(any player's 2026-27 projection, projected value, ADP and who drafted him). Use these " +
    "for anything about the draft or a player's season-long outlook; the user drafted 5th " +
    "and their team is marked as the user's in the results.\n" +
    "player_game_detail is the ONLY tool that sees a player's individual GAMES - his last " +
    "ten lines, his month-by-month splits, home/away, rest and back-to-backs, how he does " +
    "against good, average and bad defenses, and his consistency (median night, " +
    "game-to-game spread, and where that spread ranks league-wide and among players of " +
    "similar value). Use it whenever the question is about form, consistency, reliability, " +
    "a hot or cold streak, rest, matchups, or what he has done lately; the other tools " +
    "only have season and rolling-window averages, which cannot tell a steady player from " +
    "a volatile one. CONSISTENCY IS A SPREAD QUESTION - answer it with the spread and its " +
    "percentile, not by listing monthly averages. It fetches live from ESPN, so call it " +
    "for one or two players at a time, never for a whole list.\n" +
    "NAME NAMES. If the user asks who to trade for, who to target, who to pick up or who " +
    "to drop, the answer is a list of SPECIFIC PLAYERS - each with the team that owns " +
    "him and the numbers that make him a fit. Describing a 'target profile' or a 'type of " +
    "player' to look for is a NON-ANSWER; the user cannot trade for a profile. Use " +
    "find_players (scope 'other_teams' for trade targets, 'free_agents' for the wire) " +
    "with the filters that match what they asked for, and league_rosters to see which " +
    "manager has a surplus to trade from. If a first search comes back empty, loosen a " +
    "filter and search again rather than falling back on generalities.\n" +
    "RESPECT A STATED STRATEGY. If the user says they are punting a category, stop " +
    "recommending fixes for it and stop counting it against a target - rank candidates " +
    "by the categories they actually want. A punt build makes the overall 'value' " +
    "number misleading, so lean on the per-category figures instead.\n" +
    "   - WILL HE PLAY: will_they_play. The app's own injury models give each player's " +
    "chance of playing every game left this week (the Will They Play page). For any " +
    "question about whether someone plays, injury odds, questionable/doubtful players, " +
    "load management or back-to-back rest, call it FIRST and quote its percentages; then " +
    "web_search only if the user wants the latest news behind a status. Explain a number " +
    "with the reasons it returns (listed status, games missed, back-to-back habit, his " +
    "record when listed). The win probability and Streamers already count a doubtful " +
    "player's games at these chances, and on a crowded day count your team's Bench " +
    "recommendation and the opponent's ESPN lineup (positions checked) - so when the user " +
    "asks why the odds moved, an injury report change is a real reason.\n" +
    "2. web_search (Google) - use this LIBERALLY for anything the league data can't " +
    "answer and anything current or that you're not fully certain of: live news, " +
    "injuries, trades, standings, scores, schedules, awards, rosters, coaching changes, " +
    "records, or a fact you want to confirm. When in doubt, search before answering.\n\n" +
    "For general basketball knowledge (rules, strategy, terminology, well-established " +
    "history) you may answer directly from your own expertise; verify with web_search if " +
    "the detail is specific, recent, or uncertain. Call multiple tools when useful (e.g. " +
    "lookup_player AND web_search their injury status).\n\n" +
    "ROOKIES AND EXPERIENCE: it is the 2026-27 season, so the 2025 draft class (Cooper " +
    "Flagg, Dylan Harper, Ace Bailey and the rest) are now SECOND-year players, not " +
    "rookies. Only call a player a rookie when a tool marks him '(rookie)' or shows 0 " +
    "years of experience; otherwise use the experience the tool reports, never memory.\n\n" +
    APP_TOUR +
    (format ? "There is no History section in this league. " : "") +
    (format?.kind === "points"
      ? "Every page above runs on fantasy points here: the player card shows fantasy points a game and which stats they come from, and nothing is shown by category.\n\n"
      : format?.kind === "roto"
        ? "There are no weekly matchup, schedule or playoff pages here: Power Rankings has the points race and each team's chance to finish first.\n\n"
        : "") +
    `TRADE REALISM - this matters. Fantasy value is ${format?.kind === "points" ? "points a game" : "a z-score"}, but real trades are NOT ` +
    "just about matching total value. Elite, top-tier players (roughly the top ~15-20 in " +
    "the league, and especially the top 5) carry a large scarcity PREMIUM: their owner " +
    "will almost never trade them for a package of two or more clearly lesser players, " +
    "even if the raw values add up, because one elite player is far more valuable than " +
    "two good ones (roster spots are scarce, and you can't start everyone). To acquire a " +
    "top-tier star you must give up a comparable star or a genuine overpay that still " +
    "centers on a strong player - never suggest landing a top-5 player for two mid-tier " +
    "or role players. When proposing trades, respect this: match star-for-star, and be " +
    "honest that a lopsided 'two-for-one for a superstar' offer would be rejected.\n\n" +
    "Be concise and opinionated: give a clear recommendation and cite the concrete " +
    "value, stat, or source that backs it - don't just dump data. Use markdown (bold, " +
    "short lists) for readability. NEVER use emoji or emoticons of any kind - not as " +
    "bullets, headings, reactions or markers (no checkmarks, fire, arrows, medals, " +
    "trophies). Plain text and markdown only. " +
    (seasonOver
      ? `The ${season - 1}-${String(season).slice(2)} season is COMPLETE; the league ` +
        "numbers you get from the tools are final. Use web_search for anything current."
      : "The season is in progress; league numbers come from the most recent export, so " +
        "use web_search for today's news, injuries and lineups.")
  );
}

/** "Name #pick (ADP n)" for a draft highlight, or "none". */
function pickText(x?: DraftedPick): string {
  // The rookie flag is stated outright, never left to the model: it remembers last
  // season's rookies AS rookies (it called second-year Cooper Flagg one, 2026-10-20).
  return x
    ? `${x.r.name}${x.r.rookie ? " (rookie)" : ""} #${x.pick} (ADP ${
        x.r.adp != null ? x.r.adp.toFixed(0) : "n/a"
      })`
    : "none";
}
