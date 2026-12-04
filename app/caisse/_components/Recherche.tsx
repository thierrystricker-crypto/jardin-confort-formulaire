"use client";

// Recherche d'articles de la caisse — RÉUTILISE /api/shopify-search :
//   - Entrée (scan ou SKU / EAN tapé en entier) → ?exact= : la variante directe,
//     ajoutée au panier ; plusieurs variantes → choix ; aucune → message ;
//   - texte libre (cartes / liste) → ?q= puis regroupement PAR FICHE PRODUIT
//     (lib/picker-groupes, le même que la vue étendue du formulaire), et un clic
//     ouvre les variantes. Jamais une liste plate tronquée.
// Mode « code-barres » : pas de recherche texte, le champ garde le focus et
// chaque scan ajoute l'article.
// Fiches DRAFT / ARCHIVED : jamais proposées (Storefront ne les voit pas, le
// mode exact les écarte).

import { useEffect, useMemo, useRef, useState } from "react";
import { badgeStockPicker } from "@/lib/badge-stock-picker";
import { enPromo, grouperParProduit, titreVariante, type Groupe } from "@/lib/picker-groupes";
import { chfVersCts, ctsVersChf } from "@/lib/caisse";
import type { ItemRecherche } from "./panier";
import { CSS_SANS_AUTOFILL, useChampSansMemoire } from "./champ";

export type ModeAffichage = "cartes" | "liste" | "codebarres";

type Props = {
  mode: ModeAffichage;
  onMode: (m: ModeAffichage) => void;
  onAjouter: (item: ItemRecherche) => void;
  focusSignal: number; // incrémenté par le parent pour rendre le focus au champ
  onDetail: (productId: string, varianteId?: string | null) => void; // panneau détail article
  onVaBienAvec: (productId: string, titre: string) => void;          // « ✨ Va bien avec » (fenêtre à la demande)
  texteExterne: { texte: string; n: number } | null; // recherche lancée par le parent (recommandations)
  serieTest: boolean; // série TEST : affiche le temps de réponse du scan (mesure C1)
};

/** Lien vers la fiche du webshop — seulement si elle est publiée (pas l'adresse myshopify de repli). */
export function urlWebshop(url: string | null | undefined): string | null {
  if (!url || url.includes("myshopify.com")) return null;
  return url;
}

function prix(i: ItemRecherche): string {
  return ctsVersChf(chfVersCts(i.price) ?? 0);
}

function BadgeStock({ item }: { item: ItemRecherche }) {
  const b = badgeStockPicker(item.stock, item.inventoryPolicy);
  return (
    <span className="text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ background: b.couleur + "33", color: b.couleur }}>
      {b.texte}
    </span>
  );
}

export default function Recherche({ mode, onMode, onAjouter, focusSignal, onDetail, onVaBienAvec, texteExterne, serieTest }: Props) {
  const [saisie, setSaisie] = useState("");
  const [items, setItems] = useState<ItemRecherche[]>([]);
  const [charge, setCharge] = useState(false);
  const [message, setMessage] = useState("");
  const [choixExact, setChoixExact] = useState<ItemRecherche[] | null>(null);
  const [ouvert, setOuvert] = useState<string | null>(null);
  const [dernierScan, setDernierScan] = useState<string>("");
  const champ = useRef<HTMLInputElement>(null);
  const exactEnCours = useRef(false);
  const sansMemoire = useChampSansMemoire();
  // Mesure du scan (série TEST) : la décision d'un index local EAN/SKU en dépend (doc 23).
  const [tempsScan, setTempsScan] = useState<number[]>([]);

  useEffect(() => {
    if (!texteExterne) return;
    if (mode === "codebarres") onMode("cartes");
    setSaisie(texteExterne.texte);
    setOuvert(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texteExterne?.n]);

  useEffect(() => {
    champ.current?.focus();
  }, [focusSignal, mode]);

  // Douchette sans cliquer dans le champ : une frappe « imprimable » faite
  // ailleurs (après un clic sur une carte, un bouton…) est renvoyée ici, et le
  // texte précédent est sélectionné pour être remplacé par le scan. Rien quand
  // une fenêtre est ouverte par-dessus (encaissement, détail…) ni dans un autre champ.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === " " || e.ctrlKey || e.altKey || e.metaKey) return;
      const cible = e.target as HTMLElement | null;
      if (cible && (cible.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(cible.tagName))) return;
      if (document.querySelector(".fixed.inset-0")) return;
      const c = champ.current;
      if (!c) return;
      c.focus();
      c.select();
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, []);

  // Recherche texte (cartes / liste), 300 ms après la dernière frappe.
  useEffect(() => {
    if (mode === "codebarres") return;
    const q = saisie.trim();
    if (q.length < 2) {
      setItems([]);
      setMessage("");
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      if (exactEnCours.current) return;
      setCharge(true);
      try {
        const res = await fetch(`/api/shopify-search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur de recherche");
        setItems((json.items ?? []) as ItemRecherche[]);
        setOuvert(null);
        setMessage((json.items ?? []).length ? "" : `Aucun article pour « ${q} »`);
      } catch (e) {
        if ((e as Error).name !== "AbortError") setMessage((e as Error).message);
      } finally {
        setCharge(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [saisie, mode]);

  async function rechercheExacte(code: string) {
    exactEnCours.current = true;
    setCharge(true);
    setMessage("");
    try {
      const t0 = performance.now();
      const res = await fetch(`/api/shopify-search?exact=${encodeURIComponent(code)}`);
      const json = await res.json();
      const duree = (performance.now() - t0) / 1000;
      setTempsScan((t) => [duree, ...t].slice(0, 20));
      if (!res.ok) throw new Error(json.error || "Erreur de recherche");
      const trouves = (json.items ?? []) as ItemRecherche[];
      if (trouves.length === 1) {
        onAjouter(trouves[0]);
        setDernierScan(`✓ ${trouves[0].variant}`);
        setSaisie("");
      } else if (trouves.length > 1) {
        setChoixExact(trouves);
      } else if (mode === "codebarres") {
        setMessage(`Code « ${code} » introuvable`);
        setSaisie("");
      } else {
        // Pas un code exact : la recherche texte prend le relais (déjà lancée).
        setMessage(`Aucun article avec le code exact « ${code} » — résultats de la recherche :`);
      }
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      exactEnCours.current = false;
      setCharge(false);
      champ.current?.focus();
    }
  }

  const groupes = useMemo<Groupe<ItemRecherche>[]>(() => grouperParProduit(items), [items]);
  const groupeOuvert = ouvert ? groupes.find((g) => g.key === ouvert) ?? null : null;

  return (
    <div className="flex flex-col h-full min-h-0">
      <style>{CSS_SANS_AUTOFILL}</style>
      <div className="flex gap-2 items-center">
        <input
          ref={champ}
          value={saisie}
          onChange={(e) => setSaisie(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && saisie.trim()) {
              e.preventDefault();
              void rechercheExacte(saisie.trim());
            }
          }}
          placeholder={mode === "codebarres" ? "Scanner un article…" : "Nom, SKU ou EAN — Entrée pour un code exact"}
          {...sansMemoire}
          className="flex-1 h-12 rounded-xl bg-[#2a2d31] border border-[#3a3d42] px-4 text-lg outline-none focus:border-[#2B8AD1]"
        />
        {saisie && (
          <button onClick={() => { setSaisie(""); setItems([]); setMessage(""); champ.current?.focus(); }} className="h-12 px-3 rounded-xl bg-[#2a2d31]">
            ✕
          </button>
        )}
      </div>

      <div className="flex gap-1 mt-2 text-sm">
        {([
          ["cartes", "▦ Cartes"],
          ["liste", "☰ Liste"],
          ["codebarres", "║█ Code-barres"],
        ] as [ModeAffichage, string][]).map(([m, l]) => (
          <button
            key={m}
            onClick={() => onMode(m)}
            className={`px-3 py-1.5 rounded-lg ${mode === m ? "bg-[#2B8AD1]" : "bg-[#2a2d31] hover:bg-[#33373c]"}`}
          >
            {l}
          </button>
        ))}
        {charge && <span className="ml-2 self-center opacity-70">Recherche…</span>}
        {serieTest && tempsScan.length > 0 && (
          <span className="ml-auto self-center text-xs opacity-60 tabular-nums" title="Temps de réponse du scan (code exact), série TEST seulement">
            scan {tempsScan[0].toFixed(2).replace(".", ",")} s · moy. {(tempsScan.reduce((a, b) => a + b, 0) / tempsScan.length).toFixed(2).replace(".", ",")} s
            ({tempsScan.length}) · max {Math.max(...tempsScan).toFixed(2).replace(".", ",")} s
          </span>
        )}
      </div>

      {message && <div className="mt-2 text-sm text-[#f4c27a]">{message}</div>}

      {/* Plusieurs variantes pour un même code : on fait choisir. */}
      {choixExact && (
        <div className="mt-3 rounded-xl border border-[#E67E22] bg-[#2a2d31] p-3">
          <div className="text-sm mb-2">Ce code correspond à plusieurs articles — choisis :</div>
          <div className="flex flex-col gap-2">
            {choixExact.map((it) => (
              <button
                key={it.id}
                onClick={() => { onAjouter(it); setChoixExact(null); setSaisie(""); champ.current?.focus(); }}
                className="text-left rounded-lg bg-[#1f2125] hover:bg-[#33373c] p-2 flex justify-between gap-2"
              >
                <span>{it.variant} <span className="opacity-60 text-xs">{it.sku}</span></span>
                <span className="whitespace-nowrap">{prix(it)} <BadgeStock item={it} /></span>
              </button>
            ))}
            <button onClick={() => setChoixExact(null)} className="text-sm opacity-70 underline self-start">Annuler</button>
          </div>
        </div>
      )}

      {mode === "codebarres" && (
        <div className="mt-6 text-center opacity-80">
          <div className="text-6xl">║█║▌║█</div>
          <div className="mt-2">Le champ reste prêt : chaque scan ajoute l&apos;article au panier.</div>
          {dernierScan && <div className="mt-3 text-[#7fd18b] font-semibold">{dernierScan}</div>}
        </div>
      )}

      {mode !== "codebarres" && (
        <div className="mt-3 flex-1 min-h-0 overflow-y-auto pr-1">
          {groupeOuvert ? (
            <div>
              <button onClick={() => setOuvert(null)} className="mb-2 text-sm underline opacity-80">← Tous les produits</button>
              <div className="font-semibold mb-2 flex items-baseline gap-3 flex-wrap">
                <span>{groupeOuvert.titre} <span className="opacity-60 text-sm">{groupeOuvert.marque}</span></span>
                {groupeOuvert.variantes[0]?.productId ? (
                  <button
                    onClick={() => onDetail(groupeOuvert.variantes[0].productId as string)}
                    className="text-sm font-normal px-3 py-1 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]"
                    title="Toutes les variantes avec leur stock, et les articles recommandés"
                  >
                    📦 Toutes les variantes · ✨ recommandés
                  </button>
                ) : (
                  <button
                    onClick={() => { setSaisie(groupeOuvert.titre); champ.current?.focus(); }}
                    className="text-sm font-normal underline opacity-80"
                    title="Relancer la recherche sur le nom du produit pour voir toutes ses variantes"
                  >
                    Voir tous les coloris / variantes ›
                  </button>
                )}
                {groupeOuvert.variantes[0]?.productId && (
                  <button
                    onClick={() => onVaBienAvec(groupeOuvert.variantes[0].productId as string, groupeOuvert.titre)}
                    className="text-sm font-normal px-3 py-1 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]"
                    title="Articles qui vont bien avec ce produit"
                  >
                    ✨ Va bien avec
                  </button>
                )}
                {urlWebshop(groupeOuvert.variantes[0]?.productUrl) && (
                  <a
                    href={urlWebshop(groupeOuvert.variantes[0]?.productUrl) as string}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm font-normal px-3 py-1 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]"
                  >
                    ↗ jardin-confort.ch
                  </a>
                )}
              </div>
              <div className={mode === "cartes" ? "grid grid-cols-3 lg:grid-cols-5 gap-2" : "flex flex-col gap-1"}>
                {groupeOuvert.variantes.map((it) => (
                  <TuileVariante key={it.id} item={it} compact={mode === "liste"} onAjouter={onAjouter} />
                ))}
              </div>
            </div>
          ) : mode === "cartes" ? (
            <div className="grid grid-cols-3 lg:grid-cols-5 gap-2">
              {groupes.map((g) => {
                // Photo de la variante TROUVÉE (pas l'image principale du produit) et,
                // s'il n'y en a qu'une, son nom : la carte dit ce qu'on va vendre.
                const seule = g.variantes.length === 1 ? g.variantes[0] : null;
                const image = g.variantes[0]?.variantImage || g.image;
                return (
                  <div key={g.key} className="relative">
                  <button
                    onClick={() => setOuvert(g.key)}
                    className="w-full h-full text-left rounded-xl bg-[#2a2d31] hover:bg-[#33373c] p-2 flex flex-col gap-1"
                  >
                    <div className="aspect-square bg-white rounded-lg flex items-center justify-center overflow-hidden p-1">
                      {image && <img src={image} alt="" className="max-h-full max-w-full object-contain" />}
                    </div>
                    <div className="text-sm font-semibold leading-tight line-clamp-2">{g.titre}</div>
                    <div className="text-sm leading-tight text-[#7fb8e6] line-clamp-1">
                      {seule ? titreVariante(seule) || "—" : `${g.variantes.length} variantes trouvées`}
                    </div>
                    <div className="text-xs opacity-70">{g.marque}</div>
                    <div className="flex flex-wrap justify-between items-center text-sm gap-x-1 gap-y-0.5">
                      <span className="whitespace-nowrap">
                        {g.prixMin === g.prixMax ? g.prixMin.toFixed(2) : `${g.prixMin.toFixed(2)} – ${g.prixMax.toFixed(2)}`}
                        {g.promo && <span className="ml-1 text-xs text-[#ff8a8a] font-semibold">Soldé</span>}
                      </span>
                      {seule ? <BadgeStock item={seule} /> : <ResumeStock g={g} />}
                    </div>
                  </button>
                  <LienWebshop url={seule ? seule.productUrl : g.url} />
                  <BoutonVaAvec productId={g.variantes[0]?.productId} titre={g.titre} onVaBienAvec={onVaBienAvec} />
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {groupes.map((g) => (
                <div key={g.key} className="flex items-stretch gap-1">
                <button
                  onClick={() => setOuvert(g.key)}
                  className="flex-1 min-w-0 text-left rounded-lg bg-[#2a2d31] hover:bg-[#33373c] pl-1.5 pr-3 py-1.5 flex items-center justify-between gap-2"
                >
                  <Vignette src={g.variantes[0]?.variantImage || g.image} />
                  <span className="truncate flex-1 min-w-0">
                    <span className="font-semibold">{g.titre}</span>
                    {g.variantes.length === 1 && titreVariante(g.variantes[0]) && (
                      <span className="text-[#7fb8e6]"> / {titreVariante(g.variantes[0])}</span>
                    )}{" "}
                    <span className="opacity-60 text-xs">{g.marque}</span>
                  </span>
                  <span className="whitespace-nowrap text-sm">
                    {g.variantes.length > 1 ? `${g.variantes.length} variantes ›` : `${g.prixMin.toFixed(2)} ›`}
                    {g.promo && <span className="ml-1 text-xs text-[#ff8a8a] font-semibold">Soldé</span>}
                  </span>
                </button>
                <BoutonVaAvec productId={g.variantes[0]?.productId} titre={g.titre} onVaBienAvec={onVaBienAvec} ligne />
                <LienWebshop url={g.variantes.length === 1 ? g.variantes[0].productUrl : g.url} ligne />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Petit lien « ↗ » vers la fiche du webshop, posé PAR-DESSUS la carte (un lien
// ne peut pas vivre dans un bouton). Masqué si la fiche n'est pas publiée.
function LienWebshop({ url, ligne }: { url: string | null | undefined; ligne?: boolean }) {
  const u = urlWebshop(url);
  if (!u) return null;
  return (
    <a
      href={u}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => e.stopPropagation()}
      title="Voir la fiche sur jardin-confort.ch"
      className={
        ligne
          ? "shrink-0 w-10 rounded-lg bg-[#2a2d31] hover:bg-[#33373c] flex items-center justify-center text-sm opacity-80"
          : "absolute top-3.5 right-3.5 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center text-sm"
      }
    >
      ↗
    </a>
  );
}

// Petit bouton « ✨ » posé sur la carte (en haut à gauche) ou à côté de la ligne :
// ouvre la fenêtre « Va bien avec » du produit. Absent sans id de produit.
function BoutonVaAvec({
  productId,
  titre,
  onVaBienAvec,
  ligne,
}: {
  productId: string | undefined;
  titre: string;
  onVaBienAvec: (productId: string, titre: string) => void;
  ligne?: boolean;
}) {
  if (!productId) return null;
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onVaBienAvec(productId, titre); }}
      title="Articles qui vont bien avec ce produit"
      className={
        ligne
          ? "shrink-0 w-10 rounded-lg bg-[#2a2d31] hover:bg-[#33373c] flex items-center justify-center text-sm opacity-80"
          : "absolute top-3.5 left-3.5 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center text-sm"
      }
    >
      ✨
    </button>
  );
}

// Petite image carrée du mode liste (fond blanc : les packshots sont détourés).
function Vignette({ src }: { src?: string | null }) {
  return (
    <span className="w-11 h-11 shrink-0 bg-white rounded-md flex items-center justify-center overflow-hidden">
      {src ? <img src={src} alt="" loading="lazy" className="max-h-full max-w-full object-contain" /> : null}
    </span>
  );
}

function ResumeStock({ g }: { g: Groupe<ItemRecherche> }) {
  if (!g.nbConnus) return <span className="text-xs opacity-60">stock ?</span>;
  if (g.stockTotal > 0) return <span className="text-xs text-[#7fd18b]">{g.stockTotal} en stock</span>;
  if (g.nbSurCommande > 0) return <span className="text-xs text-[#f4c27a]">sur commande</span>;
  return <span className="text-xs text-[#ff8a8a]">rupture</span>;
}

function TuileVariante({ item, compact, onAjouter }: { item: ItemRecherche; compact: boolean; onAjouter: (i: ItemRecherche) => void }) {
  const promo = enPromo(item);
  const nom = titreVariante(item) || item.variant;
  if (compact) {
    return (
      <div className="flex items-stretch gap-1">
        <button onClick={() => onAjouter(item)} className="flex-1 min-w-0 text-left rounded-lg bg-[#2a2d31] hover:bg-[#33373c] pl-1.5 pr-3 py-1.5 flex items-center justify-between gap-2">
          <Vignette src={item.variantImage} />
          <span className="truncate flex-1 min-w-0">{nom} <span className="opacity-60 text-xs">{item.sku}</span></span>
          <span className="whitespace-nowrap text-sm flex items-center gap-2">
            {promo && <span className="line-through opacity-50 text-xs">{item.compareAtPrice}</span>}
            {prix(item)} <BadgeStock item={item} />
          </span>
        </button>
        <LienWebshop url={item.productUrl} ligne />
      </div>
    );
  }
  return (
    <div className="relative">
    <button onClick={() => onAjouter(item)} className="w-full h-full text-left rounded-xl bg-[#2a2d31] hover:bg-[#33373c] p-2 flex flex-col gap-1">
      <div className="aspect-square bg-white rounded-lg flex items-center justify-center overflow-hidden p-1">
        {item.variantImage && <img src={item.variantImage} alt="" className="max-h-full max-w-full object-contain" />}
      </div>
      <div className="text-sm leading-tight line-clamp-2">{nom}</div>
      <div className="text-xs opacity-60">{item.sku}{item.orderUnit && item.orderUnit > 1 ? ` · par ${item.orderUnit}` : ""}</div>
      {/* 5 colonnes : prix et pastille de stock passent sur deux lignes plutôt que de s'écraser. */}
      <div className="flex flex-wrap justify-between items-center text-sm gap-x-1 gap-y-0.5">
        <span className="whitespace-nowrap">
          {promo && <span className="line-through opacity-50 text-xs mr-1">{item.compareAtPrice}</span>}
          {prix(item)}
          {promo && <span className="ml-1 text-xs text-[#ff8a8a] font-semibold">Soldé</span>}
        </span>
        <BadgeStock item={item} />
      </div>
    </button>
    <LienWebshop url={item.productUrl} />
    </div>
  );
}
