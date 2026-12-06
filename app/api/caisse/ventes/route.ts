// app/api/caisse/ventes/route.ts
// Tickets de la caisse (C1, 29.11.2026).
//
// POST → encaisser un ticket (vente, retour, échange, annulation ou paiement fiche).
//   Corps : { id (uuid généré par le navigateur), client_id?, rabais_panier,
//             total_attendu_cts, annulation?, note?, lignes: LigneCaisse[], paiements[] }
//   1. session caisse obligatoire : le vendeur vient du cookie signé, jamais du corps ;
//   2. RPC encaisser_vente_caisse : tout ou rien, numéro attribué par la base ;
//   3. sortie de stock Shopify des lignes vendues (décrément seul).
//   → { vente: { id, numero, type, total_cts, tva_cts, arrondi_cts, stock_statut, deja }, stock }
//
// GET  ?jour=AAAA-MM-JJ (défaut : aujourd'hui, heure de Zurich) | ?q=TKT-…|nom
//   → { ventes: [...] } — la liste « Derniers tickets ». Pas de session caisse
//   exigée : la liste et la réimpression restent accessibles caisse verrouillée.

import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { lireSession, poserSession, serieCaisse } from "@/lib/caisse-session";
import {
  calculerTotaux,
  ligneVersRpc,
  messageErreurRpc,
  type LigneCaisse,
  type RabaisPanier,
} from "@/lib/caisse";
import { sortirStockVente } from "@/lib/caisse-stock";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PaiementEntrant = {
  moyen?: unknown;
  sens?: unknown;
  montant_cts?: unknown;
  recu_cts?: unknown;
  carte_ref?: unknown;
  appareil?: unknown;
  reference?: unknown;
  terminal?: unknown;      // 'pilote' : terminal fixe piloté par le relais (C2)
  operation_id?: unknown;  // opération du relais, vérifiée dans caisse_terminal_operations
};

type OperationTerminal = {
  operation_id: string;
  evt: string;
  type: string;
  serie: string;
  vente_id: string;
  montant_cts: number;
  ref_number: string | null;
  trx_ref_num: string | null;
  auth_code: string | null;
  trx_seq_num: string | null;
  marque: string | null;
  marque_libelle: string | null;
  brand_id: string | null;
  origine_operation_id: string | null;
};

type ClientRow = {
  id: number;
  numero_client: string | null;
  nom: string | null;
  prenom: string | null;
  societe: string | null;
  email: string | null;
  npa: string | null;
  ville: string | null;
};

function entier(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isInteger(n) ? n : null;
}

export async function POST(request: NextRequest) {
  const session = lireSession(request);
  if (!session) return NextResponse.json({ error: "Caisse verrouillée : déverrouille-la avec ton code" }, { status: 401 });

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    const id = typeof body.id === "string" && UUID.test(body.id) ? body.id : null;
    if (!id) return NextResponse.json({ error: "Identifiant de ticket invalide" }, { status: 400 });

    const lignes = Array.isArray(body.lignes) ? (body.lignes as LigneCaisse[]) : [];
    if (lignes.length === 0) return NextResponse.json({ error: "Le panier est vide" }, { status: 400 });
    if (lignes.length > 200) return NextResponse.json({ error: "Trop de lignes" }, { status: 413 });

    // Le rabais panier est recalculé ici comme à l'écran : la base contrôlera le total.
    const rabais = (body.rabais_panier ?? { mode: "aucun" }) as RabaisPanier;
    const totaux = calculerTotaux(lignes, rabais);

    // Paiements : liste blanche. La carte passe par un terminal EXTERNE (mobile,
    // ou fixe lancé par CashFlow), confirmé par le vendeur, comme avec ConnectPOS :
    // en série TEST le paiement reste marqué « simulé » ; en production c'est un
    // vrai paiement, que la clôture (C4) rapprochera des totaux du terminal.
    const serie = serieCaisse();
    const paiements: Record<string, unknown>[] = [];
    const operationsVues = new Set<string>();
    for (const p of Array.isArray(body.paiements) ? (body.paiements as PaiementEntrant[]) : []) {
      const moyen = p.moyen === "cash" || p.moyen === "carte" ? p.moyen : null;
      const sens = p.sens === "encaissement" || p.sens === "remboursement" ? p.sens : null;
      const montant = entier(p.montant_cts);
      if (!moyen || !sens || montant === null || montant <= 0)
        return NextResponse.json({ error: "Paiement invalide" }, { status: 400 });
      const recu = moyen === "cash" && sens === "encaissement" ? entier(p.recu_cts) : null;

      // Terminal fixe PILOTÉ (C2) : le paiement n'est accepté que si le journal du
      // terminal (migration 040) porte l'autorisation ET la validation de cette
      // opération, pour CE ticket, ce montant et cette série. Les références
      // enregistrées sont celles de la base, jamais celles du navigateur.
      if (moyen === "carte" && p.terminal === "pilote") {
        const opId = typeof p.operation_id === "string" && /^[0-9a-f]{16}$/.test(p.operation_id) ? p.operation_id : null;
        if (!opId || operationsVues.has(opId)) return NextResponse.json({ error: "Paiement terminal invalide" }, { status: 400 });
        operationsVues.add(opId);
        const { data: ops, error: errOps } = await supabaseAdmin
          .from("caisse_terminal_operations")
          .select("operation_id, evt, type, serie, vente_id, montant_cts, ref_number, trx_ref_num, auth_code, trx_seq_num, marque, marque_libelle, brand_id, origine_operation_id")
          .eq("operation_id", opId);
        if (errOps) return NextResponse.json({ error: errOps.message }, { status: 500 });
        const liste = (ops ?? []) as OperationTerminal[];
        const auth = liste.find((o) => o.evt === "auth");
        const valide = liste.find((o) => o.evt === "valide");
        const typeAttendu = sens === "encaissement" ? "debit" : "reversal";
        if (!auth || !valide || auth.vente_id !== id || auth.serie !== serie || Number(auth.montant_cts) !== montant || auth.type !== typeAttendu) {
          return NextResponse.json(
            { error: "Paiement terminal introuvable ou non conforme (opération, ticket, montant) : rien n'est enregistré", code: "TERMINAL_NON_CONFORME" },
            { status: 409 }
          );
        }
        // Un reversal doit annuler un paiement piloté du ticket d'ORIGINE de ce retour.
        if (auth.type === "reversal") {
          const lignesE = Array.isArray(body.lignes) ? (body.lignes as { origine_vente_id?: unknown }[]) : [];
          const origines = Array.from(new Set(lignesE.map((l) => l.origine_vente_id).filter((x): x is string => typeof x === "string" && UUID.test(x))));
          const { data: payO } = origines.length && auth.origine_operation_id
            ? await supabaseAdmin
                .from("ventes_caisse_paiements")
                .select("vente_id")
                .in("vente_id", origines)
                .eq("carte_ref->>operation_id", auth.origine_operation_id)
            : { data: [] as { vente_id: string }[] };
          if (!payO || !payO.length) {
            return NextResponse.json(
              { error: "Annulation terminal sans lien avec le ticket d'origine : rien n'est enregistré", code: "TERMINAL_NON_CONFORME" },
              { status: 409 }
            );
          }
        }
        paiements.push({
          moyen,
          sens,
          montant_cts: montant,
          recu_cts: null,
          simule: false, // vrai paiement, même en série TEST (essai réel au terminal)
          carte_ref: {
            terminal: "pilote",
            appareil: "fixe",
            operation_id: opId,
            reference: auth.ref_number,
            ref_number: auth.ref_number,
            trx_ref_num: auth.trx_ref_num,
            auth_code: auth.auth_code,
            trx_seq_num: auth.trx_seq_num,
            marque: auth.marque,
            marque_libelle: auth.marque_libelle,
            brand_id: auth.brand_id,
          },
        });
        continue;
      }

      paiements.push({
        moyen,
        sens,
        montant_cts: montant,
        recu_cts: recu,
        simule: moyen === "carte" && serie === "TEST",
        carte_ref:
          moyen === "carte"
            ? {
                terminal: serie === "TEST" ? "simulation" : "externe",
                appareil: p.appareil === "fixe" ? "fixe" : p.appareil === "mobile" ? "mobile" : null,
                reference: typeof p.reference === "string" && p.reference.trim() ? p.reference.trim().slice(0, 40) : null,
              }
            : null,
      });
    }

    // Client : relu en base, jamais pris tel quel du navigateur.
    let clientId: number | null = null;
    let clientSnapshot: Record<string, unknown> | null = null;
    const idClient = entier(body.client_id);
    if (idClient !== null && idClient > 0) {
      const { data: c, error: errC } = await supabaseAdmin
        .from("clients")
        .select("id, numero_client, nom, prenom, societe, email, npa, ville")
        .eq("id", idClient)
        .maybeSingle();
      if (errC) return NextResponse.json({ error: errC.message }, { status: 500 });
      if (!c) return NextResponse.json({ error: "Client introuvable" }, { status: 404 });
      const cl = c as ClientRow;
      clientId = cl.id;
      clientSnapshot = {
        numero_client: cl.numero_client,
        nom: cl.nom,
        prenom: cl.prenom,
        societe: cl.societe,
        // Une adresse « sans-email. » est générée : jamais reprise sur un document.
        email: cl.email && !cl.email.toLowerCase().startsWith("sans-email.") ? cl.email : null,
        npa: cl.npa,
        ville: cl.ville,
      };
    }

    // Paiement fiche sans client choisi : le ticket porte le client de la
    // COMMANDE (relue par slug, lecture seule — rien n'est écrit dans offres).
    const fiche = lignes.find((l) => l.type === "fiche");
    if (fiche && !clientSnapshot && typeof fiche.commande_slug === "string") {
      const { data: cmd } = await supabaseAdmin
        .from("offres")
        .select("client_societe, client_nom, client_prenom, client_npa, client_ville")
        .eq("slug", fiche.commande_slug)
        .maybeSingle();
      const c = cmd as { client_societe: string | null; client_nom: string | null; client_prenom: string | null; client_npa: string | null; client_ville: string | null } | null;
      if (c) {
        clientSnapshot = { nom: c.client_nom, prenom: c.client_prenom, societe: c.client_societe, npa: c.client_npa, ville: c.client_ville, source: "commande" };
      }
    } else if (fiche && !clientSnapshot && !fiche.commande_slug) {
      // Fiche MANUSCRITE (bon papier 5xxxx, migration 041) : le nom tapé par le
      // vendeur (une annulation le reprend de son ticket d'origine).
      const nomManuscrit = typeof fiche.commande_client === "string" ? fiche.commande_client.trim().slice(0, 120) : "";
      if (nomManuscrit) clientSnapshot = { nom: nomManuscrit, source: "fiche_manuscrite" };
    }

    const charge = {
      id,
      serie,
      vendeur_id: session.vendeur_id,
      client_id: clientId,
      client_snapshot: clientSnapshot,
      rabais_panier_cts: totaux.rabais_panier_cts,
      rabais_panier_pct: totaux.rabais_panier_pct,
      total_attendu_cts: entier(body.total_attendu_cts),
      annulation: body.annulation === true,
      note: typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null,
      lignes: lignes.map(ligneVersRpc),
      paiements,
    };

    const { data, error } = await supabaseAdmin.rpc("encaisser_vente_caisse", { p: charge });
    if (error) {
      const { code, message } = messageErreurRpc(error.message);
      return poserSession(NextResponse.json({ error: message, code }, { status: 409 }), session);
    }

    const vente = data as {
      id: string;
      numero: string;
      deja: boolean;
      type?: string;
      total_cts?: number;
      tva_cts?: number;
      arrondi_cts?: number;
      stock_statut?: string;
    };

    // Sortie de stock : seulement pour un ticket NOUVEAU (un double-clic ne
    // redécrémente rien). Un échec ne défait pas la vente : elle est payée.
    let stock: unknown = null;
    if (!vente.deja && vente.stock_statut === "a_faire") {
      try {
        stock = await sortirStockVente({ id: vente.id, numero: vente.numero, vendeur_prenom: session.prenom });
      } catch (e) {
        stock = { stock_statut: "erreur", erreur: (e as Error).message };
      }
    }

    return poserSession(NextResponse.json({ vente, stock }), session);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

/** Date du jour en heure de Zurich (jamais toISOString().slice : la veille après 23 h). */
function aujourdhuiZurich(): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(new Date());
}

/** Bornes UTC d'un jour civil de Zurich. */
function bornesJour(jour: string): { debut: string; fin: string } {
  const [a, m, j] = jour.split("-").map(Number);
  const midiUtc = new Date(Date.UTC(a, m - 1, j, 12));
  const heureZurich = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Zurich", hour: "2-digit", hourCycle: "h23" }).format(midiUtc)
  );
  const decalageH = heureZurich - 12; // +1 en hiver, +2 en été
  const debut = new Date(Date.UTC(a, m - 1, j, 0) - decalageH * 3600_000);
  const fin = new Date(debut.getTime() + 24 * 3600_000);
  return { debut: debut.toISOString(), fin: fin.toISOString() };
}

const COLONNES_LISTE =
  "id, numero, serie, type, vente_origine_id, vendeur_prenom, client_id, client_snapshot, total_cts, stock_statut, payee_at";

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  const jourParam = request.nextUrl.searchParams.get("jour") ?? "";
  const jour = /^\d{4}-\d{2}-\d{2}$/.test(jourParam) ? jourParam : aujourdhuiZurich();
  // Période facultative : du `jour` au `au` inclus, 62 jours au plus.
  const auParam = request.nextUrl.searchParams.get("au") ?? "";
  let au = /^\d{4}-\d{2}-\d{2}$/.test(auParam) && auParam >= jour ? auParam : jour;
  const maxAu = new Date(Date.parse(`${jour}T12:00:00Z`) + 61 * 86400_000).toISOString().slice(0, 10);
  if (au > maxAu) au = maxAu;

  // 1000 = plafond PostgREST : au-delà, la réponse serait tronquée sans le dire,
  // d'où le drapeau `tronque` renvoyé à la page.
  const LIMITE = 1000;
  let requete = supabaseAdmin.from("ventes_caisse").select(COLONNES_LISTE).order("payee_at", { ascending: false }).limit(LIMITE);

  if (q) {
    // Recherche : numéro de ticket, ou nom / société du client (instantané figé au paiement).
    const motif = q.replace(/[%,()*]/g, " ").trim();
    requete = requete.or(
      `numero.ilike.*${motif}*,client_snapshot->>nom.ilike.*${motif}*,client_snapshot->>societe.ilike.*${motif}*`
    );
  } else {
    const { debut } = bornesJour(jour);
    const { fin } = bornesJour(au);
    requete = requete.gte("payee_at", debut).lt("payee_at", fin);
  }

  const { data, error } = await requete;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // Nature comptable du ticket (demande de la comptable) : « fiche » = paiement
  // d'une commande CMD- ou son annulation / remboursement, HORS chiffre
  // d'affaires (la commande l'a déjà compté) ; « emporter » = vente boutique.
  // Une ligne fiche est toujours seule sur son ticket : la nature d'un retour ou
  // d'une annulation est celle de son ticket d'origine.
  const brutes = (data ?? []) as unknown as { id: string; type: string; vente_origine_id: string | null }[];
  const origines = Array.from(
    new Set(brutes.filter((v) => v.type !== "paiement_fiche" && v.vente_origine_id).map((v) => v.vente_origine_id as string))
  );
  const origineFiche = new Set<string>();
  if (origines.length) {
    const { data: o } = await supabaseAdmin.from("ventes_caisse").select("id, type").in("id", origines);
    for (const r of (o ?? []) as { id: string; type: string }[]) if (r.type === "paiement_fiche") origineFiche.add(r.id);
  }
  const ventes = brutes.map((v) => ({
    ...v,
    nature: v.type === "paiement_fiche" || (v.vente_origine_id && origineFiche.has(v.vente_origine_id)) ? "fiche" : "emporter",
  }));
  return NextResponse.json({ jour: q ? null : jour, au: q ? null : au, ventes, tronque: ventes.length >= LIMITE });
}
