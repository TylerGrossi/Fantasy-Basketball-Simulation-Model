import { careerOrder } from "@/lib/catOrder";
import { rotoTable } from "@/lib/roto";
import PointsScoring from "@/components/PointsScoring";
import SortableTable, { type SortCell, type SortCol, type SortRow } from "@/components/SortableTable";
import TeamLink from "@/components/TeamLink";
import { loadLeague, myTeam } from "@/lib/loadLeague";
import { pageMeta } from "@/lib/share";

export const metadata = pageMeta("/league-stats");

/**
 * Category columns in the career order (lib/catOrder.ts) — NOT `league.categories`.
 * TW is deliberately absent: it was left out of the Streamlit table and adding it here
 * would widen an already-wide table for the least-read category in the league.
 */
const CATS = [
  "PTS", "REB", "AST", "STL", "BLK",
  "FGM", "FGA", "FG%", "3PM", "3PA", "3P%", "FT%",
  "TO", "DD",
];

const rec = (w: number, l: number, t: number) => `${w}-${l}-${t}`;
/** A win rate as a percentage. The export stores it as a 0–1 fraction. */
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** League standings with all-play and luck, then every team's season category totals. */
export default async function Page() {
  const league = await loadLeague();
  const me = await myTeam(league);
  const standings = league.seasonData?.standings ?? [];

  if (!standings.length) {
    return (
      <>
        <h1>League Stats</h1>
        <p className="caption">No league data — run the data export.</p>
      </>
    );
  }

  /**
   * Games played by everyone who was ever on a team's roster.
   *
   * Not an ESPN category — it is summed from the per-player season lines, and it is the
   * closest thing to "did you actually use your roster spots". Every counting total below
   * is downstream of it, so a team can only out-score you here by playing more games or
   * playing better ones. Blank rather than zero if a team's player lines are missing, so
   * an absent number never reads as a team that fielded nobody.
   */
  const gpByTeam = new Map<number, number>();
  for (const t of standings) {
    const lines = league.seasonData?.teamSeasonStats?.[String(t.teamId)]?.players;
    if (lines?.length) {
      gpByTeam.set(t.teamId, lines.reduce((a, p) => a + (p.gp || 0), 0));
    }
  }

  // Luck is already in percentage points (actual win % minus all-play win %), so it is
  // printed with a % here — the same number the Season Summary shows unsuffixed.
  const luckColor = (v: number) =>
    v > 0 ? "var(--good)" : v < 0 ? "var(--bad)" : "var(--ink-2)";
  const signed = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

  // The fuller "Transaction Counter" widget ESPN also shows: acquisitions/drops/trades
  // plus the two roster-management counts (`moveToActive`/`moveToIR`) that Moves above
  // doesn't carry — needs the same optional-field check, for the same reason.
  const hasTxnCounter = standings.some((t) => t.moveToActive != null);

  // Every data column is right-aligned monospace, records included — they are figures
  // too, and having two of the seven left-aligned made the row read as three ragged
  // groups. Only Team stays left; # keeps the treatment it had.
  /*
   * Six columns, down from eight.
   *
   * The ALL-PLAY RECORD is gone and its percentage stays: "1905-880-50" and ".681" are the
   * same fact at two precisions, and the rate is the one anybody compares teams on — the
   * raw record was three numbers wide for a value nobody reads digit by digit.
   *
   * MOVES is gone because the Transaction Counter below breaks the same figure into
   * acquisitions, drops, trades and the two roster-management counts. A column that is a
   * lower-resolution copy of a table on the same page earns nothing.
   */
  const standingCols: SortCol[] = [
    { key: "rank", label: "#", num: true },
    { key: "team", label: "Team" },
    { key: "record", label: "Record", num: true },
    { key: "pct", label: "PCT", num: true },
    { key: "appct", label: "AP PCT", num: true },
    { key: "luck", label: "Luck", num: true },
  ];

  // A points league adds its totals; roto ranks on category places, with no record.
  const kind = league.format?.kind;
  if (kind === "points") {
    standingCols.splice(3, 0, { key: "pf", label: "PF", num: true, title: "Points for" }, { key: "pa", label: "PA", num: true, title: "Points against" });
  }
  if (kind === "roto") {
    standingCols.splice(2, 4, { key: "roto", label: "Points", num: true }, ...league.categories.map((c) => ({ key: `r-${c}`, label: c, num: true })));
  }
  const roto = new Map(kind === "roto" ? rotoTable(league).teams.map((t) => [t.id, t.byCat]) : []);

  const standingRows: SortRow[] = standings.map((t) => ({
    id: t.teamId,
    highlight: t.teamId === me.id,
    cells: {
      rank: { sort: t.standing, text: String(t.standing) },
      team: { sort: t.teamName, text: t.teamName, node: <TeamLink id={t.teamId} name={t.teamName} /> },
      // Records sort by the rate behind them, not the string.
      record: { sort: t.winPct, text: rec(t.wins, t.losses, t.ties) },
      pct: { sort: t.winPct, text: pct(t.winPct) },
      appct: { sort: t.allPlayPct, text: pct(t.allPlayPct) },
      luck: { sort: t.luck, text: signed(t.luck), color: luckColor(t.luck) },
      ...(kind === "points"
        ? {
            pf: { sort: t.pointsFor ?? 0, text: Math.round(t.pointsFor ?? 0).toLocaleString("en-US") },
            pa: { sort: t.pointsAgainst ?? 0, text: Math.round(t.pointsAgainst ?? 0).toLocaleString("en-US") },
          }
        : {}),
      ...(kind === "roto" ? {
            roto: { sort: t.rotoPoints ?? 0, text: (t.rotoPoints ?? 0).toFixed(1) },
            ...Object.fromEntries(league.categories.map((c) => {
              const p = roto.get(t.teamId)?.[c] ?? 0;
              return [`r-${c}`, { sort: p, text: Number.isInteger(p) ? String(p) : p.toFixed(1) }];
            })),
          }
        : {}),
    },
  }));

  // Off the site's own league: the categories it scores.
  const cats = league.format
    ? careerOrder(league.categories)
    : CATS;
  const catCols: SortCol[] = [
    { key: "rank", label: "Rk", num: true },
    { key: "team", label: "Team" },
    // Ahead of the categories: it is the volume every one of them is drawn from.
    { key: "GP", label: "GP", num: true },
    ...cats.map((c) => ({ key: c, label: c, num: true })),
  ];

  const catRows: SortRow[] = standings.map((t) => {
    const gp = gpByTeam.get(t.teamId);
    const cells: Record<string, SortCell> = {
      rank: { sort: t.standing, text: String(t.standing) },
      team: { sort: t.teamName, text: t.teamName, node: <TeamLink id={t.teamId} name={t.teamName} /> },
      GP: {
        sort: gp ?? -1,
        text: gp === undefined ? "—" : gp.toLocaleString("en-US"),
      },
    };
    for (const c of cats) {
      const v = t.catTotals[c] ?? 0;
      cells[c] = {
        sort: v,
        // Rates keep three decimals, the way the legacy table printed them.
        text: c.includes("%") ? v.toFixed(3) : Math.round(v).toLocaleString("en-US"),
      };
    }
    return { id: t.teamId, highlight: t.teamId === me.id, cells };
  });

  // ESPN's own "Transaction Counter" widget: LOSS is that team's standings loss column,
  // repeated here rather than derived from a different source, so it matches Full League
  // Standings above exactly.
  const txnCols: SortCol[] = [
    { key: "team", label: "Team" },
    { key: "loss", label: "Loss", num: true },
    { key: "trade", label: "Trade", num: true },
    // "Acquisitions" is the widest header in the app and sets this column's width under
    // `table-layout: fixed`. `shortLabel` is used at <=768px only; desktop keeps the word.
    { key: "acq", label: "Acquisitions", shortLabel: "ACQ", num: true },
    { key: "drop", label: "Drop", num: true },
    { key: "activate", label: "Activate", num: true },
    { key: "ir", label: "IR", num: true },
    // Games a rostered player's NBA team played without him, injuries mostly. Not one of
    // ESPN's counter columns: it is built from each day's roster and box score.
    { key: "missed", label: "Injured Games Missed", shortLabel: "Inj Missed", num: true },
    // Games played from the bench on days with a starting spot to spare - points a
    // manager left on the table. Days with more players playing than slots don't count.
    { key: "bench", label: "Left on Bench", shortLabel: "Bench", num: true },
  ];

  if (kind === "roto") txnCols.splice(1, 1); // no weekly losses to count

  const txnRows: SortRow[] = standings.map((t) => ({
    id: t.teamId,
    highlight: t.teamId === me.id,
    cells: {
      team: { sort: t.teamName, text: t.teamName, node: <TeamLink id={t.teamId} name={t.teamName} /> },
      loss: { sort: t.losses, text: String(t.losses) },
      trade: { sort: t.trades ?? 0, text: String(t.trades ?? 0) },
      acq: { sort: t.acquisitions ?? 0, text: String(t.acquisitions ?? 0) },
      drop: { sort: t.drops ?? 0, text: String(t.drops ?? 0) },
      activate: { sort: t.moveToActive ?? 0, text: String(t.moveToActive ?? 0) },
      ir: { sort: t.moveToIR ?? 0, text: String(t.moveToIR ?? 0) },
      missed: {
        sort: t.gamesMissed ?? -1,
        text: t.gamesMissed == null ? "—" : String(t.gamesMissed),
      },
      bench: {
        sort: t.benchGames ?? -1,
        text: t.benchGames == null ? "—" : String(t.benchGames),
      },
    },
  }));

  return (
    <>
      <h1>League Stats</h1>

      <h2>Full League Standings</h2>
      {/* `sticky-2`: rank + team stay put while the figures scroll under them. Freezing
          the team alone would leave the rank floating off to the left of a frozen name. */}
      <SortableTable
        cols={standingCols}
        rows={standingRows}
        defaultKey="rank"
        defaultDesc={false}
        className="sticky-2"
      />

      {kind === "points" ? (
        <PointsScoring league={league} meId={me.id} gp={gpByTeam} />
      ) : (
      <>
      <h2>Season Category Totals</h2>
      {/* Opens on the standings rank, not on points: the table is read as "where does
          each team sit", and sorting by PTS answered a question nobody had asked yet. */}
      <SortableTable
        cols={catCols}
        rows={catRows}
        defaultKey="rank"
        defaultDesc={false}
        className="sticky-2 ls-cats"
      />
      </>
      )}

      {hasTxnCounter && (
        <>
          <h2>Transaction Counter</h2>
          {/* Opens on acquisitions, descending: the counter is read to see who worked
              the wire hardest, and alphabetical order answered nothing. */}
          {/* Only one to freeze here: this table leads with the team, not a rank. */}
          <SortableTable
            cols={txnCols}
            rows={txnRows}
            defaultKey="acq"
            defaultDesc
            className="sticky-1"
          />
        </>
      )}
    </>
  );
}
