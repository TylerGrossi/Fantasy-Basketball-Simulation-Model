"use client";

import { startingLayout } from "@/lib/gaugeSides";
import { bestLineup, poolPoints, shownPool } from "@/lib/playerPool";
import { useMemo, useState } from "react";
import type { LeagueData, PoolPlayer } from "@/lib/league";
import { teamAgg, type Agg } from "@/lib/playerPool";
import PlayerSearch from "./PlayerSearch";
import PlayerLink from "./PlayerLink";
import RecLine from "./RecLine";
import type { DynastyValues, PickWorth } from "@/lib/dynasty";

/**
 * A give-and-get trade board, then buy-low / sell-high ideas.
 *
 * The simulator leads because it is what the page is FOR; the trend lists underneath are
 * where you go for an idea when you don't already have one. Each side is a panel you build
 * by clicking names — the two dropdowns this replaces hid both rosters behind a menu, so
 * you could not see what you were trading against what.
 *
 * The verdict is deliberately not just "which pile of value is bigger". The category table
 * shows your WHOLE roster before and after, because a trade that wins on value can still
 * gut the one category you were carrying, and the all-play record is that same idea at
 * league scale — how the new roster would score against everyone every week, so schedule
 * luck stays out of it. All client-side; every click recomputes instantly.
 */

const SHIFT_CATS = ["PTS", "REB", "AST", "STL", "BLK", "3PM", "TO"] as const;

/**
 * How many of the league's best are off the buy-low list.
 *
 * A slumping superstar is not a buy-low candidate, he is just a superstar having a bad
 * month — his owner knows exactly what he has and will not sell at a discount, so listing
 * Shai or Anthony Edwards as a "target" is advice you can't act on. The same scarcity
 * premium is spelled out in the Agent's system instruction; this is the list obeying it.
 * Ranked among ROSTERED players only — a free agent is not someone you trade for.
 */
const ELITE_COUNT = 20;

/**
 * How many players count toward a team's category totals — the league's
 * ten-counted-players-per-day cap.
 *
 * Summing the WHOLE roster is what made the all-play record nonsense: rosters here run
 * from 13 to 16 players, so the comparison was 13 men's production against 16 and the
 * bigger bench won regardless of talent. VJ Maxx — the best team in the league at 68%
 * real all-play — came out 40-41-0, below .500, while the 16-man roster ranked 7th in
 * the actual standings topped the list at 54-27-0. Ranking each side's best ten removes
 * roster size from the answer and puts the order back in line with the real standings.
 */
const COUNTED = 10;

/** The most valuable players a team can count: ten here, the starting slots elsewhere. */
const lineup = (players: PoolPlayer[], n = COUNTED) =>
  [...players].sort((a, b) => b.value - a.value).slice(0, n);

const pickRow = (d: PickWorth) =>
  ({
    name: d.name,
    nbaTeam: "",
    position: d.slot ? `Pick, likely ${d.slot}` : "Pick",
    owner: d.owner,
    value: 0,
    trend: 0,
    pick: true,
  }) as unknown as PoolPlayer;
const isPick = (p: PoolPlayer) => (p as { pick?: boolean }).pick === true;
/** Best first, then the picks in draft order. */
const byWorth = (a: PoolPlayer, b: PoolPlayer) => Number(isPick(a)) - Number(isPick(b)) || b.value - a.value;
/** Long-term value that changes nothing: 1% of the best player's. */
const LEVEL = 10;

export default function TradeView({
  league,
  myTeamName,
  dynasty,
}: {
  league: LeagueData;
  myTeamName: string;
  /** Rosters carry over: long-term values, and the draft picks that can go in a deal. */
  dynasty?: DynastyValues | null;
}) {
  const players = league.seasonData.playerPool ?? [];
  // A pick is a row like any other on the board. It plays no part in this season's lineup.
  const pool = useMemo(() => [...players, ...(dynasty?.picks ?? []).map(pickRow)], [players, dynasty]);
  const [give, setGive] = useState<string[]>([]);
  const [get, setGet] = useState<string[]>([]);
  const [mineQuery, setMineQuery] = useState("");
  const [theirQuery, setTheirQuery] = useState("");
  /** "" = every other team; otherwise the one owner you're negotiating with. */
  const [withTeam, setWithTeam] = useState("");

  const byName = useMemo(() => new Map(pool.map((p) => [p.name, p])), [pool]);
  const mine = useMemo(
    () => pool.filter((p) => p.owner === myTeamName).sort(byWorth),
    [pool, myTeamName]
  );
  const theirs = useMemo(
    () =>
      pool
        .filter((p) => p.owner && p.owner !== myTeamName && p.owner !== "FA")
        .sort(byWorth),
    [pool, myTeamName]
  );
  const owners = useMemo(
    () => [...new Set(theirs.map((p) => p.owner))].sort(),
    [theirs]
  );

  const eliteNames = useMemo(
    () => new Set(theirs.slice(0, ELITE_COUNT).map((p) => p.name)),
    [theirs]
  );

  if (!pool.length) {
    return <p className="caption">No player pool data — run the data export.</p>;
  }
  if (!mine.length) {
    return <p className="caption">No rostered players found for {myTeamName}.</p>;
  }

  const giveP = give.map((n) => byName.get(n)).filter(Boolean) as PoolPlayer[];
  const getP = get.map((n) => byName.get(n)).filter(Boolean) as PoolPlayer[];

  // Both sides of the comparison are counting lineups, not whole rosters — see COUNTED.
  // It also makes the "after" honest: acquiring a star pushes your tenth man out of the
  // lineup rather than stacking his production on top of everyone else's.
  const myRosterAfter = [...mine.filter((p) => !give.includes(p.name)), ...getP];
  const points = league.format?.kind === "points";
  const layout = startingLayout(league);
  const before = teamAgg(lineup(mine));
  const after = teamAgg(lineup(myRosterAfter));
  // A points league is judged on the lineup the slots allow, before and after.
  const seated = (ps: PoolPlayer[]) => bestLineup(ps.filter((p) => !isPick(p) && (p.lineupSlot !== "IR" || get.includes(p.name))), layout);
  const seatsNow = points ? seated(mine) : [];
  const seatsNext = points ? seated(myRosterAfter) : [];
  const fpg = (ps: Array<PoolPlayer | null>) => ps.reduce((a, p) => a + (p ? shownPool(p) : 0), 0);
  const ptsShift = fpg(seatsNext) - fpg(seatsNow);
  const valOut = giveP.reduce((a, p) => a + p.value, 0);
  const valIn = getP.reduce((a, p) => a + p.value, 0);
  const net = valIn - valOut;
  // What the verdict goes by: your lineup's points in a points league, value elsewhere.
  const edge = points ? (Math.abs(ptsShift) >= 0.5 ? ptsShift : net) : net;
  const text = (p: PoolPlayer) => (points ? shownPool(p).toFixed(1) : p.value.toFixed(1));
  const sum = (ps: PoolPlayer[]) => ps.reduce((a, p) => a + shownPool(p), 0);
  const active = giveP.length > 0 || getP.length > 0;
  /** Long-term value of a player or a pick, and what the deal does to yours. */
  const pickLong = useMemo(() => new Map((dynasty?.picks ?? []).map((d) => [d.name, d.long])), [dynasty]);
  const longOf = dynasty ? (p: PoolPlayer) => pickLong.get(p.name) ?? dynasty.long[p.name] ?? 0 : undefined;
  const longSum = (ps: PoolPlayer[]) => ps.reduce((a, p) => a + (longOf?.(p) ?? 0), 0);
  const longShift = longSum(getP) - longSum(giveP);
  const nowWay = Math.abs(ptsShift) >= 0.5 ? Math.sign(ptsShift) : 0;
  /** The season's change as printed; 0 when it rounds to nothing. */
  const shown = Number(ptsShift.toFixed(1));
  const laterWay = Math.abs(longShift) >= LEVEL ? Math.sign(longShift) : 0;

  /*
   * A trade has ONE partner. The first player you take fixes whose team you are dealing
   * with, and everything downstream reads this rather than the dropdown: the search only
   * offers that roster, and the equalizer suggestions only come from it.
   *
   * Without this the board happily built a deal out of two different owners' players,
   * which is not a trade anyone can actually make — it looked like a filter default
   * ("All teams") but was really a way to produce an impossible offer.
   */
  const partner = getP[0]?.owner ?? "";
  const dealTeam = partner || withTeam;
  const theirRoster = theirs.filter((p) => !dealTeam || p.owner === dealTeam);

  /*
   * How many categories the deal improves vs hurts — the same nine rows the table shows,
   * counted once here so the headline and the table can never disagree.
   *
   * "Flat" is measured at the precision DISPLAYED (one decimal), matching ShiftRow: a
   * category that moves by 0.04 prints as "–" in the table, so counting it as a win up
   * here would be the summary contradicting the working directly beneath it.
   */
  const shiftCats = SHIFT_CATS.filter((c) => !league.format || league.categories.includes(c));
  const { catUp, catDown } = useMemo(() => {
    let up = 0;
    let down = 0;
    const tally = (now: number, next: number, lowerIsBetter = false) => {
      const d = Number((next - now).toFixed(1));
      if (d === 0) return;
      const good = lowerIsBetter ? d < 0 : d > 0;
      if (good) up += 1;
      else down += 1;
    };
    for (const c of shiftCats) tally(before[c] ?? 0, after[c] ?? 0, c === "TO");
    tally(ratio(before, "FGM", "FGA") * 100, ratio(after, "FGM", "FGA") * 100);
    tally(ratio(before, "FTM", "FTA") * 100, ratio(after, "FTM", "FTA") * 100);
    return { catUp: up, catDown: down };
  }, [before, after]);

  /** Net change in roster size — a 2-for-1 leaves a hole to fill off waivers. */
  const rosterDelta = getP.filter((p) => !isPick(p)).length - giveP.filter((p) => !isPick(p)).length;
  const rosterNow = mine.filter((p) => !isPick(p)).length;


  const toggle = (list: string[], set: (v: string[]) => void, name: string) =>
    set(list.includes(name) ? list.filter((n) => n !== name) : [...list, name]);

  /*
   * Players who would level the deal.
   *
   * The gap is `net` (positive = the trade already favours you), so the balancing move is
   * a player worth roughly that much added to the LIGHTER side — yours when you're ahead,
   * theirs when you're behind. Ranked by how close each one gets the deal to even rather
   * than by value: the point is to balance, so a 3.0 next to a 3.2 gap beats a 9.0.
   *
   * Anyone already in the deal is excluded — offering a player you have on the board is
   * how the list starts reading as noise. When you're behind, the source is the PARTNER's
   * roster, not every other team: suggesting a player the other manager doesn't own would
   * propose the same impossible multi-team deal the board now prevents.
   */
  const lead = longOf ? longShift : net;
  const equalizers = useMemo(() => {
    const gap = Math.abs(lead);
    if (!active || gap < (longOf ? LEVEL : 0.05)) return [];
    const source = lead > 0 ? mine : theirRoster;
    const chosen = new Set([...give, ...get]);
    const size = longOf ?? ((p: PoolPlayer) => p.value);
    return source
      .filter((p) => !chosen.has(p.name) && size(p) > 0)
      .map((p) => ({ p, off: Math.abs(size(p) - gap) }))
      .sort((a, b) => a.off - b.off)
      .slice(0, 5)
      .map((x) => x.p);
  }, [lead, active, mine, theirRoster, give, get]);

  // Sell high: your risers. Buy low: quality, slumping, NOT elite. Thresholds are on the
  // fifteen-category scale (2026-10-21) — 1.8x the old nine-category spread, so the old
  // 0.3 / 3.0 became 0.5 / 5.5.
  const risers = mine
    .slice()
    .sort((a, b) => b.trend - a.trend)
    .slice(0, 5)
    .filter((p) => p.trend > (points ? 1.5 : 0.5));
  const targets = theirs
    .filter((p) => p.value > (points ? 8 : 5.5) && p.trend < (points ? -1.5 : -0.5) && !eliteNames.has(p.name))
    .sort((a, b) => a.trend - b.trend)
    .slice(0, 5);

  return (
    <div className="trade-layout">
      <div className="trade-main">
      <p className="caption ctx">
        {dynasty
          ? "Build a deal by adding players and picks to each side. Long term counts from next season on; the best player is 1,000."
          : points
          ? "Build a deal by adding players to each side. It is judged on the fantasy points a game your best lineup gains or loses."
          : `Build a deal by adding players to each side. Each player carries his season value over all ${league.categories.length} categories; the deal is judged on the value that changes hands and on how your best ten's per-game category totals move.`}
      </p>
      <div className="trade-board">
        <Side
          title="You give"
          dynasty={league.format?.dynasty}
          longOf={longOf}
          subtitle={myTeamName}
          tone="out"
          pool={mine}
          selected={giveP}
          total={points ? sum(giveP) : valOut}
          onAdd={(n) => toggle(give, setGive, n)}
          onRemove={(n) => toggle(give, setGive, n)}
          onClear={() => setGive([])}
        />

        <Side
          title="You get"
          dynasty={league.format?.dynasty}
          longOf={longOf}
          subtitle={dealTeam || `pick a team`}
          tone="in"
          pool={theirRoster}
          selected={getP}
          total={points ? sum(getP) : valIn}
          onAdd={(n) => toggle(get, setGet, n)}
          onRemove={(n) => toggle(get, setGet, n)}
          onClear={() => {
            setGet([]);
            setWithTeam("");
          }}
          showOwner={false}
          filter={
            <select
              className="field field-select trade-team"
              value={dealTeam}
              /* Locked once someone is on the board: the partner is decided by who you
                 took, and silently switching teams under an existing offer would leave a
                 deal made of two different rosters. Clearing the side unlocks it. */
              disabled={!!partner}
              title={partner ? `Trading with ${partner} — clear this side to change` : undefined}
              onChange={(e) => setWithTeam(e.target.value)}
              aria-label="Trade with"
            >
              <option value="">All teams</option>
              {owners.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          }
        />
      </div>

      {/* Which way the deal leans, as one sentence between the two sides — the number is
          already above in each side's total, so this says only what it MEANS. */}
      {active && !longOf && (
        <div className={`trade-favors ${net > 0 ? "tf-you" : net < 0 ? "tf-them" : "tf-even"}`}>
          {Math.abs(net) < 0.05 ? (
            <>{points ? "An even trade" : "An even trade by value"}</>
          ) : net > 0 ? (
            <>&larr; Favors you by <strong>{net.toFixed(1)}</strong></>
          ) : (
            <>Favors the other side by <strong>{Math.abs(net).toFixed(1)}</strong> &rarr;</>
          )}
        </div>
      )}

      {/* Players to equalize: the gap is `net`, so the fix is a player worth about that
          much added to the LIGHTER side. Sorted by how close each one gets to level, not
          by value — the useful suggestion is the one that balances, not the best player. */}
      {active && equalizers.length > 0 && (
        <section className="trade-equal">
          <h3 className="trade-equal-h">
            Equalize
            <span className="tp-sub">
              add {lead > 0 ? "to your side" : "to theirs"}
            </span>
          </h3>
          <div className="trade-equal-list">
            {equalizers.map((p) => (
              <button
                key={p.name}
                type="button"
                className="teq"
                onClick={() =>
                  lead > 0 ? toggle(give, setGive, p.name) : toggle(get, setGet, p.name)
                }
                title={`Add ${p.name} to ${lead > 0 ? "your side" : "their side"}`}
              >
                <span className="teq-plus" aria-hidden="true">
                  +
                </span>
                <span className="teq-name">{p.name}</span>
                <span className="teq-val mono">{longOf ? longOf(p) : text(p)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Verdict ACROSS THE TOP, category shift underneath — the two used to sit side by
          side, which left the table in a narrow column while the verdict had a column of
          its own for three numbers. Three figures read fine as a row; the table wants the
          full width. */}
      {active ? (
        <div className="trade-result">
          {/* The trade call on one line (owner, 2026-11-03). Season value decides it; the
              category count and roster spots are the context. Within half a point either
              way is a toss-up, decided by which categories you need. */}
          <RecLine
            tone={longOf ? (nowWay + laterWay > 0 ? "go" : nowWay + laterWay < 0 ? "hold" : undefined) : edge >= 0.5 ? "go" : edge <= -0.5 ? "hold" : undefined}
            why={`${points ? "" : `${net >= 0 ? "+" : ""}${net.toFixed(1)} season value; `}${
              points
                ? `${longOf && !shown ? `your starting ${layout.length} stay level` : `your starting ${layout.length} ${ptsShift >= 0 ? "gain" : "lose"} ${Math.abs(ptsShift).toFixed(1)} fantasy points a game`}${longOf ? ` this season, and you ${longShift >= 0 ? "gain" : "lose"} ${Math.abs(longShift)} long term` : ""}`
                : `better in ${catUp} categor${catUp === 1 ? "y" : "ies"}, worse in ${catDown}`
            }${
              rosterDelta > 0
                ? `; you need ${rosterDelta} open roster spot${rosterDelta > 1 ? "s" : ""}`
                : rosterDelta < 0
                  ? `; frees ${-rosterDelta} roster spot${rosterDelta < -1 ? "s" : ""} for a pickup`
                  : ""
            }`}
          >
            {longOf
              ? nowWay * laterWay < 0
                ? nowWay > 0 ? "Accept only to win now" : "Accept only to rebuild"
                : nowWay + laterWay > 0 ? "Accept" : nowWay + laterWay < 0 ? "Decline" : "Toss-up"
              : edge >= 0.5 ? "Accept" : edge <= -0.5 ? "Decline" : "Toss-up"}
          </RecLine>
          {/*
            A row of equal tiles rather than one big number with two labels trailing after
            it. Net value keeps the emphasis (it is the headline), and the rest are the
            figures you would otherwise have to derive by reading the table underneath:
            how many categories move each way, and where the roster spots go.
          */}
          <div className="tr-verdict">
            {!points && <div className="tr-tile tr-tile-lead">
              <span className="eyebrow">Net value</span>
              <span
                className="tv-net-num mono"
                style={{ color: net > 0 ? "var(--good)" : net < 0 ? "var(--bad)" : "var(--ink)" }}
              >
                {net >= 0 ? "+" : ""}
                {net.toFixed(1)}
              </span>
              <span className="tr-count">
                {Math.abs(net) < 0.05
                  ? "even"
                  : net > 0
                    ? "in your favour"
                    : "in theirs"}
              </span>
            </div>}

            {!longOf && <div className="tr-tile">
              <span className="eyebrow">Out</span>
              <span className="tr-tile-v mono">{(points ? sum(giveP) : valOut).toFixed(1)}</span>
              <span className="tr-count">
                {giveP.length} {giveP.length === 1 ? "player" : "players"}
              </span>
            </div>}

            {!longOf && <div className="tr-tile">
              <span className="eyebrow">In</span>
              <span className="tr-tile-v mono">{(points ? sum(getP) : valIn).toFixed(1)}</span>
              <span className="tr-count">
                {getP.length} {getP.length === 1 ? "player" : "players"}
              </span>
            </div>}

            {/* The table below says which categories move; this says how many, so a deal
                can be read as "wins 6, loses 3" without counting rows by eye. */}
            <div className="tr-tile">
              {points ? (
                <>
                  <span className="eyebrow">{longOf ? "This season" : "Points a game"}</span>
                  <span className="tr-tile-v mono" style={{ color: longOf && !shown ? "var(--ink)" : ptsShift >= 0 ? "var(--good)" : "var(--bad)" }}>
                    {longOf ? (shown > 0 ? "+" : "") : ptsShift >= 0 ? "+" : ""}
                    {longOf ? shown.toFixed(1).replace("-0.0", "0.0") : ptsShift.toFixed(1)}
                  </span>
                  <span className="tr-count">{longOf ? `points a game, starting ${layout.length}` : `starting ${layout.length}`}</span>
                </>
              ) : (
                <>
                  <span className="eyebrow">Categories</span>
                  <span className="tr-tile-v mono">
                    <span style={{ color: "var(--good)" }}>{catUp}</span>
                    <span className="tr-sep">/</span>
                    <span style={{ color: "var(--bad)" }}>{catDown}</span>
                  </span>
                  <span className="tr-count">better / worse</span>
                </>
              )}
            </div>

            {longOf && (
              <div className="tr-tile">
                <span className="eyebrow">Long term</span>
                <span className="tr-tile-v mono" style={{ color: longShift > 0 ? "var(--good)" : longShift < 0 ? "var(--bad)" : "var(--ink)" }}>
                  {longShift > 0 ? "+" : ""}
                  {longShift}
                </span>
                <span className="tr-count">next season on</span>
              </div>
            )}

            <div className="tr-tile">
              <span className="eyebrow">Roster spots</span>
              <span className="tr-tile-v mono">
                {rosterDelta > 0 ? "+" : ""}
                {rosterDelta}
              </span>
              <span className="tr-count">
                {rosterNow} &rarr; {rosterNow + rosterDelta}
              </span>
            </div>
          </div>

          {points ? <LineupShift layout={layout} now={seatsNow} next={seatsNext} /> : <div className="tr-shift">
            <div className="table-scroll">
              <table className="sheet">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th className="num">Now</th>
                    <th className="num">After</th>
                    <th className="num">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {shiftCats.map((c) => (
                    <ShiftRow
                      key={c}
                      label={c}
                      now={before[c] ?? 0}
                      next={after[c] ?? 0}
                      lowerIsBetter={c === "TO"}
                    />
                  ))}
                  {(
                    [
                      ["FG%", "FGM", "FGA"],
                      ["FT%", "FTM", "FTA"],
                    ] as Array<[string, string, string]>
                  ).map(([label, made, att]) => (
                    <ShiftRow
                      key={label}
                      label={label}
                      now={ratio(before, made, att) * 100}
                      next={ratio(after, made, att) * 100}
                      pct
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>}
        </div>
      ) : (
        <div className="trade-result trade-result-idle">
          <span className="caption" style={{ margin: 0 }}>
            Pick at least one player on either side to see the verdict.
          </span>
        </div>
      )}
      </div>

      {/*
        Trends rail. Same two lists as before (they were a full-width two-up block under
        the board), moved beside the board so an idea is visible WHILE you build a deal
        rather than after scrolling past the verdict — clicking one puts the player
        straight onto the right side of the board.
      */}
      <aside className="trade-rail">
        <h2 className="trade-rail-h">Trends</h2>

        <div className="eyebrow trade-rail-sec trade-sell">Sell high — your risers</div>
        {risers.length === 0 ? (
          <p className="caption">No one clearly overperforming right now.</p>
        ) : (
          risers.map((p) => (
            <TrendLine key={p.name} p={p} good onAdd={() => toggle(give, setGive, p.name)} />
          ))
        )}

        <div className="eyebrow trade-rail-sec trade-buy">Buy low — slumping targets</div>
        {targets.length === 0 ? (
          <p className="caption">No obviously slumping quality players on other rosters.</p>
        ) : (
          targets.map((p) => (
            <TrendLine key={p.name} p={p} onAdd={() => toggle(get, setGet, p.name)} />
          ))
        )}
      </aside>
    </div>
  );
}

/** Your lineup slot by slot, before and after the deal. */
function LineupShift({ layout, now, next }: { layout: string[]; now: Array<PoolPlayer | null>; next: Array<PoolPlayer | null> }) {
  const was = new Set(now.map((p) => p?.name));
  const stays = new Set(next.map((p) => p?.name));
  const cell = (p: PoolPlayer | null, changed: boolean, color: string) => (
    <>
      <td>{p ? <span style={changed ? { color, fontWeight: 600 } : undefined}>{p.name}</span> : "Empty"}</td>
      <td className="num">{p ? shownPool(p).toFixed(1) : "—"}</td>
    </>
  );
  const total = (ps: Array<PoolPlayer | null>) => ps.reduce((a, p) => a + (p ? shownPool(p) : 0), 0).toFixed(1);
  return (
    <div className="tr-shift">
      <div className="table-scroll">
        <table className="sheet">
          <thead>
            <tr>
              <th>Slot</th>
              <th>Now</th>
              <th className="num">FP/G</th>
              <th>After</th>
              <th className="num">FP/G</th>
            </tr>
          </thead>
          <tbody>
            {layout.map((slot, i) => (
              <tr key={i}>
                <td>{slot}</td>
                {cell(now[i], !stays.has(now[i]?.name), "var(--bad)")}
                {cell(next[i], !was.has(next[i]?.name), "var(--good)")}
              </tr>
            ))}
            <tr className="rc-totals">
              <td>Total</td>
              <td />
              <td className="num">{total(now)}</td>
              <td />
              <td className="num">{total(next)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

const ratio = (a: Agg, made: string, att: string) => (a[att] ? a[made] / a[att] : 0);

/** One side of the trade: what's on the block, then everyone you could add. */
function Side({
  title,
  subtitle,
  tone,
  pool,
  selected,
  total,
  onAdd,
  onRemove,
  onClear,
  showOwner,
  filter,
  dynasty,
  longOf,
}: {
  /** A second column: what each player or pick is worth after this season. */
  longOf?: (p: PoolPlayer) => number;
  /** Players are kept for years, so a pick shows his age. */
  dynasty?: boolean;
  title: string;
  subtitle: string;
  tone: "in" | "out";
  /** Everyone eligible for this side — the search filters it; nothing is listed up front. */
  pool: PoolPlayer[];
  selected: PoolPlayer[];
  total: number;
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
  onClear: () => void;
  showOwner?: boolean;
  filter?: React.ReactNode;
}) {
  const chosen = new Set(selected.map((p) => p.name));
  // Already-picked players drop out of the search rather than sitting there as a no-op
  // that silently removes them when tapped.
  const searchable = pool.filter((p) => !chosen.has(p.name));

  return (
    <section className={`trade-panel trade-panel-${tone}`}>
      {/*
        One line of chrome, not four. This had a two-line header block, a full `<table>`
        with its own PLAYER/VALUE header row, and a separate total row — a frame heavier
        than the one or two players it usually holds. Title, subtitle and the running
        total now share a single line, and the picks are plain rows underneath.
      */}
      <header className="tp-head">
        <span className="eyebrow tp-title">{title}</span>
        <span className="tp-sub">{subtitle}</span>
        {longOf ? (
          <span className="tp-cols">
            <span className="tp-col"><span className="tr-count">FP/G</span><span className="tp-total mono">{total.toFixed(1)}</span></span>
            <span className="tp-col"><span className="tr-count">Long term</span><span className="tp-total mono">{selected.reduce((a, p) => a + longOf(p), 0)}</span></span>
          </span>
        ) : (
          <span className="tp-total mono">{total.toFixed(1)}</span>
        )}
      </header>

      <div className="tp-controls">
        <PlayerSearch
          pool={searchable}
          value=""
          onPick={onAdd}
          label={`Search players${longOf ? " and picks" : ""} to ${title.toLowerCase()}`}
          placeholder={longOf ? "Search players or picks" : undefined}
        />
        {filter}
      </div>

      <ul className="tp-picks">
        {selected.length === 0 && <li className="tp-empty">{longOf ? "Search to add players or picks." : "Search to add players."}</li>}
        {selected.map((p) => (
          <li className="tp-pick" key={p.name}>
            <span className="tp-pick-id">
              <span className="tp-pick-name">{isPick(p) ? p.name : <PlayerLink name={p.name} />}</span>
              <span className="tp-pick-meta">
                {showOwner ? p.owner : [p.nbaTeam, p.position, dynasty && p.age ? `age ${p.age}` : ""].filter(Boolean).join(" · ")}
              </span>
            </span>
            <span className="tp-pick-val mono">{isPick(p) ? "" : poolPoints([p]) ? shownPool(p).toFixed(1) : p.value.toFixed(1)}</span>
            {longOf && <span className="tp-pick-val tp-pick-long mono">{longOf(p)}</span>}
            <button
              type="button"
              className="tp-x"
              onClick={() => onRemove(p.name)}
              aria-label={`Remove ${p.name}`}
              title="Remove"
            >
              ×
            </button>
          </li>
        ))}
      </ul>

      {selected.length > 1 && (
        <button type="button" className="tp-clear" onClick={onClear}>
          Clear side
        </button>
      )}
    </section>
  );
}

function ShiftRow({
  label,
  now,
  next,
  lowerIsBetter,
  pct,
}: {
  label: string;
  now: number;
  next: number;
  lowerIsBetter?: boolean;
  pct?: boolean;
}) {
  const d = next - now;
  // Flat means "rounds to nothing at the precision shown", not "exactly zero" — a swap
  // that moves steals by 0.04 was printing a meaningless, faintly alarming "-0.0".
  const flat = Math.abs(Number(d.toFixed(1))) === 0;
  const good = lowerIsBetter ? d < 0 : d > 0;
  const color = flat ? "var(--ink-2)" : good ? "var(--good)" : "var(--bad)";
  const f = (v: number) => `${v.toFixed(1)}${pct ? "%" : ""}`;
  return (
    <tr>
      <td style={{ fontWeight: 600 }}>{label}</td>
      <td className="num" style={{ color: "var(--ink-2)" }}>
        {f(now)}
      </td>
      <td className="num">{f(next)}</td>
      <td className="num" style={{ color }}>
        {flat ? "–" : `${d >= 0 ? "+" : ""}${f(d)}`}
      </td>
    </tr>
  );
}

/** A buy-low / sell-high line that puts the player straight onto the trade board. */
function TrendLine({
  p,
  good,
  onAdd,
}: {
  p: PoolPlayer;
  good?: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="trade-line">
      {/* Name on its own line, the numbers under it. Inline, the name and the two figures
          wrapped mid-phrase at rail width ("value" on one line, "-1.8" on the next). */}
      <div className="tl-id">
        <strong className="tl-name"><PlayerLink name={p.name} /></strong>
        <span className="tl-nums">
          <span className="mono" style={{ color: good ? "var(--good)" : "var(--bad)" }}>
            {p.trend >= 0 ? "+" : ""}
            {p.trend.toFixed(1)}
          </span>{" "}
          trend &middot; {poolPoints([p]) ? "FP/G" : "value"} <span className="mono">{poolPoints([p]) ? shownPool(p).toFixed(1) : p.value.toFixed(1)}</span>
        </span>
      </div>
      <button type="button" className="chip trade-add" onClick={onAdd}>
        {good ? "Offer" : "Target"}
      </button>
    </div>
  );
}
