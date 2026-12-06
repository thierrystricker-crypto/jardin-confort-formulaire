"use client";

// « 💳 Paiement fiche » — un client vient payer un acompte ou le solde d'une
// COMMANDE (CMD- uniquement) au magasin (migration 038).
//
// 1. On retrouve la commande : QR « numéro » (CMD-80666), QR « nom » (« Dupuis
//    Mag »), ou saisie au clavier.
// 2. On montre ce que l'app SAIT : total, encaissements connus (Wallee,
//    Saferpay, caisse), demandes émises non confirmées.
// 3. 🔴 L'app ne connaît PAS les virements directs (QR-facture de la commande),
//    ni les acomptes payés à l'ancienne caisse. Le « reste » n'est donc qu'une
//    ESTIMATION : pour un solde, le vendeur doit cocher qu'il a vérifié les
//    acomptes déjà versés. Un montant au-dessus de l'estimation est signalé,
//    jamais bloqué (décision de Thierry, 29.11.2026).
// 4. Le panier reçoit UNE ligne « fiche », seule sur son ticket.
//
// Commande MANUSCRITE (bon papier 5xxxx, migration 041) : on tape son numéro
// dans le même champ. Elle n'existe pas dans l'app : le vendeur tape le nom du
// client ; on montre seulement ce que la CAISSE a déjà encaissé sous ce numéro.
// Solde : la case « vérifié » reste obligatoire.

import { useEffect, useRef, useState } from "react";
import { arrondi5, chfVersCts, ctsVersChf, estNumeroManuscrit, type LigneCaisse, type TrancheFiche } from "@/lib/caisse";
import { nouvelleCle } from "./panier";
import { CSS_SANS_AUTOFILL, useChampSansMemoire } from "./champ";

type ClientCmd = { societe: string | null; nom: string | null; prenom: string | null; npa: string | null; ville: string | null };

type Resume = {
  slug: string;
  numero: string | null;
  statut: string | null;
  date_document: string | null;
  total_cts: number | null;
  client: ClientCmd;
};

type EncaissementConnu = {
  id: string;
  source: "wallee" | "saferpay" | "caisse";
  moyen: string;
  tranche: string | null;
  montant: number | string | null;
  paid_at: string | null;
  reference: string | null;
  test?: boolean;
};

type Demande = { source: string; libelle: string; montant: number | null; cree_le: string | null };

type Manuscrite = {
  numero: string;
  client: string | null; // dernier nom tapé sous ce numéro (pré-rempli, modifiable)
  encaissements: { ticket: string; date: string | null; tranche: string | null; montant_cts: number; client: string | null }[];
};

type Commande = Resume & {
  payment_mode: string | null;
  nb_lignes: number;
  nb_articles: number;
  apercu: { titre: string; qty: number }[];
  encaissements: EncaissementConnu[];
  demandes: Demande[];
};

function nomClient(c: ClientCmd): string {
  return [c.societe, [c.prenom, c.nom].filter(Boolean).join(" ")].filter(Boolean).join(" — ") || "Client sans nom";
}

function dateCourte(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("fr-CH", { timeZone: "Europe/Zurich" });
}

function montantCts(v: number | string | null): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export default function PaiementFiche({ onFermer, onEncaisser }: { onFermer: () => void; onEncaisser: (ligne: LigneCaisse) => void }) {
  const champ = useChampSansMemoire();
  const saisieRef = useRef<HTMLInputElement>(null);
  const [saisie, setSaisie] = useState("");
  const [charge, setCharge] = useState(false);
  const [erreur, setErreur] = useState("");
  const [choix, setChoix] = useState<{ liste: Resume[]; message: string } | null>(null);
  const [cmd, setCmd] = useState<Commande | null>(null);
  const [tranche, setTranche] = useState<TrancheFiche | null>(null);
  const [montant, setMontant] = useState("");
  const [verifie, setVerifie] = useState(false);
  const [manuscrite, setManuscrite] = useState<Manuscrite | null>(null);
  const [clientManuscrit, setClientManuscrit] = useState("");

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onFermer]);

  async function chercher(params: string) {
    setCharge(true);
    setErreur("");
    setChoix(null);
    setCmd(null);
    setTranche(null);
    setMontant("");
    setVerifie(false);
    setManuscrite(null);
    setClientManuscrit("");
    try {
      const res = await fetch(`/api/caisse/fiche?${params}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur");
      if (json.commande) setCmd(json.commande as Commande);
      else if (json.manuscrite) {
        setManuscrite(json.manuscrite as Manuscrite);
        setClientManuscrit((json.manuscrite as Manuscrite).client ?? "");
      } else if (json.choix) setChoix({ liste: json.choix as Resume[], message: json.message ?? "" });
    } catch (e) {
      setErreur((e as Error).message);
      saisieRef.current?.select();
    } finally {
      setCharge(false);
    }
  }

  // ── Calculs ──
  const totalCts = cmd?.total_cts ?? 0;
  const connusCts = (cmd?.encaissements ?? []).reduce((s, e) => s + montantCts(e.montant), 0);
  const estimationCts = Math.max(arrondi5(totalCts - connusCts), 0);
  const saisieCts = montant.trim() ? chfVersCts(montant) : null;
  const montantFinal = saisieCts !== null && saisieCts > 0 ? arrondi5(saisieCts) : null;
  const statutDouteux = /annul|refus|abandon/i.test(cmd?.statut ?? "");
  const depasse = montantFinal !== null && montantFinal > estimationCts;
  const pret = Boolean(cmd && tranche && montantFinal && montantFinal > 0 && (tranche === "acompte" || verifie));
  const connusManuscritCts = (manuscrite?.encaissements ?? []).reduce((s, e) => s + e.montant_cts, 0);
  const pretManuscrit = Boolean(
    manuscrite && estNumeroManuscrit(manuscrite.numero) && clientManuscrit.trim().length >= 3 &&
    tranche && montantFinal && montantFinal > 0 && (tranche === "acompte" || verifie)
  );

  function choisirTranche(t: TrancheFiche) {
    setTranche(t);
    setVerifie(false);
    setMontant(t === "solde" && estimationCts > 0 ? ctsVersChf(estimationCts).replace(/'/g, "") : "");
  }

  function encaisserManuscrite() {
    if (!manuscrite || !tranche || !montantFinal || !pretManuscrit) return;
    onEncaisser({
      cle: nouvelleCle(),
      type: "fiche",
      titre: `${tranche === "solde" ? "Paiement" : "Acompte"} commande manuscrite ${manuscrite.numero}`,
      qty: 1,
      prix_unitaire_cts: montantFinal,
      rabais_ligne_cts: 0,
      rabais_ligne_pct: null,
      commande_slug: null,
      commande_numero: manuscrite.numero,
      tranche,
      commande_client: clientManuscrit.trim().slice(0, 120),
    });
  }

  function encaisser() {
    if (!cmd || !tranche || !montantFinal || !pret) return;
    onEncaisser({
      cle: nouvelleCle(),
      type: "fiche",
      titre: `${tranche === "solde" ? "Paiement" : "Acompte"} commande ${cmd.numero}`,
      qty: 1,
      prix_unitaire_cts: montantFinal,
      rabais_ligne_cts: 0,
      rabais_ligne_pct: null,
      commande_slug: cmd.slug,
      commande_numero: cmd.numero,
      tranche,
      commande_client: nomClient(cmd.client),
    });
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <style>{CSS_SANS_AUTOFILL}</style>
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto bg-[#2a2d31] text-white rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex justify-between items-center">
          <div className="text-xl font-semibold">💳 Paiement fiche</div>
          <button onClick={onFermer} className="text-2xl px-2">✕</button>
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); if (saisie.trim()) void chercher(`q=${encodeURIComponent(saisie.trim())}`); }}
          className="flex gap-2"
        >
          <input
            {...champ}
            ref={saisieRef}
            autoFocus
            value={saisie}
            onChange={(e) => setSaisie(e.target.value)}
            placeholder="Scanne un QR de la commande, ou tape le numéro (80666, ou 5xxxx manuscrite) / le nom du client"
            className="flex-1 h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-xl outline-none focus:border-[#2B8AD1]"
          />
          <button type="submit" disabled={charge || !saisie.trim()} className="px-5 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40">
            {charge ? "…" : "Chercher"}
          </button>
        </form>
        <div className="text-xs opacity-60">Commandes CMD-, ou commande manuscrite : tape son numéro 5xxxx. Une offre DEV- doit d&apos;abord être transformée en commande.</div>

        {erreur && <div className="rounded-lg bg-[#4a1f1f] px-3 py-2 text-sm">{erreur}</div>}

        {choix && (
          <div className="flex flex-col gap-1">
            <div className="text-sm opacity-80">{choix.message}</div>
            {choix.liste.map((c) => (
              <button
                key={c.slug}
                onClick={() => void chercher(`slug=${encodeURIComponent(c.slug)}`)}
                className="text-left rounded-lg bg-[#1f2125] hover:bg-[#33373c] px-3 py-2 grid grid-cols-[8rem_1fr_auto] gap-3 items-center"
              >
                <span className="font-semibold">{c.numero}</span>
                <span className="truncate">
                  {nomClient(c.client)}
                  <span className="opacity-60 text-sm"> · {[c.client.npa, c.client.ville].filter(Boolean).join(" ")} · {dateCourte(c.date_document)}{c.statut ? ` · ${c.statut}` : ""}</span>
                </span>
                <span className="tabular-nums">{c.total_cts !== null ? `CHF ${ctsVersChf(c.total_cts)}` : "—"}</span>
              </button>
            ))}
          </div>
        )}

        {cmd && (
          <div className="flex flex-col gap-3">
            {/* La commande */}
            <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-1">
              <div className="flex justify-between items-baseline gap-3">
                <div>
                  <span className="text-xl font-bold">{cmd.numero}</span>
                  <span className="opacity-70 text-sm"> · {dateCourte(cmd.date_document)}{cmd.statut ? ` · ${cmd.statut}` : ""}{cmd.payment_mode ? ` · ${cmd.payment_mode}` : ""}</span>
                </div>
                <a href={`/v2/${cmd.slug}`} target="_blank" rel="noreferrer" className="text-sm underline opacity-80">Ouvrir la commande ↗</a>
              </div>
              <div className="text-lg">{nomClient(cmd.client)} <span className="opacity-60 text-sm">{[cmd.client.npa, cmd.client.ville].filter(Boolean).join(" ")}</span></div>
              <div className="text-sm opacity-80">
                {cmd.nb_lignes} ligne(s) · {cmd.nb_articles} article(s) :{" "}
                {cmd.apercu.map((a) => `${a.qty}× ${a.titre}`).join(" · ")}{cmd.nb_lignes > cmd.apercu.length ? " · …" : ""}
              </div>
              <div className="flex justify-between text-lg font-semibold border-t border-[#3a3d42] pt-1 mt-1">
                <span>Total de la commande</span>
                <span className="tabular-nums">{cmd.total_cts !== null ? `CHF ${ctsVersChf(cmd.total_cts)}` : "—"}</span>
              </div>
              {statutDouteux && <div className="text-sm text-[#ff8a8a]">⚠ Statut « {cmd.statut} » : vérifie que cette commande est toujours valable.</div>}
            </div>

            {/* Ce que l'app sait */}
            <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-1 text-sm">
              <div className="font-semibold">Encaissements connus de l&apos;app</div>
              {cmd.encaissements.length === 0 ? (
                <div className="opacity-70">Aucun — ce qui ne veut PAS dire que rien n&apos;a été payé.</div>
              ) : (
                cmd.encaissements.map((e) => (
                  <div key={`${e.source}-${e.id}`} className="flex justify-between gap-2">
                    <span>✓ {dateCourte(e.paid_at)} · {e.tranche ?? "paiement"} · {e.moyen}{e.reference ? ` · ${e.reference}` : ""}</span>
                    <span className="tabular-nums">{ctsVersChf(montantCts(e.montant))}</span>
                  </div>
                ))
              )}
              {cmd.encaissements.length > 0 && (
                <div className="flex justify-between font-semibold border-t border-[#3a3d42] pt-1">
                  <span>Total connu</span>
                  <span className="tabular-nums">CHF {ctsVersChf(connusCts)}</span>
                </div>
              )}
              {cmd.demandes.length > 0 && (
                <div className="mt-1 rounded-lg bg-[#5a3a12] px-2 py-1.5">
                  <div className="font-semibold">⚠ Demande(s) de paiement émise(s), pas confirmée(s) — peut-être déjà payée(s) par virement :</div>
                  {cmd.demandes.map((d, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span>{dateCourte(d.cree_le)} · {d.libelle}</span>
                      <span className="tabular-nums">{d.montant !== null ? ctsVersChf(Math.round(d.montant * 100)) : ""}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="text-xs opacity-70 mt-1">
                Invisibles ici : virements directs (QR-facture de la commande), acomptes payés à l&apos;ancienne caisse,
                paiements notés sur la commande papier. Demande au client ou vérifie dans la compta.
              </div>
            </div>

            {/* Tranche */}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => choisirTranche("acompte")}
                className={`h-14 rounded-xl font-semibold ${tranche === "acompte" ? "bg-[#2B8AD1]" : "bg-[#1f2125] hover:bg-[#33373c]"}`}
              >
                Acompte fiche
              </button>
              <button
                onClick={() => choisirTranche("solde")}
                className={`h-14 rounded-xl font-semibold ${tranche === "solde" ? "bg-[#2B8AD1]" : "bg-[#1f2125] hover:bg-[#33373c]"}`}
              >
                Paiement fiche (solde)
              </button>
            </div>

            {tranche && (
              <div className="flex flex-col gap-2">
                <div className="flex gap-2 items-center">
                  <span className="w-28">Montant</span>
                  <input
                    {...champ}
                    name={`${champ.name}-m`}
                    autoFocus
                    value={montant}
                    onChange={(e) => setMontant(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && encaisser()}
                    inputMode="decimal"
                    placeholder="0.00"
                    className="flex-1 h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-2xl outline-none focus:border-[#2B8AD1]"
                  />
                  {tranche === "acompte" && totalCts > 0 && (
                    <>
                      {[30, 50].map((pct) => (
                        <button
                          key={pct}
                          onClick={() => setMontant(ctsVersChf(arrondi5(Math.round((totalCts * pct) / 100))).replace(/'/g, ""))}
                          className="h-14 px-4 rounded-xl bg-[#1f2125] hover:bg-[#33373c]"
                        >
                          {pct} %
                        </button>
                      ))}
                    </>
                  )}
                </div>
                {tranche === "solde" && (
                  <div className="text-sm opacity-80">
                    Estimation : total CHF {ctsVersChf(totalCts)} − connus CHF {ctsVersChf(connusCts)} = <span className="font-semibold">CHF {ctsVersChf(estimationCts)}</span>
                    {" "}(<span className="italic">estimation, pas un reste à payer</span>)
                  </div>
                )}
                {saisieCts !== null && montantFinal !== null && montantFinal !== saisieCts && (
                  <div className="text-sm opacity-80">Arrondi aux 5 centimes : {ctsVersChf(montantFinal)}</div>
                )}
                {depasse && (
                  <div className="text-sm text-[#f4c27a]">
                    ⚠ Montant supérieur à l&apos;estimation ({ctsVersChf(estimationCts)}) : vérifie qu&apos;il n&apos;y a pas d&apos;erreur.
                  </div>
                )}
                {tranche === "solde" && (
                  <label className={`flex gap-2 items-start rounded-lg px-3 py-2 cursor-pointer ${cmd.demandes.length ? "bg-[#7a4a10]" : "bg-[#1f2125]"}`}>
                    <input type="checkbox" checked={verifie} onChange={(e) => setVerifie(e.target.checked)} className="mt-1 w-5 h-5" />
                    <span>
                      J&apos;ai vérifié avec le client les acomptes déjà versés (virement, ancienne caisse, commande papier).
                      {cmd.demandes.length > 0 && <span className="font-semibold"> Une demande de paiement est en attente : vérifie-la aussi.</span>}
                    </span>
                  </label>
                )}
                <button
                  onClick={encaisser}
                  disabled={!pret}
                  className="h-16 rounded-xl bg-[#2C7E3F] text-xl font-bold disabled:opacity-40"
                >
                  {montantFinal ? `Encaisser CHF ${ctsVersChf(montantFinal)} →` : "Indique le montant"}
                </button>
              </div>
            )}
          </div>
        )}
        {manuscrite && (
          <div className="flex flex-col gap-3">
            <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-2">
              <div className="flex justify-between items-baseline gap-3">
                <span className="text-xl font-bold">Commande manuscrite {manuscrite.numero}</span>
                <span className="text-sm opacity-70">bon papier — pas dans l&apos;app</span>
              </div>
              <div className="flex gap-2 items-center">
                <span className="w-28">Client</span>
                <input
                  {...champ}
                  name={`${champ.name}-client`}
                  autoFocus
                  value={clientManuscrit}
                  onChange={(e) => setClientManuscrit(e.target.value)}
                  maxLength={120}
                  placeholder="Nom et prénom du client (obligatoire)"
                  className="flex-1 h-12 rounded-xl bg-[#2a2d31] border border-[#3a3d42] px-4 text-lg outline-none focus:border-[#2B8AD1]"
                />
              </div>
              <div className="text-sm text-[#f4c27a]">
                ⚠ Le total et les acomptes de cette commande ne sont pas connus de l&apos;app : vérifie sur le bon papier.
              </div>
            </div>

            <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-1 text-sm">
              <div className="font-semibold">Déjà encaissé en caisse sous ce numéro</div>
              {manuscrite.encaissements.length === 0 ? (
                <div className="opacity-70">Rien — ce qui ne veut PAS dire que rien n&apos;a été payé (ancienne caisse, virement…).</div>
              ) : (
                <>
                  {manuscrite.encaissements.map((e) => (
                    <div key={e.ticket} className="flex justify-between gap-2">
                      <span>{e.montant_cts < 0 ? "↩" : "✓"} {dateCourte(e.date)} · {e.tranche ?? "paiement"} · {e.ticket}{e.client ? ` · ${e.client}` : ""}</span>
                      <span className="tabular-nums">{ctsVersChf(e.montant_cts)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between font-semibold border-t border-[#3a3d42] pt-1">
                    <span>Total en caisse</span>
                    <span className="tabular-nums">CHF {ctsVersChf(connusManuscritCts)}</span>
                  </div>
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => { setTranche("acompte"); setVerifie(false); }}
                className={`h-14 rounded-xl font-semibold ${tranche === "acompte" ? "bg-[#2B8AD1]" : "bg-[#1f2125] hover:bg-[#33373c]"}`}
              >
                Acompte fiche
              </button>
              <button
                onClick={() => { setTranche("solde"); setVerifie(false); }}
                className={`h-14 rounded-xl font-semibold ${tranche === "solde" ? "bg-[#2B8AD1]" : "bg-[#1f2125] hover:bg-[#33373c]"}`}
              >
                Paiement fiche (solde)
              </button>
            </div>

            {tranche && (
              <div className="flex flex-col gap-2">
                <div className="flex gap-2 items-center">
                  <span className="w-28">Montant</span>
                  <input
                    {...champ}
                    name={`${champ.name}-mm`}
                    value={montant}
                    onChange={(e) => setMontant(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && encaisserManuscrite()}
                    inputMode="decimal"
                    placeholder="0.00"
                    className="flex-1 h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-2xl outline-none focus:border-[#2B8AD1]"
                  />
                </div>
                {saisieCts !== null && montantFinal !== null && montantFinal !== saisieCts && (
                  <div className="text-sm opacity-80">Arrondi aux 5 centimes : {ctsVersChf(montantFinal)}</div>
                )}
                {tranche === "solde" && (
                  <label className="flex gap-2 items-start rounded-lg px-3 py-2 cursor-pointer bg-[#7a4a10]">
                    <input type="checkbox" checked={verifie} onChange={(e) => setVerifie(e.target.checked)} className="mt-1 w-5 h-5" />
                    <span>J&apos;ai vérifié sur le bon papier et avec le client le total et les acomptes déjà versés.</span>
                  </label>
                )}
                {clientManuscrit.trim().length < 3 && <div className="text-sm text-[#ff8a8a]">Indique le nom et le prénom du client.</div>}
                <button
                  onClick={encaisserManuscrite}
                  disabled={!pretManuscrit}
                  className="h-16 rounded-xl bg-[#2C7E3F] text-xl font-bold disabled:opacity-40"
                >
                  {montantFinal ? `Encaisser CHF ${ctsVersChf(montantFinal)} →` : "Indique le montant"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
