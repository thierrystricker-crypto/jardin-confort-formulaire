// Afficheur client (second écran du PC de caisse).
//
// La caisse et l'afficheur sont deux fenêtres du MÊME Chrome, sur le même PC :
// elles se parlent par BroadcastChannel, sans serveur, sans base, sans Shopify.
// C'est instantané et ça tient même quand internet ralentit.
//
// 🔴 L'afficheur est un document CLIENT : la caisse ne lui envoie que ce que le
// client peut voir. Jamais de stock ni de rareté (« sur commande », quantités),
// jamais de commentaire interne, de note, de SKU, de code ou de nom de vendeur.
// Le filtrage se fait ICI, à l'envoi : ce qui n'est pas envoyé ne peut pas
// s'afficher par erreur.

import { totalLigne, type LigneCaisse, type TotauxCaisse } from "@/lib/caisse";

export const CANAL_AFFICHEUR = "jc-caisse-afficheur";

export type LigneAfficheur = {
  titre: string;
  variante: string | null;
  image: string | null;
  qty: number;
  prix_unitaire_cts: number;
  prix_normal_cts: number | null; // prix barré (article soldé)
  rabais_cts: number;             // rabais de ligne, positif
  total_cts: number;
  retour: boolean;
};

export type SuiviPaiement = {
  a_payer_cts: number;  // montant de la part en cours, ou total
  deja_cts: number;     // parts déjà encaissées (paiement en plusieurs moyens)
  recu_cts: number | null;
  rendu_cts: number | null;
};

export type EtatAfficheur =
  | { mode: "accueil" }
  | {
      mode: "panier" | "paiement";
      lignes: LigneAfficheur[];
      sous_total_cts: number;
      rabais_panier_cts: number;
      total_cts: number;
      tva_cts: number;
      nb_articles: number;
      paiement: SuiviPaiement | null;
    }
  | { mode: "merci"; total_cts: number; rendu_cts: number | null };

export type MessageAfficheur = { type: "etat"; etat: EtatAfficheur } | { type: "demande" };

export function versAfficheur(l: LigneCaisse): LigneAfficheur {
  const solde = l.compare_at_cts && l.compare_at_cts > l.prix_unitaire_cts ? l.compare_at_cts : null;
  return {
    titre: l.titre,
    variante: l.variante_titre || null,
    image: l.image || null,
    qty: l.qty,
    prix_unitaire_cts: l.prix_unitaire_cts,
    prix_normal_cts: solde,
    rabais_cts: Math.abs(l.rabais_ligne_cts),
    total_cts: totalLigne(l),
    retour: l.qty < 0,
  };
}

export function etatPanier(
  lignes: LigneCaisse[],
  totaux: TotauxCaisse,
  paiement: SuiviPaiement | null
): EtatAfficheur {
  if (!lignes.length) return { mode: "accueil" };
  return {
    mode: paiement ? "paiement" : "panier",
    lignes: lignes.map(versAfficheur),
    sous_total_cts: totaux.sous_total_cts,
    rabais_panier_cts: totaux.rabais_panier_cts,
    total_cts: totaux.total_cts,
    tva_cts: totaux.tva_cts,
    nb_articles: totaux.nb_articles,
    paiement,
  };
}

// Option du POSTE (localStorage) : rouvrir l'afficheur à chaque déverrouillage.
export const CLE_AFFICHEUR_AUTO = "jc-caisse-afficheur-auto";

export function afficheurAuto(): boolean {
  try { return window.localStorage.getItem(CLE_AFFICHEUR_AUTO) === "1"; } catch { return false; }
}

export function reglerAfficheurAuto(oui: boolean): void {
  try { window.localStorage.setItem(CLE_AFFICHEUR_AUTO, oui ? "1" : "0"); } catch { /* ignore */ }
}

// La fenêtre ouverte par CETTE page : pour ne pas la rouvrir (et la recharger)
// si elle est déjà là.
let fenetre: Window | null = null;

/**
 * Ouvre l'afficheur. Rend false si Chrome a bloqué la fenêtre. Si Chrome connaît les écrans (Window Management API, une
 * autorisation demandée une fois), la fenêtre se place sur l'écran secondaire ;
 * sinon elle s'ouvre normalement et on la glisse sur le second écran (F11 = plein écran).
 */
export async function ouvrirAfficheur(): Promise<boolean> {
  if (fenetre && !fenetre.closed) return true; // déjà ouverte : on n'y touche pas
  type Ecran = { isPrimary: boolean; availLeft: number; availTop: number; availWidth: number; availHeight: number };
  const w = window as unknown as { getScreenDetails?: () => Promise<{ screens: Ecran[] }> };
  let options = "popup,width=1280,height=800";
  try {
    if (w.getScreenDetails) {
      const { screens } = await w.getScreenDetails();
      const second = screens.find((s) => !s.isPrimary);
      if (second) {
        options = `popup,left=${second.availLeft},top=${second.availTop},width=${second.availWidth},height=${second.availHeight}`;
      }
    }
  } catch {
    /* autorisation refusée : ouverture simple */
  }
  fenetre = window.open("/caisse/afficheur", "jc-afficheur", options);
  return Boolean(fenetre);
}
