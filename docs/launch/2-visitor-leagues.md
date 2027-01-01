# Plan: how visitors load their own league

Written January 1, 2027.

## Short answer

Do these in order, and stop when people are happy.

1. **Sleeper by link:** already built in PR 4.
2. **ESPN public leagues by link:** build next. It reaches the most people, with no logins to store.
3. **Yahoo's official API:** apply now, since the review time isn't published.
4. **ESPN Chrome extension:** only if many people with private leagues ask.

## How do others get ESPN access?

Nobody I found has a deal with ESPN. ESPN closed its public API in 2014.

- **FantasyPros:** a Chrome extension copies your ESPN login cookie, and FantasyPros stores it encrypted.
- **4for4 and Flock:** extensions too.
- **League Loom:** reads public leagues by link. For private ones, you paste in your cookies.

A small site can do any of these. None of them is approved by ESPN.

## The choices

### Sleeper by link
- **For the user:** paste a link or username. No login.
- **Risk:** low while the site is free. Ads or fees need Sleeper's permission.
- **Weak spot:** its guide only lists football. Basketball works today but isn't promised.

### ESPN public leagues by link
- **For the user:** paste the link. The league manager must first make the league viewable to the public, in League Settings under Basic Settings.
- **Risk:** ESPN's terms still bar automated reading, and it may block the site. No one's login is involved.
- **Limit:** private leagues won't load, and the site says so.

### Yahoo's official API
- **For the user:** a "Sign in with Yahoo" button.
- **Risk:** the lowest, because Yahoo approves it. Access is read-only and needs the line "Fantasy data provided by Yahoo Fantasy".
- **Your step:** fill in Yahoo's application. I couldn't read its API terms, so read them for rules on ads before you agree.
- **Needs:** somewhere to keep each person's Yahoo sign-in, so build it after logins.

### ESPN Chrome extension
- **For the user:** install it, and private leagues load.
- **Risk:** the highest. An ESPN cookie works like a password, and a leak would expose people's accounts. ESPN's terms also bar sharing account access.
- **Needs:** a Chrome developer account, a privacy policy, encryption and a store review.

### Typing in a league by hand
- PR 4 already lets people set up their scoring. Typing in ten rosters is too much work for most people, so I'd leave it there.

## What I'd build for ESPN links

- Read the league's settings, teams, rosters and schedule from the link, and turn them into the same shape the site already uses for Sleeper.
- Use no login at all, yours included.
- Keep each league for a few minutes, so ESPN gets few requests.
- Show "This league is private" with the setting to change.
- Stop and show a message if ESPN refuses. No retries from another address.

**Size:** about the same as the Sleeper work in PR 4.

## First visit

Today a stranger lands on your league. I'd change that in the same PR.

- Home asks for a league link or Sleeper username.
- A "Look around first" button opens a made-up league with invented teams.
- Your devices keep opening your league, using your owner key.

This also takes your leaguemates' names off the public site.

## Drafts for you to send

**Yahoo application (individual):**

> I'm a college student building FBBSim, a free fantasy basketball site. It shows each category's chance of winning this week's matchup and helps plan pickups. I need read-only access to a signed-in user's NBA leagues: settings, teams, rosters, matchups and standings. I expect fewer than 1,000 users. The site has no ads or fees and will credit Yahoo Fantasy.

**Sleeper (their contact is in `docs/PUBLIC-LAUNCH-NOTES.md`):**

> Hi, I run FBBSim, a free fantasy basketball site. People paste their Sleeper league link and see win chances and pickup ideas. It only reads public league data, stays well under 1,000 calls a minute and has no ads or fees. Is basketball OK to use through the API, and what would a license cost if I ever add ads?

## Decide

Should I build ESPN public links and the new first visit?

## Sources

- https://sports.yahoo.com/developer/access/
- https://docs.sleeper.com/
