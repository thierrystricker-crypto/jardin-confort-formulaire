"use client";

// Derniers tickets de la caisse : ceux du jour (ou d'une date), recherche par
// numéro ou client. Pour chaque ticket : voir / réimprimer (DUPLICATA),
// « Retour / annulation » (rappelle le ticket dans le panier de la caisse, toutes
// les lignes en négatif), relance de la sortie de stock si elle a échoué.
// Accessible caisse verrouillée (réimpression) ; le rappel exige ensuite le code.

import { useCallback, useEffect, useState } from "react";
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
};

function aujourdhui(): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(new Date());
}

const LIBELLE_TYPE: Record<string, string> = { vente: "Vente", retour: "Retour", echange: "Échange", annulation: "Annulation" };

export default function PageTickets() {
  const [jour, setJour] = useState(aujourdhui());
  const [q, setQ] = useState("");
  const [ventes, setVentes] = useState<VenteListe[]>([]);
  const [charge, setCharge] = useState(false);
  const [message, setMessage] = useState("");

  const charger = useCallback(async () => {
    setCharge(true);
    try {
      const params = q.trim() ? `q=${encodeURIComponent(q.trim())}` : `jour=${jour}`;
      const res = await fetch(`/api/caisse/ventes?${params}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur");
      setVentes(json.ventes ?? []);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setCharge(false);
    }
  }, [jour, q]);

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

  const totalJour = ventes.reduce((s, v) => s + v.total_cts, 0);

  return (
    <div className="min-h-screen bg-[#1f2125] text-white p-4 flex flex-col gap-3">
      <div className="flex items-center gap-3 flex-wrap">
        <a href="/caisse" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">← Caisse</a>
        <span className="text-xl font-semibold">Derniers tickets</span>
        <input type="date" value={jour} onChange={(e) => setJour(e.target.value)} disabled={Boolean(q.trim())} className="h-10 rounded-lg bg-[#2a2d31] px-3 disabled:opacity-40" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° TKT-… ou nom / société du client" className="h-10 rounded-lg bg-[#2a2d31] px-3 flex-1 min-w-60 outline-none" />
        {charge && <span className="opacity-70 text-sm">Chargement…</span>}
      </div>
      {message && <div className="text-sm rounded-lg bg-[#2a2d31] px-3 py-2">{message}</div>}
      {!q.trim() && (
        <div className="text-sm opacity-80">
          {ventes.length} ticket(s) · solde du jour CHF {ctsVersChf(totalJour)} (tickets de test compris le cas échéant)
        </div>
      )}

      <div className="flex flex-col gap-1">
        {ventes.map((v) => {
          const client = v.client_snapshot
            ? [v.client_snapshot.societe, [v.client_snapshot.prenom, v.client_snapshot.nom].filter(Boolean).join(" ")].filter(Boolean).join(" — ")
            : "";
          const stockKo = v.stock_statut === "erreur" || v.stock_statut === "partiel";
          return (
            <div key={v.id} className="rounded-lg bg-[#2a2d31] px-3 py-2 flex items-center gap-3 flex-wrap">
              <span className="font-semibold w-48">{v.numero}</span>
              <span className="w-36 text-sm opacity-80">
                {new Date(v.payee_at).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short" })}
              </span>
              <span className={`w-24 text-sm ${v.type !== "vente" ? "text-[#ff8a8a]" : ""}`}>{LIBELLE_TYPE[v.type] ?? v.type}</span>
              <span className="w-24 text-sm">{v.vendeur_prenom}</span>
              <span className="flex-1 text-sm truncate opacity-90">{client || <span className="opacity-50">passage</span>}</span>
              <span className={`w-28 text-right font-semibold ${v.total_cts < 0 ? "text-[#ff6b6b]" : ""}`}>{ctsVersChf(v.total_cts)}</span>
              <div className="flex gap-2">
                <button onClick={() => window.open(`/caisse/ticket/${v.id}`, "_blank")} className="px-3 h-9 rounded-lg bg-[#1f2125] hover:bg-[#33373c] text-sm">🧾 Voir / imprimer</button>
                {v.type === "vente" || v.type === "echange" ? (
                  <button onClick={() => rappeler(v)} className="px-3 h-9 rounded-lg bg-[#5a2222] hover:bg-[#6d2828] text-sm">↩ Retour / annuler</button>
                ) : null}
                {stockKo && (
                  <button onClick={() => void relancerStock(v.id)} className="px-3 h-9 rounded-lg bg-[#E67E22] text-black text-sm font-semibold">Relancer le stock</button>
                )}
              </div>
            </div>
          );
        })}
        {!charge && ventes.length === 0 && <div className="opacity-60">Aucun ticket.</div>}
      </div>
    </div>
  );
}
