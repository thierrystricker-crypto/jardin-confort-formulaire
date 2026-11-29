"use client";

// Derniers tickets de la caisse : ceux du jour (ou d'une date), recherche par
// numéro ou client. Pour chaque ticket : voir / réimprimer (DUPLICATA),
// « Retour / annulation » (rappelle le ticket dans le panier de la caisse, toutes
// les lignes en négatif), relance de la sortie de stock si elle a échoué.
// Accessible caisse verrouillée (réimpression) ; le rappel exige ensuite le code.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { CLE_RAPPEL } from "../_components/panier";

type VenteListe = {
  id: string;
  numero: string;
  serie: string;
  type: string;
  vente_origine_id: string | null;
  vendeur_prenom: string;
  client_snapshot: { nom?: string | null; prenom?: string | null; societe?: string | null } | null;
  total_cts: number;
  stock_statut: string;
  payee_at: string;
  nature: "emporter" | "fiche"; // fiche = paiement de commande CMD-, HORS chiffre d'affaires
};

function aujourdhui(): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(new Date());
}

const LIBELLE_TYPE: Record<string, string> = { vente: "Vente", retour: "Retour", echange: "Échange", annulation: "Annulation", paiement_fiche: "Paiement fiche" };

type Tri = "date_desc" | "date_asc" | "montant_desc" | "montant_asc" | "numero" | "vendeur" | "client";
const TRIS: [Tri, string][] = [
  ["date_desc", "Date ↓ (récents d'abord)"],
  ["date_asc", "Date ↑"],
  ["montant_desc", "Montant ↓"],
  ["montant_asc", "Montant ↑"],
  ["numero", "N° de ticket"],
  ["vendeur", "Vendeur"],
  ["client", "Client"],
];

function nomClient(v: VenteListe): string {
  const c = v.client_snapshot;
  return c ? [c.societe, [c.prenom, c.nom].filter(Boolean).join(" ")].filter(Boolean).join(" — ") : "";
}

export default function PageTickets() {
  const [jour, setJour] = useState(aujourdhui());
  const [au, setAu] = useState(aujourdhui());
  const [q, setQ] = useState("");
  const [vendeur, setVendeur] = useState("");
  const [type, setType] = useState("");
  const [nature, setNature] = useState<"" | "emporter" | "fiche">("");
  const [tri, setTri] = useState<Tri>("date_desc");
  const [tronque, setTronque] = useState(false);
  const [ventes, setVentes] = useState<VenteListe[]>([]);
  const [charge, setCharge] = useState(false);
  const [message, setMessage] = useState("");

  const charger = useCallback(async () => {
    setCharge(true);
    try {
      const params = q.trim() ? `q=${encodeURIComponent(q.trim())}` : `jour=${jour}&au=${au < jour ? jour : au}`;
      const res = await fetch(`/api/caisse/ventes?${params}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur");
      setVentes(json.ventes ?? []);
      setTronque(Boolean(json.tronque));
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setCharge(false);
    }
  }, [jour, au, q]);

  useEffect(() => {
    const t = window.setTimeout(() => void charger(), 300);
    return () => window.clearTimeout(t);
  }, [charger]);

  async function relancerStock(id: string) {
    const res = await fetch(`/api/caisse/ventes/${id}/stock`, { method: "POST" });
    const json = await res.json();
    setMessage(res.ok ? `Sortie de stock : ${json.stock?.stock_statut}` : json.error || "Erreur");
    void charger();
  }

  function rappeler(v: VenteListe) {
    try { window.localStorage.setItem(CLE_RAPPEL, v.id); } catch { /* ignore */ }
    window.location.href = "/caisse";
  }

  // Vendeurs présents dans la période chargée (la liste suit la période).
  const vendeurs = useMemo(() => [...new Set(ventes.map((v) => v.vendeur_prenom))].sort((a, b) => a.localeCompare(b, "fr")), [ventes]);

  const affichees = useMemo(() => {
    const liste = ventes.filter(
      (v) => (!vendeur || v.vendeur_prenom === vendeur) && (!type || v.type === type) && (!nature || v.nature === nature)
    );
    const cmp: Record<Tri, (a: VenteListe, b: VenteListe) => number> = {
      date_desc: (a, b) => b.payee_at.localeCompare(a.payee_at),
      date_asc: (a, b) => a.payee_at.localeCompare(b.payee_at),
      montant_desc: (a, b) => b.total_cts - a.total_cts,
      montant_asc: (a, b) => a.total_cts - b.total_cts,
      numero: (a, b) => a.numero.localeCompare(b.numero, "fr", { numeric: true }),
      vendeur: (a, b) => a.vendeur_prenom.localeCompare(b.vendeur_prenom, "fr") || b.payee_at.localeCompare(a.payee_at),
      client: (a, b) => (nomClient(a) || "~").localeCompare(nomClient(b) || "~", "fr") || b.payee_at.localeCompare(a.payee_at),
    };
    return [...liste].sort(cmp[tri]);
  }, [ventes, vendeur, type, nature, tri]);

  const totalJour = affichees.reduce((s, v) => s + v.total_cts, 0);
  // La comptable sépare TOUJOURS les deux : ventes à l'emporter (CA) et paiements fiche (hors CA).
  const emporter = affichees.filter((v) => v.nature === "emporter");
  const fiches = affichees.filter((v) => v.nature === "fiche");
  const somme = (l: VenteListe[]) => l.reduce((s, v) => s + v.total_cts, 0);
  const choix = "h-10 rounded-lg bg-[#2a2d31] px-3 outline-none";

  return (
    <div className="min-h-screen bg-[#1f2125] text-white p-4 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        <a href="/caisse" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">← Caisse</a>
        <span className="text-xl font-semibold">Derniers tickets</span>
        <label className="flex items-center gap-1 text-sm opacity-90">du
          <input type="date" value={jour} onChange={(e) => { setJour(e.target.value); if (au < e.target.value) setAu(e.target.value); }} disabled={Boolean(q.trim())} className={`${choix} disabled:opacity-40`} />
        </label>
        <label className="flex items-center gap-1 text-sm opacity-90">au
          <input type="date" value={au} min={jour} onChange={(e) => setAu(e.target.value)} disabled={Boolean(q.trim())} className={`${choix} disabled:opacity-40`} />
        </label>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° TKT-… ou nom / société du client" className={`${choix} flex-1 min-w-60`} />
        {charge && <span className="opacity-70 text-sm">Chargement…</span>}
      </div>
      <div className="flex items-center gap-3 flex-wrap text-sm">
        <select value={vendeur} onChange={(e) => setVendeur(e.target.value)} className={choix}>
          <option value="">Tous les vendeurs</option>
          {vendeurs.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)} className={choix}>
          <option value="">Tous les types</option>
          {Object.entries(LIBELLE_TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={nature} onChange={(e) => setNature(e.target.value as "" | "emporter" | "fiche")} className={choix}>
          <option value="">Toutes natures</option>
          <option value="emporter">🛍 Ventes à l&apos;emporter (CA)</option>
          <option value="fiche">💳 Paiements fiche (hors CA)</option>
        </select>
        <select value={tri} onChange={(e) => setTri(e.target.value as Tri)} className={choix}>
          {TRIS.map(([k, l]) => <option key={k} value={k}>Tri : {l}</option>)}
        </select>
        {(vendeur || type || nature || tri !== "date_desc") && (
          <button onClick={() => { setVendeur(""); setType(""); setNature(""); setTri("date_desc"); }} className="underline opacity-80">Réinitialiser</button>
        )}
      </div>
      {tronque && (
        <div className="text-sm rounded-lg bg-[#5a3a12] px-3 py-2">⚠ Plus de 1000 tickets sur la période : seuls les 1000 plus récents sont chargés. Réduis la période.</div>
      )}
      {message && <div className="text-sm rounded-lg bg-[#2a2d31] px-3 py-2">{message}</div>}
      {!q.trim() && (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="rounded-xl bg-[#1a3324] border border-[#2C7E3F] px-4 py-2">
              <div className="text-xs uppercase tracking-wide opacity-80">🛍 Ventes à l&apos;emporter — chiffre d&apos;affaires</div>
              <div className="text-2xl font-bold tabular-nums">CHF {ctsVersChf(somme(emporter))}</div>
              <div className="text-xs opacity-70">{emporter.length} ticket(s), retours et annulations déduits</div>
            </div>
            <div className="rounded-xl bg-[#17324a] border border-[#2B8AD1] px-4 py-2">
              <div className="text-xs uppercase tracking-wide opacity-80">💳 Paiements fiche — HORS chiffre d&apos;affaires</div>
              <div className="text-2xl font-bold tabular-nums">CHF {ctsVersChf(somme(fiches))}</div>
              <div className="text-xs opacity-70">{fiches.length} ticket(s) · acomptes et soldes de commandes CMD-</div>
            </div>
            <div className="rounded-xl bg-[#2a2d31] px-4 py-2">
              <div className="text-xs uppercase tracking-wide opacity-80">Total encaissé</div>
              <div className="text-2xl font-bold tabular-nums">CHF {ctsVersChf(totalJour)}</div>
              <div className="text-xs opacity-70">
                {affichees.length} ticket(s){affichees.length !== ventes.length ? ` sur ${ventes.length}` : ""} · {au > jour ? "période" : "jour"}{vendeur ? ` · ${vendeur}` : ""}
              </div>
            </div>
          </div>
          {affichees.some((v) => v.serie === "TEST") && (
            <div className="text-xs opacity-60">Des tickets de la série TEST sont compris dans ces montants.</div>
          )}
        </div>
      )}

      <div className="flex flex-col gap-1">
        {affichees.map((v) => {
          const client = nomClient(v);
          const stockKo = v.stock_statut === "erreur" || v.stock_statut === "partiel";
          return (
            <div key={v.id} className="rounded-lg bg-[#2a2d31] px-3 py-2 flex items-center gap-3 flex-wrap">
              <span className="font-semibold w-48">{v.numero}</span>
              <span className="w-36 text-sm opacity-80">
                {new Date(v.payee_at).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short" })}
              </span>
              <span className={`w-28 text-sm ${v.type === "paiement_fiche" ? "text-[#7fb8e6]" : v.type !== "vente" ? "text-[#ff8a8a]" : ""}`}>{LIBELLE_TYPE[v.type] ?? v.type}{v.nature === "fiche" && v.type !== "paiement_fiche" ? " (fiche)" : ""}</span>
              <span className="w-24 text-sm">{v.vendeur_prenom}</span>
              <span className="flex-1 text-sm truncate opacity-90">{client || <span className="opacity-50">passage</span>}</span>
              <span className={`w-28 text-right font-semibold ${v.total_cts < 0 ? "text-[#ff6b6b]" : ""}`}>{ctsVersChf(v.total_cts)}</span>
              <div className="flex gap-2">
                <button onClick={() => window.open(`/caisse/ticket/${v.id}`, "_blank")} className="px-3 h-9 rounded-lg bg-[#1f2125] hover:bg-[#33373c] text-sm">🧾 Voir / imprimer</button>
                {v.type === "vente" || v.type === "echange" || v.type === "paiement_fiche" ? (
                  <button onClick={() => rappeler(v)} className="px-3 h-9 rounded-lg bg-[#5a2222] hover:bg-[#6d2828] text-sm">↩ Retour / annuler</button>
                ) : null}
                {stockKo && (
                  <button onClick={() => void relancerStock(v.id)} className="px-3 h-9 rounded-lg bg-[#E67E22] text-black text-sm font-semibold">Relancer le stock</button>
                )}
              </div>
            </div>
          );
        })}
        {!charge && affichees.length === 0 && <div className="opacity-60">Aucun ticket.</div>}
      </div>
    </div>
  );
}
