"use client";

// Bon de caisse à signer (C4, 30.11.2026) — rouleau 80 mm. Comme avec CashFlow,
// chaque mouvement d'espèces imprime un bon à signer : dépôt coffre, sortie,
// apport. L'ouverture du tiroir sans vente imprime aussi un bon (sans signature).
//
// Sur le poste comptoir, l'impression fait aussi ouvrir le tiroir : le pilote de
// l'imprimante des tickets (Star) l'ouvre à chaque impression, la caisse n'a pas
// d'autre moyen de le piloter depuis le navigateur.
// Les données viennent de l'adresse : le mouvement qui fait foi est en base
// (caisse_mouvements, référence M-<id>), ce bon n'en est qu'une copie.
// ?auto=1 → impression immédiate, puis la fenêtre se ferme.

import { useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { LIBELLE_MOUVEMENT, type MouvementType } from "@/lib/caisse-tiroir";

type Bon = {
  type: MouvementType;
  vendeur: string;
  montant: number;
  motif: string;
  poste: string;
  id: string;
  session: string;
  test: boolean;
  auto: boolean;
};

/** Signatures demandées selon le mouvement. */
const SIGNATURES: Partial<Record<MouvementType, string[]>> = {
  depot_coffre: ["Remis par", "Reçu au coffre par"],
  sortie: ["Sorti par", "Bénéficiaire"],
  apport: ["Apporté par", "Contrôlé par"],
};

export default function BonCaisse() {
  const [bon, setBon] = useState<Bon | null>(null);
  const [maintenant] = useState(() => new Date());

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const type = q.get("type") as MouvementType | null;
    setBon({
      type: type && type in LIBELLE_MOUVEMENT ? type : "tiroir",
      vendeur: q.get("vendeur") ?? "",
      montant: Number(q.get("montant") ?? 0) || 0,
      motif: q.get("motif") ?? "",
      poste: q.get("poste") ?? "",
      id: q.get("id") ?? "",
      session: q.get("session") ?? "",
      test: q.get("test") === "1",
      auto: q.get("auto") === "1",
    });
  }, []);

  useEffect(() => {
    if (!bon?.auto) return;
    const fermer = () => window.setTimeout(() => window.close(), 300);
    window.addEventListener("afterprint", fermer);
    const t = window.setTimeout(() => window.print(), 200);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("afterprint", fermer);
    };
  }, [bon]);

  if (!bon) return <div style={{ padding: 20, background: "#fff", color: "#000" }}>Chargement…</div>;
  const signatures = SIGNATURES[bon.type] ?? [];

  return (
    <div className="bon-page">
      <style>{`
        @page { size: 80mm auto; margin: 2mm 3mm; }
        html, body { background: #fff !important; color: #000 !important; }
        .bon-page { background: #fff; color: #000; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 8px 0; }
        /* Star TSP100 : la zone imprimable perd ~4 mm de chaque côté sur 72 mm → contenu à 64 mm (30.11.2026). */
        .bon { width: 64mm; font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.4; }
        .b-titre { border: 2px solid #000; text-align: center; font-weight: 700; padding: 3px; margin: 4px 0; font-size: 14px; }
        .b-ligne { display: flex; justify-content: space-between; gap: 6px; }
        .b-montant { font-size: 20px; font-weight: 700; margin: 4px 0; }
        .b-sep { border-top: 1px dashed #000; margin: 6px 0; }
        .b-sign { margin-top: 10px; }
        .b-sign-trait { border-bottom: 1px solid #000; height: 34px; }
        .b-petit { font-size: 10px; }
        .b-actions { margin-top: 14px; display: flex; gap: 8px; }
        .b-actions button { font-size: 14px; padding: 8px 14px; border-radius: 8px; border: 1px solid #333; background: #f3f3f3; cursor: pointer; }
        @media print { .b-actions { display: none; } .bon-page { padding: 0; min-height: 0; } }
      `}</style>
      <div className="bon">
        <div style={{ textAlign: "center", fontWeight: 700 }}>Jardin-Confort SA</div>
        <div style={{ textAlign: "center" }} className="b-petit">Route de Lavaux 425 · 1095 Lutry</div>
        {bon.test && <div className="b-titre">SIMULATION — NON VALABLE</div>}
        <div className="b-titre">{LIBELLE_MOUVEMENT[bon.type].toUpperCase()}</div>
        <div className="b-ligne">
          <span>{maintenant.toLocaleDateString("fr-CH", { timeZone: "Europe/Zurich" })}</span>
          <span>{maintenant.toLocaleTimeString("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        {bon.id && <div className="b-ligne"><span>Bon</span><span>M-{bon.id}{bon.session ? ` · session ${bon.session}` : ""}</span></div>}
        <div className="b-ligne"><span>Vendeur</span><span>{bon.vendeur}</span></div>
        {bon.poste && <div className="b-ligne"><span>Poste</span><span>{bon.poste}</span></div>}
        {bon.montant > 0 && (
          <div className="b-ligne b-montant"><span>CHF</span><span>{ctsVersChf(bon.montant)}</span></div>
        )}
        {bon.motif && <div>Motif : {bon.motif}</div>}
        {bon.type === "depot_coffre" && <div className="b-petit" style={{ marginTop: 4 }}>À glisser dans l&apos;enveloppe du coffre avec les espèces.</div>}
        {bon.type === "sortie" && <div className="b-petit" style={{ marginTop: 4 }}>Agrafer le justificatif (quittance, facture) à ce bon.</div>}

        {signatures.length > 0 && (
          <>
            <div className="b-sep" />
            {signatures.map((s, i) => (
              <div key={s} className="b-sign">
                <div>{s} : {i === 0 ? bon.vendeur : "______________________"}</div>
                <div className="b-petit">Signature</div>
                <div className="b-sign-trait" />
              </div>
            ))}
          </>
        )}
      </div>
      <div className="b-actions">
        <button onClick={() => window.print()}>🖨 Imprimer</button>
        <button onClick={() => window.close()}>Fermer</button>
      </div>
    </div>
  );
}
