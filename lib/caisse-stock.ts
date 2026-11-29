// lib/caisse-stock.ts
// ─────────────────────────────────────────────────────────────────────────────
// Caisse boutique (C1, 29.11.2026) — sortie de stock Shopify d'un ticket payé.
// SERVEUR SEUL.
//
// Règles d'or tenues ici :
//   - DÉCRÉMENT UNIQUEMENT. Les lignes de retour (qty < 0) ne touchent jamais
//     Shopify : la RPC les a déjà mises dans stock_remises_attente ;
//   - appelé seulement juste après l'encaissement (acte explicite) ou par le
//     bouton « Relancer la sortie de stock » — jamais par un timer ;
//   - lib/shopify-stock.ts (sanctuarisé) est APPELÉ, jamais modifié.
//
// Pourquoi pas api/stock-movements/process : cette route lit `offres`, exige
// une Commande et cherche les articles par SKU. La caisse résout par
// shopifyVariantId (les SKU ne sont pas uniques) et trace dans le même
// journal stock_movements, comme la route de révision.
//
// Deux pièges de regroupement, relevés à la lecture du code le 29.11 :
//   - adjustInventory dérive sa clé d'idempotence de (ledgerUri, item, delta) :
//     deux lignes du même article avec la même quantité donneraient la même clé
//     et Shopify ignorerait la seconde EN SILENCE ;
//   - stock_movements porte un index unique (offre_slug, sku, reason) sur les
//     mouvements pending/completed.
// D'où : quantités REGROUPÉES par variante, et un `reason` qui reste unique
// par SKU même si deux variantes partagent un SKU.
// ─────────────────────────────────────────────────────────────────────────────

import { supabaseAdmin } from "@/lib/supabase";
import { adjustInventory, shopifyAdminGraphQL, SHOPIFY_LOCATION_ID } from "@/lib/shopify-stock";
import { createNotification } from "@/lib/notifications";

type LigneVendue = {
  type: string;
  shopify_variant_id: string | null;
  sku: string | null;
  titre: string;
  variante_titre: string | null;
  qty: number;
};

export type ResultatSortie = {
  sku: string;
  titre: string;
  qty: number;
  statut: "completed" | "failed" | "deja_fait" | "en_cours";
  erreur?: string;
};

export type BilanStock = {
  stock_statut: "fait" | "partiel" | "erreur" | "sans_objet";
  resultats: ResultatSortie[];
};

type VarianteResolue = {
  id: string;
  sku: string | null;
  inventoryItem: {
    id: string;
    inventoryLevel: { quantities: { name: string; quantity: number }[] } | null;
  } | null;
} | null;

async function resoudreVariante(variantGid: string): Promise<VarianteResolue> {
  const data = await shopifyAdminGraphQL<{ node: VarianteResolue }>(
    `query caisseVariante($id: ID!) {
      node(id: $id) {
        ... on ProductVariant {
          id
          sku
          inventoryItem {
            id
            inventoryLevel(locationId: "${SHOPIFY_LOCATION_ID}") {
              quantities(names: ["available"]) { name quantity }
            }
          }
        }
      }
    }`,
    { id: variantGid }
  );
  return data.node;
}

export async function sortirStockVente(vente: { id: string; numero: string; vendeur_prenom?: string | null }): Promise<BilanStock> {
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_lignes")
    .select("type, shopify_variant_id, sku, titre, variante_titre, qty")
    .eq("vente_id", vente.id)
    .order("position");
  if (error) throw new Error(error.message);

  // Regroupement par variante (lignes vendues Shopify seulement).
  const groupes = new Map<string, { variant: string; sku: string; titre: string; qty: number }>();
  for (const l of (data ?? []) as LigneVendue[]) {
    if (l.type !== "shopify" || l.qty <= 0 || !l.shopify_variant_id) continue;
    const g = groupes.get(l.shopify_variant_id);
    if (g) g.qty += l.qty;
    else
      groupes.set(l.shopify_variant_id, {
        variant: l.shopify_variant_id,
        sku: (l.sku ?? "").trim() || `VAR-${l.shopify_variant_id.split("/").pop()}`,
        titre: l.variante_titre ? `${l.titre} / ${l.variante_titre}` : l.titre,
        qty: l.qty,
      });
  }

  if (groupes.size === 0) {
    await majStatut(vente.id, "sans_objet");
    return { stock_statut: "sans_objet", resultats: [] };
  }

  const skusVus = new Map<string, number>();
  const ledgerUri = `gid://offres-jardin-confort/StockMovement/${vente.numero}`;
  const resultats: ResultatSortie[] = [];

  for (const g of groupes.values()) {
    // reason unique par SKU dans ce ticket (index unique offre_slug, sku, reason).
    const n = (skusVus.get(g.sku) ?? 0) + 1;
    skusVus.set(g.sku, n);
    const reason = n === 1 ? "vente_caisse" : `vente_caisse_${g.variant.split("/").pop()}`;
    const base = { sku: g.sku, titre: g.titre, qty: g.qty };

    // Déjà sorti (relance) ?
    const { data: existant } = await supabaseAdmin
      .from("stock_movements")
      .select("id, status")
      .eq("offre_slug", vente.numero)
      .eq("sku", g.sku)
      .eq("reason", reason)
      .in("status", ["pending", "completed"])
      .maybeSingle();
    if (existant) {
      const statut = (existant as { status: string }).status;
      resultats.push({ ...base, statut: statut === "completed" ? "deja_fait" : "en_cours" });
      continue;
    }

    const { data: mouvement, error: errInsert } = await supabaseAdmin
      .from("stock_movements")
      .insert({
        offre_slug: vente.numero,
        numero_affiche: vente.numero,
        sku: g.sku,
        product_title: g.titre,
        variant_id: g.variant,
        location_id: SHOPIFY_LOCATION_ID,
        quantity_change: -g.qty,
        reason,
        status: "pending",
      })
      .select("id")
      .single();
    if (errInsert || !mouvement) {
      resultats.push({ ...base, statut: "en_cours", erreur: "Mouvement déjà en cours" });
      continue;
    }
    const idMouvement = (mouvement as { id: number }).id;

    try {
      const variante = await resoudreVariante(g.variant);
      if (!variante?.inventoryItem) throw new Error("Variante introuvable dans Shopify");
      const avant =
        variante.inventoryItem.inventoryLevel?.quantities.find((q) => q.name === "available")?.quantity ?? null;

      const adj = await adjustInventory(variante.inventoryItem.id, -g.qty, ledgerUri);
      if (!adj.success) throw Object.assign(new Error(adj.error || "Erreur Shopify"), { raw: adj.raw });

      await supabaseAdmin
        .from("stock_movements")
        .update({
          status: "completed",
          inventory_item_id: variante.inventoryItem.id,
          quantity_before: avant,
          quantity_after: adj.newQuantity ?? (avant !== null ? avant - g.qty : null),
          shopify_response: (adj.raw as object | null) ?? null,
          executed_at: new Date().toISOString(),
        })
        .eq("id", idMouvement);
      resultats.push({ ...base, statut: "completed" });
    } catch (e) {
      const message = (e as Error).message;
      await supabaseAdmin
        .from("stock_movements")
        .update({
          status: "failed",
          error_message: message,
          shopify_response: ((e as { raw?: unknown }).raw as object | null) ?? null,
          executed_at: new Date().toISOString(),
        })
        .eq("id", idMouvement);
      resultats.push({ ...base, statut: "failed", erreur: message });
    }
  }

  const echecs = resultats.filter((r) => r.statut === "failed" || r.statut === "en_cours").length;
  const stock_statut: BilanStock["stock_statut"] =
    echecs === 0 ? "fait" : echecs === resultats.length ? "erreur" : "partiel";
  await majStatut(vente.id, stock_statut);

  if (echecs > 0) {
    const premier = resultats.find((r) => r.erreur)?.erreur ?? "";
    await createNotification({
      type: "stock_erreur",
      numero_affiche: vente.numero,
      type_document: "Ticket",
      commercial: vente.vendeur_prenom ?? null,
      titre: `⚠️ Sortie de stock incomplète pour ${vente.numero}`,
      message: `${resultats.length - echecs} OK · ${echecs} en erreur — ${premier}\nRelancer depuis la liste des tickets de la caisse.`,
    });
  }

  return { stock_statut, resultats };
}

async function majStatut(venteId: string, statut: BilanStock["stock_statut"]) {
  await supabaseAdmin
    .from("ventes_caisse")
    .update({ stock_statut: statut, stock_maj_at: new Date().toISOString() })
    .eq("id", venteId);
}
