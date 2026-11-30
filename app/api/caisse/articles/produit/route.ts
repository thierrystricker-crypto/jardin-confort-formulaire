// app/api/caisse/articles/produit/route.ts
// GET ?productId=gid://shopify/Product/N[&reco=1]
//   → { produit, variantes, recommandations? }
//
// Le panneau « détail article » de la caisse :
//   - TOUTES les variantes du produit, avec prix, stock et politique, lus en
//     direct dans Shopify (Admin) — jamais une copie : c'est la vente du jour ;
//   - sur demande (?reco=1), les produits recommandés par Shopify (Storefront
//     productRecommendations, intents RELATED et COMPLEMENTARY), donc seulement
//     des fiches publiées.
// Lecture seule. Une fiche qui n'est pas ACTIVE est signalée (actif = false) :
// la caisse ne la propose pas à la vente.

import { NextRequest, NextResponse } from "next/server";
import { shopifyAdminGraphQL } from "@/lib/shopify-stock";
import { chfVersCts } from "@/lib/caisse";

export const dynamic = "force-dynamic";

const SHOP = process.env.SHOPIFY_STORE_DOMAIN;
const STOREFRONT_TOKEN = process.env.SHOPIFY_STOREFRONT_ACCESS_TOKEN;
const MAX_PAGES = 4; // 4 × 250 variantes

type VarianteAdmin = {
  id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  price: string;
  compareAtPrice: string | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  image: { url: string } | null;
  inventoryItem: { inventoryLevels: { nodes: { quantities: { quantity: number }[] }[] } | null } | null;
};

type ProduitAdmin = {
  id: string;
  title: string;
  vendor: string | null;
  handle: string;
  status: string;
  onlineStoreUrl: string | null;
  tags: string[];
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: VarianteAdmin[] };
};

type Reco = {
  id: string;
  title: string;
  vendor: string | null;
  onlineStoreUrl: string | null;
  featuredImage: { url: string } | null;
  priceRange: { minVariantPrice: { amount: string }; maxVariantPrice: { amount: string } };
};

function orderUnit(tags: string[]): number | null {
  for (const t of tags) {
    const m = /^orderunit(\d{1,2})$/.exec(t.trim().toLowerCase());
    if (m && Number(m[1]) >= 2) return Number(m[1]);
  }
  return null;
}

async function recommandations(productId: string): Promise<Reco[]> {
  if (!SHOP || !STOREFRONT_TOKEN) return [];
  const champs = `id title vendor onlineStoreUrl featuredImage { url } priceRange { minVariantPrice { amount } maxVariantPrice { amount } }`;
  const res = await fetch(`https://${SHOP}/api/2026-04/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Storefront-Access-Token": STOREFRONT_TOKEN },
    body: JSON.stringify({
      query: `query reco($id: ID!) {
        lies: productRecommendations(productId: $id, intent: RELATED) { ${champs} }
        complementaires: productRecommendations(productId: $id, intent: COMPLEMENTARY) { ${champs} }
      }`,
      variables: { id: productId },
    }),
    cache: "no-store",
  });
  const json = (await res.json()) as { data?: { lies?: Reco[] | null; complementaires?: Reco[] | null }; errors?: unknown };
  if (!res.ok || json.errors) throw new Error("Recommandations Shopify indisponibles");
  // Les compléments d'abord (ce qui va AVEC l'article), puis les produits proches.
  const vus = new Set<string>([productId]);
  const out: Reco[] = [];
  for (const r of [...(json.data?.complementaires ?? []), ...(json.data?.lies ?? [])]) {
    if (vus.has(r.id)) continue;
    vus.add(r.id);
    out.push(r);
  }
  return out.slice(0, 12);
}

function versReco(r: Reco) {
  return {
    id: r.id,
    titre: r.title,
    marque: r.vendor ?? "",
    url: r.onlineStoreUrl,
    image: r.featuredImage?.url ?? "",
    prix_min_cts: chfVersCts(r.priceRange.minVariantPrice.amount),
    prix_max_cts: chfVersCts(r.priceRange.maxVariantPrice.amount),
  };
}

export async function GET(request: NextRequest) {
  const productId = request.nextUrl.searchParams.get("productId") ?? "";
  if (!/^gid:\/\/shopify\/Product\/\d+$/.test(productId)) {
    return NextResponse.json({ error: "productId invalide" }, { status: 400 });
  }
  const avecReco = request.nextUrl.searchParams.get("reco") === "1";

  // « Va bien avec » (30.11.2026) : ?reco=seul → les recommandations SEULES,
  // sans relire les variantes du produit (un appel Storefront, rapide).
  if (request.nextUrl.searchParams.get("reco") === "seul") {
    try {
      return NextResponse.json({ recommandations: (await recommandations(productId)).map(versReco) });
    } catch (e) {
      return NextResponse.json({ recommandations: [], erreur_reco: (e as Error).message });
    }
  }

  try {
    let produit: Omit<ProduitAdmin, "variants"> | null = null;
    const variantes: VarianteAdmin[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: { product: ProduitAdmin | null } = await shopifyAdminGraphQL<{ product: ProduitAdmin | null }>(
        `query caisseProduit($id: ID!, $after: String) {
          product(id: $id) {
            id title vendor handle status onlineStoreUrl tags
            featuredMedia { preview { image { url } } }
            variants(first: 250, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes {
                id title sku barcode price compareAtPrice inventoryPolicy
                image { url }
                inventoryItem { inventoryLevels(first: 5) { nodes { quantities(names: ["available"]) { quantity } } } }
              }
            }
          }
        }`,
        { id: productId, after }
      );
      if (!data.product) return NextResponse.json({ error: "Produit introuvable" }, { status: 404 });
      const { variants, ...reste } = data.product;
      produit = reste;
      variantes.push(...variants.nodes);
      if (!variants.pageInfo.hasNextPage || !variants.pageInfo.endCursor) break;
      after = variants.pageInfo.endCursor;
    }
    if (!produit) return NextResponse.json({ error: "Produit introuvable" }, { status: 404 });

    const imageProduit = produit.featuredMedia?.preview?.image?.url ?? "";
    const reponse: Record<string, unknown> = {
      produit: {
        id: produit.id,
        titre: produit.title,
        marque: produit.vendor ?? "",
        handle: produit.handle,
        actif: produit.status === "ACTIVE",
        url: produit.onlineStoreUrl, // null si la fiche n'est pas publiée sur le webshop
        image: imageProduit,
        order_unit: orderUnit(produit.tags ?? []),
      },
      variantes: variantes.map((v) => ({
        id: v.id,
        titre: v.title === "Default Title" ? "" : v.title,
        sku: v.sku ?? "",
        barcode: v.barcode ?? "",
        prix_cts: chfVersCts(v.price),
        compare_at_cts: v.compareAtPrice ? chfVersCts(v.compareAtPrice) : null,
        inventory_policy: v.inventoryPolicy,
        stock: v.inventoryItem
          ? (v.inventoryItem.inventoryLevels?.nodes ?? []).reduce((s, n) => s + (n.quantities[0]?.quantity ?? 0), 0)
          : null,
        image: v.image?.url ?? imageProduit,
      })),
    };

    if (avecReco) {
      try {
        reponse.recommandations = (await recommandations(productId)).map(versReco);
      } catch (e) {
        reponse.recommandations = [];
        reponse.erreur_reco = (e as Error).message;
      }
    }
    return NextResponse.json(reponse);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
