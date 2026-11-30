"use client";

// Panier de la caisse : client en haut, lignes, totaux, actions.
// Un clic sur une ligne ouvre son éditeur : quantité, rabais de ligne (% ou CHF),
// « ↩ Retour » (la ligne passe en négatif, en rouge), confirmations, retrait.

import { useEffect, useState } from "react";
import {
  alertesLigne,
  basculerRetour,
  blocagesEncaissement,
  chfVersCts,
  ctsVersChf,
  estPaiementFiche,
  rabaisDepuisChf,
  rabaisDepuisPct,
  totalLigne,
  type LigneCaisse,
  type RabaisPanier,
  type TotauxCaisse,
} from "@/lib/caisse";
import { arrondirMultiple, nouvelleCle, pasVente, recalculerLigne, type ClientPanier, type Panier } from "./panier";
import ClientRecherche from "./ClientRecherche";

type Props = {
  panier: Panier;
  totaux: TotauxCaisse;
  surbrillance: string | null;
  avis?: Record<string, string>; // avertissements par ligne (ex. prix changé depuis la mise en attente)
  onChange: (p: Panier) => void;
  onPayer: () => void;
  onAttente: () => void;
  onVider: () => void;
  onListe: () => void;   // créer une liste d'achat avec ce panier
  onDetail: (productId: string, varianteId?: string | null) => void; // panneau détail article
  onVaBienAvec: (productId: string, titre: string) => void;          // « ✨ Va bien avec » (fenêtre à la demande)
};

export default function PanierVue({ panier, totaux, surbrillance, avis, onChange, onPayer, onAttente, onVider, onListe, onDetail, onVaBienAvec }: Props) {
  const [edition, setEdition] = useState<string | null>(null);
  const [rabaisOuvert, setRabaisOuvert] = useState(false);
  const [volee, setVolee] = useState(false);
  const [frais, setFrais] = useState(false);
  const [noteOuverte, setNoteOuverte] = useState(false);
  const blocages = blocagesEncaissement(panier.lignes);
  const ligneEditee = panier.lignes.find((l) => l.cle === edition) ?? null;
  // Paiement fiche : une seule ligne, sans rabais, sans article ajouté (migration 038).
  const fiche = estPaiementFiche(panier.lignes);

  function majLigne(l: LigneCaisse) {
    onChange({ ...panier, lignes: panier.lignes.map((x) => (x.cle === l.cle ? l : x)) });
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#2a2d31] rounded-2xl p-3 gap-2">
      {fiche ? (
        <div className="rounded-lg bg-[#1f2125] px-3 py-2">
          👤 <span className="font-semibold">{panier.lignes[0]?.commande_client || "Client de la commande"}</span>
          <span className="text-sm opacity-60"> — client de la commande (imprimé sur le ticket)</span>
        </div>
      ) : (
        <ClientChoix client={panier.client} onChange={(c) => onChange({ ...panier, client: c })} />
      )}
      <button
        onClick={() => setNoteOuverte(true)}
        className="text-left text-sm rounded-lg bg-[#1f2125] hover:bg-[#33373c] px-3 py-2 truncate"
      >
        📝 {panier.note ? <span>{panier.note}</span> : <span className="opacity-60">Ajouter une note au ticket</span>}
      </button>

      {panier.annulation_de && (
        <div className="text-sm rounded-lg bg-[#4a1f1f] px-3 py-1.5">
          ↩ Retour / annulation du ticket <span className="font-semibold">{panier.annulation_de.numero}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
        {panier.lignes.length === 0 && <div className="opacity-60 text-center mt-8">Panier vide — scanne ou cherche un article.</div>}
        {panier.lignes.map((l) => {
          if (l.type === "fiche") return <LigneFiche key={l.cle} ligne={l} />;
          const retour = l.qty < 0;
          const alertes = alertesLigne(l);
          const aConfirmer =
            (alertes.includes("prix_zero") && !l.prix_zero_confirme) ||
            (alertes.includes("hors_stock_deny") && !l.hors_stock_confirme) ||
            alertes.includes("motif_manquant");
          // « ✨ Va bien avec » : un petit bouton sur la ligne, la liste s'ouvre
          // dans une fenêtre (rien ne s'ajoute au panier sans le vendeur).
          const vaAvec = l.type === "shopify" && l.product_id && !retour ? (l.product_id as string) : null;
          return (
            <div key={l.cle} className="relative">
            <button
              onClick={() => setEdition(l.cle)}
              className={`w-full text-left rounded-lg px-2 py-1.5 border grid grid-cols-[3rem_2.25rem_1fr_auto] gap-x-1.5 items-start ${
                surbrillance === l.cle ? "border-[#2B8AD1]" : aConfirmer ? "border-[#E67E22]" : "border-transparent"
              } ${retour ? "bg-[#3a1d1d]" : "bg-[#1f2125]"} hover:brightness-125`}
            >
              {/* Image de la variante (ou du produit) : repère visuel pour le vendeur. Une ligne
                  sans image (à la volée, retour rappelé) garde une case vide : colonnes alignées. */}
              <span className={`w-12 h-12 rounded-md overflow-hidden flex items-center justify-center ${l.image ? "bg-white" : "bg-[#2a2d31]"}`}>
                {l.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={vignette(l.image)} alt="" loading="lazy" className="w-full h-full object-contain" />
                ) : (
                  <span className="text-xl opacity-40">{l.type === "libre" ? "✎" : "📦"}</span>
                )}
              </span>
              {/* Colonne quantité : réservée, alignée à droite, rien d'autre n'y descend. */}
              <span className={`text-right font-bold text-lg leading-6 tabular-nums ${retour ? "text-[#ff6b6b]" : ""}`}>
                {l.qty}×
              </span>
              <span className="min-w-0">
                <span className={`block font-semibold leading-6 ${retour ? "text-[#ff6b6b]" : ""}`}>
                  {l.titre}
                  {l.variante_titre && <span className="font-normal opacity-80"> / {l.variante_titre}</span>}
                </span>
                <span className="block text-xs opacity-70">
                  {l.sku ?? (l.type === "libre" ? "article à la volée" : "")} · {ctsVersChf(l.prix_unitaire_cts)} / pce
                  {(() => {
                    const r = detailRemise(l);
                    const morceaux: string[] = [];
                    if (r.soldePct) morceaux.push(`soldé −${r.soldePct} %`);
                    if (l.rabais_ligne_cts !== 0) morceaux.push(`rabais ${l.rabais_ligne_pct ? `${l.rabais_ligne_pct} %` : ctsVersChf(Math.abs(l.rabais_ligne_cts))}`);
                    if (r.soldePct && l.rabais_ligne_cts !== 0) morceaux.push(`remise totale −${r.totalPct} %`);
                    return morceaux.length ? ` · ${morceaux.join(" · ")}` : "";
                  })()}
                  {l.order_unit ? ` · par ${l.order_unit}` : ""}
                  {retour && (l.origine_numero ? ` · retour de ${l.origine_numero}` : " · retour sans ticket")}
                </span>
                {l.commentaire && <span className="block text-xs italic opacity-80">« {l.commentaire} »</span>}
                {(alertes.includes("hors_stock_continue") || alertes.includes("hors_stock_deny") || aConfirmer) && (
                  <span className="block text-xs">
                    {alertes.includes("hors_stock_continue") && <span className="text-[#f4c27a]">sur commande </span>}
                    {alertes.includes("hors_stock_deny") && <span className="text-[#ff8a8a]">rupture </span>}
                    {aConfirmer && <span className="text-[#f4c27a]">· à confirmer</span>}
                  </span>
                )}
                {avis?.[l.cle] && <span className="block text-xs text-[#f4c27a]">⚠ {avis[l.cle]}</span>}
              </span>
              <span className={`text-right font-semibold leading-6 tabular-nums whitespace-nowrap ${retour ? "text-[#ff6b6b]" : ""}`}>
                <span className="text-xs font-normal opacity-60 mr-1">CHF</span>{ctsVersChf(totalLigne(l))}
              </span>
            </button>
            {vaAvec && (
              <button
                onClick={() => onVaBienAvec(vaAvec, l.titre)}
                title="Articles qui vont bien avec celui-ci"
                className="absolute right-2 bottom-1.5 text-xs px-2 py-0.5 rounded-md bg-[#2a2d31] hover:bg-[#33373c] opacity-80"
              >
                ✨ Va avec
              </button>
            )}
            </div>
          );
        })}
      </div>

      {!fiche && (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => setFrais(true)} className="text-sm rounded-lg bg-[#1f2125] hover:bg-[#33373c] py-2">
            🛠 Frais de service
          </button>
          <button onClick={() => setVolee(true)} className="text-sm rounded-lg bg-[#1f2125] hover:bg-[#33373c] py-2">
            ✎ Article à la volée
          </button>
        </div>
      )}

      <div className="border-t border-[#3a3d42] pt-2 text-sm flex flex-col gap-0.5">
        <Ligne libelle={fiche ? "Paiement sur commande" : `Sous-total (${totaux.nb_articles} art.)`} valeur={ctsVersChf(totaux.sous_total_cts)} />
        {!fiche && <button onClick={() => setRabaisOuvert(true)} className="flex justify-between hover:underline text-left">
          <span>
            Rabais panier
            {totaux.rabais_panier_pct ? ` (${totaux.rabais_panier_pct} %)` : ""}
            <span className="opacity-60"> — modifier</span>
          </span>
          <span>{totaux.rabais_panier_cts ? ctsVersChf(-totaux.rabais_panier_cts) : "—"}</span>
        </button>}
        {totaux.arrondi_cts !== 0 && <Ligne libelle="Arrondi 5 ct" valeur={ctsVersChf(totaux.arrondi_cts)} />}
        <div className={`flex justify-between text-2xl font-bold mt-1 ${totaux.total_cts < 0 ? "text-[#ff6b6b]" : ""}`}>
          <span>{totaux.total_cts < 0 ? "À rembourser" : "Total CHF"}</span>
          <span>{ctsVersChf(totaux.total_cts)}</span>
        </div>
        <Ligne libelle="dont TVA 8,1 %" valeur={ctsVersChf(totaux.tva_cts)} faible />
      </div>

      {blocages.length > 0 && panier.lignes.length > 0 && (
        <div className="text-xs text-[#f4c27a]">{blocages[0]}{blocages.length > 1 ? ` (+${blocages.length - 1})` : ""}</div>
      )}

      <div className="grid grid-cols-[3rem_1fr_1fr_1.6fr] gap-2">
        <button onClick={onVider} disabled={!panier.lignes.length} title="Vider le panier" className="h-12 rounded-xl bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-40">
          🗑
        </button>
        <button onClick={onAttente} disabled={!panier.lignes.length} className="h-12 rounded-xl bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-40 text-sm">
          ⏸ Attente
        </button>
        <button
          onClick={onListe}
          disabled={fiche || !panier.lignes.some((l) => l.qty > 0)}
          title="Créer une liste d'achat avec ce panier (utilisable dans le formulaire d'offre)"
          className="h-12 rounded-xl bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-40 text-sm"
        >
          💾 Créer liste d&apos;achat
        </button>
        <button
          onClick={onPayer}
          disabled={blocages.length > 0}
          className={`h-12 rounded-xl font-bold text-lg disabled:opacity-40 ${totaux.total_cts < 0 ? "bg-[#c0392b]" : "bg-[#2C7E3F]"}`}
        >
          {totaux.total_cts < 0 ? "REMBOURSER" : "PAYER"}
        </button>
      </div>

      {ligneEditee && (
        <EditeurLigne
          ligne={ligneEditee}
          onChange={majLigne}
          onSupprimer={() => {
            onChange({ ...panier, lignes: panier.lignes.filter((x) => x.cle !== ligneEditee.cle) });
            setEdition(null);
          }}
          onFermer={() => setEdition(null)}
          onDetail={ligneEditee.type === "shopify" && ligneEditee.product_id ? () => { const l = ligneEditee; setEdition(null); onDetail(l.product_id as string, l.shopify_variant_id); } : null}
        />
      )}
      {rabaisOuvert && (
        <RabaisPanierModal
          rabais={panier.rabais}
          onValider={(r) => { onChange({ ...panier, rabais: r }); setRabaisOuvert(false); }}
          onFermer={() => setRabaisOuvert(false)}
        />
      )}
      {noteOuverte && (
        <NoteTicket
          note={panier.note}
          onValider={(n) => { onChange({ ...panier, note: n }); setNoteOuverte(false); }}
          onFermer={() => setNoteOuverte(false)}
        />
      )}
      {frais && (
        <FraisService
          onAjouter={(l) => { onChange({ ...panier, lignes: [...panier.lignes, l] }); setFrais(false); }}
          onFermer={() => setFrais(false)}
        />
      )}
      {volee && (
        <ArticleVolee
          onAjouter={(l) => { onChange({ ...panier, lignes: [...panier.lignes, l] }); setVolee(false); }}
          onFermer={() => setVolee(false)}
        />
      )}
    </div>
  );
}

// Ligne « paiement fiche » : ni éditeur, ni rabais, ni retour (annulation depuis
// « Derniers tickets »). Pour changer le montant : vider le panier et recommencer.
/** Vignette légère depuis le CDN Shopify (≈ 2 × 56 px) ; toute autre adresse est gardée telle quelle. */
function vignette(url: string): string {
  if (!/^https:\/\/cdn\.shopify\.com\//.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + "width=120";
}

function LigneFiche({ ligne: l }: { ligne: LigneCaisse }) {
  const retour = l.qty < 0;
  return (
    <div className={`rounded-lg px-3 py-3 border ${retour ? "bg-[#3a1d1d] border-[#6d2828]" : "bg-[#17324a] border-[#2B8AD1]"}`}>
      <div className="flex justify-between gap-2 items-start">
        <div className="min-w-0">
          <div className={`font-semibold ${retour ? "text-[#ff6b6b]" : ""}`}>💳 {l.titre}</div>
          <div className="text-xs opacity-80">
            {l.tranche === "solde" ? "Paiement fiche (solde)" : "Acompte fiche"} · commande {l.commande_numero}
            {retour && l.origine_numero ? ` · annulation de ${l.origine_numero}` : ""}
          </div>
        </div>
        <div className={`text-xl font-bold tabular-nums whitespace-nowrap ${retour ? "text-[#ff6b6b]" : ""}`}>{ctsVersChf(totalLigne(l))}</div>
      </div>
      <div className="text-xs opacity-60 mt-1">Seul sur son ticket · sans rabais. Pour changer le montant : 🗑 puis 💳 Paiement fiche.</div>
    </div>
  );
}

function Ligne({ libelle, valeur, faible }: { libelle: string; valeur: string; faible?: boolean }) {
  return (
    <div className={`flex justify-between ${faible ? "opacity-60 text-xs" : ""}`}>
      <span>{libelle}</span>
      <span>{valeur}</span>
    </div>
  );
}

// ── Fenêtre modale commune ───────────────────────────────────────────────────
function Modale({ titre, onFermer, children }: { titre: string; onFermer: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onFermer]);
  return (
    <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-4" onClick={onFermer}>
      <div className="w-full max-w-md bg-[#2a2d31] text-white rounded-2xl p-4 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center">
          <div className="text-lg font-semibold">{titre}</div>
          <button onClick={onFermer} className="text-xl px-2">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const champClasse = "h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]";

// ── Éditeur de ligne ─────────────────────────────────────────────────────────
// Fiche de la ligne ouverte depuis le panier, en zones : en-tête (article et
// MONTANT DE LA LIGNE en haut à droite), Prix (unitaire, prix barré, rabais),
// Stock (quantité, politique, multiple), Quantité, Commentaire. Le retour est
// une action rare : un lien discret en bas.
// Garde-fou 0.– : un rabais qui ramène la ligne à 0.– (100 %) n'est appliqué
// qu'après confirmation explicite « article offert ».
// ── Remise cumulée : prix soldé (compare_at Shopify) + rabais de ligne ───────
// Le vendeur doit voir ce que le client économise EN TOUT par rapport au prix
// normal, pas seulement le rabais qu'il vient d'ajouter.
function pct1(part: number, base: number): number {
  return base > 0 ? Math.round((part / base) * 1000) / 10 : 0;
}

function detailRemise(l: LigneCaisse) {
  const q = Math.abs(l.qty);
  const solde = Boolean(l.compare_at_cts && l.compare_at_cts > l.prix_unitaire_cts);
  const normalCts = solde ? q * (l.compare_at_cts as number) : q * l.prix_unitaire_cts;
  const soldeCts = solde ? q * ((l.compare_at_cts as number) - l.prix_unitaire_cts) : 0;
  const rabaisCts = Math.abs(l.rabais_ligne_cts);
  const totalCts = soldeCts + rabaisCts;
  return {
    solde,
    normalCts,
    soldeCts,
    soldePct: solde ? pct1((l.compare_at_cts as number) - l.prix_unitaire_cts, l.compare_at_cts as number) : 0,
    rabaisCts,
    totalCts,
    totalPct: pct1(totalCts, normalCts),
  };
}

function DetailRemise({ ligne: l }: { ligne: LigneCaisse }) {
  const r = detailRemise(l);
  if (!r.solde && r.rabaisCts === 0) return null;
  const q = Math.abs(l.qty);
  return (
    <div className="text-sm flex flex-col gap-0.5 tabular-nums">
      {r.solde && (
        <>
          <div className="flex justify-between opacity-70">
            <span>Prix normal {q} × {ctsVersChf(l.compare_at_cts as number)}</span>
            <span>{ctsVersChf(r.normalCts)}</span>
          </div>
          <div className="flex justify-between text-[#ff8a8a]">
            <span>Soldé −{r.soldePct} %</span>
            <span>−{ctsVersChf(r.soldeCts)}</span>
          </div>
        </>
      )}
      {r.rabaisCts > 0 && (
        <div className="flex justify-between opacity-90">
          <span>Rabais{l.rabais_ligne_pct ? ` ${l.rabais_ligne_pct} %` : ""}{r.solde ? " (sur le prix soldé)" : ""}</span>
          <span>−{ctsVersChf(r.rabaisCts)}</span>
        </div>
      )}
      {r.solde && r.rabaisCts > 0 && (
        <div className="flex justify-between font-semibold border-t border-[#3a3d42] pt-0.5 text-[#f4c27a]">
          <span>Remise totale −{r.totalPct} %</span>
          <span>−{ctsVersChf(r.totalCts)}</span>
        </div>
      )}
    </div>
  );
}

function EditeurLigne({
  ligne,
  onChange,
  onSupprimer,
  onFermer,
  onDetail,
}: {
  ligne: LigneCaisse;
  onChange: (l: LigneCaisse) => void;
  onSupprimer: () => void;
  onFermer: () => void;
  onDetail: (() => void) | null;
}) {
  const [modeRabais, setModeRabais] = useState<"pct" | "chf">(ligne.rabais_ligne_pct ? "pct" : "chf");
  const [saisieRabais, setSaisieRabais] = useState(
    ligne.rabais_ligne_pct ? String(ligne.rabais_ligne_pct) : ligne.rabais_ligne_cts ? ctsVersChf(Math.abs(ligne.rabais_ligne_cts)).replace(/'/g, "") : ""
  );
  const [aConfirmerZero, setAConfirmerZero] = useState<LigneCaisse | null>(null);
  const retour = ligne.qty < 0;
  const deTicket = Boolean(ligne.origine_vente_id);
  const qteMax = deTicket ? (ligne.origine_qty ?? 0) - (ligne.origine_deja_qty ?? 0) : 999;
  const alertes = alertesLigne(ligne);
  const total = totalLigne(ligne);
  const solde = Boolean(ligne.compare_at_cts && ligne.compare_at_cts > ligne.prix_unitaire_cts);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onFermer]);

  // Vente par multiple (tag orderunitN) : une ligne VENDUE avance par pas de N
  // et reste un multiple de N. Les retours, eux, se rendent à la pièce.
  const pas = !retour ? pasVente(ligne.order_unit) : 1;
  function changerQte(delta: number) {
    let abs = Math.min(Math.max(pas, Math.abs(ligne.qty) + delta * pas), qteMax);
    if (!retour) abs = arrondirMultiple(abs, ligne.order_unit);
    onChange(recalculerLigne({ ...ligne, qty: retour ? -abs : abs }));
  }

  function proposer(l: LigneCaisse) {
    // Ligne vendue ramenée à 0.– : on demande AVANT d'appliquer.
    if (l.qty > 0 && totalLigne(l) === 0 && !l.prix_zero_confirme) setAConfirmerZero(l);
    else onChange(l);
  }

  function appliquerRabais() {
    if (!saisieRabais.trim()) return onChange({ ...ligne, rabais_ligne_cts: 0, rabais_ligne_pct: null, prix_zero_confirme: false });
    if (modeRabais === "pct") {
      const pct = parseFloat(saisieRabais.replace(",", "."));
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return;
      proposer({ ...ligne, rabais_ligne_pct: pct, rabais_ligne_cts: rabaisDepuisPct(ligne.qty, ligne.prix_unitaire_cts, pct) });
    } else {
      const cts = chfVersCts(saisieRabais);
      if (cts === null) return;
      proposer({ ...ligne, rabais_ligne_pct: null, rabais_ligne_cts: rabaisDepuisChf(ligne.qty, ligne.prix_unitaire_cts, cts) });
    }
  }

  const stockConnu = typeof ligne.stock_au_moment === "number";
  const enStock = stockConnu && (ligne.stock_au_moment as number) >= Math.abs(ligne.qty);

  return (
    <div className="fixed inset-0 z-40 bg-black/60 flex items-center justify-center p-4" onClick={onFermer}>
      <div className="w-full max-w-2xl bg-[#2a2d31] text-white rounded-2xl p-4 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        {/* En-tête : l'article à gauche, le montant de la ligne en haut à droite */}
        <div className="flex justify-between items-start gap-4">
          <div className="min-w-0">
            <div className="text-lg font-semibold leading-tight">{ligne.titre}</div>
            {ligne.variante_titre && <div className="text-[#7fb8e6]">{ligne.variante_titre}</div>}
            <div className="text-xs opacity-60">
              {ligne.sku ?? "article à la volée"}
              {retour && (ligne.origine_numero ? ` · retour de ${ligne.origine_numero}` : " · retour sans ticket")}
            </div>
            {(onDetail || ligne.url_fiche) && (
              <div className="flex gap-2 mt-1.5 text-sm">
                {onDetail && (
                  <button onClick={onDetail} className="px-2.5 py-1 rounded-lg bg-[#1f2125] hover:bg-[#33373c]">📦 Variantes · ✨ recommandés</button>
                )}
                {ligne.url_fiche && (
                  <a href={ligne.url_fiche} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-lg bg-[#1f2125] hover:bg-[#33373c]">↗ jardin-confort.ch</a>
                )}
              </div>
            )}
          </div>
          <div className="text-right shrink-0">
            <div className={`text-3xl font-bold tabular-nums ${retour ? "text-[#ff6b6b]" : ""}`}>
              <span className="text-lg font-semibold opacity-70 mr-1.5">CHF</span>{ctsVersChf(total)}
            </div>
            <div className="text-xs opacity-70 tabular-nums">
              {ligne.qty} × {ctsVersChf(ligne.prix_unitaire_cts)}
              {ligne.rabais_ligne_cts !== 0 && ` − ${ctsVersChf(Math.abs(ligne.rabais_ligne_cts))}`}
            </div>
          </div>
          <button onClick={onFermer} className="text-xl px-1 -mt-1">✕</button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {/* Zone PRIX */}
          <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-2">
            <div className="text-xs uppercase tracking-wide opacity-60">Prix</div>
            {ligne.type === "libre" && !deTicket ? (
              <PrixVolee ligne={ligne} onChange={(l) => proposer(recalculerLigne(l))} />
            ) : (
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-semibold tabular-nums">{ctsVersChf(ligne.prix_unitaire_cts)}</span>
              <span className="text-sm opacity-70">/ pce</span>
              {solde && (
                <>
                  <span className="text-sm line-through opacity-50 tabular-nums">{ctsVersChf(ligne.compare_at_cts as number)}</span>
                  <span className="text-xs font-semibold text-[#ff8a8a]">Soldé</span>
                </>
              )}
            </div>
            )}
            {!deTicket ? (
              <>
                <div className="flex items-center gap-2">
                  <div className="flex rounded-lg overflow-hidden shrink-0">
                    {(["pct", "chf"] as const).map((m) => (
                      <button key={m} onClick={() => setModeRabais(m)} className={`px-3 h-10 ${modeRabais === m ? "bg-[#2B8AD1]" : "bg-[#2a2d31]"}`}>
                        {m === "pct" ? "%" : "CHF"}
                      </button>
                    ))}
                  </div>
                  <input
                    value={saisieRabais}
                    onChange={(e) => setSaisieRabais(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && appliquerRabais()}
                    inputMode="decimal"
                    placeholder={modeRabais === "pct" ? "rabais %" : "rabais CHF"}
                    name="f-caisse-rabais-ligne"
                    autoComplete="new-password"
                    data-form-type="other"
                    className="h-10 w-full min-w-0 rounded-lg bg-[#2a2d31] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]"
                  />
                  <button onClick={appliquerRabais} className="h-10 px-3 rounded-lg bg-[#2B8AD1] shrink-0">OK</button>
                </div>
                <DetailRemise ligne={ligne} />
              </>
            ) : (
              <div className="text-sm opacity-80">Remboursé au prix payé sur le ticket d&apos;origine.</div>
            )}
          </div>

          {/* Zone STOCK */}
          <div className="rounded-xl bg-[#1f2125] p-3 flex flex-col gap-1">
            <div className="text-xs uppercase tracking-wide opacity-60">Stock</div>
            {ligne.type === "libre" ? (
              <div className="opacity-70">Article à la volée — hors stock Shopify</div>
            ) : retour ? (
              <div className="opacity-80">Retour : ira dans « Stock à remettre » (jamais remis automatiquement dans Shopify).</div>
            ) : (
              <>
                <div className="flex items-baseline gap-2">
                  <span className={`text-xl font-semibold tabular-nums ${!stockConnu ? "opacity-60" : enStock ? "text-[#7fd18b]" : ligne.inventory_policy === "DENY" ? "text-[#ff8a8a]" : "text-[#f4c27a]"}`}>
                    {stockConnu ? ligne.stock_au_moment : "?"}
                  </span>
                  <span className="text-sm opacity-70">en stock</span>
                </div>
                <div className="text-sm opacity-80">
                  {!stockConnu
                    ? "Stock inconnu"
                    : enStock
                    ? "Disponible"
                    : ligne.inventory_policy === "DENY"
                    ? "🔴 Rupture — non réassortable"
                    : "Sur commande — réassortable"}
                </div>
                {pas > 1 && <div className="text-sm text-[#7fb8e6]">Se vend par multiple de {pas} pièces (même couleur).</div>}
              </>
            )}
          </div>
        </div>

        {/* Zone QUANTITÉ */}
        <div className="flex items-center gap-3 rounded-xl bg-[#1f2125] p-3">
          <span className="text-xs uppercase tracking-wide opacity-60 w-20">Quantité</span>
          <button onClick={() => changerQte(-1)} className="w-14 h-12 rounded-xl bg-[#2a2d31] text-2xl">−</button>
          <span className={`text-3xl font-bold w-16 text-center tabular-nums ${retour ? "text-[#ff6b6b]" : ""}`}>{ligne.qty}</span>
          <button onClick={() => changerQte(1)} className="w-14 h-12 rounded-xl bg-[#2a2d31] text-2xl">+</button>
          {pas > 1 && <span className="text-sm opacity-70">par {pas}</span>}
          {deTicket && <span className="text-sm opacity-70">max {qteMax}</span>}
        </div>

        {/* Commentaire */}
        <input
          value={ligne.commentaire ?? ""}
          maxLength={300}
          onChange={(e) => onChange({ ...ligne, commentaire: e.target.value })}
          placeholder="Commentaire imprimé sous l'article (ex. coloris à confirmer, livré avec housse…)"
          name="f-caisse-commentaire-ligne"
          autoComplete="new-password"
          data-form-type="other"
          className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]"
        />

        {retour && !deTicket && (
          <input
            value={ligne.motif_retour ?? ""}
            onChange={(e) => onChange({ ...ligne, motif_retour: e.target.value })}
            placeholder="Motif du retour sans ticket (obligatoire) — ex. défaut, échange de couleur…"
            name="f-caisse-motif-retour"
            autoComplete="new-password"
            data-form-type="other"
            className={`h-11 rounded-lg bg-[#1f2125] border px-3 outline-none ${(ligne.motif_retour ?? "").trim().length < 3 ? "border-[#E67E22]" : "border-[#3a3d42]"}`}
          />
        )}

        {/* Confirmation « article offert » demandée AVANT d'appliquer un rabais de 100 % */}
        {aConfirmerZero && (
          <div className="rounded-xl border-2 border-[#E67E22] bg-[#3a2f12] p-3 flex flex-col gap-2">
            <div className="font-semibold text-[#f4c27a]">⚠ Cette ligne passe à 0.– (rabais de 100 %)</div>
            <div className="text-sm">L&apos;article sera offert au client. Confirmes-tu ?</div>
            <div className="flex gap-2">
              <button onClick={() => setAConfirmerZero(null)} className="h-11 px-4 rounded-lg bg-[#1f2125]">Non, annuler le rabais</button>
              <button
                onClick={() => { onChange({ ...aConfirmerZero, prix_zero_confirme: true }); setAConfirmerZero(null); }}
                className="h-11 px-4 rounded-lg bg-[#E67E22] text-black font-semibold"
              >
                Oui, article offert
              </button>
            </div>
          </div>
        )}

        {/* Lignes déjà à 0.– sans confirmation (ex. ancien panier) */}
        {!aConfirmerZero && alertes.includes("prix_zero") && !ligne.prix_zero_confirme && (
          <label className="flex items-center gap-2 text-sm text-[#f4c27a]">
            <input type="checkbox" checked={false} onChange={() => onChange({ ...ligne, prix_zero_confirme: true })} />
            Cet article est à 0.– : je confirme qu&apos;il est offert
          </label>
        )}
        {alertes.includes("hors_stock_deny") && (
          <label className="flex items-center gap-2 text-sm text-[#ff8a8a]">
            <input type="checkbox" checked={Boolean(ligne.hors_stock_confirme)} onChange={(e) => onChange({ ...ligne, hors_stock_confirme: e.target.checked })} />
            Article non réassortable en rupture : je confirme la vente
          </label>
        )}
        {retour && /—\s*Article (d'exposition|soldé)/i.test(ligne.titre) && (
          <div className="text-sm text-[#f4c27a]">⚠ Article Expo / Soldes : normalement ni repris ni échangé.</div>
        )}

        <div className="flex items-end justify-between gap-2">
          <div className="flex flex-col items-start gap-1">
            <button onClick={onSupprimer} className="h-11 px-4 rounded-lg bg-[#1f2125] text-[#ff8a8a]">Retirer la ligne</button>
            {!deTicket && (
              <button onClick={() => onChange(basculerRetour(ligne))} className="text-xs underline opacity-60 hover:opacity-100 px-1">
                {retour ? "↪ remettre en vente" : "↩ passer en retour"}
              </button>
            )}
          </div>
          <button onClick={onFermer} disabled={Boolean(aConfirmerZero)} className="h-12 px-8 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40">OK</button>
        </div>
      </div>
    </div>
  );
}

// Prix d'un article à la volée (ex. ligne venue d'une liste d'achat sans prix).
function PrixVolee({ ligne, onChange }: { ligne: LigneCaisse; onChange: (l: LigneCaisse) => void }) {
  const [saisie, setSaisie] = useState(ligne.prix_unitaire_cts ? ctsVersChf(ligne.prix_unitaire_cts).replace(/'/g, "") : "");
  function valider() {
    const cts = chfVersCts(saisie);
    if (cts === null || cts < 0) return;
    onChange({ ...ligne, prix_unitaire_cts: cts, prix_zero_confirme: false });
  }
  return (
    <div className="flex items-center gap-2">
      <input
        value={saisie}
        onChange={(e) => setSaisie(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && valider()}
        onBlur={valider}
        inputMode="decimal"
        placeholder="Prix TTC / pce"
        name="f-caisse-prix-volee"
        autoComplete="new-password"
        data-form-type="other"
        className={`h-10 w-32 rounded-lg bg-[#2a2d31] border px-3 text-lg outline-none focus:border-[#2B8AD1] ${ligne.prix_unitaire_cts ? "border-[#3a3d42]" : "border-[#E67E22]"}`}
      />
      <span className="text-sm opacity-70">/ pce</span>
    </div>
  );
}

// ── Rabais panier ────────────────────────────────────────────────────────────
function RabaisPanierModal({ rabais, onValider, onFermer }: { rabais: RabaisPanier; onValider: (r: RabaisPanier) => void; onFermer: () => void }) {
  const [mode, setMode] = useState<"pct" | "chf">(rabais.mode === "chf" ? "chf" : "pct");
  const [saisie, setSaisie] = useState(rabais.mode === "pct" ? String(rabais.pct) : rabais.mode === "chf" ? ctsVersChf(rabais.cts).replace("'", "") : "");
  function valider() {
    if (!saisie.trim()) return onValider({ mode: "aucun" });
    if (mode === "pct") {
      const pct = parseFloat(saisie.replace(",", "."));
      if (Number.isFinite(pct) && pct > 0 && pct <= 100) onValider({ mode: "pct", pct });
    } else {
      const cts = chfVersCts(saisie);
      if (cts !== null && cts > 0) onValider({ mode: "chf", cts });
    }
  }
  return (
    <Modale titre="Rabais sur le panier" onFermer={onFermer}>
      <div className="text-sm opacity-70">S&apos;applique aux articles vendus, pas aux retours. Le % est arrondi aux 5 centimes.</div>
      <div className="flex gap-2">
        <div className="flex rounded-lg overflow-hidden">
          {(["pct", "chf"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={`px-4 h-11 ${mode === m ? "bg-[#2B8AD1]" : "bg-[#1f2125]"}`}>
              {m === "pct" ? "%" : "CHF"}
            </button>
          ))}
        </div>
        <input autoFocus value={saisie} onChange={(e) => setSaisie(e.target.value)} onKeyDown={(e) => e.key === "Enter" && valider()} inputMode="decimal" className={`${champClasse} flex-1`} />
      </div>
      <div className="flex justify-between">
        <button onClick={() => onValider({ mode: "aucun" })} className="h-11 px-4 rounded-lg bg-[#1f2125]">Aucun rabais</button>
        <button onClick={valider} className="h-11 px-6 rounded-lg bg-[#2B8AD1] font-semibold">Appliquer</button>
      </div>
    </Modale>
  );
}

// ── Article à la volée ───────────────────────────────────────────────────────
function ArticleVolee({ onAjouter, onFermer }: { onAjouter: (l: LigneCaisse) => void; onFermer: () => void }) {
  const [titre, setTitre] = useState("");
  const [prix, setPrix] = useState("");
  const [qte, setQte] = useState(1);
  const [retour, setRetour] = useState(false);
  const [offert, setOffert] = useState(false);
  const cts = chfVersCts(prix);
  const valide = titre.trim().length > 0 && cts !== null && cts >= 0 && (cts > 0 || retour || offert);
  return (
    <Modale titre="Article à la volée" onFermer={onFermer}>
      <input autoFocus value={titre} onChange={(e) => setTitre(e.target.value)} placeholder="Désignation" className={champClasse} />
      <div className="flex gap-2 items-center">
        <input value={prix} onChange={(e) => setPrix(e.target.value)} placeholder="Prix TTC, ex. 49.90" inputMode="decimal" className={`${champClasse} flex-1`} />
        <button onClick={() => setQte((q) => Math.max(1, q - 1))} className="w-11 h-11 rounded-lg bg-[#1f2125]">−</button>
        <span className="w-8 text-center">{qte}</span>
        <button onClick={() => setQte((q) => q + 1)} className="w-11 h-11 rounded-lg bg-[#1f2125]">+</button>
      </div>
      {cts === 0 && !retour && (
        <label className="flex items-center gap-2 text-sm text-[#f4c27a]">
          <input type="checkbox" checked={offert} onChange={(e) => setOffert(e.target.checked)} />
          Prix à 0.– : je confirme que l&apos;article est offert
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={retour} onChange={(e) => setRetour(e.target.checked)} />
        C&apos;est un retour (ligne en négatif — motif demandé ensuite)
      </label>
      <button
        disabled={!valide}
        onClick={() =>
          onAjouter({
            cle: nouvelleCle(),
            type: "libre",
            titre: titre.trim(),
            qty: retour ? -qte : qte,
            prix_unitaire_cts: cts ?? 0,
            rabais_ligne_cts: 0,
            rabais_ligne_pct: null,
            motif_retour: retour ? "" : null,
            prix_zero_confirme: cts === 0 && offert,
          })
        }
        className="h-12 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40"
      >
        Ajouter au panier
      </button>
    </Modale>
  );
}

// ── Frais de service (montage, réparation, livraison…) ───────────────────────
// Une ligne « à la volée » de plus, avec une désignation proposée : pas de
// stock, pas de SKU. Modifiable ensuite comme toute ligne (prix, rabais, commentaire).
const FRAIS_TYPES = ["Frais de montage", "Frais de réparation", "Frais de livraison", "Autre"] as const;

function FraisService({ onAjouter, onFermer }: { onAjouter: (l: LigneCaisse) => void; onFermer: () => void }) {
  const [type, setType] = useState<(typeof FRAIS_TYPES)[number] | null>(null);
  const [precision, setPrecision] = useState("");
  const [prix, setPrix] = useState("");
  const cts = chfVersCts(prix);
  const autre = type === "Autre";
  const titre = autre ? precision.trim() : type ? `${type}${precision.trim() ? ` — ${precision.trim()}` : ""}` : "";
  const valide = Boolean(type) && titre.length > 0 && cts !== null && cts > 0;
  return (
    <Modale titre="Frais de service" onFermer={onFermer}>
      <div className="grid grid-cols-2 gap-2">
        {FRAIS_TYPES.map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
            className={`h-12 rounded-xl font-semibold ${type === t ? "bg-[#2B8AD1]" : "bg-[#1f2125] hover:bg-[#33373c]"}`}
          >
            {t}
          </button>
        ))}
      </div>
      {type && (
        <>
          <input
            autoFocus={autre}
            value={precision}
            onChange={(e) => setPrecision(e.target.value)}
            placeholder={autre ? "Désignation des frais (obligatoire)" : "Précision facultative (ex. table + 6 chaises, Lutry…)"}
            name="f-caisse-frais-precision"
            autoComplete="new-password"
            data-form-type="other"
            className={champClasse}
          />
          <input
            autoFocus={!autre}
            value={prix}
            onChange={(e) => setPrix(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && valide) onAjouter(ligneFrais());
            }}
            placeholder="Montant TTC, ex. 150.00"
            inputMode="decimal"
            name="f-caisse-frais-prix"
            autoComplete="new-password"
            data-form-type="other"
            className={champClasse}
          />
          {titre && <div className="text-sm opacity-70">Sur le ticket : « {titre} »</div>}
        </>
      )}
      <button disabled={!valide} onClick={() => onAjouter(ligneFrais())} className="h-12 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40">
        Ajouter au panier{cts && cts > 0 ? ` — CHF ${ctsVersChf(cts)}` : ""}
      </button>
    </Modale>
  );

  function ligneFrais(): LigneCaisse {
    return {
      cle: nouvelleCle(),
      type: "libre",
      titre,
      qty: 1,
      prix_unitaire_cts: cts ?? 0,
      rabais_ligne_cts: 0,
      rabais_ligne_pct: null,
      motif_retour: null,
      prix_zero_confirme: false,
    };
  }
}

// ── Client du ticket ─────────────────────────────────────────────────────────
function ClientChoix({ client, onChange }: { client: ClientPanier; onChange: (c: ClientPanier) => void }) {
  const [ouvert, setOuvert] = useState(false);
  return (
    <>
      <div className="flex justify-between items-center gap-2 rounded-lg bg-[#1f2125] px-3 py-2">
        <span className="truncate">
          👤 {client ? <span className="font-semibold">{client.libelle}</span> : <span className="opacity-70">Client de passage</span>}
        </span>
        <button onClick={() => setOuvert(true)} className="shrink-0 px-3 h-9 rounded-lg bg-[#2B8AD1] text-sm font-semibold">
          {client ? "Changer" : "Choisir un client"}
        </button>
      </div>
      {ouvert && (
        <ClientRecherche
          actuel={client}
          onChoisir={(c) => { onChange(c); setOuvert(false); }}
          onFermer={() => setOuvert(false)}
        />
      )}
    </>
  );
}

// ── Note du ticket ───────────────────────────────────────────────────────────
function NoteTicket({ note, onValider, onFermer }: { note: string; onValider: (n: string) => void; onFermer: () => void }) {
  const [texte, setTexte] = useState(note);
  return (
    <Modale titre="Note du ticket" onFermer={onFermer}>
      <div className="text-sm opacity-70">Imprimée en bas du ticket. 500 caractères au plus.</div>
      <textarea
        autoFocus
        value={texte}
        maxLength={500}
        onChange={(e) => setTexte(e.target.value)}
        rows={4}
        className="rounded-lg bg-[#1f2125] border border-[#3a3d42] p-3 outline-none focus:border-[#2B8AD1]"
      />
      <div className="flex justify-between">
        <button onClick={() => onValider("")} className="h-11 px-4 rounded-lg bg-[#1f2125]">Effacer</button>
        <button onClick={() => onValider(texte.trim())} className="h-11 px-6 rounded-lg bg-[#2B8AD1] font-semibold">OK</button>
      </div>
    </Modale>
  );
}
