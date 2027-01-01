# What a commercial FBBSim would cost, and is it worth it?

Written January 1, 2027. Research, not legal advice. All figures in US dollars.

## Short answer

**Keep building it, but keep it free. Don't go commercial yet.**

- **The bills are small:** about **$350 a year** without player photos. Add a company and a lawyer's review, and year one is about **$1,260**.
- **Break-even is reachable:** about **1,000 regular users** in year one, with ads and a paid tier together.
- **Money isn't the blocker. League access is.** ESPN, Yahoo and Sleeper all bar making money from their league data without permission. I found no price for it from any of them.
- **Photos don't pay at this size.** No seller publishes a price, and it's likely thousands a year. Use initials.

## What it costs

How sure each number is: **P** = published price, **Q** = you'd have to ask, **E** = my estimate.

| Cost | Per year | How sure |
|---|---|---|
| **Must have** | | |
| Vercel Pro (the free plan is non-commercial) | $240 | P |
| NBA stats from balldontlie, paid yearly, to replace ESPN's | $96, or $384 with live box scores | P |
| Web address (.com) | $12 | P |
| League data from Sleeper, Yahoo or ESPN | No price listed | Q |
| **Should have** | | |
| Company (LLC, New Jersey as an example) | $100 once, then $75 | P |
| Lawyer's review of terms and privacy | $810 once (average) | P |
| Insurance for mistakes and legal claims | $1,330 (median) | P |
| Insurance for data leaks, once you store accounts | $1,492 (median) | P |
| **Depends on use** | | |
| Card fees on a $20 subscription | $1.02 each | P |
| Database and email | $0 to start | P |
| AI for visitors | $0 if the Agent stays yours, or about $7 per 1,000 questions | E |
| More hosting at 10,000 regular users | $240 more | E |
| More hosting at 50,000 regular users | $1,200 more | E |
| **Optional** | | |
| Licensed player photos | No price listed, likely thousands | Q |
| Players' likeness rights, if photos sell the product | No price listed | Q |

**The totals I use below**

- **Bills only:** $348 a year.
- **Year one** with a company and a lawyer: $1,258.
- **Later years:** $423, or $1,753 with the first insurance.

None of these include a league data license, taxes or your time.

## Player photos

- **Who sells them:** SportsDataIO (from USA Today's Imagn) and Sportradar (Getty, AP, Imagn). Both are by quote.
- **The only real number I found:** SportsDataIO customers pay a median of **$16,496 a year**, according to Vendr. That covers all its products, not photos alone.
- **Buying one at a time doesn't work:** One price guide puts Getty singles at $175 to $499. For about 450 players, that is $79,000 or more.
- **The standard Getty news license isn't enough.** It bars commercial, promotional and gaming uses unless the contract allows them.
- **A photo license doesn't cover the player's own rights.** Baseball players sued DraftKings over headshots. A judge let the case go ahead in 2025, and it was settled, so the law is still open.
- **What they'd add:** nothing I can measure. At $16,496 a year, you'd need about **13,000 regular users** to pay for them.

## What blocks it at any price

Your site needs people's leagues, and this is what each platform says:

- **ESPN:** its terms bar automated access and any business use. I found no license for sale.
- **Yahoo:** no income from its API, and no product that competes with Yahoo's, without written permission. Its page for the fantasy API's own terms is missing, so this is from its general API terms.
- **Sleeper:** free for non-commercial use. Commercial use means asking for a license, so this is the most likely yes.

Other paid tools, like FantasyPros, do read ESPN leagues. They take that risk. It isn't permission.

With no yes, a paid FBBSim would need people to type in their rosters, and few will.

## What it could earn

**What others charge**

- **Hashtag Basketball:** $2.50 a month.
- **FantasyPros:** from $47.88 a year.
- **Basketball Monster:** $69.96 for a full season.

**My assumptions**

- A regular user opens 50 pages a month, for a 6-month season.
- Ads pay $3 per 1,000 pages. That is **$0.90 per user** a season.
- 2 in 100 users pay $20 a season. That is **$0.38 per user**, after card fees.

**Regular users needed to break even**

| | Ads only | Paid only | Both |
|---|---|---|---|
| Bills only ($348) | 390 | 950 | 270 |
| Year one ($1,258) | 1,400 | 3,350 | 980 |
| Later, with insurance ($1,753) | 1,950 | 4,650 | 1,370 |

**What that means in dollars, with both**

- **500 users:** about $640 a season.
- **2,000 users:** about $2,560.
- **10,000 users:** about $12,800.

At 2,000 users and $423 of costs, you'd keep about $2,100 before taxes. At 5 hours a week, that is roughly $16 an hour.

ESPN said it had more than 2 million fantasy basketball players in January 2024, so 1,000 users is about 0.05% of them. Getting them to come back every week is the hard part.

## The choices

1. **Free and public (my pick):** $0 to $12 a year. You find out if people want it, and it's a strong portfolio piece. ESPN could still block it.
2. **Commercial now:** about $1,260 in year one, with no users yet and no permission for league data. Not worth it.
3. **Private portfolio project:** $0 and the least risk, but you never learn whether strangers would use it.

## What would change my mind

Go commercial when **both** are true:

- Sleeper or Yahoo says yes in writing, at a price the site can cover.
- About 1,000 people use it every week. Check after the fantasy playoffs in March.

Stop putting time into the public version if it has fewer than 100 weekly users after the October draft season. That cutoff is my judgment.

## Where I'm unsure

- **Earnings are the weakest numbers.** Ad rates and the 2% who pay could each be half or double. At half, year one needs about 2,000 users.
- **League and photo prices** are unknown until someone asks.
- **Hosting** assumes 10 to 20 requests a page, which I haven't measured.
- **The free plan may fill up sooner than PR 12 says.** That estimate counted computing time. The free plan also stops at 1 million requests a month.
- **Basketball Monster's price** is its current one. PR 12 lists older monthly prices.

## Messages you could send

Asking costs nothing. I haven't sent these.

**Sleeper:**

> Hi, I built FBBSim, a fantasy basketball site that shows each category's chance of winning the week. People paste a Sleeper league link, and it reads public league data only. It's free today. If I add ads or a small subscription, what would a commercial license cost for a site with under 1,000 users? And is basketball covered?

**Yahoo** (in its API application, under notes):

> The site is free today. May I show ads or charge a small subscription later, and does a matchup odds tool count as competing with Yahoo Fantasy? If so, how do I ask for written permission?

**SportsDataIO or Sportradar** (only if you still want photos):

> I run a small fantasy basketball site with under 1,000 users. What would current NBA player headshots cost per year, for display only, on a site with ads or subscriptions? Does the license cover that use, and do I need separate player likeness rights?

## Sources

Read January 1, 2027. Some were saved copies from the last few weeks.

- **Hosting:** https://vercel.com/docs/plans/pro-plan, https://vercel.com/docs/pricing/flat-rate-cdn, https://vercel.com/legal/terms
- **Data:** https://docs.balldontlie.io/, https://www.balldontlie.io/terms.html
- **Leagues:** https://docs.sleeper.com/, https://legal.yahoo.com/us/en/yahoo/terms/product-atos/apiforydn/index.html, https://disneytermsofuse.com/english/
- **Photos:** https://sportsdata.io/developers/sports-player-headshots-api, https://developer.sportradar.com/images-and-editorials/reference/images-faqs, https://www.vendr.com/marketplace/sportsdataio, https://www.gettyimages.com/eula, https://www.stockphotosecrets.com/questions-answers/how-much-do-getty-images-cost.html
- **Player rights case:** https://www.gamblinginsider.com/?p=153324
- **Business:** https://www.nj.gov/treasury/revenue/fees.shtml, https://www.contractscounsel.com/b/website-terms-of-service-and-privacy-policy-review-cost, https://www.insureon.com/technology-business-insurance/software-developers/cost
- **Fees and tools:** https://stripe.com/pricing, https://upstash.com/pricing/redis, https://resend.com/pricing, https://aistudio.google.com/docs/pricing
- **Competitors:** https://hashtagbasketball.com/premium/, https://basketballmonster.com/membership.aspx, https://support.fantasypros.com/hc/en-us/articles/25996886459931
- **Earnings:** https://www.playwire.com/blog/sports-website-ad-revenue, https://www.lennysnewsletter.com/p/what-is-a-good-conversion-rate, http://espnpressroom.com/press-release/espn-mens-fantasy-basketball-2-million-players-2-years-in-a-row/
