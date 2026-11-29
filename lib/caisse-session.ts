// lib/caisse-session.ts
// ─────────────────────────────────────────────────────────────────────────────
// Caisse boutique (C1, 29.11.2026) — identification du vendeur. SERVEUR SEUL.
//
// Le code à 4 chiffres IDENTIFIE le vendeur : ce n'est pas une sécurité forte
// (10 000 combinaisons). La caisse reste derrière le verrou d'accès de l'app
// (proxy.ts, cookie jc_acces). Ce module garantit seulement que le vendeur
// enregistré sur une vente est celui qui a tapé son code, et pas un champ
// envoyé par le navigateur :
//   - code haché (scrypt + sel par vendeur), jamais stocké ni renvoyé en clair ;
//   - session dans un cookie httpOnly SIGNÉ (HMAC), qui expire après
//     5 minutes sans activité et se prolonge à chaque appel ;
//   - 5 codes faux → vendeur bloqué 5 minutes (compté en base).
// ─────────────────────────────────────────────────────────────────────────────

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import type { NextRequest, NextResponse } from "next/server";

export const COOKIE_CAISSE = "jc_caisse";
export const INACTIVITE_MS = 5 * 60 * 1000;
export const ESSAIS_MAX = 5;
export const BLOCAGE_MS = 5 * 60 * 1000;

export type SessionCaisse = {
  vendeur_id: number;
  prenom: string;
  admin: boolean;
  exp: number; // ms epoch
};

function secret(): string {
  const s = process.env.DASHBOARD_SESSION_SECRET;
  if (!s) throw new Error("DASHBOARD_SESSION_SECRET manquant");
  return s;
}

// ── Code vendeur ─────────────────────────────────────────────────────────────

export function codeValide(code: unknown): code is string {
  return typeof code === "string" && /^\d{4}$/.test(code);
}

export function hacherCode(code: string): string {
  const sel = randomBytes(16);
  const hash = scryptSync(code, sel, 32);
  return `scrypt$${sel.toString("base64")}$${hash.toString("base64")}`;
}

export function verifierCode(code: string, stocke: string | null | undefined): boolean {
  if (!stocke) return false;
  const [algo, selB64, hashB64] = stocke.split("$");
  if (algo !== "scrypt" || !selB64 || !hashB64) return false;
  const attendu = Buffer.from(hashB64, "base64");
  const calcule = scryptSync(code, Buffer.from(selB64, "base64"), attendu.length);
  return attendu.length === calcule.length && timingSafeEqual(attendu, calcule);
}

// ── Cookie de session signé ──────────────────────────────────────────────────

function signer(charge: string): string {
  return createHmac("sha256", `caisse|${secret()}`).update(charge).digest("base64url");
}

export function encoderSession(s: Omit<SessionCaisse, "exp">): string {
  const complet: SessionCaisse = { ...s, exp: Date.now() + INACTIVITE_MS };
  const charge = Buffer.from(JSON.stringify(complet)).toString("base64url");
  return `${charge}.${signer(charge)}`;
}

export function lireSession(req: NextRequest): SessionCaisse | null {
  const brut = req.cookies.get(COOKIE_CAISSE)?.value;
  if (!brut) return null;
  const [charge, sig] = brut.split(".");
  if (!charge || !sig) return null;
  const attendu = Buffer.from(signer(charge));
  const recu = Buffer.from(sig);
  if (attendu.length !== recu.length || !timingSafeEqual(attendu, recu)) return null;
  try {
    const s = JSON.parse(Buffer.from(charge, "base64url").toString("utf8")) as SessionCaisse;
    if (typeof s.vendeur_id !== "number" || typeof s.exp !== "number" || s.exp < Date.now()) return null;
    return s;
  } catch {
    return null;
  }
}

const OPTIONS_COOKIE = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

/** Pose (ou prolonge) la session : chaque appel authentifié repousse l'expiration. */
export function poserSession(res: NextResponse, s: Omit<SessionCaisse, "exp">): NextResponse {
  res.cookies.set(COOKIE_CAISSE, encoderSession(s), { ...OPTIONS_COOKIE, maxAge: INACTIVITE_MS / 1000 });
  return res;
}

export function effacerSession(res: NextResponse): NextResponse {
  res.cookies.set(COOKIE_CAISSE, "", { ...OPTIONS_COOKIE, maxAge: 0 });
  return res;
}

// ── Série de numérotation ────────────────────────────────────────────────────

/**
 * TKT uniquement en production Vercel. Preview et poste de dev → série TEST
 * (TKT-TEST-AAAA-NNNNN) : la preview écrit dans la VRAIE base, et un essai ne
 * doit jamais consommer un vrai numéro. CAISSE_SERIE=TEST force la série de
 * test même en production (journée d'essai).
 */
export function serieCaisse(): "TKT" | "TEST" {
  if (process.env.CAISSE_SERIE === "TEST") return "TEST";
  return process.env.VERCEL_ENV === "production" ? "TKT" : "TEST";
}

/**
 * Le paiement carte de C1 passe par un FAUX terminal. Il n'est accepté qu'en
 * série TEST, ou si CAISSE_TERMINAL=simulation est posé explicitement.
 * En production sans ce réglage : refusé (aucun ticket « payé par carte »
 * sans paiement réel). Le relais du terminal arrive au chantier C2.
 */
export function carteSimuleeAutorisee(): boolean {
  return serieCaisse() === "TEST" || process.env.CAISSE_TERMINAL === "simulation";
}
