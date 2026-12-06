// app/api/caisse/fiche/route.ts
// GET ?q=… → retrouver la COMMANDE qu'un client vient payer à la caisse
// (« Paiement fiche », migration 038).
//
//   q = « CMD-80666 » (saisi ou scanné : QR « numéro » de la commande)
//       → { commande } : la commande, ce que l'app sait de ses encaissements,
//         et les demandes de paiement émises mais pas confirmées ;
//   q = « Dupuis Mag » (QR « nom du client » de la commande) ou un nom tapé
//       → { choix: [...] } : les commandes de ce client, à choisir.
//   ?slug=… → { commande } directement (après un choix).
//   q = « 50123 » (5 chiffres commençant par 5) et AUCUNE CMD-50123 dans l'app
//       → { manuscrite } : commande MANUSCRITE (bon papier, migration 041) :
//         numéro, dernier nom de client tapé, et ce que la CAISSE a déjà
//         encaissé sous ce numéro (série courante). Rien d'autre n'est connu.
//
// 🔴 SEULES LES COMMANDES « CMD- » (type_document = 'Commande'). Un DEV- est
// refusé avec un message : l'offre doit d'abord devenir une commande.
// 🔴 Lecture seule : rien n'est jamais écrit dans offres. Pas de stock affiché.
// numero_affiche n'est pas unique : la commande se désigne par son SLUG.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, serieCaisse } from "@/lib/caisse-session";
import { lireDemandesEnAttente, lireEncaissements } from "@/lib/encaissements";

export const dynamic = "force-dynamic";

const CHAMPS_LISTE =
  "slug, numero_affiche, type_document, statut, date_document, total_ttc, client_societe, client_nom, client_prenom, client_npa, client_ville, created_at";
const CHAMPS_COMMANDE = `${CHAMPS_LISTE}, payment_mode, data`;

type CommandeRow = {
  slug: string;
  numero_affiche: string | null;
  type_document: string | null;
  statut: string | null;
  date_document: string | null;
  total_ttc: number | string | null;
  client_societe: string | null;
  client_nom: string | null;
  client_prenom: string | null;
  client_npa: string | null;
  client_ville: string | null;
  created_at: string | null;
  payment_mode?: string | null;
  data?: Record<string, unknown> | null;
};

type LigneDoc = { type?: string; title?: string; sku?: string; qty?: number | string };

function versCts(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

function resume(c: CommandeRow) {
  return {
    slug: c.slug,
    numero: c.numero_affiche,
    statut: c.statut,
    date_document: c.date_document,
    total_cts: versCts(c.total_ttc),
    client: {
      societe: c.client_societe,
      nom: c.client_nom,
      prenom: c.client_prenom,
      npa: c.client_npa,
      ville: c.client_ville,
    },
  };
}

async function detail(c: CommandeRow) {
  const numero = c.numero_affiche ?? "";
  const lignesDoc = Array.isArray(c.data?.lines) ? (c.data!.lines as LigneDoc[]) : [];
  const articles = lignesDoc.filter((l) => l.type !== "comment" && l.type !== "media");
  const [encaissements, demandes] = await Promise.all([lireEncaissements(numero), lireDemandesEnAttente(numero)]);
  return {
    ...resume(c),
    payment_mode: c.payment_mode ?? null,
    nb_lignes: articles.length,
    nb_articles: articles.reduce((s, l) => s + (Number(l.qty) > 0 ? Number(l.qty) : 0), 0),
    apercu: articles.slice(0, 3).map((l) => ({ titre: String(l.title ?? l.sku ?? "Article"), qty: Number(l.qty) || 0 })),
    encaissements,
    demandes,
  };
}

type LigneFicheRow = { vente_id: string; total_ligne_cts: number; tranche: string | null; commande_client: string | null };
type VenteRow = { id: string; numero: string; payee_at: string | null };

/** Commande manuscrite (041) : ce que la caisse a déjà encaissé sous ce numéro. */
async function manuscrite(numero: string) {
  const { data, error } = await supabaseAdmin
    .from("ventes_caisse_lignes")
    .select("vente_id, total_ligne_cts, tranche, commande_client")
    .eq("type", "fiche")
    .eq("commande_numero", numero)
    .is("commande_slug", null)
    .limit(200);
  if (error) throw new Error(error.message);
  const lignes = (data ?? []) as LigneFicheRow[];
  const ventes = new Map<string, VenteRow>();
  const ids = Array.from(new Set(lignes.map((l) => l.vente_id)));
  if (ids.length) {
    const { data: vs, error: e2 } = await supabaseAdmin
      .from("ventes_caisse")
      .select("id, numero, payee_at")
      .in("id", ids)
      .eq("serie", serieCaisse());
    if (e2) throw new Error(e2.message);
    for (const v of (vs ?? []) as VenteRow[]) ventes.set(v.id, v);
  }
  const encaissements = lignes
    .filter((l) => ventes.has(l.vente_id))
    .map((l) => {
      const v = ventes.get(l.vente_id) as VenteRow;
      return { ticket: v.numero, date: v.payee_at, tranche: l.tranche, montant_cts: l.total_ligne_cts, client: l.commande_client };
    })
    .sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")));
  const derniers = encaissements.filter((e) => e.client);
  return { numero, client: derniers.length ? derniers[derniers.length - 1].client : null, encaissements };
}

function refusNonCommande(c: CommandeRow): string | null {
  if (c.type_document !== "Commande" || !(c.numero_affiche ?? "").toUpperCase().startsWith("CMD-")) {
    return `${c.numero_affiche ?? "Ce document"} n'est pas une commande CMD- : transforme d'abord l'offre en commande.`;
  }
  return null;
}

export async function GET(request: NextRequest) {
  if (!lireSession(request)) return NextResponse.json({ error: "Caisse verrouillée" }, { status: 401 });

  const slug = (request.nextUrl.searchParams.get("slug") ?? "").trim();
  const brut = (request.nextUrl.searchParams.get("q") ?? "").trim();

  try {
    // ── Par slug (après un choix dans la liste) ──
    if (slug) {
      const { data, error } = await supabaseAdmin.from("offres").select(CHAMPS_COMMANDE).eq("slug", slug).maybeSingle();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const c = data as CommandeRow | null;
      if (!c) return NextResponse.json({ error: "Commande introuvable" }, { status: 404 });
      const refus = refusNonCommande(c);
      if (refus) return NextResponse.json({ error: refus }, { status: 400 });
      return NextResponse.json({ commande: await detail(c) });
    }

    if (brut.length < 2) return NextResponse.json({ error: "Scanne le QR de la commande ou tape son numéro" }, { status: 400 });

    // ── Un numéro de document (CMD-80666, et on reconnaît DEV- pour le refuser) ──
    // Un numéro seul (« 80666 ») est lu comme « CMD-80666 » : c'est ce que le
    // vendeur tape le plus souvent.
    const num = /^\d{3,}$/.test(brut)
      ? `CMD-${brut}`
      : brut.toUpperCase().match(/\b(CMD|DEV)-[0-9][0-9-]*\b/)?.[0];
    if (num) {
      if (num.startsWith("DEV-")) {
        return NextResponse.json({ error: `${num} est une offre : seules les commandes CMD- se paient en caisse. Transforme d'abord l'offre en commande.` }, { status: 400 });
      }
      const { data, error } = await supabaseAdmin
        .from("offres")
        .select(CHAMPS_COMMANDE)
        .ilike("numero_affiche", num)
        .eq("type_document", "Commande")
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      const rows = (data ?? []) as unknown as CommandeRow[];
      // 5xxxx sans CMD- correspondante : commande MANUSCRITE (bon papier, 041).
      if (!rows.length && /^5\d{4}$/.test(brut)) return NextResponse.json({ manuscrite: await manuscrite(brut) });
      if (!rows.length) return NextResponse.json({ error: `Aucune commande ${num}.` }, { status: 404 });
      if (rows.length > 1) {
        // numero_affiche n'est pas unique : on ne choisit pas à la place du vendeur.
        return NextResponse.json({ choix: rows.map(resume), message: `Plusieurs commandes portent le numéro ${num} : choisis la bonne.` });
      }
      return NextResponse.json({ commande: await detail(rows[0]) });
    }

    // ── Un nom : QR « Dupuis Mag » (on retire « Mag ») ou saisie libre ──
    const nom = brut.replace(/\s+mag\.?$/i, "").replace(/[%,()*\\]/g, " ").trim();
    const mots = nom.split(/\s+/).filter((m) => m.length >= 2).slice(0, 4);
    if (!mots.length) return NextResponse.json({ error: "Nom trop court" }, { status: 400 });

    // Un seul filtre côté base (le mot le plus long), les autres mots en mémoire :
    // plusieurs .or() enchaînés ne se combinent pas de façon fiable dans PostgREST.
    const pivot = [...mots].sort((a, b) => b.length - a.length)[0];
    const { data, error } = await supabaseAdmin
      .from("offres")
      .select(CHAMPS_LISTE)
      .eq("type_document", "Commande")
      .ilike("numero_affiche", "CMD-%")
      .or(`client_nom.ilike.*${pivot}*,client_prenom.ilike.*${pivot}*,client_societe.ilike.*${pivot}*`)
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const sansAccent = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const rows = ((data ?? []) as unknown as CommandeRow[])
      .filter((c) => {
        const texte = sansAccent([c.client_nom, c.client_prenom, c.client_societe].filter(Boolean).join(" "));
        return mots.every((m) => texte.includes(sansAccent(m)));
      })
      .slice(0, 20);
    if (!rows.length) return NextResponse.json({ error: `Aucune commande au nom de « ${nom} ».` }, { status: 404 });
    return NextResponse.json({ choix: rows.map(resume), message: `${rows.length} commande(s) au nom de « ${nom} » — la plus récente en premier.` });
  } catch (err) {
    console.error("caisse/fiche GET error:", err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
