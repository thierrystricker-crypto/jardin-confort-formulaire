// app/api/todus/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// « Configurateur Todus » dans le formulaire (06.12.2026) — source de l'app.
//
// L'app vit dans le thème Shopify (pages /pages/configurateur-todus-kori et -dongo, section
// jc-configurateur-kori, snippets jc-kori-*). Le thème en offre une VUE PLEIN ÉCRAN autonome
// (layout none : markup + CSS + données + script, tout en ligne) :
//   /pages/configurateur-todus-kori?view=configurateur-kori-app
//   /pages/configurateur-todus-dongo?view=configurateur-dongo-app
// Cette route la lit telle quelle et la rend au client (page /v2/todus), qui la monte dans un
// iframe isolé. Rien n'est recalculé ici : une modif publiée dans le thème arrive toute seule
// (cache 5 min). Les brouillons Shopify n'y sont pas (comme sur le site : l'app passe alors en
// mode aperçu, panier désactivé).
//
// GET ?coll=kori|dongo[&frais=1] → { html, base, page, coll, lu }
//
// Interne : non listée dans proxy.ts → protégée par le code d'équipe.
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import { SHOP_URL, lireBoutique } from "@/lib/configurateur-shop";

export const dynamic = "force-dynamic";

const TTL_MS = 5 * 60 * 1000;
const COLLECTIONS = {
  kori: "/pages/configurateur-todus-kori",
  dongo: "/pages/configurateur-todus-dongo",
} as const;
type Coll = keyof typeof COLLECTIONS;

export type TodusPayload = {
  html: string;
  base: string;
  page: string;
  coll: Coll;
  lu: string;
};

const cache = new Map<Coll, { at: number; payload: TodusPayload }>();

/** La vue plein écran (deux essais : Shopify répond parfois 500). */
async function lireVue(coll: Coll): Promise<string> {
  let dernier = 0;
  for (let i = 0; i < 2; i++) {
    const { status, text } = await lireBoutique(`${COLLECTIONS[coll]}?view=configurateur-${coll}-app`);
    if (status === 200 && text.includes('id="kori-shop"') && text.includes("b-cart")) return text;
    dernier = status;
  }
  throw new Error(
    dernier === 200
      ? "La page Shopify ne contient pas la vue « configurateur-" + coll + "-app » du thème publié."
      : `Shopify a répondu ${dernier}`,
  );
}

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const coll: Coll = sp.get("coll") === "dongo" ? "dongo" : "kori";
  const force = sp.get("frais") === "1";
  const c = cache.get(coll);
  if (!force && c && Date.now() - c.at < TTL_MS) {
    return NextResponse.json(c.payload, { headers: { "X-Cache": "HIT" } });
  }
  try {
    const html = await lireVue(coll);
    const payload: TodusPayload = {
      html,
      base: SHOP_URL,
      page: SHOP_URL + COLLECTIONS[coll],
      coll,
      lu: new Date().toISOString(),
    };
    cache.set(coll, { at: Date.now(), payload });
    return NextResponse.json(payload, { headers: { "X-Cache": "MISS" } });
  } catch (e) {
    if (c) return NextResponse.json(c.payload, { headers: { "X-Cache": "STALE" } });
    return NextResponse.json({ error: (e as Error).message || "Lecture Shopify impossible" }, { status: 502 });
  }
}
