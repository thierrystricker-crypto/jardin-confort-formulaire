// app/api/caisse/journal/route.ts
// Journal de caisse — back-office (C4, 30.11.2026). Réservé à un administrateur.
//
// GET ?du=AAAA-MM-JJ&au=AAAA-MM-JJ&serie=TKT|TEST
//   → { serie, du, au, depuis_ouverture, sessions: [...], ouverte: {... , rapport} | null }
//   sessions = sessions FERMÉES dans la période (date de fermeture, heure de
//   Zurich), avec leur rapport figé ; ouverte = la session en cours, avec son
//   rapport PROVISOIRE calculé en direct (rien n'y est figé).
//   Sans `du` : depuis la dernière ouverture (la session en cours) jusqu'à
//   aujourd'hui — les sessions fermées avant elle n'y figurent pas. Sans session
//   ouverte : depuis le 1er du mois. Série par défaut : celle de l'environnement.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession, serieCaisse } from "@/lib/caisse-session";
import { aujourdhuiZurich, bornesJourZurich } from "@/lib/caisse-tiroir";

export const dynamic = "force-dynamic";

const COLONNES =
  "id, serie, statut, ouverte_at, ouverte_par_prenom, fond_cts, fermee_at, fermee_par_prenom, compte_cts, attendu_cts, ecart_cts, commentaire, depot_cts, fond_reporte_cts, rapport";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Date civile de Zurich d'un instant (AAAA-MM-JJ). */
function jourZurich(iso: string): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(new Date(iso));
}

export async function GET(request: NextRequest) {
  const vendeur = lireSession(request);
  if (!vendeur) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec un code administrateur" }, { status: 401 });
  if (!vendeur.admin) return NextResponse.json({ error: "Journal de caisse réservé à un administrateur" }, { status: 403 });

  const sp = request.nextUrl.searchParams;
  const jour = aujourdhuiZurich();
  const serie = sp.get("serie") === "TEST" || sp.get("serie") === "TKT" ? (sp.get("serie") as string) : serieCaisse();

  const ouverte = await supabaseAdmin
    .from("caisse_sessions")
    .select("id, serie, statut, ouverte_at, ouverte_par_prenom, fond_cts")
    .eq("serie", serie)
    .eq("statut", "ouverte")
    .maybeSingle();
  if (ouverte.error) return NextResponse.json({ error: ouverte.error.message }, { status: 500 });
  const enCours = ouverte.data as { id: number; ouverte_at: string } | null;

  // Période : demandée, sinon depuis la dernière ouverture, sinon depuis le 1er du mois.
  const duDemande = DATE.test(sp.get("du") ?? "") ? (sp.get("du") as string) : null;
  const depuisOuverture = !duDemande && Boolean(enCours);
  const du = duDemande ?? (enCours ? jourZurich(enCours.ouverte_at) : `${jour.slice(0, 8)}01`);
  let au = DATE.test(sp.get("au") ?? "") ? (sp.get("au") as string) : jour;
  if (au < du) au = du;
  const { fin } = bornesJourZurich(au);

  // Peu de sessions par mois (une fermeture ≈ quelques jours à un mois) :
  // 1000 est un plafond de sécurité, signalé à la page s'il est atteint.
  let requete = supabaseAdmin
    .from("caisse_sessions")
    .select(COLONNES)
    .eq("serie", serie)
    .eq("statut", "fermee")
    .lt("fermee_at", fin)
    .order("fermee_at", { ascending: false })
    .range(0, 999);
  // Depuis la dernière ouverture : la session fermée juste avant (fermée au même
  // instant que l'ouverture de la suivante) n'en fait pas partie.
  requete = depuisOuverture && enCours
    ? requete.gt("fermee_at", enCours.ouverte_at)
    : requete.gte("fermee_at", bornesJourZurich(du).debut);
  const fermees = await requete;
  if (fermees.error) return NextResponse.json({ error: fermees.error.message }, { status: 500 });

  // Rapport provisoire de la session en cours (calculé en direct, rien n'est figé).
  let rapportEnCours: unknown = null;
  if (enCours) {
    const { data, error } = await supabaseAdmin.rpc("caisse_rapport", { p_session: enCours.id });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    rapportEnCours = data;
  }

  const sessions = fermees.data ?? [];
  return poserSession(
    NextResponse.json({
      serie,
      du,
      au,
      depuis_ouverture: depuisOuverture,
      sessions,
      ouverte: ouverte.data ? { ...ouverte.data, rapport: rapportEnCours } : null,
      tronque: sessions.length >= 1000,
    }),
    vendeur
  );
}
