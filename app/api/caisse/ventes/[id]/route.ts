// app/api/caisse/ventes/[id]/route.ts
// GET → { vente, lignes, paiements, retours, impressions }
//
// Sert le ticket imprimable ET le rappel d'un ticket dans le panier pour un
// retour ou une annulation. Chaque ligne porte ce qui en a DÉJÀ été rendu
// (deja_retourne_qty / deja_retourne_cts), pour que l'écran propose le reste
// au centime près — la base revérifie tout à l'encaissement.
//
// Lecture seule. Pas de session caisse exigée (réimpression caisse verrouillée) ;
// la route reste derrière le verrou d'accès de l'app.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

type LigneRow = {
  position: number;
  type: string;
  shopify_variant_id: string | null;
  product_id: string | null;
  sku: string | null;
  barcode: string | null;
  titre: string;
  variante_titre: string | null;
  qty: number;
  prix_unitaire_cts: number;
  compare_at_cts: number | null;
  rabais_ligne_cts: number;
  total_ligne_cts: number;
  net_cts: number;
  inventory_policy: string | null;
  origine_vente_id: string | null;
  origine_position: number | null;
  motif_retour: string | null;
  commentaire: string | null;
  commande_slug: string | null;
  commande_numero: string | null;
  tranche: string | null;
  commande_client: string | null;
};

type RetourRow = {
  vente_id: string;
  origine_position: number | null;
  qty: number;
  total_ligne_cts: number;
};

export async function GET(_request: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Id invalide" }, { status: 400 });

  const [venteR, lignesR, paiementsR, retoursR, impressionsR] = await Promise.all([
    supabaseAdmin
      .from("ventes_caisse")
      .select(
        "id, numero, serie, test, type, vente_origine_id, vendeur_prenom, client_id, client_snapshot, sous_total_cts, rabais_panier_cts, rabais_panier_pct, arrondi_cts, total_cts, tva_taux, tva_cts, stock_statut, payee_at, note"
      )
      .eq("id", id)
      .maybeSingle(),
    supabaseAdmin
      .from("ventes_caisse_lignes")
      .select(
        "position, type, shopify_variant_id, product_id, sku, barcode, titre, variante_titre, qty, prix_unitaire_cts, compare_at_cts, rabais_ligne_cts, total_ligne_cts, net_cts, inventory_policy, origine_vente_id, origine_position, motif_retour, commentaire, commande_slug, commande_numero, tranche, commande_client"
      )
      .eq("vente_id", id)
      .order("position"),
    supabaseAdmin
      .from("ventes_caisse_paiements")
      .select("position, moyen, sens, montant_cts, recu_cts, rendu_cts, simule, carte_ref")
      .eq("vente_id", id)
      .order("position"),
    supabaseAdmin
      .from("ventes_caisse_lignes")
      .select("vente_id, origine_position, qty, total_ligne_cts")
      .eq("origine_vente_id", id),
    supabaseAdmin.from("ventes_caisse_impressions").select("id", { count: "exact", head: true }).eq("vente_id", id),
  ]);

  const erreur = venteR.error || lignesR.error || paiementsR.error || retoursR.error;
  if (erreur) return NextResponse.json({ error: erreur.message }, { status: 500 });
  if (!venteR.data) return NextResponse.json({ error: "Ticket introuvable" }, { status: 404 });

  // Ce qui a déjà été rendu, ligne par ligne.
  const deja = new Map<number, { qty: number; cts: number }>();
  const ticketsRetour = new Set<string>();
  for (const r of (retoursR.data ?? []) as RetourRow[]) {
    if (r.origine_position === null) continue;
    ticketsRetour.add(r.vente_id);
    const d = deja.get(r.origine_position) ?? { qty: 0, cts: 0 };
    d.qty += -r.qty;
    d.cts += -r.total_ligne_cts;
    deja.set(r.origine_position, d);
  }

  let retours: { id: string; numero: string; type: string; payee_at: string }[] = [];
  if (ticketsRetour.size) {
    const { data } = await supabaseAdmin
      .from("ventes_caisse")
      .select("id, numero, type, payee_at")
      .in("id", Array.from(ticketsRetour))
      .order("payee_at");
    retours = (data ?? []) as typeof retours;
  }

  // Ticket carte des paiements au terminal fixe piloté (C2) : texte renvoyé par le
  // terminal à l'autorisation, journalisé dans caisse_terminal_operations (numéro masqué).
  type PaiementRow = { carte_ref: { terminal?: string; operation_id?: string } | null } & Record<string, unknown>;
  const paiementsBruts = (paiementsR.data ?? []) as PaiementRow[];
  const opIds = paiementsBruts
    .map((p) => (p.carte_ref?.terminal === "pilote" ? p.carte_ref.operation_id : undefined))
    .filter((x): x is string => typeof x === "string");
  const tickets = new Map<string, string | null>();
  if (opIds.length) {
    const { data: ops } = await supabaseAdmin
      .from("caisse_terminal_operations")
      .select("operation_id, ticket")
      .eq("evt", "auth")
      .in("operation_id", opIds);
    for (const o of (ops ?? []) as { operation_id: string; ticket: string | null }[]) tickets.set(o.operation_id, o.ticket);
  }
  const paiements = paiementsBruts.map((p) => ({
    ...p,
    ticket_carte: p.carte_ref?.operation_id ? tickets.get(p.carte_ref.operation_id) ?? null : null,
  }));

  const lignes = ((lignesR.data ?? []) as LigneRow[]).map((l) => ({
    ...l,
    deja_retourne_qty: deja.get(l.position)?.qty ?? 0,
    deja_retourne_cts: deja.get(l.position)?.cts ?? 0,
  }));

  return NextResponse.json({
    vente: venteR.data,
    lignes,
    paiements,
    retours,
    impressions: impressionsR.count ?? 0,
  });
}
