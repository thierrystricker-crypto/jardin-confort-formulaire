// app/caisse/layout.tsx
// Cadre commun à toutes les pages de la caisse (/caisse, /caisse/tickets,
// /caisse/vendeurs, /caisse/ticket/…) : un retour visuel UNIFORME sur tous les
// boutons et liens, sans toucher chaque bouton un par un.
//   - souris : éclaircissement + liseré au survol (seulement sur un écran qui
//     sait « survoler » : sur l'écran tactile de la caisse, un survol resterait
//     collé après le doigt) ;
//   - doigt ou clic : léger enfoncement à l'appui ;
//   - clavier : contour visible au focus ;
//   - bouton désactivé : curseur « interdit », aucun effet.
// Aucun effet à l'impression : le ticket n'a pas de bouton imprimé.

import type { ReactNode } from "react";

const CSS_CAISSE = `
  .jc-caisse button, .jc-caisse a[href], .jc-caisse select, .jc-caisse label:has(> input[type="checkbox"]) {
    cursor: pointer;
    transition: filter .12s ease, transform .06s ease, box-shadow .12s ease, background-color .12s ease;
  }
  @media (hover: hover) {
    .jc-caisse button:not(:disabled):hover,
    .jc-caisse a[href]:hover,
    .jc-caisse select:hover {
      filter: brightness(1.2);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .22);
    }
  }
  .jc-caisse button:not(:disabled):active {
    transform: scale(.97);
    filter: brightness(.92);
  }
  .jc-caisse button:focus-visible, .jc-caisse a[href]:focus-visible, .jc-caisse select:focus-visible {
    outline: 2px solid #7fb8e6;
    outline-offset: 2px;
  }
  .jc-caisse button:disabled { cursor: not-allowed; }
  @media print {
    .jc-caisse button, .jc-caisse a[href] { transition: none; filter: none; box-shadow: none; }
  }
`;

export default function CaisseLayout({ children }: { children: ReactNode }) {
  return (
    <div className="jc-caisse">
      <style>{CSS_CAISSE}</style>
      {children}
    </div>
  );
}
