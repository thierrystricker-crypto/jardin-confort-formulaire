// app/api/caisse/attente/[id]/route.ts
// GET    → { ticket } avec son panier (pour la reprise)
// DELETE → retire le ticket de la file (après reprise, ou abandon)

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession } from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Id invalide" }, { status: 400 });
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_attente")
    .select("id, libelle, vendeur_prenom, client_id, panier, nb_articles, total_cts, created_at, expire_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Ticket en attente introuvable (déjà repris ?)" }, { status: 404 });
  return NextResponse.json({ ticket: data });
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Id invalide" }, { status: 400 });
  const { error } = await supabaseAdmin.from("ventes_caisse_attente").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return poserSession(NextResponse.json({ success: true }), session);
}
