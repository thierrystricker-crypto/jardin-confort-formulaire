// app/caisse/_components/champ.ts
// Champs de saisie de la caisse SANS mémoire du navigateur.
//
// Chrome garde un historique de saisie par NOM de champ (attribut name) et le
// repropose dans une bulle — et il ignore autoComplete="off". Un nom fixe,
// même neutre (« f-xxx »), retrouve donc les anciennes recherches.
// Parade : un nom ALÉATOIRE, tiré une fois par montage du champ → Chrome n'a
// jamais d'historique pour ce nom. autoComplete="new-password" et
// data-form-type="other" écartent en plus l'autoremplissage d'adresses et les
// gestionnaires de mots de passe (même technique que le formulaire, doc 04 §5).

import { useState } from "react";

export function useChampSansMemoire() {
  const [name] = useState(() => `f-${Math.random().toString(36).slice(2, 10)}`);
  return {
    name,
    autoComplete: "new-password",
    "data-form-type": "other",
    "data-lpignore": "true",
    spellCheck: false,
  } as const;
}

/** Neutralise le fond bleu clair que Chrome pose sur un champ qu'il a rempli. */
export const CSS_SANS_AUTOFILL = `
  input:-webkit-autofill, input:-webkit-autofill:hover, input:-webkit-autofill:focus {
    -webkit-box-shadow: 0 0 0 1000px #1f2125 inset !important;
    -webkit-text-fill-color: #fff !important;
    caret-color: #fff;
  }
`;
