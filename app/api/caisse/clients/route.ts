// app/api/caisse/clients/route.ts
// GET ?q= → { clients: [...] } — recherche client RAPIDE pour la caisse.
//
// Même moteur que l'annuaire du dashboard (RPC search_clients_relevance :
// multi-mots, sans accents, téléphone, société, tri par pertinence), mais SANS
// le comptage des documents de chaque client que fait /api/clients (plusieurs
// secondes). La fiche complète reste à un clic (bouton « Fiche » de la caisse).
// Lecture seule. search_clients_relevance n'est pas une des 5 RPC du connecteur.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

type ClientRpc = {
  id: number;
  numero_client: string | null;
  nom: string | null;
  prenom: string | null;
  societe: string | null;
  email: string | null;
  tel1: string | null;
  npa: string | null;
  ville: string | null;
};

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length < 2) return NextResponse.json({ clients: [] });

  const { data, error } = await supabaseAdmin.rpc("search_clients_relevance", {
    search_term: q.slice(0, 100),
    max_results: 25,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const trouves = (data ?? []) as ClientRpc[];

  // Rue et n° : lus sur la fiche (lecture par clé primaire, 25 lignes max),
  // pour ne pas dépendre des colonnes que renvoie la RPC.
  const rues = new Map<number, string>();
  const ids = trouves.map((c) => c.id);
  if (ids.length > 0) {
    const { data: adresses } = await supabaseAdmin
      .from("clients")
      .select("id, rue, numero_rue")
      .in("id", ids);
    for (const a of (adresses ?? []) as { id: number; rue: string | null; numero_rue: string | null }[]) {
      const rue = [a.rue?.trim(), a.numero_rue?.trim()].filter(Boolean).join(" ");
      if (rue) rues.set(a.id, rue);
    }
  }

  const clients = trouves.map((c) => ({
    id: c.id,
    numero_client: c.numero_client,
    nom: c.nom,
    prenom: c.prenom,
    societe: c.societe,
    // Une adresse « sans-email. » est générée : jamais affichée.
    email: c.email && !c.email.toLowerCase().startsWith("sans-email.") ? c.email : null,
    tel1: c.tel1,
    rue: rues.get(c.id) ?? null,
    npa: c.npa,
    ville: c.ville,
  }));
  return NextResponse.json({ clients });
}
