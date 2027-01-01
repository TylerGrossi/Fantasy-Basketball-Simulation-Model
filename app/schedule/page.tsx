import Link from "next/link";
import { loadBoxScores, loadLeague, myTeam, trimLeague } from "@/lib/loadLeague";
import { weekGames, type WeekGames } from "@/lib/weekGames";
import LiveSeed from "@/components/LiveSeed";
import RowLink from "@/components/RowLink";
import ScheduleLiveWeek from "@/components/ScheduleLiveWeek";
import { seedFor } from "@/lib/liveFormat";
import { weeklyAllPlay } from "@/lib/history";
import { expectedText, formatValue, periodLabel, winPctText } from "@/lib/league";
import { futureWeekOutcome } from "@/lib/futureWeek";
import { etDate } from "@/lib/dates";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/schedule");

/**
 * Your season, matchup by matchup — what happened, and what would have happened against
 * the whole league.
 *
 * The all-play columns live HERE rather than on a page of their own: they are the same
 * twenty-one rows this table already lists, and a second page repeating the schedule to
 * add three columns is two places to look for one story.
 */
export default async function Page() {
  const league = await loadLeague();
  const me = await myTeam(league);
  const rows = league.seasonData?.schedules?.[String(me.id)] ?? [];

  if (!rows.length) {
    return (
      <>
        <h1>Schedule</h1>
        <p className="caption">No schedule data — run the data export.</p>
      </>
    );
  }

  // Week-by-week all-play, keyed by period so it can join onto the schedule rows.
  const history = weeklyAllPlay(league, me.id);
  // One counted game a week: a games-played count says nothing.
  const oneGame = !!league.format?.oneGame;
  const byPeriod = new Map(history.weeks.map((h) => [h.period, h]));

  // Games played each week: yours, the opponent's, the league average (actual for
  // finished weeks, projected for the rest — see lib/weekGames.ts).
  const games = weekGames(
    league,
    await loadBoxScores(),
    me.id,
    rows.map((r) => r.period)
  );

  /**
   * What to print in the # column. A playoff round's period number (20, 22) means
   * nothing to a reader — "R1" and "R2" are how the league talks about those weeks.
   */
  const weekTag = (period: number) => {
    const round = /^Playoff Round (\d+)$/.exec(periodLabel(league, period));
    return round ? `R${round[1]}` : String(period);
  };

  /**
   * The export writes "Matchup 16 (Feb 03 - Feb 09)" — the label is already the # column
   * and the row's own position, so only the date range is worth a column. Printed
   * "2/3-2/9" (owner, 2027-01-01), so the table fits an iPad without a sideways scroll.
   */
  const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
  const dates = (matchup: string) =>
    (/\(([^)]+)\)/.exec(matchup ?? "")?.[1] ?? "")
      .replace(/([A-Z][a-z]{2}) 0?(\d+)/g, (all, mon: string, day: string) => {
        const at = MONTHS.indexOf(mon);
        return at < 0 ? all : `${at / 3 + 1}/${day}`;
      })
      .replace(/\s*-\s*/, "-");

  /**
   * `"@ Bryant's Brilliant Team (99-179-7)"` -> away flag, name, and nothing else.
   *
   * The export packs three facts into one string. The wide table prints it whole because
   * it has the room; the phone list needs them apart, so the away marker can read as
   * "at" the way every schedule screen writes it, and the season record — which belongs
   * to the opponent, not to this matchup — can be left off a row that is already three
   * columns wide.
   */
  const OPP_RECORD = /\s*\([^)]*\)\s*$/;
  const splitOpponent = (raw: string) => {
    const text = (raw ?? "").trim();
    const away = text.startsWith("@");
    const name = text
      .replace(/^@\s*/, "")
      .replace(OPP_RECORD, "")
      .trim();
    return { away, name: name || text };
  };

  /**
   * The projection for every week without a result: the EXPECTED category score
   * ("7.0-8.0", no tag - owner, 2026-12-06, in place of the modal "proj 12-3") and the
   * chance of winning the matchup.
   *
   * A week's win % is ALWAYS the week model (owner, 2026-12-06: "when we are showing a
   * week % to win they should always follow the week model even if its in the future").
   * The CURRENT week is live (ScheduleLiveWeek), the number Current Matchup shows. Every
   * later regular-season week is futureWeekOutcome: that week's preview gauge, so this
   * row and /scoreboard?period=N print the same number. NOT the season engine's
   * `projWeeks`: that model plays every counted game and adds the season strength shift,
   * and stays the source of the playoff, seed and title odds only. Playoff rounds (no
   * matchup yet) show dashes.
   */
  const projOf = new Map<number, { score: string; tag: string; win: number }>();
  const today = etDate();
  if (!league.seasonOver) {
    for (const r of rows) {
      if (r.result || r.period <= league.period) continue;
      const o = futureWeekOutcome(league, me.id, r.period, today);
      if (!o) continue;
      projOf.set(r.period, {
        score: expectedText(o),
        tag: "",
        win: o.win,
      });
    }
  }
  const live = league.seasonOver
    ? undefined
    : league.matchups.find((m) => m.homeId === me.id || m.awayId === me.id);
  // The current week, live; seeded so its first paint is already live (LiveSeed).
  const liveWeek = live && {
    league: trimLeague(league, { matchupTeamId: me.id }),
    matchup: live,
    isHome: live.homeId === me.id,
    teamId: me.id,
  };
  const seed = liveWeek ? await seedFor(league, league.period, me.id) : null;
  const isLiveWeek = (r: { period: number; result: string }) =>
    !!liveWeek && r.period === league.period && !r.result;
  const pctText = winPctText;

  const w = rows.filter((r) => r.result === "W").length;
  const l = rows.filter((r) => r.result === "L").length;
  const t = rows.filter((r) => r.result === "T").length;
  const played = w + l + t;

  // Every category won across the whole season, not just matchups won. A 10-5 week and a
  // 8-7 week are both one win in the matchup column but say very different things here.
  const cats = rows.reduce(
    (acc, r) => {
      const m = /^(\d+)-(\d+)-(\d+)$/.exec((r.score || "").trim());
      if (!m) return acc;
      return [acc[0] + +m[1], acc[1] + +m[2], acc[2] + +m[3]] as [number, number, number];
    },
    [0, 0, 0] as [number, number, number]
  );

  return (
    <LiveSeed period={league.period} teamId={me.id} data={seed}>
      <h1>Schedule</h1>

      <div className="metrics sched-desk">
        {league.format?.kind === "points" ? (
          <Metric
            label="Points for"
            value={formatValue("FPTS", league.seasonData.standings?.find((s) => s.teamId === me.id)?.pointsFor ?? 0)}
          />
        ) : (
          <Metric label="Total record" value={cats.join("-")} />
        )}
        <Metric label="Record" value={`${w}-${l}-${t}`} />
        <Metric
          label="Expected record"
          value={`${history.expected.win}-${history.expected.loss}`}
        />
        {/* What the draw was worth: the record you got minus the one your all-play rate
            says you earned. The "best opponent" tile it replaces was a curiosity; this
            answers the question the table below is actually about. */}
        <Metric
          label="Schedule swing"
          value={`${history.actual.win - history.expected.win >= 0 ? "+" : ""}${history.actual.win - history.expected.win}`}
          tone={
            history.actual.win > history.expected.win
              ? "good"
              : history.actual.win < history.expected.win
                ? "bad"
                : undefined
          }
        />
      </div>

      {(history.luckyWeeks.length > 0 || history.unluckyWeeks.length > 0) && (
        <p className="caption sched-desk">
          {history.unluckyWeeks.length > 0 && (
            <>
              <strong>{history.unluckyWeeks.length}</strong>{" "}
              {history.unluckyWeeks.length === 1 ? "week was" : "weeks were"} lost while
              beating most of the league (
              {history.unluckyWeeks.map((x) => x.label).join(", ")}).{" "}
            </>
          )}
          {history.luckyWeeks.length > 0 && (
            <>
              <strong>{history.luckyWeeks.length}</strong>{" "}
              {history.luckyWeeks.length === 1 ? "week was" : "weeks were"} won on the draw
              ({history.luckyWeeks.map((x) => x.label).join(", ")}).
            </>
          )}
        </p>
      )}

      {/*
        PHONE: the same season as a three-column list — week, score, opponent.
        Modelled on ESPN's own League Schedule screen, which is what this page is for.

        The nine-column table is 923px wide in a 356px box, so on a phone the whole
        right-hand half of it — including the score — is behind a sideways scroll that is
        easy to miss entirely. The all-play columns are dropped here rather than squeezed:
        they are the reason the table exists on desktop, and a bar chart 40px wide says
        nothing. Both layouts are rendered and CSS picks one, so there is no width probe
        and no flash of the wrong one.
      */}
      <div className="msched" aria-hidden="false">
        <div className="msched-head">
          <span>Week</span>
          <span>Score</span>
          <span>Opponent</span>
        </div>
        {rows.map((r) => {
          // A week with no result has not been played: ESPN offers a preview there, and
          // our equivalent is the same scoreboard page showing the projection.
          const played = Boolean(r.result);
          const tone =
            r.result === "W" ? "msched-w" : r.result === "L" ? "msched-l" : "msched-t";
          const opp = splitOpponent(r.opponent);
          return (
            <Link
              key={r.period}
              href={`/scoreboard?period=${r.period}`}
              className="msched-row"
            >
              <span className="msched-wk">{weekTag(r.period)}</span>
              <span className={played ? `msched-score ${tone}` : "msched-preview"}>
                {played
                  ? r.score || "—"
                  : isLiveWeek(r)
                    ? <ScheduleLiveWeek {...liveWeek!} variant="mobile" />
                    : projOf.has(r.period)
                    ? `${pctText(projOf.get(r.period)!.win)} win`
                    : "Preview"}
              </span>
              <span className="msched-opp">
                <span className="msched-team">
                  {opp.away && <span className="msched-at">at </span>}
                  {opp.name}
                </span>
                {r.manager && <span className="msched-mgr">{r.manager}</span>}
              </span>
            </Link>
          );
        })}
      </div>

      <div className="table-scroll sched-wide">
        <table className="sheet">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Dates</th>
              <th>Opponent</th>
              <th>Manager</th>
              <th>Result</th>
              <th className="num">Score</th>
              <th className="num">Win %</th>
              {!oneGame && (
                <>
                  <th className="num">GP</th>
                  <th className="num">Opp GP</th>
                  <th className="num">Lg avg</th>
                </>
              )}
              <th className="num">All-play</th>
              <th className="num">Beat</th>
              <th>vs the field</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              /* The whole row navigates to that week's matchup. The link lives in the
                 first cell so there is a real focusable anchor for the keyboard; RowLink
                 passes a press anywhere else on the row to it. */
              <RowLink key={r.period}>
                <td className="num">
                  <Link href={`/scoreboard?period=${r.period}`} className="row-link-a">
                    {weekTag(r.period)}
                  </Link>
                </td>
                <td>{dates(r.matchup)}</td>
                <td>
                  {(r.opponent ?? "").replace(OPP_RECORD, "")}
                  <span className="sched-opp-rec">{OPP_RECORD.exec(r.opponent ?? "")?.[0]}</span>
                </td>
                <td>{r.manager}</td>
                <td>
                  <span
                    style={{
                      fontWeight: 700,
                      color:
                        r.result === "W"
                          ? "var(--good)"
                          : r.result === "L"
                            ? "var(--bad)"
                            : "var(--ink-3)",
                    }}
                  >
                    {r.result || "—"}
                  </span>
                </td>
                {/* A finished week shows what happened; an unfinished one shows the
                    projection, muted and marked "proj" so it never reads as a result. */}
                {isLiveWeek(r) ? (
                  <ScheduleLiveWeek
                    {...liveWeek!}
                    variant="cells"
                    allMatchups={league.matchups}
                    games={games.get(r.period)}
                  />
                ) : r.result || !projOf.has(r.period) ? (
                  <>
                    <td className="num">{r.score || "—"}</td>
                    <td className="num">—</td>
                  </>
                ) : (
                  <>
                    <td className="num sched-proj">
                      {projOf.get(r.period)!.tag && (
                        <span className="sched-proj-tag">{projOf.get(r.period)!.tag}</span>
                      )}
                      {projOf.get(r.period)!.score}
                    </td>
                    <td
                      className="num"
                      style={{
                        fontWeight: 700,
                        color:
                          projOf.get(r.period)!.win >= 0.5 ? "var(--good)" : "var(--bad)",
                      }}
                    >
                      {pctText(projOf.get(r.period)!.win)}
                    </td>
                  </>
                )}
                {/* The live week's GP cells come from ScheduleLiveWeek (live, Current Matchup's count). */}
                {!isLiveWeek(r) && !oneGame && <ScheduleGames g={games.get(r.period)} />}
                <ScheduleAllPlay week={byPeriod.get(r.period)} />
              </RowLink>
            ))}
          </tbody>
        </table>
      </div>
    </LiveSeed>
  );
}

/**
 * The three games-played cells for one week. A projected week (or the unfinished part of
 * the current one) is muted like the projected score, so it never reads as a result.
 * The league average keeps one decimal: eight teams' totals rarely average to a whole
 * number, and rounding would hide a one-game edge.
 */
function ScheduleGames({ g }: { g?: WeekGames }) {
  if (!g) {
    return (
      <>
        <td className="num">—</td>
        <td className="num">—</td>
        <td className="num">—</td>
      </>
    );
  }
  const cls = g.proj ? "num sched-proj" : "num";
  const n = (x: number | null) => (x == null ? "—" : String(x));
  return (
    <>
      <td className={cls}>{n(g.mine)}</td>
      <td className={cls}>{n(g.opp)}</td>
      <td className={cls}>{g.avg == null ? "—" : g.avg.toFixed(1)}</td>
    </>
  );
}

/**
 * The three all-play cells for one week: the record against everyone, the rate, and a
 * bar flagging the weeks that ran against the draw.
 */
function ScheduleAllPlay({ week }: { week?: ReturnType<typeof weeklyAllPlay>["weeks"][number] }) {
  if (!week) {
    // A scheduled-but-unplayed week has no totals to score against the league.
    return (
      <>
        <td className="num">—</td>
        <td className="num">—</td>
        <td />
      </>
    );
  }
  return (
    <>
      <td className="num">
        {week.allPlay.win}-{week.allPlay.loss}-{week.allPlay.tie}
      </td>
      {/* Share of the LEAGUE beaten that week, not share of categories won — the
          two differ a lot, and this is the one the bar and the flags encode.
          One decimal: in a 10-team league the denominator is 9 opponents, so the
          raw values are ninths (88.9%, 77.8%) and rounding to whole numbers made
          distinct weeks print as the same 89%. */}
      <td className="num">{(week.beat * 100).toFixed(1)}%</td>
      <td>
        <span className="wk-bar" aria-hidden="true">
          <span
            className="wk-fill"
            style={{
              width: `${(week.beat * 100).toFixed(0)}%`,
              background:
                week.luck === -1
                  ? "var(--bad)"
                  : week.luck === 1
                    ? "var(--clay)"
                    : "var(--cobalt)",
            }}
          />
        </span>
        {week.luck === -1 && <span className="wk-flag wk-robbed">robbed</span>}
        {week.luck === 1 && <span className="wk-flag wk-gifted">gifted</span>}
      </td>
    </>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "good" | "bad";
}) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div
        className="metric-value mono"
        style={tone ? { color: tone === "good" ? "var(--good)" : "var(--bad)" } : undefined}
      >
        {value}
      </div>
      {sub && <div className="metric-sub">{sub}</div>}
    </div>
  );
}
