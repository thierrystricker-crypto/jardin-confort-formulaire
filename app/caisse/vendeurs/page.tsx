"use client";

// Administration des vendeurs de la caisse : définir / changer un code à 4
// chiffres (saisi deux fois), activer / désactiver, débloquer.
// Réservé à une session caisse administrateur. Tant qu'aucun administrateur
// n'a de code (première mise en service), seul le code d'un administrateur
// peut être défini — ensuite, la porte se referme d'elle-même.

import { useCallback, useEffect, useState } from "react";

type Vendeur = { id: number; prenom: string; admin: boolean; actif: boolean; a_un_code: boolean; bloque_jusqua: string | null };

export default function PageVendeurs() {
  const [vendeurs, setVendeurs] = useState<Vendeur[]>([]);
  const [initialisation, setInitialisation] = useState(false);
  const [erreur, setErreur] = useState("");
  const [message, setMessage] = useState("");
  const [edition, setEdition] = useState<Vendeur | null>(null);
  const [code1, setCode1] = useState("");
  const [code2, setCode2] = useState("");

  const charger = useCallback(async () => {
    const res = await fetch("/api/caisse/vendeurs", { cache: "no-store" });
    const json = await res.json();
    if (!res.ok) {
      setErreur(json.error || "Erreur");
      return;
    }
    setErreur("");
    setVendeurs(json.vendeurs);
    setInitialisation(json.initialisation);
  }, []);

  useEffect(() => {
    void charger();
  }, [charger]);

  async function modifier(v: Vendeur, maj: Record<string, unknown>, texte: string) {
    const res = await fetch("/api/caisse/vendeurs", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vendeur_id: v.id, ...maj }),
    });
    const json = await res.json();
    if (!res.ok) return setMessage(json.error || "Erreur");
    setMessage(texte);
    void charger();
  }

  async function enregistrerCode() {
    if (!edition) return;
    if (!/^\d{4}$/.test(code1)) return setMessage("Le code compte exactement 4 chiffres.");
    if (code1 !== code2) return setMessage("Les deux saisies ne correspondent pas.");
    await modifier(edition, { code: code1 }, `Code de ${edition.prenom} enregistré.`);
    setEdition(null);
    setCode1("");
    setCode2("");
  }

  const visibles = initialisation ? vendeurs.filter((v) => v.admin) : vendeurs;

  return (
    <div className="min-h-screen bg-[#1f2125] text-white p-4 flex flex-col gap-3 max-w-3xl">
      <div className="flex items-center gap-3">
        <a href="/caisse" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">← Caisse</a>
        <span className="text-xl font-semibold">Vendeurs de la caisse</span>
      </div>

      {erreur && (
        <div className="rounded-lg bg-[#4a1f1f] px-3 py-2">
          {erreur} — déverrouille la caisse avec un compte administrateur, puis reviens ici.
        </div>
      )}
      {initialisation && (
        <div className="rounded-lg bg-[#3a2f12] border border-[#E67E22] px-3 py-2 text-sm">
          Première mise en service : définis d&apos;abord le code de l&apos;administrateur. Déverrouille ensuite la caisse avec
          ce code pour définir ceux des autres vendeurs.
        </div>
      )}
      {message && <div className="rounded-lg bg-[#2a2d31] px-3 py-2 text-sm">{message}</div>}

      <div className="flex flex-col gap-2">
        {visibles.map((v) => (
          <div key={v.id} className="rounded-lg bg-[#2a2d31] px-3 py-2 flex items-center gap-3 flex-wrap">
            <span className="font-semibold w-28">{v.prenom}</span>
            <span className="text-sm w-40 opacity-80">
              {v.admin ? "admin · " : ""}
              {v.a_un_code ? "code défini" : "pas de code"}
              {!v.actif ? " · désactivé" : ""}
            </span>
            {v.bloque_jusqua && <span className="text-sm text-[#ff8a8a]">bloqué</span>}
            <div className="ml-auto flex gap-2">
              <button onClick={() => { setEdition(v); setCode1(""); setCode2(""); setMessage(""); }} className="px-3 h-9 rounded-lg bg-[#2B8AD1] text-sm">
                {v.a_un_code ? "Changer le code" : "Définir le code"}
              </button>
              {!initialisation && v.bloque_jusqua && (
                <button onClick={() => void modifier(v, { debloquer: true }, `${v.prenom} débloqué.`)} className="px-3 h-9 rounded-lg bg-[#1f2125] text-sm">Débloquer</button>
              )}
              {!initialisation && (
                <button
                  onClick={() => void modifier(v, { actif: !v.actif }, `${v.prenom} ${v.actif ? "désactivé" : "réactivé"}.`)}
                  className="px-3 h-9 rounded-lg bg-[#1f2125] text-sm"
                >
                  {v.actif ? "Désactiver" : "Réactiver"}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {edition && (
        <div className="rounded-xl bg-[#2a2d31] p-4 flex flex-col gap-2 max-w-sm">
          <div className="font-semibold">Code de {edition.prenom}</div>
          <input type="password" inputMode="numeric" maxLength={4} value={code1} onChange={(e) => setCode1(e.target.value.replace(/\D/g, ""))} placeholder="4 chiffres" autoComplete="new-password" className="h-11 rounded-lg bg-[#1f2125] px-3 tracking-[0.5em] text-xl" />
          <input type="password" inputMode="numeric" maxLength={4} value={code2} onChange={(e) => setCode2(e.target.value.replace(/\D/g, ""))} onKeyDown={(e) => e.key === "Enter" && void enregistrerCode()} placeholder="Confirmer" autoComplete="new-password" className="h-11 rounded-lg bg-[#1f2125] px-3 tracking-[0.5em] text-xl" />
          <div className="flex gap-2">
            <button onClick={() => void enregistrerCode()} className="h-11 px-4 rounded-lg bg-[#2C7E3F] font-semibold">Enregistrer</button>
            <button onClick={() => setEdition(null)} className="h-11 px-4 rounded-lg bg-[#1f2125]">Annuler</button>
          </div>
        </div>
      )}
    </div>
  );
}
