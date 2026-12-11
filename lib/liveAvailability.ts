/**
 * WILL THEY PLAY, LIVE BETWEEN EXPORTS (owner, 2026-12-11: "everything should be as live as
 * possible").
 *
 * The models run in the 2-hourly export and learn a game's outcome only from the box
 * scores that export pulls. Until then a player who missed his last game keeps reading
 * low: Jaden McDaniels was 59% for Saturday on Friday morning, from a Wednesday miss,
 * though he had played Thursday. The export now writes, per player, the rest of his
 * chances both ways after his NEXT game (scripts/injury/score.py `next_game_branches`:
 * played = streak 0, missed = streak + 1; same chain, same model). Here, on every server
 * render, that game's NBA box score is read once it is final and the matching branch
 * replaces his week and future weeks. Nothing is estimated in TypeScript.
 *
 * Played = in the box score without "did not play"; missed = DNP, or absent from his
 * team's final box score (inactive). Matched by ESPN athlete id (the fantasy pool's
 * playerId is the same id), by name when the pool has no id. Only the next game is
 * resolved: two games behind means the export has failed, and the page then shows the
 * export as it is.
 *
 * Fails soft: no network, a slow ESPN (ABORT_MS) or a malformed reply leaves the export's
 * numbers. Final box scores never change, so each is fetched once per server process.
 */

import { etDate, dayLabel } from "./dates";
import { SITE_TO_FANTASY } from "./gameday";
import type { AvailabilityData, AvailabilityGame, AvailabilityPlayer } from "./availability";

/** One side of `branches`: [date, chance] for his remaining week and future weeks. */
interface Branch {
  week: Array<[string, number]>;
  ahead: Array<[string, number]>;
}
export interface NextGameBranches {
  /** ISO date of the game the branches split on. */
  date: string;
  played?: Branch;
  missed?: Branch;
}

const SITE = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const ABORT_MS = 2500;

/** A final game's box score: fantasy team abbreviations and who played / sat. */
interface FinalBox {
  teams: string[];
  played: Set<string>; // athlete ids and normalised names
  dnp: Set<string>;
}

const finals = new Map<string, Promise<FinalBox | null>>(); // event id -> box (final only)
const boards = new Map<string, { at: number; value: Promise<BoardGame[] | null> }>();
const BOARD_TTL = 60_000;

interface BoardGame {
  id: string;
  final: boolean;
  teams: string[];
}

export const normName = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
    .replace(/[^a-z]/g, "");

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(ABORT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function scoreboard(date: string): Promise<BoardGame[] | null> {
  const hit = boards.get(date);
  if (hit && Date.now() - hit.at < BOARD_TTL) return hit.value;
  const value = getJson(`${SITE}/scoreboard?dates=${date.replaceAll("-", "")}`)
    .then((d) =>
      (d?.events ?? []).map((e: any) => {
        const c = e?.competitions?.[0];
        return {
          id: String(e?.id ?? ""),
          final: c?.status?.type?.state === "post",
          teams: (c?.competitors ?? []).map((x: any) => {
            const ab = String(x?.team?.abbreviation ?? "");
            return SITE_TO_FANTASY[ab] ?? ab;
          }),
        } as BoardGame;
      })
    )
    .catch(() => null);
  boards.set(date, { at: Date.now(), value });
  return value;
}

function finalBox(id: string): Promise<FinalBox | null> {
  const hit = finals.get(id);
  if (hit) return hit;
  const value = getJson(`${SITE}/summary?event=${id}`)
    .then((d) => {
      const box: FinalBox = { teams: [], played: new Set(), dnp: new Set() };
      for (const t of d?.boxscore?.players ?? []) {
        const ab = String(t?.team?.abbreviation ?? "");
        box.teams.push(SITE_TO_FANTASY[ab] ?? ab);
        for (const a of t?.statistics?.[0]?.athletes ?? []) {
          const keys = [String(a?.athlete?.id ?? ""), normName(String(a?.athlete?.displayName ?? ""))].filter(Boolean);
          for (const k of keys) (a?.didNotPlay ? box.dnp : box.played).add(k);
        }
      }
      return box.teams.length ? box : null;
    })
    .catch(() => null);
  finals.set(id, value);
  value.then((v) => {
    if (!v) finals.delete(id); // a failed read must not stick
  });
  return value;
}

/** "played" / "missed" for one player's game, or null while unknown. */
function outcome(box: FinalBox, id: string | null, name: string): "played" | "missed" | null {
  const keys = [id ?? "", normName(name)].filter(Boolean);
  if (keys.some((k) => box.played.has(k))) return "played";
  if (keys.some((k) => box.dnp.has(k))) return "missed";
  // Not in his team's final box score at all: inactive. Only trusted with an id match
  // available, so a name spelled differently is never read as a miss.
  return id ? "missed" : null;
}

function patch(p: AvailabilityPlayer, b: NextGameBranches, result: "played" | "missed"): AvailabilityPlayer {
  const br = b[result];
  if (!br) return p;
  const byDate = new Map(p.week.map((g) => [g.date, g]));
  const week: AvailabilityGame[] = br.week.map(([date, chance]) => ({
    ...(byDate.get(date) ?? { date, opp: "", home: false, b2b: false, source: "lookahead" as const }),
    p: chance,
  }));
  const factors = [
    `${result === "played" ? "Played" : "Missed"} ${dayLabel(b.date)} (since the last update)`,
    ...p.factors.filter((f) => result === "missed" || !/^Missed his last/.test(f)),
  ];
  return { ...p, week, next: week[0] ?? null, ahead: br.ahead, factors };
}

/**
 * The export's availability with every next game that is now final resolved. Strips the
 * branches either way: they are server-only and as large as the rest of the file.
 */
export async function liveAvailability(
  data: AvailabilityData,
  ids: Map<string, string>,
  now: Date = new Date()
): Promise<AvailabilityData> {
  const today = etDate(now);
  type WithB = AvailabilityPlayer & { branches?: NextGameBranches };
  const players = data.players as WithB[];
  const pending = players.filter((p) => p.branches && p.branches.date <= today);
  const strip = (ps: WithB[]) => ps.map(({ branches: _b, ...rest }) => rest as AvailabilityPlayer);
  if (!pending.length) return { ...data, players: strip(players) };

  const dates = [...new Set(pending.map((p) => p.branches!.date))];
  const boxes = new Map<string, FinalBox>(); // `${date}|${team}` -> box
  await Promise.all(
    dates.map(async (date) => {
      const games = (await scoreboard(date)) ?? [];
      const teams = new Set(pending.filter((p) => p.branches!.date === date).map((p) => p.nbaTeam));
      await Promise.all(
        games
          .filter((g) => g.final && g.teams.some((t) => teams.has(t)))
          .map(async (g) => {
            const box = await finalBox(g.id);
            if (box) for (const t of box.teams) boxes.set(`${date}|${t}`, box);
          })
      );
    })
  );

  const out = players.map((p) => {
    const b = p.branches;
    if (!b || b.date > today) return p;
    const box = boxes.get(`${b.date}|${p.nbaTeam}`);
    if (!box) return p;
    const r = outcome(box, ids.get(p.name) ?? null, p.name);
    return r ? patch(p, b, r) : p;
  });
  return { ...data, players: strip(out) };
}
