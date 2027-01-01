import { HighsAndLows, PointsMatchups } from "@/components/PointsRecap";
import WeekSelect from "@/components/WeekSelect";
import { headshotUrl } from "@/lib/playerPool";
import PlayerLink from "@/components/PlayerLink";
import { categoryValue, formatValue, scoreText, winPctText, type LeagueData } from "@/lib/league";
import {
  loadBoxScores,
  loadGameLogs,
  loadGameSpread,
  loadLeague,
  loadPredictions,
  myTeam,
} from "@/lib/loadLeague";
import {
  buildWeekRecap,
  finishedPeriods,
  RECAP_MIN_GP,
  teamOfTheWeek,
  type TeamOfWeekSeat,
  type RecapMatchup,
  type RecapPlayer,
} from "@/lib/weekRecap";

/**
 * Weekly Recap (owner, 2026-11-09): a finished week across the whole league. The numbers
 * come from lib/weekRecap.ts, which only assembles what other pages already compute.
 */

const SHOWN = ["PTS", "REB", "AST", "STL", "BLK", "3PM"];
const TOP = 10;
const MOVERS = 6;
const BEST_GAMES = 10;

export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const sp = await searchParams;
  const league = await loadLeague();
  const me = await myTeam(league);
  const weeks = finishedPeriods(league);

  if (!weeks.length) {
    return (
      <>
        <h1>Weekly Recap</h1>
        <p className="caption">No finished week yet — the first recap appears once week 1 is over.</p>
      </>
    );
  }

  const asked = Number(sp.week);
  const period = weeks.includes(asked) ? asked : weeks[0];
  const [box, logs, pre, spread] = await Promise.all([
    loadBoxScores(),
    loadGameLogs(),
    loadPredictions(),
    loadGameSpread(),
  ]);
  const r = buildWeekRecap(league, period, box, logs, pre, spread?.spread ?? {});
  if (!r) {
    return (
      <>
        <h1>Weekly Recap</h1>
        <p className="caption">No results for week {period} in this export.</p>
      </>
    );
  }

  const name = new Map(league.teams.map((t) => [t.id, t.name]));
  const teamName = (id: number) => name.get(id) ?? "—";
  // "Week 3 · Nov 02 - Nov 08": the dates from the schedule's matchup label.
  const sched = Object.values(league.seasonData.schedules ?? {})[0];
  const weekLabel = (w: number) => {
    const d = /\(([^)]+)\)/.exec(sched?.find((x) => x.period === w)?.matchup ?? "")?.[1];
    return d ? `Week ${w} · ${d}` : `Week ${w}`;
  };

  // Headline tiles.
  const mineRow = r.teams.find((t) => t.teamId === me.id)?.row;
  // TOTAL value for the week (owner, 2026-11-09): per-game value x games played, so a
  // 4-game week outranks the same level over 2. No games minimum - the total handles it.
  const ranked = [...r.players].sort((a, b) => b.week * b.gp - a.week * a.gp);
  const best = [...r.games].sort((a, b) => b.gs - a.gs);
  const movers = r.players.filter((p) => p.gp >= RECAP_MIN_GP && p.season != null);
  const rising = [...movers].sort((a, b) => b.week - b.season! - (a.week - a.season!)).slice(0, MOVERS);
  const falling = [...movers].sort((a, b) => a.week - a.season! - (b.week - b.season!)).slice(0, MOVERS);
  const allPlay = [...r.teams].sort((a, b) => b.row.beat - a.row.beat || b.row.allPlayPct - a.row.allPlayPct);
  // Values carry a sign; fantasy points do not (lib/format.ts).
  const points = league.format?.kind === "points";
  const roto = league.format?.kind === "roto";
  // One counted game a week: the score is the game, so there is nothing below it to list.
  const oneGame = !!league.format?.oneGame;
  // A visitor's ESPN league and the sample have team scores for past weeks, not player lines.
  const lines = !league.format?.leagueId;
  const signed = (x: number, d = 1) => (points ? x.toFixed(d) : `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(d)}`);

  return (
    <div className="wr">
      <div className="wr-top">
        <div>
          <h1>Weekly Recap</h1>
          <WeekSelect
            weeks={weeks.map((w) => ({ period: w, label: weekLabel(w) }))}
            selected={period}
            current={weeks[0]}
            path="/recap"
            param="week"
            small
          />
        </div>
      </div>

      <div className="metrics">
        <Tile
          label="Your week"
          value={mineRow?.result ? `${mineRow.result} ${mineRow.score}` : "—"}
          sub={mineRow?.opponentName ? `vs ${mineRow.opponentName}` : undefined}
          tone={mineRow?.result === "W" ? "good" : mineRow?.result === "L" ? "bad" : undefined}
        />
        <Tile
          label="Your all-play"
          value={mineRow ? `${(mineRow.allPlayPct * 100).toFixed(1)}%` : "—"}
          sub={
            mineRow
              ? `${mineRow.allPlay.win}-${mineRow.allPlay.loss}-${mineRow.allPlay.tie} · #${allPlay.findIndex((t) => t.teamId === me.id) + 1} of ${allPlay.length}`
              : undefined
          }
        />
        {lines && <Tile label="Top performer" value={ranked[0] ? signed(ranked[0].week * ranked[0].gp) : "—"} sub={ranked[0] ? `${ranked[0].name} · ${teamName(ranked[0].teamId)}` : undefined} />}
        {lines && !oneGame && <Tile label="Best game" value={best[0] ? signed(best[0].gs) : "—"} sub={best[0] ? `${best[0].name} · ${dayLabel(best[0].date)}` : undefined} />}
      </div>

      {!roto && <h2>Matchups</h2>}
      {points && <PointsMatchups league={league} r={r} teamName={teamName} me={me.id} />}
      {!points && !roto && <div className="wr-matchups">
        {r.matchups.map((m) => (
          <MatchupCard key={m.homeId} league={league} m={m} teamName={teamName} me={me.id} />
        ))}
      </div>}

      {lines && <h2>Fantasy Team of the Week</h2>}
      {lines && <TeamOfWeek showGp={!oneGame} plus={points ? "" : "+"} seats={teamOfTheWeek(league, r.players)} teamName={teamName} me={me.id} />}

      <div className="wr-grid wr-even">
        <section>
          <h2>All-play and luck</h2>
          <div className="table-scroll">
            <table className="sheet">
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Team</th>
                  <th>Result</th>
                  <th className="num">All-play</th>
                  <th className="num">Beat</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {allPlay.map(({ teamId, row }, i) => (
                  <tr key={teamId} className={teamId === me.id ? "wr-me" : undefined}>
                    <td className="num">{i + 1}</td>
                    <td>{teamName(teamId)}</td>
                    <td>
                      <span className={`wr-res ${row.result === "W" ? "w" : row.result === "L" ? "l" : ""}`}>{row.result ?? "—"}</span>{" "}
                      <span className="mono">{row.score}</span>
                    </td>
                    <td className="num">
                      {row.allPlay.win}-{row.allPlay.loss}-{row.allPlay.tie}
                    </td>
                    <td className="num">{(row.beat * 100).toFixed(0)}%</td>
                    <td>
                      {row.luck === 1 && <span className="wk-flag wk-gifted">lucky</span>}
                      {row.luck === -1 && <span className="wk-flag wk-robbed">unlucky</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <h2>{points ? "Highs and lows" : "Category leaders"}</h2>
          {points ? (
            <HighsAndLows league={league} r={r} teamName={teamName} me={me.id} />
          ) : (
          <div className="table-scroll">
            <table className="sheet">
              <thead>
                <tr>
                  <th>Cat</th>
                  <th>Best</th>
                  <th className="num" />
                  <th>Worst</th>
                  <th className="num" />
                </tr>
              </thead>
              <tbody>
                {r.leaders.map((l) => (
                  <tr key={l.cat}>
                    <td>{l.cat}</td>
                    <td className={l.best.teamId === me.id ? "wr-me-cell" : undefined}>{teamName(l.best.teamId)}</td>
                    <td className="num">{formatValue(l.cat, l.best.value)}</td>
                    <td className={l.worst.teamId === me.id ? "wr-me-cell" : undefined}>{teamName(l.worst.teamId)}</td>
                    <td className="num">{formatValue(l.cat, l.worst.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </section>
      </div>

      {lines && <h2>Top players</h2>}
      {lines && <PlayerTable points={points} shown={oneGame ? [] : SHOWN} rows={ranked.slice(0, TOP)} teamName={teamName} me={me.id} />}

      {lines && !oneGame && <div className="wr-grid">
        <section>
          <h2>Rising</h2>
          <MoverList rows={rising} teamName={teamName} me={me.id} />
        </section>
        <section>
          <h2>Falling</h2>
          <MoverList rows={falling} teamName={teamName} me={me.id} />
        </section>
      </div>}

      {lines && !oneGame && <h2>Best games</h2>}
      {oneGame || !lines ? null : best.length === 0 ? (
        <p className="caption">No game-by-game lines for this week in the export yet.</p>
      ) : (
        <div className="table-scroll">
          <table className="sheet">
            <thead>
              <tr>
                <th className="num">#</th>
                <th>Player</th>
                <th className="wr-hide-sm">Team</th>
                <th>Date</th>
                {points && <th className="num">FPTS</th>}
                {SHOWN.map((s) => (
                  <th className="num wr-hide-sm" key={s}>
                    {s}
                  </th>
                ))}
                <th className="num wr-hide-sm">FG</th>
                {!points && <th className="num">GS</th>}
              </tr>
            </thead>
            <tbody>
              {best.slice(0, BEST_GAMES).map((g, i) => (
                <tr key={`${g.name}-${g.date}`} className={g.teamId === me.id ? "wr-me" : undefined}>
                  <td className="num">{i + 1}</td>
                  <td>
                    <PlayerLink name={g.name} />
                  </td>
                  <td className="wr-hide-sm">{teamName(g.teamId)}</td>
                  <td>{dayLabel(g.date)}</td>
                  {points && <td className="num wr-strong">{signed(g.gs)}</td>}
                  {SHOWN.map((s) => (
                    <td className="num wr-hide-sm" key={s}>
                      {g.line[s] ?? 0}
                    </td>
                  ))}
                  <td className="num wr-hide-sm">
                    {g.line.FGM ?? 0}-{g.line.FGA ?? 0}
                  </td>
                  {!points && <td className="num wr-strong">{signed(g.gs)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** One decimal, never "-0.0". */
const one = (x: number) => (Math.abs(x) < 0.05 ? "0.0" : x.toFixed(1));

/** "Tue 11/3" from an ISO date, read as that calendar day. */
/**
 * The best lineup of the week as a bar chart (Starter Rankings' look): headshot, a bar
 * sized by the week's total value with the value on it, then slot, player and team.
 */
function TeamOfWeek({ seats, teamName, me, plus, showGp }: { plus: string; showGp: boolean; seats: TeamOfWeekSeat[]; teamName: (id: number) => string; me: number }) {
  if (!seats.some((s) => s.player)) return <p className="caption">No player lines for this week in the export.</p>;
  const top = Math.max(...seats.map((s) => s.total ?? 0), 1);
  let util = 0;
  const label = (slot: string) => (slot === "UTIL" ? `Util${++util}` : slot);
  const labels = seats.map((s) => label(s.slot));
  return (
    <>
    <section className="sr-card wr-totw wr-hide-sm">
      <div className="sr-bars">
        {seats.map((s, i) => (
          <div className="sr-bar-col" key={i}>
            <div className="sr-bar-track">
              <div
                className={`sr-bar-fill${s.player ? "" : " sr-bar-empty"}`}
                style={{ height: `${Math.max(((s.total ?? 0) / top) * 100, 6)}%` }}
              >
                <span className="sr-bar-rank">{s.total == null ? "—" : `${plus}${s.total.toFixed(1)}`}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="sr-shots">
        {seats.map((s, i) => {
          const url = headshotUrl(s.playerId);
          return (
            <div className="sr-shot-col" key={i}>
              <span
                className={`sr-shot${url ? "" : " sr-shot-blank"}`}
                style={url ? { backgroundImage: `url('${url}')` } : undefined}
                title={s.player?.name ?? "Empty"}
              />
            </div>
          );
        })}
      </div>
      <div className="wr-totw-names">
        {seats.map((s, i) => (
          <div className="wr-totw-who" key={i}>
            <span className="sr-bar-label">{labels[i]}</span>
            {s.player ? (
              <>
                <span className="wr-totw-name">
                  <PlayerLink name={s.player.name} />
                </span>
                <span className={`wr-totw-team${s.player.teamId === me ? " wr-me-cell" : ""}`}>
                  {teamName(s.player.teamId)}
                </span>
                {showGp && <span className="wr-totw-gp">{s.player.gp} GP</span>}
              </>
            ) : (
              <span className="wr-totw-team">—</span>
            )}
          </div>
        ))}
      </div>
    </section>
    {/* Phones: ten bars do not fit, so the same lineup as a list. */}
    <div className="table-scroll wr-show-sm">
      <table className="sheet">
        <thead>
          <tr>
            <th>Slot</th>
            <th>Player</th>
            <th>Team</th>
            <th className="num">{plus ? "Value" : "FPTS"}</th>
          </tr>
        </thead>
        <tbody>
          {seats.map((s, i) => (
            <tr key={i} className={s.player?.teamId === me ? "wr-me" : undefined}>
              <td>{labels[i]}</td>
              <td>{s.player ? <PlayerLink name={s.player.name} /> : "—"}</td>
              <td>{s.player ? teamName(s.player.teamId) : ""}</td>
              <td className="num mono">{s.total == null ? "" : `${plus}${s.total.toFixed(1)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

function dayLabel(iso: string) {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric", timeZone: "UTC" });
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div className="metric-value mono" style={tone ? { color: tone === "good" ? "var(--good)" : "var(--bad)" } : undefined}>
        {value}
      </div>
      {sub && <div className="metric-sub">{sub}</div>}
    </div>
  );
}

function MatchupCard({
  league,
  m,
  teamName,
  me,
}: {
  league: LeagueData;
  m: RecapMatchup;
  teamName: (id: number) => string;
  me: number;
}) {
  const lower = new Set(league.lowerIsBetter);
  // Scoreboard order (ESPN's), as every scoreboard in the app keeps it.
  const cats = league.categories.filter((c) => c !== "FPTS"); // the score itself, in a points league
  // Forecasts are logged for the site's own scoring only.
  const forecasts = !league.format;
  // A points card's score is one side's own total: its opponent's is on the row below.
  const score = (you: number[], opp: number[]) =>
    league.format?.kind === "points"
      ? formatValue("FPTS", categoryValue(league.stats, you, "FPTS"))
      : scoreText(league, you, opp);
  const sides = [
    { id: m.homeId, vec: m.home, other: m.away, won: m.score.home, lost: m.score.away, pre: m.pre?.home, xc: m.pre?.xHome },
    { id: m.awayId, vec: m.away, other: m.home, won: m.score.away, lost: m.score.home, pre: m.pre?.away, xc: m.pre?.xAway },
  ];
  return (
    <div className={`wr-card${m.homeId === me || m.awayId === me ? " wr-card-me" : ""}`}>
      <div className="wr-scroll">
        <table className="wr-board">
          {/* Fixed widths, so every matchup card's columns line up with the next one's. */}
          <colgroup>
            <col className="wr-col-team" />
            <col className="wr-col-score" />
            {forecasts && <col className="wr-col-pre" />}
            {forecasts && <col className="wr-col-xc" />}
            {cats.map((c) => (
              <col key={c} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th aria-label="Team" />
              <th className="num">Score</th>
              {forecasts && <th className="num">Pre-week</th>}
              {forecasts && <th className="num" title="Expected categories won, pre-week">xCats</th>}
              {cats.map((c) => (
                <th key={c} className="num">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sides.map((s) => (
              <tr key={s.id} className={s.id === m.winnerId ? "wr-win" : undefined}>
                <td className={`wr-team${s.id === me ? " wr-me-cell" : ""}`}>
                  {teamName(s.id)}
                  {m.upset && s.id === m.winnerId && <span className="wr-upset">Upset</span>}
                </td>
                <td className="num mono wr-strong">
                  {score(s.vec, s.other)}
                </td>
                {forecasts && <td className="num mono">{s.pre == null ? "—" : winPctText(s.pre)}</td>}
                {forecasts && <td className="num mono">{s.xc == null ? "—" : s.xc.toFixed(1)}</td>}
                {cats.map((c) => {
                  const a = categoryValue(league.stats, s.vec, c);
                  const b = categoryValue(league.stats, s.other, c);
                  const lead = lower.has(c) ? a < b : a > b;
                  return (
                    <td key={c} className={`num mono${lead ? " wr-lead" : ""}`}>
                      {formatValue(c, a)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PlayerTable({ rows, teamName, me, points, shown }: { points: boolean; shown: string[]; rows: RecapPlayer[]; teamName: (id: number) => string; me: number }) {
  if (!rows.length) return <p className="caption">No player lines for this week in the export.</p>;
  return (
    <div className="table-scroll">
      <table className="sheet">
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Player</th>
            <th className="wr-hide-sm">Team</th>
            {shown.length > 0 && <th className="num">GP</th>}
            {points && <th className="num">FPTS</th>}
            {points && shown.length > 0 && <th className="num">FP/G</th>}
            {shown.map((s) => (
              <th className="num wr-hide-sm" key={s}>
                {s}
              </th>
            ))}
            {!points && <th className="num">Total</th>}
            {!points && <th className="num wr-hide-sm">Per game</th>}
            <th className="num">{points ? "Season FP/G" : "Season"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => (
            <tr key={p.name} className={p.teamId === me ? "wr-me" : undefined}>
              <td className="num">{i + 1}</td>
              <td>
                <PlayerLink name={p.name} />
              </td>
              <td className="wr-hide-sm">{teamName(p.teamId)}</td>
              {shown.length > 0 && <td className="num">{p.gp}</td>}
              {points && <td className="num wr-strong">{one(p.week * p.gp)}</td>}
              {points && shown.length > 0 && <td className="num">{one(p.week)}</td>}
              {shown.map((s) => (
                <td className="num wr-hide-sm" key={s}>
                  {one(p.perGame[s] ?? 0)}
                </td>
              ))}
              {!points && <td className="num wr-strong">{one(p.week * p.gp)}</td>}
              {!points && <td className="num wr-hide-sm">{one(p.week)}</td>}
              <td className="num">{p.season == null ? "—" : one(p.season)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MoverList({ rows, teamName, me }: { rows: RecapPlayer[]; teamName: (id: number) => string; me: number }) {
  if (!rows.length) return <p className="caption">Not enough games played to compare.</p>;
  return (
    <div className="table-scroll">
      <table className="sheet">
        <thead>
          <tr>
            <th>Player</th>
            <th className="wr-hide-sm">Team</th>
            <th className="num">Week</th>
            <th className="num">Season</th>
            <th className="num">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const d = p.week - (p.season ?? 0);
            return (
              <tr key={p.name} className={p.teamId === me ? "wr-me" : undefined}>
                <td>
                  <PlayerLink name={p.name} />
                </td>
                <td className="wr-hide-sm">{teamName(p.teamId)}</td>
                <td className="num">{one(p.week)}</td>
                <td className="num">{one(p.season ?? 0)}</td>
                <td className="num wr-strong" style={{ color: d >= 0 ? "var(--good)" : "var(--bad)" }}>
                  {d >= 0 ? "+" : "−"}
                  {Math.abs(d).toFixed(1)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
