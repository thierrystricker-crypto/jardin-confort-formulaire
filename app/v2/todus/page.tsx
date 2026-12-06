// app/v2/todus/page.tsx
// Dashboard 2.0 — « Configurateur Todus » (canapés modulaires Kori et Dongo, 06.12.2026).
// L'app elle-même (plan, modules, structure, tissus, céramique, prix CHF) est celle du site :
// elle est chargée depuis le thème Shopify publié (voir /api/todus).
import type { Metadata } from "next";
import TodusApp from "./TodusApp";

export const metadata: Metadata = {
  title: "Configurateur Todus",
};

export default function Page() {
  return <TodusApp />;
}
