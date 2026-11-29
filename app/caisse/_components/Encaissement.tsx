"use client";

// Encaissement / remboursement d'un ticket.
//   - total > 0 : cash (montant reçu → rendu) ou carte ;
//   - total < 0 : remboursement cash ou carte ;
//   - total = 0 (échange à prix égal) : simple validation.
// La carte passe par l'interface TerminalCarte : en C1 un FAUX terminal
// (« accepté / refusé »), remplacé par le relais local au chantier C2.
// Le montant envoyé à la base est celui affiché ; elle le recalcule et refuse
// tout écart (TOTAL_DIFFERENT).

import { useEffect, useState } from "react";
import { chfVersCts, ctsVersChf } from "@/lib/caisse";

export type PaiementSaisi = {
  moyen: "cash" | "carte";
  sens: "encaissement" | "remboursement";
  montant_cts: number;
  recu_cts?: number | null;
};

/** Interface du terminal de paiement : le faux d'aujourd'hui, le relais de C2 demain. */
export type ResultatTerminal = { ok: true; ref: Record<string, unknown> } | { ok: false; message: string };
export interface TerminalCarte {
  payer(montantCts: number): Promise<ResultatTerminal>;
  rembourser(montantCts: number): Promise<ResultatTerminal>;
}

type Props = {
  totalCts: number;
  carteDisponible: boolean;
  envoi: boolean;
  erreur: string;
  onValider: (paiements: PaiementSaisi[]) => void;
  onFermer: () => void;
};

export default function Encaissement({ totalCts, carteDisponible, envoi, erreur, onValider, onFermer }: Props) {
  const remboursement = totalCts < 0;
  const montant = Math.abs(totalCts);
  const [moyen, setMoyen] = useState<"cash" | "carte" | null>(totalCts === 0 ? "cash" : null);
  const [recu, setRecu] = useState("");
  const [terminal, setTerminal] = useState<"attente" | "refuse" | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !envoi && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [envoi, onFermer]);

  const recuCts = recu.trim() ? chfVersCts(recu) : montant;
  const rendu = recuCts !== null ? recuCts - montant : null;
  const sens = remboursement ? "remboursement" : "encaissement";

  function validerCash() {
    if (totalCts === 0) return onValider([]);
    if (remboursement) return onValider([{ moyen: "cash", sens, montant_cts: montant }]);
    if (recuCts === null || recuCts < montant) return;
    onValider([{ moyen: "cash", sens, montant_cts: montant, recu_cts: recuCts }]);
  }

  const billets = [montant, ...[1000, 2000, 5000, 10000, 20000].filter((b) => b > montant).slice(0, 3)];

  return (
    <div className="fixed inset-0 z-40 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#2a2d31] text-white rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex justify-between items-center">
          <div className="text-lg font-semibold">{remboursement ? "Remboursement" : totalCts === 0 ? "Échange à prix égal" : "Encaissement"}</div>
          {!envoi && <button onClick={onFermer} className="text-xl px-2">✕</button>}
        </div>
        <div className={`text-4xl font-bold text-center ${remboursement ? "text-[#ff6b6b]" : ""}`}>
          CHF {ctsVersChf(montant)}
        </div>

        {totalCts !== 0 && !moyen && (
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => setMoyen("cash")} className="h-20 rounded-2xl bg-[#2C7E3F] text-xl font-bold">💵 Cash</button>
            <button
              onClick={() => setMoyen("carte")}
              disabled={!carteDisponible}
              title={carteDisponible ? "" : "Terminal pas encore relié (chantier C2)"}
              className="h-20 rounded-2xl bg-[#2B8AD1] text-xl font-bold disabled:opacity-40"
            >
              💳 Carte / TWINT
            </button>
          </div>
        )}

        {moyen === "cash" && totalCts !== 0 && !remboursement && (
          <div className="flex flex-col gap-3">
            <div className="flex gap-2 items-center">
              <span className="w-28">Montant reçu</span>
              <input
                autoFocus
                value={recu}
                onChange={(e) => setRecu(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && validerCash()}
                inputMode="decimal"
                placeholder={ctsVersChf(montant)}
                className="flex-1 h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-2xl outline-none focus:border-[#2B8AD1]"
              />
            </div>
            <div className="flex gap-2 flex-wrap">
              {billets.map((b, i) => (
                <button key={b} onClick={() => setRecu(ctsVersChf(b).replace(/'/g, ""))} className="px-4 h-11 rounded-lg bg-[#1f2125]">
                  {i === 0 ? "Compte juste" : ctsVersChf(b)}
                </button>
              ))}
            </div>
            <div className="flex justify-between text-2xl font-bold">
              <span>Rendu</span>
              <span className={rendu !== null && rendu < 0 ? "text-[#ff6b6b]" : "text-[#7fd18b]"}>
                {rendu === null ? "—" : rendu < 0 ? `manque ${ctsVersChf(-rendu)}` : ctsVersChf(rendu)}
              </span>
            </div>
          </div>
        )}

        {moyen === "carte" && (
          <FauxTerminal
            montantCts={montant}
            remboursement={remboursement}
            etat={terminal}
            onEtat={setTerminal}
            onAccepte={() => onValider([{ moyen: "carte", sens, montant_cts: montant }])}
          />
        )}

        {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}

        {(moyen === "cash" || totalCts === 0) && (
          <div className="flex gap-2">
            {totalCts !== 0 && <button onClick={() => setMoyen(null)} disabled={envoi} className="h-14 px-4 rounded-xl bg-[#1f2125]">← Moyen</button>}
            <button
              onClick={validerCash}
              disabled={envoi || (!remboursement && totalCts !== 0 && (recuCts === null || recuCts < montant))}
              className={`flex-1 h-14 rounded-xl font-bold text-xl disabled:opacity-40 ${remboursement ? "bg-[#c0392b]" : "bg-[#2C7E3F]"}`}
            >
              {envoi ? "Enregistrement…" : remboursement ? `Rembourser ${ctsVersChf(montant)} en cash` : "Valider le paiement"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Faux terminal (C1) ───────────────────────────────────────────────────────
// Simule la réponse du terminal : le vendeur clique « Accepté » ou « Refusé ».
// Les paiements enregistrés portent simule = true, et la série est TEST hors
// production : aucun « vrai » ticket ne peut sortir de ce faux terminal.
function FauxTerminal({
  montantCts,
  remboursement,
  etat,
  onEtat,
  onAccepte,
}: {
  montantCts: number;
  remboursement: boolean;
  etat: "attente" | "refuse" | null;
  onEtat: (e: "attente" | "refuse" | null) => void;
  onAccepte: () => void;
}) {
  return (
    <div className="rounded-xl border border-dashed border-[#2B8AD1] p-4 flex flex-col gap-3 text-center">
      <div className="text-xs uppercase tracking-wide text-[#7fb8e6]">Terminal simulé — aucun paiement réel</div>
      {etat === null && (
        <button onClick={() => onEtat("attente")} className="h-14 rounded-xl bg-[#2B8AD1] font-bold text-lg">
          {remboursement ? "Rembourser" : "Envoyer"} {ctsVersChf(montantCts)} au terminal
        </button>
      )}
      {etat === "attente" && (
        <>
          <div>Le client présente sa carte…</div>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={onAccepte} className="h-12 rounded-xl bg-[#2C7E3F] font-semibold">✓ Accepté</button>
            <button onClick={() => onEtat("refuse")} className="h-12 rounded-xl bg-[#c0392b] font-semibold">✕ Refusé</button>
          </div>
        </>
      )}
      {etat === "refuse" && (
        <>
          <div className="text-[#ff8a8a]">Paiement refusé par le terminal.</div>
          <button onClick={() => onEtat(null)} className="h-11 rounded-xl bg-[#1f2125]">Réessayer</button>
        </>
      )}
    </div>
  );
}
