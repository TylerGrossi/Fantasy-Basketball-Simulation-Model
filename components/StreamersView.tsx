"use client";

import { useEffect, useMemo, useState } from "react";
import type { AcquisitionSummary, LeagueData, Matchup } from "@/lib/league";
import { sideMoments, winPctText } from "@/lib/league";
import { analyzeStreamers, type StreamerResult } from "@/lib/streamers";
import { gamesPerWeek, makeSeasonEngine, packCurrent, pickupPlayer, type SeasonPack } from "@/lib/seasonOdds";
import { dayLabel } from "@/lib/dates";
import { useMoveWindow } from "@/lib/useMoveWindow";
import { useProjectedSides } from "@/lib/useLiveSides";
import { useSettings } from "@/lib/useSettings";
import LiveBadge from "./LiveBadge";
import PlayerLink from "./PlayerLink";
import MultiSelect from "./MultiSelect";
import HelpsHurts from "./HelpsHurts";
import SortableTable, { type SortCol, type SortRow } from "./SortableTable";

/**
 * STREAMERS, reworked from scratch (owner, 2026-12-20: "hard to get numbers and answers
 * from"). One answer on top - the best move, or the one you are testing - with four
 * numbers and what it does by category. Under it, a short table of every pickup; tap a
 * row to test that move. Three controls: find a pickup, choose who to drop, and which
 * days he must play. Everything is ranked one way: this week's expected categories.
 *
 * "Keep my season safe" (on by default) only drops a player the pickup is at least as
 * good as over the rest of the season - the job the old Season / Net columns did.
 */

interface Props {
  league: LeagueData;
  matchup: Matchup;
  isHome: boolean;
  teamId: number;
  /** false = freeze on the snapshot, never fetch (?demo=1). */
  live?: boolean;
  /** This matchup's acquisitions, used of allowed. */
  acq?: AcquisitionSummary;
  /** The season engine's inputs for the playoff odds (lib/seasonOdds.ts). */
  season?: SeasonPack | null;
}

const COLS: SortCol[] = [
  { key: "add", label: "Pickup", title: "The free agent to pick up, and his NBA team." },
  { key: "days", label: "Plays", title: "The days he plays from the first day a move made now counts." },
  {
    key: "games",
    label: "Games",
    num: true,
    title: "Change in games your lineup actually starts this week: his starts, minus the drop's, minus any starter he pushes to the bench.",
  },
  { key: "win", label: "Win", num: true, title: "Change in your chance of winning this matchup, in percentage points." },
  {
    key: "cats",
    label: "Cats",
    num: true,
    title: "Change in categories you are expected to win this matchup. +0.30 is about a third of a category.",
  },
  { key: "drop", label: "Drop", title: "Who he replaces." },
];

const BEST = "__best";
const OPEN = "__open";

export default function StreamersView({
  league,
  matchup,
  isHome,
  teamId,
  live: liveEnabled = true,
  acq,
  season,
}: Props) {
  // The gauge's sides and lineup rule, so "no move" here is the win probability's number.
  const { live, you, opp, rule } = useProjectedSides(league, matchup, isHome, teamId, liveEnabled);
  const [settings, updateSettings] = useSettings();
  const protect = useMemo(() => new Set(settings.untouchables), [settings.untouchables]);
  const youMoments = useMemo(() => sideMoments(you, live.you), [you, live.you]);
  const oppMoments = useMemo(() => sideMoments(opp, live.opp), [opp, live.opp]);

  // Today, ESPN's roster lock and the days a move made now still affects (shared with the
  // Week Planner, lib/useMoveWindow.ts).
  const { today, rosterLocked, dates: moveDates, teams, slots } = useMoveWindow(league, live.gameLeft);
  const gameDates = (nbaTeam: string): string[] =>
    Object.keys(league.weekSchedule?.teams[nbaTeam] ?? {})
      .filter((d) => !today || d > today || (d === today && !rosterLocked))
      .sort();

  // Free agents: anyone on either live roster is gone, whatever the (older) export says,
  // and games left are cut to the days a move made now can still use.
  const pickupLeague = useMemo(() => {
    const taken = new Set([...(live.youToday ?? []), ...(live.oppToday ?? [])].map((t) => t.name));
    const pool = league.freeAgents.filter((fa) => !taken.has(fa.name));
    if (!today || !league.weekSchedule) return { ...league, freeAgents: pool };
    return {
      ...league,
      freeAgents: pool.map((fa) =>
        league.weekSchedule!.teams[fa.nbaTeam]
          ? { ...fa, gamesLeft: Math.min(fa.gamesLeft, gameDates(fa.nbaTeam).length) }
          : fa
      ),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [league, today, rosterLocked, live.youToday, live.oppToday]);
  const daily = useMemo(
    () => (league.weekSchedule ? { dates: moveDates, teams, slots, rule } : undefined),
    [league.weekSchedule, moveDates, teams, slots, rule]
  );
  const horizon = useMemo(
    () => ({
      weeks: Math.max(0, (league.regularSeasonWeeks ?? 0) - league.period),
      gamesPerWeek: season ? gamesPerWeek(season.inputs) : 3.5,
    }),
    [league.regularSeasonWeeks, league.period, season]
  );
  // An IR-slot player frees no bench spot, so he is never a drop.
  const irSlot = useMemo(
    () => new Set((live.youToday ?? []).filter((t) => t.slot === 13).map((t) => t.name)),
    [live.youToday]
  );

  // ---- the three controls (+ the season guard) ----
  const [query, setQuery] = useState("");
  const [dropChoice, setDropChoice] = useState(BEST);
  const [pickedDays, setPickedDays] = useState<string[]>([]);
  const [safe, setSafe] = useState(true);
  const dropChoices = useMemo(
    () =>
      [...you.players]
        .filter((p) => !irSlot.has(p.name))
        .sort((a, b) => (a.value ?? 0) - (b.value ?? 0)),
    [you.players, irSlot]
  );
  const drop = dropChoice === OPEN || dropChoices.some((p) => p.name === dropChoice) ? dropChoice : BEST;

  const { baseline, results } = useMemo(() => {
    const noDrop = new Set([...protect, ...irSlot]);
    const opts =
      drop === OPEN
        ? { hasOpenSpot: true, untouchables: new Set(you.players.map((p) => p.name)) }
        : drop === BEST
          ? { hasOpenSpot: settings.hasOpenSpot, untouchables: noDrop }
          : { onlyDrop: drop };
    return analyzeStreamers(pickupLeague, you.players, youMoments, oppMoments, {
      ...opts,
      daily,
      horizon,
      // A drop you chose yourself is yours to judge, so the season guard is off for it.
      pick: safe && drop === BEST ? "safe" : "week",
    });
  }, [pickupLeague, you.players, youMoments, oppMoments, protect, irSlot, settings.hasOpenSpot, daily, horizon, drop, safe]);

  // Days a pickup must play (owner, 2026-10-29: Fri + Sun finds who covers both nights).
  const dayOptions = moveDates.filter((d) => Object.values(league.weekSchedule?.teams ?? {}).some((t) => t[d]));
  const activeDays = pickedDays.filter((d) => dayOptions.includes(d));
  const onDays = activeDays.length
    ? results.filter((r) => {
        const plays = new Set(gameDates(r.add.nbaTeam));
        return activeDays.every((d) => plays.has(d));
      })
    : results;
  const q = foldName(query.trim());
  const listed = q ? onDays.filter((r) => foldName(r.add.name).includes(q)) : onDays;

  // ---- the answer: the move you tapped, else the best one ----
  const [picked, setPicked] = useState<string | null>(null);
  const best = onDays[0];
  const tested = onDays.find((r) => keyOf(r) === picked);
  const shown = tested ?? best;
  const isTest = !!tested && tested !== best;
  const addsLeft = acq ? Math.max(0, acq.max - acq.used) : null;

  // Playoff odds for the move on screen only: the season engine, base and with the move.
  const engine = useMemo(() => (season ? makeSeasonEngine(league, season.inputs) : null), [season, league]);
  const [odds, setOdds] = useState<{ key: string; base: number; after: number } | null>(null);
  const shownKey = shown ? keyOf(shown) : "";
  useEffect(() => {
    if (!engine || !season || !shown) return;
    const timer = setTimeout(() => {
      const exportSides = packCurrent(season);
      const oppId = matchup.homeId === teamId ? matchup.awayId : matchup.homeId;
      const future = league.period > season.inputs.currentWeek;
      const playoff = (o: ReturnType<typeof engine.run>) => o.get(teamId)?.playoff ?? 0;
      const base = playoff(engine.run({ current: future ? exportSides : { ...exportSides, [teamId]: youMoments, [oppId]: oppMoments } }));
      const nextWeek = future ? league.period : season.inputs.currentWeek + 1;
      const add = pickupPlayer(
        season.inputs,
        { name: shown.add.name, nbaTeam: shown.add.nbaTeam, avg: shown.add.avg, value: shown.add.value ?? season.players[shown.add.name]?.value ?? 0 },
        nextWeek
      );
      const after = playoff(
        engine.run({
          current: future ? exportSides : { ...exportSides, [teamId]: shown.weekMoments, [oppId]: oppMoments },
          changes: [{ teamId, drop: shown.drop ? [shown.drop.name] : [], add: [add], ...(future ? { fromWeek: league.period } : {}) }],
        })
      );
      setOdds({ key: shownKey, base, after });
    }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, shownKey, youMoments, oppMoments]);
  const shownOdds = odds && odds.key === shownKey ? odds : null;

  const anyGamesLeft = pickupLeague.freeAgents.some((f) => f.gamesLeft > 0);
  if (!anyGamesLeft) {
    return (
      <>
        <LiveBadge {...live} generatedAt={league.generatedAt} />
        <p className="caption">
          No free agent has a game left this matchup, so there is nothing to stream.
          {league.seasonOver ? " The season is over." : ""}
        </p>
      </>
    );
  }

  const signed = (v: number, dp: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(dp)}`;
  const tone = (v: number) => (v > 0.005 ? "var(--good)" : v < -0.005 ? "var(--bad)" : undefined);
  const weekdays = (team: string) => gameDates(team).map((d) => dayLabel(d).split(" ")[0]).join(" ");
  const noGain = !isTest && (!shown || shown.deltaCats <= 0);
  const outOfAdds = addsLeft === 0;

  return (
    <>
      <LiveBadge {...live} generatedAt={league.generatedAt} />

      <div className={`sx-card${noGain || outOfAdds ? " sx-hold" : ""}`}>
        <div className="sx-card-head">
          <span className="eyebrow">{isTest ? "Testing" : "Best move this week"}</span>
          {isTest && (
            <button type="button" className="dg-btn sm" onClick={() => setPicked(null)}>
              Back to best move
            </button>
          )}
        </div>
        {!shown ? (
          <p className="sx-call">No free agent fits those filters.</p>
        ) : (
          <>
            <p className="sx-call">
              {noGain ? "No move helps this week. Closest: " : ""}
              Add <PlayerLink name={shown.add.name} />{" "}
              <span className="sx-meta">
                {shown.add.nbaTeam} · {weekdays(shown.add.nbaTeam) || "no games"}
              </span>
              {shown.drop ? (
                <>
                  , drop <PlayerLink name={shown.drop.name} />
                  {!protect.has(shown.drop.name) && (
                    <button
                      type="button"
                      className="dg-btn sm sx-protect"
                      title="Never suggest dropping him again (shared with the Week Planner and Settings)"
                      onClick={() => {
                        updateSettings({ untouchables: [...settings.untouchables, shown.drop!.name] });
                        setPicked(null);
                      }}
                    >
                      Protect {shown.drop.name}
                    </button>
                  )}
                </>
              ) : (
                " into your open spot"
              )}
            </p>
            <div className="metrics metrics-slim sx-tiles">
              <Tile
                label="Win chance"
                value={winPctText(shown.win)}
                sub={`${signed(shown.deltaWinPct, 1)} pts`}
                color={tone(shown.deltaWinPct)}
              />
              <Tile
                label="Expected cats"
                value={(baseline.expectedCats + shown.deltaCats).toFixed(2)}
                sub={signed(shown.deltaCats, 2)}
                color={tone(shown.deltaCats)}
              />
              <Tile
                label="Games started"
                value={signed(shown.netGames, Number.isInteger(shown.netGames) ? 0 : 1)}
                sub="this week"
                color={tone(shown.netGames)}
              />
              <Tile
                label="Playoff odds"
                value={shownOdds ? `${shownOdds.after.toFixed(1)}%` : season ? "…" : "—"}
                sub={shownOdds ? `${signed(shownOdds.after - shownOdds.base, 1)} pts` : ""}
                color={shownOdds ? tone(shownOdds.after - shownOdds.base) : undefined}
              />
            </div>
            <HelpsHurts league={league} before={youMoments} after={shown.weekMoments} opp={oppMoments} />
            <p className="sx-note">
              {acq ? `${acq.used} of ${acq.max} adds used this week${outOfAdds ? ", none left" : ""}. ` : ""}
              {rosterLocked ? "Today's games have started, so a move counts from tomorrow. " : ""}
              {shown.drop && shown.seasonCost > 0.005
                ? `${shown.drop.name} is the better player over the season (${signed(-shown.seasonCost, 2)} cats).`
                : ""}
            </p>
          </>
        )}
      </div>

      <div className="sx-controls">
        <label className="sx-ctl">
          <span className="eyebrow">Find a pickup</span>
          <input
            type="search"
            className="field"
            placeholder="Name"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="sx-ctl">
          <span className="eyebrow">Drop</span>
          <select
            className="field field-select"
            value={drop}
            onChange={(e) => {
              setDropChoice(e.target.value);
              setPicked(null);
            }}
          >
            <option value={BEST}>Best drop for each</option>
            <option value={OPEN}>Open roster spot</option>
            {dropChoices.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
                {protect.has(p.name) ? " (protected)" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="sx-ctl">
          <span className="eyebrow">Must play</span>
          <MultiSelect
            label="Days"
            options={dayOptions.map(dayLabel)}
            selected={activeDays.map(dayLabel)}
            onChange={(labels) => {
              setPickedDays(dayOptions.filter((d) => labels.includes(dayLabel(d))));
              setPicked(null);
            }}
          />
        </div>
        {drop === BEST && (
          <label className="check sx-safe" title="Only drop a player the pickup is at least as good as over the rest of the season">
            <input type="checkbox" checked={safe} onChange={(e) => setSafe(e.target.checked)} />
            Keep my season safe
          </label>
        )}
      </div>

      <SortableTable
        scrollClassName="st-scroll"
        className="st-table sx-table"
        defaultKey="cats"
        cols={COLS}
        onRowClick={(id) => setPicked(String(id))}
        selectedId={shown ? keyOf(shown) : null}
        rows={listed.map(
          (r): SortRow => ({
            id: keyOf(r),
            cells: {
              add: {
                sort: r.add.name,
                text: r.add.name,
                node: (
                  <>
                    <PlayerLink name={r.add.name} /> <span className="sx-meta">{r.add.nbaTeam}</span>
                  </>
                ),
              },
              days: {
                sort: gameDates(r.add.nbaTeam).join(" ") || "~",
                text: weekdays(r.add.nbaTeam) || "—",
              },
              games: { sort: r.netGames, text: signed(r.netGames, Number.isInteger(r.netGames) ? 0 : 1), color: tone(r.netGames) },
              win: { sort: r.deltaWinPct, text: signed(r.deltaWinPct, 1), color: tone(r.deltaWinPct) },
              cats: { sort: r.deltaCats, text: signed(r.deltaCats, 2), color: tone(r.deltaCats) },
              drop: { sort: r.drop?.name ?? "", text: r.drop?.name ?? "open spot" },
            },
          })
        )}
      />
      {listed.length === 0 && (
        <p className="caption">
          {q ? `No free agent named "${query.trim()}" fits.` : activeDays.length ? `No free agent plays on all of ${activeDays.map(dayLabel).join(", ")}.` : "No move to show."}
        </p>
      )}
    </>
  );
}

const keyOf = (r: StreamerResult) => `${r.add.name}|${r.drop?.name ?? ""}`;

/** Lower case, accents off: "jokic" finds Jokić. */
const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function Tile({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="metric">
      <div className="eyebrow">{label}</div>
      <div className="metric-value mono" style={color ? { color } : undefined}>
        {value}
      </div>
      <div className="metric-delta mono">{sub || "\u00a0"}</div>
    </div>
  );
}
