"use client";

// Gestion de la caisse (C4, 30.11.2026) — bouton « 🗄 Caisse » de l'écran de vente.
//   - Contrôle de caisse : comptage par coupure SANS fermer (écart journalisé) ;
//   - Dépôt coffre / Apport / Sortie d'espèces : mouvements journalisés ;
//   - Ouvrir le tiroir : seulement sur le poste « comptoir », motif obligatoire ;
//   - Fermer la caisse : comptage par coupure → aperçu de l'écart → commentaire
//     si l'écart dépasse 5.– → rapport figé (ticket Z) et réouverture immédiate
//     avec le fond reporté (1 200.–), le surplus part au coffre.
// N'importe quel vendeur peut tout faire ici ; l'administrateur a en plus le
// rapport provisoire, le journal et le réglage du poste.
//
// Bon à signer (comme avec CashFlow) : chaque dépôt coffre, sortie ou apport
// imprime un bon avec les signatures (remis par / reçu par, bénéficiaire…).
// Tiroir : la caisse ne pilote pas le tiroir directement. Sur le poste comptoir,
// chaque mouvement imprime un petit bon sur l'imprimante des tickets, dont le
// pilote ouvre le tiroir à chaque impression (réglage du pilote Star). Depuis un
// autre poste, rien ne s'imprime sur le comptoir : le tiroir ne s'ouvre jamais à
// distance.

import { useEffect, useState } from "react";
import { chfVersCts, ctsVersChf } from "@/lib/caisse";
import {
  CLE_NOM_POSTE,
  CLE_POSTE_COMPTOIR,
  ECART_COMMENTAIRE_CTS,
  FOND_CAISSE_CTS,
  LIBELLE_MOUVEMENT,
  dateHeureZurich,
  estPosteComptoir,
  nomPoste,
  totalComptage,
  type Comptage as ComptageT,
  type MouvementType,
} from "@/lib/caisse-tiroir";
import Comptage from "./Comptage";
import RelaisPoste from "./RelaisPoste";
import { appelRelais, relaisActif } from "@/lib/terminal-relais";
import { useChampSansMemoire } from "./champ";

export type SessionCaisseOuverte = { id: number; ouverte_at: string; ouverte_par_prenom: string | null; fond_cts: number };
export type SessionCaisseFermee = { id: number; fermee_at: string; fermee_par_prenom: string | null };

type Props = {
  vendeur: { prenom: string; admin: boolean };
  ouverte: SessionCaisseOuverte;
  derniereFermee: SessionCaisseFermee | null;
  serieTest: boolean;
  onFermer: () => void;
  onRecharger: () => Promise<void>;
  onVerrouille: () => void;
  onInfo: (texte: string) => void;
};

type Vue = "menu" | "controle" | "depot_coffre" | "apport" | "sortie" | "tiroir" | "fermer";
type Ecart = { compte_cts: number; attendu_cts: number; ecart_cts: number };

const MOTIFS_TIROIR = ["Faire de la monnaie", "Comptage", "Erreur de rendu", "Autre"];

/**
 * URL du bon de caisse. Sur le poste comptoir, il s'imprime tout seul (le pilote
 * de l'imprimante ouvre le tiroir) ; ailleurs, il s'ouvre sans s'imprimer.
 */
function urlBon(args: {
  type: MouvementType; vendeur: string; montantCts: number; motif: string; serieTest: boolean;
  id?: unknown; session?: unknown; poste: string; auto: boolean;
}) {
  const q = new URLSearchParams({
    type: args.type, vendeur: args.vendeur, montant: String(args.montantCts), motif: args.motif, poste: args.poste,
  });
  if (args.id) q.set("id", String(args.id));
  if (args.session) q.set("session", String(args.session));
  if (args.auto) q.set("auto", "1");
  if (args.serieTest) q.set("test", "1");
  return `/caisse/bon?${q.toString()}`;
}

export default function GestionCaisse({ vendeur, ouverte, derniereFermee, serieTest, onFermer, onRecharger, onVerrouille, onInfo }: Props) {
  const [vue, setVue] = useState<Vue>("menu");
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState("");
  const [comptage, setComptage] = useState<ComptageT>({});
  const [resultat, setResultat] = useState<Ecart | null>(null);
  const [apercu, setApercu] = useState<Ecart | null>(null);
  const [commentaire, setCommentaire] = useState("");
  const [montant, setMontant] = useState("");
  const [motif, setMotif] = useState("");
  const [comptoir, setComptoir] = useState(false);
  const [poste, setPoste] = useState("Poste");
  const champMontant = useChampSansMemoire();
  const champMotif = useChampSansMemoire();
  const champComment = useChampSansMemoire();
  const champPoste = useChampSansMemoire();

  useEffect(() => {
    setComptoir(estPosteComptoir());
    setPoste(nomPoste());
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || envoi) return;
      if (vue === "menu") onFermer();
      else aller("menu");
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vue, envoi, onFermer]);

  function aller(v: Vue) {
    setVue(v);
    setErreur("");
    setComptage({});
    setResultat(null);
    setApercu(null);
    setCommentaire("");
    setMontant("");
    setMotif("");
  }

  async function appel(corps: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    setEnvoi(true);
    setErreur("");
    try {
      const res = await fetch("/api/caisse/session-caisse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
      const json = (await res.json().catch(() => ({ error: `Réponse inattendue (HTTP ${res.status})` }))) as Record<string, unknown>;
      if (res.status === 401) {
        onVerrouille();
        return null;
      }
      if (!res.ok) {
        setErreur(String(json.error || `Erreur (HTTP ${res.status})`));
        if (json.code === "CAISSE_NON_OUVERTE") void onRecharger();
        return null;
      }
      return json;
    } catch (e) {
      setErreur(`Connexion impossible : ${(e as Error).message}`);
      return null;
    } finally {
      setEnvoi(false);
    }
  }

  /** Ouvre la fenêtre d'impression DANS le geste (sinon Chrome la bloque), à remplir après la réponse. */
  function fenetreImpression(): Window | null {
    return comptoir ? window.open("about:blank", "_blank") : null;
  }

  // ── Dépôt coffre, apport, sortie ──
  async function validerMontant(type: "depot_coffre" | "apport" | "sortie") {
    const cts = chfVersCts(montant);
    if (cts === null || cts <= 0) return setErreur("Saisis un montant.");
    if (cts % 5 !== 0) return setErreur("Le montant doit être un multiple de 5 centimes.");
    if (type === "sortie" && !motif.trim()) return setErreur("Un motif est obligatoire pour une sortie.");
    // Bon à signer (comme avec CashFlow) : imprimé d'office au comptoir ; depuis
    // un autre poste, il s'ouvre pour être imprimé si besoin.
    const fenetre = window.open("about:blank", "_blank");
    const r = await appel({ action: "mouvement", type, montant_cts: cts, motif: motif.trim() || null, poste });
    if (!r) return fenetre?.close();
    const m = r.mouvement as { id?: unknown; session_id?: unknown } | undefined;
    const url = urlBon({
      type, vendeur: vendeur.prenom, montantCts: cts, motif: motif.trim(), serieTest,
      id: m?.id, session: m?.session_id, poste, auto: comptoir,
    });
    if (fenetre) fenetre.location.href = url;
    onInfo(`${LIBELLE_MOUVEMENT[type]} de CHF ${ctsVersChf(cts)} enregistré.`);
    onFermer();
  }

  // ── Tiroir ──
  async function ouvrirTiroir() {
    if (!motif.trim()) return setErreur("Choisis ou saisis un motif.");
    const fenetre = fenetreImpression();
    const r = await appel({ action: "mouvement", type: "tiroir", motif: motif.trim(), poste });
    if (!r) return fenetre?.close();
    const m = r.mouvement as { id?: unknown; session_id?: unknown } | undefined;
    if (fenetre)
      fenetre.location.href = urlBon({
        type: "tiroir", vendeur: vendeur.prenom, montantCts: 0, motif: motif.trim(), serieTest,
        id: m?.id, session: m?.session_id, poste, auto: true,
      });
    onFermer();
  }

  // ── Contrôle de caisse ──
  async function enregistrerControle() {
    if (totalComptage(comptage) === 0 && !window.confirm("Tiroir vide (0.–) : enregistrer quand même ce contrôle ?")) return;
    const r = await appel({ action: "mouvement", type: "controle", comptage, poste });
    const m = r?.mouvement as Ecart | undefined;
    if (m) setResultat({ compte_cts: Number(m.compte_cts), attendu_cts: Number(m.attendu_cts), ecart_cts: Number(m.ecart_cts) });
  }

  // ── Fermeture ──
  async function voirEcart() {
    if (totalComptage(comptage) === 0 && !window.confirm("Tiroir vide (0.–) : continuer ?")) return;
    const r = await appel({ action: "apercu", comptage });
    if (r) setApercu({ compte_cts: Number(r.compte_cts), attendu_cts: Number(r.attendu_cts), ecart_cts: Number(r.ecart_cts) });
  }

  async function fermerCaisse() {
    if (!apercu) return;
    const obligatoire = Math.abs(apercu.ecart_cts) > ECART_COMMENTAIRE_CTS;
    if (obligatoire && !commentaire.trim()) return setErreur("Écart de plus de 5.– : explique-le en commentaire.");
    if (!window.confirm("Fermer la caisse ? Le rapport sera figé et une nouvelle session s'ouvrira aussitôt.")) return;
    const fenetre = window.open("about:blank", "_blank"); // ticket Z, ouvert dans le geste
    const r = await appel({ action: "fermer", comptage, commentaire: commentaire.trim() || null });
    const f = r?.fermeture as { session_fermee: number; depot_cts: number; fond_reporte_cts: number; ecart_cts: number } | undefined;
    if (!f) return fenetre?.close();
    const url = `/caisse/rapport/${f.session_fermee}?auto=1`;
    if (fenetre) fenetre.location.href = url;
    else window.open(url, "_blank");
    await onRecharger();
    const morceaux = [`Caisse fermée (session ${f.session_fermee}).`];
    if (Number(f.depot_cts) > 0) morceaux.push(`Monte CHF ${ctsVersChf(Number(f.depot_cts))} au coffre.`);
    morceaux.push(`Nouvelle session ouverte avec un fond de CHF ${ctsVersChf(Number(f.fond_reporte_cts))}.`);
    if (Number(f.fond_reporte_cts) < FOND_CAISSE_CTS) morceaux.push("⚠ Fond incomplet : fais un apport.");
    onInfo(morceaux.join(" "));
    onFermer();
    // C2 : le tour du terminal fixe se ferme avec la caisse (poste jumelé seulement).
    // Il se rouvre tout seul au premier paiement. Jamais de clôture journalière ici.
    if (relaisActif(serieTest)) {
      appelRelais("/tour/fermer", { methode: "POST", corps: {}, delaiMs: 240000 })
        .then(() => onInfo(morceaux.join(" ") + " Tour du terminal fixe fermé."))
        .catch((e: Error) => onInfo(morceaux.join(" ") + ` ⚠ Tour du terminal non fermé : ${e.message} (🗄 Caisse → Fermer le tour).`));
    }
  }

  function reglerComptoir(v: boolean) {
    try {
      if (v) window.localStorage.setItem(CLE_POSTE_COMPTOIR, "1");
      else window.localStorage.removeItem(CLE_POSTE_COMPTOIR);
    } catch { /* ignore */ }
    setComptoir(v);
  }

  function reglerNomPoste(v: string) {
    setPoste(v);
    try { window.localStorage.setItem(CLE_NOM_POSTE, v.slice(0, 60)); } catch { /* ignore */ }
  }

  const bouton = "h-14 rounded-xl bg-[#1f2125] hover:bg-[#33373c] font-semibold text-left px-4";
  const titre: Record<Vue, string> = {
    menu: "🗄 Caisse",
    controle: "🔎 Contrôle de caisse",
    depot_coffre: "🏦 Dépôt coffre",
    apport: "➕ Apport d'espèces",
    sortie: "➖ Sortie d'espèces",
    tiroir: "🔓 Ouvrir le tiroir",
    fermer: "🔐 Fermer la caisse",
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[95vh] overflow-y-auto bg-[#2a2d31] rounded-2xl p-5 flex flex-col gap-3">
        <div className="flex items-center gap-3">
          {vue !== "menu" && (
            <button onClick={() => aller("menu")} disabled={envoi} className="px-3 py-1.5 rounded-lg bg-[#1f2125]">←</button>
          )}
          <div className="text-lg font-semibold">{titre[vue]}</div>
          {serieTest && <span className="text-xs px-2 py-0.5 rounded bg-[#E67E22] text-black font-bold">TEST</span>}
          <button onClick={onFermer} disabled={envoi} className="ml-auto px-3 py-1.5 rounded-lg bg-[#1f2125]">✕</button>
        </div>

        {vue === "menu" && (
          <>
            <div className="text-sm rounded-lg bg-[#1f2125] px-3 py-2 opacity-90">
              Session {ouverte.id} ouverte le {dateHeureZurich(ouverte.ouverte_at)}
              {ouverte.ouverte_par_prenom ? ` par ${ouverte.ouverte_par_prenom}` : ""} · fond CHF {ctsVersChf(ouverte.fond_cts)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button className={bouton} onClick={() => aller("controle")}>🔎 Contrôle de caisse<div className="text-xs font-normal opacity-60">Compter sans fermer</div></button>
              <button className={bouton} onClick={() => aller("depot_coffre")}>🏦 Dépôt coffre<div className="text-xs font-normal opacity-60">Grosses coupures montées au coffre</div></button>
              <button className={bouton} onClick={() => aller("apport")}>➕ Apport<div className="text-xs font-normal opacity-60">Monnaie ou espèces ajoutées</div></button>
              <button className={bouton} onClick={() => aller("sortie")}>➖ Sortie d&apos;espèces<div className="text-xs font-normal opacity-60">Dépense payée en cash (motif)</div></button>
              {comptoir ? (
                <button className={bouton} onClick={() => aller("tiroir")}>🔓 Ouvrir le tiroir<div className="text-xs font-normal opacity-60">Sans vente (motif, journalisé)</div></button>
              ) : (
                <div className="h-14 rounded-xl border border-dashed border-[#3a3d42] px-4 flex flex-col justify-center text-sm opacity-60">
                  🔓 Tiroir : seulement depuis le poste comptoir
                </div>
              )}
              <button className="h-14 rounded-xl bg-[#c0392b] font-semibold text-left px-4" onClick={() => aller("fermer")}>
                🔐 Fermer la caisse<div className="text-xs font-normal opacity-80">Comptage, rapport Z, fond reporté</div>
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-sm">
              {derniereFermee && (
                <a href={`/caisse/rapport/${derniereFermee.id}`} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-[#1f2125]">
                  🖨 Dernier rapport Z ({dateHeureZurich(derniereFermee.fermee_at)})
                </a>
              )}
              {vendeur.admin && (
                <>
                  <a href={`/caisse/rapport/${ouverte.id}`} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg bg-[#1f2125]">
                    📄 Rapport provisoire (X)
                  </a>
                  <a href="/caisse/journal" className="px-3 py-1.5 rounded-lg bg-[#1f2125]">📒 Journal de caisse</a>
                </>
              )}
            </div>

            <div className="text-sm rounded-lg border border-[#3a3d42] px-3 py-2 flex flex-wrap items-center gap-3">
              <span className="opacity-70">Ce poste :</span>
              {vendeur.admin ? (
                <>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={comptoir} onChange={(e) => reglerComptoir(e.target.checked)} />
                    Poste comptoir (tiroir + imprimante des tickets)
                  </label>
                  <input
                    {...champPoste}
                    value={poste}
                    onChange={(e) => reglerNomPoste(e.target.value)}
                    placeholder="Nom du poste"
                    className="h-8 w-36 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-2 outline-none"
                  />
                </>
              ) : (
                <span>{poste} — {comptoir ? "poste comptoir (tiroir)" : "pas de tiroir sur ce poste"}</span>
              )}
            </div>

            <RelaisPoste admin={vendeur.admin} serieTest={serieTest} />
          </>
        )}

        {(vue === "depot_coffre" || vue === "apport" || vue === "sortie") && (
          <>
            <div className="text-sm opacity-70">
              {vue === "depot_coffre" && "Espèces retirées du tiroir et montées au coffre (sans fermer la caisse)."}
              {vue === "apport" && "Espèces ajoutées dans le tiroir (monnaie, complément du fond…)."}
              {vue === "sortie" && "Espèces sorties du tiroir pour une dépense : le motif est obligatoire."}
              {comptoir
                ? " Un bon à signer s'imprime et le tiroir s'ouvre."
                : " Le bon à signer s'ouvre à l'écran (ce poste n'ouvre pas le tiroir)."}
            </div>
            <input
              {...champMontant}
              autoFocus
              inputMode="decimal"
              value={montant}
              onChange={(e) => setMontant(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !envoi && void validerMontant(vue)}
              placeholder="Montant CHF"
              className="h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-2xl outline-none"
            />
            <input
              {...champMotif}
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              placeholder={vue === "sortie" ? "Motif (obligatoire)" : "Motif (facultatif)"}
              maxLength={300}
              className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none"
            />
            <button onClick={() => void validerMontant(vue)} disabled={envoi} className="h-14 rounded-xl bg-[#2B8AD1] text-lg font-bold disabled:opacity-50">
              {envoi ? "Enregistrement…" : `Valider — ${LIBELLE_MOUVEMENT[vue]}`}
            </button>
          </>
        )}

        {vue === "tiroir" && (
          <>
            <div className="text-sm opacity-70">L&apos;ouverture est journalisée (vendeur, poste, heure, motif) et un bon s&apos;imprime.</div>
            <div className="flex flex-wrap gap-2">
              {MOTIFS_TIROIR.map((m) => (
                <button
                  key={m}
                  onClick={() => setMotif(m === "Autre" ? "" : m)}
                  className={`px-3 h-10 rounded-lg ${motif === m ? "bg-[#2B8AD1]" : "bg-[#1f2125]"}`}
                >
                  {m}
                </button>
              ))}
            </div>
            <input
              {...champMotif}
              value={motif}
              onChange={(e) => setMotif(e.target.value)}
              placeholder="Motif"
              maxLength={300}
              className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none"
            />
            <button onClick={() => void ouvrirTiroir()} disabled={envoi} className="h-14 rounded-xl bg-[#2B8AD1] text-lg font-bold disabled:opacity-50">
              {envoi ? "Enregistrement…" : "🔓 Ouvrir le tiroir"}
            </button>
          </>
        )}

        {vue === "controle" && (
          <>
            {!resultat ? (
              <>
                <div className="text-sm opacity-70">Compte tout le tiroir, fond compris. Rien n&apos;est fermé : l&apos;écart est seulement journalisé.</div>
                <Comptage valeur={comptage} onChange={setComptage} autoFocus />
                <button onClick={() => void enregistrerControle()} disabled={envoi} className="h-14 rounded-xl bg-[#2B8AD1] text-lg font-bold disabled:opacity-50">
                  {envoi ? "Enregistrement…" : "Enregistrer le contrôle"}
                </button>
              </>
            ) : (
              <>
                <BlocEcart e={resultat} />
                <button onClick={onFermer} className="h-12 rounded-xl bg-[#2B8AD1] font-semibold">Terminer</button>
              </>
            )}
          </>
        )}

        {vue === "fermer" && (
          <>
            {!apercu ? (
              <>
                <div className="text-sm opacity-70">
                  Compte tout le tiroir, fond compris. Le fond de CHF {ctsVersChf(FOND_CAISSE_CTS)} reste dans le tiroir ; le reste part au coffre.
                </div>
                <Comptage valeur={comptage} onChange={setComptage} autoFocus />
                <button onClick={() => void voirEcart()} disabled={envoi} className="h-14 rounded-xl bg-[#2B8AD1] text-lg font-bold disabled:opacity-50">
                  {envoi ? "Calcul…" : "Suivant : voir l'écart"}
                </button>
              </>
            ) : (
              <>
                <BlocEcart e={apercu} />
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div className="rounded-lg bg-[#1f2125] px-3 py-2">
                    <div className="opacity-70">À monter au coffre</div>
                    <div className="text-xl font-bold">CHF {ctsVersChf(Math.max(apercu.compte_cts - FOND_CAISSE_CTS, 0))}</div>
                  </div>
                  <div className="rounded-lg bg-[#1f2125] px-3 py-2">
                    <div className="opacity-70">Fond reporté (reste dans le tiroir)</div>
                    <div className="text-xl font-bold">CHF {ctsVersChf(Math.min(apercu.compte_cts, FOND_CAISSE_CTS))}</div>
                  </div>
                </div>
                <textarea
                  {...champComment}
                  value={commentaire}
                  onChange={(e) => setCommentaire(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder={Math.abs(apercu.ecart_cts) > ECART_COMMENTAIRE_CTS ? "Commentaire OBLIGATOIRE (écart > 5.–)" : "Commentaire (facultatif)"}
                  className="rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 py-2 outline-none"
                />
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => setApercu(null)} disabled={envoi} className="h-12 rounded-xl bg-[#1f2125]">← Corriger le comptage</button>
                  <button onClick={() => void fermerCaisse()} disabled={envoi} className="h-12 rounded-xl bg-[#c0392b] font-bold disabled:opacity-50">
                    {envoi ? "Fermeture…" : "🔐 Fermer et imprimer le rapport"}
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {erreur && <div className="text-sm text-[#ff8a8a]">⚠ {erreur}</div>}
      </div>
    </div>
  );
}

function BlocEcart({ e }: { e: Ecart }) {
  const couleur = e.ecart_cts === 0 ? "text-[#7fd18b]" : Math.abs(e.ecart_cts) > ECART_COMMENTAIRE_CTS ? "text-[#ff6b6b]" : "text-[#f4c27a]";
  return (
    <div className="grid grid-cols-3 gap-2 text-center">
      <div className="rounded-lg bg-[#1f2125] px-3 py-2">
        <div className="text-sm opacity-70">Compté</div>
        <div className="text-xl font-bold">{ctsVersChf(e.compte_cts)}</div>
      </div>
      <div className="rounded-lg bg-[#1f2125] px-3 py-2">
        <div className="text-sm opacity-70">Attendu</div>
        <div className="text-xl font-bold">{ctsVersChf(e.attendu_cts)}</div>
      </div>
      <div className="rounded-lg bg-[#1f2125] px-3 py-2">
        <div className="text-sm opacity-70">Écart</div>
        <div className={`text-xl font-bold ${couleur}`}>
          {e.ecart_cts > 0 ? "+" : ""}
          {ctsVersChf(e.ecart_cts)}
        </div>
      </div>
    </div>
  );
}
