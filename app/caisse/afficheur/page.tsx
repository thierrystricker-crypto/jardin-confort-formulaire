"use client";

// /caisse/afficheur — l'écran tourné vers le CLIENT (second écran du PC de caisse).
// Ouvert depuis la caisse (« 🖥 Afficheur client »), dans le même Chrome : il
// reçoit le panier par BroadcastChannel (voir _components/afficheur.ts).
// Aucun appel réseau, aucune donnée de stock : il n'affiche que ce que la caisse
// lui envoie, et la caisse n'envoie que ce que le client peut voir.

import { useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { CANAL_AFFICHEUR, type EtatAfficheur, type MessageAfficheur } from "../_components/afficheur";

const MERCI_MS = 12_000;

export default function Afficheur() {
  const [etat, setEtat] = useState<EtatAfficheur>({ mode: "accueil" });
  const [pleinEcran, setPleinEcran] = useState(false);

  useEffect(() => {
    document.title = "Jardin-Confort — afficheur client";
    const canal = new BroadcastChannel(CANAL_AFFICHEUR);
    canal.onmessage = (e: MessageEvent<MessageAfficheur>) => {
      if (e.data?.type === "etat") setEtat(e.data.etat);
    };
    canal.postMessage({ type: "demande" } satisfies MessageAfficheur); // la caisse renvoie l'état actuel
    const fs = () => setPleinEcran(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", fs);
    return () => {
      canal.close();
      document.removeEventListener("fullscreenchange", fs);
    };
  }, []);

  // « Merci » ne reste pas indéfiniment si la caisse tarde à imprimer.
  useEffect(() => {
    if (etat.mode !== "merci") return;
    const t = window.setTimeout(() => setEtat({ mode: "accueil" }), MERCI_MS);
    return () => window.clearTimeout(t);
  }, [etat]);

  return (
    <div
      className={`h-screen w-screen overflow-hidden flex flex-col select-none transition-colors duration-500 ${
        etat.mode === "accueil" ? "bg-black text-white" : "bg-[#f6f5f1] text-[#1f2125]"
      }`}
      onDoubleClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})}
    >
      {etat.mode === "accueil" && <Accueil />}
      {(etat.mode === "panier" || etat.mode === "paiement") && <Panier etat={etat} />}
      {etat.mode === "merci" && <Merci total={etat.total_cts} rendu={etat.rendu_cts} />}

      {!pleinEcran && (
        <button
          onClick={() => void document.documentElement.requestFullscreen?.().catch(() => {})}
          className={`fixed bottom-3 right-3 text-xs px-3 py-1.5 rounded-full ${etat.mode === "accueil" ? "bg-white/10 text-white/60" : "bg-black/10 text-black/60"}`}
        >
          ⛶ Plein écran (ou F11)
        </button>
      )}
    </div>
  );
}

function Accueil() {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-6">
      <img src="/og-picto.png" alt="" className="w-40 h-40" />
      <div className="text-5xl font-semibold tracking-tight">Jardin-Confort</div>
      <div className="text-2xl opacity-60 tracking-[0.2em]">MOBILIER D&apos;EXTÉRIEUR DEPUIS 1960</div>
    </div>
  );
}

function Merci({ total, rendu }: { total: number; rendu: number | null }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-5">
      <img src="/og-picto.png" alt="" className="w-28 h-28" />
      <div className="text-6xl font-semibold">Merci !</div>
      <div className="text-3xl opacity-70">{total < 0 ? "Remboursé" : "Payé"} CHF {ctsVersChf(Math.abs(total))}</div>
      {rendu !== null && rendu > 0 && <div className="text-4xl font-semibold text-[#2C7E3F]">Rendu CHF {ctsVersChf(rendu)}</div>}
      <div className="text-2xl opacity-50 mt-4">À bientôt chez Jardin-Confort</div>
    </div>
  );
}

function Panier({ etat }: { etat: Extract<EtatAfficheur, { mode: "panier" | "paiement" }> }) {
  const p = etat.paiement;
  const remboursement = etat.total_cts < 0;
  return (
    <div className="flex-1 min-h-0 grid grid-cols-[1fr_minmax(22rem,32%)]">
      {/* Les lignes, la plus récente en bas, toujours visible */}
      <div className="min-h-0 flex flex-col p-6 gap-3">
        <div className="flex items-center gap-3">
          <img src="/og-picto.png" alt="" className="w-10 h-10" />
          <div className="text-2xl font-semibold">Votre achat</div>
          <div className="ml-auto text-xl opacity-60">{etat.nb_articles} article(s)</div>
        </div>
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col justify-end gap-2">
          {etat.lignes.map((l, i) => (
            <div key={i} className="rounded-2xl bg-white shadow-sm px-4 py-3 grid grid-cols-[4.5rem_1fr_auto] gap-4 items-center">
              <span className="w-[4.5rem] h-[4.5rem] rounded-xl bg-white border border-black/5 flex items-center justify-center overflow-hidden">
                {l.image && <img src={l.image} alt="" className="max-h-full max-w-full object-contain" />}
              </span>
              <div className="min-w-0">
                <div className={`text-2xl font-semibold leading-tight line-clamp-2 ${l.retour ? "text-[#c0392b]" : ""}`}>
                  {l.retour ? "Retour · " : ""}{l.titre}
                </div>
                {l.variante && <div className="text-xl opacity-60 truncate">{l.variante}</div>}
                <div className="text-lg opacity-70 tabular-nums">
                  {Math.abs(l.qty)} × {l.prix_normal_cts && <span className="line-through opacity-60 mr-1">{ctsVersChf(l.prix_normal_cts)}</span>}
                  {ctsVersChf(l.prix_unitaire_cts)}
                  {l.rabais_cts > 0 && <span className="ml-2 text-[#c0392b]">rabais −{ctsVersChf(l.rabais_cts)}</span>}
                </div>
              </div>
              <div className={`text-3xl font-semibold tabular-nums whitespace-nowrap ${l.retour ? "text-[#c0392b]" : ""}`}>
                {ctsVersChf(l.total_cts)}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Les totaux */}
      <div className="bg-[#1f2125] text-white p-8 flex flex-col gap-4 justify-end">
        <Ligne libelle="Sous-total" valeur={ctsVersChf(etat.sous_total_cts)} />
        {etat.rabais_panier_cts !== 0 && <Ligne libelle="Rabais" valeur={`−${ctsVersChf(Math.abs(etat.rabais_panier_cts))}`} accent />}
        <div className="border-t border-white/20 pt-4">
          <div className="text-2xl opacity-70">{remboursement ? "À rembourser" : "Total"}</div>
          <div className="text-7xl font-bold tabular-nums leading-none mt-1">
            <span className="text-3xl font-semibold opacity-70 mr-2">CHF</span>
            {ctsVersChf(Math.abs(etat.total_cts))}
          </div>
          <div className="text-lg opacity-60 mt-2 tabular-nums">dont TVA 8,1 % : {ctsVersChf(Math.abs(etat.tva_cts))}</div>
        </div>
        {p && (
          <div className="rounded-2xl bg-white/10 p-4 flex flex-col gap-2 text-2xl tabular-nums">
            {p.deja_cts > 0 && <Ligne libelle="Déjà payé" valeur={ctsVersChf(p.deja_cts)} />}
            <Ligne libelle={remboursement ? "Remboursement" : "À payer"} valeur={ctsVersChf(p.a_payer_cts)} fort />
            {p.recu_cts !== null && <Ligne libelle="Reçu" valeur={ctsVersChf(p.recu_cts)} />}
            {p.rendu_cts !== null && p.rendu_cts > 0 && <Ligne libelle="Rendu" valeur={ctsVersChf(p.rendu_cts)} fort accentVert />}
          </div>
        )}
      </div>
    </div>
  );
}

function Ligne({ libelle, valeur, fort, accent, accentVert }: { libelle: string; valeur: string; fort?: boolean; accent?: boolean; accentVert?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${fort ? "font-semibold text-3xl" : "text-2xl"} ${accent ? "text-[#ff8a8a]" : ""} ${accentVert ? "text-[#7fd18b]" : ""}`}>
      <span>{libelle}</span>
      <span className="tabular-nums">{valeur}</span>
    </div>
  );
}
