import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { pageId, playerShareById, SHARE_PAGES, SITE_ORIGIN } from "@/lib/share";

/**
 * The 1200x630 picture under a shared link: /share-card/page/trade, /share-card/player/3112335.
 *
 * Words, numbers and the site's own logo only. No NBA or team logos and no player photos.
 * Pages are drawn at build. A player's is drawn the first time it is asked for and kept until
 * the next deploy, which is also when the numbers change.
 */
export const dynamic = "force-static";

export function generateStaticParams() {
  return Object.keys(SHARE_PAGES)
    .filter((p) => p !== "/")
    .map((p) => ({ kind: "page", id: pageId(p) }));
}

const INK = "#1b1d22";
const MUTED = "#6b6459";
const LINE = "#dedbd3";

const root = process.cwd();
const png = async (name: string) =>
  `data:image/png;base64,${(await readFile(path.join(root, "public", name))).toString("base64")}`;

const assets = Promise.all([
  readFile(path.join(root, "lib", "fonts", "LiberationSans-Regular.ttf")),
  readFile(path.join(root, "lib", "fonts", "LiberationSans-Bold.ttf")),
  png("logo-mark.png"),
  png("logo-word.png"),
]);

interface Card {
  heading: string;
  sub: string;
  tiles: Array<[string, string]>;
}

async function cardFor(kind: string, id: string): Promise<Card | null> {
  if (kind === "page") {
    const page = Object.hasOwn(SHARE_PAGES, `/${id}`) ? SHARE_PAGES[`/${id}`] : null;
    return page && { heading: page.title, sub: page.description, tiles: [] };
  }
  const p = kind === "player" ? await playerShareById(id) : null;
  return p && { heading: p.name, sub: p.who, tiles: p.tiles };
}

export async function GET(_req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  const card = await cardFor(kind, id);
  if (!card) return new Response("Not found", { status: 404 });
  const [regular, bold, mark, word] = await assets;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "#f4f3ef", color: INK, padding: "72px 72px 48px", fontFamily: "Liberation Sans" }}>
        <div style={{ display: "flex", fontSize: card.heading.length > 20 ? 78 : 96, fontWeight: 700, letterSpacing: -2 }}>{card.heading}</div>
        <div style={{ display: "flex", marginTop: 20, fontSize: 40, lineHeight: 1.35, color: MUTED }}>{card.sub}</div>
        {card.tiles.length > 0 && (
          <div style={{ display: "flex", marginTop: 44, paddingTop: 28, borderTop: `2px solid ${LINE}` }}>
            {card.tiles.map(([label, value]) => (
              <div key={label} style={{ display: "flex", flexDirection: "column", width: 264 }}>
                <div style={{ display: "flex", fontSize: 84, fontWeight: 700 }}>{value}</div>
                <div style={{ display: "flex", fontSize: 30, color: MUTED }}>{label}</div>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", marginTop: "auto" }}>
          <img src={mark} width={84} height={84} alt="" />
          <img src={word} width={220} height={48} alt="" style={{ marginLeft: 20 }} />
          <div style={{ display: "flex", marginLeft: "auto", fontSize: 32, color: MUTED }}>{new URL(SITE_ORIGIN).host}</div>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      // The default is a year, which would outlive a change to the words or the look.
      headers: { "cache-control": "public, max-age=86400" },
      fonts: [
        { name: "Liberation Sans", data: regular, weight: 400 },
        { name: "Liberation Sans", data: bold, weight: 700 },
      ],
    }
  );
}
