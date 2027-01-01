import type { MetadataRoute } from "next";
import { searchPaths, SITE_ORIGIN } from "@/lib/share";

/** The pages search engines may list (lib/share.ts). Empty until the site opens to search. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return (await searchPaths()).map((path) => ({ url: SITE_ORIGIN + path }));
}
