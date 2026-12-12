// lib/recommandations-produits.ts
// « ✨ Va bien avec » — les produits recommandés par Shopify pour une fiche.
//
// Sorti de app/api/caisse/articles/produit/route.ts le 12.12.2026 pour être
// partagé par la caisse ET le formulaire d'offre (/api/recommandations) : une
// seule règle, pas deux copies qui divergent (doc 04). Comportement inchangé
// pour la caisse.
//
// Un seul appel Storefront, deux intents :
//   - COMPLEMENTARY : ce qui va AVEC l'article (rempli à la main dans l'app
//     Search & Discovery) — placé en tête ;
//   - RELATED : les produits connexes (choisis à la main, complétés par les
//     suggestions automatiques de Shopify).
// Données Storefront : seules les fiches PUBLIÉES sur le webshop sortent,
// jamais un brouillon. Lecture seule.

import { chfVersCts } from "@/lib/caisse";

const SHOP = process.env.SHOPIFY_STORE_DOMAIN;
const STOREFRONT_TOKEN = process.env.SHOPIFY_STOREFRONT_ACCESS_TOKEN;
const MAX_RECOS = 12;

type RecoStorefront = {
  id: string;
  title: string;
  vendor: string | null;
  onlineStoreUrl: string | null;
  featuredImage: { url: string } | null;
  priceRange: { minVariantPrice: { amount: string }; maxVariantPrice: { amount: string } };
};

export type RecoProduit = {
  id: string; // gid://shopify/Product/N
  titre: string;
  marque: string;
  url: string | null;
  image: string;
  prix_min_cts: number | null; // TTC, en centimes
  prix_max_cts: number | null;
};

export function estGidProduit(id: string): boolean {
  return /^gid:\/\/shopify\/Product\/\d+$/.test(id);
}

export function estGidVariante(id: string): boolean {
  return /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(id);
}

async function storefront<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://${SHOP}/api/2026-04/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Storefront-Access-Token": STOREFRONT_TOKEN as string },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
  });
  const json = (await res.json()) as { data?: T; errors?: unknown };
  if (!res.ok || json.errors || !json.data) throw new Error("Recommandations Shopify indisponibles");
  return json.data;
}

/** Les compléments d'abord, puis les produits connexes — 12 au plus, sans doublon. */
export async function recommandationsProduit(productId: string): Promise<RecoProduit[]> {
  if (!SHOP || !STOREFRONT_TOKEN) return [];
  const champs = `id title vendor onlineStoreUrl featuredImage { url } priceRange { minVariantPrice { amount } maxVariantPrice { amount } }`;
  const data = await storefront<{ lies?: RecoStorefront[] | null; complementaires?: RecoStorefront[] | null }>(
    `query reco($id: ID!) {
      lies: productRecommendations(productId: $id, intent: RELATED) { ${champs} }
      complementaires: productRecommendations(productId: $id, intent: COMPLEMENTARY) { ${champs} }
    }`,
    { id: productId }
  );
  const vus = new Set<string>([productId]);
  const out: RecoProduit[] = [];
  for (const r of [...(data.complementaires ?? []), ...(data.lies ?? [])]) {
    if (vus.has(r.id)) continue;
    vus.add(r.id);
    out.push({
      id: r.id,
      titre: r.title,
      marque: r.vendor ?? "",
      url: r.onlineStoreUrl,
      image: r.featuredImage?.url ?? "",
      prix_min_cts: chfVersCts(r.priceRange.minVariantPrice.amount),
      prix_max_cts: chfVersCts(r.priceRange.maxVariantPrice.amount),
    });
  }
  return out.slice(0, MAX_RECOS);
}

/**
 * La fiche produit d'une variante. Une ligne d'offre ne mémorise que
 * shopifyVariantId : c'est ce qui permet de proposer « Va bien avec » sur une
 * ligne existante sans rien ajouter au document. null si la variante n'est pas
 * (ou plus) publiée sur le webshop.
 */
export async function produitDeVariante(variantId: string): Promise<string | null> {
  if (!SHOP || !STOREFRONT_TOKEN) return null;
  const data = await storefront<{ node?: { product?: { id: string } | null } | null }>(
    `query produitDeVariante($id: ID!) {
      node(id: $id) { ... on ProductVariant { product { id } } }
    }`,
    { id: variantId }
  );
  return data.node?.product?.id ?? null;
}
