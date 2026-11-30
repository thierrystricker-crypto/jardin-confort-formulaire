"use client";

// Encaissement / remboursement d'un ticket.
//   - total > 0 : cash (montant reçu → rendu) ou carte, en une ou plusieurs parts ;
//   - total < 0 : remboursement cash ou carte ;
//   - total = 0 (échange à prix égal) : simple validation.
// La carte passe :
//   - par le terminal FIXE PILOTÉ (C2) quand le relais est jumelé sur ce poste :
//     le montant part tout seul au terminal, le résultat revient tout seul ;
//   - sinon par un terminal EXTERNE (mobile, ou fixe en secours) : le vendeur y
//     saisit le montant puis confirme ici, comme avec ConnectPOS.
// Le montant envoyé à la base est celui affiché ; elle le recalcule et refuse
// tout écart (TOTAL_DIFFERENT).

import { useEffect, useRef, useState } from "react";
import { chfVersCts, ctsVersChf } from "@/lib/caisse";
import { estPosteComptoir, nomPoste } from "@/lib/caisse-tiroir";
import { LIBELLE_ETAPE, LIBELLE_ETAPE_ANNULATION, appelRelais, relaisActif, type OperationRelais } from "@/lib/terminal-relais";
import type { SuiviPaiement } from "./afficheur";

export type PaiementSaisi = {
  moyen: "cash" | "carte";
  sens: "encaissement" | "remboursement";
  montant_cts: number;
  recu_cts?: number | null;
  appareil?: "mobile" | "fixe" | null;   // carte : terminal utilisé
  reference?: string | null;             // carte : n° de transaction saisi (facultatif)
  terminal?: "pilote" | null;            // carte : terminal fixe piloté par le relais (C2)
  operation_id?: string | null;          // carte pilotée : opération du relais (vérifiée par le serveur)
};


type Props = {
  totalCts: number;
  idTicket: string | null; // uuid du ticket, connu avant l'encaissement : il relie l'opération terminal au ticket
  origineVenteId?: string | null; // ticket d'origine d'un retour / d'une annulation (reversal au terminal fixe)
  carteDisponible: boolean;
  envoi: boolean;
  erreur: string;
  onValider: (paiements: PaiementSaisi[]) => void;
  onFermer: () => void;
  onSuivi?: (s: SuiviPaiement) => void; // afficheur client : montant, reçu, rendu
  onEnvoyerComptoir?: () => void;       // poste non comptoir : mettre le ticket en attente pour le comptoir
  serieTest: boolean;
};

// Paiement en plusieurs parts (cash + carte, deux cartes…) : chaque part est
// saisie puis validée ; le ticket part à la base quand le reste tombe à zéro.
// 🔴 Dès qu'une part CARTE est acceptée, l'argent est débité : la fenêtre ne se
// ferme plus tant que l'encaissement n'est pas terminé (sinon : débit sans ticket).
export default function Encaissement({ totalCts, idTicket, origineVenteId, carteDisponible, envoi, erreur, onValider, onFermer, onSuivi, onEnvoyerComptoir, serieTest }: Props) {
  const remboursement = totalCts < 0;
  const montant = Math.abs(totalCts);
  const [parts, setParts] = useState<PaiementSaisi[]>([]);
  const [partage, setPartage] = useState(false);
  const [montantPart, setMontantPart] = useState("");
  const [moyen, setMoyen] = useState<"cash" | "carte" | null>(totalCts === 0 ? "cash" : null);
  const [recu, setRecu] = useState("");
  const [piloteOccupe, setPiloteOccupe] = useState(false); // paiement en cours au terminal fixe
  const [manuel, setManuel] = useState(false);             // saisie manuelle (terminal mobile, ou secours)
  // Fenêtre montée sur un clic, jamais au rendu serveur : le localStorage est lisible ici.
  // Moyens selon le poste (décision du 30.11.2026) : le POSTE COMPTOIR (tiroir + Star +
  // terminal fixe) encaisse tout ; les AUTRES postes n'encaissent qu'au terminal mobile,
  // ou envoient le ticket au comptoir (ticket en attente). Pas de cash hors du tiroir.
  const [comptoir] = useState(() => estPosteComptoir());
  const [pilote] = useState(() => comptoir && relaisActif(serieTest));
  // Remboursement d'un ticket payé au terminal fixe piloté : reversal avec les
  // références d'origine, SI le montant remboursé est exactement celui du paiement
  // carte d'origine (un reversal annule toute la transaction) et qu'il n'a pas déjà
  // été annulé. Sinon : remboursement manuel sur le terminal (retour partiel).
  const [reversal, setReversal] = useState<RefsReversal | null>(null);
  useEffect(() => {
    if (!pilote || totalCts >= 0 || !origineVenteId) return;
    let annule = false;
    (async () => {
      try {
        const r = await fetch(`/api/caisse/ventes/${origineVenteId}`, { cache: "no-store" });
        const j = (await r.json()) as { paiements?: { moyen: string; sens: string; montant_cts: number; carte_ref?: Record<string, string | null> | null }[] };
        const p = (j.paiements ?? []).find(
          (x) => x.moyen === "carte" && x.sens === "encaissement" && x.carte_ref?.terminal === "pilote" && x.montant_cts === -totalCts
        );
        const c = p?.carte_ref;
        if (!c?.operation_id || !c.ref_number || !c.trx_ref_num || !c.auth_code) return;
        const d = await fetch(`/api/caisse/terminal?origine=${c.operation_id}`, { cache: "no-store" });
        const dj = (await d.json()) as { operations?: { evt: string }[] };
        if (!d.ok || (dj.operations ?? []).some((o) => o.evt === "valide")) return; // déjà annulé au terminal
        if (!annule) setReversal({ ref_number: c.ref_number, trx_ref_num: c.trx_ref_num, auth_code: c.auth_code, origine_operation_id: c.operation_id });
      } catch { /* pas de reversal proposé : remboursement manuel */ }
    })();
    return () => { annule = true; };
  }, [pilote, totalCts, origineVenteId]);

  const deja = parts.reduce((s, p) => s + p.montant_cts, 0);
  const reste = montant - deja;
  const carteDebitee = parts.some((p) => p.moyen === "carte");
  const fermable = !envoi && !carteDebitee && !piloteOccupe;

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
    setManuel(false);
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
                {comptoir ? "➗ Payer avec plusieurs moyens de paiement (cash + carte, deux cartes…)" : "➗ Payer en plusieurs fois (deux cartes…)"}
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

        {!comptoir && onEnvoyerComptoir && totalCts !== 0 && !moyen && parts.length === 0 && (
          <button onClick={onEnvoyerComptoir} className="h-14 rounded-xl bg-[#8e5a1f] font-bold text-lg">
            📤 Envoyer au comptoir (ticket en attente)
          </button>
        )}

        {totalCts !== 0 && !moyen && reste > 0 && (
          <div className="grid grid-cols-2 gap-3">
            {comptoir ? (
              <button onClick={() => setMoyen("cash")} disabled={!partValide} className="h-20 rounded-2xl bg-[#2C7E3F] text-xl font-bold disabled:opacity-40">
                💵 Cash{partCts !== montant && partValide ? ` ${ctsVersChf(partCts)}` : ""}
              </button>
            ) : (
              <div className="h-20 rounded-2xl border border-dashed border-[#3a3d42] flex flex-col items-center justify-center text-sm opacity-70 text-center px-2">
                💵 Cash : au comptoir seulement
              </div>
            )}
            <button
              onClick={() => setMoyen("carte")}
              disabled={!carteDisponible || !partValide}
              title="Paiement sur le terminal mobile ou fixe (CashFlow), confirmé ensuite ici"
              className="h-20 rounded-2xl bg-[#2B8AD1] text-xl font-bold disabled:opacity-40"
            >
              {comptoir ? "💳 Paiement terminal" : "📱 Terminal mobile"}{partCts !== montant && partValide ? ` ${ctsVersChf(partCts)}` : ""}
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

        {moyen === "carte" && pilote && !remboursement && !manuel && (
          <TerminalPilote
            idTicket={idTicket}
            position={parts.length + 1}
            montantCts={partCts}
            serieTest={serieTest}
            onOccupe={setPiloteOccupe}
            onAnnule={() => setMoyen(null)}
            onManuel={() => setManuel(true)}
            onAccepte={(operationId) =>
              ajouterPart({ moyen: "carte", sens, montant_cts: partCts, appareil: "fixe", terminal: "pilote", operation_id: operationId, reference: null })
            }
          />
        )}

        {moyen === "carte" && reversal && remboursement && !manuel && (
          <TerminalPilote
            idTicket={idTicket}
            position={1}
            montantCts={montant}
            serieTest={serieTest}
            reversal={reversal}
            onOccupe={setPiloteOccupe}
            onAnnule={() => setMoyen(null)}
            onManuel={() => setManuel(true)}
            onAccepte={(operationId) =>
              onValider([{ moyen: "carte", sens, montant_cts: montant, appareil: "fixe", terminal: "pilote", operation_id: operationId, reference: null }])
            }
          />
        )}

        {moyen === "carte" && (!pilote || manuel || (remboursement && !reversal)) && (
          <TerminalExterne
            montantCts={remboursement ? montant : partCts}
            remboursement={remboursement}
            serieTest={serieTest}
            onAnnule={() => { setMoyen(null); setManuel(false); }}
            secours={pilote}
            seulMobile={!comptoir}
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
  secours,
  seulMobile,
  onAccepte,
  onAnnule,
}: {
  montantCts: number;
  remboursement: boolean;
  serieTest: boolean;
  secours: boolean; // le relais est jumelé : la saisie manuelle au terminal fixe n'est qu'un secours
  seulMobile: boolean; // poste non comptoir : seul le terminal mobile est proposé
  onAccepte: (appareil: AppareilTerminal, reference: string) => void;
  onAnnule: () => void;
}) {
  const [appareil, setAppareil] = useState<AppareilTerminal>(() => {
    if (seulMobile) return "mobile";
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
      {secours && !remboursement && (
        <div className="text-xs text-[#f4c27a] text-center">Saisie manuelle : terminal mobile, ou terminal fixe en SECOURS si le relais ne répond pas.</div>
      )}
      {seulMobile ? (
        <div className="text-center text-sm opacity-80">📱 Terminal mobile — le terminal fixe et le cash se font au comptoir</div>
      ) : (
      <div className="grid grid-cols-2 gap-2">
        {(["mobile", "fixe"] as const).map((a) => (
          <button
            key={a}
            onClick={() => choisir(a)}
            className={`h-11 rounded-lg font-semibold ${appareil === a ? "bg-[#2B8AD1]" : "bg-[#1f2125]"}`}
          >
            {a === "mobile" ? "📱 Terminal mobile" : "🖥 Terminal fixe (manuel)"}
          </button>
        ))}
      </div>
      )}
      <div className="text-center text-lg">
        {remboursement
          ? <>Fais le <b>remboursement de {montant}</b> sur le terminal {appareil === "mobile" ? "mobile" : "fixe"}.</>
          : appareil === "mobile"
            ? <>Saisis <b>{montant}</b> sur le terminal mobile et fais payer le client.</>
            : <>Saisis <b>{montant}</b> sur le terminal fixe et fais payer le client.</>}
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

// ── Terminal fixe PILOTÉ (C2) ────────────────────────────────────────────────
// Le montant part au terminal par le relais local ; le résultat revient tout seul.
// 🔴 Ordre imposé : l'autorisation est ENREGISTRÉE EN BASE avant que la caisse
// demande la validation au terminal. Si l'enregistrement échoue, la caisse refuse
// la validation : rien n'est débité. Sans décision, le relais refuse lui-même.
type PhasePilote = "pret" | "envoi" | "suivi" | "enregistrement" | "incertain";
type RefsReversal = { ref_number: string; trx_ref_num: string; auth_code: string; origine_operation_id: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function TerminalPilote({
  idTicket,
  position,
  montantCts,
  serieTest,
  reversal,
  onAccepte,
  onAnnule,
  onManuel,
  onOccupe,
}: {
  idTicket: string | null;
  position: number;
  montantCts: number;
  serieTest: boolean;
  reversal?: RefsReversal; // annulation de la transaction d'origine (sans carte)
  onAccepte: (operationId: string) => void;
  onAnnule: () => void;
  onManuel: () => void;
  onOccupe: (occupe: boolean) => void;
}) {
  const [phase, setPhase] = useState<PhasePilote>("pret");
  const [op, setOp] = useState<OperationRelais | null>(null);
  const [erreur, setErreur] = useState("");
  const [avis, setAvis] = useState("");
  const actif = useRef(true);

  useEffect(() => {
    actif.current = true;
    return () => { actif.current = false; };
  }, []);
  const occupe = phase === "envoi" || phase === "suivi" || phase === "enregistrement";
  useEffect(() => { onOccupe(occupe); }, [occupe, onOccupe]);
  useEffect(() => () => onOccupe(false), [onOccupe]);

  async function journal(evt: string, o: OperationRelais, extra: Record<string, unknown> = {}): Promise<string | null> {
    try {
      const res = await fetch("/api/caisse/terminal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evt, operation_id: o.id, type: o.type, vente_id: idTicket, position,
          montant_cts: o.auth?.montant_cts || o.montant_cts, auth: o.auth, ticket: o.ticket, poste: nomPoste(),
          origine_operation_id: reversal?.origine_operation_id ?? null, ...extra,
        }),
      });
      if (res.ok) return null;
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      return j.error || `HTTP ${res.status}`;
    } catch (e) {
      return (e as Error).message || "connexion impossible";
    }
  }

  async function lancer() {
    if (!idTicket || occupe) return;
    setErreur("");
    setAvis("");
    setOp(null);
    setPhase("envoi");
    const cle = `${idTicket}:${position}:${Math.random().toString(36).slice(2, 10)}`;
    let o: OperationRelais;
    try {
      const r = reversal
        ? await appelRelais<{ operation: OperationRelais }>("/reversal", {
            methode: "POST",
            corps: { montant_cts: montantCts, cle, ref_number: reversal.ref_number, trx_ref_num: reversal.trx_ref_num, auth_code: reversal.auth_code },
          })
        : await appelRelais<{ operation: OperationRelais }>("/debit", { methode: "POST", corps: { montant_cts: montantCts, cle } });
      o = r.operation;
    } catch (e) {
      setErreur((e as Error).message);
      setPhase("pret");
      return;
    }
    setOp(o);
    setPhase("suivi");
    await suivre(o.id);
  }

  async function suivre(id: string) {
    let authTraitee = false;
    let echecs = 0;
    while (actif.current) {
      let o: OperationRelais;
      try {
        o = (await appelRelais<{ operation: OperationRelais }>(`/operation/${id}`)).operation;
        echecs = 0;
        setAvis("");
      } catch {
        echecs += 1;
        setAvis(echecs > 3 ? "Relais momentanément injoignable… (le terminal, lui, continue)" : "");
        await sleep(1000);
        continue;
      }
      setOp(o);
      if (o.etape === "auth" && !authTraitee) {
        authTraitee = true;
        const err = await journal("auth", o);
        const decision = err ? "refuser" : "valider";
        if (err) setErreur(`Paiement NON enregistré en base (${err}) : refusé au terminal, rien n'est débité.`);
        try {
          await appelRelais(`/operation/${id}/${decision}`, { methode: "POST", corps: {} });
        } catch {
          // Sans décision, le relais refuse lui-même dans le délai : rien n'est débité.
        }
      }
      if (o.finale) return terminer(o);
      await sleep(500);
    }
  }

  async function terminer(o: OperationRelais) {
    if (o.etape === "valide") {
      setPhase("enregistrement");
      return enregistrerValide(o);
    }
    if (o.etape === "a_verifier" || (o.etape === "erreur" && o.auth)) {
      await journal("a_verifier", o, { engage_cts: o.fin?.engage_cts ?? null });
      setPhase("incertain");
      return;
    }
    if (o.etape === "refuse_caisse" && o.auth) await journal("refuse_caisse", o, { engage_cts: 0 });
    setPhase("pret");
  }

  async function enregistrerValide(o: OperationRelais) {
    for (let i = 0; i < 3; i++) {
      const err = await journal("valide", o, { engage_cts: o.fin?.engage_cts ?? null });
      if (!err) {
        setPhase("pret");
        onAccepte(o.id);
        return;
      }
      setErreur(`Paiement ACCEPTÉ au terminal, mais pas encore enregistré : ${err}`);
      await sleep(1500);
    }
  }

  async function abandonner() {
    if (!op) return;
    try {
      await appelRelais(`/operation/${op.id}/abandon`, { methode: "POST", corps: {} });
    } catch (e) {
      setErreur((e as Error).message);
    }
  }

  const montant = `CHF ${ctsVersChf(montantCts)}`;
  const libelles = reversal ? LIBELLE_ETAPE_ANNULATION : LIBELLE_ETAPE;
  const dernierMessage = op?.messages.length ? op.messages[op.messages.length - 1].texte : "";
  const peutAbandonner = phase === "suivi" && op && ["en_file", "demarrage", "attente_carte"].includes(op.etape);

  return (
    <div className="rounded-xl border border-[#2B8AD1] p-4 flex flex-col gap-3">
      {serieTest && (
        <div className="text-xs uppercase tracking-wide text-[#ff8a8a] text-center font-bold">
          Série TEST — essai RÉEL au terminal : la carte est vraiment débitée (annule-la ensuite)
        </div>
      )}
      <div className="text-center text-sm opacity-80">
        🖥 Terminal fixe — piloté par la caisse{reversal ? ` · annulation de la transaction ${reversal.ref_number}` : ""}
      </div>

      {phase === "pret" && (
        <>
          <button
            onClick={() => void lancer()}
            disabled={!idTicket}
            className="h-16 rounded-xl bg-[#2B8AD1] font-bold text-xl disabled:opacity-40"
          >
            {reversal ? `Annuler ${montant} sur le terminal (sans carte)` : `Envoyer ${montant} au terminal`}
          </button>
          {op && op.finale && op.etape !== "valide" && (
            <div className="text-center text-[#f4c27a]">
              {libelles[op.etape]}
              {op.erreur?.message ? ` (${op.erreur.code ? op.erreur.code + " — " : ""}${op.erreur.message})` : ""}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <button onClick={onManuel} className="h-11 rounded-lg bg-[#1f2125] text-sm">📱 Terminal mobile / saisie manuelle</button>
            <button onClick={onAnnule} className="h-11 rounded-lg bg-[#1f2125] text-sm">← Autre moyen</button>
          </div>
        </>
      )}

      {(phase === "envoi" || phase === "suivi") && (
        <>
          <div className="text-center text-2xl font-bold">{montant}</div>
          <div className="text-center text-lg">{op ? libelles[op.etape] : "Envoi au terminal…"}</div>
          {dernierMessage && <div className="text-center text-sm opacity-80">Terminal : {dernierMessage}</div>}
          {avis && <div className="text-center text-xs text-[#f4c27a]">{avis}</div>}
          {peutAbandonner && (
            <button onClick={() => void abandonner()} className="h-12 rounded-xl bg-[#c0392b] font-semibold">
              ✕ Abandonner le paiement
            </button>
          )}
        </>
      )}

      {phase === "enregistrement" && op && (
        <>
          <div className="text-center text-lg text-[#7fd18b]">✅ {reversal ? "Annulation acceptée" : "Paiement accepté"} au terminal — enregistrement…</div>
          <button onClick={() => void enregistrerValide(op)} className="h-12 rounded-xl bg-[#2C7E3F] font-semibold">
            Réessayer l&apos;enregistrement
          </button>
          <div className="text-xs text-[#f4c27a]">⚠ Le client a payé : ne quitte pas cet écran tant que ce n&apos;est pas enregistré.</div>
        </>
      )}

      {phase === "incertain" && (
        <>
          <div className="text-center text-[#ff8a8a] font-semibold">
            ⚠ Issue incertaine : regarde l&apos;écran du terminal.
          </div>
          <div className="text-sm opacity-90">
            Si le terminal affiche le paiement comme <b>accepté</b>, confirme-le en saisie manuelle (terminal fixe) avec le
            n° de transaction. Sinon, relance le paiement.
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button onClick={onManuel} className="h-11 rounded-lg bg-[#2C7E3F] text-sm font-semibold">Le terminal a débité → saisie manuelle</button>
            <button onClick={() => setPhase("pret")} className="h-11 rounded-lg bg-[#1f2125] text-sm">Rien débité → réessayer</button>
          </div>
        </>
      )}

      {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}
    </div>
  );
}
