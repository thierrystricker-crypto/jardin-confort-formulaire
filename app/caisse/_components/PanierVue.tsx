"use client";

// Panier de la caisse : client en haut, lignes, totaux, actions.
// Un clic sur une ligne ouvre son éditeur : quantité, rabais de ligne (% ou CHF),
// « ↩ Retour » (la ligne passe en négatif, en rouge), confirmations, retrait.

import { useEffect, useRef, useState } from "react";
import {
  alertesLigne,
  basculerRetour,
  blocagesEncaissement,
  chfVersCts,
  ctsVersChf,
  rabaisDepuisChf,
  rabaisDepuisPct,
  totalLigne,
  type LigneCaisse,
  type RabaisPanier,
  type TotauxCaisse,
} from "@/lib/caisse";
import { nouvelleCle, recalculerLigne, type ClientPanier, type Panier } from "./panier";

type Props = {
  panier: Panier;
  totaux: TotauxCaisse;
  surbrillance: string | null;
  avis?: Record<string, string>; // avertissements par ligne (ex. prix changé depuis la mise en attente)
  onChange: (p: Panier) => void;
  onPayer: () => void;
  onAttente: () => void;
  onVider: () => void;
};

export default function PanierVue({ panier, totaux, surbrillance, avis, onChange, onPayer, onAttente, onVider }: Props) {
  const [edition, setEdition] = useState<string | null>(null);
  const [rabaisOuvert, setRabaisOuvert] = useState(false);
  const [volee, setVolee] = useState(false);
  const blocages = blocagesEncaissement(panier.lignes);
  const ligneEditee = panier.lignes.find((l) => l.cle === edition) ?? null;

  function majLigne(l: LigneCaisse) {
    onChange({ ...panier, lignes: panier.lignes.map((x) => (x.cle === l.cle ? l : x)) });
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#2a2d31] rounded-2xl p-3 gap-2">
      <ClientChoix client={panier.client} onChange={(c) => onChange({ ...panier, client: c })} />

      {panier.annulation_de && (
        <div className="text-sm rounded-lg bg-[#4a1f1f] px-3 py-1.5">
          ↩ Retour / annulation du ticket <span className="font-semibold">{panier.annulation_de.numero}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
        {panier.lignes.length === 0 && <div className="opacity-60 text-center mt-8">Panier vide — scanne ou cherche un article.</div>}
        {panier.lignes.map((l) => {
          const retour = l.qty < 0;
          const alertes = alertesLigne(l);
          const aConfirmer =
            (alertes.includes("prix_zero") && !l.prix_zero_confirme) ||
            (alertes.includes("hors_stock_deny") && !l.hors_stock_confirme) ||
            alertes.includes("motif_manquant");
          return (
            <button
              key={l.cle}
              onClick={() => setEdition(l.cle)}
              className={`text-left rounded-lg px-3 py-2 border ${
                surbrillance === l.cle ? "border-[#2B8AD1]" : aConfirmer ? "border-[#E67E22]" : "border-transparent"
              } ${retour ? "bg-[#3a1d1d]" : "bg-[#1f2125]"} hover:brightness-125`}
            >
              <div className={`flex justify-between gap-2 ${retour ? "text-[#ff6b6b]" : ""}`}>
                <span className="font-semibold">
                  {l.qty} × {l.titre}
                  {l.variante_titre && <span className="font-normal opacity-80"> / {l.variante_titre}</span>}
                </span>
                <span className="font-semibold whitespace-nowrap">{ctsVersChf(totalLigne(l))}</span>
              </div>
              <div className="flex justify-between gap-2 text-xs opacity-70">
                <span>
                  {l.sku ?? (l.type === "libre" ? "article à la volée" : "")} · {ctsVersChf(l.prix_unitaire_cts)} / pce
                  {l.rabais_ligne_cts !== 0 &&
                    ` · rabais ${l.rabais_ligne_pct ? `${l.rabais_ligne_pct} %` : ctsVersChf(Math.abs(l.rabais_ligne_cts))}`}
                  {retour && (l.origine_numero ? ` · retour de ${l.origine_numero}` : " · retour sans ticket")}
                </span>
                {alertes.includes("hors_stock_continue") && <span className="text-[#f4c27a]">sur commande</span>}
                {alertes.includes("hors_stock_deny") && <span className="text-[#ff8a8a]">rupture</span>}
                {aConfirmer && <span className="text-[#f4c27a]">à confirmer</span>}
              </div>
              {avis?.[l.cle] && <div className="text-xs text-[#f4c27a]">⚠ {avis[l.cle]}</div>}
            </button>
          );
        })}
      </div>

      <button onClick={() => setVolee(true)} className="text-sm rounded-lg bg-[#1f2125] hover:bg-[#33373c] py-2">
        ✎ Article à la volée
      </button>

      <div className="border-t border-[#3a3d42] pt-2 text-sm flex flex-col gap-0.5">
        <Ligne libelle={`Sous-total (${totaux.nb_articles} art.)`} valeur={ctsVersChf(totaux.sous_total_cts)} />
        <button onClick={() => setRabaisOuvert(true)} className="flex justify-between hover:underline text-left">
          <span>
            Rabais panier
            {totaux.rabais_panier_pct ? ` (${totaux.rabais_panier_pct} %)` : ""}
            <span className="opacity-60"> — modifier</span>
          </span>
          <span>{totaux.rabais_panier_cts ? ctsVersChf(-totaux.rabais_panier_cts) : "—"}</span>
        </button>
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

      <div className="grid grid-cols-3 gap-2">
        <button onClick={onVider} disabled={!panier.lignes.length} className="h-12 rounded-xl bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-40 text-sm">
          🗑 Vider
        </button>
        <button onClick={onAttente} disabled={!panier.lignes.length} className="h-12 rounded-xl bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-40 text-sm">
          ⏸ En attente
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
        />
      )}
      {rabaisOuvert && (
        <RabaisPanierModal
          rabais={panier.rabais}
          onValider={(r) => { onChange({ ...panier, rabais: r }); setRabaisOuvert(false); }}
          onFermer={() => setRabaisOuvert(false)}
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
function EditeurLigne({
  ligne,
  onChange,
  onSupprimer,
  onFermer,
}: {
  ligne: LigneCaisse;
  onChange: (l: LigneCaisse) => void;
  onSupprimer: () => void;
  onFermer: () => void;
}) {
  const [modeRabais, setModeRabais] = useState<"pct" | "chf">(ligne.rabais_ligne_pct ? "pct" : "chf");
  const [saisieRabais, setSaisieRabais] = useState(
    ligne.rabais_ligne_pct ? String(ligne.rabais_ligne_pct) : ligne.rabais_ligne_cts ? ctsVersChf(Math.abs(ligne.rabais_ligne_cts)).replace("'", "") : ""
  );
  const retour = ligne.qty < 0;
  const deTicket = Boolean(ligne.origine_vente_id);
  const qteMax = deTicket ? (ligne.origine_qty ?? 0) - (ligne.origine_deja_qty ?? 0) : 999;
  const alertes = alertesLigne(ligne);

  function changerQte(delta: number) {
    const abs = Math.min(Math.max(1, Math.abs(ligne.qty) + delta), qteMax);
    onChange(recalculerLigne({ ...ligne, qty: retour ? -abs : abs }));
  }

  function appliquerRabais() {
    if (!saisieRabais.trim()) {
      onChange({ ...ligne, rabais_ligne_cts: 0, rabais_ligne_pct: null });
      return;
    }
    if (modeRabais === "pct") {
      const pct = parseFloat(saisieRabais.replace(",", "."));
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return;
      onChange({ ...ligne, rabais_ligne_pct: pct, rabais_ligne_cts: rabaisDepuisPct(ligne.qty, ligne.prix_unitaire_cts, pct) });
    } else {
      const cts = chfVersCts(saisieRabais);
      if (cts === null) return;
      onChange({ ...ligne, rabais_ligne_pct: null, rabais_ligne_cts: rabaisDepuisChf(ligne.qty, ligne.prix_unitaire_cts, cts) });
    }
  }

  return (
    <Modale titre={ligne.titre + (ligne.variante_titre ? ` / ${ligne.variante_titre}` : "")} onFermer={onFermer}>
      <div className="text-sm opacity-70">
        {ligne.sku ?? "article à la volée"} · {ctsVersChf(ligne.prix_unitaire_cts)} / pce
        {ligne.compare_at_cts && ligne.compare_at_cts > ligne.prix_unitaire_cts ? ` (au lieu de ${ctsVersChf(ligne.compare_at_cts)})` : ""}
        {typeof ligne.stock_au_moment === "number" && ` · stock ${ligne.stock_au_moment}`}
      </div>

      <div className="flex items-center gap-3">
        <span className="w-24">Quantité</span>
        <button onClick={() => changerQte(-1)} className="w-12 h-12 rounded-xl bg-[#1f2125] text-2xl">−</button>
        <span className={`text-2xl font-bold w-12 text-center ${retour ? "text-[#ff6b6b]" : ""}`}>{ligne.qty}</span>
        <button onClick={() => changerQte(1)} className="w-12 h-12 rounded-xl bg-[#1f2125] text-2xl">+</button>
        {deTicket && <span className="text-xs opacity-70">max {qteMax}</span>}
      </div>

      {!deTicket && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="w-24">Rabais</span>
            <div className="flex rounded-lg overflow-hidden">
              {(["pct", "chf"] as const).map((m) => (
                <button key={m} onClick={() => setModeRabais(m)} className={`px-3 h-11 ${modeRabais === m ? "bg-[#2B8AD1]" : "bg-[#1f2125]"}`}>
                  {m === "pct" ? "%" : "CHF"}
                </button>
              ))}
            </div>
            <input
              value={saisieRabais}
              onChange={(e) => setSaisieRabais(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && appliquerRabais()}
              inputMode="decimal"
              placeholder={modeRabais === "pct" ? "ex. 10" : "ex. 20.00"}
              className={`${champClasse} w-28`}
            />
            <button onClick={appliquerRabais} className="h-11 px-3 rounded-lg bg-[#2B8AD1]">OK</button>
          </div>
          {ligne.rabais_ligne_cts !== 0 && (
            <div className="text-sm opacity-80">
              Rabais appliqué : {ctsVersChf(Math.abs(ligne.rabais_ligne_cts))} → ligne à {ctsVersChf(totalLigne(ligne))}
            </div>
          )}
        </div>
      )}

      {!deTicket && (
        <button
          onClick={() => onChange(basculerRetour(ligne))}
          className={`h-12 rounded-xl font-semibold ${retour ? "bg-[#1f2125]" : "bg-[#c0392b]"}`}
        >
          {retour ? "↪ Remettre en vente" : "↩ Retour (passer en négatif)"}
        </button>
      )}

      {retour && !deTicket && (
        <div className="flex flex-col gap-1">
          <span className="text-sm">Motif du retour sans ticket (obligatoire)</span>
          <input
            value={ligne.motif_retour ?? ""}
            onChange={(e) => onChange({ ...ligne, motif_retour: e.target.value })}
            placeholder="ex. défaut, échange de couleur…"
            className={champClasse}
          />
        </div>
      )}

      {alertes.includes("prix_zero") && (
        <label className="flex items-center gap-2 text-sm text-[#f4c27a]">
          <input type="checkbox" checked={Boolean(ligne.prix_zero_confirme)} onChange={(e) => onChange({ ...ligne, prix_zero_confirme: e.target.checked })} />
          Oui, cet article est à 0.– volontairement (offert)
        </label>
      )}
      {alertes.includes("hors_stock_deny") && (
        <label className="flex items-center gap-2 text-sm text-[#ff8a8a]">
          <input type="checkbox" checked={Boolean(ligne.hors_stock_confirme)} onChange={(e) => onChange({ ...ligne, hors_stock_confirme: e.target.checked })} />
          Article non réassortable en rupture : je confirme la vente
        </label>
      )}
      {alertes.includes("hors_stock_continue") && (
        <div className="text-sm text-[#f4c27a]">Stock insuffisant : article réassortable, le complément sera commandé.</div>
      )}
      {retour && /—\s*Article (d'exposition|soldé)/i.test(ligne.titre) && (
        <div className="text-sm text-[#f4c27a]">⚠ Article Expo / Soldes : normalement ni repris ni échangé.</div>
      )}

      <div className="flex justify-between">
        <button onClick={onSupprimer} className="h-11 px-4 rounded-lg bg-[#1f2125] text-[#ff8a8a]">Retirer la ligne</button>
        <button onClick={onFermer} className="h-11 px-6 rounded-lg bg-[#2B8AD1] font-semibold">OK</button>
      </div>
    </Modale>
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
  const cts = chfVersCts(prix);
  const valide = titre.trim().length > 0 && cts !== null && cts >= 0;
  return (
    <Modale titre="Article à la volée" onFermer={onFermer}>
      <input autoFocus value={titre} onChange={(e) => setTitre(e.target.value)} placeholder="Désignation" className={champClasse} />
      <div className="flex gap-2 items-center">
        <input value={prix} onChange={(e) => setPrix(e.target.value)} placeholder="Prix TTC, ex. 49.90" inputMode="decimal" className={`${champClasse} flex-1`} />
        <button onClick={() => setQte((q) => Math.max(1, q - 1))} className="w-11 h-11 rounded-lg bg-[#1f2125]">−</button>
        <span className="w-8 text-center">{qte}</span>
        <button onClick={() => setQte((q) => q + 1)} className="w-11 h-11 rounded-lg bg-[#1f2125]">+</button>
      </div>
      {cts === 0 && <div className="text-sm text-[#f4c27a]">Prix à 0.– : il faudra confirmer que c&apos;est voulu.</div>}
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
          })
        }
        className="h-12 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40"
      >
        Ajouter au panier
      </button>
    </Modale>
  );
}

// ── Client du ticket ─────────────────────────────────────────────────────────
type ClientTrouve = { id: number; nom?: string | null; prenom?: string | null; societe?: string | null; npa?: string | null; ville?: string | null; numero_client?: string | null };

function libelleClient(c: ClientTrouve): string {
  const nom = [c.prenom, c.nom].filter(Boolean).join(" ");
  return [c.societe, nom].filter(Boolean).join(" — ") || c.numero_client || `Client ${c.id}`;
}

function ClientChoix({ client, onChange }: { client: ClientPanier; onChange: (c: ClientPanier) => void }) {
  const [ouvert, setOuvert] = useState(false);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<ClientTrouve[]>([]);
  const champ = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!ouvert || q.trim().length < 2) {
      setRes([]);
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      try {
        const r = await fetch(`/api/clients?q=${encodeURIComponent(q.trim())}&limit=6`, { signal: ctrl.signal });
        const j = await r.json();
        setRes((j.clients ?? []) as ClientTrouve[]);
      } catch {
        /* recherche abandonnée */
      }
    }, 300);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q, ouvert]);

  if (!ouvert) {
    return (
      <div className="flex justify-between items-center rounded-lg bg-[#1f2125] px-3 py-2">
        <span>👤 {client ? <span className="font-semibold">{client.libelle}</span> : <span className="opacity-70">Client de passage</span>}</span>
        <span className="flex gap-2 text-sm">
          {client && <button onClick={() => onChange(null)} className="underline opacity-70">retirer</button>}
          <button onClick={() => { setOuvert(true); setTimeout(() => champ.current?.focus(), 0); }} className="underline">
            {client ? "changer" : "choisir un client"}
          </button>
        </span>
      </div>
    );
  }
  return (
    <div className="rounded-lg bg-[#1f2125] p-2 flex flex-col gap-1">
      <div className="flex gap-2">
        <input ref={champ} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nom, société, e-mail, téléphone…" className={`${champClasse} flex-1`} />
        <button onClick={() => setOuvert(false)} className="px-3 rounded-lg bg-[#2a2d31]">✕</button>
      </div>
      {res.map((c) => (
        <button
          key={c.id}
          onClick={() => { onChange({ id: c.id, libelle: libelleClient(c) }); setOuvert(false); setQ(""); }}
          className="text-left rounded-lg hover:bg-[#33373c] px-2 py-1.5 text-sm"
        >
          <span className="font-semibold">{libelleClient(c)}</span>
          <span className="opacity-60"> {[c.npa, c.ville].filter(Boolean).join(" ")}</span>
        </button>
      ))}
    </div>
  );
}
