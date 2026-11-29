// app/api/caisse/journal/route.ts
// Journal de caisse — back-office (C4, 30.11.2026). Réservé à un administrateur.
//
// GET ?du=AAAA-MM-JJ&au=AAAA-MM-JJ&serie=TKT|TEST
//   → { serie, du, au, sessions: [...] , ouverte: {...} | null }
//   sessions = sessions FERMÉES dans la période (date de fermeture, heure de
//   Zurich), avec leur rapport figé ; ouverte = la session en cours (sans rapport).
//   Défaut : du 1er du mois au jour même, série de l'environnement.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession, serieCaisse } from "@/lib/caisse-session";
import { aujourdhuiZurich, bornesJourZurich } from "@/lib/caisse-tiroir";

export const dynamic = "force-dynamic";

const COLONNES =
  "id, serie, statut, ouverte_at, ouverte_par_prenom, fond_cts, fermee_at, fermee_par_prenom, compte_cts, attendu_cts, ecart_cts, commentaire, depot_cts, fond_reporte_cts, rapport";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const vendeur = lireSession(request);
  if (!vendeur) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec un code administrateur" }, { status: 401 });
  if (!vendeur.admin) return NextResponse.json({ error: "Journal de caisse réservé à un administrateur" }, { status: 403 });

  const sp = request.nextUrl.searchParams;
  const jour = aujourdhuiZurich();
  const du = DATE.test(sp.get("du") ?? "") ? (sp.get("du") as string) : `${jour.slice(0, 8)}01`;
  let au = DATE.test(sp.get("au") ?? "") ? (sp.get("au") as string) : jour;
  if (au < du) au = du;
  const serie = sp.get("serie") === "TEST" || sp.get("serie") === "TKT" ? (sp.get("serie") as string) : serieCaisse();

  const { debut } = bornesJourZurich(du);
  const { fin } = bornesJourZurich(au);

  // Peu de sessions par mois (une fermeture ≈ quelques jours à un mois) :
  // 1000 est un plafond de sécurité, signalé à la page s'il est atteint.
  const [fermees, ouverte] = await Promise.all([
    supabaseAdmin
      .from("caisse_sessions")
      .select(COLONNES)
      .eq("serie", serie)
      .eq("statut", "fermee")
      .gte("fermee_at", debut)
      .lt("fermee_at", fin)
      .order("fermee_at", { ascending: false })
      .range(0, 999),
    supabaseAdmin
      .from("caisse_sessions")
      .select("id, serie, statut, ouverte_at, ouverte_par_prenom, fond_cts")
      .eq("serie", serie)
      .eq("statut", "ouverte")
      .maybeSingle(),
  ]);
  if (fermees.error) return NextResponse.json({ error: fermees.error.message }, { status: 500 });
  if (ouverte.error) return NextResponse.json({ error: ouverte.error.message }, { status: 500 });

  const sessions = fermees.data ?? [];
  return poserSession(
    NextResponse.json({ serie, du, au, sessions, ouverte: ouverte.data ?? null, tronque: sessions.length >= 1000 }),
    vendeur
  );
}
