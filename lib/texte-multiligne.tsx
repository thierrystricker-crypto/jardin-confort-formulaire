// lib/texte-multiligne.tsx
//
// Retours a la ligne saisis dans le formulaire (09.12.2026) : lignes commentaire
// et libelles des services personnalises. Le texte est enregistre tel quel, avec
// ses "\n" ; chaque document l'affiche en passant par avecRetours, qui pose un
// <br /> par retour. Un texte sans retour ressort inchange : les anciens
// documents ne bougent pas. Aucune regle CSS n'est touchee (pas de white-space),
// donc la mise en page des cellules reste celle d'avant.
//
// L'export WinBiz n'est pas concerne : champSain y remplace deja toute fin de
// ligne par un espace.

import { Fragment, type ReactNode } from "react";

export function avecRetours(texte: string | null | undefined): ReactNode {
  const t = texte ?? "";
  if (!t.includes("\n")) return t;
  return t.split(/\r?\n/).map((ligne, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {ligne}
    </Fragment>
  ));
}
