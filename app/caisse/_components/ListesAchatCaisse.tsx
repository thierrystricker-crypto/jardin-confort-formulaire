"use client";

// Listes d'achat depuis la caisse (29.11.2026).
//   - CreerListeAchat : le panier devient une liste d'achat (POST /api/listes-achat,
//     la route existante) — elle est aussitôt disponible dans l'onglet « 🛒 Liste
//     d'achat » du formulaire d'offre et sur /dashboard/listes-achat.
//   - ChoisirListeAchat : une liste préparée à l'avance (ou un modèle ⭐) est
//     chargée dans le panier, prix et stock relus chez Shopify À L'INSTANT.
// Aucune nouvelle table, aucune nouvelle règle : celles des listes (doc 20)
// s'appliquent — pas de prix stocké pour un article Shopify, un modèle n'est
// jamais consommé.

import { useEffect, useMemo, useState } from "react";
import { ctsVersChf, type LigneCaisse } from "@/lib/caisse";
import type { ListeAchat } from "@/lib/listes-achat";
import { lignesVersListe, listeVersLignes, type EtatArticle } from "./panier";
import { CSS_SANS_AUTOFILL, useChampSansMemoire } from "./champ";

function Cadre({ titre, onFermer, large, children }: { titre: string; onFermer: () => void; large?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onFermer();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onFermer]);
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onFermer}>
      <style>{CSS_SANS_AUTOFILL}</style>
      <div
        className={`w-full ${large ? "max-w-3xl h-[80vh]" : "max-w-md"} bg-[#2a2d31] text-white rounded-2xl p-5 flex flex-col gap-3`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex justify-between items-center">
          <div className="text-lg font-semibold">{titre}</div>
          <button onClick={onFermer} className="text-xl px-2">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ── Panier → nouvelle liste d'achat ──────────────────────────────────────────
export function CreerListeAchat({
  lignes,
  vendeur,
  client,
  onCree,
  onFermer,
}: {
  lignes: LigneCaisse[];
  vendeur: string;
  client: string | null;
  onCree: (r: { nom: string; viderPanier: boolean }) => void;
  onFermer: () => void;
}) {
  const heure = new Date().toLocaleTimeString("fr-CH", { timeZone: "Europe/Zurich", hour: "2-digit", minute: "2-digit" });
  const [nom, setNom] = useState(`🧾 Caisse · ${client || vendeur} · ${heure}`);
  const [modele, setModele] = useState(false);
  const [notes, setNotes] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState("");
  const sansMemoire = useChampSansMemoire();
  const { lignes: lignesListe, ignorees } = useMemo(() => lignesVersListe(lignes), [lignes]);
  const avecRabais = lignes.some((l) => l.qty > 0 && l.rabais_ligne_cts !== 0);

  async function creer(viderPanier: boolean) {
    if (!nom.trim() || !lignesListe.length) return;
    setEnvoi(true);
    setErreur("");
    try {
      const res = await fetch("/api/listes-achat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nom: nom.trim(), cree_par: vendeur, lignes: lignesListe, notes: notes.trim() || null, est_modele: modele }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur");
      onCree({ nom: nom.trim(), viderPanier });
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setEnvoi(false);
    }
  }

  return (
    <Cadre titre="🛒 Créer une liste d'achat avec ce panier" onFermer={onFermer}>
      <div className="text-sm opacity-80">
        {lignesListe.length} référence(s). La liste sera disponible dans le formulaire d&apos;offre (onglet « 🛒 Liste d&apos;achat ») et
        dans « Listes d&apos;achat » du dashboard.
      </div>
      <input value={nom} onChange={(e) => setNom(e.target.value)} {...sansMemoire} className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]" />
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={2}
        placeholder="Notes (facultatif)"
        className="rounded-lg bg-[#1f2125] border border-[#3a3d42] p-3 outline-none focus:border-[#2B8AD1]"
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={modele} onChange={(e) => setModele(e.target.checked)} />
        ⭐ Modèle (combo vendu souvent — jamais consommé, toujours rechargeable)
      </label>
      {(avecRabais || ignorees > 0) && (
        <div className="text-xs text-[#f4c27a]">
          {avecRabais && "Les rabais ne passent pas : une liste ne stocke pas de prix, ils sont relus au moment de faire l'offre. "}
          {ignorees > 0 && `${ignorees} ligne(s) de retour ignorée(s).`}
        </div>
      )}
      {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => void creer(false)} disabled={envoi || !nom.trim() || !lignesListe.length} className="h-12 rounded-xl bg-[#1f2125] disabled:opacity-40">
          Créer et garder le panier
        </button>
        <button onClick={() => void creer(true)} disabled={envoi || !nom.trim() || !lignesListe.length} className="h-12 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40">
          Créer et vider le panier
        </button>
      </div>
    </Cadre>
  );
}

// ── Liste d'achat → panier ───────────────────────────────────────────────────
export function ChoisirListeAchat({
  onCharger,
  onFermer,
}: {
  onCharger: (r: { nom: string; lignes: LigneCaisse[]; ecartees: string[]; sansPrix: number }) => void;
  onFermer: () => void;
}) {
  const [listes, setListes] = useState<ListeAchat[]>([]);
  const [etat, setEtat] = useState<"charge" | "pret" | "erreur">("charge");
  const [erreur, setErreur] = useState("");
  const [filtre, setFiltre] = useState("");
  const [ouverte, setOuverte] = useState<ListeAchat | null>(null);
  const [chargement, setChargement] = useState(false);
  const sansMemoire = useChampSansMemoire();

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/listes-achat?statut=ouverte", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur");
        setListes(json.listes ?? []);
        setEtat("pret");
      } catch (e) {
        setErreur((e as Error).message);
        setEtat("erreur");
      }
    })();
  }, []);

  const visibles = useMemo(() => {
    const f = filtre.trim().toLowerCase();
    return f ? listes.filter((l) => `${l.nom} ${l.cree_par ?? ""}`.toLowerCase().includes(f)) : listes;
  }, [listes, filtre]);

  async function charger(liste: ListeAchat) {
    setChargement(true);
    setErreur("");
    try {
      const ids = liste.lignes.filter((l) => l.variant_id).map((l) => (String(l.variant_id).startsWith("gid://") ? String(l.variant_id) : `gid://shopify/ProductVariant/${l.variant_id}`));
      let etats: Record<string, EtatArticle> = {};
      if (ids.length) {
        const res = await fetch("/api/caisse/articles/etat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ variantIds: ids }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Lecture Shopify impossible");
        etats = json.articles ?? {};
      }
      const r = listeVersLignes(liste.lignes, etats);
      onCharger({ nom: liste.nom, ...r });
    } catch (e) {
      setErreur((e as Error).message);
    } finally {
      setChargement(false);
    }
  }

  return (
    <Cadre titre={ouverte ? `🛒 ${ouverte.nom}` : "🛒 Charger une liste d'achat"} onFermer={onFermer} large>
      {!ouverte ? (
        <>
          <input
            autoFocus
            value={filtre}
            onChange={(e) => setFiltre(e.target.value)}
            placeholder="Filtrer par nom ou vendeur…"
            {...sansMemoire}
            className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none focus:border-[#2B8AD1]"
          />
          <div className="text-sm opacity-70">
            {etat === "charge" && "Chargement…"}
            {etat === "pret" && `${visibles.length} liste(s) — modèles ⭐ en premier`}
            {etat === "erreur" && <span className="text-[#ff8a8a]">{erreur}</span>}
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
            {visibles.map((l) => (
              <button key={l.id} onClick={() => setOuverte(l)} className="text-left rounded-lg bg-[#1f2125] hover:bg-[#33373c] px-3 py-2">
                <div className="font-semibold">
                  {l.est_modele && "⭐ "}
                  {l.nom}
                </div>
                <div className="text-sm opacity-70">
                  {l.nb_articles} article(s) · {l.cree_par || "—"} · {new Date(l.updated_at).toLocaleDateString("fr-CH")}
                </div>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
            {ouverte.lignes.map((l, i) => (
              <div key={i} className="rounded-lg bg-[#1f2125] px-3 py-2 grid grid-cols-[2.5rem_1fr_auto] gap-2 items-baseline">
                <span className="text-right font-bold">{l.qty}×</span>
                <span className="min-w-0">
                  <span className="block truncate">
                    {l.titre || l.sku}
                    {l.variante_titre && <span className="opacity-70"> / {l.variante_titre}</span>}
                  </span>
                  <span className="block text-xs opacity-60">
                    {l.fournisseur} · {l.sku}
                    {l.statut_fiche && l.statut_fiche !== "ACTIVE" ? ` · fiche ${l.statut_fiche}` : ""}
                  </span>
                </span>
                <span className="text-sm opacity-70 whitespace-nowrap">
                  {l.variant_id ? "prix du jour" : l.prix ? ctsVersChf(Math.round(l.prix * 100)) : "prix à saisir"}
                </span>
              </div>
            ))}
          </div>
          {ouverte.notes && <div className="text-sm opacity-80 italic">{ouverte.notes}</div>}
          {erreur && <div className="text-sm text-[#ff8a8a]">{erreur}</div>}
          <div className="flex justify-between gap-2">
            <button onClick={() => setOuverte(null)} className="h-12 px-4 rounded-xl bg-[#1f2125]">← Toutes les listes</button>
            <button onClick={() => void charger(ouverte)} disabled={chargement} className="h-12 px-6 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-40">
              {chargement ? "Lecture des prix…" : "Ajouter au panier"}
            </button>
          </div>
        </>
      )}
    </Cadre>
  );
}
