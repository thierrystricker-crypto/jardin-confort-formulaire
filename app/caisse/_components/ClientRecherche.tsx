"use client";

// Fenêtre de recherche client de la caisse.
// Même moteur que l'annuaire du dashboard (search_clients_relevance : multi-mots,
// sans accents, téléphone, société), par la route légère /api/caisse/clients —
// sans le comptage des documents qui rendait /api/clients lent (plusieurs
// secondes). L'état de la recherche reste toujours visible.
// « 👁 Fiche » ouvre la VRAIE fiche client du dashboard dans la fenêtre
// (achats, offres, commandes, factures) — aucune page client recopiée.

import { useEffect, useRef, useState } from "react";
import type { ClientPanier } from "./panier";
import { CSS_SANS_AUTOFILL, useChampSansMemoire } from "./champ";

type ClientTrouve = {
  id: number;
  numero_client?: string | null;
  nom?: string | null;
  prenom?: string | null;
  societe?: string | null;
  email?: string | null;
  tel1?: string | null;
  rue?: string | null;
  npa?: string | null;
  ville?: string | null;
  nb_offres?: number;
  nb_commandes_internes?: number;
  nb_commandes_shopify?: number;
  nb_factures_winbiz?: number;
};

export function libelleClient(c: ClientTrouve): string {
  const nom = [c.prenom, c.nom].filter(Boolean).join(" ");
  return [c.societe, nom].filter(Boolean).join(" — ") || c.numero_client || `Client ${c.id}`;
}

function emailAffichable(e: string | null | undefined): string {
  // Une adresse « sans-email. » est générée : jamais affichée.
  return e && !e.toLowerCase().startsWith("sans-email.") ? e : "";
}

type Props = {
  actuel: ClientPanier;
  onChoisir: (c: ClientPanier) => void;
  onFermer: () => void;
};

export default function ClientRecherche({ actuel, onChoisir, onFermer }: Props) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<ClientTrouve[]>([]);
  const [etat, setEtat] = useState<"vide" | "recherche" | "pret" | "erreur">("vide");
  const [erreur, setErreur] = useState("");
  const [fiche, setFiche] = useState<ClientTrouve | null>(null);
  const [creation, setCreation] = useState(false);
  const champ = useRef<HTMLInputElement>(null);
  const sansMemoire = useChampSansMemoire();

  useEffect(() => {
    champ.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (fiche) setFiche(null);
      else if (creation) setCreation(false);
      else onFermer();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [fiche, creation, onFermer]);

  // La fiche créée dans l'annuaire (iframe) revient ici et devient le client du ticket.
  useEffect(() => {
    if (!creation) return;
    const m = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data as { type?: string; client?: ClientTrouve };
      if (d?.type !== "jc-client-cree" || !d.client?.id) return;
      onChoisir({ id: d.client.id, libelle: libelleClient(d.client) });
    };
    window.addEventListener("message", m);
    return () => window.removeEventListener("message", m);
  }, [creation, onChoisir]);

  useEffect(() => {
    const terme = q.trim();
    if (terme.length < 2) {
      setRes([]);
      setEtat("vide");
      return;
    }
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      setEtat("recherche");
      try {
        const r = await fetch(`/api/caisse/clients?q=${encodeURIComponent(terme)}`, { signal: ctrl.signal });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "Erreur de recherche");
        setRes((j.clients ?? []) as ClientTrouve[]);
        setEtat("pret");
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        setErreur((e as Error).message);
        setEtat("erreur");
      }
    }, 250);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const choisir = (c: ClientTrouve) => onChoisir({ id: c.id, libelle: libelleClient(c) });

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onFermer}>
      <style>{CSS_SANS_AUTOFILL}</style>
      <div className="w-full max-w-5xl h-[85vh] bg-[#2a2d31] text-white rounded-2xl p-4 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center gap-3">
          <div className="text-lg font-semibold">{fiche ? `Fiche — ${libelleClient(fiche)}` : creation ? "Nouveau client" : "Client du ticket"}</div>
          <div className="flex gap-2">
            {creation && <button onClick={() => setCreation(false)} className="px-4 h-10 rounded-lg bg-[#1f2125]">← Recherche</button>}
            {!fiche && !creation && (
              <button onClick={() => setCreation(true)} className="px-4 h-10 rounded-lg bg-[#2C7E3F] font-semibold">➕ Nouveau client</button>
            )}
            {fiche && (
              <>
                <button onClick={() => setFiche(null)} className="px-4 h-10 rounded-lg bg-[#1f2125]">← Résultats</button>
                <button onClick={() => choisir(fiche)} className="px-4 h-10 rounded-lg bg-[#2C7E3F] font-semibold">Choisir ce client</button>
              </>
            )}
            {!fiche && actuel && (
              <button onClick={() => onChoisir(null)} className="px-4 h-10 rounded-lg bg-[#1f2125]">Repasser en client de passage</button>
            )}
            <button onClick={onFermer} className="px-3 h-10 text-xl">✕</button>
          </div>
        </div>

        {creation ? (
          // Le formulaire « Nouveau client » de l'annuaire, tel quel (doublons, adresse
          // Google, e-mail) : une seule façon de créer un client. À l'enregistrement,
          // la fiche est choisie pour le ticket.
          <iframe
            src={`/dashboard/clients?nouveau=1&cadre=caisse${q.trim() ? `&nom=${encodeURIComponent(q.trim())}` : ""}`}
            className="flex-1 w-full rounded-lg bg-white"
            title="Nouveau client"
          />
        ) : fiche ? (
          // La fiche du dashboard, telle quelle : achats, offres, commandes, factures.
          <iframe src={`/dashboard/clients/${fiche.id}?cadre=caisse`} className="flex-1 w-full rounded-lg bg-white" title="Fiche client" />
        ) : (
          <>
            <input
              ref={champ}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              {...sansMemoire}
              placeholder="Nom, prénom, société, e-mail, téléphone, NPA…"
              className="h-14 rounded-xl bg-[#1f2125] border border-[#3a3d42] px-4 text-lg outline-none focus:border-[#2B8AD1]"
            />
            <div className="text-sm opacity-80 h-5">
              {etat === "vide" && "Tape au moins 2 caractères."}
              {etat === "recherche" && "Recherche en cours…"}
              {etat === "pret" && `${res.length} client(s) trouvé(s)${res.length === 25 ? " — affine la recherche pour voir les autres" : ""}`}
              {etat === "erreur" && <span className="text-[#ff8a8a]">{erreur}</span>}
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1">
              {res.map((c) => {
                const nbDocs = (c.nb_offres ?? 0) + (c.nb_commandes_internes ?? 0) + (c.nb_commandes_shopify ?? 0) + (c.nb_factures_winbiz ?? 0);
                return (
                  <div key={c.id} className="rounded-lg bg-[#1f2125] px-3 py-2 grid grid-cols-[1fr_auto] gap-3 items-center">
                    <div className="min-w-0">
                      <div className="font-semibold truncate">
                        {libelleClient(c)} <span className="opacity-50 font-normal text-sm">{c.numero_client}</span>
                      </div>
                      <div className="text-sm opacity-75 truncate">
                        {[c.rue, [c.npa, c.ville].filter(Boolean).join(" "), emailAffichable(c.email), c.tel1].filter(Boolean).join(" · ")}
                      </div>
                      {nbDocs > 0 && (
                        <div className="text-xs opacity-60">
                          {c.nb_commandes_internes ? `${c.nb_commandes_internes} commande(s) · ` : ""}
                          {c.nb_offres ? `${c.nb_offres} offre(s) · ` : ""}
                          {c.nb_commandes_shopify ? `${c.nb_commandes_shopify} web · ` : ""}
                          {c.nb_factures_winbiz ? `${c.nb_factures_winbiz} facture(s)` : ""}
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => setFiche(c)} className="px-3 h-10 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">👁 Fiche</button>
                      <button onClick={() => choisir(c)} className="px-4 h-10 rounded-lg bg-[#2B8AD1] font-semibold">Choisir</button>
                    </div>
                  </div>
                );
              })}
            </div>
            {etat === "pret" && res.length === 0 ? (
              <button onClick={() => setCreation(true)} className="h-14 rounded-xl bg-[#2C7E3F] font-semibold text-lg">
                ➕ Créer « {q.trim()} » comme nouveau client
              </button>
            ) : (
              <button onClick={() => setCreation(true)} className="h-11 rounded-xl border border-[#2C7E3F] text-[#7fd18b] hover:bg-[#2C7E3F] hover:text-white font-semibold">
                ➕ Client absent ? Créer un nouveau client
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
