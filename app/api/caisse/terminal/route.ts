// app/api/caisse/terminal/route.ts
// Journal des opérations du terminal FIXE piloté par le relais (C2, 30.11.2026).
// Table caisse_terminal_operations (migration 040) : AJOUT SEUL, jamais modifiée.
//
// POST → enregistre un événement d'une opération du relais :
//   { evt: 'auth' | 'valide' | 'refuse_caisse' | 'a_verifier', operation_id, type,
//     vente_id, position, montant_cts, auth?, ticket?, engage_cts?, origine_operation_id?, poste? }
//   🔴 L'événement 'auth' est écrit AVANT que la caisse demande la validation au
//   terminal : si cette écriture échoue, la caisse refuse le paiement (rien débité).
//   Un réessai réseau ne double rien (unique operation_id + evt).
// GET ?vente_id=<uuid>   → { operations } du ticket ;
// GET ?origine=<op>      → { operations } qui annulent ce débit (reversal déjà fait ?) ;
// GET ?orphelins=1       → { orphelins } : opérations VALIDÉES au terminal (7 derniers
//                          jours, série courante) sans paiement de ticket — le client a
//                          payé, ou été remboursé, mais aucun ticket ne le porte.
//
// Session caisse obligatoire : le vendeur vient du cookie signé, jamais du corps.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession, serieCaisse } from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OP = /^[0-9a-f]{16}$/;
const EVTS = new Set(["auth", "valide", "refuse_caisse", "a_verifier"]);

function texte(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}
function entier(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
}

export async function POST(request: NextRequest) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const evt = typeof body.evt === "string" && EVTS.has(body.evt) ? body.evt : null;
  const operationId = typeof body.operation_id === "string" && OP.test(body.operation_id) ? body.operation_id : null;
  const type = body.type === "debit" || body.type === "reversal" ? body.type : null;
  const venteId = typeof body.vente_id === "string" && UUID.test(body.vente_id) ? body.vente_id : null;
  const position = entier(body.position);
  const montant = entier(body.montant_cts);
  if (!evt || !operationId || !type || !venteId || !position || position < 1 || !montant || montant <= 0) {
    return poserSession(NextResponse.json({ error: "Événement terminal invalide" }, { status: 400 }), session);
  }
  const origine = typeof body.origine_operation_id === "string" && OP.test(body.origine_operation_id) ? body.origine_operation_id : null;
  if (type === "reversal" && !origine) {
    return poserSession(NextResponse.json({ error: "Reversal sans opération d'origine" }, { status: 400 }), session);
  }

  const a = (body.auth && typeof body.auth === "object" ? body.auth : {}) as Record<string, unknown>;
  const ligne = {
    operation_id: operationId,
    evt,
    type,
    serie: serieCaisse(),
    vente_id: venteId,
    position,
    montant_cts: montant,
    ref_number: texte(a.ref_number, 20),
    trx_ref_num: texte(a.trx_ref_num, 20),
    auth_code: texte(a.auth_code, 20),
    trx_seq_num: texte(a.trx_seq_num, 20),
    marque: texte(a.marque, 60),
    marque_libelle: texte(a.marque_libelle, 60),
    brand_id: texte(a.brand_id, 10),
    mode_saisie: texte(a.mode_saisie, 10),
    ticket: texte(body.ticket, 4000),
    engage_cts: entier(body.engage_cts),
    origine_operation_id: origine,
    vendeur_id: session.vendeur_id,
    vendeur_prenom: session.prenom,
    poste: texte(body.poste, 60),
  };
  if (evt === "auth" && (!ligne.ref_number || !ligne.trx_ref_num || !ligne.auth_code)) {
    return poserSession(NextResponse.json({ error: "Autorisation sans ses références" }, { status: 400 }), session);
  }

  // INSERT … ON CONFLICT DO NOTHING : un réessai ne double rien et ne modifie rien.
  const { error } = await supabaseAdmin
    .from("caisse_terminal_operations")
    .upsert(ligne, { onConflict: "operation_id,evt", ignoreDuplicates: true });
  if (error) return poserSession(NextResponse.json({ error: error.message }, { status: 500 }), session);
  return poserSession(NextResponse.json({ ok: true }), session);
}

const COLONNES =
  "operation_id, evt, type, vente_id, position, montant_cts, ref_number, trx_ref_num, auth_code, marque, marque_libelle, engage_cts, origine_operation_id, vendeur_prenom, poste, created_at";

type OpLue = { operation_id: string; evt: string; type: string; vente_id: string; montant_cts: number; ref_number: string | null; marque_libelle: string | null; vendeur_prenom: string | null; created_at: string };

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;

  if (q.get("orphelins") === "1") {
    const depuis = new Date(Date.now() - 7 * 86400_000).toISOString();
    const { data, error } = await supabaseAdmin
      .from("caisse_terminal_operations")
      .select(COLONNES)
      .eq("evt", "valide")
      .eq("serie", serieCaisse())
      .gte("created_at", depuis)
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const ops = (data ?? []) as unknown as OpLue[];
    if (!ops.length) return NextResponse.json({ orphelins: [] });
    const { data: pay, error: errP } = await supabaseAdmin
      .from("ventes_caisse_paiements")
      .select("carte_ref")
      .in("carte_ref->>operation_id", ops.map((o) => o.operation_id));
    if (errP) return NextResponse.json({ error: errP.message }, { status: 500 });
    const portees = new Set(((pay ?? []) as { carte_ref: { operation_id?: string } | null }[]).map((p) => p.carte_ref?.operation_id));
    return NextResponse.json({ orphelins: ops.filter((o) => !portees.has(o.operation_id)) });
  }

  const origine = q.get("origine") ?? "";
  if (OP.test(origine)) {
    const { data, error } = await supabaseAdmin
      .from("caisse_terminal_operations")
      .select(COLONNES)
      .eq("origine_operation_id", origine)
      .order("created_at");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ operations: data ?? [] });
  }

  const venteId = q.get("vente_id") ?? "";
  if (!UUID.test(venteId)) return NextResponse.json({ error: "vente_id invalide" }, { status: 400 });
  const { data, error } = await supabaseAdmin
    .from("caisse_terminal_operations")
    .select(COLONNES)
    .eq("vente_id", venteId)
    .order("created_at");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ operations: data ?? [] });
}
