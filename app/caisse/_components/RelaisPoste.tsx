"use client";

// Terminal fixe piloté (C2, 30.11.2026) — réglage du poste dans « 🗄 Caisse ».
//   - Jumelage : port et jeton du relais local (fichier de config du relais sur
//     le poste de caisse), gardés dans le localStorage de CE poste seulement ;
//   - « Tester » : premier appel au relais, fait sur un clic — c'est lui qui fait
//     apparaître la demande de Chrome (« accès aux applis de cet appareil ») ;
//   - Tour du terminal : ouvrir / fermer à la main ;
//   - Série TEST : le relais n'est utilisé que si « essai réel » est coché, car il
//     débite VRAIMENT la carte.
// Le jumelage est réservé à l'administrateur ; l'état se lit par tous.

import { useEffect, useState } from "react";
import {
  appelRelais,
  enregistrerJumelage,
  lireJumelage,
  permissionLocale,
  reglerTestReel,
  testReelAutorise,
  type EtatRelais,
} from "@/lib/terminal-relais";
import { useChampSansMemoire } from "./champ";

type Orphelin = { operation_id: string; type: string; montant_cts: number; ref_number: string | null; marque_libelle: string | null; vendeur_prenom: string | null; created_at: string };

export default function RelaisPoste({ admin, serieTest }: { admin: boolean; serieTest: boolean }) {
  const [jumele, setJumele] = useState(false);
  const [port, setPort] = useState("");
  const [jeton, setJeton] = useState("");
  const [testReel, setTestReel] = useState(false);
  const [etat, setEtat] = useState<EtatRelais | null>(null);
  const [message, setMessage] = useState("");
  const [envoi, setEnvoi] = useState(false);
  const [edition, setEdition] = useState(false);
  const [orphelins, setOrphelins] = useState<Orphelin[]>([]);
  const champPort = useChampSansMemoire();
  const champJeton = useChampSansMemoire();

  useEffect(() => {
    const j = lireJumelage();
    setJumele(j !== null);
    if (j) setPort(String(j.port));
    setTestReel(testReelAutorise());
    // Paiements validés au terminal sans ticket (lu sur le serveur, pas sur le relais).
    fetch("/api/caisse/terminal?orphelins=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { orphelins?: Orphelin[] }) => setOrphelins(j.orphelins ?? []))
      .catch(() => {});
  }, []);

  async function tester() {
    setEnvoi(true);
    setMessage("");
    try {
      const e = await appelRelais<EtatRelais>("/etat");
      setEtat(e);
      setMessage(e.connecte ? "✅ Relais joignable, connecté au pilote du terminal." : "⚠ Relais joignable, mais pas (encore) connecté au pilote du terminal.");
    } catch (e) {
      setEtat(null);
      const p = await permissionLocale();
      setMessage(
        p === "denied"
          ? "✘ Chrome bloque l'accès local pour ce site : icône à gauche de l'adresse → Paramètres du site → accès aux applis de l'appareil → Autoriser, puis recharge la page."
          : `✘ ${(e as Error).message}`
      );
    } finally {
      setEnvoi(false);
    }
  }

  async function enregistrer() {
    const p = Number(port);
    if (!Number.isInteger(p) || p <= 0 || p >= 65536) return setMessage("Port invalide.");
    if (jeton.trim().length < 32) return setMessage("Jeton invalide (32 caractères au moins, voir la config du relais).");
    enregistrerJumelage({ port: p, jeton: jeton.trim() });
    setJeton("");
    setJumele(true);
    setEdition(false);
    await tester();
  }

  function oublier() {
    if (!window.confirm("Oublier le relais sur ce poste ? Le terminal fixe repassera en saisie manuelle.")) return;
    enregistrerJumelage(null);
    setJumele(false);
    setEtat(null);
    setMessage("Relais oublié sur ce poste.");
  }

  async function tour(action: "ouvrir" | "fermer") {
    setEnvoi(true);
    setMessage(action === "ouvrir" ? "Ouverture du tour…" : "Fermeture du tour… (peut prendre jusqu'à 3 minutes si le terminal la refuse d'abord)");
    try {
      const e = await appelRelais<EtatRelais>(`/tour/${action}`, { methode: "POST", corps: {}, delaiMs: 240000 });
      setEtat(e);
      setMessage(e.tour_ouvert ? "✅ Tour du terminal ouvert." : "✅ Tour du terminal fermé.");
    } catch (e) {
      setMessage(`✘ ${(e as Error).message}`);
    } finally {
      setEnvoi(false);
    }
  }

  function basculerTestReel(v: boolean) {
    if (v && !window.confirm("Essai RÉEL : en série TEST, le paiement au terminal fixe débitera vraiment la carte. 1.00 CHF, puis annulation immédiate. Continuer ?")) return;
    reglerTestReel(v);
    setTestReel(v);
  }

  const bouton = "px-3 py-1.5 rounded-lg bg-[#1f2125] hover:bg-[#33373c] disabled:opacity-50";

  return (
    <div className="text-sm rounded-lg border border-[#3a3d42] px-3 py-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="opacity-70">Terminal fixe :</span>
        <span>{jumele ? "piloté par la caisse (relais jumelé)" : "saisie manuelle (relais non jumelé sur ce poste)"}</span>
        {jumele && (
          <button className={bouton} disabled={envoi} onClick={() => void tester()}>Tester</button>
        )}
      </div>

      {etat && (
        <div className="opacity-80">
          Relais {etat.version} · pilote {etat.connecte ? "connecté" : "non connecté"} · tour{" "}
          {etat.tour_ouvert === true ? "ouvert" : etat.tour_ouvert === false ? "fermé" : "inconnu"}
          {etat.derniere_exception ? ` · dernière erreur ${etat.derniere_exception.code}` : ""}
        </div>
      )}

      {jumele && (
        <div className="flex flex-wrap gap-2">
          <button className={bouton} disabled={envoi} onClick={() => void tour("ouvrir")}>Ouvrir le tour</button>
          <button className={bouton} disabled={envoi} onClick={() => void tour("fermer")}>Fermer le tour</button>
        </div>
      )}

      {admin && (
        <>
          {!edition ? (
            <div className="flex flex-wrap gap-2">
              <button className={bouton} onClick={() => { setEdition(true); setMessage(""); }}>{jumele ? "Changer le jumelage" : "Jumeler le relais"}</button>
              {jumele && <button className={bouton} onClick={oublier}>Oublier</button>}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input
                {...champPort}
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                inputMode="numeric"
                placeholder="Port du relais"
                className="h-8 w-28 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-2 outline-none"
              />
              <input
                {...champJeton}
                type="password"
                value={jeton}
                onChange={(e) => setJeton(e.target.value)}
                placeholder="Jeton du relais"
                className="h-8 flex-1 min-w-48 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-2 outline-none"
              />
              <button className={bouton} disabled={envoi} onClick={() => void enregistrer()}>Enregistrer et tester</button>
              <button className={bouton} onClick={() => { setEdition(false); setJeton(""); }}>Annuler</button>
            </div>
          )}
          {serieTest && jumele && (
            <label className="flex items-center gap-2 text-[#ff8a8a]">
              <input type="checkbox" checked={testReel} onChange={(e) => basculerTestReel(e.target.checked)} />
              Essai RÉEL au terminal en série TEST (débite vraiment la carte)
            </label>
          )}
        </>
      )}

      {message && <div className="opacity-90">{message}</div>}

      {orphelins.length > 0 && (
        <div className="rounded-lg border border-[#c0392b] px-3 py-2 text-[#ff8a8a]">
          <div className="font-semibold">⚠ {orphelins.length} opération(s) validée(s) au terminal sans ticket (7 derniers jours)</div>
          <div className="text-xs opacity-90 mb-1">
            Le client a payé (ou a été remboursé) mais aucun ticket ne le porte : refais le ticket correspondant, ou annule
            l&apos;opération sur le terminal. Préviens l&apos;administrateur.
          </div>
          {orphelins.map((o) => (
            <div key={o.operation_id} className="text-xs">
              {new Date(o.created_at).toLocaleString("fr-CH", { timeZone: "Europe/Zurich" })} · {o.type === "reversal" ? "annulation" : "débit"} CHF{" "}
              {(o.montant_cts / 100).toFixed(2)} · {o.marque_libelle ?? "carte"} · réf. {o.ref_number ?? "?"} · {o.vendeur_prenom ?? ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
