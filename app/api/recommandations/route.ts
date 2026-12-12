// app/api/recommandations/route.ts
// GET ?productId=gid://shopify/Product/N
// GET ?variantId=gid://shopify/ProductVariant/N
//   → { productId, recommandations: [{ id, titre, marque, url, image, prix_min_cts, prix_max_cts }] }
//
// « ✨ Va bien avec » du formulaire d'offre (12.12.2026). Même source que la
// caisse (lib/recommandations-produits.ts). Une ligne d'offre ne connaît que sa
// variante : avec ?variantId, la fiche produit est retrouvée ici.
// Lecture seule. Jamais de 500 : en cas de panne Shopify, la liste est vide et
// `erreur_reco` dit pourquoi — la fenêtre l'affiche, le formulaire continue.
// Route interne (cookie de session, proxy.ts) : pas de déclaration publique.

import { NextRequest, NextResponse } from "next/server";
import {
  estGidProduit,
  estGidVariante,
  produitDeVariante,
  recommandationsProduit,
} from "@/lib/recommandations-produits";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const productIdRecu = request.nextUrl.searchParams.get("productId") ?? "";
  const variantId = request.nextUrl.searchParams.get("variantId") ?? "";

  if (productIdRecu ? !estGidProduit(productIdRecu) : !estGidVariante(variantId)) {
    return NextResponse.json({ error: "productId ou variantId invalide" }, { status: 400 });
  }

  try {
    const productId = productIdRecu || (await produitDeVariante(variantId));
    if (!productId) return NextResponse.json({ productId: null, recommandations: [] });
    return NextResponse.json({ productId, recommandations: await recommandationsProduit(productId) });
  } catch (e) {
    return NextResponse.json({ productId: productIdRecu || null, recommandations: [], erreur_reco: (e as Error).message });
  }
}
