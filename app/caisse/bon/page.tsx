"use client";

// Bon de caisse imprimé sur le poste comptoir (C4, 30.11.2026) : dépôt coffre,
// apport, sortie d'espèces, ouverture du tiroir. Rouleau 80 mm.
//
// Son rôle premier : faire ouvrir le tiroir. Le pilote de l'imprimante des
// tickets (Star) ouvre le tiroir à chaque impression ; la caisse n'a pas d'autre
// moyen de le piloter depuis le navigateur. Le bon sert aussi de trace papier
// (à glisser dans l'enveloppe du coffre pour un dépôt).
// Les données viennent de l'adresse : le mouvement qui fait foi est en base
// (caisse_mouvements), ce bon n'en est qu'une copie.
// ?auto=1 → impression immédiate, puis la fenêtre se ferme.

import { useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { LIBELLE_MOUVEMENT, type MouvementType } from "@/lib/caisse-tiroir";

type Bon = { type: MouvementType; vendeur: string; montant: number; motif: string; test: boolean; auto: boolean };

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

  return (
    <div className="bon-page">
      <style>{`
        @page { size: 80mm auto; margin: 2mm 3mm; }
        html, body { background: #fff !important; color: #000 !important; }
        .bon-page { background: #fff; color: #000; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 8px 0; }
        .bon { width: 72mm; font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 1.4; }
        .b-titre { border: 2px solid #000; text-align: center; font-weight: 700; padding: 3px; margin: 4px 0; font-size: 14px; }
        .b-ligne { display: flex; justify-content: space-between; gap: 6px; }
        .b-montant { font-size: 18px; font-weight: 700; }
        .b-sep { border-top: 1px dashed #000; margin: 6px 0; }
        .b-actions { margin-top: 14px; display: flex; gap: 8px; }
        .b-actions button { font-size: 14px; padding: 8px 14px; border-radius: 8px; border: 1px solid #333; background: #f3f3f3; cursor: pointer; }
        @media print { .b-actions { display: none; } .bon-page { padding: 0; min-height: 0; } }
      `}</style>
      <div className="bon">
        <div style={{ textAlign: "center", fontWeight: 700 }}>Jardin-Confort SA</div>
        {bon.test && <div className="b-titre">SIMULATION — NON VALABLE</div>}
        <div className="b-titre">{LIBELLE_MOUVEMENT[bon.type].toUpperCase()}</div>
        <div className="b-ligne">
          <span>{maintenant.toLocaleDateString("fr-CH", { timeZone: "Europe/Zurich" })}</span>
          <span>{maintenant.toLocaleTimeString("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" })}</span>
        </div>
        <div className="b-ligne"><span>Vendeur</span><span>{bon.vendeur}</span></div>
        {bon.montant > 0 && (
          <div className="b-ligne b-montant"><span>CHF</span><span>{ctsVersChf(bon.montant)}</span></div>
        )}
        {bon.motif && <div>Motif : {bon.motif}</div>}
        {bon.type === "depot_coffre" && (
          <>
            <div className="b-sep" />
            <div>À glisser dans l&apos;enveloppe du coffre.</div>
            <div style={{ marginTop: 18 }}>Visa : ____________________</div>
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
