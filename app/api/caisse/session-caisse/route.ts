// app/api/caisse/session-caisse/route.ts
// Session de caisse (C4, 30.11.2026) : ouverture, mouvements, fermeture.
// Une seule session ouverte par série (TKT en prod, TEST en preview), partagée
// par tous les postes. Le vendeur vient toujours du cookie signé, jamais du corps.
//
// GET  → { serie, ouverte: { id, ouverte_at, ouverte_par_prenom, fond_cts } | null,
//          derniere_fermee: { id, fermee_at, fermee_par_prenom } | null }
//        L'attendu n'est PAS renvoyé : le vendeur compte « à l'aveugle », puis
//        voit l'écart (contrôle ou aperçu de fermeture).
//
// POST { action: "ouvrir" }
//      { action: "mouvement", type, montant_cts?, motif?, comptage?, poste? }
//      { action: "apercu", comptage }            → compté / attendu / écart, sans rien écrire
//      { action: "fermer", comptage, commentaire? } → { session_fermee, session_ouverte, … }
//
// Toutes les écritures passent par les RPC de la migration 039 (verrou, preuves).

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession, serieCaisse } from "@/lib/caisse-session";
import { messageErreurRpc } from "@/lib/caisse";
import { ECART_COMMENTAIRE_CTS, nettoyerComptage, totalComptage } from "@/lib/caisse-tiroir";

export const dynamic = "force-dynamic";

const TYPES = ["depot_coffre", "apport", "sortie", "controle", "tiroir"] as const;

type SessionRow = { id: number; ouverte_at: string; ouverte_par_prenom: string | null; fond_cts: number };
type FermeeRow = { id: number; fermee_at: string; fermee_par_prenom: string | null };

function erreurRpc(message: string) {
  const { code, message: texte } = messageErreurRpc(message);
  return NextResponse.json({ error: texte, code }, { status: 409 });
}

async function sessionOuverte(serie: string): Promise<SessionRow | null> {
  const { data, error } = await supabaseAdmin
    .from("caisse_sessions")
    .select("id, ouverte_at, ouverte_par_prenom, fond_cts")
    .eq("serie", serie)
    .eq("statut", "ouverte")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SessionRow | null) ?? null;
}

export async function GET(request: NextRequest) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée" }, { status: 401 });
  const serie = serieCaisse();
  try {
    const ouverte = await sessionOuverte(serie);
    const { data: f } = await supabaseAdmin
      .from("caisse_sessions")
      .select("id, fermee_at, fermee_par_prenom")
      .eq("serie", serie)
      .eq("statut", "fermee")
      .order("fermee_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return poserSession(
      NextResponse.json({ serie, ouverte, derniere_fermee: (f as FermeeRow | null) ?? null }),
      session
    );
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });
  const serie = serieCaisse();
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = body.action;

  try {
    if (action === "ouvrir") {
      const { data, error } = await supabaseAdmin.rpc("ouvrir_session_caisse", {
        p_serie: serie,
        p_vendeur_id: session.vendeur_id,
      });
      if (error) return erreurRpc(error.message);
      return poserSession(NextResponse.json({ ouverte: data }), session);
    }

    if (action === "mouvement") {
      const type = TYPES.find((t) => t === body.type);
      if (!type) return NextResponse.json({ error: "Mouvement invalide" }, { status: 400 });
      const montant = Number(body.montant_cts ?? 0);
      if (!Number.isInteger(montant) || montant < 0 || montant > 100_000_000)
        return NextResponse.json({ error: "Montant invalide" }, { status: 400 });
      const p: Record<string, unknown> = {
        serie,
        vendeur_id: session.vendeur_id,
        type,
        montant_cts: montant,
        motif: typeof body.motif === "string" ? body.motif.slice(0, 300) : null,
        poste: typeof body.poste === "string" ? body.poste.slice(0, 60) : null,
      };
      if (type === "controle") {
        const comptage = nettoyerComptage(body.comptage);
        if (!comptage) return NextResponse.json({ error: "Comptage invalide" }, { status: 400 });
        p.comptage = comptage;
      }
      const { data, error } = await supabaseAdmin.rpc("mouvement_caisse", { p });
      if (error) return erreurRpc(error.message);
      return poserSession(NextResponse.json({ mouvement: data }), session);
    }

    if (action === "apercu") {
      const comptage = nettoyerComptage(body.comptage);
      if (!comptage) return NextResponse.json({ error: "Comptage invalide" }, { status: 400 });
      const ouverte = await sessionOuverte(serie);
      if (!ouverte) return erreurRpc("CAISSE_NON_OUVERTE");
      const { data, error } = await supabaseAdmin.rpc("caisse_attendu", { p_session: ouverte.id });
      if (error) return erreurRpc(error.message);
      const compte = totalComptage(comptage);
      const attendu = Number(data);
      const ecart = compte - attendu;
      return poserSession(
        NextResponse.json({
          compte_cts: compte,
          attendu_cts: attendu,
          ecart_cts: ecart,
          commentaire_obligatoire: Math.abs(ecart) > ECART_COMMENTAIRE_CTS,
        }),
        session
      );
    }

    if (action === "fermer") {
      const comptage = nettoyerComptage(body.comptage);
      if (!comptage) return NextResponse.json({ error: "Comptage invalide" }, { status: 400 });
      const { data, error } = await supabaseAdmin.rpc("fermer_session_caisse", {
        p: {
          serie,
          vendeur_id: session.vendeur_id,
          comptage,
          commentaire: typeof body.commentaire === "string" ? body.commentaire.slice(0, 500) : null,
        },
      });
      if (error) return erreurRpc(error.message);
      return poserSession(NextResponse.json({ fermeture: data }), session);
    }

    return NextResponse.json({ error: "Action inconnue" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
