"use client";

// Écran de déverrouillage de la caisse : choix du vendeur puis code à 4 chiffres.
// Pavé tactile (écran du poste caisse) ET clavier (chiffres, Retour arrière, Entrée).

import { useCallback, useEffect, useState } from "react";

export type VendeurPublic = { id: number; prenom: string; a_un_code: boolean; bloque_jusqua: string | null };
export type SessionCaissePublique = { vendeur_id: number; prenom: string; admin: boolean };

type Props = {
  vendeurs: VendeurPublic[];
  initialisation: boolean;
  onDeverrouille: (s: SessionCaissePublique) => void;
};

export default function Deverrouillage({ vendeurs, initialisation, onDeverrouille }: Props) {
  const [choisi, setChoisi] = useState<VendeurPublic | null>(null);
  const [code, setCode] = useState("");
  const [erreur, setErreur] = useState("");
  const [envoi, setEnvoi] = useState(false);

  const valider = useCallback(
    async (c: string) => {
      if (!choisi || c.length !== 4 || envoi) return;
      setEnvoi(true);
      setErreur("");
      try {
        const res = await fetch("/api/caisse/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vendeur_id: choisi.id, code: c }),
        });
        const json = await res.json();
        if (!res.ok) {
          setErreur(
            json.essais_restants !== undefined
              ? `${json.error} — encore ${json.essais_restants} essai(s)`
              : json.error || "Erreur"
          );
          setCode("");
          return;
        }
        onDeverrouille(json.session as SessionCaissePublique);
      } catch {
        setErreur("Connexion impossible");
      } finally {
        setEnvoi(false);
      }
    },
    [choisi, envoi, onDeverrouille]
  );

  const taper = useCallback((chiffre: string) => {
    setErreur("");
    setCode((c) => (c.length >= 4 ? c : c + chiffre));
  }, []);

  // 4 chiffres saisis → validation (hors du setState : pas de double envoi).
  useEffect(() => {
    if (code.length === 4) void valider(code);
  }, [code, valider]);

  useEffect(() => {
    if (!choisi) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) taper(e.key);
      else if (e.key === "Backspace") setCode((c) => c.slice(0, -1));
      else if (e.key === "Escape") {
        setChoisi(null);
        setCode("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choisi, taper]);

  return (
    <div className="min-h-screen bg-[#1f2125] text-white flex flex-col items-center justify-center p-6 gap-6">
      <div className="text-2xl font-semibold">🧾 Caisse — qui encaisse ?</div>

      {initialisation && (
        <div className="max-w-md text-center text-sm bg-[#3a2f12] border border-[#E67E22] rounded-xl p-3">
          Aucun code administrateur n&apos;est encore défini.{" "}
          <a href="/caisse/vendeurs" className="underline font-semibold">
            Définir les codes des vendeurs
          </a>
        </div>
      )}

      {!choisi ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 w-full max-w-xl">
          {vendeurs.map((v) => (
            <button
              key={v.id}
              disabled={!v.a_un_code}
              onClick={() => {
                setChoisi(v);
                setCode("");
                setErreur("");
              }}
              className="h-24 rounded-2xl bg-[#2a2d31] hover:bg-[#33373c] text-xl font-semibold disabled:opacity-40 disabled:cursor-not-allowed border border-[#3a3d42]"
            >
              {v.prenom}
              {!v.a_un_code && <div className="text-xs font-normal opacity-80">pas de code</div>}
              {v.bloque_jusqua && <div className="text-xs font-normal text-[#ff8a8a]">bloqué</div>}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4">
          <div className="text-lg">
            <span className="font-semibold">{choisi.prenom}</span>, ton code :
          </div>
          <div className="flex gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className={`w-5 h-5 rounded-full border-2 border-white ${i < code.length ? "bg-white" : ""}`}
              />
            ))}
          </div>
          <div className="h-5 text-sm text-[#ff8a8a]">{erreur}</div>
          <div className="grid grid-cols-3 gap-3 select-none" style={{ touchAction: "manipulation" }}>
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((c) => (
              <button
                key={c}
                onPointerDown={(e) => { e.preventDefault(); taper(c); }}
                className="w-20 h-20 rounded-2xl bg-[#2a2d31] hover:bg-[#33373c] text-3xl font-semibold"
              >
                {c}
              </button>
            ))}
            <button
              onClick={() => {
                setChoisi(null);
                setCode("");
              }}
              className="w-20 h-20 rounded-2xl bg-[#2a2d31] hover:bg-[#33373c] text-sm"
            >
              ← Retour
            </button>
            <button
              onPointerDown={(e) => { e.preventDefault(); taper("0"); }}
              className="w-20 h-20 rounded-2xl bg-[#2a2d31] hover:bg-[#33373c] text-3xl font-semibold"
            >
              0
            </button>
            <button
              onPointerDown={(e) => { e.preventDefault(); setCode((c) => c.slice(0, -1)); }}
              className="w-20 h-20 rounded-2xl bg-[#2a2d31] hover:bg-[#33373c] text-2xl"
            >
              ⌫
            </button>
          </div>
        </div>
      )}

      <div className="flex gap-4 text-sm opacity-70">
        <a href="/caisse/tickets" className="underline">Derniers tickets</a>
        <a href="/dashboard" className="underline">← Dashboard</a>
      </div>
    </div>
  );
}
