// app/api/caisse/session/route.ts
// Déverrouillage de la caisse (C1, 29.11.2026).
//
// GET    → { vendeurs: [{ id, prenom, a_un_code, bloque_jusqua }], session, initialisation, serie, carte_simulee }
//          session = vendeur actuellement déverrouillé (et prolonge son cookie), ou null.
//          initialisation = true tant qu'AUCUN administrateur n'a de code : l'écran
//          /caisse/vendeurs permet alors à l'admin de définir le sien.
// POST   { vendeur_id, code } → déverrouille. 5 codes faux → blocage 5 minutes.
// DELETE → verrouille (bouton 🔒, inactivité, après impression du ticket).
//
// Derrière le verrou d'accès de l'app (proxy.ts) : aucune déclaration publique.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import {
  BLOCAGE_MS,
  ESSAIS_MAX,
  carteSimuleeAutorisee,
  codeValide,
  effacerSession,
  lireSession,
  poserSession,
  serieCaisse,
  verifierCode,
} from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

type VendeurRow = {
  id: number;
  prenom: string;
  code_hash: string | null;
  admin: boolean;
  actif: boolean;
  essais_echoues: number;
  bloque_jusqua: string | null;
};

const COLONNES = "id, prenom, code_hash, admin, actif, essais_echoues, bloque_jusqua";

function estBloque(v: VendeurRow): boolean {
  return Boolean(v.bloque_jusqua && new Date(v.bloque_jusqua).getTime() > Date.now());
}

export async function GET(request: NextRequest) {
  const { data, error } = await supabaseAdmin
    .from("vendeurs_caisse")
    .select(COLONNES)
    .eq("actif", true)
    .order("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const vendeurs = (data ?? []) as VendeurRow[];

  const session = lireSession(request);
  const actuel = session ? vendeurs.find((v) => v.id === session.vendeur_id) : undefined;

  const res = NextResponse.json({
    vendeurs: vendeurs.map((v) => ({
      id: v.id,
      prenom: v.prenom,
      a_un_code: Boolean(v.code_hash),
      bloque_jusqua: estBloque(v) ? v.bloque_jusqua : null,
    })),
    session: actuel ? { vendeur_id: actuel.id, prenom: actuel.prenom, admin: actuel.admin } : null,
    initialisation: !vendeurs.some((v) => v.admin && v.code_hash),
    // Série TEST hors production (bandeau à l'écran) ; faux terminal carte autorisé ou non.
    serie: serieCaisse(),
    carte_simulee: carteSimuleeAutorisee(),
  });

  // Session valide → prolongée ; session d'un vendeur désactivé → effacée.
  if (actuel) return poserSession(res, { vendeur_id: actuel.id, prenom: actuel.prenom, admin: actuel.admin });
  if (session) return effacerSession(res);
  return res;
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { vendeur_id?: unknown; code?: unknown };
  const vendeurId = Number(body.vendeur_id);
  if (!Number.isInteger(vendeurId) || vendeurId <= 0)
    return NextResponse.json({ error: "Vendeur manquant" }, { status: 400 });
  if (!codeValide(body.code))
    return NextResponse.json({ error: "Le code compte 4 chiffres" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("vendeurs_caisse")
    .select(COLONNES)
    .eq("id", vendeurId)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const v = data as VendeurRow | null;
  if (!v || !v.actif) return NextResponse.json({ error: "Vendeur inconnu" }, { status: 404 });

  if (estBloque(v)) {
    return NextResponse.json(
      { error: "Trop de codes faux : réessaie plus tard", bloque_jusqua: v.bloque_jusqua },
      { status: 423 }
    );
  }
  if (!v.code_hash) {
    return NextResponse.json(
      { error: "Aucun code défini pour ce vendeur : demande à l'administrateur" },
      { status: 409 }
    );
  }

  if (!verifierCode(body.code, v.code_hash)) {
    const essais = v.essais_echoues + 1;
    const bloque = essais >= ESSAIS_MAX;
    await supabaseAdmin
      .from("vendeurs_caisse")
      .update({
        essais_echoues: bloque ? 0 : essais,
        bloque_jusqua: bloque ? new Date(Date.now() + BLOCAGE_MS).toISOString() : null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", v.id);
    return NextResponse.json(
      bloque
        ? { error: "Trop de codes faux : caisse bloquée 5 minutes pour ce vendeur" }
        : { error: "Code incorrect", essais_restants: ESSAIS_MAX - essais },
      { status: bloque ? 423 : 401 }
    );
  }

  if (v.essais_echoues !== 0 || v.bloque_jusqua) {
    await supabaseAdmin
      .from("vendeurs_caisse")
      .update({ essais_echoues: 0, bloque_jusqua: null, updated_at: new Date().toISOString() })
      .eq("id", v.id);
  }

  const res = NextResponse.json({ session: { vendeur_id: v.id, prenom: v.prenom, admin: v.admin } });
  return poserSession(res, { vendeur_id: v.id, prenom: v.prenom, admin: v.admin });
}

export async function DELETE() {
  return effacerSession(NextResponse.json({ success: true }));
}
