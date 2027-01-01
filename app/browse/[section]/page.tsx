import { hiddenPages } from "@/lib/format";
import { notFound } from "next/navigation";
import SectionIndex, { type IndexStat } from "@/components/SectionIndex";
import { careerPlayers, careerTotals, headToHead, managerTable } from "@/lib/career";
import { allPlayStarted, firstWeekFinal, nameHasSeason } from "@/lib/league";
import { loadCareer, loadLeague, myTeam } from "@/lib/loadLeague";
import { INDEXED_SECTIONS, navFor, type SectionKey } from "@/lib/nav";
import { isOwner } from "@/lib/owner";
import { OWNER_PAGES } from "@/lib/ownerCookie";

/**
 * A section's index — the screen Season / Tools / More open on a phone. (This Week had
 * one too until 2026-10-21; it is now a single scrolling page, see INDEXED_SECTIONS.)
 *
 * One route for all three, because they differ only in their page list and their figures;
 * three near-identical files would drift. Home and Agent have no index (see
 * INDEXED_SECTIONS in lib/nav.ts), so `/browse/home` 404s rather than rendering an index
 * of one item.
 *
 * PURE SERVER COMPONENT. It hands `SectionIndex` strings that are already formatted, so
 * none of the league object reaches the client payload — the reason every figure here is
 * computed rather than passed down. See the trimLeague note in lib/loadLeague.ts.
 *
 * The figures are the point of the whole pattern: a row that says "Rankings · #1 of 10"
 * has answered the question most visits were going to ask. Where a page needs an input
 * before it can say anything (Compare, Trade, Player Card), the figure is deliberately
 * ABSENT rather than filled with something true but pointless like the pool size.
 */

export function generateStaticParams() {
  return INDEXED_SECTIONS.map((section) => ({ section }));
}

export default async function Page({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!(INDEXED_SECTIONS as readonly string[]).includes(section)) notFound();
  const key = section as SectionKey;

  const league = await loadLeague();
  const me = await myTeam(league);
  const { sections } = navFor(league.seasonOver, [...hiddenPages(league.format), ...((await isOwner()) ? [] : OWNER_PAGES)]);
  const s = sections.find((x) => x.key === key);
  if (!s) notFound();

  const stats =
    key === "season"
      ? seasonStats(league, me.id)
      : key === "more"
        ? await moreStats()
        : toolStats(league);

  return (
    <SectionIndex
      title={s.label}
      caption={captionFor(key, league)}
      pages={league.format?.kind === "points" ? s.pages.map((p) => ({ ...p, blurb: inPoints(p.blurb) })) : s.pages}
      stats={stats}
    />
  );
}

/** The index blurbs, for a league with no categories. */
const inPoints = (b?: string) =>
  b
    ?.replace("Category totals", "Fantasy points")
    .replace("Category leaders", "Team leaders")
    .replace("category ranks", "stat ranks")
    .replace("each category", "each stat");

type League = Awaited<ReturnType<typeof loadLeague>>;
type Stats = Record<string, IndexStat | undefined>;

/**
 * League and season on every index, so the headers read the same way. Tools used to show
 * a pool count there, which was a fact about the data rather than a heading, and made one
 * header look unlike its siblings.
 */
function captionFor(key: SectionKey, league: League): string {
  const name = league.leagueName?.trim() || "Your league";
  const year = `${league.season - 1}–${String(league.season).slice(2)}`;
  // "More" spans every league you have played in, so the current one's name would be
  // wrong on five of its seven rows.
  if (key === "more") return "Agent, settings and your career history";
  return nameHasSeason(name, league.season) ? name : `${name} · ${year}`;
}

/* -------------------------------------------------------------------------- */
/* Season                                                                      */
/* -------------------------------------------------------------------------- */

function seasonStats(league: League, teamId: number): Stats {
  const sd = league.seasonData;
  const out: Stats = {};

  const mine = sd.standings?.find((t) => t.teamId === teamId);
  if (mine) {
    // No place until week 1 is final: before it, the "standing" is ESPN's tiebreak order.
    if (firstWeekFinal(league)) {
      const place = mine.finalStanding || mine.standing;
      out["/season"] = { value: ordinal(place), tone: place === 1 ? "good" : "plain", note: `of ${sd.standings?.length ?? 0}` };
    }
    out["/schedule"] = {
      value: `${mine.wins}–${mine.losses}${mine.ties ? `–${mine.ties}` : ""}`,
      note: league.format && league.format.kind !== "each" ? "record" : "category record",
    };
  }

  const pool = sd.playerPool ?? [];
  if (pool.length) out["/season-stats"] = { value: String(pool.length), note: "players" };
  if (league.teams.length) out["/league-stats"] = { value: String(league.teams.length), note: "teams" };

  // No all-play rank until week 1 is final (see allPlayStarted).
  const rank = allPlayStarted(league)
    ? sd.powerRankings?.teams.find((t) => t.teamId === teamId)
    : undefined;
  if (rank) {
    out["/rankings"] = {
      value: `#${rank.rank}`,
      tone: rank.rank === 1 ? "good" : "plain",
      // The movement is the interesting half of a rank, and the row has space for it.
      note: rank.delta === 0 ? "no change" : `${rank.delta > 0 ? "+" : ""}${rank.delta} this week`,
    };
  }

  /*
   * Counted by MATCHING A TEAM, not by excluding the free-agent marker.
   *
   * PoolPlayer documents that marker as `""` or `"Waivers"`; this league's export writes
   * `"FA"`, so a denylist counted all 289 pool players as rostered and the row read "289
   * rostered" under ten teams of thirteen. Same shape as the `acquisitionType` trap in
   * AGENTS.md — an unrecognised code has to fail visibly, not pass through. An allowlist
   * of the team names in this very export cannot go wrong when ESPN invents a new one.
   */
  const teamNames = new Set(league.teams.map((t) => t.name.trim()));
  const rostered = pool.filter((p) => teamNames.has(p.owner?.trim() ?? "")).length;
  if (rostered) out["/league-rosters"] = { value: String(rostered), note: "rostered" };

  const moves = sd.recentMoves ?? [];
  if (moves.length) out["/recent-moves"] = { value: String(moves.length), note: "this season" };

  return out;
}

/* -------------------------------------------------------------------------- */
/* More                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Agent and Settings carry no figure — neither is a page you open to read a number.
 *
 * The History rows do, and they read their own file, which is built by a separate script
 * and may not exist. Every row is written from a successful read or not at all: a missing
 * career.json leaves them blank rather than printing zeros, which would read as "you have
 * never played" instead of "this has not been generated".
 */
async function moreStats(): Promise<Stats> {
  const career = (await isOwner()) ? await loadCareer() : null;
  if (!career) return {};
  const totals = careerTotals(career);
  return {
    "/history": {
      value: String(totals.seasons),
      note: totals.titles ? `${totals.titles} title${totals.titles > 1 ? "s" : ""}` : "seasons",
    },
    "/history/players": { value: String(careerPlayers(career).length), note: "players" },
    "/history/head-to-head": { value: String(headToHead(career).length), note: "opponents" },
    "/history/managers": { value: String(managerTable(career).length), note: "managers" },
    "/history/matchups": {
      value: String(career.seasons.reduce((a, s) => a + (s.matchups?.length ?? 0), 0)),
      note: "weeks played",
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Tools                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Tools is mostly figure-free ON PURPOSE. Six of these eight take a player, a trade or a
 * lineup before they have a number, and filling the column with the same pool size six
 * times would make the one row that does carry a real figure invisible.
 */
function toolStats(league: League): Stats {
  const out: Stats = {};
  /*
   * Player Value's pool size used to sit here. It was the only figure in the section, so
   * instead of reading as a preview it read as a stray number against five otherwise
   * clean rows — and "289 rated" is a fact about the dataset, not an answer to anything
   * you opened the page to ask. Tools is figure-free.
   */
  const odds = league.seasonData.playoffOdds ?? [];
  const alive = odds.filter((o) => o.championshipProb > 0).length;
  if (alive) out["/playoffs"] = { value: String(alive), note: "still alive" };
  return out;
}

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
