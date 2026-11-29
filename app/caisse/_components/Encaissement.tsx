"use client";

// Encaissement / remboursement d'un ticket.
//   - total > 0 : cash (montant reçu → rendu) ou carte, en une ou plusieurs parts ;
//   - total < 0 : remboursement cash ou carte ;
//   - total = 0 (échange à prix égal) : simple validation.
// La carte passe par l'interface TerminalCarte : en C1 un FAUX terminal
// (« accepté / refusé »), remplacé par le relais local au chantier C2.
// Le montant envoyé à la base est celui affiché ; elle le recalcule et refuse
// tout écart (TOTAL_DIFFERENT).

import { useEffect, useState } from "react";
import { chfVersCts, ctsVersChf } from "@/lib/caisse";
import type { SuiviPaiement } from "./afficheur";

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
  onSuivi?: (s: SuiviPaiement) => void; // afficheur client : montant, reçu, rendu
};

// Paiement en plusieurs parts (cash + carte, deux cartes…) : chaque part est
// saisie puis validée ; le ticket part à la base quand le reste tombe à zéro.
// 🔴 Dès qu'une part CARTE est acceptée, l'argent est débité : la fenêtre ne se
// ferme plus tant que l'encaissement n'est pas terminé (sinon : débit sans ticket).
export default function Encaissement({ totalCts, carteDisponible, envoi, erreur, onValider, onFermer, onSuivi }: Props) {
  const remboursement = totalCts < 0;
  const montant = Math.abs(totalCts);
  const [parts, setParts] = useState<PaiementSaisi[]>([]);
  const [partage, setPartage] = useState(false);
  const [montantPart, setMontantPart] = useState("");
  const [moyen, setMoyen] = useState<"cash" | "carte" | null>(totalCts === 0 ? "cash" : null);
  const [recu, setRecu] = useState("");
  const [terminal, setTerminal] = useState<"attente" | "refuse" | null>(null);

  const deja = parts.reduce((s, p) => s + p.montant_cts, 0);
  const reste = montant - deja;
  const carteDebitee = parts.some((p) => p.moyen === "carte");
  const fermable = !envoi && !carteDebitee;

  // Montant de la part en cours : le reste, sauf saisie d'une part plus petite.
  const saisiePart = partage && montantPart.trim() ? chfVersCts(montantPart) : null;
  const partCts = saisiePart !== null ? saisiePart : reste;
  const partValide = partCts > 0 && partCts <= reste;

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && fermable && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [fermable, onFermer]);

  const recuCts = recu.trim() ? chfVersCts(recu) : partCts;
  const rendu = recuCts !== null ? recuCts - partCts : null;
  const sens = remboursement ? "remboursement" : "encaissement";

  // L'afficheur client suit la saisie : part en cours, montant reçu, rendu.
  const recuSaisi = moyen === "cash" && recu.trim() ? chfVersCts(recu) : null;
  useEffect(() => {
    onSuivi?.({
      a_payer_cts: remboursement ? montant : partCts,
      deja_cts: deja,
      recu_cts: recuSaisi,
      rendu_cts: recuSaisi !== null && recuSaisi >= partCts ? recuSaisi - partCts : null,
    });
  }, [onSuivi, remboursement, montant, partCts, deja, recuSaisi]);

  function ajouterPart(p: PaiementSaisi) {
    const toutes = [...parts, p];
    setParts(toutes);
    setMoyen(null);
    setRecu("");
    setMontantPart("");
    setTerminal(null);
    if (montant - toutes.reduce((s, x) => s + x.montant_cts, 0) === 0) onValider(toutes);
  }

  function validerCash() {
    if (totalCts === 0) return onValider([]);
    if (remboursement) return onValider([{ moyen: "cash", sens, montant_cts: montant }]);
    if (!partValide || recuCts === null || recuCts < partCts) return;
    ajouterPart({ moyen: "cash", sens, montant_cts: partCts, recu_cts: recuCts });
  }

  const billets = [partCts, ...[1000, 2000, 5000, 10000, 20000].filter((b) => b > partCts).slice(0, 3)];

  return (
    <div className="fixed inset-0 z-40 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-[#2a2d31] text-white rounded-2xl p-5 flex flex-col gap-4">
        <div className="flex justify-between items-center">
          <div className="text-lg font-semibold">{remboursement ? "Remboursement" : totalCts === 0 ? "Échange à prix égal" : "Encaissement"}</div>
          {fermable && <button onClick={onFermer} className="text-xl px-2">✕</button>}
        </div>
        <div className={`text-4xl font-bold text-center ${remboursement ? "text-[#ff6b6b]" : ""}`}>
          CHF {ctsVersChf(montant)}
        </div>

        {parts.length > 0 && (
          <div className="rounded-xl bg-[#1f2125] p-3 text-sm flex flex-col gap-1">
            {parts.map((p, i) => (
              <div key={i} className="flex justify-between">
                <span>✓ Part {i + 1} · {p.moyen === "cash" ? "💵 cash" : "💳 carte"}{p.recu_cts && p.recu_cts > p.montant_cts ? ` (reçu ${ctsVersChf(p.recu_cts)}, rendu ${ctsVersChf(p.recu_cts - p.montant_cts)})` : ""}</span>
                <span className="tabular-nums">{ctsVersChf(p.montant_cts)}</span>
              </div>
            ))}
            <div className="flex justify-between font-bold text-lg border-t border-[#3a3d42] pt-1 mt-1">
              <span>Reste à encaisser</span>
              <span className="tabular-nums">{ctsVersChf(reste)}</span>
            </div>
            {carteDebitee && reste > 0 && (
              <div className="text-xs text-[#f4c27a]">⚠ Une part carte est déjà débitée : termine l&apos;encaissement avant de quitter.</div>
            )}
          </div>
        )}

        {/* Partage du paiement : encaissement seulement. */}
        {!remboursement && totalCts !== 0 && reste > 0 && !moyen && (
          <div className="flex flex-col gap-2">
            {!partage ? (
              <button onClick={() => setPartage(true)} className="text-sm underline opacity-80 self-start">
                ➗ Payer avec plusieurs moyens de paiement (cash + carte, deux cartes…)
              </button>
            ) : (
              <div className="flex gap-2 items-center">
                <span className="w-40 text-sm">Montant de cette part</span>
                <input
                  autoFocus
                  value={montantPart}
                  onChange={(e) => setMontantPart(e.target.value)}
                  inputMode="decimal"
                  placeholder={ctsVersChf(reste)}
                  className="flex-1 h-12 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-xl outline-none focus:border-[#2B8AD1]"
                />
              </div>
            )}
            {partage && saisiePart !== null && !partValide && (
              <div className="text-xs text-[#ff8a8a]">La part doit être entre 0.05 et {ctsVersChf(reste)}.</div>
            )}
          </div>
        )}

        {totalCts !== 0 && !moyen && reste > 0 && (
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => setMoyen("cash")} disabled={!partValide} className="h-20 rounded-2xl bg-[#2C7E3F] text-xl font-bold disabled:opacity-40">
              💵 Cash{partCts !== montant && partValide ? ` ${ctsVersChf(partCts)}` : ""}
            </button>
            <button
              onClick={() => setMoyen("carte")}
              disabled={!carteDisponible || !partValide}
              title={carteDisponible ? "" : "Terminal pas encore relié (chantier C2)"}
              className="h-20 rounded-2xl bg-[#2B8AD1] text-xl font-bold disabled:opacity-40"
            >
              💳 Carte / TWINT{partCts !== montant && partValide ? ` ${ctsVersChf(partCts)}` : ""}
            </button>
          </div>
        )}

        {moyen === "cash" && totalCts !== 0 && !remboursement && (
          <div className="flex flex-col gap-3">
            {partCts !== montant && <div className="text-center opacity-80">Part cash : CHF {ctsVersChf(partCts)}</div>}
            <div className="flex gap-2 items-center">
              <span className="w-28">Montant reçu</span>
              <input
                autoFocus
                value={recu}
                onChange={(e) => setRecu(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && validerCash()}
                inputMode="decimal"
                placeholder={ctsVersChf(partCts)}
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
            montantCts={remboursement ? montant : partCts}
            remboursement={remboursement}
            etat={terminal}
            onEtat={setTerminal}
            onAccepte={() =>
              remboursement
                ? onValider([{ moyen: "carte", sens, montant_cts: montant }])
                : ajouterPart({ moyen: "carte", sens, montant_cts: partCts })
            }
          />
        )}

        {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}

        {/* Toutes les parts sont saisies mais l'enregistrement a échoué : on réessaie (aucun doublon possible). */}
        {parts.length > 0 && reste === 0 && !envoi && (
          <button onClick={() => onValider(parts)} className="h-14 rounded-xl bg-[#2C7E3F] font-bold text-xl">
            Réessayer l&apos;enregistrement
          </button>
        )}
        {envoi && <div className="text-center opacity-80">Enregistrement…</div>}

        {(moyen === "cash" || totalCts === 0) && !envoi && (
          <div className="flex gap-2">
            {totalCts !== 0 && <button onClick={() => setMoyen(null)} className="h-14 px-4 rounded-xl bg-[#1f2125]">← Moyen</button>}
            <button
              onClick={validerCash}
              disabled={!remboursement && totalCts !== 0 && (!partValide || recuCts === null || recuCts < partCts)}
              className={`flex-1 h-14 rounded-xl font-bold text-xl disabled:opacity-40 ${remboursement ? "bg-[#c0392b]" : "bg-[#2C7E3F]"}`}
            >
              {remboursement
                ? `Rembourser ${ctsVersChf(montant)} en cash`
                : partCts < reste
                  ? `Valider la part cash ${ctsVersChf(partCts)}`
                  : "Valider le paiement"}
            </button>
          </div>
        )}
        {moyen === "carte" && terminal === null && (
          <button onClick={() => setMoyen(null)} className="h-11 rounded-xl bg-[#1f2125]">← Moyen</button>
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
          {remboursement ? "Rembourser" : "Envoyer"} CHF {ctsVersChf(montantCts)} au terminal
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
