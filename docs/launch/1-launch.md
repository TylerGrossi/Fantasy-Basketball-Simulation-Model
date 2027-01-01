# Plan: opening FBBSim to the public

Written January 1, 2027. Research, not legal advice.

## Short answer

Open it **free, with no ads**, after the merge list below. Keep it small at first.

- **Names and stats are fine.** US courts have treated them as facts anyone can use.
- **ESPN is the main risk.** Its terms bar automated access and commercial use. You chose to keep its data, so ESPN could block the site or ask you to stop.
- **Money raises the risk.** Ads or fees break Vercel's free plan, Sleeper's free API and ESPN's terms all at once.

## Before you tell anyone

1. Merge the open PRs in the order at the end.
2. Add `OWNER_KEY` in Vercel before the last merge, then open `/owner` on each of your devices.
3. Decide how visitors load their own league (`2-visitor-leagues.md`). Until that is built, Sleeper users see their league, and ESPN users see *your* league with their scoring.
4. Decide if your league is what a stranger sees first. Your leaguemates' names and teams are on it.

## Legal, by item

- **NBA logos:** the site uses none. Using them needs the NBA's written permission.
- **Player photos:** replaced with initials (PR 10).
- **Names and stats:** OK. *NBA v. Motorola* (1997), *C.B.C. v. MLB Advanced Media* (2007), *Daniels v. FanDuel* (Indiana, 2018).
- **NBA.com's terms:** they bar using NBA.com's statistics in fantasy products. The site reads the league's injury report PDFs, so that part carries some risk.
- **ESPN's terms:** no scripts or automated access, no commercial use.
- **Sleeper:** free for non-commercial use only.
- **FantasyPros and Hashtag ranks:** now only on your private draft pages (PR 11).
- **Saying "works with ESPN":** keep it to plain words. Use no ESPN, Yahoo, Sleeper or NBA logos, and nothing that suggests a partnership.

## Can it handle more people?

Yes, for a few hundred regular users on the free plan.

- Each page used about **0.08 seconds** of computing on my test machine. The Schedule page was the heaviest at 0.29.
- Vercel's free plan allows 4 hours of computing a month. That is very roughly **70,000 to 170,000 page views**.
- At 200 pages a month each, that is about **350 to 850 regular users**. Vercel's own machines may be slower, so treat it as a guess until real traffic shows.
- Going over can switch a feature off for up to 30 days. It doesn't bill you.

What would break first:

- **The Agent:** one free Gemini quota shared by everyone. It is private now (PR 9).
- **ESPN live scores:** every visitor's request comes from the same place, so heavy traffic is what ESPN would notice.

## What it costs

- **Free launch:** $0 a month.
- **Your own web address:** usually $10 to $20 a year. Worth it before you share widely.
- **With ads or fees:** Vercel Pro, $20 a month, plus an ESPN replacement from $9.99 a month.

## Ads

Not yet.

- They turn the site commercial, which Vercel's free plan, Sleeper and ESPN all bar.
- Google's ad program usually turns down addresses ending in `vercel.app`, so you'd need your own.
- Small sites earn little from ads. Hashtag Basketball uses a Patreon at about $2.50 a month, and Basketball Monster charges $9.95 to $14.95.
- Even a donation link may count as commercial. Check Vercel's rules before you add one.

Look again once the ESPN data is replaced and the site has steady users.

## Getting people to use it

There were more than 2 million ESPN fantasy basketball players in 2024 (ESPN's own number), so you only need a tiny share.

1. **Your own leagues first.** Ten people using it for two weeks will find what's broken.
2. **r/fantasybball.** Read its rules first, since many subreddits limit self-promotion. Share a finding, like "which teams gain the most from streaming this week", with the site as the source.
3. **Lead with what others lack:** live win chance by category and the Week Planner. It's what you built that rankings sites don't show.
4. **The Claude connection.** Few fantasy basketball tools have one. Post it where Claude users share connectors.
5. **Share and search previews.** A link texted to a league chat, or found on Google, should say what the page is. That is its own PR, based on Puck Engine's. Merge it before you share the site.
6. **Timing.** The fantasy playoffs in March, then the October draft rush. Use this season as the test.

Track visits with Vercel's built-in analytics (free up to 50,000 events a month). Add it to `/privacy` if you turn it on.

## If ESPN or anyone else objects

1. Turn off the part they name the same day.
2. Reply politely that you've done it.
3. Talk to a lawyer before arguing. Don't work around a block.

## Merge order

Each PR joins the next one, and only the last one (PR 4) changes the live site. Use a normal merge, not squash.

1. **PR 7:** data updates run under your name. On its own, any time before the repo goes private.
2. **PR 11:** draft pages only for you, plus the privacy page.
3. **PR 9:** Agent and saved settings only for you.
4. **PR 8:** history only for you.
5. **PR 10:** initials in place of photos.
6. **Share and search previews:** the PR's own description says where it fits.
7. **PR 5:** the Claude connection.
8. Add `OWNER_KEY` in Vercel.
9. **PR 4:** any league format, and everything above goes live.

The plan PRs are documents and can merge any time.

## Sources

Read on January 1, 2027: the three court rulings named above, the NBA.com, Disney/ESPN, Sleeper, FantasyPros and balldontlie terms, and these pages.

- https://vercel.com/docs/plans/hobby
- https://docs.sleeper.com/
- http://espnpressroom.com/press-release/espn-mens-fantasy-basketball-2-million-players-2-years-in-a-row/
