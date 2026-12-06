"use client";
// app/v2/todus/TodusApp.tsx
// ─────────────────────────────────────────────────────────────────────────────
// Monte le configurateur de canapés Todus (Kori, Dongo) du thème Shopify dans la coquille v2
// (06.12.2026). Même principe que le configurateur parasol et les accords EMU :
//
//   1. GET /api/todus?coll=kori|dongo → la VUE PLEIN ÉCRAN du thème (?view=configurateur-<coll>-app),
//      page autonome : markup, CSS, données (fiches Shopify, prix CHF, vignettes) et script en ligne ;
//   2. elle tourne dans un IFRAME ISOLÉ (sandbox="allow-scripts", SANS allow-same-origin) :
//      origine opaque, aucun accès aux cookies du formulaire, à ses API ni à la page autour.
//      CSP : aucune requête réseau (connect-src 'none'), aucun script externe ;
//   3. contrairement au parasol et à EMU, l'app Todus n'a pas de point de montage pour le
//      formulaire : on ne touche PAS au thème. Une CALE (script injecté avant celui de l'app)
//      remplace window.fetch dans l'iframe et traduit les trois appels réseau de l'app :
//        /products/todus-…?option_values=…&section_id=jc-kori-variante
//              → todus-get   { id, path }    → la page relaie par /api/configurateur/shopify
//                                              (chemin contrôlé par cheminAutorise) ;
//        /cart/add.js     → mis de côté (les variantes et quantités de la composition) ;
//        /cart/update.js  → todus-liste { id, payload } → POST /api/configurateur/liste
//                           (source "todus" ; articles relus chez Shopify, rien d'autre n'est cru),
//                           avec la note de composition de l'app (montage, finitions, lien du plan).
//      Après /cart/update.js, l'app redirigerait vers /cart : la cale ne rend jamais la main
//      (promesse sans fin), affiche elle-même le résultat sous le bouton et le réactive.
//      Boutons Kori / Dongo de l'app → todus-coll { coll } (ils navigueraient sinon dans l'iframe).
//      Réponses : todus-reponse { id, ok, status?, text? | msg }.
//   4. <base href> = la boutique, target _blank : les liens de l'app (fiches produit) s'ouvrent
//      sur jardin-confort.ch dans un nouvel onglet.
//
// Rien à maintenir ici quand l'app évolue : on corrige le thème, on publie, le formulaire suit
// (cache 5 min côté /api/todus). ⚠️ Seule dépendance : les trois appels réseau ci-dessus,
// les ids #b-cart / #cartmsg / #col-kori / #col-dongo et la vue « configurateur-<coll>-app ».
// ─────────────────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";
import { CLE_UTILISATEUR, normaliserMembre } from "@/lib/jardi-equipe";

type Coll = "kori" | "dongo";

type Payload = {
  html: string;
  base: string;
  page: string;
  coll: Coll;
  lu: string;
  error?: string;
};

type ListeCreee = { id: string; nom: string; nb: number };

type Theme = "light" | "dark";

// Thème de la coquille v2 : attribut data-theme de .v2-root (bouton clair/sombre).
// L'app Todus n'a pas de mode sombre : seul le cadre autour suit.
function themeV2(el: Element | null): Theme {
  const r = el?.closest("[data-theme]");
  return r?.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

// JSON sûr dans un <script> : pas de « </script> » ni de commentaire HTML possible.
function jsonPourScript(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function attr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

// Cale injectée dans l'iframe, AVANT le script de l'app (voir l'en-tête).
const CALE = `
(function () {
  var P = window.parent, C = window.__TODUS, n = 0, attente = {}, panier = null;
  function demander(type, data) {
    return new Promise(function (ok) {
      var id = ++n; attente[id] = ok;
      var m = { type: type, id: id }; for (var k in data) m[k] = data[k];
      P.postMessage(m, "*");
    });
  }
  window.addEventListener("message", function (e) {
    if (e.source !== P || !e.data || e.data.type !== "todus-reponse") return;
    var f = attente[e.data.id]; if (!f) return;
    delete attente[e.data.id]; f(e.data);
  });
  function rep(status, corps, type) {
    return new Response(corps, { status: status, headers: { "Content-Type": type || "application/json" } });
  }
  function fin(texte) {
    var m = document.getElementById("cartmsg"); if (m) m.textContent = texte;
    var b = document.getElementById("b-cart"); if (b) b.disabled = false;
    return new Promise(function () {}); // jamais résolue : pas de redirection vers /cart
  }
  window.fetch = function (entree, init) {
    var u;
    try { u = new URL(typeof entree === "string" ? entree : entree.url, document.baseURI); }
    catch (_) { return Promise.reject(new TypeError("Adresse invalide")); }
    var corps = (init && typeof init.body === "string") ? init.body : "{}";
    if (/^\\/products\\//.test(u.pathname) && u.searchParams.get("section_id") === "jc-kori-variante") {
      return demander("todus-get", { path: u.pathname + u.search }).then(function (r) {
        return r.ok ? rep(200, r.text || "", "text/html") : rep(r.status || 502, "");
      });
    }
    if (u.pathname === "/cart/add.js") {
      try { panier = JSON.parse(corps); } catch (_) { panier = null; }
      if (!panier || !Array.isArray(panier.items) || !panier.items.length)
        return Promise.resolve(rep(422, JSON.stringify({ description: "Composition illisible" })));
      return Promise.resolve(rep(200, JSON.stringify({ items: [] })));
    }
    if (u.pathname === "/cart/update.js") {
      var items = (panier && panier.items) || []; panier = null;
      var note = "";
      try { var a = JSON.parse(corps).attributes || {}; for (var k in a) note = String(a[k]); } catch (_) {}
      note = note.split("about:srcdoc").join(C.page);
      var lignes = [];
      for (var i = 0; i < items.length; i++) lignes.push({ vid: String(items[i].id), q: items[i].quantity });
      return demander("todus-liste", { payload: { ref: note.split("\\n")[0], recap: note, lignes: lignes } })
        .then(function (r) { return fin(r.ok ? r.msg : "Liste d'achat impossible : " + (r.msg || "erreur")); });
    }
    return Promise.reject(new TypeError("Réseau bloqué dans le formulaire"));
  };
  // Boutons Kori / Dongo : la page autour change de collection
  window.addEventListener("click", function (e) {
    var t = e.target && e.target.closest && e.target.closest("#col-kori,#col-dongo");
    if (!t) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (t.getAttribute("aria-pressed") !== "true") P.postMessage({ type: "todus-coll", coll: t.id === "col-dongo" ? "dongo" : "kori" }, "*");
  }, true);
  // Le bouton « Ajouter au panier » crée une liste d'achat
  window.addEventListener("load", function () {
    setTimeout(function () {
      var b = document.getElementById("b-cart");
      if (b) { b.removeAttribute("data-i18n"); b.textContent = "Créer une liste d'achat"; }
    }, 0);
  });
})();
`;

// Document complet de l'iframe (srcdoc) : la vue du thème, avec CSP, <base> et cale en tête.
function documentIframe(p: Payload): string {
  const base = new URL(p.base).origin;
  const csp = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline' https:",
    "img-src https: data: blob:",
    "font-src https: data:",
    "connect-src 'none'",
    "form-action 'none'",
    `base-uri ${base}`,
  ].join("; ");
  const tete =
    `<meta http-equiv="Content-Security-Policy" content="${attr(csp)}">` +
    `<base href="${attr(base + "/")}" target="_blank">` +
    `<script>window.__TODUS = ${jsonPourScript({ page: p.page })};${CALE}</script>`;
  // Retire tout <base> et toute CSP éventuels de la vue, puis injecte juste après <head>
  const html = p.html.replace(/<base\b[^>]*>/gi, "").replace(/<meta[^>]+http-equiv=["']?content-security-policy[^>]*>/gi, "");
  const m = /<head\b[^>]*>/i.exec(html);
  if (!m) throw new Error("Vue Todus illisible (pas de <head>)");
  return html.slice(0, m.index + m[0].length) + tete + html.slice(m.index + m[0].length);
}

export default function TodusApp() {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const boiteRef = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<Theme>("light");
  const [coll, setColl] = useState<Coll>("kori");
  const [etat, setEtat] = useState<"chargement" | "pret" | "erreur">("chargement");
  const [erreur, setErreur] = useState("");
  const [lu, setLu] = useState("");
  const [page, setPage] = useState("https://www.jardin-confort.ch/pages/configurateur-todus-kori");
  const [doc, setDoc] = useState("");
  const [essai, setEssai] = useState(0);
  const [liste, setListe] = useState<ListeCreee | null>(null);
  const [brouillon, setBrouillon] = useState<"" | "en-cours" | "erreur">("");
  const dernierEnvoi = useRef(0);
  const collRef = useRef<Coll>("kori");
  collRef.current = coll;

  const utilisateur = (): string | null => {
    try {
      return normaliserMembre(window.localStorage.getItem(CLE_UTILISATEUR));
    } catch {
      return null;
    }
  };

  // 07.12.2026 : on DÉMONTE l'iframe avant de relire. Sinon elle était remontée cachée
  // (display:none) avec la même vue : l'app se lançait dans une fenêtre de 0 × 0 px, et comme la
  // vue relue est identique, srcDoc ne changeait pas et rien ne la relançait → écran blanc.
  const relire = () => {
    setEtat("chargement");
    setDoc("");
    setListe(null);
    setEssai((n) => n + 1);
  };

  const changerColl = (c: Coll) => {
    if (c === collRef.current) return;
    setEtat("chargement");
    setDoc("");
    setColl(c);
  };

  // 1. Vue plein écran du thème
  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const res = await fetch(`/api/todus?coll=${coll}` + (essai ? "&frais=1" : ""), { cache: "no-store" });
        const p = (await res.json()) as Payload;
        if (!res.ok || p.error) throw new Error(p.error || "Erreur " + res.status);
        if (!/^https:\/\//.test(p.base)) throw new Error("Adresse de la boutique invalide");
        const d = documentIframe(p);
        if (annule) return;
        setDoc(d);
        setPage(p.page);
        setLu(p.lu);
        setEtat("pret");
      } catch (e) {
        if (annule) return;
        setErreur((e as Error).message);
        setEtat("erreur");
      }
    })();
    return () => {
      annule = true;
    };
  }, [coll, essai]);

  // Le cadre suit le bouton clair/sombre de la v2
  useEffect(() => {
    const racine = boiteRef.current?.closest("[data-theme]");
    const appliquer = () => setTheme(themeV2(boiteRef.current));
    appliquer();
    if (!racine) return;
    const obs = new MutationObserver(appliquer);
    obs.observe(racine, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  // 2. Messages de l'iframe (seule source acceptée : notre iframe)
  useEffect(() => {
    function repondre(id: unknown, data: Record<string, unknown>) {
      if (typeof id !== "number") return;
      frameRef.current?.contentWindow?.postMessage({ type: "todus-reponse", id, ...data }, "*");
    }
    async function recevoir(e: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      const m = e.data as Record<string, unknown>;
      if (!m || typeof m !== "object") return;

      if (m.type === "todus-get" && typeof m.path === "string") {
        try {
          const r = await fetch("/api/configurateur/shopify?p=" + encodeURIComponent(m.path), { cache: "no-store" });
          repondre(m.id, { ok: r.ok, status: r.status, text: r.ok ? await r.text() : "" });
        } catch {
          repondre(m.id, { ok: false, status: 502 });
        }
      } else if (m.type === "todus-liste" && m.payload && typeof m.payload === "object") {
        if (Date.now() - dernierEnvoi.current < 3000) {
          repondre(m.id, { ok: false, msg: "un instant…" });
          return;
        }
        dernierEnvoi.current = Date.now();
        try {
          const r = await fetch("/api/configurateur/liste", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...(m.payload as Record<string, unknown>), source: "todus", cree_par: utilisateur() }),
          });
          const j = (await r.json()) as { id?: string; nom?: string; nb?: number; error?: string };
          if (!r.ok || !j.id) throw new Error(j.error || "Erreur " + r.status);
          setListe({ id: j.id, nom: j.nom || "", nb: j.nb || 0 });
          setBrouillon("");
          repondre(m.id, { ok: true, msg: `✓ Liste d'achat créée : « ${j.nom} » (${j.nb} article${(j.nb || 0) > 1 ? "s" : ""}).` });
        } catch (err) {
          repondre(m.id, { ok: false, msg: (err as Error).message.slice(0, 200) });
        }
      } else if (m.type === "todus-coll" && (m.coll === "kori" || m.coll === "dongo")) {
        changerColl(m.coll as Coll);
      }
    }
    window.addEventListener("message", recevoir);
    return () => window.removeEventListener("message", recevoir);
  }, []);

  async function creerBrouillon() {
    if (!liste) return;
    setBrouillon("en-cours");
    try {
      const r = await fetch(`/api/listes-achat/${liste.id}/brouillon`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cree_par: utilisateur() }),
      });
      const j = (await r.json()) as { editUrl?: string; error?: string };
      if (!r.ok || !j.editUrl) throw new Error(j.error || "Erreur");
      window.open(j.editUrl, "_blank", "noopener,noreferrer");
      setBrouillon("");
      setListe(null);
    } catch {
      setBrouillon("erreur");
    }
  }

  const sombre = theme === "dark";
  const bouton = (c: Coll, libelle: string) => (
    <button
      type="button"
      className="v2-btn"
      aria-pressed={coll === c}
      onClick={() => changerColl(c)}
      style={coll === c ? { fontWeight: 700, outline: "2px solid currentColor", outlineOffset: -2 } : undefined}
    >
      {libelle}
    </button>
  );

  return (
    <div ref={boiteRef} style={{ padding: "1rem 1.25rem 1.5rem" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap", marginBottom: ".75rem" }}>
        <div>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 700, margin: 0 }}>🛋 Configurateur Todus</h1>
          <p style={{ margin: ".25rem 0 0", opacity: 0.7, fontSize: ".92rem" }}>
            Même outil que sur jardin-confort.ch. Composez le canapé, puis « Créer une liste d&apos;achat » et le brouillon d&apos;offre.
          </p>
        </div>
        <div style={{ display: "flex", gap: ".5rem", alignItems: "center", fontSize: ".85rem", flexWrap: "wrap" }}>
          {bouton("kori", "Kori")}
          {bouton("dongo", "Dongo")}
          {lu && <span style={{ opacity: 0.8 }}>Données Shopify : {new Date(lu).toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" })}</span>}
          <button type="button" className="v2-btn" onClick={relire} title="Relire le configurateur dans Shopify (vide la composition en cours)">
            ↻ Actualiser
          </button>
          <a className="v2-btn" href={page} target="_blank" rel="noopener noreferrer">
            Ouvrir sur le site ↗
          </a>
        </div>
      </div>

      {liste && (
        <div style={{ background: sombre ? "#1f3a26" : "#e7f3e8", color: sombre ? "#7fd18b" : "#1f5c24", borderRadius: 8, padding: ".7rem 1rem", marginBottom: ".75rem", display: "flex", gap: ".6rem", alignItems: "center", flexWrap: "wrap" }}>
          <span>
            ✓ Liste d&apos;achat créée : <b>{liste.nom}</b> ({liste.nb} article{liste.nb > 1 ? "s" : ""}).
          </span>
          <button type="button" className="v2-btn" onClick={creerBrouillon} disabled={brouillon === "en-cours"}>
            {brouillon === "en-cours" ? "…" : "Créer le brouillon →"}
          </button>
          <a className="v2-btn" href="/v2/listes-achat">Voir les listes d&apos;achat</a>
          {brouillon === "erreur" && <span style={{ color: sombre ? "#f28b82" : "#b3261e" }}>Brouillon impossible — réessayez depuis les listes d&apos;achat.</span>}
          <button type="button" className="v2-btn" onClick={() => setListe(null)} aria-label="Fermer">✕</button>
        </div>
      )}
      {etat === "chargement" && <p style={{ opacity: 0.7 }}>Chargement du configurateur Todus {coll === "dongo" ? "Dongo" : "Kori"} depuis Shopify…</p>}
      {etat === "erreur" && (
        <div style={{ background: sombre ? "#432220" : "#fbe5e3", color: sombre ? "#f28b82" : "#b3261e", borderRadius: 8, padding: ".8rem 1rem" }}>
          {erreur}{" "}
          <button type="button" className="v2-btn" onClick={relire}>
            Réessayer
          </button>
        </div>
      )}

      {/* L'iframe n'existe que quand la vue est prête : l'app ne démarre jamais dans un cadre caché */}
      {doc && etat === "pret" && (
        <iframe
          key={`${coll}-${essai}`}
          ref={frameRef}
          title={`Configurateur Todus ${coll === "dongo" ? "Dongo" : "Kori"}`}
          srcDoc={doc}
          // allow-scripts SANS allow-same-origin : origine opaque, aucun accès au formulaire.
          // allow-popups(+escape) : les fiches produit s'ouvrent normalement sur jardin-confort.ch.
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          style={{
            display: "block",
            width: "100%",
            height: "calc(100vh - 170px)",
            minHeight: 640,
            border: 0,
            background: "#fff",
            colorScheme: "light",
            borderRadius: 12,
            boxShadow: "0 1px 3px rgba(0,0,0,.08)",
          }}
        />
      )}
    </div>
  );
}
