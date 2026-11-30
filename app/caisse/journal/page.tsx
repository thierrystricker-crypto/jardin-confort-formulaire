"use client";

// Journal de caisse — back-office (C4, 30.11.2026). Réservé à un administrateur
// (caisse déverrouillée avec un code administrateur).
//
// Par défaut : depuis la dernière ouverture (la session en cours, chiffres
// provisoires calculés en direct) jusqu'à aujourd'hui. Avec des dates : les
// sessions fermées sur la période (date de fermeture), rapport figé, plus la
// session en cours. Totaux, une ligne par session, réimpression du ticket Z /
// rapport X, export CSV pour la comptable (sessions, paiements fiche, mouvements).
// 🔴 Séparation comptable : ventes à l'emporter = CA ; paiements fiche = hors CA.

import { useCallback, useEffect, useMemo, useState } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { LIBELLE_MOUVEMENT, aujourdhuiZurich, dateHeureZurich, type RapportCaisse } from "@/lib/caisse-tiroir";

type SessionJournal = {
  id: number;
  serie: string;
  statut: "ouverte" | "fermee";
  ouverte_at: string;
  ouverte_par_prenom: string | null;
  fond_cts: number;
  fermee_at: string | null;
  fermee_par_prenom: string | null;
  compte_cts: number | null;
  attendu_cts: number | null;
  ecart_cts: number | null;
  commentaire: string | null;
  depot_cts: number | null;
  fond_reporte_cts: number | null;
  rapport: RapportCaisse;
};

type Ouverte = { id: number; serie: string; ouverte_at: string; ouverte_par_prenom: string | null; fond_cts: number; rapport: RapportCaisse | null };

/** La session en cours, mise au format d'une ligne du journal (chiffres provisoires). */
function ligneEnCours(o: Ouverte): SessionJournal | null {
  if (!o.rapport) return null;
  return {
    id: o.id, serie: o.serie, statut: "ouverte", ouverte_at: o.ouverte_at, ouverte_par_prenom: o.ouverte_par_prenom,
    fond_cts: o.fond_cts, fermee_at: null, fermee_par_prenom: null, compte_cts: null,
    attendu_cts: Number(o.rapport.especes.attendu_cts), ecart_cts: null, commentaire: null,
    depot_cts: null, fond_reporte_cts: null, rapport: o.rapport,
  };
}

function cts(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : ctsVersChf(Number(v));
}

function canal(r: RapportCaisse, bloc: "emporter" | "fiche" | "total", c: string): number {
  const src = bloc === "total" ? r.total_par_canal : r[bloc].par_canal;
  return Number(src?.[c] ?? 0);
}

function terminal(r: RapportCaisse, bloc: "emporter" | "fiche" | "total"): number {
  return canal(r, bloc, "terminal_mobile") + canal(r, bloc, "terminal_fixe") + canal(r, bloc, "terminal");
}

/** Montant CSV : « 1234.50 » (point décimal, sans séparateur de milliers). */
function chfCsv(cts: number): string {
  return (cts / 100).toFixed(2);
}

function celluleCsv(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function telechargerCsv(nom: string, entetes: string[], lignes: (string | number | null)[][]) {
  const contenu = [entetes, ...lignes].map((l) => l.map(celluleCsv).join(";")).join("\r\n");
  // BOM : Excel ouvre l'UTF-8 (accents) correctement.
  const blob = new Blob(["﻿" + contenu], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nom;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function JournalCaisse() {
  const [du, setDu] = useState("");
  const [au, setAu] = useState(() => aujourdhuiZurich());
  // true = « depuis la dernière ouverture » : la période est posée par le serveur.
  const [depuisOuverture, setDepuisOuverture] = useState(true);
  const [serie, setSerie] = useState<"" | "TKT" | "TEST">("");
  const [fermees, setFermees] = useState<SessionJournal[]>([]);
  const [ouverte, setOuverte] = useState<Ouverte | null>(null);
  const [serieAffichee, setSerieAffichee] = useState("");
  const [erreur, setErreur] = useState("");
  const [chargement, setChargement] = useState(false);
  const [tronque, setTronque] = useState(false);

  // Session en cours (provisoire) en tête, puis les sessions fermées.
  const sessions = useMemo(() => {
    const enCours = ouverte ? ligneEnCours(ouverte) : null;
    return enCours ? [enCours, ...fermees] : fermees;
  }, [ouverte, fermees]);

  // Une seule clé de requête : changer les dates quitte le mode « depuis l'ouverture ».
  const cle = depuisOuverture ? `ouverture|${serie}` : `${du}|${au}|${serie}`;

  const charger = useCallback(async () => {
    setChargement(true);
    setErreur("");
    try {
      const q = new URLSearchParams();
      if (!depuisOuverture) {
        if (du) q.set("du", du);
        if (au) q.set("au", au);
      }
      if (serie) q.set("serie", serie);
      const res = await fetch(`/api/caisse/journal?${q.toString()}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        setErreur(json.error || "Erreur");
        setFermees([]);
        setOuverte(null);
        return;
      }
      setFermees(json.sessions ?? []);
      setOuverte(json.ouverte ?? null);
      setSerieAffichee(json.serie);
      setTronque(Boolean(json.tronque));
      // Le serveur renvoie la période appliquée : les champs l'affichent.
      if (json.du) setDu(json.du);
      if (json.au) setAu(json.au);
    } catch (e) {
      setErreur(`Connexion impossible : ${(e as Error).message}`);
    } finally {
      setChargement(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cle]);

  useEffect(() => {
    void charger();
  }, [charger]);

  const totaux = useMemo(() => {
    const t = { ca: 0, tva: 0, fiche: 0, cash: 0, terminal: 0, ecart: 0, depotFermeture: 0, depotsSession: 0, nbEcarts: 0 };
    for (const s of sessions) {
      const r = s.rapport;
      t.ca += Number(r.emporter.ca_cts);
      t.tva += Number(r.emporter.tva_cts);
      t.fiche += Number(r.fiche.total_cts);
      t.cash += canal(r, "total", "cash");
      t.terminal += terminal(r, "total");
      t.ecart += Number(s.ecart_cts ?? 0);
      if (s.ecart_cts) t.nbEcarts++;
      t.depotFermeture += Number(s.depot_cts ?? 0);
      t.depotsSession += Number(r.especes.depots_coffre_cts);
    }
    return t;
  }, [sessions]);

  function exporterSessions() {
    telechargerCsv(
      `caisse-sessions_${du}_${au}.csv`,
      [
        "Session", "Série", "Statut", "Ouverte le", "Ouverte par", "Fermée le", "Fermée par",
        "CA emporter TTC", "TVA incluse", "CA emporter HT", "Emporter cash", "Emporter terminal",
        "Paiements fiche (hors CA)", "Fiche cash", "Fiche terminal",
        "Total cash", "Terminal mobile", "Terminal fixe", "Total terminal",
        "Fond ouverture", "Apports", "Sorties", "Dépôts coffre en cours", "Attendu", "Compté", "Écart", "Commentaire",
        "Dépôt coffre fermeture", "Fond reporté",
      ],
      sessions.map((s) => {
        const r = s.rapport;
        return [
          s.id, s.serie, s.statut === "ouverte" ? "en cours (provisoire)" : "fermée",
          dateHeureZurich(s.ouverte_at), s.ouverte_par_prenom, s.fermee_at ? dateHeureZurich(s.fermee_at) : "", s.fermee_par_prenom,
          chfCsv(r.emporter.ca_cts), chfCsv(r.emporter.tva_cts), chfCsv(r.emporter.ca_cts - r.emporter.tva_cts),
          chfCsv(canal(r, "emporter", "cash")), chfCsv(terminal(r, "emporter")),
          chfCsv(r.fiche.total_cts), chfCsv(canal(r, "fiche", "cash")), chfCsv(terminal(r, "fiche")),
          chfCsv(canal(r, "total", "cash")), chfCsv(canal(r, "total", "terminal_mobile")), chfCsv(canal(r, "total", "terminal_fixe")),
          chfCsv(terminal(r, "total")),
          chfCsv(s.fond_cts), chfCsv(r.especes.apports_cts), chfCsv(r.especes.sorties_cts), chfCsv(r.especes.depots_coffre_cts),
          s.attendu_cts !== null ? chfCsv(s.attendu_cts) : "", s.compte_cts !== null ? chfCsv(s.compte_cts) : "",
          s.ecart_cts !== null ? chfCsv(s.ecart_cts) : "", s.commentaire,
          s.depot_cts !== null ? chfCsv(s.depot_cts) : "", s.fond_reporte_cts !== null ? chfCsv(s.fond_reporte_cts) : "",
        ];
      })
    );
  }

  function exporterFiches() {
    const lignes: (string | number | null)[][] = [];
    for (const s of sessions)
      for (const f of s.rapport.fiche.liste)
        lignes.push([s.id, dateHeureZurich(f.date), f.ticket, f.commande, f.tranche, f.vendeur, chfCsv(f.montant_cts)]);
    telechargerCsv(
      `caisse-paiements-fiche_${du}_${au}.csv`,
      ["Session", "Date", "Ticket", "Commande", "Tranche", "Vendeur", "Montant (hors CA)"],
      lignes
    );
  }

  function exporterMouvements() {
    const lignes: (string | number | null)[][] = [];
    for (const s of sessions)
      for (const m of s.rapport.mouvements)
        lignes.push([
          s.id, dateHeureZurich(m.date), LIBELLE_MOUVEMENT[m.type] ?? m.type, m.montant_cts ? chfCsv(m.montant_cts) : "",
          m.compte_cts !== null ? chfCsv(m.compte_cts) : "", m.attendu_cts !== null ? chfCsv(m.attendu_cts) : "",
          m.ecart_cts !== null ? chfCsv(m.ecart_cts) : "", m.motif, m.vendeur, m.poste,
        ]);
    telechargerCsv(
      `caisse-mouvements_${du}_${au}.csv`,
      ["Session", "Date", "Type", "Montant", "Compté", "Attendu", "Écart", "Motif", "Vendeur", "Poste"],
      lignes
    );
  }

  const champ = "h-10 rounded-lg bg-[#2a2d31] px-3 outline-none";
  const carte = (titre: string, valeur: string, note?: string, accent?: string) => (
    <div className="rounded-xl bg-[#2a2d31] px-4 py-3">
      <div className="text-sm opacity-70">{titre}</div>
      <div className={`text-2xl font-bold ${accent ?? ""}`}>{valeur}</div>
      {note && <div className="text-xs opacity-60">{note}</div>}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#1f2125] text-white p-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <a href="/caisse" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">← Caisse</a>
        <div className="text-lg font-semibold mr-4">📒 Journal de caisse</div>
        <label className="text-sm opacity-70">Du</label>
        <input type="date" value={du} onChange={(e) => { setDu(e.target.value); setDepuisOuverture(false); }} className={champ} />
        <label className="text-sm opacity-70">au</label>
        <input type="date" value={au} onChange={(e) => { setAu(e.target.value); setDepuisOuverture(false); }} className={champ} />
        <button
          onClick={() => setDepuisOuverture(true)}
          className={`px-3 h-10 rounded-lg ${depuisOuverture ? "bg-[#2B8AD1] font-semibold" : "bg-[#2a2d31]"}`}
          title="Session en cours, depuis sa dernière ouverture jusqu'à aujourd'hui"
        >
          Depuis la dernière ouverture
        </button>
        <select value={serie} onChange={(e) => setSerie(e.target.value as "" | "TKT" | "TEST")} className={champ}>
          <option value="">Série de cet environnement</option>
          <option value="TKT">TKT (réelle)</option>
          <option value="TEST">TEST (essais)</option>
        </select>
        <div className="ml-auto flex gap-2">
          <button onClick={exporterSessions} disabled={!sessions.length} className="px-3 h-10 rounded-lg bg-[#2B8AD1] font-semibold disabled:opacity-40">⬇ CSV sessions</button>
          <button onClick={exporterFiches} disabled={!sessions.length} className="px-3 h-10 rounded-lg bg-[#2a2d31] disabled:opacity-40">⬇ CSV paiements fiche</button>
          <button onClick={exporterMouvements} disabled={!sessions.length} className="px-3 h-10 rounded-lg bg-[#2a2d31] disabled:opacity-40">⬇ CSV mouvements</button>
        </div>
      </div>

      {erreur && (
        <div className="text-sm rounded-lg bg-[#5a2a2a] px-3 py-2">
          ⚠ {erreur} {/(verrouill|administrateur)/i.test(erreur) && <a href="/caisse" className="underline">Ouvrir la caisse</a>}
        </div>
      )}
      {serieAffichee === "TEST" && (
        <div className="text-sm rounded-lg bg-[#E67E22] text-black font-semibold px-3 py-2">Série TEST : sessions d&apos;essai, non comptables.</div>
      )}
      {tronque && <div className="text-sm rounded-lg bg-[#5a3a12] px-3 py-2">⚠ Plus de 1000 sessions : réduis la période.</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {carte("🛍 Ventes à l'emporter (CA TTC)", `CHF ${ctsVersChf(totaux.ca)}`, `TVA incluse ${ctsVersChf(totaux.tva)} · HT ${ctsVersChf(totaux.ca - totaux.tva)}`)}
        {carte("💳 Paiements fiche (hors CA)", `CHF ${ctsVersChf(totaux.fiche)}`, "Acomptes et soldes de commandes CMD-")}
        {carte("Encaissé cash / terminal", `${ctsVersChf(totaux.cash)} / ${ctsVersChf(totaux.terminal)}`, "Emporter + fiche")}
        {carte(
          "Écarts de caisse",
          `${totaux.ecart > 0 ? "+" : ""}${ctsVersChf(totaux.ecart)}`,
          `${totaux.nbEcarts} session(s) avec écart · coffre ${ctsVersChf(totaux.depotFermeture + totaux.depotsSession)}`,
          totaux.ecart === 0 ? "text-[#7fd18b]" : "text-[#f4c27a]"
        )}
      </div>

      {ouverte && (
        <div className="rounded-lg bg-[#2a2d31] px-3 py-2 text-sm">
          🟢 Session {ouverte.id} en cours depuis le {dateHeureZurich(ouverte.ouverte_at)}
          {ouverte.ouverte_par_prenom ? ` (${ouverte.ouverte_par_prenom})` : ""} · fond {ctsVersChf(ouverte.fond_cts)}
          <span className="opacity-60"> — chiffres provisoires, comptés dans les totaux ; l&apos;écart sera connu à la fermeture.</span>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl bg-[#2a2d31]">
        <table className="w-full text-sm">
          <thead className="text-left opacity-70">
            <tr>
              <th className="px-3 py-2">Session</th>
              <th className="px-3 py-2">Ouverte</th>
              <th className="px-3 py-2">Fermée</th>
              <th className="px-3 py-2 text-right">CA emporter</th>
              <th className="px-3 py-2 text-right">Fiche (hors CA)</th>
              <th className="px-3 py-2 text-right">Cash</th>
              <th className="px-3 py-2 text-right">Terminal</th>
              <th className="px-3 py-2 text-right">Attendu</th>
              <th className="px-3 py-2 text-right">Compté</th>
              <th className="px-3 py-2 text-right">Écart</th>
              <th className="px-3 py-2 text-right">Coffre</th>
              <th className="px-3 py-2">Commentaire</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {chargement && (
              <tr><td colSpan={13} className="px-3 py-4 opacity-70">Chargement…</td></tr>
            )}
            {!chargement && !sessions.length && !erreur && (
              <tr><td colSpan={13} className="px-3 py-4 opacity-70">Aucune session sur la période.</td></tr>
            )}
            {!chargement && sessions.map((s) => {
              const r = s.rapport;
              const enCours = s.statut === "ouverte";
              const ecart = s.ecart_cts ?? 0;
              const couleur = ecart === 0 ? "" : Math.abs(ecart) > 500 ? "text-[#ff6b6b]" : "text-[#f4c27a]";
              return (
                <tr key={s.id} className={`border-t border-[#3a3d42] align-top ${enCours ? "bg-[#23302a]" : ""}`}>
                  <td className="px-3 py-2 font-semibold">{s.id}{enCours && <div className="text-xs font-normal text-[#7fd18b]">🟢 en cours</div>}</td>
                  <td className="px-3 py-2">{dateHeureZurich(s.ouverte_at)}<div className="text-xs opacity-60">{s.ouverte_par_prenom}</div></td>
                  <td className="px-3 py-2">{enCours ? <span className="opacity-60">—</span> : dateHeureZurich(s.fermee_at)}<div className="text-xs opacity-60">{s.fermee_par_prenom}</div></td>
                  <td className="px-3 py-2 text-right">{ctsVersChf(r.emporter.ca_cts)}<div className="text-xs opacity-60">{r.emporter.nb_tickets} ticket(s)</div></td>
                  <td className="px-3 py-2 text-right">{ctsVersChf(r.fiche.total_cts)}<div className="text-xs opacity-60">{r.fiche.nb_tickets} ticket(s)</div></td>
                  <td className="px-3 py-2 text-right">{ctsVersChf(canal(r, "total", "cash"))}</td>
                  <td className="px-3 py-2 text-right">{ctsVersChf(terminal(r, "total"))}</td>
                  <td className="px-3 py-2 text-right">{cts(s.attendu_cts)}</td>
                  <td className="px-3 py-2 text-right">{cts(s.compte_cts)}</td>
                  <td className={`px-3 py-2 text-right font-semibold ${couleur}`}>{s.ecart_cts === null ? "—" : `${ecart > 0 ? "+" : ""}${ctsVersChf(ecart)}`}</td>
                  <td className="px-3 py-2 text-right">{ctsVersChf(Number(s.depot_cts ?? 0) + Number(r.especes.depots_coffre_cts))}</td>
                  <td className="px-3 py-2 max-w-[220px]">{s.commentaire}</td>
                  <td className="px-3 py-2">
                    <a href={`/caisse/rapport/${s.id}`} target="_blank" rel="noreferrer" className="px-2 py-1 rounded-lg bg-[#1f2125] whitespace-nowrap">
                      {enCours ? "📄 X" : "🖨 Z"}
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="text-xs opacity-60">
        Coffre = dépôts en cours de session + dépôt à la fermeture. Les montants « terminal » sont à rapprocher des relevés du terminal.
      </div>
    </div>
  );
}
