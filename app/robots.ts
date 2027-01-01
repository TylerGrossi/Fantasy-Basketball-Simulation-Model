import type { MetadataRoute } from "next";
import { SITE_ORIGIN } from "@/lib/share";

/**
 * Pages are closed to search by their own noindex tag (lib/share.ts), not here: a page blocked
 * in robots.txt is one whose noindex is never read, and X's link previews obey this file.
 * /api/ is closed because every call there spends function time.
 */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: "/api/" }, sitemap: `${SITE_ORIGIN}/sitemap.xml` };
}
