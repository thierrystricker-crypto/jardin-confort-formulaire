// lib/terminal-relais.ts
// ─────────────────────────────────────────────────────────────────────────────
// Caisse boutique (C2, 30.11.2026) — lien entre /caisse et le relais local du
// terminal FIXE (dossier relais-caisse/ du dépôt). NAVIGATEUR SEUL.
//
// Le relais tourne sur le poste de caisse et n'écoute que sur 127.0.0.1. Son
// port et son jeton sont saisis UNE fois sur le poste (jumelage, réglages du
// bouton 🗄 Caisse) et gardés dans le localStorage du poste : jamais dans le
// dépôt (public), jamais dans Vercel.
//
// 🔴 Chrome demande une permission (« accès aux applis de cet appareil ») au
// premier appel : ne jamais appeler le relais au chargement d'une page, la
// demande doit naître d'un clic (bouton « Tester », « Envoyer au terminal »).
// ─────────────────────────────────────────────────────────────────────────────

export const CLE_RELAIS = "jc-caisse-relais";
export const CLE_RELAIS_TEST_REEL = "jc-caisse-relais-test-reel";

export type JumelageRelais = { port: number; jeton: string };

export type EtapeOperation =
  | "en_file" | "demarrage" | "attente_carte" | "auth" | "finalisation"
  | "valide" | "refuse" | "refuse_caisse" | "abandon" | "delai" | "erreur" | "a_verifier";

/** Champs de l'autorisation transmis par le relais (liste blanche : aucune donnée de carte). */
export type AuthTerminal = {
  auth_code: string;
  ref_number: string;
  trx_ref_num: string;
  trx_seq_num: string;
  marque: string;
  marque_libelle: string;
  brand_id: string;
  montant_cts: number;
  devise: string;
  mode_saisie: string;
  heure_terminal: string;
  ecrseq: string;
  acq_id: string;
};

export type OperationRelais = {
  id: string;
  cle: string;
  type: "debit" | "reversal";
  montant_cts: number;
  etape: EtapeOperation;
  finale: boolean;
  auth: AuthTerminal | null;
  ticket: string | null;
  erreur: { code?: string; message: string } | null;
  fin: { outcome: number; auto: boolean; engage_cts: number } | null;
  messages: { at: string; texte: string }[];
};

export type EtatRelais = {
  relais: string;
  version: string;
  connecte: boolean;
  tour_ouvert: boolean | null;
  lecteur: number | null;
  derniere_exception: { code: string; message: string; at: string } | null;
  operation_en_cours: OperationRelais | null;
};

export function lireJumelage(): JumelageRelais | null {
  try {
    const j = JSON.parse(window.localStorage.getItem(CLE_RELAIS) || "null") as Partial<JumelageRelais> | null;
    if (j && Number.isInteger(j.port) && (j.port as number) > 0 && (j.port as number) < 65536 && typeof j.jeton === "string" && j.jeton.length >= 32) {
      return { port: j.port as number, jeton: j.jeton };
    }
  } catch { /* ignore */ }
  return null;
}

export function enregistrerJumelage(j: JumelageRelais | null): void {
  try {
    if (j) window.localStorage.setItem(CLE_RELAIS, JSON.stringify(j));
    else window.localStorage.removeItem(CLE_RELAIS);
  } catch { /* ignore */ }
}

/** Série TEST : le relais ne sert que si l'essai RÉEL est coché sur le poste (il débite vraiment). */
export function testReelAutorise(): boolean {
  try { return window.localStorage.getItem(CLE_RELAIS_TEST_REEL) === "1"; } catch { return false; }
}

export function reglerTestReel(v: boolean): void {
  try {
    if (v) window.localStorage.setItem(CLE_RELAIS_TEST_REEL, "1");
    else window.localStorage.removeItem(CLE_RELAIS_TEST_REEL);
  } catch { /* ignore */ }
}

/** Le paiement au terminal fixe passe-t-il par le relais sur ce poste ? */
export function relaisActif(serieTest: boolean): boolean {
  return lireJumelage() !== null && (!serieTest || testReelAutorise());
}

export class ErreurRelais extends Error {
  statut: number | null;
  constructor(message: string, statut: number | null) {
    super(message);
    this.statut = statut;
  }
}

/** Appel au relais local. GET ou POST JSON, avec le jeton du poste. */
export async function appelRelais<T>(
  chemin: string,
  options: { methode?: "GET" | "POST"; corps?: unknown; delaiMs?: number } = {}
): Promise<T> {
  const j = lireJumelage();
  if (!j) throw new ErreurRelais("Relais non jumelé sur ce poste", null);
  const post = (options.methode ?? "GET") === "POST";
  const ctrl = new AbortController();
  const minuteur = window.setTimeout(() => ctrl.abort(), options.delaiMs ?? 8000);
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${j.jeton}` };
    if (post) headers["Content-Type"] = "application/json";
    const res = await fetch(`http://127.0.0.1:${j.port}${chemin}`, {
      method: post ? "POST" : "GET",
      headers,
      body: post ? JSON.stringify(options.corps ?? {}) : undefined,
      signal: ctrl.signal,
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as { erreur?: string };
    if (!res.ok) throw new ErreurRelais(json.erreur || `Relais : HTTP ${res.status}`, res.status);
    return json as T;
  } catch (e) {
    if (e instanceof ErreurRelais) throw e;
    throw new ErreurRelais("Relais injoignable : programme arrêté sur le poste, ou accès local refusé par Chrome", null);
  } finally {
    window.clearTimeout(minuteur);
  }
}

/** État de la permission Chrome « accès local » (boucle locale) pour ce site. */
export async function permissionLocale(): Promise<"granted" | "denied" | "prompt" | "inconnu"> {
  try {
    const p = await navigator.permissions.query({ name: "loopback-network" as PermissionName });
    return p.state;
  } catch {
    return "inconnu";
  }
}

export const LIBELLE_ETAPE: Record<EtapeOperation, string> = {
  en_file: "Envoi au terminal…",
  demarrage: "Préparation du terminal…",
  attente_carte: "Le client présente sa carte sur le terminal",
  auth: "Carte acceptée — enregistrement…",
  finalisation: "Validation du paiement…",
  valide: "Paiement accepté",
  refuse: "Paiement refusé par le terminal",
  refuse_caisse: "Paiement annulé — rien n'a été débité",
  abandon: "Paiement abandonné — rien n'a été débité",
  delai: "Aucune carte présentée dans le délai — rien n'a été débité",
  erreur: "Erreur du terminal",
  a_verifier: "Issue incertaine — contrôler le terminal",
};

/** Libellés d'une ANNULATION (reversal) : pas de carte, et on n'y parle pas de « paiement ». */
export const LIBELLE_ETAPE_ANNULATION: Record<EtapeOperation, string> = {
  en_file: "Envoi de l'annulation au terminal…",
  demarrage: "Préparation du terminal…",
  attente_carte: "Annulation en cours au terminal…",
  auth: "Annulation acceptée — enregistrement…",
  finalisation: "Validation de l'annulation…",
  valide: "Annulation acceptée",
  refuse: "Annulation refusée par le terminal",
  refuse_caisse: "Annulation non faite — rien n'a changé au terminal",
  abandon: "Annulation abandonnée — rien n'a changé au terminal",
  delai: "Annulation sans réponse — rien n'a changé au terminal",
  erreur: "Erreur du terminal",
  a_verifier: "Issue incertaine — contrôler le terminal",
};
