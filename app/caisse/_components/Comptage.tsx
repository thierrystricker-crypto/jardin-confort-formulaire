"use client";

// Comptage de la caisse par coupure (C4, 30.11.2026) : billets à gauche,
// pièces à droite, total en direct. Entrée = coupure suivante.
// Le total qui fait foi est recalculé par la base (caisse_comptage_total).

import { useRef } from "react";
import { ctsVersChf } from "@/lib/caisse";
import { COUPURES, totalComptage, type Comptage as ComptageT, type Coupure } from "@/lib/caisse-tiroir";
import { useChampSansMemoire } from "./champ";

type Props = {
  valeur: ComptageT;
  onChange: (c: ComptageT) => void;
  autoFocus?: boolean;
};

export default function Comptage({ valeur, onChange, autoFocus }: Props) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const total = totalComptage(valeur);

  function changer(c: Coupure, texte: string) {
    const n = texte.trim() === "" ? 0 : Number(texte);
    if (!Number.isInteger(n) || n < 0 || n > 100000) return;
    const suivant = { ...valeur };
    if (n === 0) delete suivant[String(c.cts)];
    else suivant[String(c.cts)] = n;
    onChange(suivant);
  }

  function suivant(i: number) {
    refs.current[i + 1]?.focus();
    refs.current[i + 1]?.select();
  }

  const colonne = (billet: boolean) => (
    <div className="flex flex-col gap-1">
      <div className="text-xs uppercase opacity-60 mb-1">{billet ? "Billets" : "Pièces"}</div>
      {COUPURES.map((c, i) =>
        c.billet === billet ? (
          <LigneCoupure
            key={c.cts}
            coupure={c}
            nombre={valeur[String(c.cts)] ?? 0}
            onChange={(t) => changer(c, t)}
            onSuivant={() => suivant(i)}
            refInput={(el) => { refs.current[i] = el; }}
            autoFocus={autoFocus && i === 0}
          />
        ) : null
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-4">
        {colonne(true)}
        {colonne(false)}
      </div>
      <div className="flex justify-between items-baseline rounded-lg bg-[#1f2125] px-3 py-2">
        <span className="opacity-70">Total compté</span>
        <span className="text-2xl font-bold">CHF {ctsVersChf(total)}</span>
      </div>
    </div>
  );
}

function LigneCoupure({
  coupure,
  nombre,
  onChange,
  onSuivant,
  refInput,
  autoFocus,
}: {
  coupure: Coupure;
  nombre: number;
  onChange: (texte: string) => void;
  onSuivant: () => void;
  refInput: (el: HTMLInputElement | null) => void;
  autoFocus?: boolean;
}) {
  const champ = useChampSansMemoire();
  return (
    <label className="grid grid-cols-[64px_80px_1fr] items-center gap-2 text-sm">
      <span className="text-right font-semibold">{coupure.libelle}</span>
      <input
        {...champ}
        ref={refInput}
        autoFocus={autoFocus}
        inputMode="numeric"
        value={nombre === 0 ? "" : String(nombre)}
        placeholder="0"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSuivant();
          }
        }}
        className="h-9 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-2 text-right outline-none focus:border-[#2B8AD1]"
      />
      <span className="text-right opacity-70 tabular-nums">{nombre ? ctsVersChf(nombre * coupure.cts) : ""}</span>
    </label>
  );
}
