// app/api/stats/summary/route.ts
// Résumé « par commercial » du dashboard : commandes du formulaire
// (RPC stats_commandes_periode) + ventes à l'emporter de la caisse boutique
// (C4, 30.11.2026), réparties sur le vendeur du ticket.
// 🔴 Les paiements fiche (acomptes / soldes de commandes CMD-) ne sont PAS du
// chiffre d'affaires : la commande est déjà comptée côté formulaire. La vue
// `ventes` (source magasin, migration 039) les exclut, annulations comprises,
// ainsi que la série TEST. La RPC n'est pas modifiée (le connecteur MCP peut
// s'en servir).

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { conseillersConnus, correspondance } from "@/lib/stats-commerciaux";

export const dynamic = "force-dynamic";

function getCurrentExercice(date = new Date()) {
  const month = date.getMonth();
  const year = date.getFullYear();
  const startYear = month >= 9 ? year : year - 1;
  return {
    label: `${startYear}-${(startYear + 1).toString().slice(2)}`,
    start: new Date(startYear, 9, 1),
    end:   new Date(startYear + 1, 9, 1),
  };
}

function resolvePeriod(period: string, from?: string | null, to?: string | null) {
  const now = new Date();

  if (period === "today") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start, end, label: "Aujourd'hui" };
  }
  if (period === "month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end   = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { start, end, label: "Ce mois" };
  }
  if (period === "year") {
    const start = new Date(now.getFullYear(), 0, 1);
    const end   = new Date(now.getFullYear() + 1, 0, 1);
    return { start, end, label: `Année ${now.getFullYear()}` };
  }
  if (period === "exercice") {
    const ex = getCurrentExercice(now);
    return { start: ex.start, end: ex.end, label: `Exercice ${ex.label}` };
  }
  if (period === "custom" && from && to) {
    return { start: new Date(from), end: new Date(to), label: `${from} → ${to}` };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end   = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { start, end, label: "Ce mois" };
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const period = searchParams.get("period") || "month";
  const from   = searchParams.get("from");
  const to     = searchParams.get("to");

  const { start, end, label } = resolvePeriod(period, from, to);

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );

  const { data, error } = await supabase.rpc("stats_commandes_periode", {
    date_from: start.toISOString(),
    date_to:   end.toISOString(),
  });

  if (error) {
    console.error("[stats/summary] RPC error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  type Row = {
    commercial: string;
    nb_commandes: number;
    total_qty: number;
    total_montant: number;
  };

  const rowsApp: Row[] = (data || []).map((r: Row) => ({
    // Réhabilite le label stylé côté client
    commercial: r.commercial === "Non assigne" ? "— Non assigné" : r.commercial,
    nb_commandes: Number(r.nb_commandes) || 0,
    total_qty:    Number(r.total_qty)    || 0,
    total_montant: Number(r.total_montant) || 0,
  }));

  // ── Caisse boutique : ventes à l'emporter par vendeur (lecture paginée :
  //    PostgREST tronque à 1000 lignes sans le dire) ──
  // Prénom de caisse → nom complet du formulaire (une ligne par personne).
  const versNom = correspondance(await conseillersConnus(supabase));
  const caisse = new Map<string, Row>();
  const PAGE = 1000;
  for (let page = 0; page < 50; page++) {
    const { data: v, error: e } = await supabase
      .from("ventes")
      .select("vente_id, commercial, ca, nb_articles")
      .eq("source", "magasin")
      .gte("date_vente", start.toISOString())
      .lt("date_vente", end.toISOString())
      .order("vente_id", { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (e) {
      console.error("[stats/summary] ventes magasin:", e);
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
    const lignes = (v || []) as { commercial: string | null; ca: unknown; nb_articles: unknown }[];
    for (const l of lignes) {
      const prenom = (l.commercial || "").trim();
      const nom = prenom ? versNom(prenom) : "— Non assigné";
      const c = caisse.get(nom) ?? { commercial: nom, nb_commandes: 0, total_qty: 0, total_montant: 0 };
      c.nb_commandes += 1;
      c.total_qty += Number(l.nb_articles) || 0;
      c.total_montant += Number(l.ca) || 0;
      caisse.set(nom, c);
    }
    if (lignes.length < PAGE) break;
  }

  // Fusion par nom (même libellé = même personne), tri par montant décroissant.
  const parNom = new Map<string, Row>(rowsApp.map(r => [r.commercial, { ...r }]));
  for (const c of caisse.values()) {
    const r = parNom.get(c.commercial);
    if (r) {
      r.nb_commandes += c.nb_commandes;
      r.total_qty += c.total_qty;
      r.total_montant += c.total_montant;
    } else {
      parNom.set(c.commercial, { ...c });
    }
  }
  const rows: Row[] = Array.from(parNom.values())
    .map(r => ({ ...r, total_montant: Math.round(r.total_montant * 100) / 100 }))
    .sort((a, b) => b.total_montant - a.total_montant);
  const caisseTotal = Array.from(caisse.values()).reduce((s, c) => s + c.total_montant, 0);

  const totals = rows.reduce(
    (acc, r) => ({
      nb_commandes: acc.nb_commandes + r.nb_commandes,
      total_qty:    acc.total_qty    + r.total_qty,
      total_montant: acc.total_montant + r.total_montant,
    }),
    { nb_commandes: 0, total_qty: 0, total_montant: 0 }
  );

  return NextResponse.json({
    period: label,
    from: start.toISOString(),
    to:   end.toISOString(),
    totals,
    byCommercial: rows,
    // Part de la caisse boutique comprise dans ces chiffres (ventes à l'emporter).
    dont_caisse: {
      nb_tickets: Array.from(caisse.values()).reduce((s, c) => s + c.nb_commandes, 0),
      total_montant: Math.round(caisseTotal * 100) / 100,
    },
  });
}