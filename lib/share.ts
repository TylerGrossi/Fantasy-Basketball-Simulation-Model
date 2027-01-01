import type { Metadata } from "next";
import { loadHome } from "./loadLeague";
import type { PoolPlayer } from "./league";
import { seasonLabel, thisSeasonOnly } from "./playerPool";

/**
 * What each page is called in the browser tab, in a shared link and in search results, from
 * one list (2027-01-01, after Puck Engine's share previews).
 *
 * Words here go to strangers, so they never name a team, a manager or the league. The owner's
 * own pages (Agent, Draft, History) are left out on purpose: a link to one shows the site's
 * general card, and search engines are told to skip it, which is the root layout's default.
 * `npm run check:share` checks all of this against a running site.
 */

const https = (host?: string) => (host ? `https://${host}` : undefined);

/** The live site's address. Canonical links always use it, even on a preview. */
export const SITE_ORIGIN = https(process.env.VERCEL_PROJECT_PRODUCTION_URL) ?? "http://localhost:3000";

/** This deployment's own address, so a branch preview shows its own pictures. */
export const DEPLOY_ORIGIN =
  process.env.VERCEL_ENV === "production" ? SITE_ORIGIN : (https(process.env.VERCEL_URL) ?? SITE_ORIGIN);

/**
 * Search engines skip the whole site until SEARCH_OPEN=1 is set in Vercel. Every page opens on
 * the owner's league, and a search result quotes the page itself, team names included, so set
 * it once visitors start on a league of their own. Previews are never listed.
 */
const SEARCH_OPEN =
  process.env.SEARCH_OPEN === "1" && (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === "production");

export const NOT_IN_SEARCH = { index: false, follow: false } as const;

interface SharePage {
  title: string;
  description: string;
  /** False for a page with nothing to find in a search. */
  search?: false;
}

export const SITE_TITLE = "FBBSim: Fantasy Basketball Simulator";
export const SITE_DESCRIPTION =
  "Fantasy basketball win odds, streamers, trades and player values, simulated from live stats.";

export const SHARE_PAGES: Record<string, SharePage> = {
  "/": { title: SITE_TITLE, description: SITE_DESCRIPTION },
  "/scoreboard": { title: "Current Matchup", description: "Live win probability for this week's matchup, with streamers, a week planner and who to start." },
  "/gametime": { title: "Game Time", description: "Tonight's NBA games live, and what each one does to your matchup." },
  "/player": { title: "Player Cards", description: "Value, percentiles, recent form and game logs for every fantasy basketball player." },
  "/player-value": { title: "Player Value Rankings", description: "Every fantasy basketball player ranked by value, over the season, the last 30 days and the last 15." },
  "/will-they-play": { title: "Will They Play", description: "Each NBA player's chance of playing, game by game." },
  "/trade": { title: "Trade Simulator", description: "See what a trade does to your team before you make it." },
  "/compare": { title: "Compare Players", description: "Two fantasy basketball players side by side." },
  "/cheat-sheets": { title: "Cheat Sheets", description: "Fantasy basketball players ranked at every position." },
  "/lineup": { title: "Lineup", description: "Who to start, and what each swap costs." },
  "/playoffs": { title: "Playoff Odds", description: "Playoff and title odds from thousands of simulated seasons." },
  "/league": { title: "League Home", description: "Standings, this week's scores, recent moves and risers." },
  "/schedule": { title: "Schedule", description: "Every week's result, and win odds for the weeks ahead." },
  "/recap": { title: "Weekly Recap", description: "The week's scores, upsets, luck and top players." },
  "/season": { title: "Season Summary", description: "Standings, the champion and schedule luck." },
  "/season-stats": { title: "Season Stats", description: "What each player has added this season." },
  "/league-stats": { title: "League Stats", description: "Every team's totals and where they rank." },
  "/rankings": { title: "Power Rankings", description: "Which fantasy teams are strongest, and who is rising." },
  "/league-rosters": { title: "League Rosters", description: "Every team's roster and its value." },
  "/team": { title: "Team Card", description: "A fantasy team's record, lineup and ranks." },
  "/recent-moves": { title: "Recent Moves", description: "Adds, drops and trades, newest first." },
  "/settings": { title: "Settings", description: "Pick your league, team and scoring.", search: false },
};

/** The picture's address. Apps keep a picture they have seen, so the day is in a player's. */
const cardUrl = (kind: "page" | "player", id: string, day?: string) =>
  `${DEPLOY_ORIGIN}/share-card/${kind}/${id}${day ? `?v=${day}` : ""}`;

/** A page's picture name: "/player-value" is "player-value". */
export const pageId = (path: string) => path.slice(1);

function tags(title: string, description: string, path: string, image: string, search: boolean): Metadata {
  const images = [{ url: image, width: 1200, height: 630, alt: title }];
  return {
    title: path === "/" ? "FBBSim" : `${title} · FBBSim`,
    description,
    alternates: { canonical: SITE_ORIGIN + path },
    robots: search && SEARCH_OPEN ? { index: true, follow: true } : NOT_IN_SEARCH,
    openGraph: { type: "website", siteName: "FBBSim", title, description, url: SITE_ORIGIN + path, images },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

/** A page's head tags: `export const metadata = pageMeta("/trade")`. */
export function pageMeta(path: string): Metadata {
  const page = SHARE_PAGES[path];
  // The front page keeps the logo picture made from the brand artwork.
  const image = path === "/" ? `${DEPLOY_ORIGIN}/og.png` : cardUrl("page", pageId(path));
  return tags(page.title, page.description, path, image, page.search !== false);
}

export interface PlayerShare {
  name: string;
  /** "C, DEN" */
  who: string;
  description: string;
  /** [label, value]; empty before the first game of the season. */
  tiles: Array<[string, string]>;
}

const playerPath = (name: string) => `/player?name=${encodeURIComponent(name)}`;

/** One player in a line and a few numbers. Never the fantasy team: that is somebody's league. */
function playerShare(p: PoolPlayer, pool: PoolPlayer[], season: number): PlayerShare {
  const who = [p.position, p.nbaTeam].filter(Boolean).join(", ");
  const now = thisSeasonOnly(p);
  const played = (now.statSource ?? "current") === "current" && (now.gp ?? 0) > 0;
  const per = (k: "PTS" | "REB" | "AST") => Number(now[k] ?? 0).toFixed(1);
  const rank = pool.filter((x) => x.value > p.value).length + 1;
  return {
    name: p.name,
    who: played ? `${who} · ${seasonLabel(season)}` : who,
    description: played
      ? `${p.name} (${who}) is averaging ${per("PTS")} points, ${per("REB")} rebounds and ${per("AST")} assists. Value, form and game log.`
      : `${p.name} (${who}): fantasy basketball value, percentiles and game log.`,
    tiles: played
      ? [["Points", per("PTS")], ["Rebounds", per("REB")], ["Assists", per("AST")], ["Value rank", `#${rank}`]]
      : [],
  };
}

/** The player behind a picture's address, or null. */
export async function playerShareById(id: string): Promise<PlayerShare | null> {
  const league = await loadHome();
  const pool = league.seasonData.playerPool ?? [];
  const p = pool.find((x) => String(x.playerId) === id);
  return p ? playerShare(p, pool, league.season) : null;
}

/** /player's head tags: the named player's own, or the page's when the name isn't one. */
export async function playerMeta(name: string | undefined): Promise<Metadata> {
  const league = await loadHome();
  const pool = league.seasonData.playerPool ?? [];
  const p = name ? pool.find((x) => x.name === name.trim()) : undefined;
  if (!p) return pageMeta("/player");
  const image =
    p.playerId == null ? cardUrl("page", "player") : cardUrl("player", String(p.playerId), league.generatedAt.slice(0, 10));
  return tags(p.name, playerShare(p, pool, league.season).description, playerPath(p.name), image, true);
}

/** Every address search engines may list. Empty until SEARCH_OPEN. */
export async function searchPaths(): Promise<string[]> {
  if (!SEARCH_OPEN) return [];
  const pool = (await loadHome()).seasonData.playerPool ?? [];
  return [
    ...Object.keys(SHARE_PAGES).filter((path) => SHARE_PAGES[path].search !== false),
    ...pool.map((p) => playerPath(p.name)),
  ];
}
