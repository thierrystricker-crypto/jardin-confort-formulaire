// lib/stats-commerciaux.ts
// ─────────────────────────────────────────────────────────────────────────────
// Rapprochement vendeur de caisse ↔ conseiller du formulaire (C4, 30.11.2026).
//
// La caisse enregistre le PRÉNOM du vendeur (vendeurs_caisse.prenom), le
// formulaire le nom complet (offres.commercial). Pour qu'une même personne
// n'ait qu'une ligne dans les statistiques, le prénom de caisse est remplacé
// par le nom complet du formulaire dont le premier mot est ce prénom (casse et
// accents ignorés) — seulement s'il n'y en a qu'UN. Sinon, le prénom reste tel quel.
// Aucun nom n'est écrit dans le code (dépôt public) : les noms complets sont lus
// en base, via stats_commandes_periode sur deux ans.
// ─────────────────────────────────────────────────────────────────────────────

import type { SupabaseClient } from "@supabase/supabase-js";

function normaliser(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
}

/** Noms complets des conseillers du formulaire (commandes des deux dernières années). */
export async function conseillersConnus(supabase: SupabaseClient): Promise<string[]> {
  const fin = new Date();
  const debut = new Date(fin.getTime() - 730 * 86400_000);
  const { data, error } = await supabase.rpc("stats_commandes_periode", {
    date_from: debut.toISOString(),
    date_to: fin.toISOString(),
  });
  if (error) return [];
  return ((data || []) as { commercial: string | null }[])
    .map(r => (r.commercial || "").trim())
    .filter(n => n && n !== "Non assigne");
}

/** Fonction de correspondance prénom de caisse → nom du formulaire. */
export function correspondance(connus: string[]): (prenom: string) => string {
  const parPrenom = new Map<string, string[]>();
  for (const nom of connus) {
    const premier = normaliser(nom.split(/\s+/)[0] || "");
    if (!premier) continue;
    parPrenom.set(premier, [...(parPrenom.get(premier) ?? []), nom]);
  }
  return (prenom: string) => {
    const candidats = parPrenom.get(normaliser(prenom)) ?? [];
    return candidats.length === 1 ? candidats[0] : prenom;
  };
}
