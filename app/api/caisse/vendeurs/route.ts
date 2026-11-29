// app/api/caisse/vendeurs/route.ts
// Administration des vendeurs de la caisse (C1, 29.11.2026).
//
// GET   → { vendeurs: [...], initialisation }   (session administrateur requise,
//          sauf en initialisation)
// PATCH { vendeur_id, code?, actif?, debloquer? } → { vendeur }
//
// Réservé à une session caisse ADMIN (vendeurs_caisse.admin). Exception unique,
// l'INITIALISATION : tant qu'aucun administrateur n'a de code, on peut définir
// le code d'un administrateur sans session — sinon personne ne pourrait jamais
// déverrouiller l'écran d'administration. Dès qu'un admin a un code, la porte
// se referme d'elle-même.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { codeValide, hacherCode, lireSession, poserSession } from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

type VendeurRow = {
  id: number;
  prenom: string;
  code_hash: string | null;
  admin: boolean;
  actif: boolean;
  bloque_jusqua: string | null;
};

const COLONNES = "id, prenom, code_hash, admin, actif, bloque_jusqua";

async function chargerVendeurs(): Promise<VendeurRow[]> {
  const { data, error } = await supabaseAdmin.from("vendeurs_caisse").select(COLONNES).order("id");
  if (error) throw new Error(error.message);
  return (data ?? []) as VendeurRow[];
}

function versPublic(v: VendeurRow) {
  return {
    id: v.id,
    prenom: v.prenom,
    admin: v.admin,
    actif: v.actif,
    a_un_code: Boolean(v.code_hash),
    bloque_jusqua: v.bloque_jusqua && new Date(v.bloque_jusqua).getTime() > Date.now() ? v.bloque_jusqua : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    const vendeurs = await chargerVendeurs();
    const initialisation = !vendeurs.some((v) => v.admin && v.code_hash);
    const session = lireSession(request);
    if (!initialisation && !session?.admin)
      return NextResponse.json({ error: "Réservé à un administrateur de la caisse" }, { status: 403 });

    const res = NextResponse.json({ vendeurs: vendeurs.map(versPublic), initialisation });
    return session ? poserSession(res, session) : res;
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      vendeur_id?: unknown;
      code?: unknown;
      actif?: unknown;
      debloquer?: unknown;
    };
    const vendeurId = Number(body.vendeur_id);
    if (!Number.isInteger(vendeurId) || vendeurId <= 0)
      return NextResponse.json({ error: "Vendeur manquant" }, { status: 400 });

    const vendeurs = await chargerVendeurs();
    const cible = vendeurs.find((v) => v.id === vendeurId);
    if (!cible) return NextResponse.json({ error: "Vendeur inconnu" }, { status: 404 });

    const initialisation = !vendeurs.some((v) => v.admin && v.code_hash);
    const session = lireSession(request);
    const autorise =
      session?.admin ||
      // Initialisation : seulement le code d'un administrateur, rien d'autre.
      (initialisation && cible.admin && body.code !== undefined && body.actif === undefined && !body.debloquer);
    if (!autorise)
      return NextResponse.json({ error: "Réservé à un administrateur de la caisse" }, { status: 403 });

    const maj: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body.code !== undefined) {
      if (!codeValide(body.code)) return NextResponse.json({ error: "Le code compte 4 chiffres" }, { status: 400 });
      maj.code_hash = hacherCode(body.code);
      maj.essais_echoues = 0;
      maj.bloque_jusqua = null;
    }
    if (typeof body.actif === "boolean") {
      if (!body.actif && cible.id === session?.vendeur_id)
        return NextResponse.json({ error: "On ne se désactive pas soi-même" }, { status: 400 });
      maj.actif = body.actif;
    }
    if (body.debloquer === true) {
      maj.essais_echoues = 0;
      maj.bloque_jusqua = null;
    }

    const { data, error } = await supabaseAdmin
      .from("vendeurs_caisse")
      .update(maj)
      .eq("id", cible.id)
      .select(COLONNES)
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const res = NextResponse.json({ vendeur: versPublic(data as VendeurRow) });
    return session ? poserSession(res, session) : res;
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
