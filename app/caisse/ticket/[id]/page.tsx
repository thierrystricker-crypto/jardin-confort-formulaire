"use client";

// Ticket de caisse imprimable — rouleau 80 mm (Star TSP100), depuis le navigateur.
//
// ⚠️ Volontairement HORS de app/print/ : app/print/layout.tsx impose un @page A4
// global à tout ce qu'il contient. Le ticket a son propre format.
//
// Contenu : en-tête Jardin-Confort, numéro, date, vendeur, client éventuel,
// lignes TTC (retours en négatif), rabais, arrondi, total, TVA incluse (taux et
// montant, calculée par la base sur le total final), paiements, rendu.
// 🔴 AUCUNE information de stock (règle d'or n°1).
// Numéro de TVA repris du pied de page des offres (app/print/offre/[slug]/page.tsx).
//
// ?auto=1 → enregistre l'impression puis lance l'impression. La première est
// l'original ; les suivantes portent « DUPLICATA » (décidé par le serveur).

import { use, useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";

type Vente = {
  id: string;
  numero: string;
  test: boolean;
  type: "vente" | "retour" | "echange" | "annulation" | "paiement_fiche";
  vente_origine_id: string | null;
  vendeur_prenom: string;
  client_snapshot: { nom?: string | null; prenom?: string | null; societe?: string | null; numero_client?: string | null } | null;
  sous_total_cts: number;
  rabais_panier_cts: number;
  rabais_panier_pct: number | null;
  arrondi_cts: number;
  total_cts: number;
  tva_taux: number;
  tva_cts: number;
  payee_at: string;
  note: string | null;
};

type Ligne = {
  position: number;
  titre: string;
  variante_titre: string | null;
  sku: string | null;
  qty: number;
  prix_unitaire_cts: number;
  compare_at_cts: number | null;
  rabais_ligne_cts: number;
  total_ligne_cts: number;
  origine_vente_id: string | null;
  motif_retour: string | null;
  commentaire: string | null;
  type?: string;
  commande_numero?: string | null;
  tranche?: string | null;
  commande_slug?: string | null;
};

type CarteRef = { terminal?: string; appareil?: string | null; reference?: string | null; marque_libelle?: string | null; marque?: string | null; auth_code?: string | null };
type Paiement = {
  moyen: "cash" | "carte";
  sens: "encaissement" | "remboursement";
  montant_cts: number;
  recu_cts: number | null;
  rendu_cts: number | null;
  simule: boolean;
  carte_ref?: CarteRef | null;
  ticket_carte?: string | null; // C2 : texte du terminal fixe piloté (numéro masqué)
};

const TITRES: Record<Vente["type"], string> = {
  vente: "",
  retour: "RETOUR",
  echange: "ÉCHANGE",
  annulation: "ANNULATION",
  paiement_fiche: "PAIEMENT SUR COMMANDE",
};

export default function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [donnees, setDonnees] = useState<{ vente: Vente; lignes: Ligne[]; paiements: Paiement[]; impressions: number } | null>(null);
  const [origine, setOrigine] = useState<string | null>(null);
  const [duplicata, setDuplicata] = useState(false);
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    let annule = false;
    (async () => {
      const res = await fetch(`/api/caisse/ventes/${id}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) return setErreur(json.error || "Ticket introuvable");
      if (annule) return;
      setDonnees(json);
      setDuplicata((json.impressions ?? 0) > 0);
      if (json.vente.vente_origine_id) {
        const r = await fetch(`/api/caisse/ventes/${json.vente.vente_origine_id}`);
        const o = await r.json();
        if (r.ok && !annule) setOrigine(o.vente.numero);
      }
    })();
    return () => { annule = true; };
  }, [id]);

  async function imprimer() {
    try {
      const res = await fetch(`/api/caisse/ventes/${id}/impression`, { method: "POST" });
      const json = await res.json();
      if (res.ok) setDuplicata(Boolean(json.duplicata));
    } catch { /* l'impression reste possible */ }
    // Attendre le logo et le QR du bon cadeau : imprimés avant chargement, ils
    // sortiraient en blanc (3 s au plus, puis on imprime quand même).
    await attendreImages(3000);
    window.setTimeout(() => window.print(), 150);
  }

  useEffect(() => {
    if (!donnees) return;
    if (new URLSearchParams(window.location.search).get("auto") === "1") void imprimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [donnees]);

  if (erreur) return <div style={{ padding: 20, background: "#fff", color: "#000" }}>{erreur}</div>;
  if (!donnees) return <div style={{ padding: 20, background: "#fff", color: "#000" }}>Chargement…</div>;

  const { vente, lignes, paiements } = donnees;
  // Paiement fiche (acompte / solde d'une CMD-) et son annulation : DEUX exemplaires
  // identiques, séparés par un saut de page (coupe de la Star) — un pour le client, un
  // pour la fiche. Une réimpression (DUPLICATA) sort en un seul exemplaire.
  const exemplaires = lignes.some((l) => l.type === "fiche") && !duplicata ? 2 : 1;
  const cartes = paiements.filter((p) => p.moyen === "carte");
  const quittanceIntegree = cartes.length > 0 && cartes.every((p) => p.ticket_carte);
  const date = new Date(vente.payee_at);
  const client = vente.client_snapshot;
  const nomClient = client ? [client.societe, [client.prenom, client.nom].filter(Boolean).join(" ")].filter(Boolean).join(" — ") : "";

  return (
    <div className="ticket-page">
      <style>{`
        @page { size: 80mm auto; margin: 2mm 3mm; }
        html, body { background: #fff !important; color: #000 !important; }
        .ticket-page { background: #fff; color: #000; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 8px 0; }
        /* Star TSP100 : la zone imprimable perd ~4 mm de chaque côté sur 72 mm → contenu à 64 mm (30.11.2026). */
        .ticket { width: 64mm; font-family: Arial, Helvetica, sans-serif; font-size: 11.5px; line-height: 1.35; }
        .t-centre { text-align: center; }
        .t-logo { width: 20mm; height: 20mm; display: block; margin: 0 auto 4px; }
        .t-sep { border-top: 1px dashed #000; margin: 5px 0; }
        .t-ligne { display: flex; justify-content: space-between; gap: 6px; }
        .t-ligne > span:last-child { white-space: nowrap; }
        .t-fort { font-weight: 700; }
        .t-total { font-size: 16px; font-weight: 700; }
        .t-petit { font-size: 10px; }
        .t-bandeau { border: 2px solid #000; text-align: center; font-weight: 700; padding: 2px; margin: 4px 0; font-size: 13px; }
        .t-actions { margin-top: 14px; display: flex; gap: 8px; }
        .t-actions button { font-size: 14px; padding: 8px 14px; border-radius: 8px; border: 1px solid #333; background: #f3f3f3; cursor: pointer; }
        @media screen { .ticket + .ticket { margin-top: 16px; padding-top: 16px; border-top: 1px dashed #999; } }
        @media print { .t-actions { display: none; } .ticket-page { padding: 0; min-height: 0; } }
      `}</style>

      {Array.from({ length: exemplaires }, (_, k) => (
      <div key={k} className="ticket" style={k > 0 ? { breakBefore: "page" } : undefined}>
        <img
          className="t-logo"
          src="https://cdn.shopify.com/s/files/1/0360/3251/2135/files/picto_JARDIN_CONFORT_google_noir_blanc.png?v=1764283450&width=400"
          alt="Jardin-Confort"
        />
        <div className="t-centre">
          <div className="t-fort">Jardin-Confort SA</div>
          <div>Route de Lavaux 425 · 1095 Lutry</div>
          <div>+41 21 791 36 71 · www.jardin-confort.ch</div>
          <div>TVA : CHE-100.142.327</div>
        </div>

        {vente.test && <div className="t-bandeau">SIMULATION — NON VALABLE</div>}
        {duplicata && <div className="t-bandeau">DUPLICATA</div>}
        {TITRES[vente.type] && <div className="t-bandeau">{TITRES[vente.type]}{origine ? ` de ${origine}` : ""}</div>}

        <div className="t-sep" />
        <div className="t-ligne"><span>Ticket</span><span className="t-fort">{vente.numero}</span></div>
        <div className="t-ligne">
          <span>{date.toLocaleDateString("fr-CH", { timeZone: "Europe/Zurich" })}</span>
          <span>{date.toLocaleTimeString("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div className="t-ligne"><span>Vendeur</span><span>{vente.vendeur_prenom}</span></div>
        {nomClient && <div className="t-ligne"><span>Client</span><span>{nomClient}</span></div>}
        <div className="t-sep" />

        {lignes.map((l) => l.type === "fiche" ? (
          // Paiement fiche : le montant encaissé CE JOUR, rien d'autre. Ni « soldé »,
          // ni reste à payer : l'app ne connaît pas les virements directs (l'acquittement
          // relève de la comptabilité).
          <div key={l.position} style={{ marginBottom: 3 }}>
            <div className="t-fort">{l.tranche === "solde" ? "Paiement" : "Acompte"} sur commande {l.commande_numero}</div>
            {!l.commande_slug && <div className="t-petit">Commande manuscrite</div>}
            <div className="t-ligne t-petit">
              <span>{l.qty < 0 ? "Annulation du paiement" : "Montant encaissé ce jour"}</span>
              <span className="t-fort" style={{ fontSize: 11.5 }}>{ctsVersChf(l.qty * l.prix_unitaire_cts)}</span>
            </div>
          </div>
        ) : (
          <div key={l.position} style={{ marginBottom: 3 }}>
            <div>{l.titre}{l.variante_titre ? ` / ${l.variante_titre}` : ""}</div>
            <div className="t-ligne t-petit">
              <span>{l.qty} × {ctsVersChf(l.prix_unitaire_cts)}{l.sku ? ` · ${l.sku}` : ""}</span>
              <span className="t-fort" style={{ fontSize: 11.5 }}>{ctsVersChf(l.qty * l.prix_unitaire_cts)}</span>
            </div>
            {l.rabais_ligne_cts !== 0 && (
              <div className="t-ligne t-petit"><span>  Rabais</span><span>{ctsVersChf(-l.rabais_ligne_cts)}</span></div>
            )}
            {l.qty < 0 && <div className="t-petit">  Retour{l.motif_retour ? ` — ${l.motif_retour}` : ""}</div>}
            {l.commentaire && <div className="t-petit" style={{ fontStyle: "italic" }}>  {l.commentaire}</div>}
          </div>
        ))}

        <div className="t-sep" />
        <div className="t-ligne"><span>Sous-total</span><span>{ctsVersChf(vente.sous_total_cts)}</span></div>
        {vente.rabais_panier_cts !== 0 && (
          <div className="t-ligne">
            <span>Rabais{vente.rabais_panier_pct ? ` ${vente.rabais_panier_pct} %` : ""}</span>
            <span>{ctsVersChf(-vente.rabais_panier_cts)}</span>
          </div>
        )}
        {vente.arrondi_cts !== 0 && <div className="t-ligne"><span>Arrondi</span><span>{ctsVersChf(vente.arrondi_cts)}</span></div>}
        <div className="t-ligne t-total">
          <span>{vente.total_cts < 0 ? "REMBOURSÉ CHF" : "TOTAL CHF"}</span>
          <span>{ctsVersChf(vente.total_cts)}</span>
        </div>
        <div className="t-ligne t-petit">
          <span>TVA {String(vente.tva_taux).replace(".", ",")} % incluse</span>
          <span>{ctsVersChf(vente.tva_cts)}</span>
        </div>

        <div className="t-sep" />
        {paiements.map((p, i) => (
          <div key={i}>
            <div className="t-ligne">
              <span>
                {p.sens === "remboursement" ? "Remboursé " : ""}
                {p.moyen === "cash" ? "Cash" : p.carte_ref?.terminal === "pilote" && (p.carte_ref.marque_libelle || p.carte_ref.marque) ? (p.carte_ref.marque_libelle || p.carte_ref.marque) : "Carte / TWINT"}
                {p.simule ? " (simulation)" : ""}
              </span>
              <span>{ctsVersChf(p.montant_cts)}</span>
            </div>
            {p.recu_cts !== null && p.recu_cts !== undefined && (
              <>
                <div className="t-ligne t-petit"><span>  Reçu</span><span>{ctsVersChf(p.recu_cts)}</span></div>
                <div className="t-ligne t-petit"><span>  Rendu</span><span>{ctsVersChf(p.rendu_cts ?? 0)}</span></div>
              </>
            )}
            {p.carte_ref?.terminal === "pilote" && p.carte_ref.reference && (
              <div className="t-ligne t-petit"><span>  Réf. terminal {p.carte_ref.reference}</span><span>{p.carte_ref.auth_code ? `aut. ${p.carte_ref.auth_code}` : ""}</span></div>
            )}
          </div>
        ))}

        {/* ── Ticket carte du terminal fixe (C2) : le terminal n'a pas d'imprimante ── */}
        {paiements.filter((p) => p.ticket_carte).map((p, i) => (
          <div key={`tc-${i}`}>
            <div className="t-sep" />
            <div className="t-centre t-fort t-petit">{p.sens === "remboursement" ? "TICKET CARTE — ANNULATION" : "TICKET CARTE"}</div>
            {/* Le terminal rend 40 colonnes (libellé à gauche, valeur à droite) : police monospace
                ÉTROITE et ÉPAISSE (Courier New sort en pointillés sur la Star et déborde des 64 mm),
                sans retour à la ligne — 40 × ~5,2 px ≈ 55 mm. Vu en réel le 30.11.2026. */}
            <pre style={{ fontFamily: "Consolas, 'Lucida Console', monospace", fontSize: 9.5, fontWeight: 700, lineHeight: 1.3, whiteSpace: "pre", overflow: "hidden", margin: "2px 0 0", color: "#000" }}>{p.ticket_carte}</pre>
          </div>
        ))}

        {vente.note && (
          <>
            <div className="t-sep" />
            <div style={{ whiteSpace: "pre-wrap" }}>{vente.note}</div>
          </>
        )}
        {/* ── Pied de page : conditions de vente (tous les tickets) ── */}
        <div className="t-sep" />
        {/* Un seul paragraphe qui coule : aucun retour à la ligne forcé, et l'adresse
            ne se coupe jamais en deux. */}
        <div className="t-petit" style={{ lineHeight: 1.3, textAlign: "justify", hyphens: "auto" }} lang="fr">
          CGV : <span style={{ whiteSpace: "nowrap" }}>jardin-confort.ch/conditions</span>. Marchandise reçue et
          contrôlée en parfait état. Les articles soldés ne sont ni repris ni échangés.
          {/* C2 : quand toutes les cartes du ticket sont passées au terminal fixe piloté, la
              quittance carte est imprimée ci-dessus — plus de « quittance annexe ». */}
          {quittanceIntegree ? "" : " *Preuve de paiement valable uniquement avec la quittance de paiement annexe."}
        </div>
        <div className="t-centre t-petit" style={{ marginTop: 3 }}>Merci beaucoup pour votre visite !</div>

        {/* ── Bon cadeau webshop : seulement sur une vente encaissée ── */}
        {(vente.type === "vente" || vente.type === "echange") && vente.total_cts > 0 && (
          <>
            <div className="t-sep" style={{ borderTopStyle: "solid", marginTop: 8 }} />
            <div className="t-centre" style={{ lineHeight: 1.35 }}>
              <div className="t-fort" style={{ fontSize: 13 }}>BON CADEAU VALEUR CHF 10.–</div>
              <div className="t-petit">
                Valable dès 150.– d&apos;achat sur notre webshop. 1 utilisation par client.
                Scannez le code QR ou entrez le code « 958895 » au checkout.
                <br />
                www.jardin-confort.ch
              </div>
              <img
                src="https://cdn.shopify.com/s/files/1/0360/3251/2135/files/QR_CODE_PRMO_SHOPIFY_WEBSHOP_JARDIN_CONFORT_CODE_958895_b707cd48-e36c-4a74-8651-d3ad9bb7a3c6.png?v=1707481783"
                alt="Bon cadeau — code 958895"
                style={{ width: "32mm", height: "auto", display: "block", margin: "4px auto 0" }}
              />
            </div>
          </>
        )}
      </div>
      ))}

      <div className="t-actions">
        <button onClick={() => void imprimer()}>🖨 Imprimer{duplicata ? " (duplicata)" : ""}</button>
        <button onClick={() => window.close()}>Fermer</button>
      </div>
    </div>
  );
}

/** Attend que toutes les images de la page soient chargées (ou en erreur), au plus `maxMs`. */
function attendreImages(maxMs: number): Promise<void> {
  const enCours = Array.from(document.images).filter((img) => !img.complete);
  if (!enCours.length) return Promise.resolve();
  return new Promise((resolve) => {
    let reste = enCours.length;
    const fini = () => { if (--reste <= 0) resolve(); };
    enCours.forEach((img) => {
      img.addEventListener("load", fini, { once: true });
      img.addEventListener("error", fini, { once: true });
    });
    window.setTimeout(resolve, maxMs);
  });
}
