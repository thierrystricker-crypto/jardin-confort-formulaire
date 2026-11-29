// app/api/caisse/ventes/[id]/impression/route.ts
// POST → enregistre une impression du ticket et dit si c'est un DUPLICATA.
//
// La première impression est l'original ; toutes les suivantes portent la
// mention « DUPLICATA », pour qu'un ticket réimprimé ne passe jamais pour un
// second paiement. Journal en ajout seul (ventes_caisse_impressions).
// Session caisse facultative : on réimprime aussi caisse verrouillée.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession } from "@/lib/caisse-session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Id invalide" }, { status: 400 });

  const { count, error: errCount } = await supabaseAdmin
    .from("ventes_caisse_impressions")
    .select("id", { count: "exact", head: true })
    .eq("vente_id", id);
  if (errCount) return NextResponse.json({ error: errCount.message }, { status: 500 });

  const duplicata = (count ?? 0) > 0;
  const session = lireSession(request);
  const { error } = await supabaseAdmin
    .from("ventes_caisse_impressions")
    .insert({ vente_id: id, vendeur_id: session?.vendeur_id ?? null, duplicata });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ duplicata, numero_impression: (count ?? 0) + 1 });
}
