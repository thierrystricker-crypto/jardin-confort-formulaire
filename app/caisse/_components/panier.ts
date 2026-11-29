// app/caisse/_components/panier.ts
// État du panier de la caisse et ses transformations (navigateur).
// Les calculs de montants vivent dans lib/caisse.ts, partagé avec le serveur.

import {
  chfVersCts,
  montantRetourOrigine,
  rabaisDepuisChf,
  rabaisDepuisPct,
  type LigneCaisse,
  type RabaisPanier,
} from "@/lib/caisse";
import { titreProduit, titreVariante, type ItemGroupable } from "@/lib/picker-groupes";
import { FOURNISSEUR_LIBRE, type LigneListe } from "@/lib/listes-achat";

/** Un résultat de /api/shopify-search (texte ou exact). */
export type ItemRecherche = ItemGroupable & {
  sku: string;
  barcode?: string;
  delaiLivraison?: string;
  productId?: string;
  orderUnit?: number | null;
};

export type ClientPanier = { id: number; libelle: string } | null;

export type Panier = {
  vendeur_id: number | null;   // le vendeur qui a commencé ce panier
  lignes: LigneCaisse[];
  rabais: RabaisPanier;
  client: ClientPanier;
  annulation_de: { id: string; numero: string } | null; // panier rappelé d'un ticket
  note: string;               // note du ticket, imprimée en bas du ticket
  maj_at: number;
};

export const PANIER_VIDE: Panier = {
  vendeur_id: null,
  lignes: [],
  rabais: { mode: "aucun" },
  client: null,
  annulation_de: null,
  note: "",
  maj_at: 0,
};

export const CLE_PANIER = "jc-caisse-panier";
export const CLE_DERNIER_TICKET = "jc-caisse-dernier-ticket";
/** Ticket à rappeler dans le panier (retour / annulation), posé par la page des tickets. */
export const CLE_RAPPEL = "jc-caisse-rappel";

export function lirePanierLocal(): Panier {
  try {
    const brut = window.localStorage.getItem(CLE_PANIER);
    if (!brut) return PANIER_VIDE;
    const p = JSON.parse(brut) as Panier;
    return Array.isArray(p.lignes) ? { ...PANIER_VIDE, ...p } : PANIER_VIDE;
  } catch {
    return PANIER_VIDE;
  }
}

export function ecrirePanierLocal(p: Panier) {
  try {
    if (p.lignes.length === 0 && !p.client) window.localStorage.removeItem(CLE_PANIER);
    else window.localStorage.setItem(CLE_PANIER, JSON.stringify(p));
  } catch {
    /* stockage indisponible : le panier vit en mémoire */
  }
}

let compteurCle = 0;
export function nouvelleCle(): string {
  compteurCle += 1;
  return `l-${Date.now().toString(36)}-${compteurCle}`;
}

/** Pas de vente d'un article (tag orderunitN) : 1 si aucune contrainte. */
export function pasVente(n: number | null | undefined): number {
  return n && n >= 2 ? n : 1;
}

/** Arrondit une quantité vendue au multiple SUPÉRIEUR (jamais bloquant, doc 03 §4 bis). */
export function arrondirMultiple(qty: number, n: number | null | undefined): number {
  const pas = pasVente(n);
  return Math.max(pas, Math.ceil(qty / pas) * pas);
}

export function itemVersLigne(item: ItemRecherche): LigneCaisse {
  const pas = pasVente(item.orderUnit);
  return {
    cle: nouvelleCle(),
    type: "shopify",
    shopify_variant_id: item.id,
    product_id: item.productId ?? null,
    sku: item.sku || null,
    barcode: item.barcode || null,
    titre: titreProduit(item),
    variante_titre: titreVariante(item) || null,
    image: item.variantImage || item.productImage || null,
    fournisseur: item.vendor || null,
    url_fiche: item.productUrl && !item.productUrl.includes("myshopify.com") ? item.productUrl : null,
    qty: pas,
    order_unit: pas > 1 ? pas : null,
    prix_unitaire_cts: chfVersCts(item.price) ?? 0,
    compare_at_cts: item.compareAtPrice ? chfVersCts(item.compareAtPrice) : null,
    rabais_ligne_cts: 0,
    rabais_ligne_pct: null,
    inventory_policy: item.inventoryPolicy,
    stock_au_moment: item.stock,
    hors_stock_confirme: false,
    prix_zero_confirme: false,
  };
}

/**
 * Recalcule le rabais d'une ligne après un changement de quantité ou de signe :
 *   - retour avec ticket : montant imposé par le ticket d'origine ;
 *   - rabais saisi en % : recalculé sur la nouvelle quantité ;
 *   - rabais saisi en CHF : montant conservé, borné au brut.
 */
export function recalculerLigne(l: LigneCaisse): LigneCaisse {
  if (l.origine_vente_id && l.origine_qty && l.origine_net_cts !== null && l.origine_net_cts !== undefined) {
    const q = Math.abs(l.qty);
    const tot = montantRetourOrigine({
      qtyRetour: q,
      origineQty: l.origine_qty,
      origineNetCts: l.origine_net_cts,
      dejaQty: l.origine_deja_qty ?? 0,
      dejaCts: l.origine_deja_cts ?? 0,
    });
    return { ...l, qty: -q, rabais_ligne_cts: -q * l.prix_unitaire_cts - tot };
  }
  if (l.rabais_ligne_pct !== null && l.rabais_ligne_pct !== undefined) {
    return { ...l, rabais_ligne_cts: rabaisDepuisPct(l.qty, l.prix_unitaire_cts, l.rabais_ligne_pct) };
  }
  return { ...l, rabais_ligne_cts: rabaisDepuisChf(l.qty, l.prix_unitaire_cts, Math.abs(l.rabais_ligne_cts)) };
}

function ligneExistante(lignes: LigneCaisse[], item: ItemRecherche): LigneCaisse | undefined {
  return lignes.find((l) => l.type === "shopify" && l.shopify_variant_id === item.id && l.qty > 0 && !l.origine_vente_id);
}

/** Quantité totale de cet article dans le panier APRÈS l'ajout (pour l'avertissement de stock). */
export function quantiteApresAjout(lignes: LigneCaisse[], item: ItemRecherche): number {
  const deja = lignes
    .filter((l) => l.type === "shopify" && l.shopify_variant_id === item.id && l.qty > 0)
    .reduce((s, l) => s + l.qty, 0);
  return deja + pasVente(item.orderUnit);
}

/**
 * Ajoute un article : une ligne vendue identique voit sa quantité augmenter
 * (du pas de vente : 1, ou N pour un article vendu par N).
 * horsStockConfirme : le vendeur a accepté l'avertissement « pas assez en stock ».
 */
export function ajouterArticle(
  lignes: LigneCaisse[],
  item: ItemRecherche,
  horsStockConfirme = false
): { lignes: LigneCaisse[]; cle: string } {
  const pas = pasVente(item.orderUnit);
  const existante = ligneExistante(lignes, item);
  if (existante) {
    return {
      lignes: lignes.map((l) =>
        l.cle === existante.cle
          ? recalculerLigne({
              ...l,
              qty: l.qty + pas,
              stock_au_moment: item.stock,
              hors_stock_confirme: l.hors_stock_confirme || horsStockConfirme,
            })
          : l
      ),
      cle: existante.cle,
    };
  }
  const nouvelle = { ...itemVersLigne(item), hors_stock_confirme: horsStockConfirme };
  return { lignes: [...lignes, nouvelle], cle: nouvelle.cle };
}

/** Uuid v4 pour l'identifiant d'un ticket (anti double-clic côté base). */
export function nouvelUuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ── Listes d'achat (table listes_achat, même format que la Stock list) ───────

function gidVariante(id: string): string {
  return id.startsWith("gid://") ? id : `gid://shopify/ProductVariant/${id}`;
}

/**
 * Panier → lignes de liste d'achat. Règles des listes (doc 20) :
 *   - AUCUN prix stocké pour un article Shopify (relu au moment d'en faire une
 *     offre) — les rabais du panier ne passent donc pas ;
 *   - un article à la volée garde son prix (fournisseur « Libre ») ;
 *   - les retours (qty < 0) n'ont pas leur place dans une liste ;
 *   - une même référence n'apparaît qu'une fois (la route dédoublonne par
 *     fournisseur|sku) : les quantités sont additionnées ici.
 */
export function lignesVersListe(lignes: LigneCaisse[]): { lignes: LigneListe[]; ignorees: number } {
  const map = new Map<string, LigneListe>();
  let ignorees = 0;
  let n = 0;
  for (const l of lignes) {
    if (l.qty <= 0) {
      ignorees++;
      continue;
    }
    n++;
    const libre = l.type === "libre" || !l.shopify_variant_id;
    const ligne: LigneListe = libre
      ? {
          fournisseur: FOURNISSEUR_LIBRE,
          sku: (l.sku ?? "").trim() || `LIBRE-${Date.now().toString(36).toUpperCase()}-${n}`,
          titre: l.titre,
          variante_titre: l.variante_titre ?? null,
          variant_id: null,
          product_id: null,
          statut_fiche: null,
          qty: l.qty,
          image_url: null,
          prix: l.prix_unitaire_cts / 100,
        }
      : {
          fournisseur: (l.fournisseur ?? "").trim() || "Shopify",
          sku: (l.sku ?? "").trim() || `VAR-${String(l.shopify_variant_id).split("/").pop()}`,
          titre: l.titre,
          variante_titre: l.variante_titre ?? null,
          variant_id: gidVariante(String(l.shopify_variant_id)),
          product_id: l.product_id ?? null,
          statut_fiche: "ACTIVE",
          qty: l.qty,
          image_url: l.image ?? null,
        };
    const cle = `${ligne.fournisseur}|${ligne.sku}`;
    const deja = map.get(cle);
    if (deja) deja.qty += ligne.qty;
    else map.set(cle, ligne);
  }
  return { lignes: Array.from(map.values()), ignorees };
}

export type EtatArticle = {
  prix_cts: number | null;
  compare_at_cts: number | null;
  stock: number | null;
  inventory_policy: "DENY" | "CONTINUE" | null;
  actif: boolean;
};

/**
 * Liste d'achat → lignes de panier, avec l'état Shopify DU MOMENT (prix,
 * stock). Une variante qui n'est plus ACTIVE est écartée (la caisse ne vend
 * jamais une fiche brouillon ou archivée). Un article hors Shopify devient une
 * ligne à la volée — à 0.– s'il n'a pas de prix : à compléter.
 */
export function listeVersLignes(
  lignesListe: LigneListe[],
  etats: Record<string, EtatArticle>
): { lignes: LigneCaisse[]; ecartees: string[]; sansPrix: number } {
  const lignes: LigneCaisse[] = [];
  const ecartees: string[] = [];
  let sansPrix = 0;
  for (const x of lignesListe) {
    const qty = Math.max(1, Number(x.qty) || 1);
    const nom = [x.titre || x.sku, x.variante_titre].filter(Boolean).join(" / ");
    if (x.variant_id) {
      const e = etats[gidVariante(x.variant_id)];
      if (!e || !e.actif || e.prix_cts === null) {
        ecartees.push(nom);
        continue;
      }
      lignes.push({
        cle: nouvelleCle(),
        type: "shopify",
        shopify_variant_id: gidVariante(x.variant_id),
        product_id: x.product_id,
        sku: x.sku.startsWith("VAR-") ? null : x.sku,
        titre: x.titre || x.sku,
        variante_titre: x.variante_titre,
        image: x.image_url,
        fournisseur: x.fournisseur,
        qty,
        prix_unitaire_cts: e.prix_cts,
        compare_at_cts: e.compare_at_cts,
        rabais_ligne_cts: 0,
        rabais_ligne_pct: null,
        inventory_policy: e.inventory_policy,
        stock_au_moment: e.stock,
        hors_stock_confirme: false,
        prix_zero_confirme: false,
      });
    } else {
      const prixCts = x.prix !== null && x.prix !== undefined ? Math.round(Number(x.prix) * 100) : 0;
      if (!prixCts) sansPrix++;
      lignes.push({
        cle: nouvelleCle(),
        type: "libre",
        sku: x.fournisseur === FOURNISSEUR_LIBRE ? null : x.sku,
        titre: x.titre || x.sku,
        variante_titre: x.variante_titre,
        fournisseur: x.fournisseur,
        qty,
        prix_unitaire_cts: prixCts,
        rabais_ligne_cts: 0,
        rabais_ligne_pct: null,
        prix_zero_confirme: false,
      });
    }
  }
  return { lignes, ecartees, sansPrix };
}
