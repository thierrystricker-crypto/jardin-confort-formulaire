"use client";

// Rapport de caisse imprimable — rouleau 80 mm (C4, 30.11.2026).
//   Session fermée  → RAPPORT Z (figé à la fermeture, fait foi).
//   Session ouverte → RAPPORT X provisoire (administrateur seulement).
//
// 🔴 Séparation comptable (demande de la comptable) :
//   - VENTES À L'EMPORTER = chiffre d'affaires de la boutique (TVA incluse) ;
//   - PAIEMENTS FICHE = acomptes et soldes de commandes CMD-, HORS chiffre
//     d'affaires (la commande l'a déjà compté).
// Les totaux par canal (cash, terminal mobile, terminal fixe) se comparent à la
// main avec le rapport du terminal ; ils ne sont pas saisis (décision C4).
// Hors de app/print/ : son @page A4 global ne convient pas au rouleau.

import { use, useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import {
  COUPURES,
  LIBELLE_CANAL,
  LIBELLE_MOUVEMENT,
  dateHeureZurich,
  type RapportCaisse,
} from "@/lib/caisse-tiroir";

type Entete = {
  id: number;
  serie: string;
  statut: "ouverte" | "fermee";
  ouverte_at: string;
  ouverte_par_prenom: string | null;
  fond_cts: number;
  fermee_at: string | null;
  fermee_par_prenom: string | null;
};

const ORDRE_CANAUX = ["cash", "terminal_mobile", "terminal_fixe", "terminal"];

function canaux(c: Record<string, number> | undefined): [string, number][] {
  const e = Object.entries(c ?? {});
  return e.sort((a, b) => ORDRE_CANAUX.indexOf(a[0]) - ORDRE_CANAUX.indexOf(b[0]));
}

function signe(cts: number): string {
  return `${cts > 0 ? "+" : ""}${ctsVersChf(cts)}`;
}

export default function RapportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [donnees, setDonnees] = useState<{ session: Entete; rapport: RapportCaisse; provisoire: boolean } | null>(null);
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const res = await fetch(`/api/caisse/rapport/${id}`, { cache: "no-store" });
        const json = await res.json();
        if (annule) return;
        if (!res.ok) return setErreur(json.error || "Rapport introuvable");
        setDonnees(json);
      } catch (e) {
        if (!annule) setErreur(`Connexion impossible : ${(e as Error).message}`);
      }
    })();
    return () => { annule = true; };
  }, [id]);

  useEffect(() => {
    if (!donnees) return;
    if (new URLSearchParams(window.location.search).get("auto") === "1") window.setTimeout(() => window.print(), 200);
  }, [donnees]);

  if (erreur) return <div style={{ padding: 20, background: "#fff", color: "#000" }}>{erreur}</div>;
  if (!donnees) return <div style={{ padding: 20, background: "#fff", color: "#000" }}>Chargement…</div>;

  const { session, rapport: r, provisoire } = donnees;
  const em = r.emporter;
  const fi = r.fiche;
  const es = r.especes;
  const cl = r.cloture;

  return (
    <div className="rapport-page">
      <style>{`
        @page { size: 80mm auto; margin: 2mm 3mm; }
        html, body { background: #fff !important; color: #000 !important; }
        .rapport-page { background: #fff; color: #000; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 8px 0; }
        /* Star TSP100 : la zone imprimable perd ~4 mm de chaque côté sur 72 mm → contenu à 64 mm (30.11.2026). */
        .rap { width: 64mm; font-family: Arial, Helvetica, sans-serif; font-size: 11px; line-height: 1.35; }
        .r-centre { text-align: center; }
        .r-fort { font-weight: 700; }
        .r-bandeau { border: 2px solid #000; text-align: center; font-weight: 700; padding: 2px; margin: 4px 0; font-size: 13px; }
        .r-section { margin-top: 7px; padding: 2px 0; border-top: 1px solid #000; border-bottom: 1px solid #000; font-weight: 700; text-align: center; font-size: 11.5px; }
        .r-sous { font-size: 10px; text-align: center; margin-bottom: 2px; }
        .r-ligne { display: flex; justify-content: space-between; gap: 6px; }
        .r-ligne > span:last-child { white-space: nowrap; }
        .r-total { font-size: 13px; font-weight: 700; }
        .r-petit { font-size: 9.5px; }
        .r-sep { border-top: 1px dashed #000; margin: 4px 0; }
        .r-actions { margin-top: 14px; display: flex; gap: 8px; }
        .r-actions button { font-size: 14px; padding: 8px 14px; border-radius: 8px; border: 1px solid #333; background: #f3f3f3; cursor: pointer; }
        @media print { .r-actions { display: none; } .rapport-page { padding: 0; min-height: 0; } }
      `}</style>

      <div className="rap">
        <div className="r-centre r-fort">Jardin-Confort SA</div>
        <div className="r-centre">Route de Lavaux 425 · 1095 Lutry</div>
        {session.serie === "TEST" && <div className="r-bandeau">SIMULATION — NON VALABLE</div>}
        <div className="r-bandeau">{provisoire ? "RAPPORT X — PROVISOIRE" : "RAPPORT Z — FERMETURE"}</div>

        <div className="r-ligne"><span>Session</span><span className="r-fort">{session.id}</span></div>
        <div className="r-ligne"><span>Ouverte</span><span>{dateHeureZurich(session.ouverte_at)}{session.ouverte_par_prenom ? ` · ${session.ouverte_par_prenom}` : ""}</span></div>
        {provisoire ? (
          <div className="r-ligne"><span>Édité</span><span>{dateHeureZurich(r.fin)}</span></div>
        ) : (
          <div className="r-ligne"><span>Fermée</span><span>{dateHeureZurich(session.fermee_at)}{session.fermee_par_prenom ? ` · ${session.fermee_par_prenom}` : ""}</span></div>
        )}

        {/* ── Ventes à l'emporter : le CA ── */}
        <div className="r-section">VENTES À L&apos;EMPORTER</div>
        <div className="r-sous">Chiffre d&apos;affaires boutique</div>
        <div className="r-ligne"><span>Tickets</span><span>{em.nb_tickets}</span></div>
        <div className="r-ligne r-petit"><span>  dont ventes / retours / annulations</span><span>{em.nb_ventes} / {em.nb_retours} / {em.nb_annulations}</span></div>
        <div className="r-ligne r-total"><span>CA TTC</span><span>{ctsVersChf(em.ca_cts)}</span></div>
        <div className="r-ligne r-petit"><span>TVA 8,1 % incluse</span><span>{ctsVersChf(em.tva_cts)}</span></div>
        <div className="r-ligne r-petit"><span>CA HT</span><span>{ctsVersChf(em.ca_cts - em.tva_cts)}</span></div>
        <div className="r-sep" />
        {canaux(em.par_canal).map(([c, v]) => (
          <div key={c} className="r-ligne"><span>{LIBELLE_CANAL[c] ?? c}</span><span>{ctsVersChf(v)}</span></div>
        ))}
        {em.par_vendeur.length > 0 && (
          <>
            <div className="r-sep" />
            <div className="r-fort">Par vendeur</div>
            {em.par_vendeur.map((v) => (
              <div key={v.prenom} className="r-ligne"><span>{v.prenom} ({v.nb})</span><span>{ctsVersChf(v.ca_cts)}</span></div>
            ))}
          </>
        )}
        {em.par_marque.length > 0 && (
          <>
            <div className="r-sep" />
            <div className="r-fort">Par marque</div>
            {em.par_marque.map((m) => (
              <div key={m.marque} className="r-ligne r-petit"><span>{m.marque} ({m.qty})</span><span>{ctsVersChf(m.valeur_cts)}</span></div>
            ))}
            <div className="r-petit">Montants nets de rabais (ligne et panier), avant arrondi.</div>
          </>
        )}

        {/* ── Paiements fiche : hors CA ── */}
        <div className="r-section">PAIEMENTS FICHE</div>
        <div className="r-sous">Acomptes et soldes de commandes CMD- et manuscrites 5xxxx — HORS CA</div>
        <div className="r-ligne"><span>Tickets</span><span>{fi.nb_tickets}</span></div>
        <div className="r-ligne r-total"><span>Total</span><span>{ctsVersChf(fi.total_cts)}</span></div>
        {canaux(fi.par_canal).map(([c, v]) => (
          <div key={c} className="r-ligne"><span>{LIBELLE_CANAL[c] ?? c}</span><span>{ctsVersChf(v)}</span></div>
        ))}
        {fi.liste.length > 0 && (
          <>
            <div className="r-sep" />
            {fi.liste.map((f) => (
              <div key={f.ticket} className="r-ligne r-petit">
                <span>{f.commande ?? "?"}{f.commande && !f.commande.startsWith("CMD-") ? " (manuscrite)" : ""} · {f.tranche === "solde" ? "solde" : "acompte"} · {f.ticket}</span>
                <span>{ctsVersChf(f.montant_cts)}</span>
              </div>
            ))}
          </>
        )}

        {/* ── Total encaissé par canal (à comparer au terminal) ── */}
        <div className="r-section">TOTAL ENCAISSÉ</div>
        <div className="r-sous">À comparer au rapport du terminal</div>
        {canaux(r.total_par_canal).map(([c, v]) => (
          <div key={c} className="r-ligne"><span>{LIBELLE_CANAL[c] ?? c}</span><span>{ctsVersChf(v)}</span></div>
        ))}
        <div className="r-ligne r-total">
          <span>Total</span>
          <span>{ctsVersChf(Object.values(r.total_par_canal ?? {}).reduce((s, v) => s + v, 0))}</span>
        </div>

        {/* ── Terminal fixe piloté : détail par marque de carte (C2) ── */}
        {r.carte_par_marque && r.carte_par_marque.length > 0 && (
          <>
            <div className="r-section">TERMINAL FIXE PAR MARQUE</div>
            <div className="r-sous">Paiements pilotés par la caisse — remboursements déduits</div>
            {r.carte_par_marque.map((m) => (
              <div key={m.marque} className="r-ligne"><span>{m.marque} ({m.nb})</span><span>{ctsVersChf(m.montant_cts)}</span></div>
            ))}
          </>
        )}

        {/* ── Espèces ── */}
        <div className="r-section">ESPÈCES</div>
        <div className="r-ligne"><span>Fond d&apos;ouverture</span><span>{ctsVersChf(es.fond_cts)}</span></div>
        <div className="r-ligne"><span>+ Cash encaissé</span><span>{ctsVersChf(es.cash_encaisse_cts)}</span></div>
        <div className="r-ligne"><span>− Cash remboursé</span><span>{ctsVersChf(es.cash_rembourse_cts)}</span></div>
        <div className="r-ligne"><span>+ Apports</span><span>{ctsVersChf(es.apports_cts)}</span></div>
        <div className="r-ligne"><span>− Dépôts coffre</span><span>{ctsVersChf(es.depots_coffre_cts)}</span></div>
        <div className="r-ligne"><span>− Sorties</span><span>{ctsVersChf(es.sorties_cts)}</span></div>
        <div className="r-ligne r-total"><span>Attendu</span><span>{ctsVersChf(cl ? cl.attendu_cts : es.attendu_cts)}</span></div>
        {cl && (
          <>
            <div className="r-ligne r-total"><span>Compté</span><span>{ctsVersChf(cl.compte_cts)}</span></div>
            <div className="r-ligne r-total"><span>Écart</span><span>{signe(cl.ecart_cts)}</span></div>
            {cl.commentaire && <div className="r-petit">Commentaire : {cl.commentaire}</div>}
            <div className="r-sep" />
            <div className="r-ligne r-fort"><span>Dépôt coffre à la fermeture</span><span>{ctsVersChf(cl.depot_cts)}</span></div>
            <div className="r-ligne"><span>Fond reporté</span><span>{ctsVersChf(cl.fond_reporte_cts)}</span></div>
            <div className="r-sep" />
            <div className="r-fort">Comptage</div>
            {COUPURES.filter((c) => (cl.comptage?.[String(c.cts)] ?? 0) > 0).map((c) => {
              const n = cl.comptage[String(c.cts)];
              return (
                <div key={c.cts} className="r-ligne r-petit"><span>{n} × {c.libelle}</span><span>{ctsVersChf(n * c.cts)}</span></div>
              );
            })}
          </>
        )}

        {/* ── Mouvements ── */}
        {r.mouvements.length > 0 && (
          <>
            <div className="r-section">MOUVEMENTS</div>
            {r.mouvements.map((m, i) => (
              <div key={i} style={{ marginBottom: 2 }}>
                <div className="r-ligne r-petit">
                  <span>{dateHeureZurich(m.date)} · {LIBELLE_MOUVEMENT[m.type] ?? m.type}</span>
                  <span>
                    {m.type === "controle" && m.ecart_cts !== null ? `écart ${signe(m.ecart_cts)}` : m.montant_cts ? ctsVersChf(m.montant_cts) : ""}
                  </span>
                </div>
                <div className="r-petit">  {m.vendeur ?? ""}{m.poste ? ` · ${m.poste}` : ""}{m.motif ? ` · ${m.motif}` : ""}</div>
              </div>
            ))}
          </>
        )}

        {!provisoire && (
          <>
            <div style={{ marginTop: 22 }}>Visa : ____________________</div>
          </>
        )}
        <div className="r-centre r-petit" style={{ marginTop: 6 }}>Édité le {dateHeureZurich(new Date().toISOString())}</div>
      </div>

      <div className="r-actions">
        <button onClick={() => window.print()}>🖨 Imprimer</button>
        <button onClick={() => window.close()}>Fermer</button>
      </div>
    </div>
  );
}
