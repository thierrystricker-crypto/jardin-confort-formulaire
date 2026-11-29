// lib/picker-groupes.ts
// Regroupement « par fiche produit » des résultats de /api/shopify-search.
//
// Sorti de components/ShopifyPickerEtendu.tsx le 29.11.2026 (chantier caisse C1)
// pour être partagé par la vue étendue du formulaire ET l'écran /caisse : une
// seule règle, pas deux copies qui divergent (doc 04). Comportement inchangé
// pour le formulaire.
//
// Somme du stock : seules les quantités POSITIVES sont additionnées. Une
// variante CONTINUE à -3 (vendue sur commande) ne retire pas 3 pièces aux
// autres couleurs qui, elles, sont physiquement là.

import { etatStockPicker, type EtatStockPicker, type PolitiqueStock } from "@/lib/badge-stock-picker";

export type ItemGroupable = {
  id: string;
  variant: string;
  price: string;
  compareAtPrice: string | null;
  stock: number | null;
  inventoryPolicy: PolitiqueStock;
  productUrl: string;
  variantImage: string;
  productHandle?: string;
  productTitle?: string;
  variantTitle?: string;
  vendor?: string;
  productImage?: string;
};

export type Groupe<T> = {
  key: string;
  titre: string;
  marque: string;
  image: string;
  url: string;
  rang: number;
  variantes: T[];
  stockTotal: number;
  nbConnus: number;
  nbInconnus: number;
  nbEnStock: number;
  nbSurCommande: number;
  nbRupture: number;
  prixMin: number;
  prixMax: number;
  promo: boolean;
};

export function prixNum(s: string | null | undefined): number {
  const n = parseFloat(s ?? "");
  return Number.isFinite(n) ? n : 0;
}

export function enPromo(i: Pick<ItemGroupable, "price" | "compareAtPrice">): boolean {
  return !!i.compareAtPrice && prixNum(i.compareAtPrice) > prixNum(i.price);
}

// Repli si l'API ne renvoie pas encore les champs produit (déploiement décalé) :
// le libellé « Produit / Variante » est construit par /api/shopify-search.
export function titreProduit(i: Pick<ItemGroupable, "productTitle" | "variant">): string {
  if (i.productTitle) return i.productTitle;
  const idx = i.variant.indexOf(" / ");
  return idx > 0 ? i.variant.slice(0, idx) : i.variant;
}

export function titreVariante(i: Pick<ItemGroupable, "variantTitle" | "variant">): string {
  if (i.variantTitle !== undefined) return i.variantTitle && i.variantTitle !== "Default Title" ? i.variantTitle : "";
  const idx = i.variant.indexOf(" / ");
  return idx > 0 ? i.variant.slice(idx + 3) : "";
}

export function cleProduit(i: Pick<ItemGroupable, "productHandle" | "productTitle" | "variant">): string {
  return i.productHandle || titreProduit(i);
}

/** Une carte par fiche produit, dans l'ordre de pertinence de la recherche. */
export function grouperParProduit<T extends ItemGroupable>(items: T[]): Groupe<T>[] {
  const map = new Map<string, Groupe<T>>();
  items.forEach((i, idx) => {
    const key = cleProduit(i);
    let g = map.get(key);
    if (!g) {
      g = {
        key,
        titre: titreProduit(i),
        marque: i.vendor || "",
        image: i.productImage || i.variantImage,
        url: i.productUrl.split("?")[0],
        rang: idx,
        variantes: [],
        stockTotal: 0,
        nbConnus: 0,
        nbInconnus: 0,
        nbEnStock: 0,
        nbSurCommande: 0,
        nbRupture: 0,
        prixMin: Infinity,
        prixMax: -Infinity,
        promo: false,
      };
      map.set(key, g);
    }
    g.variantes.push(i);
    const etat: EtatStockPicker = etatStockPicker(i.stock, i.inventoryPolicy);
    if (etat === "inconnu") g.nbInconnus++;
    else {
      g.nbConnus++;
      if (i.stock !== null && i.stock > 0) g.stockTotal += i.stock;
      if (etat === "en_stock") g.nbEnStock++;
      else if (etat === "sur_commande") g.nbSurCommande++;
      else g.nbRupture++;
    }
    const p = prixNum(i.price);
    if (p < g.prixMin) g.prixMin = p;
    if (p > g.prixMax) g.prixMax = p;
    if (enPromo(i)) g.promo = true;
  });
  return Array.from(map.values());
}
