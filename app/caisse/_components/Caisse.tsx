"use client";

// Écran de la caisse boutique (C1, 29.11.2026) — orchestre :
//   déverrouillage vendeur · recherche / scan · panier · encaissement ·
//   tickets en attente · rappel d'un ticket pour retour / annulation ·
//   écran de fin de vente et impression · verrouillage (bouton 🔒,
//   5 minutes d'inactivité, après impression du ticket).
// C4 (30.11.2026) : session de caisse partagée par tous les postes. Tant
// qu'elle n'est pas ouverte (fond 1 200.–), aucune vente : écran bloquant.
// Bouton « 🗄 Caisse » : contrôle, dépôt coffre, apport, sortie, tiroir
// (poste comptoir seulement), fermeture avec rapport Z.
// Le panier en cours est gardé sur le poste (localStorage) : un verrouillage
// ne le perd jamais ; un autre vendeur se voit proposer de le reprendre ou de
// le mettre en attente.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { calculerTotaux, ctsVersChf, estPaiementFiche, type LigneCaisse } from "@/lib/caisse";
import Deverrouillage, { type SessionCaissePublique, type VendeurPublic } from "./Deverrouillage";
import Recherche, { type ModeAffichage } from "./Recherche";
import PanierVue from "./PanierVue";
import Encaissement, { type PaiementSaisi } from "./Encaissement";
import { ChoisirListeAchat, CreerListeAchat } from "./ListesAchatCaisse";
import PaiementFiche from "./PaiementFiche";
import DetailArticle from "./DetailArticle";
import VaBienAvec from "./VaBienAvec";
import GestionCaisse, { type SessionCaisseFermee, type SessionCaisseOuverte } from "./GestionCaisse";
import { CANAL_AFFICHEUR, afficheurAuto, etatPanier, ouvrirAfficheur, reglerAfficheurAuto, type EtatAfficheur, type MessageAfficheur, type SuiviPaiement } from "./afficheur";
import {
  CLE_DERNIER_TICKET,
  PANIER_VIDE,
  ajouterArticle,
  ecrirePanierLocal,
  lirePanierLocal,
  CLE_RAPPEL,
  nouvelleCle,
  nouvelUuid,
  quantiteApresAjout,
  recalculerLigne,
  type ItemRecherche,
  type Panier,
} from "./panier";

const INACTIVITE_MS = 5 * 60 * 1000;
const CLE_MODE = "jc-caisse-mode";

type EtatSession = {
  vendeurs: VendeurPublic[];
  initialisation: boolean;
  serie: "TKT" | "TEST";
  carte_simulee: boolean;
};

type FinVente = {
  id: string;
  numero: string;
  total_cts: number;
  rendu_cts: number | null;
  stock_statut: string | null;
};

type TicketAttente = { id: string; libelle: string | null; vendeur_prenom: string | null; nb_articles: number | null; total_cts: number | null; created_at: string };

type LigneTicket = {
  position: number;
  type: "shopify" | "libre" | "fiche";
  shopify_variant_id: string | null;
  product_id: string | null;
  sku: string | null;
  barcode: string | null;
  titre: string;
  variante_titre: string | null;
  qty: number;
  prix_unitaire_cts: number;
  net_cts: number;
  inventory_policy: "DENY" | "CONTINUE" | null;
  deja_retourne_qty: number;
  deja_retourne_cts: number;
  commande_slug: string | null;
  commande_numero: string | null;
  tranche: "acompte" | "solde" | null;
  commande_client?: string | null;
};

export default function Caisse() {
  const [etat, setEtat] = useState<EtatSession | null>(null);
  const [session, setSession] = useState<SessionCaissePublique | null>(null);
  const [chargement, setChargement] = useState(true);
  const [panier, setPanierBrut] = useState<Panier>(PANIER_VIDE);
  const [mode, setMode] = useState<ModeAffichage>("cartes");
  const [surbrillance, setSurbrillance] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [encaisser, setEncaisser] = useState(false);
  const [idTicket, setIdTicket] = useState<string | null>(null);
  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState("");
  const [fin, setFin] = useState<FinVente | null>(null);
  const [reprise, setReprise] = useState<{ panier: Panier; autreVendeur: boolean } | null>(null);
  const [alerteStock, setAlerteStock] = useState<{ item: ItemRecherche; qty: number } | null>(null);
  const [creerListe, setCreerListe] = useState(false);
  const [choisirListe, setChoisirListe] = useState(false);
  const [ficheOuverte, setFicheOuverte] = useState(false);
  const [detail, setDetail] = useState<{ productId: string; varianteId?: string | null } | null>(null);
  const [vaBienAvec, setVaBienAvec] = useState<{ productId: string; titre: string } | null>(null);
  const [texteExterne, setTexteExterne] = useState<{ texte: string; n: number } | null>(null);
  const [suiviPaiement, setSuiviPaiement] = useState<SuiviPaiement | null>(null);
  const canalAfficheur = useRef<BroadcastChannel | null>(null);
  const etatAfficheur = useRef<EtatAfficheur>({ mode: "accueil" });
  const [auto, setAuto] = useState(false);
  useEffect(() => setAuto(afficheurAuto()), []);

  async function afficheur() {
    if (!(await ouvrirAfficheur())) setInfo("Chrome a bloqué la fenêtre de l'afficheur : autorise les fenêtres pop-up pour ce site (icône à droite de l'adresse).");
  }
  const [attenteOuverte, setAttenteOuverte] = useState(false);
  const [attentes, setAttentes] = useState<TicketAttente[]>([]);
  const [libelleAttente, setLibelleAttente] = useState<string | null>(null);
  const [attenteEnvoi, setAttenteEnvoi] = useState(false);
  const [attenteErreur, setAttenteErreur] = useState("");
  const [avis, setAvis] = useState<Record<string, string>>({});
  const [info, setInfo] = useState("");
  const derniereActivite = useRef(Date.now());
  // Session de caisse (C4) : null = pas encore chargée.
  const [caisse, setCaisse] = useState<{ ouverte: SessionCaisseOuverte | null; derniere_fermee: SessionCaisseFermee | null } | null>(null);
  const [gestion, setGestion] = useState(false);
  const [ouvertureEnvoi, setOuvertureEnvoi] = useState(false);
  const [ouvertureErreur, setOuvertureErreur] = useState("");

  const totaux = useMemo(() => calculerTotaux(panier.lignes, panier.rabais), [panier]);

  const setPanier = useCallback((p: Panier) => {
    const complet = { ...p, maj_at: Date.now() };
    setPanierBrut(complet);
    ecrirePanierLocal(complet);
    setIdTicket(null); // le panier a changé : le prochain encaissement est un nouveau ticket
  }, []);

  // ── Chargement ──
  const chargerSession = useCallback(async () => {
    const res = await fetch("/api/caisse/session", { cache: "no-store" });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Erreur");
    setEtat({ vendeurs: json.vendeurs, initialisation: json.initialisation, serie: json.serie, carte_simulee: json.carte_simulee });
    setSession(json.session);
    return json.session as SessionCaissePublique | null;
  }, []);

  useEffect(() => {
    setPanierBrut(lirePanierLocal());
    try {
      const m = window.localStorage.getItem(CLE_MODE) as ModeAffichage | null;
      if (m === "cartes" || m === "liste" || m === "codebarres") setMode(m);
    } catch { /* ignore */ }
    chargerSession()
      .then((s) => {
        // Caisse déjà déverrouillée : un rappel demandé depuis « Derniers tickets » s'applique tout de suite.
        if (s) void rappelEnAttente(s);
      })
      .catch((e) => setInfo((e as Error).message))
      .finally(() => setChargement(false));
  }, [chargerSession]);

  const verrouiller = useCallback(async () => {
    setSession(null);
    setEncaisser(false);
    setGestion(false);
    try {
      await fetch("/api/caisse/session", { method: "DELETE" });
      await chargerSession();
    } catch { /* ignore */ }
  }, [chargerSession]);

  // ── Session de caisse (C4) ──
  const chargerCaisse = useCallback(async () => {
    try {
      const res = await fetch("/api/caisse/session-caisse", { cache: "no-store" });
      const json = await res.json();
      if (res.ok) setCaisse({ ouverte: json.ouverte ?? null, derniere_fermee: json.derniere_fermee ?? null });
      else if (res.status !== 401) setInfo(json.error || "Session de caisse illisible");
    } catch {
      setInfo("Connexion impossible : état de la caisse inconnu.");
    }
  }, []);

  useEffect(() => {
    if (session) void chargerCaisse();
    else setCaisse(null);
  }, [session, chargerCaisse]);

  async function ouvrirCaisse() {
    if (ouvertureEnvoi) return;
    setOuvertureEnvoi(true);
    setOuvertureErreur("");
    try {
      const res = await fetch("/api/caisse/session-caisse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "ouvrir" }),
      });
      const json = await res.json().catch(() => ({ error: `Réponse inattendue (HTTP ${res.status})` }));
      if (res.status === 401) return void verrouiller();
      // Déjà ouverte par un autre poste entre-temps : on relit, c'est bon.
      if (!res.ok && json.code !== "CAISSE_DEJA_OUVERTE") return setOuvertureErreur(json.error || "Erreur");
      await chargerCaisse();
      setInfo("Caisse ouverte — fond de CHF 1'200.00.");
    } catch (e) {
      setOuvertureErreur(`Connexion impossible : ${(e as Error).message}`);
    } finally {
      setOuvertureEnvoi(false);
    }
  }

  // ── Inactivité : 5 minutes sans geste → verrouillage (le panier est gardé) ──
  useEffect(() => {
    if (!session) return;
    let derniereProlongation = Date.now();
    const geste = () => { derniereActivite.current = Date.now(); };
    window.addEventListener("pointerdown", geste);
    window.addEventListener("keydown", geste);
    const t = window.setInterval(() => {
      // Jamais pendant un encaissement : une part carte peut déjà être débitée.
      if (Date.now() - derniereActivite.current > INACTIVITE_MS && !envoi && !encaisser) return void verrouiller();
      // Le cookie de session (serveur) expire lui aussi après 5 minutes SANS appel
      // qui le prolonge, et la recherche ou le panier n'en font aucun : sans ça, le
      // vendeur était éjecté à l'encaissement alors qu'il travaillait. On le prolonge
      // au plus une fois par minute tant que la caisse n'est pas inactive.
      if (Date.now() - derniereProlongation >= 60000) {
        derniereProlongation = Date.now();
        void fetch("/api/caisse/session", { cache: "no-store" })
          .then((r) => r.json())
          .then((j: { session?: unknown }) => { if (j && j.session === null) void verrouiller(); })
          .catch(() => { /* réseau : on réessaie au tour suivant */ });
      }
    }, 15000);
    return () => {
      window.removeEventListener("pointerdown", geste);
      window.removeEventListener("keydown", geste);
      window.clearInterval(t);
    };
  }, [session, envoi, encaisser, verrouiller]);

  // ── F9 : réimprimer le dernier ticket du poste ──
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "F9") {
        e.preventDefault();
        reimprimerDernier();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  function reimprimerDernier() {
    let id: string | null = null;
    try { id = window.localStorage.getItem(CLE_DERNIER_TICKET); } catch { /* ignore */ }
    if (id) {
      window.open(`/caisse/ticket/${id}?auto=1`, "_blank");
      return;
    }
    // Rien en mémoire sur ce navigateur (autre poste, mémoire vidée, ou nouvelle
    // adresse de preview Vercel = nouvelle mémoire) : on prend le dernier ticket
    // du jour dans la base. La fenêtre est ouverte TOUT DE SUITE (dans le geste),
    // sinon Chrome la bloquerait après l'attente du serveur.
    const fenetre = window.open("about:blank", "_blank");
    void (async () => {
      try {
        const res = await fetch("/api/caisse/ventes", { cache: "no-store" });
        const json = await res.json();
        const dernier = (json.ventes ?? [])[0] as { id: string } | undefined;
        if (!res.ok || !dernier) {
          fenetre?.close();
          setInfo("Aucun ticket aujourd'hui.");
          return;
        }
        try { window.localStorage.setItem(CLE_DERNIER_TICKET, dernier.id); } catch { /* ignore */ }
        if (fenetre) fenetre.location.href = `/caisse/ticket/${dernier.id}?auto=1`;
        else window.open(`/caisse/ticket/${dernier.id}?auto=1`, "_blank");
      } catch {
        fenetre?.close();
        setInfo("Connexion impossible : dernier ticket introuvable.");
      }
    })();
  }

  // ── Déverrouillage ──
  async function onDeverrouille(s: SessionCaissePublique) {
    derniereActivite.current = Date.now();
    setSession(s);
    // Option du poste : l'afficheur client se rouvre au déverrouillage (le clic
    // sur le pavé du code est le geste qui autorise Chrome à ouvrir la fenêtre).
    if (afficheurAuto()) void afficheur();
    const local = lirePanierLocal();
    if (local.lignes.length) {
      // Des articles attendent dans le panier : on le dit, toujours (même vendeur
      // compris) — sinon on continue à scanner par-dessus un ancien ticket.
      setPanierBrut(local);
      setReprise({ panier: local, autreVendeur: Boolean(local.vendeur_id && local.vendeur_id !== s.vendeur_id) });
    } else {
      setPanier({ ...local, vendeur_id: s.vendeur_id });
    }
    await rappelEnAttente(s);
  }

  // Rappel d'un ticket demandé depuis la page « Derniers tickets ».
  async function rappelEnAttente(s: SessionCaissePublique) {
    let id: string | null = null;
    try {
      id = window.localStorage.getItem(CLE_RAPPEL);
      window.localStorage.removeItem(CLE_RAPPEL);
    } catch { /* ignore */ }
    if (!id) return;
    if (lirePanierLocal().lignes.length) {
      setInfo("Panier en cours : mets-le en attente avant de rappeler un ticket.");
      return;
    }
    await rappelerTicket(id, s.vendeur_id);
  }

  async function rappelerTicket(id: string, vendeurId: number) {
    const res = await fetch(`/api/caisse/ventes/${id}`);
    const json = await res.json();
    if (!res.ok) return setInfo(json.error || "Ticket introuvable");
    const lignes: LigneCaisse[] = [];
    for (const l of json.lignes as LigneTicket[]) {
      const reste = l.qty - l.deja_retourne_qty;
      if (l.qty <= 0 || reste <= 0) continue;
      const base: LigneCaisse = {
        cle: nouvelleCle(),
        type: l.type,
        shopify_variant_id: l.shopify_variant_id,
        product_id: l.product_id,
        sku: l.sku,
        barcode: l.barcode,
        titre: l.titre,
        variante_titre: l.variante_titre,
        qty: -reste,
        prix_unitaire_cts: l.prix_unitaire_cts,
        rabais_ligne_cts: 0,
        rabais_ligne_pct: null,
        inventory_policy: l.inventory_policy,
        origine_vente_id: id,
        origine_position: l.position,
        origine_numero: json.vente.numero,
        origine_qty: l.qty,
        origine_net_cts: l.net_cts,
        origine_deja_qty: l.deja_retourne_qty,
        origine_deja_cts: l.deja_retourne_cts,
        commande_slug: l.commande_slug,
        commande_numero: l.commande_numero,
        tranche: l.tranche,
        commande_client: l.commande_client ?? null,
      };
      lignes.push(recalculerLigne(base));
    }
    if (!lignes.length) return setInfo(`Le ticket ${json.vente.numero} a déjà été entièrement retourné.`);
    const client = json.vente.client_id
      ? { id: json.vente.client_id as number, libelle: [json.vente.client_snapshot?.societe, [json.vente.client_snapshot?.prenom, json.vente.client_snapshot?.nom].filter(Boolean).join(" ")].filter(Boolean).join(" — ") || "Client" }
      : null;
    setPanier({ ...PANIER_VIDE, vendeur_id: vendeurId, lignes, client, annulation_de: { id, numero: json.vente.numero } });
    setInfo(`Ticket ${json.vente.numero} rappelé en retour : ajuste les lignes puis rembourse.`);
  }

  // ── Panier ──
  function ajouter(item: ItemRecherche, horsStockConfirme = false) {
    if (estPaiementFiche(panier.lignes)) {
      setInfo("Paiement fiche en cours : il est seul sur son ticket. Encaisse-le (ou vide le panier) avant d'ajouter des articles.");
      return;
    }
    // Pas assez en stock (stock connu) : on demande avant d'ajouter.
    const qty = quantiteApresAjout(panier.lignes, item);
    if (!horsStockConfirme && item.stock !== null && qty > item.stock) {
      setAlerteStock({ item, qty });
      return;
    }
    const { lignes, cle } = ajouterArticle(panier.lignes, item, horsStockConfirme);
    setPanier({ ...panier, vendeur_id: panier.vendeur_id ?? session?.vendeur_id ?? null, lignes });
    setSurbrillance(cle);
    window.setTimeout(() => setSurbrillance((c) => (c === cle ? null : c)), 1500);
  }

  function vider() {
    if (!window.confirm("Vider le panier ?")) return;
    setPanier({ ...PANIER_VIDE, vendeur_id: session?.vendeur_id ?? null });
    setAvis({});
  }

  // ── Paiement fiche (acompte / solde d'une commande CMD-) ──
  function ouvrirPaiementFiche() {
    if (panier.lignes.length) {
      setInfo("Le panier contient déjà des articles : un paiement fiche est seul sur son ticket. Encaisse ou mets le panier en attente d'abord.");
      return;
    }
    setFicheOuverte(true);
  }

  function encaisserFiche(ligne: LigneCaisse) {
    setFicheOuverte(false);
    setPanier({ ...PANIER_VIDE, vendeur_id: session?.vendeur_id ?? null, lignes: [ligne] });
    setAvis({});
    setErreur("");
    setIdTicket(nouvelUuid());
    setEncaisser(true);
  }

  // ── Encaissement ──
  function ouvrirEncaissement() {
    setErreur("");
    if (!idTicket) setIdTicket(nouvelUuid());
    setEncaisser(true);
  }

  async function valider(paiements: PaiementSaisi[]) {
    const id = idTicket ?? nouvelUuid();
    setIdTicket(id);
    setEnvoi(true);
    setErreur("");
    try {
      const annulation =
        Boolean(panier.annulation_de) &&
        panier.lignes.length > 0 &&
        panier.lignes.every((l) => l.qty < 0 && l.origine_vente_id === panier.annulation_de?.id);
      const res = await fetch("/api/caisse/ventes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          client_id: panier.client?.id ?? null,
          rabais_panier: panier.rabais,
          total_attendu_cts: totaux.total_cts,
          annulation,
          note: panier.note,
          lignes: panier.lignes,
          paiements,
        }),
      });
      const json = await res.json();
      if (res.status === 401) {
        setErreur(json.error);
        await verrouiller();
        return;
      }
      if (!res.ok) {
        setErreur(json.error || "Erreur d'enregistrement");
        // Caisse fermée entre-temps (fermeture depuis un autre poste, migration) :
        // on relit son état, l'écran d'ouverture prend le relais.
        if (json.code === "CAISSE_NON_OUVERTE") void chargerCaisse();
        return;
      }
      const cash = paiements.find((p) => p.moyen === "cash" && p.recu_cts);
      try { window.localStorage.setItem(CLE_DERNIER_TICKET, json.vente.id); } catch { /* ignore */ }
      setFin({
        id: json.vente.id,
        numero: json.vente.numero,
        total_cts: totaux.total_cts,
        rendu_cts: cash?.recu_cts ? cash.recu_cts - cash.montant_cts : null,
        stock_statut: json.stock?.stock_statut ?? json.vente.stock_statut ?? null,
      });
      setEncaisser(false);
      setPanier({ ...PANIER_VIDE, vendeur_id: session?.vendeur_id ?? null });
      setAvis({});
    } catch {
      setErreur("Connexion impossible : le ticket n'est peut-être pas enregistré. Réessaie : aucun doublon possible.");
    } finally {
      setEnvoi(false);
    }
  }

  function imprimerEtVerrouiller() {
    if (!fin) return;
    window.open(`/caisse/ticket/${fin.id}?auto=1`, "_blank"); // ouvert dans le geste : pas de bloqueur de fenêtres
    setFin(null);
    void verrouiller();
  }

  // ── Tickets en attente ──
  async function chargerAttentes() {
    const res = await fetch("/api/caisse/attente", { cache: "no-store" });
    const json = await res.json();
    if (res.ok) setAttentes(json.tickets ?? []);
  }

  useEffect(() => {
    if (session) void chargerAttentes();
  }, [session]);

  async function mettreEnAttente(libelle: string) {
    if (attenteEnvoi) return;
    setAttenteEnvoi(true);
    setAttenteErreur("");
    let json: { error?: string } = {};
    try {
      const res = await fetch("/api/caisse/attente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          libelle,
          client_id: panier.client?.id ?? null,
          panier: { lignes: panier.lignes, rabais: panier.rabais, client: panier.client, annulation_de: panier.annulation_de, note: panier.note },
          nb_articles: totaux.nb_articles,
          total_cts: totaux.total_cts,
        }),
      });
      json = await res.json().catch(() => ({ error: `Réponse inattendue du serveur (HTTP ${res.status})` }));
      if (res.status === 401) {
        setLibelleAttente(null);
        void verrouiller();
        return;
      }
      // L'erreur s'affiche DANS la fenêtre : derrière elle, le bandeau d'info est invisible.
      if (!res.ok) return setAttenteErreur(json.error || `Erreur (HTTP ${res.status})`);
    } catch (e) {
      return setAttenteErreur(`Connexion impossible : ${(e as Error).message}`);
    } finally {
      setAttenteEnvoi(false);
    }
    setPanier({ ...PANIER_VIDE, vendeur_id: session?.vendeur_id ?? null });
    setAvis({});
    setLibelleAttente(null);
    setInfo("Ticket mis en attente.");
    void chargerAttentes();
  }

  async function reprendreAttente(id: string) {
    if (panier.lignes.length) return setInfo("Le panier n'est pas vide : mets-le d'abord en attente.");
    const res = await fetch(`/api/caisse/attente/${id}`);
    const json = await res.json();
    if (!res.ok) return setInfo(json.error || "Erreur");
    const p = json.ticket.panier as Pick<Panier, "lignes" | "rabais" | "client" | "annulation_de"> & { note?: string };

    // Prix gardés tels qu'annoncés ; stock relu en direct ; changement de prix signalé.
    const nouveauxAvis: Record<string, string> = {};
    let lignes = p.lignes;
    const ids = lignes.filter((l) => l.type === "shopify" && l.shopify_variant_id).map((l) => l.shopify_variant_id as string);
    if (ids.length) {
      try {
        const r = await fetch("/api/caisse/articles/etat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ variantIds: ids }),
        });
        const e = await r.json();
        if (r.ok) {
          lignes = lignes.map((l) => {
            const a = l.shopify_variant_id ? e.articles?.[l.shopify_variant_id] : null;
            if (!a) return l;
            if (a.prix_cts !== null && a.prix_cts !== l.prix_unitaire_cts && l.qty > 0)
              nouveauxAvis[l.cle] = `Prix changé depuis la mise en attente : ${ctsVersChf(a.prix_cts)} aujourd'hui`;
            if (!a.actif) nouveauxAvis[l.cle] = "Fiche Shopify plus active";
            return { ...l, stock_au_moment: a.stock, inventory_policy: a.inventory_policy ?? l.inventory_policy };
          });
        }
      } catch { /* stock non relu : on garde celui du panier */ }
    }
    await fetch(`/api/caisse/attente/${id}`, { method: "DELETE" });
    setPanier({ ...PANIER_VIDE, ...p, note: p.note ?? "", lignes, vendeur_id: session?.vendeur_id ?? null });
    setAvis(nouveauxAvis);
    setAttenteOuverte(false);
    void chargerAttentes();
  }

  // ── Rendu ──
  // ── Afficheur client (second écran) ──
  // Caisse verrouillée → accueil ; vente terminée → « Merci » ; sinon le panier.
  useEffect(() => {
    const canal = new BroadcastChannel(CANAL_AFFICHEUR);
    canalAfficheur.current = canal;
    canal.onmessage = (e: MessageEvent<MessageAfficheur>) => {
      if (e.data?.type === "demande") canal.postMessage({ type: "etat", etat: etatAfficheur.current } satisfies MessageAfficheur);
    };
    return () => { canal.close(); canalAfficheur.current = null; };
  }, []);

  useEffect(() => {
    const etat: EtatAfficheur = !session
      ? { mode: "accueil" }
      : fin
        ? { mode: "merci", total_cts: fin.total_cts, rendu_cts: fin.rendu_cts }
        : etatPanier(panier.lignes, totaux, encaisser ? suiviPaiement : null);
    etatAfficheur.current = etat;
    canalAfficheur.current?.postMessage({ type: "etat", etat } satisfies MessageAfficheur);
  }, [session, fin, panier.lignes, totaux, encaisser, suiviPaiement]);

  if (chargement) return <div className="min-h-screen bg-[#1f2125] text-white p-8">Chargement de la caisse…</div>;
  if (!etat) return <div className="min-h-screen bg-[#1f2125] text-white p-8">{info || "Caisse indisponible."}</div>;
  if (!session)
    return <Deverrouillage vendeurs={etat.vendeurs} initialisation={etat.initialisation} onDeverrouille={(s) => void onDeverrouille(s)} />;

  return (
    <div className="h-screen bg-[#1f2125] text-white flex flex-col p-3 gap-3 overflow-hidden">
      <header className="flex items-center gap-3 text-sm">
        <span className="text-lg font-semibold">🧾 Caisse</span>
        {etat.serie === "TEST" && (
          <span className="px-2 py-0.5 rounded bg-[#E67E22] text-black font-bold">SÉRIE TEST — tickets TKT-TEST, non valables</span>
        )}
        <span className="ml-auto">Vendeur : <span className="font-semibold">{session.prenom}</span></span>
        <span className="flex items-center rounded-lg bg-[#2a2d31]">
          <button onClick={() => void afficheur()} className="px-3 py-1.5 rounded-lg" title="Ouvre l'écran tourné vers le client sur le second écran">
            🖥 Afficheur
          </button>
          <label className="flex items-center gap-1 pr-2 text-xs opacity-80" title="Rouvrir l'afficheur à chaque déverrouillage (réglage de ce poste)">
            <input type="checkbox" checked={auto} onChange={(e) => { reglerAfficheurAuto(e.target.checked); setAuto(e.target.checked); }} />
            auto
          </label>
        </span>
        <button onClick={ouvrirPaiementFiche} className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]" title="Acompte ou solde d'une commande CMD-">
          💳 Paiement fiche
        </button>
        <button onClick={() => { void chargerAttentes(); setAttenteOuverte(true); }} className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">
          ⏸ En attente ({attentes.length})
        </button>
        <button onClick={() => setChoisirListe(true)} className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]" title="Charger une liste d'achat préparée à l'avance">
          📂 Charger une liste d&apos;achat
        </button>
        <button onClick={reimprimerDernier} className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]" title="Réimprimer le dernier ticket (F9)">
          🖨 Dernier ticket (F9)
        </button>
        <a href="/caisse/tickets" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">Derniers tickets</a>
        <button
          onClick={() => { void chargerCaisse(); setGestion(true); }}
          disabled={!caisse?.ouverte}
          className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c] disabled:opacity-40"
          title="Contrôle de caisse, dépôt coffre, apport, sortie, tiroir, fermeture"
        >
          🗄 Caisse
        </button>
        {session.admin && <a href="/caisse/vendeurs" className="px-3 py-1.5 rounded-lg bg-[#2a2d31] hover:bg-[#33373c]">Vendeurs</a>}
        <button onClick={() => void verrouiller()} className="px-3 py-1.5 rounded-lg bg-[#c0392b] font-semibold">🔒 Verrouiller</button>
      </header>

      {info && (
        <div className="text-sm rounded-lg bg-[#2a2d31] px-3 py-2 flex justify-between">
          <span>{info}</span>
          <button onClick={() => setInfo("")}>✕</button>
        </div>
      )}

      <div className="flex-1 min-h-0 grid grid-cols-[1fr_520px] gap-3">
        <Recherche
          mode={mode}
          onMode={(m) => { setMode(m); try { window.localStorage.setItem(CLE_MODE, m); } catch { /* ignore */ } }}
          onAjouter={ajouter}
          focusSignal={focusSignal}
          onDetail={(productId, varianteId) => setDetail({ productId, varianteId })}
          onVaBienAvec={(productId, titre) => setVaBienAvec({ productId, titre })}
          texteExterne={texteExterne}
          serieTest={etat.serie === "TEST"}
        />
        <PanierVue
          panier={panier}
          totaux={totaux}
          surbrillance={surbrillance}
          avis={avis}
          onChange={setPanier}
          onPayer={ouvrirEncaissement}
          onAttente={() => { setAttenteErreur(""); setLibelleAttente(""); }}
          onVider={vider}
          onListe={() => setCreerListe(true)}
          onDetail={(productId, varianteId) => setDetail({ productId, varianteId })}
          onVaBienAvec={(productId, titre) => setVaBienAvec({ productId, titre })}
        />
      </div>

      {encaisser && (
        <Encaissement
          totalCts={totaux.total_cts}
          idTicket={idTicket}
          origineVenteId={panier.annulation_de?.id ?? null}
          carteDisponible={true}
          serieTest={etat.serie === "TEST"}
          envoi={envoi}
          erreur={erreur}
          onValider={(p) => void valider(p)}
          onFermer={() => { setEncaisser(false); setSuiviPaiement(null); setFocusSignal((n) => n + 1); }}
          onSuivi={setSuiviPaiement}
          onEnvoyerComptoir={() => { setEncaisser(false); setSuiviPaiement(null); setAttenteErreur(""); setLibelleAttente(""); }}
        />
      )}

      {gestion && caisse?.ouverte && (
        <GestionCaisse
          vendeur={{ prenom: session.prenom, admin: session.admin }}
          ouverte={caisse.ouverte}
          derniereFermee={caisse.derniere_fermee}
          serieTest={etat.serie === "TEST"}
          onFermer={() => { setGestion(false); setFocusSignal((n) => n + 1); }}
          onRecharger={chargerCaisse}
          onVerrouille={() => void verrouiller()}
          onInfo={setInfo}
        />
      )}

      {caisse && !caisse.ouverte && (
        // Caisse non ouverte : AUCUNE vente possible (décision C4). Écran bloquant.
        <div className="fixed inset-0 z-40 bg-black/85 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#2a2d31] rounded-2xl p-6 flex flex-col gap-4 text-center">
            <div className="text-2xl font-semibold">🗄 Caisse non ouverte</div>
            <div className="opacity-80">
              Vérifie que le fond de <span className="font-semibold">CHF 1&apos;200.00</span> est dans le tiroir, puis ouvre la caisse.
              Elle reste ouverte pour tous les postes jusqu&apos;à la prochaine fermeture.
            </div>
            {caisse.derniere_fermee && (
              <div className="text-sm opacity-60">
                Dernière fermeture : {new Date(caisse.derniere_fermee.fermee_at).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short" })}
                {caisse.derniere_fermee.fermee_par_prenom ? ` par ${caisse.derniere_fermee.fermee_par_prenom}` : ""}
              </div>
            )}
            <button onClick={() => void ouvrirCaisse()} disabled={ouvertureEnvoi} className="h-16 rounded-xl bg-[#2B8AD1] text-xl font-bold disabled:opacity-50">
              {ouvertureEnvoi ? "Ouverture…" : "Ouvrir la caisse — fond 1'200.–"}
            </button>
            {ouvertureErreur && <div className="text-sm text-[#ff8a8a]">⚠ {ouvertureErreur}</div>}
            <div className="grid grid-cols-2 gap-2">
              <a href="/caisse/tickets" className="h-11 rounded-xl bg-[#1f2125] flex items-center justify-center">Derniers tickets</a>
              <button onClick={() => void verrouiller()} className="h-11 rounded-xl bg-[#c0392b] font-semibold">🔒 Verrouiller</button>
            </div>
            {session.admin && (
              <a href="/caisse/journal" className="text-sm underline opacity-70">📒 Journal de caisse</a>
            )}
          </div>
        </div>
      )}

      {fin && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#2a2d31] rounded-2xl p-6 flex flex-col gap-4 text-center">
            <div className="text-[#7fd18b] text-xl font-semibold">✓ Ticket {fin.numero} enregistré</div>
            {fin.rendu_cts !== null && (
              <div>
                <div className="opacity-70">Rendu au client</div>
                <div className="text-5xl font-bold">CHF {ctsVersChf(fin.rendu_cts)}</div>
              </div>
            )}
            {fin.total_cts < 0 && <div className="text-3xl font-bold text-[#ff6b6b]">Remboursé CHF {ctsVersChf(-fin.total_cts)}</div>}
            {(fin.stock_statut === "erreur" || fin.stock_statut === "partiel") && (
              <div className="text-sm text-[#f4c27a]">⚠ Sortie de stock Shopify incomplète — à relancer depuis « Derniers tickets ».</div>
            )}
            <button onClick={imprimerEtVerrouiller} className="h-16 rounded-xl bg-[#2B8AD1] text-xl font-bold">🖨 Imprimer le ticket</button>
            <button onClick={() => { setFin(null); setFocusSignal((n) => n + 1); }} className="h-12 rounded-xl bg-[#1f2125]">
              Nouvelle vente sans imprimer
            </button>
          </div>
        </div>
      )}

      {reprise && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#2a2d31] rounded-2xl p-6 flex flex-col gap-3">
            <div className="text-lg font-semibold">⚠ Le panier contient déjà des articles</div>
            <div className="opacity-80">
              {reprise.panier.lignes.length} ligne(s) · CHF {ctsVersChf(calculerTotaux(reprise.panier.lignes, reprise.panier.rabais).total_cts)}
              {reprise.autreVendeur ? " — commencé par un autre vendeur." : " — ticket non terminé."}
            </div>
            <div className="max-h-40 overflow-y-auto text-sm rounded-lg bg-[#1f2125] p-2">
              {reprise.panier.lignes.map((l) => (
                <div key={l.cle} className={l.qty < 0 ? "text-[#ff6b6b]" : ""}>
                  {l.qty} × {l.titre}{l.variante_titre ? ` / ${l.variante_titre}` : ""}
                </div>
              ))}
            </div>
            <button
              onClick={() => { setPanier({ ...reprise.panier, vendeur_id: session.vendeur_id }); setReprise(null); }}
              className="h-12 rounded-xl bg-[#2B8AD1] font-semibold"
            >
              Continuer ce ticket
            </button>
            <button onClick={() => { setReprise(null); setLibelleAttente(""); }} className="h-12 rounded-xl bg-[#1f2125]">
              ⏸ Le mettre en attente
            </button>
            <button
              onClick={() => { setPanier({ ...PANIER_VIDE, vendeur_id: session.vendeur_id }); setAvis({}); setReprise(null); }}
              className="h-12 rounded-xl bg-[#1f2125] text-[#ff8a8a]"
            >
              🗑 Vider le panier
            </button>
          </div>
        </div>
      )}

      {vaBienAvec && (
        // Sous le détail article (z-40 < z-45) : un clic sur un article ouvre son
        // détail par-dessus ; en le fermant, on revient à la liste.
        <VaBienAvec
          productId={vaBienAvec.productId}
          titre={vaBienAvec.titre}
          masque={Boolean(detail)}
          onFermer={() => { setVaBienAvec(null); setFocusSignal((n) => n + 1); }}
          onOuvrir={(productId) => setDetail({ productId })}
        />
      )}

      {detail && (
        <DetailArticle
          productId={detail.productId}
          varianteId={detail.varianteId}
          onFermer={() => { setDetail(null); setFocusSignal((n) => n + 1); }}
          onAjouter={(item) => ajouter(item)}
          onChercher={(texte) => { setDetail(null); setVaBienAvec(null); setTexteExterne((t) => ({ texte, n: (t?.n ?? 0) + 1 })); }}
        />
      )}

      {ficheOuverte && (
        <PaiementFiche onFermer={() => { setFicheOuverte(false); setFocusSignal((n) => n + 1); }} onEncaisser={encaisserFiche} />
      )}

      {creerListe && (
        <CreerListeAchat
          lignes={panier.lignes}
          vendeur={session.prenom}
          client={panier.client?.libelle ?? null}
          onCree={({ nom, viderPanier }) => {
            setCreerListe(false);
            if (viderPanier) {
              setPanier({ ...PANIER_VIDE, vendeur_id: session.vendeur_id });
              setAvis({});
            }
            setInfo(`Liste d'achat « ${nom} » créée — disponible dans le formulaire d'offre (onglet 🛒 Liste d'achat).`);
          }}
          onFermer={() => setCreerListe(false)}
        />
      )}

      {choisirListe && (
        <ChoisirListeAchat
          onFermer={() => setChoisirListe(false)}
          onCharger={({ nom, lignes, ecartees, sansPrix }) => {
            setChoisirListe(false);
            if (estPaiementFiche(panier.lignes)) {
              setInfo("Paiement fiche en cours : il est seul sur son ticket. Encaisse-le avant de charger une liste.");
              return;
            }
            // Ajout À LA SUITE du panier (comme dans le formulaire d'offre).
            setPanier({ ...panier, vendeur_id: panier.vendeur_id ?? session.vendeur_id, lignes: [...panier.lignes, ...lignes] });
            const morceaux = [`Liste « ${nom} » ajoutée : ${lignes.length} ligne(s).`];
            if (sansPrix) morceaux.push(`${sansPrix} article(s) à la volée sans prix : à compléter (clic sur la ligne).`);
            if (ecartees.length) morceaux.push(`Écarté(s), plus actif(s) dans Shopify : ${ecartees.join(", ")}.`);
            setInfo(morceaux.join(" "));
          }}
        />
      )}

      {alerteStock && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#2a2d31] rounded-2xl p-6 flex flex-col gap-3">
            <div className="text-lg font-semibold text-[#f4c27a]">⚠ Stock insuffisant</div>
            <div>
              <span className="font-semibold">{alerteStock.item.variant}</span> n&apos;est actuellement pas en stock en quantité
              suffisante : {Math.max(alerteStock.item.stock ?? 0, 0)} en stock, {alerteStock.qty} dans le panier.
            </div>
            <div className="text-sm opacity-80">
              {alerteStock.item.inventoryPolicy === "DENY"
                ? "🔴 Article NON réassortable (fin de série) : à vérifier avant de vendre."
                : "Article réassortable : le complément sera commandé au fournisseur."}
            </div>
            <div className="font-semibold">Voulez-vous l&apos;ajouter malgré tout ?</div>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => { setAlerteStock(null); setFocusSignal((n) => n + 1); }} className="h-12 rounded-xl bg-[#1f2125]">Non</button>
              <button
                autoFocus
                onClick={() => { const it = alerteStock.item; setAlerteStock(null); ajouter(it, true); }}
                className="h-12 rounded-xl bg-[#E67E22] text-black font-bold"
              >
                Oui, l&apos;ajouter
              </button>
            </div>
          </div>
        </div>
      )}

      {libelleAttente !== null && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setLibelleAttente(null)}>
          <div className="w-full max-w-md bg-[#2a2d31] rounded-2xl p-5 flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
            <div className="text-lg font-semibold">Mettre le ticket en attente</div>
            <div className="text-sm opacity-70">Aucun stock n&apos;est réservé. Supprimé automatiquement après 7 jours.</div>
            <input
              autoFocus
              value={libelleAttente}
              onChange={(e) => setLibelleAttente(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void mettreEnAttente(libelleAttente)}
              placeholder="Repère (ex. dame au chapeau bleu)"
              name="f-caisse-attente-libelle"
              autoComplete="new-password"
              data-form-type="other"
              className="h-11 rounded-lg bg-[#1f2125] border border-[#3a3d42] px-3 outline-none"
            />
            {attenteErreur && <div className="text-sm text-[#ff8a8a]">⚠ {attenteErreur}</div>}
            <button
              onClick={() => void mettreEnAttente(libelleAttente)}
              disabled={attenteEnvoi}
              className="h-12 rounded-xl bg-[#2B8AD1] font-semibold disabled:opacity-50"
            >
              {attenteEnvoi ? "Enregistrement…" : "⏸ Mettre en attente"}
            </button>
          </div>
        </div>
      )}

      {attenteOuverte && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setAttenteOuverte(false)}>
          <div className="w-full max-w-lg bg-[#2a2d31] rounded-2xl p-5 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between">
              <div className="text-lg font-semibold">Tickets en attente</div>
              <button onClick={() => setAttenteOuverte(false)}>✕</button>
            </div>
            {attentes.length === 0 && <div className="opacity-70">Aucun ticket en attente.</div>}
            {attentes.map((t) => (
              <div key={t.id} className="flex justify-between items-center rounded-lg bg-[#1f2125] px-3 py-2 gap-2">
                <div className="text-sm">
                  <div className="font-semibold">{t.libelle || "Sans repère"}</div>
                  <div className="opacity-70">
                    {t.vendeur_prenom} · {new Date(t.created_at).toLocaleString("fr-CH", { dateStyle: "short", timeStyle: "short" })} · {t.nb_articles ?? "?"} art. · CHF {ctsVersChf(t.total_cts ?? 0)}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => void reprendreAttente(t.id)} className="px-3 h-10 rounded-lg bg-[#2B8AD1] font-semibold">Reprendre</button>
                  <button
                    onClick={async () => {
                      if (!window.confirm("Supprimer ce ticket en attente ?")) return;
                      await fetch(`/api/caisse/attente/${t.id}`, { method: "DELETE" });
                      void chargerAttentes();
                    }}
                    className="px-3 h-10 rounded-lg bg-[#1f2125] text-[#ff8a8a]"
                  >
                    🗑
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
