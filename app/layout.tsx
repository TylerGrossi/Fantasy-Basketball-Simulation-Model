import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import Nav from "@/components/Nav";
import NavProgress from "@/components/NavProgress";
import { loadHome } from "@/lib/loadLeague";
import LeagueRefresh from "@/components/LeagueRefresh";
import { DEPLOY_ORIGIN, NOT_IN_SEARCH, SITE_DESCRIPTION, SITE_TITLE } from "@/lib/share";
import "./globals.css";

export const metadata: Metadata = {
  // Link previews need absolute urls: a relative /og.png is not something iMessage can fetch.
  metadataBase: new URL(DEPLOY_ORIGIN),
  // The browser tab. Spelled the way the logo does — one word, no space — so the tab, the
  // header lockup and the home-screen label all say the same name.
  // Each page sets its own over this, from lib/share.ts.
  title: "FBBSim",
  description: SITE_DESCRIPTION,
  // A page that says nothing about search stays out of it: the owner's pages and old addresses.
  robots: NOT_IN_SEARCH,
  // iOS "Add to Home Screen" reads the label from apple-mobile-web-app-title (NOT <title>,
  // and not the manifest — Safari ignores that for the home-screen name) and the icon from
  // app/apple-icon.png. Android takes both from app/manifest.ts; keep the two in sync.
  appleWebApp: { capable: true, title: "FBBSim", statusBarStyle: "default" },
  // What a shared link looks like in iMessage, Slack, WhatsApp, Discord, LinkedIn.
  // Without these a share is a bare url with no card at all.
  openGraph: {
    type: "website",
    siteName: "FBBSim",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: [
      {
        url: "/og.png",
        width: 1200,
        height: 630,
        alt: SITE_TITLE,
      },
    ],
  },
  // Twitter/X reads its own tags and ignores the OpenGraph ones. `summary_large_image`
  // is what gets the full-width card instead of a thumbnail beside the text.
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/og.png"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#F4F3EF",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Only the boolean crosses into the client component — never the league object, which
  // would be serialised into the payload of EVERY page (see trimLeague in loadLeague.ts).
  // The site's own league on purpose: reading the picked format's cookie here would stop
  // every page from being prerendered. Nav reads that cookie in the browser instead.
  const { seasonOver } = await loadHome();
  return (
    // suppressHydrationWarning: the winter script below sets data-holiday on <html> before
    // React hydrates, which would otherwise read as a server/client attribute mismatch.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Winter look for December (globals.css, "WINTER"): set before first paint so the
            header never flashes plain. On the client, not the server, because pages are
            prerendered and a build in late November would otherwise miss December (and a
            December build would keep snowing into January). ?winter=1 previews it. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `if(new Date().getMonth()===11||/[?&]winter=1\\b/.test(location.search))document.documentElement.setAttribute("data-holiday","winter")`,
          }}
        />
      </head>
      <body>
        {/* Nav reads ?period to keep the week selection across This Week links, and
            `useSearchParams` opts a component out of static prerendering unless it sits
            under a Suspense boundary — without this the build fails on /_not-found. */}
        <Suspense>
          <NavProgress />
          <LeagueRefresh />
          <Nav seasonOver={seasonOver} />
        </Suspense>
        {/*
          The DESKTOP scroll container. The header sits outside it, so it spans the whole
          window while this box owns the scrollbar — see `.app-scroll` in globals.css for
          why the scrolling had to move off the viewport to get a full-width header and a
          layout that never shifts at the same time. On mobile this is `display: contents`
          and the document scrolls natively, as before.
        */}
        <div className="app-scroll">
          <main className="page">{children}</main>
        </div>
      </body>
    </html>
  );
}
