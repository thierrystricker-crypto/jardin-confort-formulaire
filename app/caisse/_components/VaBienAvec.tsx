"use client";

// « ✨ Va bien avec » (30.11.2026) — fenêtre ouverte À LA DEMANDE depuis une
// ligne du panier ou un produit de la recherche : les articles recommandés par
// Shopify pour ce produit (compléments d'abord, puis produits connexes : ceux
// choisis à la main dans Search & Discovery passent avant les suggestions
// automatiques). Rien ne s'affiche tout seul dans le panier.
// Un clic sur un article ouvre son détail (variantes, prix, stock, « + ») par-
// dessus cette fenêtre ; en le fermant, on revient ici.

import { useEffect, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";

type Reco = { id: string; titre: string; marque: string; url: string | null; image: string; prix_min_cts: number | null; prix_max_cts: number | null };

type Props = {
  productId: string;
  titre: string;
  masque: boolean;             // le détail d'un article est ouvert par-dessus : Échap le ferme, pas nous
  onFermer: () => void;
  onOuvrir: (productId: string) => void;
};

export default function VaBienAvec({ productId, titre, masque, onFermer, onOuvrir }: Props) {
  const [recos, setRecos] = useState<Reco[] | null>(null);
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    if (masque) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [masque, onFermer]);

  useEffect(() => {
    let annule = false;
    setRecos(null);
    setErreur("");
    (async () => {
      try {
        const res = await fetch(`/api/caisse/articles/produit?productId=${encodeURIComponent(productId)}&reco=seul`, { cache: "no-store" });
        const json = await res.json();
        if (annule) return;
        if (!res.ok) throw new Error(json.error || "Erreur Shopify");
        setRecos(json.recommandations ?? []);
        if (json.erreur_reco) setErreur(json.erreur_reco);
      } catch (e) {
        if (!annule) {
          setRecos([]);
          setErreur((e as Error).message);
        }
      }
    })();
    return () => { annule = true; };
  }, [productId]);

  return (
    <div className="fixed inset-0 z-40 bg-black/70 flex items-center justify-center p-4" onClick={onFermer}>
      <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto bg-[#2a2d31] rounded-2xl p-5 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div>
            <div className="text-lg font-semibold">✨ Va bien avec</div>
            <div className="text-sm opacity-70">{titre}</div>
          </div>
          <button onClick={onFermer} className="ml-auto px-3 py-1.5 rounded-lg bg-[#1f2125]">✕</button>
        </div>

        {recos === null && <div className="opacity-70 py-6 text-center">Chargement…</div>}
        {recos !== null && recos.length === 0 && (
          <div className="opacity-70 py-6 text-center">
            {erreur ? `Recommandations indisponibles : ${erreur}` : "Shopify ne propose aucun article pour ce produit."}
          </div>
        )}
        {recos !== null && recos.length > 0 && (
          <>
            <div className="text-sm opacity-60">Un clic ouvre l&apos;article : variantes, stock et ajout au panier.</div>
            <div className="grid grid-cols-3 lg:grid-cols-4 gap-2">
              {recos.map((r) => (
                <button
                  key={r.id}
                  onClick={() => onOuvrir(r.id)}
                  className="text-left rounded-xl bg-[#1f2125] hover:bg-[#33373c] p-2 flex flex-col gap-1"
                >
                  <span className="aspect-square bg-white rounded-lg flex items-center justify-center overflow-hidden p-1">
                    {r.image && <img src={r.image} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />}
                  </span>
                  <span className="text-sm font-semibold leading-tight line-clamp-2">{r.titre}</span>
                  <span className="text-xs opacity-60">{r.marque}</span>
                  <span className="text-sm tabular-nums">
                    {r.prix_min_cts !== null &&
                      (r.prix_min_cts === r.prix_max_cts ? ctsVersChf(r.prix_min_cts) : `dès ${ctsVersChf(r.prix_min_cts)}`)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
