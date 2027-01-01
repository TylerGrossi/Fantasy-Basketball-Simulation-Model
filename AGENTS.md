# AGENTS.md — guide for AI coding agents

This file orients an AI agent (Claude Code, etc.) working in this repo. Read it
before making changes. Human-facing setup lives in [README.md](README.md).

---

## The migration is COMPLETE — one app, one engine

This project started as a Streamlit app. That app has been **retired and deleted**
(2026-08-10): no more `legacy/`, no more `render.yaml`, no more Render deploy. What's
here now:

```
app/             Next.js pages + app/api/live, app/api/agent (the whole product)
components/      React components
lib/             probability.ts (the client-side maths), league.ts, loadLeague.ts, …
scripts/         build_data.py and friends — export public/data/*.json from engine/
engine/          the calculation engine — no UI, importable by any script above:
                   config.py    constants + ESPN credentials
                   data.py      ESPN connection, NBA schedule, games-left counting
                   simulation.py  the 15-category simulation, streamers, bench, playoffs
                   season.py    season-level functions (standings, power rankings,
                                schedules, player pool) the export calls directly
public/data/     generated JSON (checked in; regenerate with `npm run data`)
```

**Why the Streamlit app is gone, not just superseded:** Streamlit Community Cloud's
badge covered the mobile header, and Render's free tier was 0.1 CPU with a 15-minute
spin-down. The Next.js app deploys to Vercel free, where a static page has no cold
start and no CPU ceiling — and once it reached feature parity there was no reason to
keep maintaining two front ends.

**`engine/` is an EXTRACTION, not a copy.** `config.py`, `data.py` and `simulation.py`
moved out of the old Streamlit app verbatim (data.py had its three `@st.cache_data`
decorators swapped for `functools.lru_cache` — Streamlit is no longer a dependency
anywhere in this repo). `engine/season.py` is new: it holds the seven functions
`scripts/build_data.py` actually calls (`get_player_pool`, `get_season_stats`, …), lifted
out of the old `streamlit_app.py` after an AST scan proved every one of them was pure —
zero `st.*` calls in their bodies. The extraction was verified by running the export
before and after and diffing `league.json` byte-for-byte (every field but
`generatedAt`, which always differs, and the small set of fields ESPN's own live feeds
naturally drift on between two runs minutes apart — ADP, player ages, and the
unseeded Monte Carlo's `championshipProb`). See `engine/season.py`'s module docstring.

**A large chunk of this file (roughly "Layout shell" through "Gotchas", below) is an
archival engineering log of the deleted Streamlit app** — CSS cascade traps in
`styles.py`, `st.fragment` behavior, Streamlit's own DOM quirks. None of it describes
`app/`, `components/`, `lib/`, or `engine/`. It's kept for institutional memory (some of
the underlying lessons — no charting library, closed-form Monte Carlo over per-game
draws, one pooled HTTP session — still hold and now live in `engine/simulation.py` and
`engine/data.py`), but treat any `legacy/...` path inside it as **git history, not the
working tree**. The **"Traps already hit here"** section right below this one is the
current, working list for the app you're actually looking at.

### The architecture that makes the new version work

Data is split into two tiers, because a team's projected category total is
`mu = current_total + Σ(avg × games_left)` and `sd` depends only on the projection:

- **SLOW** (`scripts/build_data.py`, scheduled): player averages, games left, variances →
  `public/data/league.json`. **~722 KB** as of 2026-08-04 — it was 47 KB when this was
  written and has grown with the season tables, the transaction feed and (the big one)
  three seasons of per-player career history for the draft projection. Nothing reads all
  of it: `trimLeague` gates the heavy sections per page, so check payload with
  `curl -s <url> | wc -c` rather than assuming the file size is the cost.
- **LIVE** (`app/api/live`, per request): current banked totals. One ESPN call. Current
  totals are certain, so they shift the mean and add **no** uncertainty — which is exactly
  why the expensive half is cacheable.

**All probability maths runs in the browser** (`lib/probability.ts`), from 56 numbers
(14 stats × mu/sd × 2 teams). Each category is a normal, so per-category odds are a
closed form. The number of categories won is drawn with the categories **correlated**
(2026-10-21): a Gaussian copula over 10,000 fixed, seeded draws using
`CATEGORY_CORRELATION` from the export — FGM, FGA, PTS, 3PM and 3PA move together, and
counting them as independent made the live number overconfident. Exports without the
matrix fall back to the exact independent Poisson-binomial. ~0.17 ms per evaluation; the
streamers page ranks on expected categories (unaffected by correlation) and runs the
correlated draw only for each free agent's best move.

**The uncertainty constants are measured, not tuned** — `CATEGORY_VARIANCE` (per-game
noise), `PROJECTION_ERROR` (the average itself being wrong; adds `(games·avg·err)²`, so a
player's variance is **not additive over games** — change his games by swapping his whole
moments, never by subtracting the difference) and `CATEGORY_CORRELATION`, all in
`engine/config.py` and all printed by `node scripts/measure_variance.mjs` from the archived
box scores. Rerun it on a newer season rather than hand-editing the numbers.

**`SHOT_CORRELATION` (2026-11-09)** - made vs attempted, per ratio category, measured on
team-week forecast misses (FG 0.78, FT 0.93, 3P 0.77); exported as `shotCorrelation` and
used by `ratioMoments` in lib/probability.ts (the projection table's 10-90% ranges reuse it).
Before it the delta method treated them as independent: an FT% range read 60-100% and every
shooting category leaned toward 50/50.

**WEEK TERM (2026-11-09) - what nobody can know before the games are played.** The
per-player spreads (CATEGORY_VARIANCE, PROJECTION_ERROR) are measured GIVEN the games played,
so injuries, rest, pickups, drops and returns during a week were in nothing: Monday read 96%
on weeks the favourite then lost. `WEEK_UNCERTAINTY` (config.py, measured by section 4 of the
measure script: 13-21% CV of the team-week total) is added as (cv x REST-of-week projection)^2
- big on Monday, gone by Sunday - by `withWeekTerm` (lib/league.ts) on the gauge's sides,
once, so the gauge, Streamers, planner, logs and the season engine's weeks (`sumWeeks`) all
carry it. It is kept apart in `Moments.wk` / `TeamSide.projWk` because it moves made and
attempted together: `ratioMoments` leaves it out (FG%/FT%/3P% unchanged) and `subtractMoments`
keeps it (it is the side's, not a player's). SEASON_TEAM_SIGMA was re-measured on top of it
(0.456 -> 0.320). Re-scoring the 12 logged forecasts: Brier 0.235 -> 0.221, log loss 0.715 ->
0.637 (coin flip 0.693); week 3's 96% upset reads 85%.

**WEEK CORRELATION (2026-11-21) - the week term moves the categories TOGETHER.** Even with
the week term, pre-week matchups read 96-98% and lost: each category was calibrated, but the
copula drew the week term's share of every margin with CATEGORY_CORRELATION, which is measured
GIVEN the games played (REB~AST 0.18). The week term is mostly games - a short-handed week
costs REB, AST, PTS and the rest at once (2026-27 team-week misses: REB~AST 0.53, mean 0.33).
`WEEK_CORRELATION` (config.py, section 4b of the measure script: a one-factor fit, loadings
0.93-0.99 for most counting stats, BLK 0.45, TW 0.78; ratio rows identity) is exported as
`weekCorrelation`, and `correlatedWins` draws each margin as a*Zbase + b*Zweek with
b = `weekShare` (the week term's share of the margin's spread: 0 for ratios, 0 once the week
is played). With no week term the draw is byte-identical to before. lib/seasonOdds.ts does the
same per (sim, slot) (a second draw array: engine build ~335 -> ~620 ms at 4,000 sims).
Out of sample (measured on 2025-26, scored on 2026-27 weeks 1-4 with the week term added):
log loss 1.000 as logged -> 0.776 week term -> 0.744 with this; Brier 0.309 -> 0.268. Week 4's
98.3% reads 84%, week 3's 96.0% 83%.

**THE MINUTES PROJECTION (owner, 2026-11-21) replaces 0.7 x last-30 + 0.3 x season** in
every projection (engine/data.py `blend_season_last30`, all callers unchanged): per-minute
production with a 42-day half-life x projected minutes (0.2 last-7-day + 0.2 last-15-day +
0.6 season MPG), applied as the season line x per-stat rate ratio x minutes ratio so the
early-season prior blend stays. ESPN's season/last-30/15/7 splits all carry MIN; the
decayed rate is built from their differences. Backtest on 2025-26 (same player-weeks for
every model, % lower squared miss than season-to-date): weeks 4-19 70/30 -2.84, this +1.05;
fantasy playoffs 70/30 +14.91, this +14.07 (a season-rate-only version scored +2.50 there -
late-season recent production matters, so the rate decays). Injured teammates' minutes
were tested and NOT redistributed (no weekly gain even with perfect knowledge). The
measure script emulates this projection; every measured constant was re-measured on it
(projection error down for most stats, SEASON_TEAM_SIGMA 0.320 -> 0.330).

**HISTORY IS REGRADED (owner, 2026-11-21).** lib/predictions.ts now scores every logged entry
with the CURRENT model (correlations, shot correlation, week correlation) and adds the week
term to entries logged before it existed - the owner wanted old weeks on the new maths. What
stays fixed is each entry's MOMENTS (rosters, averages, games, written before the week), so
a regraded number is still no hindsight. The constants stored with entries remain as an
audit trail but are not read. Logged weeks 1-4 regraded: log loss 0.753, Brier 0.271.

**WHERE THE 8-17% WENT (2026-11-21).** Every team's actual week ran 8-17% below its pre-week
mean in weeks 1-4 (actual/logged PTS 0.889). Split player by player against gamelogs.json:
GAMES 0.948 (ACTIVE players played 93% of projected counted games, DAY_TO_DAY 68%, OUT 55%)
and PER-GAME RATE 0.957 - but the rate gap was the early-season prior running hot and faded
by week (0.905, 0.929, 0.984, 1.006); the games gap did not (0.886-0.916 every week). Fixed by
Will They Play for every player (below).

**Schedule GP, current week (owner, 2026-12-06: "the same logic as the current matchup").**
Games played so far + Current Matchup's games LEFT (today's games stay left until played),
live in components/ScheduleLiveWeek.tsx: ESPN's live GP (`youLines`, and `homeGp`/`awayGp`
per matchup from /api/live) + the gauge's live sides; other teams via League Home's
remainingSide. lib/weekGames.ts gives the export's snapshot of the same two numbers for
the first paint. Replaced an 18:00 ET cut-off guess that dropped tonight's games from the
evening exports. WeekSchedule's GL column waits for today's date (no whole-week first
paint); its xGL total sums the rows shown.

**WEEK % = THE WEEK MODEL, ALWAYS (owner, 2026-12-06).** "When we are showing a week % to
win they should always follow the week model even if its in the future." Every week's win
% and expected cats - current or future, any page - is the gauge pipeline
(gaugeSides `projectedSides` -> `matchupOutcome`). Future weeks: lib/futureWeek.ts
`futureWeekOutcome` (the preview's own gauge), so Schedule's row N and
`/scoreboard?period=N` print the same number. Never show the season engine's `projWeeks`
as a week's odds; it is still exported but nothing on the site reads it.

**ONE SEASON ENGINE (2026-11-09) - every SEASON number comes from `lib/seasonOdds.ts`.**
The Playoffs page, League/Team odds, projected records, Streamers' and Recent Moves'
playoff/title change all run it (owner, 2026-12-06: playoff and title odds keep this
model). Its weeks differ from the week model's on purpose: every counted game played (no
Will They Play), top 10 by value on crowded days, plus the season strength shift. Before, a Python Monte Carlo (spread each team-week by
the per-GAME cv: every future week ~50%) and a lighter TS model (3.5 games a week for
everyone) disagreed; the Python one (`simulate_playoff_probabilities`) is RETIRED - not
called, kept only until the TS engine has run a season.
- **Inputs from Python** (`season_inputs` in engine/simulation.py -> `seasonData.seasonInputs`):
  every rostered player's blended line, league value and injury-aware game DAYS per
  remaining week (playoff weeks too), the schedule, records, all-play strength, bracket
  state, NBA teams' days (for pickups). No maths in Python.
- **xCats + future-week preview (owner, 2026-12-06).** The Schedule shows each future week's
  week-model `expectedCats` as an expected score ("7.0-8.0", no tag) instead of the modal score ("proj 10-5" read as a predicted result
  and could sit beside a 47% win). The current week shows the live `expectedCats`.
  - **A future week IS the current-week page (owner: "if we show the same stuff, just
    show that").** `/scoreboard?period=N` (regular season; future weeks are in the week
    picker) builds that week as if current (lib/futureWeek.ts `buildFutureWeek`: rosters
    from `seasonInputs`, `gamesLeft` = `countedGames`, `nbaGamesLeft` = his injury-aware
    days, `weekSchedule` from `seasonInputs.weekSchedules`, free agents' games that week,
    that week's Will They Play as `availability`, nothing banked, `period` = that week) and runs the SAME page code
    with nothing live. Its sides' `projMu` are CERTAIN games (playerMoments), like the
    export's current week: the gauge's `applyAvailability` applies Will They Play. Building
    them with rowMoments counted it twice (fixed 2026-12-06: week 8 read 58.1%, now 49.8%).
    The Schedule's future rows come from this same build (`futureWeekOutcome`, verified
    equal for weeks 8-12).
    Status on a future week is the EXPECTED one (`expectedStatus`, owner 2026-12-06):
    today's ESPN status against when he is back - a rostered player's from his own
    injury-aware days (so it never disagrees with his games), a free agent's from ESPN's
    expected return (`availabilityReturn`, server-only) - shown with "exp." / "exp. back
    M/D" (`statusNote`, `.ws-st-exp`). `injured` on a future row = fewer injury-aware days than
    his team's games (his own days, never the 13-spot cut); a healthy player outside the
    13 active spots gets `capped` (his playable dates): the grid strikes those games
    through as not counting, and he is not in Injuries. Day-to-day shows nothing a week ahead. Free agents'
    games that week follow the export's roster rule (healthy/DTD all, else from the
    return date, none without one). The one difference: no scoreboard or box score (owner,
    2026-12-06) - the top section is MatchupDeck with only the Schedule and Roster tabs
    (`box` omitted).
    MatchupView `preview` hides the week-so-far chart.
  - **The page root is keyed by period** (`<LiveSeed key={period}>`): the week picker
    navigates client-side, and without a remount every client section kept its state, so
    week 8 showed the current week's banked totals (13.1 cats, opponent 0 games).
  - **GL / xGL on the Schedule grid AND the Roster tab, current and future weeks**. Grid
    GL = days still to play he can play (not greyed out as out / IR). xGL per player
    `playerExpectedGames` (lib/league.ts; starts still to play x Will They Play + bench
    fill, on the win probability's sides) and the side total, which equals Matchup Odds'
    xGames. Future weeks use Will They Play too (owner, 2026-12-06: "if the 76ers play a
    back-to-back we know Embiid sits one"): scripts/injury/score.py `score_ahead` chains
    the look-ahead on from this week through every later regular-season week (back-to-
    backs, rest habit, usual rate; ESPN Out = 0 before the return date, a clean streak
    from it) -> `ahead` per player in availability.json -> `league.availabilityAhead`
    (server only; trimLeague drops it) -> that week's rows as the future league's
    `availability`. Week 8 xGL 26.00 -> 23.50. The look-ahead was tested one game ahead,
    so weeks out it is closer to his usual rate than a sharp call; Embiid's second-night
    rest is still under-predicted (66% vs 75% on 12/30; README: 64% predicted, 44% real).
  - Future weeks also drop Bench Strategy (and its nav link) and the grid's crowded-days
    line (`preview` on LiveWeekSchedule/WeekSchedule); Matchup Odds goes two-up
    (`.three-up.two-up`: gauge + distribution across the width).
  - GL/xGL totals on the grid footer only (the Roster's were removed, owner 2026-12-06);
    xGL to two decimals. The
    Roster's "GL (counted)" now comes from the SAME recounted sides as the grid
    (LiveRosters `withCounted`), current week too - it used the export's by-value rule,
    so the two tabs sat different players on one crowded day (Allen vs Curry).
  - `seasonInputs.weekSchedules` (engine/simulation.py season_inputs): every remaining
    week's dates + NBA games with opponent labels. Older exports fall back to offsets
    from the current week's start labelled "GAME".
  - Streamers' playoff/title odds on a preview: this week stays the export's and the move
    applies from the previewed week (`RosterChange.fromWeek` in lib/seasonOdds.ts).
  - Current-week GP on the Schedule = banked + left, with the box export's day counted as
    unplayed before 6 PM ET (lib/weekGames.ts; a 5 AM export used to drop that day's games
    from both halves).
- **The caps are applied in the engine** (`countedGames`: 13 active by value, idle last;
  10 starters a day by value) - never baked into exported counts, or a pickup plays as a
  14th man (a streamer read +24 title points). Ported from `_roster_for_projection_caps` /
  `_accumulate_counted_games_by_day`; 95% of player-weeks match the old Python counts, the
  rest because value is now league-referenced (as the gauge's lineup counts already were).
- **Model**: team-week = sum of `playerMoments` at counted games (a two-week round sums a
  player's games first); per-category odds = `categoryProbabilities`; categories drawn
  jointly through the gauge's copula (`choleskyFactor`); one team shift per simulated
  season, N(0, `SEASON_TEAM_SIGMA`) on the probit (measured: 0.456, split-half - see the
  measure script); no playoff "upset" multiplier (owner: dropped); standings by win %,
  then all-play; 1v4 / 2v3; draws fixed per (sim, slot) so a move's delta is the move.
- **This week = the gauge's sides**: `lib/gaugeSides.ts` is the gauge pipeline as plain
  functions (the hooks wrap it). The export's Node step (`npm run season` ->
  scripts/node/season.ts, compiled to .cache/node) builds every matchup's sides (owner's
  view for the owner's matchup, `observerSides` for the rest; lineups from the pool's
  `lineupSlot`) -> `seasonData.currentWeekSides`, then runs the engine (8,000 seasons, ~1s)
  -> `playoffOdds`. Browser pages use the same sides, swapping in their own live matchup.
- **Pipeline**: build_data.py -> score.py -> `npm run season` -> `build_data.py
  --record-logs` (the logs record `currentWeekSides`, so a logged number IS the gauge's).
  `npm run data` chains the same locally (it calls `python`; use a Python with the
  engine's requirements).
- Not unified: lib/seasonSim.ts (the draft-night season sim, a frozen preseason model).

### League formats (2026-12-28)

Settings can switch the whole site to another league or scoring format: a preset, one typed in, a
public ESPN league or a Sleeper NBA league (their own teams and matchups). The pick is the
`fbb_format` cookie. **No cookie, on the owner's device = his league, on the code path it always had:
`league.format` is undefined and every page prints what it printed before.** Keep it that way: any
format branch must be `if (league.format)`. Anyone else's first visit: see "Visitors' leagues".

- `lib/format.ts` is the one place for presets, weights, wording (`words()`) and which pages a
  format hides (`hiddenPages()`). Never write "cats" on a page without `words()`.
- A points league adds one stat, `FPTS`, to the end of every stat vector. It moves through the
  same means and variances as PTS; only `matchupOutcome` treats it as the whole result. There,
  `expectedCats` holds projected points.
- `lib/formatLeague.ts` rebuilds the export for a format (values, standings, luck, power, odds)
  from the same weekly totals. `lib/sleeper.ts` builds the same shape from Sleeper's API.
- One-game weeks (Sleeper Lock-In) are `lib/oneGame.ts`: a player is worth his best use of the
  games left, and a game is locked when it beats what waiting is worth.
  Streamers and the Week Planner keep their grids there, but seat the week once
  (`seatWeek` in `lib/planner.ts`) and count points gained instead of starts.
- **Pages are built per format, not relabelled** (owner, 2026-12-28: "a points league does not care
  about categories"). A points league shows fantasy points: no category tables, shading or z-scores.
  `value` stays points above replacement inside; print it with `shownValue()` / `valueText()`. The
  points pages are `PointsRecap`, `PointsWeek`, `PointsScoring`, `SeasonPoints`, `GameSpread`; roto is
  `lib/roto.ts` and `RotoRankings`. Other category formats show only the categories they score.
- **Dynasty trades** (`lib/dynasty.ts`, Sleeper dynasty leagues only). The Trade page shows two effects:
  this season (the starting lineup's points) and long term (next season on, best player = 1,000).
  A player is worth his points above the league's last starter, over the next 6 seasons, each
  counting 75% of the one before. Ages are ESPN's (`build_data.py`), else Sleeper's. `AGING` was measured on
  the pool's own history: +10% a year at 20, flat at 26-27, -6% at 32, -10% at 36. Picks are worth the last three
  rookie classes by slot; 2027 slots lean 70% on roster strength, 2028 35%, 2029 on the average.
  Against RotoWire's October 2026 top 150 (a general ranking) the order agrees at 0.79 with this season counted.
- FPTS's `weekUncertainty` in `lib/formatLeague.ts` is set from finished weeks against the logged
  pre-week forecasts. Measure again before changing it.
- Sleeper's `game_mode` numbers are not documented. `oneGameWeeks()` in `lib/sleeper.ts` goes by the
  finished weeks' scores first and `game_mode` only when there are none.
- `/api/live` and `/api/gameday` are cached by URL, so the format goes in the URL as `fmt`.
- `npm run check:formats` rebuilds the owner's league from scratch and must match the export.
  Run it after touching any of these files, `probability.ts`, `percentiles.ts` or `seasonOdds.ts`.

### Traps already hit here — don't repeat them

- **Never guess ESPN stat ids.** A wrong id does not error, it reads as a column of
  **zeros**, silently turning a category loss into a tie (TW is 43, not 38 — 38 is
  triple-doubles; the scoreboard read 10-4-1 instead of 10-5-0). `build_data.py` derives
  them from espn-api's own `STATS_MAP` and fails loudly if one is missing.
- **`scoreByStat` values are objects** `{score, result, rank}`, not numbers.
- **ESPN's `matchupPeriodId` is not the app's period.** Playoff rounds span two scoring
  periods, so the app's "period 23" is ESPN matchupPeriodId 21. `app/api/live` resolves
  exact → league's `currentMatchupPeriod` → the team's latest, and reports which it used.
- **Wide tables must scroll inside `.table-scroll`**, never widen the page. When auditing
  overflow, exclude descendants of that box or you get false positives.
- **`current` and `projMu` in the snapshot are a MATCHED PAIR.** The live fetch replaces
  `current` but not the projection. Against a hand-made or stale snapshot that produces an
  impossible state — the FINAL score alongside games still to play — and every derived
  number turns to nonsense (it briefly made the streamer page recommend dropping Nikola
  Jokic). `?demo=1` freezes the snapshot and skips the fetch; use it whenever testing with
  a fabricated in-season fixture, and never compare a reading taken before the live fetch
  with one taken after.
- **Never pass the whole `league` object to a client component.** Anything a server
  component hands a client component is serialised into the page payload. Passing `league`
  put the entire 258 KB export into the HTML of every interactive page — /player-value
  shipped **405 KB**, /scoreboard 314 KB, against 23 KB for a pure server page. Use
  `trimLeague(league, {...})` in `lib/loadLeague.ts` to declare what that page actually
  needs; it returns the same shape with the rest emptied, so component signatures don't
  change. Measured saving across the app: **2.08 MB, 62%**. Check with
  `curl -s <url> | wc -c` after adding any client component.
- **A probability is not an outcome.** Once the season is over, the bracket sim puts the
  two finalists near 50/50 — so the Playoffs page would read "51%" for the team that
  actually won. The Streamlit page sidestepped this by showing the real result instead.
  The Next version shows the model's numbers AND a banner naming the actual champion,
  because silently swapping in the outcome makes the model look prescient and silently
  showing 51% makes it look wrong. Watch for this anywhere a projection outlives the
  event it was projecting.
- **Never run `next dev` and `next build` against the same `.next`.** They clobber each
  other's chunks and you get `Cannot find module './331.js'` 500s on every page, which
  looks like a code bug and isn't. `rm -rf .next && npm run build`. Check for a stray dev
  server before starting another one — `EADDRINUSE` on 3000 means the old process is still
  serving stale code.
- **OneDrive produces the SAME symptoms with no second process involved.** The repo lives
  in a synced folder, and OneDrive dehydrates build output into cloud placeholders and drops
  files mid-build, so a server that started cleanly starts 500ing on every route with
  `Cannot find module './611.js'` or `ENOENT: routes-manifest.json`. Tell them apart by
  attributes, not by the message: `Get-ChildItem .next -Recurse -Force -File | ? Attributes
  -match ReparsePoint` — any hits mean OneDrive, not a stale build. Pinning `.next` ("always
  keep on this device") stopped the dehydration but NOT the uploads: OneDrive still locked
  each new file to sync it, so `next dev` died mid-compile with `EBUSY: resource busy or
  locked` and pages hung or never loaded, with OneDrive burning ~2 cores (2026-10-20). So
  `scripts/ensure-dist.mjs` (wired to `predev`/`prebuild`) now makes `.next` a **junction**
  to `%LOCALAPPDATA%\fbbsim-build\.next`, which OneDrive never sees, with a second junction
  `fbbsim-build\node_modules` → the project's `node_modules`. That second link is what makes
  it work where a plain out-of-project distDir failed: Node resolves the
  `require('react/…')` calls Next emits by walking up from the output file, and without it
  every route 500s with `Cannot find module 'react/jsx-runtime'`. If the junction can't be
  made it falls back to the pin. Just run `npm run dev`, never `npx next dev`, or this step
  is skipped. Deleting `.next` is safe: the next `npm run dev` re-creates the link.

### Phase status

Done: repo split, `build_data.py` (matchups, free agents, season-wide data), the TS
engine + cross-language tests, and **nine pages** — Scoreboard, Matchup, Roster,
Streamers, Bench, Season, Schedule, Rankings, Playoffs.

**Feature parity reached** at 18 routes — plus the desktop header (with Stats/Tools
dropdowns) and the full mobile pattern. The Agent chat page was the last gap.

**Mobile navigation is INDEX-AND-DRILL** (rebuilt 2026-08-09; the market research and the
three rejected alternatives are in the study artifact). No top header. A fixed bottom icon
bar of five sections, and This Week / Season / Tools open a **contents screen** —
`/browse/[section]` (`app/browse`, `components/SectionIndex.tsx`) — where every row names a
page, says what it answers, and carries the figure that page exists to report ("Rankings ·
#1 · no change"). A page opens from there under a sticky 45px back row (`.crumb` in
Nav.tsx) naming its index. **Home and Agent are unchanged**: Home already is an index (the
tile grid) and Agent is one page.

What this replaced, so it does not come back: a fixed strip of text links across the top,
`overflow-x: auto`. It carried **twelve items on Season and showed about five**, so
History's last three pages needed a swipe nothing prompted; it cost 56px of every screen in
the section; and it was fixed, so every page's top padding had to know about it
(`body:has(.sub-row) .page`). The index shows all twelve at once. The desktop header is
untouched — `flat` in `lib/nav.ts` still drives it, and only `sections` changed.

Two consequences worth knowing: `Section.landing` for those three is now their INDEX, not a
chosen first page (so the old "chase the first surviving page" rule is gone), and
`SEASON_PAGES` sets `group: "History"` instead of prefixing five labels with `"History: "`.

**Now at 23 routes**, i.e. ahead of the Streamlit app. Added since parity: Lineup, Cheat
Sheets, League Rosters, Recent Moves, Draft Guide. Four are not in every menu and all four
switches are in `lib/nav.ts` — **Draft Guide** is hidden everywhere (its projection model
is mid-rebuild; see `docs/FEATURE-IDEAS.md` E1 for the three known defects), **Playoff
Odds** is in-season only, and **Season Summary** and **Lineup** are desktop-only. Hidden
from the menus never means disabled: every one still renders at its URL.

**Four pages ship BOTH layouts** (2026-08-10, owner request). The phone-shaped rebuilds of
2026-08-09 were right on a phone and wrong on a laptop, so each of those pages now renders
its app layout and its web layout and lets the 767px breakpoint pick — `.only-app` /
`.only-web` in `globals.css`, whose comment block is the reference. Put the class on a
**bare wrapper div**: the two rules sit near the top of the file, so a later
`display: grid` on the same element would win on source order and leak the phone layout
onto desktop.

| Page | `.only-app` | `.only-web` |
| --- | --- | --- |
| `/history` | 2-tile strip + `SeasonShelf` | 5-tile strip + `SeasonsTable` |
| `/history/matchups` | `MatchupFeed` (scores feed) | `MatchupsTable` (sortable, 9 cols) |
| `/league-rosters` | `FilterBar` + the picked team | all ten cards, season value, no controls |
| `/season` | 3 KPIs that follow the ladder tap | 4 KPIs, fixed on your team |

The desktop halves live where they always did — `CareerHistoryView.tsx` for the two History
tables, and inside `LeagueRostersView` / `SeasonSummaryView` for the other two. The chart
on `/history`, the ladder-vs-table on `/season` (`.pr-ladder` / `.pr-table-wrap`, already
switched) and everything else on those pages is rendered **once**; only the blocks in the
table above are duplicated.

**Export fields added 2026-08-04** (all in `lib/league.ts`): `playerPool[].lineupSlot` and
`.acquisitionType` (League Rosters), `.history` — up to three seasons of per-game lines
*including minutes*, which nothing else in the export carries — plus `rosterSlots`,
`seasonData.recentMoves`, and `standings[].moveToActive` / `.moveToIR`.

**`acquisitionType` gotcha:** this league returns `ADD` for a wire pickup, **not**
`FREEAGENCY`. Mapping only the obvious names silently blanked 45 of 142 rostered players.
`acquisition_label()` in `build_data.py` title-cases anything unrecognised instead of
dropping it, so the next unknown code shows up as itself rather than vanishing.

**`PoolPlayer.owner` has the same shape of trap, and its own doc comment is wrong about
it.** The comment says a free agent carries `""` or `"Waivers"`; this export writes
**`"FA"`**. Excluding the documented markers counted all 289 pool players as rostered
(the Season index read "289 rostered" under ten teams of thirteen). **Count by matching a
team name from `league.teams`, never by excluding a free-agent marker** — an allowlist
built from the same export cannot go stale when ESPN invents a new code. Correct answer
is 142.

**~290 per-athlete requests is affordable.** The old assumption that per-player fan-out
was too expensive for the pipeline is false: `fetch_player_history` fetches all 289 in
**1.9s** with an 8-worker `ThreadPoolExecutor`, failing per player rather than per run.
Copy that shape — it unblocks anything needing per-player detail at pool scale.

### The Agent (`/agent`, `app/api/agent`)

Same design as the Streamlit assistant: **the LLM never does the basketball maths.** It
picks a tool, `lib/agentTools.ts` returns real numbers out of `league.json`, and Gemini
narrates a recommendation grounded in them. Tools ported one-for-one from the Python
(`lookup_player`, `list_players`, `compare_players`, `team_category_ranks`, `team_roster`,
`list_teams`, `power_rankings`, `web_search`), and the system instruction — including the
long trade-realism paragraph, which is what stops it proposing two-good-players for a
superstar — is carried over verbatim.

- **`lib/gemini.ts` talks REST over `fetch`; there is no SDK dependency.** The tool loop
  and the free-tier **model rotation** (`GEMINI_MODELS`, 429 → next model, every turn
  restarts at the top of the chain) are written out, mirroring `legacy/assistant.py`.
- **Gemini's SSE separator is `\r\n\r\n`, not `\n\n`.** Splitting on `\n\n` matches
  nothing, every event stays in the buffer, and the stream looks empty — which surfaces as
  "no model could be reached" while the API is answering perfectly. Cost an hour; split on
  `/\r?\n\r?\n/`.
- **Gemini 3 requires `thoughtSignature` to be echoed back.** The part carrying a function
  call comes with an opaque signature, and the follow-up request is rejected without it.
  Never rebuild a model part by hand — push the part object through untouched.
- **Google Search grounding cannot be combined with function declarations** in one
  request, so `web_search` runs as its own isolated grounded call underneath a tool the
  chat sees as ordinary.
- **The route is STATELESS**: the client posts the whole conversation each turn. Serverless
  has nowhere to keep a live chat object. Tool calls are not carried across turns, only
  the visible messages.
- The key is `GEMINI_API_KEY` (server-only, written by `npm run env` from
  `engine/config_secrets.py`). Without it every other page still works and `/agent` says
  what is missing rather than failing on send.
- Replies render through `components/Markdown.tsx`, a small renderer that emits React
  **elements**. Do not swap in a markdown-to-HTML library: model output is untrusted, and
  `dangerouslySetInnerHTML` would make every reply an injection surface.

### Owner only (`lib/owner.ts`, `/owner`)

The site is for anyone, so what is the owner's alone sits behind one key (owner, 2027-01-01: "My history
shouldn't be on the site for other people"). `OWNER_KEY` is a Vercel environment variable; typing it on
`/owner` gives that device a year-long httpOnly cookie derived from it (`isOwner()`). No `OWNER_KEY`, no
owner: private pages stay closed. Covered: the five `/history` pages, their menu entries
(`OWNER_PAGES`), who owned a player in past seasons, the Agent (his Gemini quota), `/api/sync` (everyone
else's Settings stay in their browser) and every read made with his ESPN login. The draft pages and `/api/draft/*` too: his
draft league, FantasyPros and Hashtag ranks, and blurbs ESPN wrote. `/data/*` redirects home, because files
in `public/` are otherwise downloadable: serve anything the browser needs from a route. What the site keeps
about visitors is on `/privacy`; change that page with anything that changes it.

### Visitors' leagues (`lib/visitorLeague.ts`, `lib/espnLeague.ts`, `lib/sampleLeague.ts`)

Visitors paste a public ESPN league link, and new ones are asked for their league instead of seeing the
owner's (owner, 2027-01-01: "Build it"). The rules:

- **The owner's league never reaches anyone else.** `loadLeague()` gives a visitor their league or the
  made-up sample; `loadHome()` is his, so a page or public route never returns it. His box scores, logs and
  forecasts load only when `onHome()`. `/api/live` and `/api/lineup` with no visitor's league need his device.
- **A visitor's league is read with no login, his included** (`lib/espnFetch.ts`), so only leagues ESPN shows
  everyone load. A refusal is shown in plain words and remembered; a 403 or 429 stops every visitor's read for
  ten minutes. Never add a way round one.
- `espnLeague()` turns ESPN's JSON into teams, weeks and results; `sampleLeague()` invents them;
  `buildVisitorLeague()` puts either on the export's players and NBA schedule, and `applyFormat` scores it.
  Live scores use the same `/api/live`, with `fmt=espn:<id>:<team>` in the URL, one ESPN read a minute.
- A points league's stats are not in ESPN's answer, only its score, so it shows `FPTS` alone for past weeks.
  Player lines for past weeks and the transaction log are not read: those pages and sections are hidden
  (`hiddenPages()`, `format.leagueId`).
- A league that won't load sends a visitor to Settings, which says why. It never falls back to other teams.
- `npm run check:visitors` builds every scoring type from an invented ESPN answer and fails if a team, manager
  or league name of the owner's is anywhere in the result. Run it after touching any of this.

### The MCP server (`/api/mcp`, `lib/mcp/`)

A read-only MCP server for Claude (owner, 2026-12-28: "its own mcp that I can use in claude", separate
from the Agent). Built like Puck Engine's: hand-written stateless JSON-RPC over POST, no SDK, public,
120 tool calls an hour per hashed IP and league (Claude on the web calls from a few shared addresses) (Upstash when configured, else instance memory). The cookies the
pages read become arguments: `league` takes a league link, its id or the format cookie's codec, and `team`
a team name. With no league it asks for one, except at the owner's private address (`?key=`, `mcpKey` in
`lib/owner.ts`, shown on `/owner`), which answers about his. `lib/mcp/context.ts`
`weekOf` is lib/usePlanPrep.ts as plain functions (live seed -> projectedSides -> preparePlan), so a
tool and its page run the same code. The Trade Simulator's verdict lives in components/TradeView.tsx,
so `evaluate_trade` carries a port of it: change one, change the other.

The **Tools** pages (Player Card, Player Value, Compare, Power Rankings, Playoff Odds,
Trade Simulator) were re-matched to their Streamlit originals: Player Value is the ranked
`.pv-list` card list (value bar, trend chip, expandable ESPN-style card) with the same six
filters, Player Card has the bio header and value tiles, Compare has the diverging-bar
head-to-head, and Trade has Buy Low / Sell High plus the all-play record and the
before/after category table. Shared helpers live in `lib/playerPool.ts` (status mapping,
headshot, category aggregates) — port of the legacy `_player_status` / `_team_agg` /
`_cat9_record` family; keep the four views reading from it rather than re-deriving.

**The per-player "Last 10 games" log and the Player Card bio are fetched CLIENT-SIDE**
(`components/GameLog.tsx`, `usePlayerBio`) from ESPN's public CORS-enabled
`site.web.api.espn.com` endpoints, on open, with a module-level cache — exactly the
trade-off `_PV_GAMELOG_SCRIPT` made in Streamlit. Pre-fetching them into the export would
be ~290 extra ESPN round trips per build for detail almost nobody opens. For the same
reason the Player Value cards only MOUNT their body once the row is opened; rendering all
289 cards up front added ~80 KB of HTML for nothing.

The Player Card's **Career** tab (`components/CareerStats.tsx`, `lib/careerStats.ts`) is
the same pattern, fetched only when the tab opens: ESPN's `/athletes/{id}/stats` for the
counting table (all 15 categories), then per season the core API's PER, team totals (for
USG% / AST%) and the game log (for TW). Older ESPN game logs are missing games, so TW is
starred, not scaled, when the log has fewer games than GP.

**The nav is SEASONAL.** `navFor(seasonOver)` in `lib/nav.ts` drops every href in
`IN_SEASON_ONLY` (currently `/playoffs`) from the desktop dropdowns and the mobile
indexes once the season is over, and Home swaps its fourth card from Playoff Odds to
Power Rankings — a forecast page has nothing to forecast in July, and a permanent link to
one is how a 50/50 number gets read as a verdict on a finished bracket. The **route stays
reachable**, and `sectionFor` / `pageLabelFor` deliberately still use the UNFILTERED
sections so a direct visit to /playoffs in the offseason still gets a named back row
pointing at its section index. The same rule governs the index FIGURES: the This Week
index shows the model's win probability while there are games left and the RESULT once
the week is final, rather than a 100% that restates the row above it. `seasonOver` reaches the
client `Nav` as a **boolean prop from the root layout** (`app/layout.tsx` is now `async`
and calls `loadLeague`) — never the league object, which would land in the payload of
every page. The statically prerendered pages bake the flag in at build time, so
**regenerate the export and rebuild together** (`npm run data && npm run build`).

**"Add to Home Screen" is configured in TWO places that must stay in sync.** Android reads
`app/manifest.ts` (`short_name` is the label under the icon, `name` only shows in install
prompts); **iOS reads neither the manifest's name nor `<title>`** — it takes the label from
`apple-mobile-web-app-title`, set via `metadata.appleWebApp.title` in `app/layout.tsx`, and
the icon from `app/apple-icon.png`. Both currently say **"FBB Sim"** while the browser tab
keeps the full title. Icons are generated by `scripts/make_icons.py` (180 for Apple, 192/512
for the manifest), a port of `legacy/assets/make_touch_icon.py` — keep its two constraints:
opaque background and a generous safe margin, because iOS applies its own squircle mask and
a design sitting flush to the edge gets cropped.
**December icons (owner, 2026-12-07):** `scripts/make_winter_icons.py` rewrites the same four
icon files from `assets/logo-source-winter.png` (the Santa-hat mark, hat tipped left). Unlike
the header logo, the icons can't follow the month on their own (a phone keeps the icon it got
at "Add to Home Screen"), so **in January run `python scripts/make_icons.py`** to restore the
plain set, then rebuild.

The Playoff Odds table itself has three shapes and all three are live code: regular
season (seed columns `#1*`–`#4*`, No Playoffs, Playoff % + American odds), bracket
underway (Advance % / Champ %, rows filtered to teams still alive), and finals set
(collapses to the two finalists under a "Championship" heading, as the Streamlit page
did). Only the last one is reachable from the real offseason export — to exercise the
other two, swap in a synthetic export (see the fixture note below).

Settings are real, not decorative: the team choice is a COOKIE (`lib/team.ts`) because
every page resolves the team while server-rendering — localStorage would arrive too late
and the first paint would show the wrong team. Protected players and the open-spot flag
are localStorage (`lib/useSettings.ts`), which is what makes them survive a restart; the
Streamlit version kept them in server session state and a free-tier spin-down wiped them
every 15 minutes.

**Season-wide data is computed by the LEGACY module, not reimplemented.**
`build_season()` in `build_data.py` imports `streamlit_app` (works outside a Streamlit
runtime — `st.*` calls no-op with warnings) and calls `get_season_stats`,
`get_power_rankings`, `get_team_schedule_data` and `get_playoff_probabilities`. Those are
hundreds of lines of verified all-play / bracket logic and a second copy would drift. It
is imported lazily and every step is guarded, so a failure degrades to "no season data"
rather than losing the matchup export. Costs ~13s (playoff sim is ~6s of it).

**`LeagueData.season` is the YEAR; `LeagueData.seasonData` is the season-wide object.**
They collided on the first attempt — don't merge them.

**Testing in the offseason:** the season is over, so every live path sits in its empty
state against real data. `scripts/`-adjacent helper `fixture.py` (in the agent scratchpad,
not committed) swaps `public/data/league.json` between the real export and a synthetic
mid-week fixture. **Always view a fixture with `?demo=1`** — see the matched-pair trap
above.

**Streamers runs entirely client-side** (`lib/streamers.ts`): every (pick up, drop) pair
is moment arithmetic plus the Poisson-binomial DP, so a 1,274-scenario sweep takes 13.5ms
and re-runs instantly on every toggle. Verified against an independent Python
implementation on the real league data: identical top-10 pickups AND drops, baseline
agreeing to 1.1e-7.

**SCHEDULE-FIRST REWORK (owner, 2026-12-20, third try: "I like the schedule, but I don't
like the way we test people"; no category table).** Modelled on the
schedule-grid tools (Hashtag Basketball's streaming grid, Basketball Monster / Rotowire
schedule grids, Ottoneu's schedule view). Streamers is free agents x days: each cell says if
he would START for you that night, day headers show your open lineup spots and filter on
tap, rows end in Starts, Win (pts), Δ Value, Δ Playoff and the drop (`pick: "safe"` when "Keep my season safe"
is on), and Try puts him on the planner grid. The Week Planner is the grid: Optimize, Clear,
"Try a player" and Options up top under four KPI tiles, the plan as one line per move, and try-outs as dashed
rows (day + drop selects, starts and win before -> after, Add to plan). Both read
`lib/usePlanPrep.ts`, so every number comes from `evaluatePlan`; try-outs are shared in
memory by `lib/tryouts.ts`. The rework dropped the planner's tiles and the owner asked for the
original four back (2027-01-01): Started games, Expected cats, Win chance, Moves, each against
making no moves. Labels follow the format through `words()`: projected points in a points league,
"Games to pick from" in a one-game week. Streamers still has none.
**Δ Value / Δ Playoff (owner, 2027-01-01)** are for the row's own drop: the pickup's `value`
less the drop's for the weeks ahead (his season-engine value: an OUT player's line THIS week is
cut down and read every pickup as an upgrade; not Player Value's season-only scale; an open spot
counts as 0), and the season engine's change in your playoff chance in points
(`lib/useMoveOdds.ts`: starts when the table is near the screen, the rows showing first, one
~20 ms run per task; hidden in the playoffs). Numeric headers: `.th-sort` carries the cells'
right padding and the caret goes BEFORE the label, so a label ends where its numbers end.
In a points league Δ Value reads Δ FP/G (an open spot counts the pickup's full FP/G). Δ Playoff also
hides where every team makes the playoffs.

**Bench** (`lib/bench.ts`) reuses the same subtraction: play-all vs bench-all, plus a
per-player "what if they sat" column the Streamlit version never had (it only did the
all-or-nothing form). "Sit" means the player misses ALL remaining games in the window —
the export carries games-left over the whole window, not a per-day schedule, so a literal
"bench today" is not expressible with this data.

**Crowded days** (`lib/crowdedDays.ts`, bottom of the Bench section, 2026-11-03) DOES work
per day: on each plannable day (`useMoveWindow`) where more players have a game than there
are slots, it brute-forces every choice of who sits (C(n,k), a few hundred at most) and
scores each with the planner's moment swap, other days held at the default by-value
lineup. Shows the recommended sits on one header line (the by-value default is still computed —
`defaultCats`/`defaultWin` — but no longer printed, owner 2026-11-03), each player's one-game value
(cats / win %, can be negative) and the cost of flipping his call. Ties keep the default.
The Schedule grid (`components/WeekSchedule.tsx`) greys the SAME sits, through the shared
hook `lib/useCrowdedDays.ts` (both sides, each scored against the other); a played day
falls back to `legalStarters` (legal by-value). Who can play a future day is `rosterDays`
(injury-aware: out all week = no games, expected back = his last games), never "healthy
today". POSITIONS ARE ENFORCED: only lineups that legally fill `rosterSlots` (PG..C, G, F, UTIL x3)
count, eligibility from the pool's `eligibleSlots` (passed from `app/scoreboard/page.tsx`,
your roster only); a "crowded" day includes one where positions, not the count, bind. The
default is the legal by-value lineup, and the projection is re-based on it for every day.
Days scored independently.

**Caveat that applies to BOTH Streamers and Bench:** the analysis optimises THIS MATCHUP ONLY.
A player with no games left this week costs nothing to drop, so the engine will happily
suggest dropping a star who is resting. That is correct for the objective it is given and
wrong for the season — which is what the "Protect from dropping" chips are for. Consider
persisting them (localStorage) rather than resetting each visit.

**Week Planner** (`#planner` on Current Matchup; `lib/planner.ts` + `components/WeekPlanner.tsx`,
2026-10-29) is the owner's add/drop spreadsheet made automatic: a list of moves
`{date, add, drop}` applied to the live roster, re-seated DAY BY DAY under the slot cap,
scored with the Streamers arithmetic (swap each changed player's whole moments) so its
cats / win numbers agree with the rest of the page. Optimize = greedy best move, then a
re-pick pass; it keeps any moves already entered, and it finds chains (stream A Thu, drop
A Sun for B). BRIDGES (owner, 2026-11-25): a move already in the plan that drops P on day D
can take a streamer in front of it - Optimize may add S earlier dropping P and change that
move's drop to S ("Sat: add streamer, drop Holiday; Sun: add Jenkins, drop streamer"). It
edits the owner's own move's DROP only (same player out, same pickup, same day). The Add
field has a name search over every pickup (accent-insensitive). Verified: the empty plan reproduces the baseline exactly, and the 1-move
optimum matches brute force over every FA x day x drop on the real export, both
objectives. Each move has an IMPACT panel (owner, 2026-11-21, `MoveImpact`): games each
player gains/loses, a "Helps / Hurts" line (win-chance points per category), and a 3-column
table of ONLY the categories that move (add vs drop per game, win chance before -> after);
unchanged ones collapse to one line. No sideways scroll on a phone (checked at 390px).
LONG TERM / MUST WIN (owner, 2026-11-21; `PlanHorizon`, long term the default, stored with
the plan): Optimize scores this week only, so with a day left it would drop a star with no
games remaining (it built Sengun 6.5 -> John Collins -4.7). Long term lets it drop a roster
player only for a pickup at least as good LONG TERM (lib/longTermValue.ts: this season's
games plus last season's at half weight and the one before at a quarter, scored on the
Player Value scale - Herro 1.79 -> 5.77, Podziemski 3.12 -> 1.35, Embiid 4.43 -> 9.19), plus
its own pickups. Computed on the SERVER in app/scoreboard/page.tsx for your roster and the
free agents only, because the page's trimmed league has no player pool. (First tries:
"best free agent + 1.5" let Embiid go; "+ 0" still traded Herro for Podziemski on season
value.) Must win: anyone not protected. Manual moves are never restricted.
Today / roster lock / plannable days come from `lib/useMoveWindow.ts`, which
Streamers also uses — keep it the one place that rule lives. The plan persists in
localStorage (`fbb.planner.v1`, one entry for the current season:week:team). IR: a player
in ESPN's IR slot today (live `lineupSlotId` 13) is inactive until an `activate` move,
which needs a drop like an add but does NOT count against the acquisition limit; his
games are taken out of the planner's baseline. CROSS-DEVICE: the plan and Settings
(keepers, open spot) also save to Upstash Redis through `app/api/sync` (`lib/remoteSync.ts`;
keys `settings` and `plan:<season>:<period>:<team>`, plans expire after 30 days). The
server copy wins on load and on every return to the page; localStorage is first paint and
the offline copy. With no `KV_REST_API_URL`/`KV_REST_API_TOKEN` the route says
`{configured:false}` and everything stays local — that is the dev default, and what anyone but
the owner gets (`lib/owner.ts`). Known gaps:
positional slot eligibility (count-only cap, like the projection), waiver delays, and the
season cost of a drop (hence "Never drop my top N" plus the shared Protect chips).

---

## What this project is

Analytics for one ESPN Fantasy Basketball league (head-to-head, category scoring). It
pulls data from ESPN via the `espn-api` package, projects the rest of a matchup week, and
reports win probability, category breakdowns, streamer pickups, bench decisions, league
standings, and playoff/championship odds.

**One front end.** The **Next.js app** (`app/`, `components/`, `lib/`) is the whole
product. New features belong there unless there is a specific reason otherwise.

Single owner, and his league comes first. It is a personal tool that others can use, not a product — favor clarity
and correctness over generality.

## Repo map — `engine/`

The calculation engine: no UI, no Streamlit, importable by any script in `scripts/`
via `sys.path.insert(0, ROOT / "engine")`. See the migration note at the top of this
file for how it got this shape.

| File | Role |
|------|------|
| [config.py](engine/config.py) | Constants **and ESPN credentials** (league id, cookies, default team), plus category variance and NBA team maps. |
| [data.py](engine/data.py) | ESPN connection, roster/matchup/box-score fetch, NBA schedule scraping, and **games-left counting** (injury-aware, IR-aware, 10-per-day cap). |
| [simulation.py](engine/simulation.py) | Simulation engine: per-team category sim, matchup comparison, streamer analysis, bench strategy, league stats, playoff bracket. |
| [season.py](engine/season.py) | Season-level functions `scripts/build_data.py` calls directly: player pool + 15-category value, season stats, power rankings, team schedules, playoff probabilities. Extracted from the old Streamlit app — see its module docstring. |
| `config_secrets.py` | Real ESPN cookies + Gemini key. Gitignored; copy `config_secrets.example.py` to make your own. |
| `Old Models/` (repo root, not under `engine/`) | The original single-file version. Historical reference; do not edit or import. |

## Run & verify

```bash
npm install
npm run setup        # writes .env.local + generates public/data/*.json (needs engine/config_secrets.py)
npm run dev          # http://localhost:3000
```

**Never run `next dev` and `next build` against the same `.next` — see the OneDrive /
stale-process trap in "Traps already hit here" above; it is the single most common way
a verification session goes sideways.** The clean way to boot a production build for
Selenium (what every layout change in this file was actually verified against):

```bash
npm run build
npx next start -p 3000 &
sleep 8 && curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/
# stop it — on Windows `pkill` is unavailable; use PowerShell:
#   Get-NetTCPConnection -LocalPort 3000 -State Listen |
#     Select-Object -Expand OwningProcess -Unique |
#     ForEach-Object { Stop-Process -Id $_ -Force }
```

`npm run typecheck` (tsc) and `npm run build` first, always — a change that doesn't
compile fails loudly here rather than 40 tool calls later. **For anything visual — the
header, the bottom nav, table scroll, "does it fit without scrolling" — verify in a
real browser: Selenium is installed (`webdriver.Edge`, headless).** Drive the running
app, click nav by text or `href`, and read geometry with `execute_script` (element
`getBoundingClientRect`, computed styles) or `save_screenshot` — HTTP 200 alone only
proves the page booted, not that it renders correctly. Use `mobileEmulation` device
metrics (390×844 phone, 768×1024 iPad, 1400×950 desktop) rather than just resizing the
window, since several layouts are CSS-switched on `@media (max-width: 767px)` and a
plain resize doesn't always match what `deviceMetrics.mobile: true` triggers.

The Python export can be exercised without touching `public/data/`:
`python scripts/build_data.py --check` validates a full run and writes nothing.

## Configuration — creds stay in code, not the UI

ESPN connection details (`ESPN_LEAGUE_ID`, `ESPN_S2`, `ESPN_SWID`,
`ESPN_SEASON_YEAR`, `DEFAULT_TEAM_NAME`, `DEFAULT_TEAM_ID`) live in
[config.py](engine/config.py). **Do not add them back as UI inputs.** *Which team* is chosen
on the **Settings** page and *which week* in the **This Week** left rail — never the
creds. `DEFAULT_TEAM_NAME` is currently `"VJ Maxx"` (the league champion). Team names
come from the API and are resolved to an id with `data.resolve_team_id`.

**Will They Play (owner, 2026-11-03)** - `/will-they-play` under Tools: each player's chance of
playing each game left this week, from two trained models (official NBA injury reports +
ESPN box scores, 2018-26). Everything - data, training, results, retraining, traps - is in
[scripts/injury/README.md](scripts/injury/README.md). Scored in CI by `scripts/injury/score.py`
(a `continue-on-error` step in refresh-data.yml) into `public/data/availability.json`.
IN THE PROJECTIONS - EVERY PLAYER since 2026-11-21 (owner; it was players WITH DOUBT only,
option b of 2026-11-03, so healthy players projected every game). Week 4 test: healthy
players played 93% of projected counted games and the model said 92% (doubtful 81% / 81%);
counted games 350 projected / 313 played / 307 with every chance (per-team miss 4.6 -> 3.5;
with bench fill on crowded days 2.5). BENCH FILL (owner, 2026-11-21) is built in
lib/lineupCount.ts `benchFillDay`: per crowded day still to set, 200 seeded draws of who
plays (Will They Play), re-seated in the same priority (the day's starters, then the bench by
value, positions checked); a benched player's share of draws where he is seated is added as
availabilityMoments games and reported as `PlayerRow.benchFill` (in the moments, NOT in
`gamesLeft`). Only the recount's sides carry it (gauge, observerSides -> season engine's this
week and the logs). ~20 ms per crowded day per side. The matchup tiles show Games left
(You/Opp) and xGames (You/Opp; WTP chances + bench fill). Live, rest-of-week totals drop ~5%. Not re-measured yet:
WEEK_UNCERTAINTY still holds some of this spread (slight double count, errs underconfident),
and the season engine's FUTURE weeks still play healthy players every game.
loadLeague attaches `league.availability` (`availabilityRows`), `useLiveSides`
runs `applyAvailability` (their games become likely: `availabilityMoments`, expected games
+ the variance of not knowing whether he plays), and every swap (Streamers, Bench, planner,
crowded days) uses `rowMoments`, which subtracts exactly what was added. THE LOGS TOO (2026-11-09): the pre-week forecast and winprob-log
readings record the gauge's own sides (`seasonData.currentWeekSides`, written by the Node
season step after Will They Play is scored) plus the scoring constants they used
(variance, projectionError, shotCorrelation, categoryCorrelation, weekCorrelation) as an audit
trail; since 2026-11-21 lib/predictions.ts scores every entry with the CURRENT model instead
(see HISTORY IS REGRADED above). Week
4's forecast had read 49.1% against a first live 84.6%; re-recorded this way it equals the
gauge. Everything reads availability through `lib/leagueAttach.ts normaliseLeague`, the
pages and the Node step alike.
LIVE BETWEEN EXPORTS (owner, 2026-12-11: "everything should be as live as possible"). The
models only learn a game's outcome from the next export's box scores, up to 2 h late
(McDaniels read 59% Saturday on Friday morning from a Wednesday miss; he played Thursday).
score.py `next_game_branches` writes each player's rest-of-week + `ahead` chances both ways
after his NEXT game (`branches.played`: streak 0; `branches.missed`: streak + 1); on every
server render `loadAvailability` -> lib/liveAvailability.ts reads that game's final NBA box
score (ESPN site API, matched by athlete id = pool `playerId`) and swaps the branch in, with
a factor "Played Thu 12/10 (since the last update)". Branches are stripped before anything
leaves the server. Fails soft to the export (3 s cap). Pages update on load, not on the 90 s
client poll. availability.json roughly doubled (~360 -> ~750 KB) with the branches.
COUNTED GAMES ARE CAPPED (2026-12-11): remainingSide scales `gamesLeft` by schedule when a
game is played (which game the export capped is not recorded), so a player can carry a
phantom fraction; lib/lineupCount.ts `recount` caps each player at his window starts + his
scheduled games outside the window (Allen read xGL 1.36 on a one-game week). It can still
UNDER-count (the capped game was the one played) - the real fix is recording the capped
dates in the export.

**Weekly Recap (`/recap`, owner 2026-11-09)** - a finished week league-wide: every matchup
(final score, all 15 categories, PRE-WEEK win % from predictions.json, an Upset tag when the
side under 50% won), all-play + luck (`weeklyAllPlay`), category leaders, top players (the
week's per-game `makeValuer` value, >= 2 GP, beside season value), risers/fallers (week minus
season value), best single games by Game Score (`makeGameValuer`, as Game Day scores a final).
Logic in lib/weekRecap.ts, page in app/recap; League menu after Schedule, and the phone's
Season index. Owner chose NO weekly WPA. Day-by-day lines come from the new
`public/data/gamelogs.json`: written by build_data from the SAME per-day mRoster reads as
`fetch_daily_counts` (no extra requests), counted (non-bench, non-IR) lines only, FINISHED
weeks only (so it changes once a week), days assigned to weeks BY DATE via the league
calendar - ESPN's `matchupPeriods` lists matchup ids, not scoring days. Verified: the days
sum to boxscores.json's weekly totals for all 337 player-weeks. Phones hide the secondary
columns (`.wr-hide-sm`) instead of scrolling sideways.

**No WPA on the site (owner, 2026-11-09).** A per-player Game Day WPA column/chip was built
and then REMOVED at the owner's request (did not like how it worked or looked) - do not
re-add it unasked. The header's "+X tonight" (`nightImpact`, lib/gamedayImpact.ts) runs on the HEADLINE's own sides (useProjectedSides:
injury odds + who starts), tonight undone with `shiftGames`; before tip-off "tonight" is
exactly zero. (Tip-off used to be rebuilt from plain export sides, so it read a change
before any game started.)

**Model review fixes (2026-11-09)** - kept here so they do not come back:
- **Re-seat swaps start from the projection's own count.** `shiftGames` (lib/league.ts)
  swaps M(held) -> M(held + delta), `held` = the games the side already counts (gamesLeft;
  0 for a pickup or an IR player). Streamers, the planner and crowded days used to swap
  from the WINDOW's started games, which differ once today is locked (~5x the leftover
  variance on a sit). lineupCount.ts always did it right.
- **`availProbs` repeats the LAST known chance** for counted games beyond the dated rows
  (it clamped to index 0 and repeated the earliest). Python `_avail_probs` matches.
- **The gauge's IR rule**: a player in an IR slot today scores nothing until activated
  (lib/lineupCount.ts), as the planner and crowded days always counted it.
- One copy each: `RATIO_PAIRS` (lib/probability.ts) and `playerRank` (lib/league.ts).

**Who starts, in the win probability (owner, 2026-11-03).** On each crowded day still to set,
the WIN PROBABILITY counts your team's Bench recommendation and the opponent's ESPN lineup
(starters with a game; empty starting spots filled from his bench by value), positions
checked - `lib/lineupCount.ts`, through `useProjectedSides` / `useLiveWin` (gauge, odds,
projections, League Home, Game Day, Schedule, Bench play-vs-sit, Streamers, the planner).
Streamers and the planner re-seat your week per move with the SAME rule (`lib/seatRule.ts`
`seatDay`: positions checked, the recommendation's sits placed last), passed as `rule`
from `useProjectedSides` - with no move it reproduces the recount, so their 'no move' IS
the gauge (verified 96.9% = 96.9%, 2026-11-03). The crowded-day ANALYSIS is the one place
that keeps the export baseline (top 10 by value): it is what produces the recommendation.
Rostered players' positions ride on `league.eligibility` (loadLeague).

**Recommendations and context (owner, 2026-11-03).** A section that makes a call shows it
as ONE line through `components/RecLine.tsx`: "Recommend: <call> (<numbers behind it>)",
optionally led by a date ("Wed 11/4; Recommend: Sit ..."). Live on: Bench (play vs sit,
crowded days), Streamers (top move by Net, or "No move"),
Category analysis ("Focus:" the 30-70% categories), Trade (Accept / Decline / Toss-up at
+-0.5 value). A short "how it is computed" caption sits above where it helps,
class `caption ctx`. Both `.rec-line` and `.ctx` are hidden on phones (<=767px), shown
on desktop and iPad. The owner removed the captions from the three matchup charts (win
probability, score distribution, this week) and from Category analysis (the Focus line
stays) - don't add them back.

## Design system — "Analyst Sheet" (do not drift from this)

Light, print-inspired, restrained. The owner explicitly dislikes flashy / "AI-slop"
looks and **emoji** — use none. Icons are inline SVG React components in
`components/Icons.tsx`, not a font — the Streamlit app's self-hosted Bootstrap Icons
font (`assets/icon_font.py`) did not survive the port; do not reintroduce a `bi-*`
class or a CDN icon font here. Keep it calm.

| Token | Value | Use |
|-------|-------|-----|
| Paper / Card / Surface-2 | `#F4F3EF` / `#FCFBF8` / `#F1EFE9` | backgrounds |
| Ink / Ink-2 / Ink-3 | `#1B1D22` / `#6A6E79` / `#9A9DA6` | text |
| Line | `#DEDBD3` | hairline borders |
| Cobalt | `#2F6FED` | primary accent; **your team** |
| Clay | `#E06A3B` | secondary/warnings; **opponent** |
| Good / Bad | `#2E7D46` / `#C0392B` | won / lost a category |

Type: system grotesk (`system-ui, 'Segoe UI', Helvetica, Arial`) for text, and
**monospace tabular figures** (`ui-monospace, Consolas`) for every number. Rules:
hairline dividers, no gradients on data, no uppercase shouting, no rainbow icons
(all `.bi` are forced to one cobalt via CSS), no emoji.

When you change colors, change them in the **two** places that carry the palette:
`styles.py` (CSS) and `.streamlit/config.toml` (Streamlit theme). `visualizations.py`
used to be a third, because Plotly couldn't read CSS variables; now that the charts are
plain SVG/HTML they use `var(--cobalt)` etc. directly, so they follow `styles.py`
automatically. (A few literals remain at the top of the file for `create_scoreboard_vertical`
and opacity blends.) Two-series chart colors (you vs. opponent) were validated for
colorblind separation — keep that in mind if you re-hue them.

**Winter (December only, owner 2026-12-06, after Puck Engine's).** One line of script in
`app/layout.tsx` sets `data-holiday="winter"` on `<html>` in December, or with `?winter=1` to
preview it. globals.css "WINTER" then swaps in the winter logo: the owner's image-generated
ball in a Santa hat (tipped left, same artwork as the December icons) with Christmas lights
strung along the trend line (artwork replaced 2026-12-07; source `assets/logo-source-winter.png`), cut out and cropped to `public/logo-mark-winter.png`, drawn over the
plain mark (kept as a hidden placeholder) so the ball sits exactly where it normally does.
Tried and dropped: a CSS snow cap and a CSS-drawn hat ("doesn't look professional"), and
snowfall behind the header ("distracting"). Don't add snow back.
It's confined to the header, with no data or chart changes.
Mobile has no header, so it stays plain. It's on the client, not the server, so prerendered
pages still turn it on and off with the month.

## 2026-27 SWITCH (2026-10-19) — read this first

The app now runs on the **2026-27 league** ("Connell 2026-2027 Fantasy", id 1330923505,
8 teams, owner = "Team Grossi", team 8). 2025-26 ("RIP THIBS", VJ Maxx) is HISTORY:
`career.json` (History pages) and `public/data/archive/league-2026.json` +
`archive/boxscores-2026.json` (its last full export). Things that changed:

- `engine/config.py` holds the league ids AND the 2026-27 calendar (opening night Oct 20,
  week 18 = All-Star double week, playoffs Mar 8-21 / Mar 22-Apr 4, SEASON_END_DATE).
  `data.get_week_date_range` and `season.PLAYOFF_SCORING_DATES` read it; `build_data`'s
  season_over uses SEASON_END_DATE. Next season: update these, archive league.json.
- Early season: `data.build_stat_df` blends ESPN's preseason projection into "_total"
  frames (PRIOR_GAMES = 8) so the matchup engine has lines before games are played. The
  PLAYER POOL instead shows real numbers (`PRIOR_MODE = "last_season"`): this season's
  actuals once a player has played, else his 2025-26 line from the archive, else (rookie)
  the projection — tagged `statSource`, labelled on the Player Card.
- `boxscores.json` is ALWAYS rewritten (empty before games) — a stale previous-league file
  rendered under the new team names.
- Vercel needs `ESPN_LEAGUE_ID`/`ESPN_SEASON_YEAR` (and `DRAFT_*`) set to the new league.
- Draft: Draft Guide (/draft, hidden) and Draft Recap (/draft-recap); the Recap's season
  simulation runs server-side and is cached (`lib/draftSeason.ts`, shared with the Agent's
  draft_recap / draft_results / player_projection tools). **The Recap is FROZEN** (owner,
  2026-10-30): `public/data/draft-recap.json` holds the picks and the draft-night season
  sim (`scripts/freeze_draft_recap.mjs`), and `/api/draft` + `getDraftSeason` read it
  instead of ESPN. Its Playoff % is that draft-night sim, never the daily export's odds.
  Next season: delete the file before the draft, re-run the script after it.
- **Column order for stat tables** is `lib/catOrder.ts` (PTS, REB, AST, STL, BLK, then
  shooting, then TO/DD/TW). Scoreboards keep ESPN's `league.categories` order.

## Current product state (season is over)

The 2025–26 season ended **April 5, 2026** (`SEASON_END_DATE`, the last playoff
scoring date). Because of that:

- Completed weeks have 0 games left, so the pipeline shows **final box-score results**
  (no forward simulation — `simulate_team` returns zeros on an empty roster).
- Manual watchlist / untouchables sidebar defaults are intentionally **empty** (offseason).
- The **Matchup Optimization** tab was removed (not useful now).

### Layout shell (`styles.py`, verified with Selenium)

**Desktop and mobile navigation deliberately differ** ("a website is not a phone app").
`render_top_nav` renders three Streamlit containers; CSS shows the right ones per width.

- **`nav_top`** — a `position: fixed; top/left/right:0` full-viewport top bar
  (`height: var(--nav-h)` = `3.9rem`, z-index 1000). On **desktop** it is a **single flat
  row**: the **brand button = Home** (basketball SVG `::before` + wordmark), then a plain
  **text link per page** (from `FLAT_NAV`, *no icons*), then **Settings = a gear icon**
  (only header icon; label visually hidden for a11y). The nav **row is capped to
  `var(--content-max)` + `margin:auto` + `--page-pad` gutters (so it lines up exactly with
  the centered page content) and uses `justify-content: space-between`** — brand at the
  content's left edge, gear at the right, links spread between. Columns are `min-width:max-content`
  so links never squish; `overflow-x:auto` scrolls sideways only if too wide.
  Current header order: **Season Summary · Current Matchup · Schedule · Stats▾ · Tools▾**.
  `FLAT_NAV` does **not** include the This Week pages — "Current Matchup" (→ Matchup,
  highlighted for any `WEEK_PAGES` page) enters the side rail. A `FLAT_NAV` item is either
  `("link", label, page)` or a **dropdown** `("menu", label, ((sub-label, page), …))`:
  **"Stats"** (Season / League) and **"Tools"** (Power Rankings / Playoff Odds / Trade
  Analyzer) are `st.popover`s styled to look like nav links. Each is wrapped in a container
  keyed `navmenu_<slug>` (+`_active` when one of its pages is open → cobalt underline; CSS
  matches `[class*="st-key-navmenu_"]`). The panel is nudged down (`stPopoverBody{margin-top}`)
  so it drops **below** the fixed header instead of overlapping it. On **mobile** CSS hides
  every column except the brand. App pushed below the bar by `padding-top: var(--nav-h)`.
  Muted links darken on hover; active page = ink + cobalt underline (brand exempted).
- **Gap gotcha (fixed):** the nav containers (`nav_top`, `nav_bottom`, `nav_sub`) are
  `position:fixed`/hidden but Streamlit still renders each as a flex item at the top of the
  main column, so the column's 16px `gap` stacked ~64px of empty space before the page
  content. Fix: pull those wrappers out of flow —
  `stMainBlockContainer > stVerticalBlock > *:has(.st-key-nav_top|.st-key-nav_bottom)` (and
  `:has(.st-key-nav_sub)` on desktop only, since nav_sub is in-flow on mobile) get
  `position:absolute; height:0`. Don't reintroduce a fixed/hidden nav container as a plain
  in-flow block or the gap returns.
- **The "This Week" side rail** — Streamlit's **native sidebar**, rendered *only* on
  `WEEK_PAGES` (Matchup/Scoreboard/Streamers/Bench/Roster), holding just those five page links (no
  picker — see below). On **desktop** it's a permanent **230px left rail**; on **mobile** CSS
  turns it into a **fixed sub-bar under the header**. The empty sidebar on other pages is
  hidden (`:not(:has(.stButton)){display:none}`); the unreliable collapse control /
  `stSidebarHeader` is hidden at all widths. `initial_sidebar_state="auto"`.
- **`nav_bottom`** — a `position: fixed; bottom:0` **mobile-only bottom icon bar**, one
  icon-over-label per section (`NAV_SECTIONS`: Home · This Week · Season · Tools · Settings).
  Hidden `@media (min-width:768px)`.
- **`nav_sub`** — a **mobile-only** labeled sub-row for the **Season / Tools** sub-pages (This
  Week uses the side rail instead). Hidden `@media (min-width:768px)` — desktop reaches those
  pages as top-level links. **No second header row on desktop besides the This Week rail.**

**The Week/Round picker (`week_sel`) lives in the matchup header row itself**, not the side
rail and not the top bar. `main()` renders `st.container(key="matchup_header")` as **two
rows** (team names don't need to share a line with the picker — the picker's own text, e.g.
"Playoffs - Round 2", doesn't ellipsis-truncate safely, so it gets a full-width row to
itself; team names get their own row below with far more room each): row 1 is
`st.selectbox(..., key="week_sel", label_visibility="collapsed")` alone, centered; row 2 is
`st.columns([1, 1])` with your team name (`h3.mh-name`, ellipsis-truncated) and the
opponent's (`h3.mh-name.mh-name-right`). CSS (`.st-key-matchup_header`) forces the team-name
row to stay horizontal at every width (overriding Streamlit's blanket mobile
column-stacking). `render_top_nav` still reads `week_sel` from `st.session_state` via a
self-assign so it survives runs where the picker isn't rendered (i.e. any non-`WEEK_PAGES`
page). Don't re-add a second `week_sel` widget in the rail — one widget per key per run. The
date-range caption below the header (`st.container(key="matchup_caption")`) is hidden
`@media (max-width:767px)` — too much small text on a phone; the date range still shows in
the results below.

**The Settings gear + mobile bottom icons are inline SVG, not the icon font** (deliberately).
Each gets a monochrome Bootstrap-Icons SVG as a `--nav-ic` data-URI and CSS `mask` paints it
with `background-color` (`.st-key-navb_* / .st-key-navp_settings button::before`); the brand
is a full-colour SVG `background-image`. Bulletproof: renders instantly, zero font/network
dependency. (The **desktop flat links carry no icons** — per the owner, icons are a mobile
pattern.) Earlier the nav used icon-font glyphs; when the CDN `@import` was slow/blocked, the
whole stylesheet was render-blocked and the header — brand, icons, label-hidden gear — vanished
behind Streamlit's default blue decoration bar.

**Icons elsewhere** (section headers, cards) still use `<i class="bi …">`, now backed by
the **self-hosted embedded font** in [assets/icon_font.py](legacy/assets/icon_font.py) — no CDN `@import`. Never
re-add a leading `@import url(cdn)`; a leading `@import` is render-blocking. If you use a new
`bi-*` class, regenerate the subset ([assets/build_icon_font.py](legacy/assets/build_icon_font.py)) so the glyph is included.

**The native sidebar is used only for the This Week rail** (above) — it is force-hidden on
every other page, so don't render unrelated widgets into it.

**Content is a centred column.** `.block-container` is `max-width: var(--content-max)`
(`1180px`) with `margin: auto`. The nav bars span full width (fixed positioning breaks out
of the centered column). `:root` knobs: `--nav-h`, `--content-max`, and `--bottomnav-h`.

**No horizontal scroll.** `html, body { overflow-x: hidden }`; Streamlit scroll containers
carry `overflow-x: clip`. Do **not** size the bar with `100vw` — it overflows past the
scrollbar. The top-bar row is `flex-wrap: nowrap` + `overflow-x: auto`, so a
narrow/windowed header **scrolls sideways** instead of wrapping. Wide dataframes scroll
inside their own box: the vertical scrollbar is hidden but a **slim horizontal scrollbar
is kept** so 15-category stat sheets can reach their last column.

**Responsive (phones / iPads).** Breakpoint is **767px** — iPad portrait (768) gets the
**desktop** treatment (flat text header, no bottom bar; verified with deviceMetrics 768).
At `<=767px` there is **no top header at all** — `.st-key-nav_top { display:none }`; all
navigation is the fixed **bottom icon bar** + `nav_sub` + the This Week rail (which becomes a
fixed sub-bar pinned at `top:0`, since there's no header above it). Streamlit makes `stMain`
`position:absolute` on mobile, so offsets go on `stMainBlockContainer` padding: `top:0.5rem`
normally, `top:3.4rem` on This Week pages (clear the sub-bar, via `:has(sidebar .stButton)`),
`bottom: --bottomnav-h + 1rem` (clear the bottom bar). Season Summary metric tiles wrap 2-up.
**Before changing responsive CSS, read the `mobile-responsive-ux` skill** (navigation
patterns, the Selenium device-emulation audit, and these Streamlit gotchas).

Scope is tracked by `st.session_state.active_page`. Desktop links come from `FLAT_NAV`;
the mobile bottom bar / sub-row use `NAV_SECTIONS` (`_section_for_page` maps a page to its
section, `_section_landing` gives the page a section opens to):

- **Home** is the default landing (`render_home`) — **desktop and mobile are different
  layouts, rendered simultaneously, shown/hidden by CSS breakpoint** (no server-side width
  detection, no flash of the wrong layout): `.st-key-home_desktop` (hidden `<=767px`) is the
  original hero + **4-card layout** (icon, title, description, separate "Open" button,
  `.home-card`); `.st-key-home_mobile` (shown only `<=767px`) is a compact hero + a **2-up
  grid of single-tap icon tiles** (`.st-key-home_tiles` is the grid — each tile is one
  `st.button` styled as a card, icon set by slug via `--home-ic`), tuned to fit one phone
  screen without scrolling. No data-load gate; reached by the brand (desktop) or the Home
  bottom-bar icon (mobile).
- **This Week** (`WEEK_PAGES`): Matchup · **Scoreboard** · Streamers · Bench · Roster, reached
  from the side rail (entered via "Current Matchup"). **Scoreboard** is the current-week
  category comparison, moved out of the Matchup page into its own page (owner request — a
  15-column wide table doesn't work well on a phone) and redesigned **vertically**:
  `visualizations.create_scoreboard_vertical` renders a hero row (team names + big overall
  W-L-T) then one stacked row **per category** (your value · category label + margin · a
  lead bar · opponent value), the pattern ESPN/Yahoo fantasy apps use — no
  horizontal scrolling needed at any width. **The bar shows the MARGIN, not the magnitude
  split.** It used to be `you / (you + opp)`, which sits near 50/50 for every category no
  matter what — on a real 10-5 matchup the bars spanned only 38.7–56.5% while the true
  margins ran +0.9% to −45%, so the only graphic on the page was flat exactly where the data
  was most varied. Each bar now diverges from a centre line by the relative margin
  `(you − opp) / mean`, normalised to the biggest margin in that matchup (floored at 10%, so
  an all-close week doesn't render hairline leads as dramatic full-width bars), with the
  signed margin printed beside the category — one decimal below 10%, none above, because on a
  category won by 0.9% the precision is the whole point. TO's sign is flipped so *fewer*
  turnovers reads as a lead. Ratio categories print as `48.7%`, not `0.4868`. Category order
  deliberately stays ESPN's (owner choice over sorting by margin), so a row is where you
  expect it. The `week_sel` Week/Round picker lives in the
  matchup header row (the "Playoffs - Round N" dropdown between the two team names), kept
  alive across page switches by a self-assign so its state survives runs where that row isn't
  rendered.
- **Season Summary** has its own page (`render_season_summary`) but is **not in any nav
  section/grouping** — reachable only via the desktop header link (`FLAT_NAV`, first item)
  and the Home page tiles (both desktop and mobile). It shows a single **"YYYY–YY Season
  Complete"** heading, champion card, four metric tiles, and the standings table, tuned to
  fit one 1080p screen; the header link only appears once the season is over.
- **Season** (`SEASON_PAGES`, *mobile grouping*): Season Stats · League Stats · **Schedule**
  (deliberately does **not** include Season Summary — owner request: keep it off the Season
  bottom-nav section, reachable from Home instead).
- **Tools** (`TOOLS_PAGES`, *mobile grouping*): Power Rankings · **Playoff Odds** · Trade
  Analyzer. Note the mobile sections **intentionally differ from the desktop dropdowns** (by
  request): on mobile Schedule lives under Season and Playoff Odds under Tools; on desktop
  Schedule is a top-level link and Playoff Odds is in the Tools dropdown. `SEASON_PAGES` /
  `TOOLS_PAGES` are used *only* by `NAV_SECTIONS` (mobile), so they can diverge from `FLAT_NAV`.
- **Settings** — the gear (`render_settings`). App options (team, sims, streamers, roster
  flags, untouchables, watchlist) live in `st.session_state` under `cfg_*` keys,
  seeded/re-registered every run by `init_settings()` so values survive page switches
  (Streamlit drops widget state when a widget isn't rendered — the self-assign prevents that).

The app is **light-only** — the dark-mode toggle and `DARK_CSS` were removed (per
web-dev feedback). `styles.py` carries a single palette, `.streamlit/config.toml`
matches, and `visualizations._pal()` always returns the light chart palette.

There is no "RUN SIMULATION" button; navigation drives everything. The ESPN `League`
object is cached with `@st.cache_resource` (`get_league_cached`); injury data and
league stats are `@st.cache_data`. Page bodies are `if active_page == "...":` blocks
(converted from the old `with tab_x:`). Known rough edge: the shared matchup compute
still runs for non-summary season pages, so a brief progress bar can flash on them.

### Performance (measured — don't undo these)

The app is deliberately built to avoid three costs that were each measured in a real
browser / against live ESPN. See **Gotchas** for the traps involved.

0. **All HTTP goes through one pooled session — `data.HTTP`, never `requests.get`.**
   This was the single biggest win in the app and the actual reason the deployed version
   crawled while localhost felt instant. `requests.get(...)` builds a fresh Session →
   HTTPAdapter → PoolManager → **SSLContext** every call, and creating that SSLContext
   reloads the CA bundle from disk at **~0.25s of CPU each**. `espn-api` calls bare
   `requests.get()` for every endpoint, so the app paid it dozens of times per page.
   Profiling the playoff warm-up: **13.1s of its 22.8s of CPU was inside
   `load_verify_locations`**, versus 0.5s for the Monte Carlo it was supposed to be doing.
   `data.py` now owns one pooled `requests.Session` and swaps a `_PooledRequests` shim
   into `espn_api.requests.espn_requests.requests` so espn-api uses it too (a shim, not a
   plain Session, so any other `requests` attribute it reaches for still resolves).
   Measured: 12 sequential ESPN calls **7.45s → 0.48s**; whole warm-up CPU **22.8s →
   3.2s**; `connect_to_espn` **2.0s → 0.93s**. On 0.1 CPU that is ~228s of saturated CPU
   down to ~32s. **Never reintroduce a bare `requests.get`.**
1. **No charting library.** Streamlit's Plotly integration downloaded a **4.87 MB** JS
   chunk the first time any chart page opened and spent **~1s of main-thread script**
   re-rendering figures on every visit. Replacing all five charts with inline SVG /
   HTML-CSS took the app from **10.7 MB → 5.7 MB** of JS, first Matchup open from
   **2.28s → 1.33s**, and its browser script time from **996ms → 200ms**. Don't reintroduce
   `plotly`, `altair`, or `st.line_chart`/`st.bar_chart` (those pull ~1 MB of Vega) — add a
   function to `visualizations.py` instead.
2. **Closed-form Monte Carlo.** See the block comment above `_draw_player_totals` in
   [simulation.py](legacy/simulation.py). A sum of independent normals is normal, so a player's
   n-game total is one draw, not n. `simulate_team` is **~40x** faster (385ms → 10ms at
   10k sims) with a statistically identical distribution. `analyze_streamers` also
   simulates each roster player **once** and subtracts the dropped player's contribution,
   instead of re-simulating the whole roster per (streamer × drop) pair — that was
   `O(streamers × droppables × players)` draws, ~200M random values for a normal league.
3. **Fragments + 0ms press feedback.** The five widget-dense, navigation-free pages
   (`render_settings`, `render_player_value`, `render_player_compare`,
   `render_player_search`, `render_trade_simulator`) are `@st.fragment`, so a widget change
   reruns only that page rather than the whole script + all ~20 nav buttons. And the
   press-state block at the very **end** of `styles.py` makes every nav control acknowledge
   a tap in the same frame, instead of waiting for the server to send back
   `type="primary"`.

4. **All box-score fetches are cached.** `league.box_scores(matchup_period=N)` is a live
   ESPN round trip measured at **~450ms**, and it used to sit uncached on the This Week hot
   path — every rerun of Matchup / Scoreboard / Roster / Bench / Streamers paid it again,
   which is why those pages never got faster on a second visit while Schedule (already
   cached) dropped to ~0.03s. **`get_box_scores_cached(period)` in
   [streamlit_app.py](legacy/streamlit_app.py) is now the single entry point**; it picks the TTL
   from whether that period is still being played — `LIVE_BOX_SCORE_TTL` (90s) while live,
   3600s once final, since a completed week never changes. `get_matchup_info` takes the
   result via its `boxscores=` argument. Tab switches went **1.05s → 0.71s** (Current
   Matchup), **1.33s → 0.80s** (Matchup), **1.36s → 0.84s** (Roster), verified identical
   output across every period. `simulation.py` reaches the same cache through
   `set_box_scores_fetcher` (a module-level hook — importing the cache directly would be a
   circular import), falling back to a direct fetch if none is installed.

   Don't call `league.box_scores(...)` directly in new code — use `get_box_scores_cached`,
   or `_box_scores(league, period)` from inside `simulation.py`.

5. **Background warming is paced, not bursty.** `warm_caches` pre-fetches on a daemon
   thread, which competes with the user's clicks for the *same* CPU budget. On 0.1 CPU a
   back-to-back burst of heavy work makes every tab switch during it feel broken.
   `WARM_STEP_PAUSE` yields between steps, each step is individually guarded so one
   failure can't skip the rest, and the expensive playoff bracket runs last. The pause is
   a genuine trade (it delays warm completion, so an early click on an unreached page pays
   full cost) and its benefit **cannot be reproduced on a multi-core dev box** — tune it
   against the deployed app, not locally.

Also worth knowing: [render.yaml](render.yaml) deploys to Render's **free** plan — 0.1 CPU,
512 MB, spins down after ~15 min idle with a 30–60s cold start. Every CPU-bound number
above is roughly an order of magnitude worse there than measured locally, and a warmed
session already sits around 300 MB of the 512 MB cap.

**When the deployed app feels slow but localhost doesn't, suspect CPU contention, not the
code path you're looking at.** Localhost has spare cores that absorb background work
invisibly; 0.1 CPU does not. The two things that actually mattered here were (a) wasted
CPU per network call, and (b) a background thread monopolising the budget — neither of
which shows up in a local wall-clock measurement. Profile for **CPU time**
(`psutil.Process().cpu_times()`, `cProfile` sorted by `tottime`), not wall time.

One known remaining cost: the first script run of a process spends **~370ms** building the
102 KB `CUSTOM_CSS` markdown element (subsequent reruns are ~2ms — Streamlit's ForwardMsg
cache dedupes it). That's ~3.7s of a cold start on 0.1 CPU. It could be moved to
`enableStaticServing` + a `<link>`, but that trades a one-time cost for a flash of
unstyled content on every fresh load — and per the header notes above, a stylesheet that
isn't there at first paint is exactly how the layout shell broke before. Not obviously
worth it; measure before changing.

## Domain notes

- **Categories** (ESPN-specific, 15): FGM, FGA, FG%, FT%, 3PM, 3PA, 3P%, REB, AST,
  STL, BLK, TO, DD (double-doubles), PTS, TW. Lower TO is better.
- **Matchup periods**: regular weeks are periods 1–19; playoffs are two-week
  matchups. `resolve_view_window` maps a period to its NBA date range. Playoff-round
  period mapping is best-effort (a round may span two internal period ids).
- **Games-left counting** respects the league's 10-counted-players-per-day cap, IR
  stashing, and injury statuses / return dates (`config.INJURED_STATUSES`,
  `trust_return_dates`).

## Working agreements (what the owner wants from you)

1. **Match the Analyst Sheet aesthetic** and the no-emoji rule on anything you add.
2. **Keep ESPN creds in `config.py`**, never in the UI.
3. When the season context matters, remember it's **over** — new UI should degrade
   gracefully to final results / standings, not assume a live matchup.
4. **Verify before claiming done**: `py_compile`, boot + health check, and — for any
   visual/layout change — drive it in headless Selenium (Edge) and measure, don't
   eyeball. Say plainly what you could and couldn't test (ESPN data pages may be empty
   in a sandbox).
5. Prefer **small, surgical edits**. Don't refactor broadly without being asked — the
   `engine/` extraction (2026-08-10) is the exception that proves the rule: it was
   asked for, and it shipped with a byte-for-byte verification before anything old was
   deleted.
6. Don't touch `Old Models/`.
7. **NEVER push to git.** Not `git push`, not a PR, not a branch — nothing that leaves
   the machine, and no exception for "the fix is verified" or "it's needed for the
   Vercel deploy". Pushing to `main` triggers a Vercel deploy, so a push is a DEPLOY to
   the live site, which is the owner's call and not an agent's. Committing locally is
   fine when asked; publishing never is. If a change only takes effect once deployed,
   say so and stop there.

   **The rule is about the DEPLOY, not about the command** (added 2026-08-10, after two
   new ways to trigger one appeared). `git push` is merely the obvious route. These
   count the same and need the same explicit permission:

   - **`gh` is installed and authenticated** on this machine now (as `TylerGrossi`, with
     `repo` scope). `gh api -X PUT .../contents/...` writes a commit straight to `main`
     without git ever running. So does anything that edits the repo through the API.
   - **`gh workflow run refresh-data.yml`** starts a job whose last step commits the
     regenerated export and pushes it. Triggering it is asking GitHub to push on your
     behalf — treat it exactly like typing `git push`.
   - Repository settings that widen what automation may do — Actions `contents: write`,
     branch protection, deploy hooks — are the same class of change.

   Setting up the machinery is fine when asked (secrets, permissions, writing the
   workflow file). Firing it is not, unless the owner says so in the moment.

## Gotchas

- Empty DataFrames: offseason/completed weeks yield empty rosters and FA pools.
  Guard column access (see the `waiver_df.empty` check in `simulation.py`).
- `current_matchup_period_effective` returns a large nonsense period in the
  offseason; it's fine because Home/Season Summary don't rely on it and historical
  views pass explicit periods.
- Streamlit reruns top-to-bottom on every interaction; expensive fetches use
  `@st.cache_data` (`get_league_meta`). Keep new network calls cached.
- Streamlit 1.52 wraps each top-level block in a tight `stLayoutWrapper`, and it can
  fail to render a sidebar reopen control after a collapse — both bit the header/rail
  work. Prefer `position: fixed` for the bar and the `:has()` force-show for the rail
  over fighting those quirks.
- CSS selectors here target Streamlit `data-testid`s and emotion classes, which can
  shift on Streamlit upgrades. After bumping Streamlit, re-verify the layout shell.
- **GAP gotcha, extended:** any `st.markdown`/`st.container`/`components.html` call that
  renders a real-but-invisible DOM element at the top level of the main column — even
  something as innocuous as `st.markdown(CUSTOM_CSS, ...)` injecting a `<style>` tag, or a
  `with st.spinner(...):` block whose content later disappears — still counts as a flex item
  and still consumes the column's 16px `gap`. Two prior instances of this: (1) the CSS/font
  injection markdown calls themselves (fixed by wrapping both in
  `st.container(key="css_injector")`); (2) the shared "Loading from ESPN…" / "Loading matchup
  data…" spinners + progress bar that run even for Season Stats/League Stats, which don't use
  their output (fixed with a conditional key, `mp_hide_N` on non-`WEEK_PAGES` vs `mp_live_N`
  on `WEEK_PAGES`, so the progress UI stays visible where it's genuinely useful but collapses
  to zero everywhere else). All of these keys are matched by the same always-collapse rule in
  `styles.py` (`*:has(.st-key-nav_top | .st-key-nav_bottom | .st-key-touch_icon_injector |
  .st-key-css_injector | [class*="st-key-mp_hide_"])`). **If you add a new
  `st.markdown`/`st.empty`/`st.spinner`/`components.html` call outside any page's visible
  content — especially near the top of `main()` — wrap it in a keyed container and add that
  key to this rule, or it will silently push every page's content down.**
- `st.markdown(..., unsafe_allow_html=True)` **cannot run `<script>` tags** — they're
  inserted via `innerHTML`, which browsers never execute. To inject `<head>` changes (e.g.
  the apple-touch-icon in `main()`), use `st.components.v1.html(...)`: it renders a
  same-origin iframe whose script can reach the real page via `window.parent.document`.
- **Indented multi-line f-strings inside a loop can silently break `st.markdown` HTML:**
  CommonMark treats 4+ leading spaces on a line as an **indented code block** — a single
  multi-line indented HTML f-string passed to `st.markdown(unsafe_allow_html=True)` renders
  fine (seen throughout `visualizations.py`), but **concatenating many such indented
  templates in a loop** (as `create_scoreboard_vertical` first did, one block per stat
  category) made every iteration *after the first* render as literal escaped text instead of
  HTML — no error, just wrong-looking output. Fix: build loop-repeated HTML as a **single
  line per iteration** (chained `f'...'` string concatenation, no embedded newlines/leading
  spaces), not a multi-line indented `f"""..."""` per row. If you're generating repeated HTML
  fragments in a loop for `st.markdown`, keep them on one line each.
- **CSS cascade-order trap in the This Week rail block:** the desktop (unscoped) rail button/
  select rules and the `@media (max-width: 767px)` mobile overrides target the *identical*
  selectors at *identical* specificity (both `!important`) — when that happens, **source
  order** breaks the tie, not the media query. The desktop rules must appear *before* the
  mobile block in `styles.py`, or the desktop styling (tinted background, boxed active state,
  bordered select) silently wins on phones too, even though the mobile block looks like it
  should override. If you add another `!important` rule pair like this, check which one is
  declared last in the file — that's the one that actually applies at every width.
- **`render_sortable_table` sizes every column to fit its own content**, not the
  `"small"/"medium"/"large"` presets (those are fixed buckets — "small" was still much wider
  than a 1-2 digit "Rank" column needs). `st.column_config`'s `width` accepts an **exact
  integer pixel value** in this Streamlit version (`ColumnWidth = Literal["small","medium",
  "large"] | int` — confirmed via `inspect.signature`/the `ColumnWidth` type, not just docs),
  so `_fit_width(header, series)` computes `max(header_len, content_len) * px_per_char + pad`
  per column, clamped to `[48, 420]`px. Don't revert to the size presets — they aren't truly
  content-based. The grid `height` calc also had a **bug**, not just cosmetics: the old
  `(rows + 1) * 35 + 22` overshoot (a full extra row of headroom, meant to avoid a double
  scrollbar) rendered as a **visible blank row** at the bottom of every table; it's now
  `rows * 35 + 32` (a small buffer, not a whole extra row).
- **Dead-CSS-class trap:** `visualizations.create_scoreboard`'s outer table `<div>` never
  actually carried `class="scoreboard-table"` even though `styles.py` had mobile-shrink rules
  written for that exact class — they silently did nothing until the class was added to the
  HTML. When you add a CSS class rule for a specific piece of raw-HTML output (anything built
  with an f-string in `visualizations.py` or the inline HTML in `streamlit_app.py`), grep the
  emitting code to confirm the class is actually in the string you think it's in — CSS with no
  matching selector fails silently, with no error anywhere.
- **CSS custom properties don't cross DOM branches:** `--page-pad` (the side gutter) is
  declared at `:root` for exactly this reason — it was originally scoped inside
  `.block-container` only, which broke `var(--page-pad)` anywhere in the This Week rail,
  since `[data-testid="stSidebar"]` is a **sibling** of `.block-container` (under
  `stAppViewContainer`), not a descendant. A custom property only inherits down the actual
  DOM tree from wherever it's declared — matching a CSS *selector* elsewhere doesn't
  "export" the variable to unrelated parts of the page. Used inside a shorthand
  (`padding: 0 var(--page-pad) 0.3rem`), an unresolvable var makes the **whole declaration**
  invalid, silently computing to `0` — no console warning. If you introduce a new
  `--custom-property`, declare it at `:root` unless you're certain every place that reads it
  is a genuine descendant of where you're declaring it.
- **Cached box scores hold references to the cached `League`'s Team objects.**
  `matchup.home_team` / `away_team` *are* the objects from `league.teams` (espn-api swaps
  the ids for the real Team objects), which is why `opp_team_obj.roster` works. Both caches
  are `@st.cache_resource`, so if `get_league_cached` were rebuilt while a box-score entry
  was still alive, the opponent object could come from the previous `League` instance. In
  practice that just means an opponent roster as stale as the cache window already allows,
  and it predates the current caching, but keep the TTLs aligned (or shorter on the box
  scores) if you change them — don't give box scores a *longer* TTL than the League.
- **Numpy is SLOWER than stdlib for scalar draws.** Vectorizing looks like it should always
  win, and for arrays it does — but `_simulate_matchup_winner` is a *scalar* path called tens
  of thousands of times by the playoff bracket, and rewriting its 14-category loop as one
  vectorized array draw measured **slower** (41µs vs 33µs per call): setting up arrays of 14
  elements costs more than the 28 scalar draws it saved. What actually worked was keeping the
  loop and swapping `np.random.normal` for stdlib **`random.gauss`** (plus hoisting the stat
  list / variance factors to module scope as plain Python floats): **33µs → 12µs**. At high
  call counts on tiny data, per-call overhead is the whole story — measure, don't assume.
- **Restart the server after editing an imported module.** Streamlit hot-reloads the main
  script, but a changed function in `visualizations.py` / `simulation.py` can keep serving the
  **old** code from `sys.modules`. A CSS/markup fix that "didn't take effect" is usually this,
  not a broken selector — kill the process and re-run before debugging anything else.
- **Selenium `driver.get()` starts a NEW Streamlit session**, which resets `st.session_state`
  by design. Any test of state persistence (settings surviving a page switch, the `week_sel`
  self-assign) **must** navigate with client-side nav clicks instead, or it will report a
  false failure. This produced a bogus "settings don't persist" result while testing the
  `render_settings` fragment; via nav clicks it persists correctly.
- **Charts have degenerate cases now that the season is over.** A completed week has exactly
  one possible outcome, so the score-distribution chart gets a single 100% bar — without a
  `max-width` on the column it stretched into one giant block across the whole container.
  Every chart in `visualizations.py` also needs an explicit empty-input branch (they all
  return a short "no data" `<p>`). Check both when adding one.
- **`:has(.st-key-x)` + `@st.fragment` = the whole page gets absolutely positioned.** The
  gap-collapse rule in `styles.py` absolutely-positions any direct child of the main column
  that *contains* a given key. `render_player_search` renders a `pv_gl_injector` container,
  which was in that list — so the moment that page became a fragment, **everything** moved
  under one wrapper, that wrapper matched `:has(.st-key-pv_gl_injector)` (descendant!), and
  the entire Player Card page became `position:absolute; height:0`, rendering shifted right
  and out of flow. Fix: the rule now uses the **child combinator**, `:has(> .st-key-x)`,
  which only ever matches the keyed container's own wrapper. Keep it that way — a
  descendant `:has()` in a rule that repositions its subject is a trap waiting for the next
  re-nesting.
- **`html, body { overflow-x: hidden }` hides inner overflow from an overflow check.**
  `document.documentElement.scrollWidth - window.innerWidth` reported **0** on every page
  while blocks inside were 1878px wide inside a 1180px column — the clip on html/body
  swallowed it. To actually catch this, compare each element's `getBoundingClientRect()`
  against the **block container's** width, and test at a **wide viewport** (~1900px); at
  1440px the bug was invisible because the overflowing wrapper still fit on screen.
- **Only fragment a page that doesn't navigate.** `st.switch_page` / `_go_page` from inside an
  `@st.fragment` doesn't work, which is why `render_schedule` (it calls `_go_page("Matchup")`)
  and `render_assistant` (`st.rerun()`) are deliberately **not** fragments, and
  `render_home`'s tiles aren't either. Grep the function for `_go_page|switch_page|st.rerun`
  before decorating it. Pages with no widgets at all (Season Summary, Power Rankings) gain
  nothing from a fragment — they'd never rerun independently.
- **Streamlit's own default padding stacks with yours:** `[data-testid="stSidebarContent"]`
  ships a default `20px` horizontal padding that has nothing to do with any rule in
  `styles.py` — it stacked with our own `stSidebarUserContent` padding and offset the This
  Week rail's mobile row ~20-36px further right than the visually-identical Season/Tools
  sub-row. When two nested Streamlit-native containers both look like plausible "add padding
  here" targets, check the computed style of *both*, not just the one your own rule targets.
