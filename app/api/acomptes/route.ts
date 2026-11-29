// app/api/acomptes/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// GET ?numero=CMD-80923 : TOUS les encaissements connus pour ce document,
// quelle que soit leur origine — chantier « Lien carte Saferpay », 02.11.2026.
//
// Trois sources (logique dans lib/encaissements.ts depuis le 29.11.2026) :
//   • acomptes_wallee        — paiements réconciliés par Wallee (état FULFILL),
//                              enrichis de mode/tranche via transactions_wallee
//   • transactions_saferpay  — liens carte au statut PAID
//   • ventes_caisse_lignes   — paiements fiche encaissés à la caisse du magasin
//                              (migration 038), annulations déduites
//
// 🔴 RÈGLE D'AFFICHAGE, valable pour tous les consommateurs de cette route :
// on n'affiche JAMAIS « non payé ». L'absence de ligne signifie « nous ne
// savons pas », pas « le client n'a pas payé » — un acompte réglé en espèces au
// magasin, par TWINT au comptoir ou par virement QR n'apparaît nulle part ici.
// Un vendeur qui annoncerait « vous n'avez pas payé » à un client qui a payé
// serait pire que pas d'information du tout. (La caisse du magasin couvre
// désormais les paiements au comptoir ; les virements directs restent invisibles.)
//
// Route INTERNE : protégée par proxy.ts (cookie jc_acces). Lecture seule.
// L'ancienne route /api/acomptes-wallee reste en place et inchangée.
// ─────────────────────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { lireEncaissements } from "@/lib/encaissements";

export type { Encaissement } from "@/lib/encaissements";

export async function GET(req: NextRequest) {
  try {
    const numero = (req.nextUrl.searchParams.get("numero") || "").trim();
    if (!numero) return NextResponse.json({ error: "Paramètre numero requis" }, { status: 400 });
    const encaissements = await lireEncaissements(numero);
    return NextResponse.json({ encaissements });
  } catch (err) {
    console.error("acomptes GET error:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
