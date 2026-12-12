"use client";

// « ✨ Va bien avec » du formulaire d'offre (12.12.2026).
//
// Fenêtre ouverte À LA DEMANDE depuis une ligne de l'offre ou un résultat de
// recherche : les articles que Shopify recommande pour ce produit (compléments
// d'abord, puis produits connexes — même source que la caisse,
// lib/recommandations-produits.ts). Rien ne s'affiche tout seul.
//
// Deux niveaux, dans la même fenêtre :
//   - la liste des produits recommandés (image, nom, marque, prix) ;
//   - un clic ouvre les VARIANTES du produit, avec prix, stock et délai, lues
//     par /api/shopify-search?produit=… : exactement les mêmes objets que ceux
//     de la recherche. L'ajout passe par la fonction onAdd du parent
//     (addShopifyItem), donc par le circuit normal : promo, vente par multiple,
//     délai, rabais.
//
// Écran interne uniquement : le stock affiché ici ne va sur aucun document
// client (règle absolue n° 1). La fenêtre n'écrit rien elle-même.
//
// Pas d'aria-modal="true" : le style global de DraftFormulaire remet
// margin/padding à revert-layer sous [role=dialog][aria-modal=true].

import React, { useEffect, useMemo, useState } from "react";
import { badgeStockPicker } from "@/lib/badge-stock-picker";
import { ctsVersChf } from "@/lib/caisse";
import { enPromo, titreProduit, titreVariante } from "@/lib/picker-groupes";
import type { PickerEtenduItem } from "@/components/ShopifyPickerEtendu";

export type SourceVaBienAvec = {
  productId?: string; // connu sur un résultat de recherche
  variantId?: string; // seul identifiant d'une ligne d'offre
  titre: string;
};

type Reco = {
  id: string;
  titre: string;
  marque: string;
  url: string | null;
  image: string;
  prix_min_cts: number | null;
  prix_max_cts: number | null;
};

type Props<T extends PickerEtenduItem> = {
  source: SourceVaBienAvec;
  onClose: () => void;
  onAdd: (item: T) => void;
  flashId: string | null;
};

const SEUIL_FILTRE = 12; // au-delà, un champ pour filtrer les variantes

function normaliser(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

export default function VaBienAvecOffre<T extends PickerEtenduItem>({ source, onClose, onAdd, flashId }: Props<T>) {
  const [recos, setRecos] = useState<Reco[] | null>(null);
  const [erreur, setErreur] = useState("");
  const [ouvert, setOuvert] = useState<Reco | null>(null);
  const [variantes, setVariantes] = useState<T[] | null>(null);
  const [erreurVariantes, setErreurVariantes] = useState("");
  const [filtre, setFiltre] = useState("");
  const [ajouts, setAjouts] = useState<Record<string, number>>({});

  const { productId, variantId } = source;

  // Les recommandations du produit d'origine.
  useEffect(() => {
    const controller = new AbortController();
    setRecos(null);
    setErreur("");
    setOuvert(null);
    setAjouts({});
    (async () => {
      try {
        const param = productId
          ? `productId=${encodeURIComponent(productId)}`
          : `variantId=${encodeURIComponent(variantId ?? "")}`;
        const res = await fetch(`/api/recommandations?${param}`, { cache: "no-store", signal: controller.signal });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur Shopify");
        setRecos(json.recommandations ?? []);
        if (json.erreur_reco) setErreur(json.erreur_reco);
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setRecos([]);
        setErreur((e as Error).message || "Erreur inconnue");
      }
    })();
    return () => controller.abort();
  }, [productId, variantId]);

  // Les variantes du produit ouvert.
  const idOuvert = ouvert?.id ?? null;
  useEffect(() => {
    setVariantes(null);
    setErreurVariantes("");
    setFiltre("");
    if (!idOuvert) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/shopify-search?produit=${encodeURIComponent(idOuvert)}`, { cache: "no-store", signal: controller.signal });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur Shopify");
        setVariantes((json.items ?? []) as T[]);
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setVariantes([]);
        setErreurVariantes((e as Error).message || "Erreur inconnue");
      }
    })();
    return () => controller.abort();
  }, [idOuvert]);

  // Échap : revient à la liste, puis ferme. En phase de capture, pour passer
  // avant la vue étendue du picker si la fenêtre est ouverte par-dessus elle.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (idOuvert) setOuvert(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [idOuvert, onClose]);

  // Défilement de la page bloqué tant que la fenêtre est ouverte.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  const variantesVisibles = useMemo(() => {
    if (!variantes) return [];
    const mots = normaliser(filtre).split(/\s+/).filter(Boolean);
    if (!mots.length) return variantes;
    return variantes.filter((v) => {
      const texte = normaliser(`${v.variant} ${v.sku}`);
      return mots.every((m) => texte.includes(m));
    });
  }, [variantes, filtre]);

  function ajouter(item: T) {
    onAdd(item);
    setAjouts((a) => ({ ...a, [item.id]: (a[item.id] ?? 0) + 1 }));
  }

  const nbAjouts = Object.values(ajouts).reduce((s, n) => s + n, 0);

  return (
    <div className="jcv-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="jcv-panel" role="dialog" aria-label="Va bien avec - articles recommandés">
        <div className="jcv-head">
          <div className="jcv-head-texte">
            <div className="jcv-title">✨ Va bien avec</div>
            <div className="jcv-source">{source.titre}</div>
          </div>
          <div className="jcv-head-right">
            {nbAjouts > 0 && <span className="jcv-ajouts">✓ {nbAjouts} ajouté{nbAjouts > 1 ? "s" : ""}</span>}
            <button type="button" className="jcv-btn" onClick={onClose} title="Fermer (Echap)">Fermer ✕</button>
          </div>
        </div>

        <div className="jcv-body">
          {/* ── Niveau 1 : les produits recommandés ── */}
          {!ouvert && recos === null && (
            <div className="jcv-hint"><span className="jcv-spinner" /> Chargement des recommandations…</div>
          )}
          {!ouvert && recos !== null && recos.length === 0 && (
            <div className="jcv-hint">
              {erreur ? `Recommandations indisponibles : ${erreur}` : "Shopify ne propose aucun article pour ce produit."}
            </div>
          )}
          {!ouvert && recos !== null && recos.length > 0 && (
            <>
              <div className="jcv-aide">Un clic ouvre l&apos;article : variantes, stock et ajout à l&apos;offre.</div>
              <div className="jcv-grid">
                {recos.map((r) => (
                  <button type="button" key={r.id} className="jcv-card jcv-card-produit" onClick={() => setOuvert(r)}>
                    <span className="jcv-img">{r.image ? <img src={r.image} alt="" loading="lazy" /> : null}</span>
                    <span className="jcv-info">
                      {r.marque && <span className="jcv-marque">{r.marque}</span>}
                      <span className="jcv-nom">{r.titre}</span>
                      {r.prix_min_cts !== null && (
                        <span className="jcv-prix">
                          {r.prix_min_cts === r.prix_max_cts ? `CHF ${ctsVersChf(r.prix_min_cts)}` : `dès CHF ${ctsVersChf(r.prix_min_cts)}`}
                        </span>
                      )}
                    </span>
                    <span className="jcv-voir">Voir les variantes</span>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ── Niveau 2 : les variantes d'un produit ── */}
          {ouvert && (
            <>
              <div className="jcv-fil">
                <button type="button" className="jcv-btn" onClick={() => setOuvert(null)}>← Retour aux suggestions</button>
                <span className="jcv-fil-titre">{ouvert.titre}</span>
                {ouvert.url && (
                  <a href={ouvert.url} target="_blank" rel="noopener noreferrer" className="jcv-lien">Ouvrir sur la boutique</a>
                )}
                {variantes !== null && variantes.length > SEUIL_FILTRE && (
                  <input
                    className="jcv-filtre"
                    placeholder={`Filtrer les ${variantes.length} variantes…`}
                    value={filtre}
                    onChange={(e) => setFiltre(e.target.value)}
                    autoComplete="new-password"
                    name="f-va-bien-avec"
                    data-form-type="other"
                  />
                )}
              </div>
              {variantes === null && (
                <div className="jcv-hint"><span className="jcv-spinner" /> Chargement des variantes…</div>
              )}
              {variantes !== null && variantes.length === 0 && (
                <div className="jcv-hint">
                  {erreurVariantes ? `Variantes indisponibles : ${erreurVariantes}` : "Aucune variante trouvée pour ce produit."}
                </div>
              )}
              {variantes !== null && variantes.length > 0 && variantesVisibles.length === 0 && (
                <div className="jcv-hint">Aucune variante ne correspond à « {filtre} ».</div>
              )}
              {variantesVisibles.length > 0 && (
                <div className="jcv-grid">
                  {variantesVisibles.map((item) => {
                    const b = badgeStockPicker(item.stock, item.inventoryPolicy);
                    const promo = enPromo(item);
                    const nb = ajouts[item.id] ?? 0;
                    return (
                      <div key={item.id} className={`jcv-card${flashId === item.id ? " jcv-flash" : ""}`}>
                        <div className="jcv-img">{item.variantImage ? <img src={item.variantImage} alt="" loading="lazy" /> : null}</div>
                        <div className="jcv-info">
                          <div className="jcv-nom">{titreVariante(item) || titreProduit(item)}</div>
                          <div className="jcv-sku">{item.sku || "—"}</div>
                          <div className="jcv-prix">
                            {promo && <span className="jcv-prix-barre">CHF {item.compareAtPrice}</span>}
                            <span style={promo ? { color: "#dc2626" } : undefined}>CHF {item.price}</span>
                          </div>
                          <div className="jcv-pill" style={{ background: b.couleur }}>{b.texte}</div>
                          {/* Délai : même règle que la ligne et les pickers (CONTINUE à 0 seulement). */}
                          {item.stock !== null && item.stock < 1 && item.inventoryPolicy === "CONTINUE"
                            && item.delaiLivraison && item.delaiLivraison !== "Sur commande" && (
                            <div className="jcv-delai">Délai {item.delaiLivraison}</div>
                          )}
                          {item.orderUnit && item.orderUnit > 1 ? (
                            <div className="jcv-unite">Vente par {item.orderUnit} pièces (même couleur)</div>
                          ) : null}
                        </div>
                        <div className="jcv-actions">
                          {nb > 0 && <span className="jcv-deja">✓ ×{nb}</span>}
                          <button type="button" className="jcv-add" onClick={() => ajouter(item)}>+ Ajouter</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <style jsx global>{`
        .jcv-overlay {
          position: fixed; inset: 0; z-index: 950;
          background: rgba(0,0,0,0.6);
          display: flex; align-items: center; justify-content: center;
          padding: 18px;
        }
        .jcv-panel {
          width: 100%; max-width: 1100px; max-height: 92vh;
          background: var(--bg); color: var(--text);
          border: 1px solid var(--border-2); border-radius: 16px;
          display: flex; flex-direction: column; overflow: hidden;
          box-shadow: 0 20px 60px rgba(0,0,0,0.45);
        }
        .jcv-head { display: flex; align-items: flex-start; gap: 16px; padding: 16px 20px 12px; border-bottom: 1px solid var(--border); background: var(--card); }
        .jcv-head-texte { flex: 1; min-width: 0; }
        .jcv-title { font-size: 18px; font-weight: 800; }
        .jcv-source { font-size: 13px; color: var(--text-muted); margin-top: 2px; word-break: break-word; }
        .jcv-head-right { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
        .jcv-ajouts { font-size: 13px; font-weight: 700; color: var(--ok); white-space: nowrap; }
        .jcv-btn { border: 1px solid var(--border-2); background: transparent; color: var(--text); border-radius: 10px; padding: 8px 12px; cursor: pointer; font-size: 13px; font-weight: 600; white-space: nowrap; }
        .jcv-btn:hover { background: var(--card-2); }

        .jcv-body { flex: 1; overflow-y: auto; padding: 16px 20px 24px; }
        .jcv-aide { font-size: 13px; color: var(--text-muted); margin-bottom: 12px; }
        .jcv-hint { padding: 28px 4px; color: var(--text-muted); font-size: 14px; display: flex; align-items: center; justify-content: center; gap: 10px; text-align: center; }
        .jcv-spinner { width: 16px; height: 16px; border: 2px solid var(--border-2); border-top-color: var(--accent); border-radius: 50%; animation: jcv-spin 0.8s linear infinite; display: inline-block; }
        @keyframes jcv-spin { to { transform: rotate(360deg); } }

        .jcv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
        .jcv-card {
          position: relative; display: flex; flex-direction: column;
          background: var(--card); border: 1px solid var(--border-2); border-radius: 14px;
          overflow: hidden; text-align: left; color: var(--text);
          transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
        }
        .jcv-card:hover { border-color: var(--accent); }
        .jcv-card-produit { cursor: pointer; font: inherit; padding: 0; }
        .jcv-card-produit:hover { transform: translateY(-2px); box-shadow: 0 6px 18px rgba(0,0,0,0.25); }
        .jcv-card.jcv-flash { border-color: #4ade80; box-shadow: 0 0 0 2px rgba(74,222,128,0.35); }
        .jcv-img { background: #fff; height: 150px; display: flex; align-items: center; justify-content: center; padding: 10px; }
        .jcv-img img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
        .jcv-info { padding: 10px 12px 8px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
        .jcv-marque { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-dim); }
        .jcv-nom { font-size: 14px; font-weight: 700; line-height: 1.3; word-break: break-word; }
        .jcv-sku { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--text-muted); }
        .jcv-prix { font-size: 16px; font-weight: 800; margin-top: 2px; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
        .jcv-prix-barre { font-size: 12px; font-weight: 500; color: #9CA3AF; text-decoration: line-through; }
        .jcv-pill { align-self: flex-start; margin-top: 4px; color: #fff; border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 700; }
        .jcv-delai { font-size: 12px; color: var(--text-muted); }
        .jcv-unite { font-size: 12px; font-weight: 600; color: #3b82f6; }
        .jcv-voir { padding: 8px 12px; border-top: 1px solid var(--border); font-size: 12px; font-weight: 600; color: var(--accent); }
        .jcv-actions { display: flex; align-items: center; gap: 8px; padding: 8px 12px 10px; border-top: 1px solid var(--border); }
        .jcv-add { margin-left: auto; background: var(--accent); color: #fff; border: none; border-radius: 10px; padding: 7px 14px; font-size: 13px; font-weight: 700; cursor: pointer; }
        .jcv-add:hover { background: var(--accent-h); }
        .jcv-deja { font-size: 12px; font-weight: 700; color: var(--ok); }

        .jcv-fil { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
        .jcv-fil-titre { font-size: 16px; font-weight: 800; }
        .jcv-lien { font-size: 12px; color: var(--text-muted); text-decoration: underline; }
        .jcv-panel input.jcv-filtre {
          width: 240px; margin-left: auto; font-size: 13px; padding: 7px 10px;
          border: 1px solid var(--border-2); border-radius: 10px;
          background: var(--card-2); color: var(--text);
        }

        @media (max-width: 700px) {
          .jcv-overlay { padding: 0; }
          .jcv-panel { border-radius: 0; max-height: 100vh; height: 100%; }
          .jcv-grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
          .jcv-panel input.jcv-filtre { width: 100%; margin-left: 0; }
        }
      `}</style>
    </div>
  );
}
