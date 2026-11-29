"use client";

// Panneau « détail article » de la caisse (ouvert depuis la recherche ou depuis
// une ligne du panier) :
//   - toutes les variantes du produit avec prix et stock du moment (Shopify, en
//     direct), un « + » pour en ajouter une au panier ;
//   - sur demande, les produits recommandés par Shopify (compléments d'abord) :
//     un clic relance la recherche de la caisse sur ce produit ;
//   - le lien vers la fiche du webshop, pour la montrer au client.
// Le stock s'affiche ici pour le VENDEUR ; il n'apparaît jamais sur le ticket.

import { useEffect, useMemo, useState } from "react";
import { badgeStockPicker } from "@/lib/badge-stock-picker";
import { ctsVersChf } from "@/lib/caisse";
import type { ItemRecherche } from "./panier";

type Produit = { id: string; titre: string; marque: string; handle: string; actif: boolean; url: string | null; image: string; order_unit: number | null };
type Variante = {
  id: string;
  titre: string;
  sku: string;
  barcode: string;
  prix_cts: number | null;
  compare_at_cts: number | null;
  inventory_policy: "DENY" | "CONTINUE" | null;
  stock: number | null;
  image: string;
};
type Reco = { id: string; titre: string; marque: string; url: string | null; image: string; prix_min_cts: number | null; prix_max_cts: number | null };

export default function DetailArticle({
  productId,
  varianteId,
  onFermer,
  onAjouter,
  onChercher,
}: {
  productId: string;
  varianteId?: string | null;          // variante à mettre en évidence
  onFermer: () => void;
  onAjouter: (item: ItemRecherche) => void;
  onChercher: (texte: string) => void; // relance la recherche de la caisse
}) {
  const [produit, setProduit] = useState<Produit | null>(null);
  const [variantes, setVariantes] = useState<Variante[]>([]);
  const [recos, setRecos] = useState<Reco[] | null>(null);
  const [chargeReco, setChargeReco] = useState(false);
  const [erreur, setErreur] = useState("");
  const [filtre, setFiltre] = useState("");
  const [enStockDabord, setEnStockDabord] = useState(false);
  const [ajoute, setAjoute] = useState<string | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onFermer]);

  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const res = await fetch(`/api/caisse/articles/produit?productId=${encodeURIComponent(productId)}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur Shopify");
        if (annule) return;
        setProduit(json.produit);
        setVariantes(json.variantes ?? []);
      } catch (e) {
        if (!annule) setErreur((e as Error).message);
      }
    })();
    return () => { annule = true; };
  }, [productId]);

  async function chargerRecos() {
    setChargeReco(true);
    try {
      const res = await fetch(`/api/caisse/articles/produit?productId=${encodeURIComponent(productId)}&reco=1`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur Shopify");
      setRecos(json.recommandations ?? []);
      if (json.erreur_reco) setErreur(json.erreur_reco);
    } catch (e) {
      setErreur((e as Error).message);
      setRecos([]);
    } finally {
      setChargeReco(false);
    }
  }

  const visibles = useMemo(() => {
    const f = filtre.trim().toLowerCase();
    let liste = f ? variantes.filter((v) => `${v.titre} ${v.sku} ${v.barcode}`.toLowerCase().includes(f)) : variantes;
    if (enStockDabord) liste = [...liste].sort((a, b) => (b.stock ?? -1e9) - (a.stock ?? -1e9));
    return liste;
  }, [variantes, filtre, enStockDabord]);

  const nbEnStock = variantes.filter((v) => (v.stock ?? 0) > 0).length;
  const stockTotal = variantes.reduce((s, v) => s + Math.max(v.stock ?? 0, 0), 0);

  function versItem(v: Variante): ItemRecherche {
    const p = produit as Produit;
    return {
      id: v.id,
      productId: p.id,
      sku: v.sku,
      barcode: v.barcode,
      variant: v.titre ? `${p.titre} / ${v.titre}` : p.titre,
      price: ((v.prix_cts ?? 0) / 100).toFixed(2),
      compareAtPrice: v.compare_at_cts ? (v.compare_at_cts / 100).toFixed(2) : null,
      stock: v.stock,
      inventoryPolicy: v.inventory_policy,
      productUrl: p.url ?? "",
      variantImage: v.image,
      productHandle: p.handle,
      productTitle: p.titre,
      variantTitle: v.titre,
      vendor: p.marque,
      productImage: p.image,
      orderUnit: p.order_unit,
    };
  }

  return (
    <div className="fixed inset-0 z-[45] bg-black/75 flex items-center justify-center p-4" onClick={onFermer}>
      <div className="w-full max-w-4xl max-h-[92vh] bg-[#2a2d31] text-white rounded-2xl p-4 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-start gap-3">
          <div className="flex gap-3 items-start min-w-0">
            {produit?.image && (
              <span className="w-16 h-16 shrink-0 bg-white rounded-lg flex items-center justify-center overflow-hidden">
                <img src={produit.image} alt="" className="max-h-full max-w-full object-contain" />
              </span>
            )}
            <div className="min-w-0">
              <div className="text-xl font-semibold leading-tight">{produit?.titre ?? "Chargement…"}</div>
              {produit && (
                <div className="text-sm opacity-70">
                  {produit.marque} · {variantes.length} variante(s) · {nbEnStock} en stock ({stockTotal} pce)
                  {produit.order_unit ? ` · vendu par ${produit.order_unit}` : ""}
                </div>
              )}
              {produit && !produit.actif && <div className="text-sm text-[#ff8a8a]">Fiche non active dans Shopify : pas vendable en caisse.</div>}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {produit?.url && (
              <a href={produit.url} target="_blank" rel="noreferrer" className="px-3 h-10 rounded-lg bg-[#1f2125] hover:bg-[#33373c] flex items-center text-sm">
                ↗ jardin-confort.ch
              </a>
            )}
            <button onClick={onFermer} className="text-2xl px-2">✕</button>
          </div>
        </div>

        {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}

        {variantes.length > 6 && (
          <div className="flex gap-2 items-center">
            <input
              value={filtre}
              onChange={(e) => setFiltre(e.target.value)}
              placeholder="Filtrer les variantes (coloris, SKU…)"
              name="f-caisse-detail-filtre"
              autoComplete="new-password"
              data-form-type="other"
              className="flex-1 h-10 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]"
            />
            <label className="flex items-center gap-2 text-sm whitespace-nowrap">
              <input type="checkbox" checked={enStockDabord} onChange={(e) => setEnStockDabord(e.target.checked)} />
              En stock d&apos;abord
            </label>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-1">
          {visibles.map((v) => {
            const b = badgeStockPicker(v.stock, v.inventory_policy);
            const solde = v.compare_at_cts !== null && v.prix_cts !== null && v.compare_at_cts > v.prix_cts;
            return (
              <div
                key={v.id}
                className={`rounded-lg px-2 py-1.5 grid grid-cols-[2.75rem_1fr_auto_auto_3rem] gap-3 items-center ${v.id === varianteId ? "bg-[#17324a]" : "bg-[#1f2125]"}`}
              >
                <span className="w-11 h-11 bg-white rounded-md flex items-center justify-center overflow-hidden">
                  {v.image && <img src={v.image} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate">{v.titre || produit?.titre}</span>
                  <span className="block text-xs opacity-60">{v.sku}{v.barcode ? ` · ${v.barcode}` : ""}</span>
                </span>
                <span className="text-right tabular-nums whitespace-nowrap">
                  {solde && <span className="line-through opacity-50 text-xs mr-1">{ctsVersChf(v.compare_at_cts as number)}</span>}
                  {v.prix_cts !== null ? ctsVersChf(v.prix_cts) : "—"}
                </span>
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ background: b.couleur + "33", color: b.couleur }}>
                  {b.texte}
                </span>
                <button
                  disabled={!produit?.actif}
                  onClick={() => { onAjouter(versItem(v)); setAjoute(v.id); }}
                  title="Ajouter au panier"
                  className="h-10 rounded-lg bg-[#2B8AD1] font-bold disabled:opacity-30"
                >
                  {ajoute === v.id ? "✓" : "+"}
                </button>
              </div>
            );
          })}
          {produit && visibles.length === 0 && <div className="opacity-60 text-center py-4">Aucune variante.</div>}
        </div>

        {/* Recommandations : uniquement sur demande (un appel Shopify de plus). */}
        <div className="border-t border-[#3a3d42] pt-3">
          {recos === null ? (
            <button onClick={() => void chargerRecos()} disabled={chargeReco} className="h-11 px-4 rounded-lg bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-50">
              {chargeReco ? "Chargement…" : "✨ Articles recommandés (compléments et produits proches)"}
            </button>
          ) : recos.length === 0 ? (
            <div className="text-sm opacity-60">Shopify ne propose pas de recommandation pour ce produit.</div>
          ) : (
            <>
              <div className="text-sm opacity-70 mb-2">✨ Recommandés par Shopify — un clic lance la recherche sur ce produit</div>
              <div className="grid grid-cols-4 lg:grid-cols-6 gap-2">
                {recos.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => onChercher(r.titre)}
                    className="text-left rounded-lg bg-[#1f2125] hover:bg-[#33373c] p-1.5 flex flex-col gap-1"
                  >
                    <span className="aspect-square bg-white rounded-md flex items-center justify-center overflow-hidden">
                      {r.image && <img src={r.image} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />}
                    </span>
                    <span className="text-xs leading-tight line-clamp-2">{r.titre}</span>
                    <span className="text-xs opacity-70 tabular-nums">
                      {r.prix_min_cts !== null && (r.prix_min_cts === r.prix_max_cts ? ctsVersChf(r.prix_min_cts) : `dès ${ctsVersChf(r.prix_min_cts)}`)}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
