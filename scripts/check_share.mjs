/**
 * Checks what shared links and search engines get from a running site (lib/share.ts):
 *
 *   npm run build && npx next start
 *   npm run check:share                       # or: npm run check:share -- https://...
 *
 * - every page has its own title, summary and a 1200x630 picture
 * - no title or summary names a team or the league
 * - the owner's pages keep the general card and stay out of search
 * - when SEARCH_OPEN is on, no listed page prints a team name. This fails while the site opens
 *   on the owner's league, which is the reason to leave SEARCH_OPEN off until it doesn't.
 */
import { readFile } from "node:fs/promises";

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const league = JSON.parse(await readFile(new URL("../public/data/league.json", import.meta.url), "utf8"));
const source = await readFile(new URL("../lib/share.ts", import.meta.url), "utf8");

const names = [league.leagueName, ...league.teams.map((t) => t.name)].filter(Boolean);
const pages = [...source.matchAll(/^ {2}"(\/[^"]*)": \{ title/gm)].map((m) => m[1]);
const players = league.seasonData.playerPool;
// The first, a middle one and one with no games this season.
const picked = [players[0], players[100], players.find((p) => p.statSource === "last")].filter(Boolean);
const playerPaths = picked.map((p) => `/player?name=${encodeURIComponent(p.name)}`);
const owners = ["/agent", "/draft", "/draft-recap", "/history", "/history/players", "/history/head-to-head", "/history/managers", "/history/matchups"];

const problems = [];
const say = (where, what) => problems.push(`${where}: ${what}`);
const plain = (s) =>
  s.replace(/&#x27;|&#39;|\\u0027/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
// Link-preview bots get the whole head before the page, as they would live.
const get = (path) => fetch(base + path, { headers: { "user-agent": "Twitterbot/1.0" }, redirect: "manual" });

/** The head tags of a page. */
async function read(path) {
  const res = await get(path);
  const html = plain(await res.text());
  if (res.status !== 200) say(path, `answered ${res.status}`);
  const head = html.slice(0, html.indexOf("</head>"));
  const tag = (key) => head.match(new RegExp(`<meta (?:name|property)="${key}" content="([^]*?)"/?>`))?.[1] ?? "";
  return {
    html,
    title: head.match(/<title>([^<]*)/)?.[1] ?? "",
    description: tag("description"),
    ogTitle: tag("og:title"),
    image: tag("og:image"),
    twitterImage: tag("twitter:image"),
    robots: tag("robots"),
    canonical: head.match(/<link rel="canonical" href="([^"]*)/)?.[1] ?? "",
  };
}

async function picture(path, url) {
  const { pathname, search } = new URL(url);
  const res = await get(pathname + search);
  const b = Buffer.from(await res.arrayBuffer());
  const size = b.length > 24 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : "empty";
  if (res.status !== 200 || size !== "1200x630") say(path, `picture ${pathname} is ${res.status}, ${size}`);
}

const sitemap = plain(await (await get("/sitemap.xml")).text());
const listed = [...sitemap.matchAll(/<loc>([^<]*)/g)].map((m) => m[1].replace(/^https?:\/\/[^/]+/, ""));
const robotsTxt = await (await get("/robots.txt")).text();
if (/^Disallow: \/$/m.test(robotsTxt)) say("/robots.txt", "blocks every page, so link previews break and noindex is never read");

const titles = new Map();
await Promise.all([...pages, ...playerPaths].map(async (path) => {
  const t = await read(path);
  for (const [k, v] of Object.entries(t)) if (k !== "robots" && !v) say(path, `no ${k}`);
  if (titles.has(t.ogTitle)) say(path, `same title as ${titles.get(t.ogTitle)}`);
  titles.set(t.ogTitle, path);
  if (t.image !== t.twitterImage) say(path, "X gets a different picture");
  for (const n of names) {
    if (`${t.title} ${t.description} ${t.ogTitle} ${t.image}`.includes(n)) say(path, `names ${n}`);
  }
  if (t.image) await picture(path, t.image);
  const open = listed.includes(path) || listed.includes(path.replace(/%20/g, "+"));
  if (/noindex/.test(t.robots) === open) say(path, `sitemap and robots tag disagree (${t.robots || "no tag"})`);
  if (open) {
    const shown = names.filter((n) => t.html.includes(n));
    if (shown.length) say(path, `open to search but prints ${shown.join(", ")}`);
  }
}));
await Promise.all(owners.map(async (path) => {
  const t = await read(path);
  if (!/noindex/.test(t.robots)) say(path, "can be indexed");
  if (listed.some((l) => l === path)) say(path, "is in the sitemap");
  if (new URL(t.image).pathname !== "/og.png") say(path, "has a picture of its own");
}));
const missing = await get("/share-card/player/0");
if (missing.status !== 404) say("/share-card/player/0", `answered ${missing.status}, not 404`);

console.log(`${pages.length} pages, ${playerPaths.length} players, ${owners.length} owner pages; ${listed.length} addresses in the sitemap`);
for (const p of problems) console.log(`  ${p}`);
console.log(problems.length ? `${problems.length} problems` : "ok");
process.exitCode = problems.length ? 1 : 0;
