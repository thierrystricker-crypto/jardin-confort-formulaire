// app/caisse/page.tsx — écran de la caisse boutique (chantier C1).
// Derrière le verrou d'accès de l'app (proxy.ts) ; le vendeur s'identifie
// ensuite avec son code à 4 chiffres.

import type { Metadata } from "next";
import Caisse from "./_components/Caisse";

export const metadata: Metadata = { title: "Caisse" };

export default function PageCaisse() {
  return <Caisse />;
}
