// lib/encaissements.ts
// ─────────────────────────────────────────────────────────────────────────────
// Ce que l'app SAIT des encaissements d'une commande — serveur uniquement.
// Extrait de app/api/acomptes/route.ts (02.11.2026) le 29.11.2026, pour être
// partagé avec la caisse (« Paiement fiche », migration 038).
//
// Trois sources :
//   • acomptes_wallee        — paiements réconciliés par Wallee (état FULFILL),
//                              enrichis de mode/tranche via transactions_wallee
//   • transactions_saferpay  — liens carte au statut PAID
//   • ventes_caisse_lignes   — paiements fiche encaissés à la caisse du magasin
//                              (type « fiche »), annulations déduites
//
// 🔴 RÈGLE, valable pour tous les consommateurs : la liste n'est JAMAIS
// exhaustive. Un virement bancaire direct (le QR-facture de la commande), un
// acompte payé à l'ancienne caisse ou par TWINT au comptoir n'apparaît nulle
// part. On n'affiche donc jamais « non payé » et on n'affirme jamais un reste
// à payer : au mieux une ESTIMATION, présentée comme telle.
// ─────────────────────────────────────────────────────────────────────────────

import { supabaseAdmin } from "@/lib/supabase";

export type Encaissement = {
  id: string;
  source: "wallee" | "saferpay" | "caisse";
  moyen: string;            // libellé lisible : « virement QR », « carte », « caisse · cash »…
  tranche: string | null;   // 'acompte' | 'solde' | null si inconnu
  montant: number | string | null;
  devise: string | null;
  paid_at: string | null;
  reference: string | null;
  test?: boolean;           // ticket de la série TEST (preview)
};

/** Une demande de paiement émise et PAS encore confirmée : peut-être déjà payée. */
export type DemandeEnAttente = {
  source: "wallee" | "saferpay" | "qr_libre";
  libelle: string;
  montant: number | null;
  cree_le: string | null;
};

function nomMoyenWallee(mode: string | null): string {
  if (mode === "qr") return "virement QR";
  if (mode === "postfinance") return "PostFinance / PayPal";
  return "moyen inconnu de l'app";
}

function nombre(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// ─── Source 3 : la caisse du magasin ─────────────────────────────────────────

type LigneFicheRow = {
  vente_id: string;
  position: number;
  qty: number;
  net_cts: number;
  tranche: string | null;
  origine_vente_id: string | null;
};

async function encaissementsCaisse(numero: string): Promise<Encaissement[]> {
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_lignes")
    .select("vente_id, position, qty, net_cts, tranche, origine_vente_id")
    .eq("type", "fiche")
    .ilike("commande_numero", numero);
  if (error) {
    // Migration 038 pas encore passée : la caisse ne connaît simplement aucun paiement fiche.
    console.error("ventes_caisse_lignes (fiche) select error:", error.message);
    return [];
  }
  const lignes = (data ?? []) as LigneFicheRow[];
  if (!lignes.length) return [];

  // Encaissement = ligne positive ; on retire ce que les annulations ont rendu.
  const rendu = new Map<string, number>();
  for (const l of lignes) {
    if (l.qty < 0 && l.origine_vente_id) rendu.set(l.origine_vente_id, (rendu.get(l.origine_vente_id) ?? 0) + -l.net_cts);
  }
  const positives = lignes.filter((l) => l.qty > 0);
  if (!positives.length) return [];

  const ids = positives.map((l) => l.vente_id);
  const [ventesR, paiementsR] = await Promise.all([
    supabaseAdmin.from("ventes_caisse").select("id, numero, serie, payee_at").in("id", ids),
    supabaseAdmin.from("ventes_caisse_paiements").select("vente_id, moyen").in("vente_id", ids),
  ]);
  const ventes = new Map(
    ((ventesR.data ?? []) as { id: string; numero: string; serie: string; payee_at: string }[]).map((v) => [v.id, v])
  );
  const moyens = new Map<string, Set<string>>();
  for (const p of (paiementsR.data ?? []) as { vente_id: string; moyen: string }[]) {
    if (!moyens.has(p.vente_id)) moyens.set(p.vente_id, new Set());
    moyens.get(p.vente_id)!.add(p.moyen);
  }

  const res: Encaissement[] = [];
  for (const l of positives) {
    const reste = l.net_cts - (rendu.get(l.vente_id) ?? 0);
    if (reste <= 0) continue; // annulé
    const v = ventes.get(l.vente_id);
    const m = Array.from(moyens.get(l.vente_id) ?? []).sort().join(" + ") || "?";
    const test = v?.serie === "TEST";
    res.push({
      id: l.vente_id,
      source: "caisse",
      moyen: `${test ? "caisse TEST" : "caisse"} · ${m}`,
      tranche: l.tranche,
      montant: reste / 100,
      devise: "CHF",
      paid_at: v?.payee_at ?? null,
      reference: v?.numero ?? null,
      test,
    });
  }
  return res;
}

// ─── Les trois sources réunies ───────────────────────────────────────────────

export async function lireEncaissements(numero: string): Promise<Encaissement[]> {
  const encaissements: Encaissement[] = [];

  // ─── Source 1 : Wallee (FULFILL) ───
  const { data: wallee, error: errWallee } = await supabaseAdmin
    .from("acomptes_wallee")
    .select("id, wallee_transaction_id, merchant_reference, montant, devise, state, paid_at")
    .ilike("merchant_reference", numero)
    .eq("state", "FULFILL")
    .order("paid_at", { ascending: false });
  if (errWallee) console.error("acomptes_wallee select error:", errWallee);

  const lignesWallee = (wallee || []) as Array<{
    id: string; wallee_transaction_id: number; merchant_reference: string | null;
    montant: number | string | null; devise: string | null; paid_at: string | null;
  }>;

  // Qualification mode/tranche depuis la table sœur, quand la transaction
  // est connue de l'app (une ligne venue du webshop ne le sera pas).
  const ids = lignesWallee.map((a) => a.wallee_transaction_id).filter((n) => Number.isFinite(n));
  const qualif = new Map<number, { mode: string; tranche: string }>();
  if (ids.length > 0) {
    const { data: txs, error: errTx } = await supabaseAdmin
      .from("transactions_wallee")
      .select("wallee_transaction_id, mode, tranche")
      .in("wallee_transaction_id", ids);
    if (errTx) console.error("transactions_wallee select error:", errTx);
    for (const t of (txs || []) as Array<{ wallee_transaction_id: number; mode: string; tranche: string }>) {
      qualif.set(t.wallee_transaction_id, { mode: t.mode, tranche: t.tranche });
    }
  }

  for (const a of lignesWallee) {
    const q = qualif.get(a.wallee_transaction_id);
    encaissements.push({
      id: a.id,
      source: "wallee",
      moyen: nomMoyenWallee(q?.mode ?? null),
      tranche: q?.tranche ?? null,
      montant: a.montant,
      devise: a.devise,
      paid_at: a.paid_at,
      reference: String(a.wallee_transaction_id),
    });
  }

  // ─── Source 2 : Saferpay (PAID) ───
  const { data: saferpay, error: errSp } = await supabaseAdmin
    .from("transactions_saferpay")
    .select("id, merchant_reference, montant, devise, tranche, statut, paid_at, transaction_id")
    .ilike("merchant_reference", numero)
    .eq("statut", "PAID")
    .order("paid_at", { ascending: false });
  if (errSp) console.error("transactions_saferpay select error:", errSp);

  for (const s of (saferpay || []) as Array<{
    id: string; montant: number | string | null; devise: string | null;
    tranche: string | null; paid_at: string | null; transaction_id: string | null;
  }>) {
    encaissements.push({
      id: s.id,
      source: "saferpay",
      moyen: "carte",
      tranche: s.tranche,
      montant: s.montant,
      devise: s.devise,
      paid_at: s.paid_at,
      reference: s.transaction_id,
    });
  }

  // ─── Source 3 : caisse du magasin ───
  encaissements.push(...(await encaissementsCaisse(numero)));

  encaissements.sort((a, b) => String(b.paid_at ?? "").localeCompare(String(a.paid_at ?? "")));
  return encaissements;
}

// ─── Demandes émises, pas (encore) confirmées ────────────────────────────────
// Un QR envoyé peut avoir été payé par virement sans être encore rapproché :
// c'est exactement le cas où un « reste à payer » calculé ferait payer deux fois.

const ETATS_WALLEE_MORTS = new Set(["FAILED", "VOIDED", "DECLINE", "FULFILL"]);

export async function lireDemandesEnAttente(numero: string): Promise<DemandeEnAttente[]> {
  const res: DemandeEnAttente[] = [];

  const [walleeR, payeesR, saferpayR, qrR] = await Promise.all([
    supabaseAdmin
      .from("transactions_wallee")
      .select("wallee_transaction_id, montant, state, mode, tranche, created_at")
      .ilike("merchant_reference", numero),
    supabaseAdmin.from("acomptes_wallee").select("wallee_transaction_id").ilike("merchant_reference", numero).eq("state", "FULFILL"),
    supabaseAdmin
      .from("transactions_saferpay")
      .select("montant, tranche, statut, created_at")
      .ilike("merchant_reference", numero)
      .eq("statut", "OPEN"),
    supabaseAdmin.from("qr_libres").select("montant, libelle, created_at").ilike("commande_numero", numero),
  ]);

  const payees = new Set(((payeesR.data ?? []) as { wallee_transaction_id: number }[]).map((p) => p.wallee_transaction_id));
  for (const t of (walleeR.data ?? []) as {
    wallee_transaction_id: number; montant: number | string | null; state: string | null;
    mode: string | null; tranche: string | null; created_at: string | null;
  }[]) {
    if (payees.has(t.wallee_transaction_id) || ETATS_WALLEE_MORTS.has(String(t.state ?? "").toUpperCase())) continue;
    res.push({
      source: "wallee",
      libelle: `Demande Wallee (${nomMoyenWallee(t.mode)}${t.tranche ? `, ${t.tranche}` : ""}) — état ${t.state ?? "?"}`,
      montant: nombre(t.montant),
      cree_le: t.created_at,
    });
  }
  for (const s of (saferpayR.data ?? []) as { montant: number | string | null; tranche: string | null; created_at: string | null }[]) {
    res.push({ source: "saferpay", libelle: `Lien carte Saferpay ouvert${s.tranche ? ` (${s.tranche})` : ""}`, montant: nombre(s.montant), cree_le: s.created_at });
  }
  for (const q of (qrR.data ?? []) as { montant: number | string | null; libelle: string | null; created_at: string | null }[]) {
    res.push({ source: "qr_libre", libelle: `QR libre « ${q.libelle || "Acompte"} » (paiement non suivi par l'app)`, montant: nombre(q.montant), cree_le: q.created_at });
  }
  for (const e of [walleeR.error, payeesR.error, saferpayR.error, qrR.error]) if (e) console.error("demandes en attente :", e.message);

  res.sort((a, b) => String(b.cree_le ?? "").localeCompare(String(a.cree_le ?? "")));
  return res;
}
