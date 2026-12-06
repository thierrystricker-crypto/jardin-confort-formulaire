// lib/caisse.ts
// ─────────────────────────────────────────────────────────────────────────────
// Caisse boutique (chantier C1, 29.11.2026) — calculs PURS, partagés navigateur
// et serveur. Aucune dépendance : l'écran de caisse affiche exactement ce que
// la base recalculera (RPC encaisser_vente_caisse, migration 036).
//
// Conventions :
//   - tous les montants sont des CENTIMES ENTIERS, TTC (jamais de flottant) ;
//   - qty SIGNÉE : négative = retour ; une ligne de retour a tous ses montants
//     négatifs ;
//   - les arrondis sont « au plus proche, moitié en s'éloignant de zéro »,
//     comme round(numeric) de Postgres — c'est la condition pour que l'écran et
//     la base tombent sur le même centime ;
//   - montants CALCULÉS (rabais en %, rabais panier, total) : arrondis aux
//     5 centimes. Un prix catalogue (ex. 50.48) n'est jamais retouché ;
//   - TVA 8,1 % extraite du total FINAL, après arrondi.
// ─────────────────────────────────────────────────────────────────────────────

export const TVA_CAISSE_POUR_MILLE = 81; // 8,1 %
export const TVA_CAISSE_TAUX = 8.1;

// "fiche" (migration 038) : paiement d'un acompte ou du solde d'une commande
// CMD- — seule ligne du ticket, sans rabais ni stock, qty = 1 (ou -1 à l'annulation).
// Migration 041 : ou d'une commande MANUSCRITE (bon papier 5xxxx, hors app) :
// pas de slug, numéro 5xxxx et nom du client tapés (commande_client).
export type TypeLigneCaisse = "shopify" | "libre" | "fiche";
export type TrancheFiche = "acompte" | "solde";

export type LigneCaisse = {
  cle: string;                       // identifiant local de la ligne dans le panier
  type: TypeLigneCaisse;
  shopify_variant_id?: string | null;
  product_id?: string | null;
  sku?: string | null;
  barcode?: string | null;
  titre: string;
  variante_titre?: string | null;
  image?: string | null;             // affichage seulement, jamais envoyé à la base
  qty: number;                       // signée
  prix_unitaire_cts: number;         // TTC, toujours >= 0
  compare_at_cts?: number | null;
  rabais_ligne_cts: number;          // même signe que qty (réduit la ligne)
  rabais_ligne_pct?: number | null;  // étiquette d'affichage si le rabais a été saisi en %
  inventory_policy?: "DENY" | "CONTINUE" | null;
  stock_au_moment?: number | null;   // interne, JAMAIS imprimé
  hors_stock_confirme?: boolean;
  prix_zero_confirme?: boolean;
  // Retour AVEC ticket : la ligne d'origine et ce qui en a déjà été rendu.
  origine_vente_id?: string | null;
  origine_position?: number | null;
  origine_numero?: string | null;
  origine_qty?: number | null;
  origine_net_cts?: number | null;
  origine_deja_qty?: number | null;
  origine_deja_cts?: number | null;  // positif : montant déjà remboursé
  motif_retour?: string | null;
  commentaire?: string | null;       // texte libre imprimé sous l'article (≤ 300)
  order_unit?: number | null;        // vente par multiple de N (tag orderunitN) — écran seulement
  fournisseur?: string | null;       // marque Shopify (vendor) — sert à créer une liste d'achat ; écran seulement
  // Paiement fiche (type "fiche") : la commande payée. Lue par slug côté base.
  commande_slug?: string | null;
  commande_numero?: string | null;
  tranche?: TrancheFiche | null;
  commande_client?: string | null;   // nom du client : écran (CMD-) ; enregistré pour une fiche manuscrite (041)
  url_fiche?: string | null;         // fiche publiée sur le webshop — écran seulement
};

/** Numéro d'une commande manuscrite (bon papier) : 5 chiffres, de 50000 à 59999. */
export function estNumeroManuscrit(numero: string | null | undefined): boolean {
  return /^5\d{4}$/.test((numero ?? "").trim());
}

/** true si le panier est un paiement fiche (une seule ligne, type "fiche"). */
export function estPaiementFiche(lignes: LigneCaisse[]): boolean {
  return lignes.some((l) => l.type === "fiche");
}

export type RabaisPanier =
  | { mode: "aucun" }
  | { mode: "pct"; pct: number }
  | { mode: "chf"; cts: number };

export type TotauxCaisse = {
  sous_total_cts: number;
  base_positive_cts: number;   // lignes vendues : seule base du rabais panier
  rabais_panier_cts: number;
  rabais_panier_pct: number | null;
  avant_arrondi_cts: number;
  arrondi_cts: number;
  total_cts: number;
  tva_cts: number;
  nb_articles: number;         // somme des |qty|
};

// ── Arithmétique entière ─────────────────────────────────────────────────────

/** a / b arrondi au plus proche, moitié en s'éloignant de zéro (b > 0). */
export function divArrondi(a: number, b: number): number {
  if (b <= 0) throw new Error("divArrondi : diviseur invalide");
  const signe = a < 0 ? -1 : 1;
  const abs = Math.abs(a);
  const q = Math.floor(abs / b);
  const r = abs - q * b;
  return signe * (2 * r >= b ? q + 1 : q);
}

/** Arrondi aux 5 centimes les plus proches. */
export function arrondi5(cts: number): number {
  return divArrondi(cts, 5) * 5;
}

/** TVA incluse dans un montant TTC (8,1 %), au centime. */
export function tvaIncluse(totalCts: number): number {
  return divArrondi(totalCts * TVA_CAISSE_POUR_MILLE, 1000 + TVA_CAISSE_POUR_MILLE);
}

// ── Saisie et affichage ──────────────────────────────────────────────────────

/** « 50.48 », « 50,48 », « 1'250.- » → centimes. null si illisible. */
export function chfVersCts(saisie: string): number | null {
  const propre = String(saisie ?? "")
    .trim()
    .replace(/['’\s]/g, "")
    .replace(/[.,]-$/, "")
    .replace(",", ".");
  if (!/^-?\d+(\.\d{0,2})?$/.test(propre)) return null;
  const negatif = propre.startsWith("-");
  const [ent, dec = ""] = propre.replace("-", "").split(".");
  const cts = parseInt(ent, 10) * 100 + parseInt((dec + "00").slice(0, 2), 10);
  return negatif ? -cts : cts;
}

/** 504800 → « 5'048.00 » ; -150 → « −1.50 » (signe moins typographique). */
export function ctsVersChf(cts: number): string {
  const negatif = cts < 0;
  const abs = Math.abs(Math.trunc(cts));
  const ent = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
  const dec = (abs % 100).toString().padStart(2, "0");
  return `${negatif ? "−" : ""}${ent}.${dec}`;
}

// ── Lignes ───────────────────────────────────────────────────────────────────

export function brutLigne(l: Pick<LigneCaisse, "qty" | "prix_unitaire_cts">): number {
  return l.qty * l.prix_unitaire_cts;
}

export function totalLigne(l: Pick<LigneCaisse, "qty" | "prix_unitaire_cts" | "rabais_ligne_cts">): number {
  return brutLigne(l) - l.rabais_ligne_cts;
}

/**
 * Rabais de ligne saisi en % : le NET est arrondi aux 5 centimes, le rabais en
 * découle (les francs sont exacts, le % est une étiquette — décision D5).
 */
export function rabaisDepuisPct(qty: number, prixCts: number, pct: number): number {
  const p = Math.min(Math.max(pct, 0), 100);
  const brutAbs = Math.abs(qty * prixCts);
  const rabExact = divArrondi(brutAbs * Math.round(p * 100), 10000); // p en centièmes de %
  const netAbs = Math.max(0, arrondi5(brutAbs - rabExact));
  const rabAbs = brutAbs - netAbs;
  return qty < 0 ? -rabAbs : rabAbs;
}

/** Rabais de ligne saisi en CHF pour TOUTE la ligne : exact, borné au brut. */
export function rabaisDepuisChf(qty: number, prixCts: number, montantCts: number): number {
  const brutAbs = Math.abs(qty * prixCts);
  const rabAbs = Math.min(Math.max(Math.abs(montantCts), 0), brutAbs);
  return qty < 0 ? -rabAbs : rabAbs;
}

/**
 * Montant d'un retour AVEC ticket (négatif), identique au calcul de la base :
 * au prorata du net payé ; le dernier retour d'une ligne rend exactement le
 * reste, pour que la somme des retours partiels égale le net au centime.
 */
export function montantRetourOrigine(args: {
  qtyRetour: number;        // positive (nombre de pièces rendues)
  origineQty: number;
  origineNetCts: number;
  dejaQty: number;
  dejaCts: number;          // positif
}): number {
  const { qtyRetour, origineQty, origineNetCts, dejaQty, dejaCts } = args;
  if (dejaQty + qtyRetour === origineQty) return -(origineNetCts - dejaCts);
  return -divArrondi(origineNetCts * qtyRetour, origineQty);
}

/** Passe une ligne en retour (ou la remet en vente) : qty et rabais changent de signe. */
export function basculerRetour(l: LigneCaisse): LigneCaisse {
  if (l.origine_vente_id || l.type === "fiche") {
    // Une ligne fiche ne passe jamais en retour (annulation depuis son ticket).
    // Une ligne rappelée d'un ticket reste un retour : on la retire du panier à la place.
    return l;
  }
  return {
    ...l,
    qty: -l.qty,
    rabais_ligne_cts: -l.rabais_ligne_cts,
    motif_retour: l.qty > 0 ? l.motif_retour ?? "" : null,
  };
}

// ── Totaux ───────────────────────────────────────────────────────────────────

export function calculerTotaux(lignes: LigneCaisse[], rabais: RabaisPanier): TotauxCaisse {
  let sous_total_cts = 0;
  let base_positive_cts = 0;
  let nb_articles = 0;
  for (const l of lignes) {
    const t = totalLigne(l);
    sous_total_cts += t;
    if (l.qty > 0) base_positive_cts += t;
    nb_articles += Math.abs(l.qty);
  }

  let rabais_panier_cts = 0;
  let rabais_panier_pct: number | null = null;
  const base = Math.max(base_positive_cts, 0);
  if (rabais.mode === "pct" && rabais.pct > 0) {
    rabais_panier_pct = Math.min(rabais.pct, 100);
    rabais_panier_cts = Math.min(arrondi5(divArrondi(base * Math.round(rabais_panier_pct * 100), 10000)), base);
  } else if (rabais.mode === "chf" && rabais.cts > 0) {
    rabais_panier_cts = Math.min(rabais.cts, base);
  }

  const avant_arrondi_cts = sous_total_cts - rabais_panier_cts;
  const total_cts = arrondi5(avant_arrondi_cts);
  return {
    sous_total_cts,
    base_positive_cts,
    rabais_panier_cts,
    rabais_panier_pct,
    avant_arrondi_cts,
    arrondi_cts: total_cts - avant_arrondi_cts,
    total_cts,
    tva_cts: tvaIncluse(total_cts),
    nb_articles,
  };
}

// ── Garde-fous (avertir, ne bloquer que ce qui doit être confirmé) ───────────

export type AlerteLigne =
  | "prix_zero"            // vendu à 0.– : confirmation exigée
  | "hors_stock_deny"      // non réassortable en rupture : confirmation exigée
  | "hors_stock_continue"  // en rupture mais réassortable : information
  | "motif_manquant";      // retour sans ticket : motif exigé

export function alertesLigne(l: LigneCaisse): AlerteLigne[] {
  const a: AlerteLigne[] = [];
  if (l.qty > 0) {
    if (totalLigne(l) === 0) a.push("prix_zero");
    if (l.type === "shopify" && typeof l.stock_au_moment === "number" && l.qty > l.stock_au_moment) {
      a.push(l.inventory_policy === "DENY" ? "hors_stock_deny" : "hors_stock_continue");
    }
  } else if (!l.origine_vente_id && (l.motif_retour ?? "").trim().length < 3) {
    a.push("motif_manquant");
  }
  return a;
}

/** Raisons qui empêchent d'encaisser (liste vide = encaissable). */
export function blocagesEncaissement(lignes: LigneCaisse[]): string[] {
  const raisons: string[] = [];
  if (lignes.length === 0) raisons.push("Le panier est vide.");
  for (const l of lignes) {
    const a = alertesLigne(l);
    if (a.includes("prix_zero") && !l.prix_zero_confirme)
      raisons.push(`« ${l.titre} » est à 0.– : confirmer que c'est voulu.`);
    if (a.includes("hors_stock_deny") && !l.hors_stock_confirme)
      raisons.push(`« ${l.titre} » n'est plus en stock (non réassortable) : confirmer.`);
    if (a.includes("motif_manquant"))
      raisons.push(`Retour sans ticket « ${l.titre} » : indiquer un motif.`);
  }
  return raisons;
}

// ── Charge utile de la RPC ───────────────────────────────────────────────────

/** Ce que la base reçoit pour une ligne : liste blanche, rien d'autre. */
export function ligneVersRpc(l: LigneCaisse): Record<string, unknown> {
  return {
    type: l.type,
    shopify_variant_id: l.shopify_variant_id ?? null,
    product_id: l.product_id ?? null,
    sku: l.sku ?? null,
    barcode: l.barcode ?? null,
    titre: l.titre,
    variante_titre: l.variante_titre ?? null,
    qty: l.qty,
    prix_unitaire_cts: l.prix_unitaire_cts,
    compare_at_cts: l.compare_at_cts ?? null,
    rabais_ligne_cts: l.rabais_ligne_cts,
    total_ligne_cts: totalLigne(l),
    inventory_policy: l.inventory_policy ?? null,
    stock_au_moment: l.stock_au_moment ?? null,
    hors_stock_confirme: Boolean(l.hors_stock_confirme),
    prix_zero_confirme: Boolean(l.prix_zero_confirme),
    origine_vente_id: l.origine_vente_id ?? null,
    origine_position: l.origine_position ?? null,
    motif_retour: l.qty < 0 ? (l.motif_retour ?? "").trim() || null : null,
    commentaire: (l.commentaire ?? "").trim().slice(0, 300) || null,
    commande_slug: l.type === "fiche" ? l.commande_slug ?? null : null,
    commande_numero: l.type === "fiche" ? l.commande_numero ?? null : null,
    tranche: l.type === "fiche" ? l.tranche ?? null : null,
    // Fiche manuscrite (041) seulement : le nom tapé du client.
    commande_client: l.type === "fiche" && !l.commande_slug ? (l.commande_client ?? "").trim().slice(0, 120) || null : null,
  };
}

// ── Messages d'erreur de la RPC, en clair pour le vendeur ────────────────────

const MESSAGES_RPC: Record<string, string> = {
  SERIE_INVALIDE: "Série de numérotation invalide.",
  VENDEUR_INVALIDE: "Vendeur inconnu ou désactivé : déverrouille à nouveau la caisse.",
  PANIER_VIDE: "Le panier est vide.",
  LIGNE_ORIGINE_EN_DOUBLE: "Une même ligne du ticket d'origine figure deux fois dans le panier.",
  QTE_INVALIDE: "Quantité invalide sur une ligne.",
  TOTAL_LIGNE_INCOHERENT: "Montant de ligne incohérent : recharge le panier.",
  RABAIS_LIGNE_INVALIDE: "Rabais de ligne invalide (supérieur au montant de la ligne ?).",
  PRIX_ZERO_NON_CONFIRME: "Un article est à 0.– sans confirmation.",
  HORS_STOCK_NON_CONFIRME: "Un article non réassortable est en rupture sans confirmation.",
  TICKET_ORIGINE_INTROUVABLE: "Ticket d'origine introuvable.",
  LIGNE_ORIGINE_INVALIDE: "Ligne du ticket d'origine introuvable.",
  ARTICLE_DIFFERENT_DE_L_ORIGINE: "L'article retourné ne correspond pas à la ligne du ticket d'origine.",
  RETOUR_SUPERIEUR_AU_VENDU: "On ne peut pas rendre plus que ce qui a été vendu (retours déjà faits compris).",
  PRIX_RETOUR_DIFFERENT_DE_L_ORIGINE: "Le prix du retour diffère du ticket d'origine.",
  MONTANT_RETOUR_INCORRECT: "Montant du retour incorrect : recharge le ticket d'origine.",
  MOTIF_RETOUR_OBLIGATOIRE: "Un retour sans ticket exige un motif.",
  RABAIS_PANIER_INVALIDE: "Rabais panier invalide.",
  TOTAL_DIFFERENT: "Le total affiché ne correspond plus au calcul : vérifie le panier.",
  ANNULATION_INVALIDE: "Annulation invalide : seules des lignes du ticket d'origine peuvent y figurer.",
  PAIEMENT_INVALIDE: "Paiement invalide.",
  PAIEMENT_SENS_INVALIDE: "Paiement invalide.",
  PAIEMENTS_DIFFERENTS_DU_TOTAL: "Les paiements ne correspondent pas au total.",
  FICHE_SEULE_SUR_LE_TICKET: "Un paiement fiche est seul sur son ticket : pas d'articles avec.",
  PAS_DE_RABAIS_SUR_UNE_FICHE: "Pas de rabais sur un paiement fiche.",
  LIGNE_FICHE_INVALIDE: "Montant du paiement fiche invalide (multiple de 5 centimes, sans rabais).",
  TRANCHE_INVALIDE: "Choisir acompte ou solde.",
  COMMANDE_INVALIDE: "Commande introuvable, ou ce n'est pas une commande CMD-.",
  NUMERO_MANUSCRIT_INVALIDE: "Numéro de commande manuscrite invalide : 5 chiffres, de 50000 à 59999.",
  CLIENT_MANUSCRIT_OBLIGATOIRE: "Commande manuscrite : le nom du client est obligatoire.",
  REMBOURSEMENT_FICHE_SANS_TICKET: "Un paiement fiche ne se rembourse que depuis son ticket (Derniers tickets → Retour / annuler).",
  // Sessions de caisse (C4, migration 039)
  CAISSE_NON_OUVERTE: "La caisse n'est pas ouverte : ouvre-la (fond 1 200.–) avant d'encaisser.",
  CAISSE_DEJA_OUVERTE: "La caisse est déjà ouverte (sur ce poste ou un autre).",
  COMMENTAIRE_OBLIGATOIRE: "Écart de plus de 5.– : un commentaire est obligatoire pour fermer.",
  COUPURE_INCONNUE: "Comptage invalide : coupure inconnue.",
  COMPTAGE_INVALIDE: "Comptage invalide : nombres entiers positifs uniquement.",
  MOTIF_OBLIGATOIRE: "Un motif est obligatoire.",
  MONTANT_INVALIDE: "Montant invalide.",
  MOUVEMENT_INVALIDE: "Mouvement de caisse invalide.",
  SESSION_INCONNUE: "Session de caisse introuvable.",
  VENDEUR_INCONNU: "Vendeur inconnu ou désactivé : déverrouille à nouveau la caisse.",
};

/** Extrait le code (« TOTAL_DIFFERENT (base …) » → TOTAL_DIFFERENT) et son message. */
export function messageErreurRpc(brut: string): { code: string; message: string } {
  const code = brut.match(/[A-Z][A-Z_]+[A-Z]/)?.[0] ?? "";
  return { code: code || "ERREUR", message: MESSAGES_RPC[code] ?? brut };
}
