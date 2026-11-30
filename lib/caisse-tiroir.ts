// lib/caisse-tiroir.ts
// ─────────────────────────────────────────────────────────────────────────────
// Caisse boutique (C4, 30.11.2026) — sessions de caisse, comptage, journal.
// Partagé navigateur / serveur : constantes et calculs purs, aucun accès base.
//
// Une session par série (TKT en prod, TEST en preview), partagée par tous les
// postes : ouverte avec un fond FIXE de 1 200.–, fermée par un comptage par
// coupure. La fermeture fige le rapport (ticket Z) et rouvre aussitôt une
// session avec le fond reporté ; le surplus part au coffre.
// Les calculs qui font foi sont en base (migration 039) : ceux-ci ne servent
// qu'à l'affichage pendant la saisie.
// ─────────────────────────────────────────────────────────────────────────────

/** Fond de caisse fixe (décision du 29.11.2026) : 1 200.–, non modifiable. */
export const FOND_CAISSE_CTS = 120000;
/** Au-delà de cet écart (en valeur absolue), le commentaire est obligatoire. */
export const ECART_COMMENTAIRE_CTS = 500;

export type Coupure = { cts: number; libelle: string; billet: boolean };

/** Coupures acceptées par la base (caisse_comptage_total), de la plus grande à la plus petite. */
export const COUPURES: Coupure[] = [
  { cts: 100000, libelle: "1000.–", billet: true },
  { cts: 20000, libelle: "200.–", billet: true },
  { cts: 10000, libelle: "100.–", billet: true },
  { cts: 5000, libelle: "50.–", billet: true },
  { cts: 2000, libelle: "20.–", billet: true },
  { cts: 1000, libelle: "10.–", billet: true },
  { cts: 500, libelle: "5.–", billet: false },
  { cts: 200, libelle: "2.–", billet: false },
  { cts: 100, libelle: "1.–", billet: false },
  { cts: 50, libelle: "0.50", billet: false },
  { cts: 20, libelle: "0.20", billet: false },
  { cts: 10, libelle: "0.10", billet: false },
  { cts: 5, libelle: "0.05", billet: false },
];

/** Comptage : coupure en centimes (clé texte) → nombre de pièces / billets. */
export type Comptage = Record<string, number>;

/** Garde les coupures connues avec un nombre entier positif ; null si invalide. */
export function nettoyerComptage(brut: unknown): Comptage | null {
  if (!brut || typeof brut !== "object" || Array.isArray(brut)) return null;
  const admises = new Set(COUPURES.map((c) => String(c.cts)));
  const out: Comptage = {};
  for (const [k, v] of Object.entries(brut as Record<string, unknown>)) {
    if (!admises.has(k)) return null;
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return null;
    if (n > 0) out[k] = n;
  }
  return out;
}

export function totalComptage(c: Comptage): number {
  return Object.entries(c).reduce((s, [k, n]) => s + Number(k) * n, 0);
}

export type MouvementType = "depot_coffre" | "apport" | "sortie" | "controle" | "tiroir";

export const LIBELLE_MOUVEMENT: Record<MouvementType, string> = {
  depot_coffre: "Dépôt coffre",
  apport: "Apport",
  sortie: "Sortie d'espèces",
  controle: "Contrôle de caisse",
  tiroir: "Ouverture du tiroir",
};

/** Canaux de paiement du rapport (clés produites par caisse_rapport). */
export const LIBELLE_CANAL: Record<string, string> = {
  cash: "Cash",
  terminal_mobile: "Terminal mobile",
  terminal_fixe: "Terminal fixe",
  terminal: "Terminal",
};

/** Rapport d'une session (jsonb de caisse_rapport, figé à la fermeture). */
export type RapportCaisse = {
  session_id: number;
  serie: "TKT" | "TEST";
  debut: string;
  fin: string;
  emporter: {
    nb_tickets: number;
    nb_ventes: number;
    nb_retours: number;
    nb_annulations: number;
    ca_cts: number;
    tva_cts: number;
    par_canal: Record<string, number>;
    par_vendeur: { prenom: string; nb: number; ca_cts: number }[];
    par_marque: { marque: string; qty: number; valeur_cts: number }[];
  };
  fiche: {
    nb_tickets: number;
    total_cts: number;
    par_canal: Record<string, number>;
    liste: { ticket: string; commande: string | null; tranche: string | null; montant_cts: number; vendeur: string; date: string }[];
  };
  total_par_canal: Record<string, number>;
  /** C2 (migration 040) : paiements au terminal fixe PILOTÉ, par marque de carte. Absent des rapports figés avant. */
  carte_par_marque?: { marque: string; nb: number; montant_cts: number }[];
  especes: {
    fond_cts: number;
    cash_encaisse_cts: number;
    cash_rembourse_cts: number;
    apports_cts: number;
    depots_coffre_cts: number;
    sorties_cts: number;
    attendu_cts: number;
  };
  mouvements: {
    type: MouvementType;
    montant_cts: number;
    motif: string | null;
    vendeur: string | null;
    poste: string | null;
    compte_cts: number | null;
    attendu_cts: number | null;
    ecart_cts: number | null;
    date: string;
  }[];
  cloture?: {
    comptage: Comptage;
    compte_cts: number;
    attendu_cts: number;
    ecart_cts: number;
    commentaire: string | null;
    depot_cts: number;
    fond_reporte_cts: number;
    fermee_par: string;
  };
};

// ── Postes ──────────────────────────────────────────────────────────────────
// Le tiroir ne s'ouvre que depuis le poste « comptoir » (celui relié à
// l'imprimante du tiroir) : un poste du bureau ne doit jamais pouvoir le faire.
// Réglage du POSTE (localStorage), posé par un administrateur.
export const CLE_POSTE_COMPTOIR = "jc-caisse-poste-comptoir";
export const CLE_NOM_POSTE = "jc-caisse-nom-poste";

export function estPosteComptoir(): boolean {
  try {
    return window.localStorage.getItem(CLE_POSTE_COMPTOIR) === "1";
  } catch {
    return false;
  }
}

export function nomPoste(): string {
  try {
    return window.localStorage.getItem(CLE_NOM_POSTE) || (estPosteComptoir() ? "Comptoir" : "Poste");
  } catch {
    return "Poste";
  }
}

// ── Dates (heure de Zurich) ─────────────────────────────────────────────────

/** Date du jour à Zurich (jamais toISOString().slice : la veille après 23 h). */
export function aujourdhuiZurich(): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(new Date());
}

/** Bornes UTC d'un jour civil de Zurich. */
export function bornesJourZurich(jour: string): { debut: string; fin: string } {
  const [a, m, j] = jour.split("-").map(Number);
  const midiUtc = new Date(Date.UTC(a, m - 1, j, 12));
  const heureZurich = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", hourCycle: "h23" }).format(midiUtc)
  );
  const decalageH = heureZurich - 12; // +1 en hiver, +2 en été
  const debut = new Date(Date.UTC(a, m - 1, j, 0) - decalageH * 3600_000);
  const fin = new Date(debut.getTime() + 24 * 3600_000);
  return { debut: debut.toISOString(), fin: fin.toISOString() };
}

export function dateHeureZurich(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short" });
}
