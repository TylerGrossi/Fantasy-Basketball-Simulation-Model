# Plan: replacing ESPN's NBA data

Written January 1, 2027. You chose to keep ESPN for now, so this is the backup plan.

## Short answer

If ESPN blocks the site, or you want ads or fees, move the NBA numbers to **balldontlie at $9.99 a month**.

- Its terms allow any lawful commercial use, with no credit line required.
- The site would keep running without any ESPN page behind it.

## When to do it

Any one of these:

- ESPN blocks requests or writes to you.
- You want ads, fees or a Patreon.
- The site has more users than you'd be comfortable losing overnight.

## What it covers

**ALL-STAR plan, $9.99 a month:**
- **Schedule, teams and players:** yes, including position.
- **Each player's stats per game:** yes. Season averages can be worked out from these.
- **Injuries:** yes. This could also replace the NBA's PDFs.

**GOAT plan, $39.99 a month:** adds ready-made season averages, live box scores and lineups. I'd start without it.

**Not listed in its guide:**
- ESPN's projections. The site would use its own, from recent and season stats.
- ESPN's position eligibility and percent rostered. These would come from the visitor's own league.

## What stays the same

Your league and visitors' ESPN leagues would still come from ESPN. Only Sleeper and Yahoo leagues would be fully free of it.

## Steps

1. You sign up and add the key in Vercel and GitHub.
2. I run both sources side by side for a week and compare every player's line.
3. Switch the data job over, with ESPN as an off switch rather than a mix.
4. Remove the ESPN NBA calls.

**Size:** large. It touches the data job, live scores and projections.

## What I haven't checked

- How fast its live numbers update during games. Test this in step 2.
- How well its player names match ESPN's and Sleeper's. Expect a short list of fixes.

## Decide

Nothing now. This waits until one of the reasons above comes up.

## Source

- https://docs.balldontlie.io/
