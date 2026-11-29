// app/api/caisse/attente/route.ts
// Tickets mis en attente (C1, 29.11.2026).
//
// GET  → { tickets: [...] } — sans le panier ; les tickets expirés (7 jours)
//        sont supprimés au passage : pas de tâche planifiée à maintenir.
// POST { libelle?, client_id?, panier, nb_articles, total_cts } → { ticket }
//
// Un ticket en attente ne porte AUCUN numéro TKT- et ne réserve AUCUN stock :
// à la reprise, le stock et le prix sont relus en direct (api/caisse/articles/etat).

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession } from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

const COLONNES = "id, libelle, vendeur_prenom, client_id, nb_articles, total_cts, created_at, expire_at";

export async function GET() {
  await supabaseAdmin.from("ventes_caisse_attente").delete().lt("expire_at", new Date().toISOString());
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_attente")
    .select(COLONNES)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ tickets: data ?? [] });
}

export async function POST(request: NextRequest) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const panier = body.panier;
  if (!panier || typeof panier !== "object" || !Array.isArray((panier as { lignes?: unknown }).lignes))
    return NextResponse.json({ error: "Panier invalide" }, { status: 400 });
  if (((panier as { lignes: unknown[] }).lignes).length === 0)
    return NextResponse.json({ error: "Le panier est vide" }, { status: 400 });
  if (JSON.stringify(panier).length > 200_000)
    return NextResponse.json({ error: "Panier trop volumineux" }, { status: 413 });

  const clientId = Number(body.client_id);
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_attente")
    .insert({
      libelle: typeof body.libelle === "string" ? body.libelle.trim().slice(0, 80) || null : null,
      vendeur_id: session.vendeur_id,
      vendeur_prenom: session.prenom,
      client_id: Number.isInteger(clientId) && clientId > 0 ? clientId : null,
      panier,
      nb_articles: Number.isInteger(body.nb_articles) ? body.nb_articles : null,
      total_cts: Number.isInteger(body.total_cts) ? body.total_cts : null,
    })
    .select(COLONNES)
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return poserSession(NextResponse.json({ ticket: data }), session);
}
