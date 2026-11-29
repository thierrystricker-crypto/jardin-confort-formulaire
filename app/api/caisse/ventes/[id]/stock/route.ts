// app/api/caisse/ventes/[id]/stock/route.ts
// POST → relance la sortie de stock Shopify d'un ticket payé dont la sortie a
// échoué (stock_statut « partiel » ou « erreur »).
//
// Acte explicite d'un vendeur identifié (session caisse obligatoire) — jamais
// automatique. Idempotent : ce qui est déjà sorti n'est pas ressorti.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession } from "@/lib/caisse-session";
import { sortirStockVente } from "@/lib/caisse-stock";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, ctx: Ctx) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });

  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Id invalide" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("ventes_caisse")
    .select("id, numero, stock_statut")
    .eq("id", id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Ticket introuvable" }, { status: 404 });

  const vente = data as { id: string; numero: string; stock_statut: string };
  if (vente.stock_statut === "fait" || vente.stock_statut === "sans_objet")
    return poserSession(NextResponse.json({ stock: { stock_statut: vente.stock_statut, resultats: [] } }), session);

  try {
    const stock = await sortirStockVente({ id: vente.id, numero: vente.numero, vendeur_prenom: session.prenom });
    return poserSession(NextResponse.json({ stock }), session);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
