# Plan: logins, profiles, league history and AI

Written January 1, 2027.

## Short answer

Launch **without** logins. Add Google sign-in as the second step, for people who want their league on every device and their past seasons.

- Almost everything works without an account, and a sign-in wall would turn new people away.
- Accounts mean you hold other people's data, so they should earn their place.

## Google sign-in

- **What it asks Google for:** name and email only. That keeps Google's review light.
- **What we'd store:** an ID, their email, their saved leagues and team, settings and weekly plans.
- **Where:** the Upstash storage you already have. The free plan holds 250 MB and 500,000 commands a month, which is enough for a few thousand people.
- **Your steps:** make a Google sign-in client, and add two values in Vercel.
- **Must have:** a "Delete my account" button that removes everything, and an updated privacy page.
- Your `OWNER_KEY` goes away once your own Google account can do its job.

## League history on a profile

You said people could add past leagues the way you did. Yes, in this order:

1. **Sleeper:** each league links to last season's, so the whole history can load by itself.
2. **Yahoo:** past seasons should come with the same sign-in. I'll confirm once you have access.
3. **ESPN:** one link per past season, and only public leagues.

**Other managers' privacy:**

- History is private to the person who added it, with no share link at first.
- Show the team names the platform shows. Never ask for, or guess, real names.
- Your own file has a list of real names. It stays in your copy only.

## The Agent

Keep it for you only.

- **Free Gemini for everyone:** no. One busy evening would use it up, Google may train on what people type, and Google requires the paid version for users in the EU and UK.
- **Paid Gemini for everyone:** no. You'd pay for every question a stranger asks.
- **Bring your own key:** possible. The key would stay in the person's browser and never be saved by the site. Few people have one, so wait until someone asks.
- **The Claude connection (PR 5):** yes, this is the best answer. People ask in their own Claude, so it costs you nothing. Even free Claude accounts can add one connector.

## The Claude connection for visitors

Today it answers about **your** league unless someone names another one.

- **Before you share it:** make it ask for a league when none is given.
- **For you:** a private link with a secret in it that opens your league.
- **After logins:** each person gets a private link for their own league, and can reset it.
- **Claude's public directory:** not yet. Its rules want you to own or control the data service behind it, and ESPN's isn't yours.

## Order

1. Claude connection asks for a league, with a private link for you. Small, and I'd do it first.
2. Google sign-in with saved leagues and settings.
3. Sleeper history on profiles.
4. Yahoo sign-in and history, once Yahoo approves.

## Decide

Should I do step 1 now and leave logins until people are using the site?
