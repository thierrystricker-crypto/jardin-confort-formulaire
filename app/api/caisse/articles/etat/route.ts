// app/api/caisse/articles/etat/route.ts
// POST { variantIds: string[] } → { articles: { [gid]: { prix_cts, compare_at_cts, stock, inventory_policy, actif } } }
//
// État ACTUEL des variantes d'un panier : à la reprise d'un ticket en attente,
// on garde les prix annoncés au client mais on signale ceux qui ont changé, et
// on relit le stock (rien n'était réservé). Lecture seule, par lots de 250.

import { NextRequest, NextResponse } from "next/server";
import { shopifyAdminGraphQL } from "@/lib/shopify-stock";
import { chfVersCts } from "@/lib/caisse";

export const dynamic = "force-dynamic";

type Noeud = {
  id: string;
  price: string;
  compareAtPrice: string | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  product: { status: string } | null;
  inventoryItem: {
    inventoryLevels: { nodes: { quantities: { name: string; quantity: number }[] }[] } | null;
  } | null;
} | null;

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { variantIds?: unknown };
  const ids = Array.isArray(body.variantIds)
    ? Array.from(new Set(body.variantIds.filter((v): v is string => typeof v === "string" && v.startsWith("gid://shopify/ProductVariant/"))))
    : [];
  if (!ids.length) return NextResponse.json({ articles: {} });
  if (ids.length > 500) return NextResponse.json({ error: "Trop d'articles" }, { status: 413 });

  const articles: Record<string, { prix_cts: number | null; compare_at_cts: number | null; stock: number | null; inventory_policy: "DENY" | "CONTINUE" | null; actif: boolean }> = {};
  try {
    for (let i = 0; i < ids.length; i += 250) {
      const data = await shopifyAdminGraphQL<{ nodes: Noeud[] }>(
        `query caisseEtat($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on ProductVariant {
              id
              price
              compareAtPrice
              inventoryPolicy
              product { status }
              inventoryItem {
                inventoryLevels(first: 20) { nodes { quantities(names: ["available"]) { name quantity } } }
              }
            }
          }
        }`,
        { ids: ids.slice(i, i + 250) }
      );
      for (const n of data.nodes) {
        if (!n?.id) continue;
        const stock = n.inventoryItem
          ? (n.inventoryItem.inventoryLevels?.nodes ?? []).reduce(
              (s, lvl) => s + (lvl.quantities.find((q) => q.name === "available")?.quantity ?? 0),
              0
            )
          : null;
        articles[n.id] = {
          prix_cts: chfVersCts(n.price),
          compare_at_cts: n.compareAtPrice ? chfVersCts(n.compareAtPrice) : null,
          stock,
          inventory_policy: n.inventoryPolicy ?? null,
          actif: n.product?.status === "ACTIVE",
        };
      }
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
  return NextResponse.json({ articles });
}
