"use client";

// Encaissement / remboursement d'un ticket.
//   - total > 0 : cash (montant reçu → rendu) ou carte, en une ou plusieurs parts ;
//   - total < 0 : remboursement cash ou carte ;
//   - total = 0 (échange à prix égal) : simple validation.
// La carte passe par un terminal EXTERNE (mobile, ou fixe via CashFlow) : le
// vendeur y saisit le montant puis confirme ici, comme avec ConnectPOS. Le relais
// local (chantier C2) pilotera le terminal directement.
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
  appareil?: "mobile" | "fixe" | null;   // carte : terminal utilisé
  reference?: string | null;             // carte : n° de transaction saisi (facultatif)
};


type Props = {
  totalCts: number;
  carteDisponible: boolean;
  envoi: boolean;
  erreur: string;
  onValider: (paiements: PaiementSaisi[]) => void;
  onFermer: () => void;
  onSuivi?: (s: SuiviPaiement) => void; // afficheur client : montant, reçu, rendu
  serieTest: boolean;
};

// Paiement en plusieurs parts (cash + carte, deux cartes…) : chaque part est
// saisie puis validée ; le ticket part à la base quand le reste tombe à zéro.
// 🔴 Dès qu'une part CARTE est acceptée, l'argent est débité : la fenêtre ne se
// ferme plus tant que l'encaissement n'est pas terminé (sinon : débit sans ticket).
export default function Encaissement({ totalCts, carteDisponible, envoi, erreur, onValider, onFermer, onSuivi, serieTest }: Props) {
  const remboursement = totalCts < 0;
  const montant = Math.abs(totalCts);
  const [parts, setParts] = useState<PaiementSaisi[]>([]);
  const [partage, setPartage] = useState(false);
  const [montantPart, setMontantPart] = useState("");
  const [moyen, setMoyen] = useState<"cash" | "carte" | null>(totalCts === 0 ? "cash" : null);
  const [recu, setRecu] = useState("");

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
              title="Paiement sur le terminal mobile ou fixe (CashFlow), confirmé ensuite ici"
              className="h-20 rounded-2xl bg-[#2B8AD1] text-xl font-bold disabled:opacity-40"
            >
              💳 Paiement terminal{partCts !== montant && partValide ? ` ${ctsVersChf(partCts)}` : ""}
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
          <TerminalExterne
            montantCts={remboursement ? montant : partCts}
            remboursement={remboursement}
            serieTest={serieTest}
            onAnnule={() => setMoyen(null)}
            onAccepte={(appareil, reference) =>
              remboursement
                ? onValider([{ moyen: "carte", sens, montant_cts: montant, appareil, reference: reference || null }])
                : ajouterPart({ moyen: "carte", sens, montant_cts: partCts, appareil, reference: reference || null })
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
      </div>
    </div>
  );
}

// ── Terminal externe (production, comme avec ConnectPOS) ─────────────────────
// La caisse ne pilote pas encore le terminal (relais local : chantier C2). Le
// vendeur saisit le montant sur le terminal MOBILE, ou le tape dans CashFlow pour
// lancer le terminal FIXE, fait payer le client, puis confirme ici. La
// confirmation du vendeur est la seule preuve côté caisse : la clôture (C4)
// rapprochera les totaux carte de la caisse et ceux du terminal.
const CLE_APPAREIL = "jc-caisse-terminal";
export type AppareilTerminal = "mobile" | "fixe";

function TerminalExterne({
  montantCts,
  remboursement,
  serieTest,
  onAccepte,
  onAnnule,
}: {
  montantCts: number;
  remboursement: boolean;
  serieTest: boolean;
  onAccepte: (appareil: AppareilTerminal, reference: string) => void;
  onAnnule: () => void;
}) {
  const [appareil, setAppareil] = useState<AppareilTerminal>(() => {
    try { return window.localStorage.getItem(CLE_APPAREIL) === "fixe" ? "fixe" : "mobile"; } catch { return "mobile"; }
  });
  const [reference, setReference] = useState("");
  const choisir = (a: AppareilTerminal) => {
    setAppareil(a);
    try { window.localStorage.setItem(CLE_APPAREIL, a); } catch { /* ignore */ }
  };
  const montant = `CHF ${ctsVersChf(montantCts)}`;
  return (
    <div className="rounded-xl border border-[#2B8AD1] p-4 flex flex-col gap-3">
      {serieTest && <div className="text-xs uppercase tracking-wide text-[#f4c27a] text-center">Série TEST — ticket non valable, aucun paiement réel enregistré</div>}
      <div className="grid grid-cols-2 gap-2">
        {(["mobile", "fixe"] as const).map((a) => (
          <button
            key={a}
            onClick={() => choisir(a)}
            className={`h-11 rounded-lg font-semibold ${appareil === a ? "bg-[#2B8AD1]" : "bg-[#1f2125]"}`}
          >
            {a === "mobile" ? "📱 Terminal mobile" : "🖥 Terminal fixe (CashFlow)"}
          </button>
        ))}
      </div>
      <div className="text-center text-lg">
        {remboursement
          ? <>Fais le <b>remboursement de {montant}</b> sur le terminal {appareil === "mobile" ? "mobile" : "fixe"}.</>
          : appareil === "mobile"
            ? <>Saisis <b>{montant}</b> sur le terminal mobile et fais payer le client.</>
            : <>Tape <b>{montant}</b> dans CashFlow pour lancer le terminal fixe.</>}
      </div>
      <input
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        placeholder="N° de transaction du terminal (facultatif)"
        name="f-caisse-terminal-ref"
        autoComplete="new-password"
        data-form-type="other"
        maxLength={40}
        className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]"
      />
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <button onClick={() => onAccepte(appareil, reference.trim())} className="h-14 rounded-xl bg-[#2C7E3F] font-bold text-lg">
          ✅ {remboursement ? "Remboursement effectué" : "Paiement accepté"} sur le terminal
        </button>
        <button onClick={onAnnule} className="h-14 px-4 rounded-xl bg-[#c0392b] font-semibold">✕ Refusé / annulé</button>
      </div>
    </div>
  );
}
