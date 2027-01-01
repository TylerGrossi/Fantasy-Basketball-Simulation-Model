import { boxColumns } from "@/lib/format";
import BenchView from "@/components/BenchView";
import LiveBoxScores from "@/components/LiveBoxScores";
import MatchupDeck from "@/components/MatchupDeck";
import MatchupView from "@/components/MatchupView";
import { LiveRosterView, LiveWeekSchedule } from "@/components/LiveRosters";
import Scoreboard from "@/components/Scoreboard";
import StreamersView from "@/components/StreamersView";
import WeekPlanner from "@/components/WeekPlanner";
import { longTermValues } from "@/lib/longTermValue";
import { forecastFor, winProbHistory } from "@/lib/predictions";
import ScoreboardTabs from "@/components/ScoreboardTabs";
import SectionHash from "@/components/SectionHash";
import { buildWeekRecap } from "@/components/WeekRecap";
import WeekSelect from "@/components/WeekSelect";
import { buildFutureWeek } from "@/lib/futureWeek";
import LiveSeed from "@/components/LiveSeed";
import { seedFor } from "@/lib/liveFormat";
import { periodLabel } from "@/lib/league";
import { buildSeasonPack } from "@/lib/seasonOdds";
import {
  loadBoxScores,
  loadGameLogs,
  loadGameSpread,
  loadPredictions,
  loadWinProbLog,
  loadLeague,
  myTeam,
  resolveMatchup,
  trimLeague,
} from "@/lib/loadLeague";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/scoreboard");

/**
 * THE week page. One picker, three states, decided by which week you choose:
 *
 *   past     a RECAP — ESPN's own box-score layout: the head-to-head category sheet, the
 *            acquisition line, and a per-player table for each side
 *   current  the same layout, LIVE — banked totals fetched fresh, projections untouched
 *   future   the current week's page on that week's projected sides (lib/futureWeek.ts),
 *            nothing live: the schedule grid in place of the scoreboard
 *
 * Every state renders through the SAME three panels (your box score / the head-to-head /
 * their box score) via `ScoreboardTabs` — a mobile segmented control, a continuous stacked
 * page on desktop. The model (win probability, score distribution, per-category
 * projection) lives on /matchup and this page does not touch it — that split was a
 * deliberate call: this page is what a raw ESPN box score shows, /matchup is what the
 * simulation adds on top of it.
 *
 * `?demo=1` freezes the page on the build-time snapshot and skips the live fetch.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ demo?: string; period?: string; game?: string }>;
}) {
  const sp = await searchParams;
  const demo = sp.demo === "1";
  const league = await loadLeague();
  const me = await myTeam(league);

  if (league.format?.kind === "roto") {
    return <p className="notice">A roto league has no weekly matchups. The standings are on Home.</p>;
  }
  // One counted game a week (Sleeper Lock-In): no crowded nights, so no Bench section.
  const oneGame = !!league.format?.oneGame;

  const weeks = weekOptions(league, me.id);
  const asked = Number(sp.period);
  const isPast =
    sp.period != null && Number.isFinite(asked) && asked !== league.period;

  const byId = new Map(league.teams.map((t) => [t.id, t]));
  const abbrev = (id: number) => byId.get(id)?.abbrev || byId.get(id)?.name.slice(0, 4) || "";

  // ---- a completed week: the recap ----
  if (isPast && asked < league.period) {
    // Which game the strip has selected. Validated against the teams that actually
    // played this period, so a stale or hand-edited `?game=` falls back to your own
    // matchup instead of rendering an empty recap.
    const played = (league.periodResults ?? [])
      .find((p) => p.period === asked)
      ?.games.flatMap((g) => [g.homeId, g.awayId]);
    const wanted = Number(sp.game);
    const focusId =
      Number.isFinite(wanted) && played?.includes(wanted) ? wanted : me.id;

    const recap = buildWeekRecap({
      league, period: asked, teamId: focusId, myTeamId: me.id,
      box: await loadBoxScores(),
      logs: await loadGameLogs(),
      preLog: await loadPredictions(),
      gameSpread: (await loadGameSpread())?.spread ?? {},
    });

    if (!recap) {
      return (
        <>
          <WeekSelect weeks={weeks} selected={asked} current={league.period} />
          <p className="notice">
            No result recorded for matchup {asked} — it was a bye, or the export predates
            it. Re-run <code>npm run data</code>.
          </p>
        </>
      );
    }

    return (
      <>
        <WeekSelect weeks={weeks} selected={asked} current={league.period} />
        <ScoreboardTabs
          // The tabs name the SELECTED game's two teams, which are only your own when
          // the strip is on your matchup.
          key={focusId}
          mineLabel={abbrev(focusId)}
          oppLabel={abbrev(recap.oppId)}
          board={recap.board}
          mine={recap.mine}
          matchup={recap.matchup}
          opp={recap.opp}
        />
      </>
    );
  }

  // ---- the current week, or a FUTURE week shown the same way (owner, 2026-12-06) ----
  // A future week is built as if it were current (lib/futureWeek.ts: that week's rosters,
  // games and schedule from the season inputs) and goes through the SAME page below with
  // nothing live: the schedule grid replaces the scoreboard and its
  // tabs, and every other section is the current week's own.
  const future = isPast && asked > league.period;
  const fw = future ? buildFutureWeek(league, me.id, asked) : null;
  if (future && !fw) {
    return (
      <>
        <WeekSelect weeks={weeks} selected={asked} current={league.period} />
        <p className="notice">
          {periodLabel(league, asked)} hasn&rsquo;t started, and the export has no projection
          for it (a playoff round, or an export from before 2026-12-06).
        </p>
      </>
    );
  }
  const wk = fw ? fw.league : league;
  const r = fw
    ? {
        matchup: fw.matchup,
        isHome: fw.isHome,
        oppId: fw.oppId,
        youName: byId.get(me.id)?.name ?? "Your team",
        oppName: byId.get(fw.oppId)?.name ?? "Opponent",
      }
    : resolveMatchup(league, me.id);
  if (!r) {
    return (
      <>
        <h1>Scoreboard</h1>
        <p className="caption">
          No matchup found for {me.name} in period {league.period}.
        </p>
      </>
    );
  }
  // A Sleeper league has no ESPN feed: its pages re-render instead (LeagueRefresh).
  const liveOn = !demo && !fw && league.format?.platform !== "sleeper";

  // Same box lines / acquisition data the recap uses, for THIS period — populated because
  // the exporter always includes the currently-active period even when the schedule table
  // only logs the first half of a playoff round under it (see build_period_results).
  const box = await loadBoxScores();
  const currentGame = league.periodResults
    ?.find((p) => p.period === league.period)
    ?.games.find((g) => g.homeId === me.id || g.awayId === me.id);
  const nowYouAcq = currentGame && (r.isHome ? currentGame.homeAcq : currentGame.awayAcq);
  const nowOppAcq = currentGame && (r.isHome ? currentGame.awayAcq : currentGame.homeAcq);
  // A future week starts with the full allowance.
  const fresh = (a?: { used: number; max: number }) => (a ? { used: 0, max: a.max } : undefined);
  const youAcq = fw ? fresh(nowYouAcq) : nowYouAcq;
  const oppAcq = fw ? fresh(nowOppAcq) : nowOppAcq;
  const lines = (id: number) => box?.periods[String(league.period)]?.[String(id)] ?? [];
  const gp = (id: number) => lines(id).reduce((a, l) => a + (l.gp || 0), 0);

  /*
   * CURRENT MATCHUP: ONE PAGE (owner, 2026-10-20). What used to be five pages —
   * Scoreboard, Matchup, Streamers, Bench, Roster — is one scroll, in the order you use it:
   *
   *   1. the scoreboard, then Box Score / Schedule / Roster behind tabs
   *   2. win probability and category analysis
   *   3. detailed projections
   *   4. streamers
   *   5. bench (play everyone vs sit everyone; who to sit on crowded days)
   *
   * The old URLs redirect to the matching section. Every live section shares one live-
   * totals poller (lib/useLiveTotals), so four sections cost one ESPN request, not four.
   * One trimmed league (with free agents, for Streamers) is handed to all of them.
   */
  const deckLeague = trimLeague(wk, { matchupTeamId: me.id, freeAgents: true });
  // The planner's Long term drops: long-term values from the FULL pool (deckLeague has
  // none), sent for just your roster and the free agents.
  const allLongTerm = longTermValues(league);
  const plannerLongTerm = Object.fromEntries(
    [...(r.isHome ? r.matchup.home : r.matchup.away).players.map((p) => p.name), ...league.freeAgents.map((f) => f.name)]
      .filter((n) => allLongTerm.has(n))
      .map((n) => [n, Math.round(allLongTerm.get(n)! * 100) / 100])
  );
  // The Streamers table's playoff / title odds: the season engine's inputs (lib/seasonOdds.ts),
  // compact — only your roster's and the free agents' lines, not the whole pool. On a future
  // week a move starts in that week (StreamersView).
  const mySide = r.isHome ? r.matchup.home : r.matchup.away;
  const seasonCtx = buildSeasonPack(league, me.id, [
    ...mySide.players.map((p) => p.name),
    ...league.freeAgents.map((f) => f.name),
  ]);
  const you = r.isHome ? r.matchup.home : r.matchup.away;
  const oppSide = r.isHome ? r.matchup.away : r.matchup.home;
  // Crowded days check positions (owner, 2026-11-03): both rosters' ESPN eligible slots,
  // from the player pool - Bench reads yours, the Schedule grid both. Just the two
  // rosters, so the payload stays small.
  const mine = new Set([...you.players, ...oppSide.players].map((p) => p.name));
  const eligibility: Record<string, string[]> = {};
  for (const p of league.seasonData?.playerPool ?? []) {
    if (!mine.has(p.name)) continue;
    const e = p.eligibleSlots?.length ? p.eligibleSlots : [p.position].filter(Boolean);
    if (e.length) eligibility[p.name] = e;
  }
  const preWeekLog = fw ? null : await loadPredictions();
  const forecast = fw ? null : forecastFor(preWeekLog!, league, league.period, me.id);
  // The week so far, for the win-probability chart: pre-week forecast + every refresh.
  const history = fw
    ? []
    : winProbHistory(preWeekLog!, await loadWinProbLog(), league, league.period, me.id);

  // Live totals fetched HERE, so the first paint is current — not the export's snapshot
  // swapped for live numbers a second later (owner, 2026-10-21). Null (demo, or ESPN
  // slow) paints the snapshot as before; see LiveSeed.
  const seed = liveOn ? await seedFor(league, league.period, me.id) : null;
  const period = wk.period;

  return (
    // key: a week change REMOUNTS every section. Without it React keeps each client
    // component's state across the picker's navigation, and the current week's live totals,
    // lineups and played games showed on the next week (owner, 2026-12-06).
    <LiveSeed key={period} period={period} teamId={me.id} data={seed}>
      {/* Title + section links, one band — frozen at the top on a phone (.cm-head). */}
      <div className="cm-head">
      <WeekSelect weeks={weeks} selected={period} current={league.period} />

      <nav className="cm-jump" aria-label="Sections">
        <a href="#scoreboard">{fw ? "Schedule" : "Scoreboard"}</a>
        <a href="#odds">Win Prob</a>
        <a href="#projections">{oneGame ? "Lock" : "Projections"}</a>
        <a href="#streamers">Streamers</a>
        <a href="#planner">Planner</a>
        {!fw && !oneGame && <a href="#bench">Bench</a>}
      </nav>
      </div>
      {/* Each section's own address: /scoreboard#streamers etc. The URL follows your
          scroll, and opening one (or coming back to it) lands on that section. */}
      <SectionHash ids={SECTION_IDS} />

      {fw ? (
        // A future week: no scoreboard or box score (owner, 2026-12-06) - the Schedule and
        // Roster tabs, then the same sections as the current week.
        <section id="scoreboard" className="cm-sec">
          <MatchupDeck
            schedule={
              <LiveWeekSchedule
                preview
                live={false}
                eligibility={eligibility}
                league={deckLeague}
                matchup={r.matchup}
                isHome={r.isHome}
                teamId={me.id}
                youName={r.youName}
                oppName={r.oppName}
              />
            }
            roster={
              <LiveRosterView
                live={false}
                league={deckLeague}
                matchup={r.matchup}
                isHome={r.isHome}
                teamId={me.id}
                youName={r.youName}
                oppName={r.oppName}
              />
            }
          />
        </section>
      ) : (
        <section id="scoreboard" className="cm-sec">
          <Scoreboard
            key={period}
            live={liveOn}
            league={deckLeague}
            matchup={r.matchup}
            isHome={r.isHome}
            teamId={me.id}
            youName={r.youName}
            oppName={r.oppName}
            youAcq={youAcq}
            oppAcq={oppAcq}
            youGp={gp(me.id)}
            oppGp={gp(r.oppId)}
            mineLabel={abbrev(me.id)}
            oppLabel={abbrev(r.oppId)}
          />
          <MatchupDeck
            box={
              // One counted score a player: the lock table below has them all.
              oneGame ? undefined :
              // Live from ESPN (players' matchup-to-date lines, games in progress
              // included), painted from the exported lines first.
              <LiveBoxScores
                period={league.period}
                teamId={me.id}
                live={liveOn}
                stats={league.stats}
                columns={boxColumns(league.format, league.categories)}
                youName={r.youName}
                oppName={r.oppName}
                snapshotYou={you.current}
                snapshotOpp={oppSide.current}
                youLines={lines(me.id)}
                oppLines={lines(r.oppId)}
              />
            }
            // Today's ESPN rosters, so a pickup shows before the next export.
            schedule={
              <LiveWeekSchedule
                live={liveOn}
                eligibility={eligibility}
                league={deckLeague}
                matchup={r.matchup}
                isHome={r.isHome}
                teamId={me.id}
                youName={r.youName}
                oppName={r.oppName}
              />
            }
            roster={
              <LiveRosterView
                live={liveOn}
                league={deckLeague}
                matchup={r.matchup}
                isHome={r.isHome}
                teamId={me.id}
                youName={r.youName}
                oppName={r.oppName}
              />
            }
          />
        </section>
      )}

      <section id="odds" className="cm-sec">
        <h2 className="cm-h">Matchup Odds</h2>
        <MatchupView
          embedded
          preview={!!fw}
          live={liveOn}
          league={deckLeague}
          matchup={r.matchup}
          isHome={r.isHome}
          teamId={me.id}
          youName={r.youName}
          oppName={r.oppName}
          youAbbrev={abbrev(me.id)}
          oppAbbrev={abbrev(r.oppId)}
          forecast={forecast}
          history={history}
        />
      </section>

      <section id="streamers" className="cm-sec">
        <h2 className="cm-h">Streamers</h2>
        <StreamersView
          live={liveOn}
          league={deckLeague}
          matchup={r.matchup}
          isHome={r.isHome}
          teamId={me.id}
          acq={youAcq}
          season={seasonCtx}
        />
      </section>

      <section id="planner" className="cm-sec">
        <h2 className="cm-h">Week Planner</h2>
        <WeekPlanner
          live={liveOn}
          league={deckLeague}
          matchup={r.matchup}
          isHome={r.isHome}
          teamId={me.id}
          acq={youAcq}
          longTermValues={plannerLongTerm}
        />
      </section>

      {/* Bench Strategy: not on a future week (owner, 2026-12-06). */}
      {!fw && !oneGame && (
      <section id="bench" className="cm-sec">
        <h2 className="cm-h">Bench Strategy</h2>
        <BenchView
          live={liveOn}
          eligibility={eligibility}
          league={deckLeague}
          matchup={r.matchup}
          isHome={r.isHome}
          teamId={me.id}
        />
      </section>
      )}
    </LiveSeed>
  );
}

/** The page's sections, top to bottom — the ids the jump links and SectionHash use. */
const SECTION_IDS = ["scoreboard", "odds", "projections", "streamers", "planner", "bench"];

/**
 * The weeks this team actually played, newest last.
 *
 * Driven by the SCHEDULE, not by the exported box scores. ESPN has scoring periods a team
 * has no matchup in — period 21 sits between the two playoff rounds and showed up as a
 * phantom week when the list came from `periodResults`. The schedule is the authoritative
 * list of "weeks you played", so it decides; the results only have to exist for it.
 */
function weekOptions(
  league: Awaited<ReturnType<typeof loadLeague>>,
  teamId: number
): { period: number; label: string }[] {
  const played = new Set(
    (league.periodResults ?? [])
      .filter((p) => p.games.some((g) => g.homeId === teamId || g.awayId === teamId))
      .map((p) => p.period)
  );

  const rows = league.seasonData?.schedules?.[String(teamId)] ?? [];
  const out = rows
    .filter((r) => played.has(r.period) && r.period !== league.period)
    // Named by periodLabel, NOT by the export's own `matchup` string. The export carries
    // ESPN's wording with a date range ("Playoff Round 1 (Mar 09 - Mar 22)"), and mixing
    // it with the app's naming for the current period is what put "Playoff Round 1" and
    // "Playoffs · Round 2" in the same menu.
    .map((r) => ({ period: r.period, label: periodLabel(league, r.period) }));

  // A playoff round spans two scoring periods, so the CURRENT period and the schedule's
  // row for the same round are one matchup under two numbers ("Playoff Round 2" / period
  // 22 vs "Playoffs · Round 2" / period 23). Listing both offers the same week twice —
  // keep the current period, since that is the one with live data.
  const currentLabel = periodLabel(league);
  const round = (s: string) => s.match(/round\s*(\d+)/i)?.[1] ?? null;
  const currentRound = round(currentLabel);
  const deduped = currentRound
    ? out.filter((o) => round(o.label) !== currentRound)
    : out;

  deduped.push({ period: league.period, label: currentLabel });

  // Upcoming regular-season weeks, each opening its preview (owner, 2026-12-06).
  const seen = new Set(deduped.map((d) => d.period));
  for (const w of league.seasonData?.seasonInputs?.schedule ?? []) {
    if (w.period <= league.period || seen.has(w.period)) continue;
    if (!w.pairs.some(([a, b]) => a === teamId || b === teamId)) continue;
    deduped.push({ period: w.period, label: periodLabel(league, w.period) });
  }
  return deduped.sort((a, b) => a.period - b.period);
}
