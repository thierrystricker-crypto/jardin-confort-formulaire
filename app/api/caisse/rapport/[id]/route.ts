// app/api/caisse/rapport/[id]/route.ts
// Rapport d'une session de caisse (C4, 30.11.2026).
//
// GET → { session, rapport, provisoire }
//   - session FERMÉE : le rapport figé à la fermeture (ticket Z). Lisible sans
//     session caisse (derrière le verrou d'accès de l'app), comme un ticket :
//     il s'imprime juste après la fermeture, caisse parfois déjà verrouillée.
//   - session OUVERTE : rapport provisoire (ticket X), calculé en direct.
//     Réservé à un administrateur : il montre l'attendu, que le vendeur ne doit
//     pas voir avant de compter.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession } from "@/lib/caisse-session";
import { messageErreurRpc } from "@/lib/caisse";

export const dynamic = "force-dynamic";

type Row = {
  id: number;
  serie: string;
  statut: "ouverte" | "fermee";
  ouverte_at: string;
  ouverte_par_prenom: string | null;
  fond_cts: number;
  fermee_at: string | null;
  fermee_par_prenom: string | null;
  rapport: unknown;
};

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return NextResponse.json({ error: "Session invalide" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("caisse_sessions")
    .select("id, serie, statut, ouverte_at, ouverte_par_prenom, fond_cts, fermee_at, fermee_par_prenom, rapport")
    .eq("id", n)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const s = data as Row | null;
  if (!s) return NextResponse.json({ error: "Session introuvable" }, { status: 404 });

  const { rapport, ...entete } = s;
  if (s.statut === "fermee") return NextResponse.json({ session: entete, rapport, provisoire: false });

  const vendeur = lireSession(request);
  if (!vendeur?.admin)
    return NextResponse.json({ error: "Rapport provisoire réservé à un administrateur (déverrouille la caisse avec ton code)" }, { status: 403 });
  const { data: r, error: e } = await supabaseAdmin.rpc("caisse_rapport", { p_session: n });
  if (e) return NextResponse.json({ error: messageErreurRpc(e.message).message }, { status: 409 });
  return NextResponse.json({ session: entete, rapport: r, provisoire: true });
}
