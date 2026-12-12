"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import MediaLinePicker from "../../offres/nouveau/MediaLinePicker";
import ListeAchatImport from "@/components/ListeAchatImport";
import TransformerModal from "@/components/TransformerModal";
import { isStockCritical } from "@/lib/jc-print-types";
import { manqueNumero, adresseLivraisonEffective } from "@/lib/adresse-utils";
import { badgeStockPicker } from "@/lib/badge-stock-picker";
import ShopifyPickerEtendu from "@/components/ShopifyPickerEtendu";
import VaBienAvecOffre, { type SourceVaBienAvec } from "@/components/VaBienAvecOffre";
import {
  cleModeService, cleValeurService, type ModeService,
  codesServicesPerso, prochainCodeServicePerso, cleLibelleServicePerso, clesServicePerso,
  totalServicesPerso, MAX_SERVICES_PERSO,
} from "@/lib/service-affichage";
import { lireMention, ecrireMention, texteMention, AUCUNE_MENTION, type EtatMention } from "@/lib/mention-vente";
import MoodboardReglages from "@/components/MoodboardReglages";
import { lireReglagesMoodboard, reglagesAEcrire, REGLAGES_MOODBOARD_DEFAUT, type ReglagesMoodboard } from "@/lib/moodboard";

type FormType = "Offre" | "Commande";
type ClientType = "Privé (prix TTC)" | "Pro (prix HT)";
type PaymentMode =
  | "Paiement d'avance à la commande"
  | "Acompte de 50% à la commande"
  | "Paiement à 30 jours";
type DeliveryMode = "Livraison à domicile" | "À l'emporter";
type OfferStatus = "En cours" | "Envoyée" | "Acceptée" | "Refusée";

// Type retourné par l'API /api/shopify-search
type ShopifyItem = {
  id: string;
  sku: string;
  variant: string;
  price: string;
  compareAtPrice: string | null;
  stock: number | null;
  inventoryPolicy: "DENY" | "CONTINUE" | null;
  productUrl: string;
  variantImage: string;
  image1: string;
  image2: string;
  image3: string;
  delaiLivraison?: string;
  orderUnit?: number | null;
  // Champs produit (07.10.2026) : regroupement produit/variante de la vue etendue.
  productHandle?: string;
  productTitle?: string;
  variantTitle?: string;
  vendor?: string;
  productImage?: string;
  has3d?: boolean;                 // modèle 3D dans l'index (badge « 3D », planner)
  productId?: string;              // gid de la fiche produit — « Va bien avec » (12.12.2026)
};

// Badge de stock du picker (P1-47) : deplace dans lib/badge-stock-picker.ts
// le 07.10.2026, partage avec la vue etendue (components/ShopifyPickerEtendu.tsx).

// Cle de resolution 3D d'une ligne : "gid|sku" ("" si ni l'un ni l'autre).
// Sert au cache du badge 3D des lignes (voir /api/modeles-3d/lignes).
function cle3dLigne(l: { shopifyVariantId?: string; sku?: string }): string {
  const gid = (l.shopifyVariantId || "").trim();
  const sku = (l.sku || "").trim();
  return gid || sku ? `${gid}|${sku}` : "";
}

type QuoteLine = {
  id: string;
  type: "product" | "custom" | "comment" | "media";
  image?: string;
  sku: string;
  title: string;
  unitPrice: number;
  qty: number;
  stock?: number | null | "sur_commande";
  inventoryPolicy?: "DENY" | "CONTINUE";
  lineDiscount?: number;          // total ligne (= qty × lineDiscountPerUnit), dérivé
  lineDiscountPerUnit?: number;   // rabais à la pièce en CHF — source de vérité
  shopifyLocked?: boolean;
  shopifyVariantId?: string;      // gid variante Shopify — matching stock fiable (SKU non unique)
  delaiLivraison?: string;        // « 2–3 semaines » — écrit par refreshStock, figé J0 sur une commande
  orderUnit?: number;             // vente par multiple de N pièces (tag orderunitN) — mémorisé à l'ajout, jamais relu
  // ── Lignes média uniquement ──
  mediaUrl?: string;
  mediaSize?: "small" | "medium" | "large";
  mediaSource?: "library" | "upload";
};

type DraftSnapshot = {
  formType: FormType;
  clientType: ClientType;
  paymentMode: PaymentMode;
  deliveryMode: DeliveryMode | "";
  offerStatus: OfferStatus;
  date: string;
  commercial: string;
  offerNumber: string;
  reference: string;
  societe: string;
  nom: string;
  prenom: string;
  complement_nom: string;
  rue: string;
  rue2: string;
  numero: string;
  npa: string;
  ville: string;
  telephone1: string;
  telephone2: string;
  email: string;
  livrDiff: boolean;
  livrSociete: string;
  livrNom: string;
  livrPrenom: string;
  livr_complement_nom: string;
  livrTel: string;
  livrRue: string;
  livrRue2: string;
  livrNumero: string;
  livrNpa: string;
  livrVille: string;
  lines: QuoteLine[];
  discount: string;
  discountPercent: string;
  remarks: string;
  notesInternes: string;
  leadTime: string;
  validiteDuree: string;
  accesLivraison: string;
  moodboard?: ReglagesMoodboard; // planche couleurs en fin d'offre (12.10.2026)
  manualRounding: string; // stocké pour compatibilité
  enabledServices: Record<string, boolean>;
  servicePrices: Record<string, string>;
};

// ── Services selon le document Jardin-Confort ──
const serviceOptions = [
  { code: "montage",       label: "Frais de montage",                                    defaultPrice: "" as unknown as number  },
  { code: "poste",         label: "Livraison des colis par La Poste",                    defaultPrice: 9  },
  { code: "trottoir",      label: "Livraison colis franco trottoir par transporteur",    defaultPrice: 59  },
  { code: "etage",         label: "Livraison « à l'étage » et déballage des articles",  defaultPrice: 79  },
  { code: "etage_montage", label: "Livraison « à l'étage », déballage et montage",      defaultPrice: 119 },
  { code: "reprise",       label: "Reprise et recyclage des anciens meubles",            defaultPrice: 60  },
];

// TVA Suisse 2024 : 8.1%
const TVA_RATE = 0.081;

const STATUS_CONFIG: Record<OfferStatus, { color: string; bg: string; border: string }> = {
  "En cours": { color: "#f59e0b", bg: "rgba(245,158,11,0.15)",  border: "rgba(245,158,11,0.4)"  },
  "Envoyée":  { color: "#60a5fa", bg: "rgba(96,165,250,0.15)",  border: "rgba(96,165,250,0.4)"  },
  "Acceptée": { color: "#4ade80", bg: "rgba(74,222,128,0.15)",  border: "rgba(74,222,128,0.4)"  },
  "Refusée":  { color: "#f87171", bg: "rgba(248,113,113,0.15)", border: "rgba(248,113,113,0.4)" },
};

function formatMoney(value: number) {
  // Format suisse avec points : CHF 1'234.90
  const formatted = new Intl.NumberFormat("de-CH", {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value);
  return `CHF ${formatted}`;
}

function todayForInput() { return new Date().toISOString().slice(0, 10); }

function generateOfferNumber() {
  // Le vrai numéro DEV-2026-XXX est généré par Supabase au moment de l'enregistrement
  // On retourne une chaîne vide — le numéro s'affiche après "Enregistrer & URL"
  return "";
}



function normalizeSwissPhone(raw: string) {
  const digits = raw.replace(/[^\d]/g, "");
  if (!digits) return "";
  let n = digits;
  if (n.startsWith("0041")) n = "41" + n.slice(4);
  else if (n.startsWith("0")) n = "41" + n.slice(1);
  else if (!n.startsWith("41")) n = "41" + n;
  const t = n.slice(0, 11);
  return ["+" + t.slice(0, 2), t.slice(2, 4), t.slice(4, 7), t.slice(7, 9), t.slice(9, 11)].filter(Boolean).join(" ");
}


// Téléphone international flexible (pour téléphone 2 et téléphone livraison) :
// garde uniquement les caractères valides d'un numéro international.
// Pas de reformatage automatique → l'utilisateur reste libre du format.
function sanitizePhoneInternational(raw: string) {
  return raw.replace(/[^\d\s+()\-./]/g, "").slice(0, 25);
}

function sanitizeNpa(v: string) { return v.replace(/[^\d]/g, "").slice(0, 4); }

// Client sans e-mail (01.09.2026).
// L'e-mail est obligatoire ET sert de clé de rattachement au dossier client
// (api/clients/[id] cherche les documents par client_email en priorité, avant
// nom+npa). Une adresse bidon partagée entre deux clients fusionne donc leurs
// dossiers sans aucun signal — décision D7 : « vide se voit, faux ne se voit pas ».
// D'où ce générateur : une adresse unique PAR CLIENT, reconnaissable au premier
// coup d'œil, sur notre domaine. Le préfixe fixe SANS_EMAIL_PREFIXE est le
// contrat : c'est lui que Make (filtre d'envoi), les pages d'impression ou la
// To-do pourront tester plus tard. Ne pas le changer sans repasser sur ces
// consommateurs.
const SANS_EMAIL_PREFIXE = "sans-email.";
const SANS_EMAIL_DOMAINE = "jardinconfort.ch";

function slugPourEmail(v: string) {
  return v
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")   // accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")                          // tout le reste → tiret
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
}

function genererEmailSansContact(nom: string, npa: string): string {
  const base = [slugPourEmail(nom), sanitizeNpa(npa)].filter(Boolean).join("-");
  // Jeton court : deux homonymes du même NPA ne doivent jamais partager l'adresse.
  const jeton = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
  return `${SANS_EMAIL_PREFIXE}${base ? base + "-" : ""}${jeton}@${SANS_EMAIL_DOMAINE}`;
}

function estEmailSansContact(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().startsWith(SANS_EMAIL_PREFIXE);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const MAX = 800; // max 800px
      let w = img.width, h = img.height;
      if (w > MAX || h > MAX) {
        if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
        else { w = Math.round(w * MAX / h); h = MAX; }
      }
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.7)); // qualité 70%
    };
    img.onerror = reject;
    img.src = url;
  });
}

function cloneLines(lines: QuoteLine[]) {
  return lines.map((l) => {
    const clone = { ...l };
    // Migration douce : anciens brouillons sans lineDiscountPerUnit.
    // On dérive le rabais unitaire depuis l'ancien total (neutre : (total/qty)×qty = total).
    if (clone.lineDiscountPerUnit == null && (clone.lineDiscount || 0) > 0 && clone.qty > 0) {
      clone.lineDiscountPerUnit = Math.round(((clone.lineDiscount || 0) / clone.qty) * 100) / 100;
    }
    return clone;
  });
}

const initialEnabledServices = Object.fromEntries(serviceOptions.map((s) => [s.code, false]));
const initialServicePrices   = Object.fromEntries(serviceOptions.map((s) => [s.code, String(s.defaultPrice)]));

type PlaceSuggestion = {
  placeId: string;
  label: string;
  road?: string;
  houseNumber?: string;
  postcode?: string;
  city?: string;
};

// ────────────────────────────────────────────────────────────────────
// COMPOSANT PARTAGÉ : formulaire de brouillon (création + édition)
// ────────────────────────────────────────────────────────────────────
//
// Utilisé par DEUX pages :
//   - app/drafts/nouveau/page.tsx       → <DraftFormulaire />
//   - app/drafts/[slug]/editer/page.tsx → <DraftFormulaire initialSlug={slug} />
//
// Mode création (pas de prop) :
//   - state initial vide
//   - premier save = POST /api/drafts → bascule en mode édition
//
// Mode édition (initialSlug fourni) :
//   - au montage, fetch GET /api/drafts/[slug] pour hydrater le state
//   - tous les saves = PUT /api/drafts/[slug]
//   - 404 si le brouillon n'existe pas (affichage géré dans le composant)
//   - 409 si le brouillon a été transformé en offre (affichage géré)
type DraftFormulaireProps = {
    initialSlug?: string;
    revisionMode?: boolean;
    commandeSlug?: string;
  };

export default function DraftFormulaire({ initialSlug, revisionMode = false, commandeSlug }: DraftFormulaireProps) {
  const router = useRouter();

  const [formType, setFormType]       = useState<FormType>("Offre");
  const [clientType, setClientType]   = useState<ClientType>("Privé (prix TTC)");
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("Paiement d'avance à la commande");
 const [deliveryMode, setDeliveryMode] = useState<DeliveryMode | "">("");
  const [offerStatus, setOfferStatus] = useState<OfferStatus>("En cours");
  const [date, setDate]               = useState(todayForInput());
  const [commercial, setCommercial]   = useState("");
  const [offerNumber, setOfferNumber] = useState(() => generateOfferNumber());

  const [societe, setSociete]         = useState("");
  const [nom, setNom]                 = useState("");
  const [prenom, setPrenom]           = useState("");
  const [complementNom, setComplementNom] = useState("");
  const [rue, setRue]                 = useState("");
  const [adresseChoisie, setAdresseChoisie] = useState(false);
  const [adresseLivrChoisie, setAdresseLivrChoisie] = useState(false);
  const [numero, setNumero]           = useState("");
  const [rue2, setRue2]               = useState("");
  const [npa, setNpa]                 = useState("");
  const [ville, setVille]             = useState("");
  const [telephone1, setTelephone1]   = useState("");
  const [telephone2, setTelephone2]   = useState("");
  const [email, setEmail]             = useState("");

  // Adresse de livraison (si différente)
  const [livrDiff, setLivrDiff]       = useState(false);
  const [livrSociete, setLivrSociete] = useState("");
  const [livrNom, setLivrNom]         = useState("");
  const [livrPrenom, setLivrPrenom]   = useState("");
  const [livrComplementNom, setLivrComplementNom] = useState("");
  const [livrTel, setLivrTel]         = useState("");
  const [livrRue, setLivrRue]         = useState("");
  const [livrRue2, setLivrRue2]       = useState("");
  const [livrNumero, setLivrNumero]   = useState("");
  const [livrNpa, setLivrNpa]         = useState("");
  const [livrVille, setLivrVille]     = useState("");

  // Référence commande
  const [reference, setReference]     = useState("");

  const [search, setSearch]           = useState("");
  // ── Moteur de recherche Shopify réel ──
  const [shopifyItems, setShopifyItems]     = useState<ShopifyItem[]>([]);
  const [shopifyLoading, setShopifyLoading] = useState(false);
  const [shopifyError, setShopifyError]     = useState("");

  const [lines, setLines]             = useState<QuoteLine[]>([]);

  const [customSku, setCustomSku]       = useState("");
  const [customTitle, setCustomTitle]   = useState("");
  const [customPrice, setCustomPrice]   = useState("");
  const [customQty, setCustomQty]       = useState("1");
  const [customStock, setCustomStock]   = useState("");
  const [customImage, setCustomImage]   = useState("");
  const [customMention, setCustomMention] = useState<EtatMention>(AUCUNE_MENTION);
  const [discount, setDiscount]         = useState("0");
  const [discountPercent, setDiscountPercent] = useState("0");
  const [remarks, setRemarks]           = useState("");
  const [notesInternes, setNotesInternes] = useState("");
  const [ambianceImages, setAmbianceImages] = useState<{id: string; dataUrl: string; legende: string}[]>([]);
  const [leadTime, setLeadTime]         = useState("Dès disponible");
  const [validiteDuree, setValiditeDuree] = useState("30 jours");
  const [accesLivraison, setAccesLivraison] = useState("");
  // Planche couleurs et matières (12.10.2026) — décochée par défaut.
  const [moodboard, setMoodboard] = useState<ReglagesMoodboard>(REGLAGES_MOODBOARD_DEFAUT);
  // arrondi : toujours stocké comme string, toujours <= 0
  const [roundingStr, setRoundingStr]   = useState("");
  // Autocomplétion adresse — Google Places
  const [enabledServices, setEnabledServices] = useState<Record<string, boolean>>(initialEnabledServices);
  const [servicePrices, setServicePrices]     = useState<Record<string, string>>(initialServicePrices);

  const [undoSnapshot, setUndoSnapshot]     = useState<QuoteLine[] | null>(null);
  // Mode révision : qté d'origine des lignes héritées de la commande (id → qty).
  // Sert à brider la qté (baisse autorisée, hausse interdite → passer par le picker).
  const [inheritedQty, setInheritedQty]     = useState<Map<string, number>>(new Map());
  const [draftSavedAt, setDraftSavedAt]     = useState("");
  const [draggedLineId, setDraggedLineId]   = useState<string | null>(null);
  const [justAddedLineId, setJustAddedLineId] = useState<string | null>(null);
  const [flashProductId, setFlashProductId] = useState<string | null>(null);
  const [draggedAmbianceId, setDraggedAmbianceId] = useState<string | null>(null);
  const [openDiscountLines, setOpenDiscountLines] = useState<Set<string>>(new Set());
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [activeTab, setActiveTab]           = useState<"shopify" | "custom" | "liste">("shopify");
  const [darkMode, setDarkMode]             = useState(true);
  const [wideMode, setWideMode]             = useState(true);
  const [filterInStock, setFilterInStock]   = useState(false);
  // Vue etendue du picker Shopify (panneau plein ecran, meme recherche).
  const [pickerEtendu, setPickerEtendu]     = useState(false);
  // « ✨ Va bien avec » (12.12.2026) : fenetre des articles recommandes par
  // Shopify, ouverte a la demande depuis une ligne ou un resultat de recherche.
  // Jamais enregistre dans le document.
  const [vaBienAvec, setVaBienAvec]         = useState<SourceVaBienAvec | null>(null);
  // Badge 3D des lignes : cle "gid|sku" -> modele 3D dans l'index (lecture seule,
  // jamais enregistre dans le document : la 3D peut arriver apres l'offre).
  const [cache3d, setCache3d]               = useState<Record<string, boolean>>({});
  // Champ prix du service personnalise : focus apres l'avertissement « sans prix ».
  // Garde-fou stock : ids des lignes critiques (non-réassortables + qté > stock)
  // que le commercial a explicitement confirmées. Vidé si la ligne sort de l'état critique.
  const [confirmedCritical, setConfirmedCritical] = useState<Record<string, boolean>>({});

  // ── Supabase — sauvegarde brouillon ──
  //
  // currentSlug : null tant que le brouillon n'a pas été persisté en base.
  //   Au premier save réussi (POST /api/drafts), passe à "dra-001-x7k2m".
  //   Les saves ultérieurs feront un PUT /api/drafts/[slug].
  //
  // isDirty : true dès qu'un champ a été modifié depuis le dernier save.
  //   Utilisé pour : (1) auto-save toutes les 2 min, (2) garde-fou beforeunload,
  //   (3) ne pas re-sauver inutilement.
  //
  // saveStatus : pilote la pastille visuelle (vert/orange/rouge) à côté du bouton.
  //   "idle"   = pas encore sauvé ou rien à sauver (pastille grise/cachée)
  //   "saving" = save en cours (pastille orange)
  //   "saved"  = dernier save OK (pastille verte)
  //   "error"  = dernier save échoué (pastille rouge)
  //
  // lastSavedAt : timestamp du dernier save réussi, pour l'affichage "Enregistré il y a Xs".
  //
  // Note : isInitializingRef permet d'éviter que les useEffect de préfill (?from_copy=1,
  // ?prefill=...) déclenchent isDirty au montage. Le formulaire n'est "dirty" qu'à partir
  // de la première modif utilisateur réelle.
  const [currentSlug, setCurrentSlug]       = useState<string | null>(initialSlug ?? null);
  const [isDirty, setIsDirty]               = useState(false);
  const [saveStatus, setSaveStatus]         = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [lastSavedAt, setLastSavedAt]       = useState<Date | null>(null);

  // ── Chargement initial (mode édition uniquement) ──
  //
  // initialLoadStatus pilote l'affichage pendant le fetch du brouillon existant :
  //   "loading"     : en cours de chargement (skeleton ou message)
  //   "ready"       : brouillon chargé, formulaire utilisable
  //   "not_found"   : 404 — slug invalide ou brouillon supprimé
  //   "transformed" : ce brouillon a été transformé en offre, modif interdite
  //   "error"       : autre erreur réseau / serveur
  //
  // En mode création (pas de initialSlug), on saute direct à "ready".
  const [initialLoadStatus, setInitialLoadStatus] = useState<
    "loading" | "ready" | "not_found" | "transformed" | "error"
  >((initialSlug || (revisionMode && commandeSlug)) ? "loading" : "ready");
  const [initialLoadError, setInitialLoadError] = useState<string>("");
  const [transformedInfo, setTransformedInfo]   = useState<{
    transformed_at: string;
    transformed_into_offre_slug: string | null;
  } | null>(null);
  const [savedAtTick, setSavedAtTick]       = useState(0); // tick 10s pour rafraîchir "il y a Xs"
  const [isSaving, setIsSaving]             = useState(false);
  const [saveError, setSaveError]           = useState("");
  // ── Modal de transformation brouillon → offre (Session 5)
  // Réutilise components/TransformerModal.tsx pour éviter au commercial
  // de devoir aller dans le dashboard juste pour transformer.
  const [showTransformModal, setShowTransformModal] = useState(false);
  const isInitializingRef = useRef(true);
  const customImageInputRef = useRef<HTMLInputElement | null>(null);
  const remarksEditorRef = useRef<HTMLDivElement | null>(null);
  const addrDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const livrDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clientSearchRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [clientSuggestions, setClientSuggestions] = useState<{
    id: number; numero_client: string; nom: string; prenom: string | null;
    societe: string | null; email: string | null; tel1: string | null; tel2: string | null;
    rue: string | null; rue2: string | null; numero_rue: string | null;
    npa: string | null; ville: string | null;
    complement_nom: string | null; livr_complement_nom: string | null;
  }[]>([]);
  const [clientSearchField, setClientSearchField] = useState<"nom"|"email"|"tel"|"societe"|null>(null)
  const [selectedClientId, setSelectedClientId] = useState<number|null>(null)
  const [clientDropdownIndex, setClientDropdownIndex] = useState<number>(-1)

  async function searchClients(q: string, field: "nom"|"email"|"tel"|"societe") {
    if (q.length < 2) { setClientSuggestions([]); return }
    try {
      let searchQ = q
      if (field === "tel") {
        let digits = q.replace(/[^\d]/g, "")
        if (digits.startsWith("0041")) digits = digits.slice(4)
        else if (digits.startsWith("41") && digits.length > 6) digits = digits.slice(2)
        else if (digits.startsWith("0")) digits = digits.slice(1)
        searchQ = digits.length >= 2 ? digits : q
      }
      const res = await fetch(`/api/clients?q=${encodeURIComponent(searchQ)}&limit=5`)
      const json = await res.json()
      setClientSuggestions(json.clients || [])
      setClientSearchField(field)
    } catch { setClientSuggestions([]) }
  }

  function applyClient(c: typeof clientSuggestions[0]) {
    setNom(c.nom || "")
    setPrenom(c.prenom || "")
    setSociete(c.societe || "")
    setComplementNom(c.complement_nom || "")
    setEmail(c.email || "")
    setTelephone1(c.tel1 || "")
    setTelephone2(c.tel2 || "")
    const rueComplete = [c.rue, c.numero_rue].filter(Boolean).join(" ")
    setRue(rueComplete)
    setNumero("")
    setRue2(c.rue2 || "")
    setNpa(c.npa || "")
    setVille(c.ville || "")
    setSelectedClientId(c.id)
    setClientSuggestions([])
  }

  function onClientFieldChange(val: string, field: "nom"|"email"|"tel"|"societe", setter: (v:string)=>void) {
    setter(val)
    setSelectedClientId(null)
    setClientDropdownIndex(-1)
    if (clientSearchRef.current) clearTimeout(clientSearchRef.current)
    clientSearchRef.current = setTimeout(() => searchClients(val, field), 300)
  }

  // Fermeture manuelle du dropdown (bouton ✕, Escape, clic extérieur)
  function forceCloseDropdown() {
    setClientSuggestions([])
    setClientSearchField(null)
    setClientDropdownIndex(-1)
    if (clientSearchRef.current) clearTimeout(clientSearchRef.current)
  }

  // Navigation clavier dans le dropdown
  function handleClientKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (clientSuggestions.length === 0) return
    if (e.key === "Escape") {
      e.preventDefault()
      forceCloseDropdown()
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      setClientDropdownIndex(i => Math.min(i + 1, clientSuggestions.length - 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setClientDropdownIndex(i => Math.max(i - 1, -1))
    } else if (e.key === "Enter" && clientDropdownIndex >= 0) {
      e.preventDefault()
      applyClient(clientSuggestions[clientDropdownIndex])
    }
  }

  function closeClientDropdown() {
    setTimeout(() => setClientSuggestions([]), 200)
  }

  // ── Google Places Autocomplete ──
  // State pour les deux champs d'adresse
  const [addrSuggestions, setAddrSuggestions]         = useState<PlaceSuggestion[]>([]);
  const [livrAddrSuggestions, setLivrAddrSuggestions] = useState<PlaceSuggestion[]>([]);

  // Charger le script Google Maps — non nécessaire avec le proxy /api/places

  async function fetchGoogleSuggestions(query: string): Promise<PlaceSuggestion[]> {
    if (query.length < 3) return [];
    try {
      const res = await fetch(`/api/places?type=autocomplete&q=${encodeURIComponent(query)}`);
      const json = await res.json();
      if (json.status !== "OK" && json.status !== "ZERO_RESULTS") return [];
      return (json.predictions || []).map((p: {place_id: string; description: string}) => ({
        placeId: p.place_id,
        label: p.description.replace(", Suisse", "").replace(", Switzerland", ""),
      }));
    } catch { return []; }
  }

  async function fetchPlaceDetails(placeId: string): Promise<PlaceSuggestion | null> {
    try {
      const res = await fetch(`/api/places?type=details&place_id=${encodeURIComponent(placeId)}`);
      const json = await res.json();
      if (json.status !== "OK") return null;
      const comps: {types: string[]; long_name: string; short_name: string}[] = json.result?.address_components || [];
      const get = (type: string) => comps.find(c => c.types.includes(type))?.long_name || "";
      const getShort = (type: string) => comps.find(c => c.types.includes(type))?.short_name || "";
      return {
        placeId,
        label: "",
        road: get("route"),
        houseNumber: get("street_number"),
        postcode: getShort("postal_code").slice(0, 4),
        city: get("locality") || get("administrative_area_level_2"),
      };
    } catch { return null; }
  }

  // Adresse facturation
  function onRueChange(val: string) {
    setRue(val);
    if (adresseChoisie && val.startsWith(rue)) {
      setAddrSuggestions([]);
      return;
    }
    setAdresseChoisie(false);
    if (addrDebounceRef.current) clearTimeout(addrDebounceRef.current);
    addrDebounceRef.current = setTimeout(async () => {
      const suggestions = await fetchGoogleSuggestions(val);
      setAddrSuggestions(suggestions);
    }, 400);
  }

  async function applyAddrSuggestion(s: PlaceSuggestion) {
    setAddrSuggestions([]);
    const details = await fetchPlaceDetails(s.placeId);
    if (details) {
      if (details.road) setRue(details.road);
      if (details.houseNumber) setNumero(details.houseNumber);
      if (details.postcode) setNpa(details.postcode);
      if (details.city) setVille(details.city);
      setAdresseChoisie(true);
    } else {
      // Fallback : afficher le label brut
      setRue(s.label);
      setAdresseChoisie(true);
    }
  }

  // Adresse livraison
  function onLivrRueChange(val: string) {
    setLivrRue(val);
    if (adresseLivrChoisie && val.startsWith(livrRue)) {
      setLivrAddrSuggestions([]);
      return;
    }
    setAdresseLivrChoisie(false);
    if (livrDebounceRef.current) clearTimeout(livrDebounceRef.current);
    livrDebounceRef.current = setTimeout(async () => {
      const suggestions = await fetchGoogleSuggestions(val);
      setLivrAddrSuggestions(suggestions);
    }, 400);
  }

  async function applyLivrSuggestion(s: PlaceSuggestion) {
    setLivrAddrSuggestions([]);
    const details = await fetchPlaceDetails(s.placeId);
    if (details) {
      if (details.road) setLivrRue(details.road);
      if (details.houseNumber) setLivrNumero(details.houseNumber);
      if (details.postcode) setLivrNpa(details.postcode);
      if (details.city) setLivrVille(details.city);
      setAdresseLivrChoisie(true);
    } else {
      setLivrRue(s.label);
      setAdresseLivrChoisie(true);
    }
  }
  

  // ── Recherche Shopify avec debounce 250ms + AbortController ──
  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setShopifyItems([]);
      setShopifyError("");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setShopifyLoading(true);
        setShopifyError("");
        const res = await fetch(`/api/shopify-search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Erreur de recherche");
        setShopifyItems(json.items || []);
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setShopifyError((err as Error).message || "Erreur inconnue");
          setShopifyItems([]);
        }
      } finally {
        setShopifyLoading(false);
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search]);

  // ── Badge 3D des lignes : resolution par /api/modeles-3d/lignes ──
  // Une cle n'est demandee qu'une fois par session (cache3d). Debounce 400 ms
  // pour ne pas interroger a chaque frappe dans un SKU libre.
  const cles3d = useMemo(() => {
    const set = new Set<string>();
    for (const l of lines) {
      if (l.type !== "product" && l.type !== "custom") continue;
      const k = cle3dLigne(l);
      if (k) set.add(k);
    }
    return Array.from(set).sort().join("\n");
  }, [lines]);

  useEffect(() => {
    const manquantes = cles3d ? cles3d.split("\n").filter((k) => !(k in cache3d)) : [];
    if (!manquantes.length) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/modeles-3d/lignes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lignes: manquantes.map((k) => {
              const [gid, sku] = k.split("|");
              return { id: k, shopifyVariantId: gid || null, sku: sku || null };
            }),
          }),
          signal: controller.signal,
        });
        const json = (await res.json()) as { has3d?: Record<string, boolean> };
        const has3d = json.has3d || {};
        setCache3d((c) => {
          const n = { ...c };
          for (const k of manquantes) n[k] = Boolean(has3d[k]);
          return n;
        });
      } catch { /* jamais bloquant : pas de badge */ }
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cles3d, cache3d]);

  const subTotal = useMemo(() =>
    lines.reduce((s, l) => {
      if (l.type === "comment" || l.type === "media") return s;
      const lineTotal = l.qty * l.unitPrice - (l.lineDiscount || 0);
      return s + lineTotal;
    }, 0),
    [lines]
  );

  const discountValue = useMemo(() => {
    const pct = Number(discountPercent || 0);
    if (pct > 0) return Math.round(subTotal * pct) / 100;
    return Number(discount || 0);
  }, [discount, discountPercent, subTotal]);

  const serviceTotal = useMemo(() => {
    const fixed = serviceOptions.reduce((s, srv) => {
      if (!enabledServices[srv.code]) return s;
      return s + Number(servicePrices[srv.code] || 0);
    }, 0);
    const custom = totalServicesPerso(enabledServices, servicePrices);
    return fixed + custom;
  }, [enabledServices, servicePrices]);

  const totalAfterDiscount = subTotal - discountValue;
  const totalPlusServices  = totalAfterDiscount + serviceTotal;

  // Arrondi : toujours négatif ou zéro
  const roundingValue = Math.min(0, Number(roundingStr) || 0);
  const totalAfterRounding = totalPlusServices + roundingValue;

  // ── TVA calculée DEPUIS LE TOTAL FINAL (après arrondi) ──
  const isPrivateTTC = clientType === "Privé (prix TTC)";

  // Privé TTC  : TVA incluse dans le prix → extraction
  // Pro HT     : TVA à ajouter
  const tvaAmount = isPrivateTTC
    ? totalAfterRounding - totalAfterRounding / (1 + TVA_RATE)
    : totalAfterRounding * TVA_RATE;

  const finalTotal = isPrivateTTC
    ? totalAfterRounding               // TTC déjà inclus
    : totalAfterRounding + tvaAmount;  // HT + TVA

  const missingRequired = { nom: !nom.trim(), ville: !ville.trim(), email: !email.trim(), commercial: !commercial.trim(), deliveryMode: !deliveryMode };
  const isFormValid = !missingRequired.nom && !missingRequired.ville && !missingRequired.email && !missingRequired.commercial && !missingRequired.deliveryMode;

  // ── helpers ──
  function captureUndo() { setUndoSnapshot(cloneLines(lines)); }
  function highlightAdded(id: string) {
    setJustAddedLineId(id);
    window.setTimeout(() => setJustAddedLineId((c) => (c === id ? null : c)), 1400);
  }

  function addShopifyItem(item: ShopifyItem) {
    captureUndo();
    const id = `shopify-${Date.now()}`;
    const stockVal: QuoteLine["stock"] = item.stock === null ? null : item.stock === 0 ? "sur_commande" : item.stock;
    const price = parseFloat(item.price) || 0
    const compareAt = item.compareAtPrice ? parseFloat(item.compareAtPrice) : 0
    const hasPromo = compareAt > price
    // Vente par multiple (tag orderunitN) : la ligne démarre à N, pas à 1.
    const orderUnit = item.orderUnit && item.orderUnit > 1 ? item.orderUnit : undefined
    setLines((c) => [...c, {
      id,
      type: "product",
      shopifyVariantId: item.id,
      image: item.variantImage,
      sku: item.sku,
      title: item.variant,
      unitPrice: hasPromo ? compareAt : price,
      qty: orderUnit ?? 1,
      stock: stockVal,
      // Le rabais TOTAL de la ligne suit la quantité de départ : une ligne qui
      // démarre à N pièces (orderUnit) part avec N × le rabais unitaire.
      // Corrigé le 01.09.2026 — avant, une promo sur un article « par 2 »
      // affichait le rabais d'une seule pièce (7.7% au lieu de 15%).
      lineDiscount: hasPromo ? Math.round((compareAt - price) * (orderUnit ?? 1) * 100) / 100 : 0,
      lineDiscountPerUnit: hasPromo ? Math.round((compareAt - price) * 100) / 100 : 0,
      shopifyLocked: true,
      inventoryPolicy: item.inventoryPolicy === "DENY" ? "DENY" : "CONTINUE",
      delaiLivraison: item.delaiLivraison || undefined,
      orderUnit,
    }]);
    highlightAdded(id);
    setFlashProductId(item.id);
    window.setTimeout(() => setFlashProductId((c) => c === item.id ? null : c), 900);
  }

  function addCustomLine() {
    captureUndo();
    const id = `custom-${Date.now()}`;
    const stockParsed = customStock.trim() === "" ? null : parseInt(customStock, 10);
    setLines((c) => [...c, { id, type: "custom", image: customImage, sku: customSku.trim(), title: ecrireMention(customTitle.trim(), customMention), unitPrice: Number(customPrice || 0), qty: Math.max(1, parseInt(customQty || "1", 10)), stock: isNaN(stockParsed as number) ? null : stockParsed }]);
    setCustomSku(""); setCustomTitle(""); setCustomPrice(""); setCustomQty("1"); setCustomStock(""); setCustomImage(""); setCustomMention(AUCUNE_MENTION);
    if (customImageInputRef.current) customImageInputRef.current.value = "";
    highlightAdded(id);
  }

  // Boutons +/- de la quantite (07.10.2026). Memes regles que la saisie au clavier :
  // pas de N pour un article vendu par multiple (orderunit), minimum 1 (ou N),
  // et en revision jamais au-dessus de la qte d'origine (hausse = nouvelle ligne).
  function capQtyLigne(line: QuoteLine): number {
    return revisionMode && inheritedQty.has(line.id) ? (inheritedQty.get(line.id) as number) : Infinity;
  }
  function pasQtyLigne(line: QuoteLine): number {
    return line.orderUnit && line.orderUnit > 1 ? line.orderUnit : 1;
  }
  function stepQty(line: QuoteLine, sens: 1 | -1) {
    const u = pasQtyLigne(line);
    const next = sens > 0 ? Math.floor(line.qty / u) * u + u : Math.ceil(line.qty / u) * u - u;
    const borne = Math.min(Math.max(next, u), capQtyLigne(line));
    if (borne !== line.qty) updateLine(line.id, { qty: borne });
  }

  // Mentions « Expo » / « Soldes » (10.10.2026, lib/mention-vente.ts). Ecrites a
  // la fin du titre : visibles partout ou le titre l'est (client, impressions,
  // WinBiz). Valable aussi sur une ligne Shopify, dont le titre reste verrouille
  // a la main. En revision, une ligne heritee de la commande ne change pas de
  // mention : c'est une preuve, et le resume de revision ne suit pas les titres.
  function mentionVerrouillee(line: QuoteLine): boolean {
    return revisionMode && inheritedQty.has(line.id);
  }
  function basculerMentionLigne(line: QuoteLine, cle: keyof EtatMention) {
    if (mentionVerrouillee(line)) return;
    const etat = lireMention(line.title);
    captureUndo();
    updateLine(line.id, { title: ecrireMention(line.title, { ...etat, [cle]: !etat[cle] }) });
  }
  function renderMentionsLigne(line: QuoteLine) {
    const m = lireMention(line.title);
    const verrou = mentionVerrouillee(line);
    const titreVerrou = "Ligne d'origine de la commande : mention non modifiable en révision";
    return (
      <span className="jc-svc-modes jc-mention-btns screenOnly">
        <button type="button" className={`jc-svc-mode${m.expo ? " jc-svc-mode-on" : ""}`}
          aria-pressed={m.expo} disabled={verrou}
          title={verrou ? titreVerrou : "Article d'exposition : ni repris ni échangé, vendu en l'état"}
          onClick={() => basculerMentionLigne(line, "expo")}>Expo</button>
        <button type="button" className={`jc-svc-mode${m.soldes ? " jc-svc-mode-on" : ""}`}
          aria-pressed={m.soldes} disabled={verrou}
          title={verrou ? titreVerrou : "Article soldé : ni repris ni échangé"}
          onClick={() => basculerMentionLigne(line, "soldes")}>Soldes</button>
      </span>
    );
  }
  // Cases du formulaire « Article à la volée » (appliquees a l'ajout, puis remises a zero).
  function renderMentionsCustom() {
    const apercu = texteMention(customMention);
    return (
      <div className="jc-mention-custom">
        <label className="jc-filter-stock-label">
          <input type="checkbox" checked={customMention.expo}
            onChange={(e) => setCustomMention((m) => ({ ...m, expo: e.target.checked }))} />
          <span>Article d'expo</span>
        </label>
        <label className="jc-filter-stock-label">
          <input type="checkbox" checked={customMention.soldes}
            onChange={(e) => setCustomMention((m) => ({ ...m, soldes: e.target.checked }))} />
          <span>Soldes</span>
        </label>
        {apercu && <span className="jc-mention-apercu">Ajouté au titre : « {apercu} »</span>}
      </div>
    );
  }

  // Services « Offert » / « Inclus » (07.10.2026, lib/service-affichage.ts).
  // Le prix du service passe a "0" : les totaux, partout, n'ont rien a savoir.
  // Offert : le champ prix devient la VALEUR du cadeau (affichee « (119.-) Offert »,
  // jamais additionnee). Inclus : pas de montant. Recliquer le meme bouton
  // revient au mode normal et restaure le prix d'avant.
  function modeServiceForm(code: string): ModeService | null {
    const m = servicePrices[cleModeService(code)];
    return m === "offert" || m === "inclus" ? m : null;
  }
  function basculerModeService(code: string, mode: ModeService) {
    const actuel = modeServiceForm(code);
    const kMode = cleModeService(code), kVal = cleValeurService(code);
    setServicePrices((c) => {
      const n = { ...c };
      if (actuel === mode) {
        n[code] = c[kVal] || "";
        delete n[kMode]; delete n[kVal];
      } else {
        if (!actuel) n[kVal] = Number(c[code]) > 0 ? c[code] : (c[kVal] || "");
        n[kMode] = mode;
        n[code] = "0";
      }
      return n;
    });
    if (actuel !== mode) setEnabledServices((c) => ({ ...c, [code]: true }));
  }
  function renderModeService(code: string) {
    const mode = modeServiceForm(code);
    return (
      <span className="jc-svc-modes">
        <button type="button" className={`jc-svc-mode${mode === "offert" ? " jc-svc-mode-on" : ""}`}
          aria-pressed={mode === "offert"}
          title="Offert : le client voit la valeur entre parentheses, rien n'est facture"
          onClick={() => basculerModeService(code, "offert")}>Offert</button>
        <button type="button" className={`jc-svc-mode${mode === "inclus" ? " jc-svc-mode-on" : ""}`}
          aria-pressed={mode === "inclus"}
          title="Inclus : compris dans le prix d'un article, aucun montant"
          onClick={() => basculerModeService(code, "inclus")}>Inclus</button>
      </span>
    );
  }
  // Valeur affichee / ecrite par le champ prix selon le mode.
  function prixServiceAffiche(code: string): string {
    const mode = modeServiceForm(code);
    if (mode === "inclus") return "";
    if (mode === "offert") return servicePrices[cleValeurService(code)] ?? "";
    return servicePrices[code] ?? "";
  }
  function ecrirePrixService(code: string, v: string) {
    const mode = modeServiceForm(code);
    if (mode === "inclus") return;
    setServicePrices((c) => mode === "offert" ? { ...c, [cleValeurService(code)]: v } : { ...c, [code]: v });
  }

  function updateLine(id: string, patch: Partial<QuoteLine>) {
    setLines((c) => c.map((l) => {
      if (l.id !== id) return l;
      const merged = { ...l, ...patch };
      // Invariant rabais : lineDiscountPerUnit (CHF/pce) est la source de vérité,
      // lineDiscount (total) en est dérivé. Recalcul à chaque changement de qty ou de rabais.
      if (merged.lineDiscountPerUnit != null && merged.lineDiscountPerUnit > 0) {
        merged.lineDiscount = Math.round(merged.qty * merged.lineDiscountPerUnit * 100) / 100;
      } else if (merged.lineDiscountPerUnit === 0) {
        merged.lineDiscount = 0;
      }
      return merged;
    }));
  }

  function removeLine(id: string) { captureUndo(); setLines((c) => c.filter((l) => l.id !== id)); }
  function undoLastChange() { if (!undoSnapshot) return; setLines(cloneLines(undoSnapshot)); setUndoSnapshot(null); }

  function reorderLines(fromId: string, toId: string) {
    if (fromId === toId) return;
    captureUndo();
    setLines((c) => {
      const fi = c.findIndex((l) => l.id === fromId);
      const ti = c.findIndex((l) => l.id === toId);
      if (fi < 0 || ti < 0) return c;
      const clone = [...c];
      const [moved] = clone.splice(fi, 1);
      clone.splice(ti, 0, moved);
      return clone;
    });
  }

  // ── Déplacement d'une ligne au clic, sans glisser ──────────────────
  // Même chemin que le glisser-déposer (reorderLines → captureUndo), donc
  // annulable par le bouton « Annuler » comme le reste. Le glisser-déposer
  // reste en place : ces flèches s'ajoutent, elles ne remplacent rien.
  function deplacerLigne(id: string, sens: -1 | 1) {
    const i = lines.findIndex((l) => l.id === id);
    const j = i + sens;
    if (i < 0 || j < 0 || j >= lines.length) return;
    reorderLines(id, lines[j].id);
  }

  // Cellule « # » commune aux trois types de ligne (article, commentaire,
  // média) : le repère de position, puis les deux flèches. `screenOnly` :
  // elles ne doivent jamais sortir à l'impression.
  // Glisser-déposer des lignes (09.12.2026) : la ligne n'est pas « attrapable »
  // quand le clic part d'un champ de saisie. Sinon, placer le curseur ou
  // sélectionner du texte à la souris déplaçait la ligne entière. `draggable`
  // est posé directement sur l'élément : aucun rendu React supplémentaire.
  function bloquerDragDepuisChamp(e: React.MouseEvent<HTMLTableRowElement>) {
    const cible = e.target as HTMLElement;
    e.currentTarget.draggable = !cible.closest("input, textarea, select, [contenteditable='true']");
  }

  // Hauteur d'une ligne commentaire : suit le texte. `recalculer` = repartir de
  // zéro (à la frappe) ; sinon on ne fait qu'agrandir, pour ne pas écraser une
  // hauteur réglée à la main avec la poignée.
  function ajusterHauteurCommentaire(el: HTMLTextAreaElement, recalculer: boolean) {
    if (recalculer) el.style.height = "auto";
    if (recalculer || el.scrollHeight > el.clientHeight) {
      el.style.height = el.scrollHeight + (el.offsetHeight - el.clientHeight) + "px";
    }
  }

  function renderTdNum(id: string, idx: number, libelle: React.ReactNode) {
    return (
      <td className="td-num">
        <div className="jc-num-cell">
          <span>{libelle}</span>
          <span className="jc-move-btns screenOnly">
            <button
              type="button" className="jc-move-btn" title="Monter cette ligne"
              aria-label="Monter cette ligne"
              disabled={idx === 0}
              onClick={() => deplacerLigne(id, -1)}
            >▲</button>
            <button
              type="button" className="jc-move-btn" title="Descendre cette ligne"
              aria-label="Descendre cette ligne"
              disabled={idx === lines.length - 1}
              onClick={() => deplacerLigne(id, 1)}
            >▼</button>
          </span>
        </div>
      </td>
    );
  }

  function makeSnapshot(): DraftSnapshot {
    return { formType, clientType, paymentMode, deliveryMode, offerStatus, date, commercial, offerNumber, reference, societe, nom, prenom, complement_nom: complementNom, rue, rue2, numero, npa, ville, telephone1, telephone2, email, livrDiff, livrSociete, livrNom, livrPrenom, livr_complement_nom: livrComplementNom, livrTel, livrRue, livrRue2, livrNumero, livrNpa, livrVille, lines: cloneLines(lines), discount, discountPercent, remarks, notesInternes, leadTime, validiteDuree, accesLivraison, moodboard: reglagesAEcrire(moodboard), manualRounding: roundingStr, enabledServices: { ...enabledServices }, servicePrices: { ...servicePrices } };
  }

  // ────────────────────────────────────────────────────────────────────
  // SAUVEGARDE BROUILLON
  // ────────────────────────────────────────────────────────────────────
  //
  // saveDraft(opts) : POST si pas encore créé en base, PUT sinon.
  //
  // Trois modes d'appel :
  //   1. Bouton manuel "💾 Enregistrer" → opts.silent=false, validation stricte
  //      (alerte si nom/email/commercial/ville manquants)
  //   2. Auto-save toutes les 2 min → opts.silent=true (pas d'alerte UI bloquante,
  //      juste la pastille). On exige tout de même nom + email + commercial pour
  //      ne pas créer de brouillons vides.
  //   3. Programmatique avant aperçu print, beforeunload, etc. → opts.silent=true
  //
  // Le résultat :
  //   - succès : currentSlug mis à jour (si POST), lastSavedAt = now, isDirty = false,
  //     saveStatus = "saved", router.replace vers /drafts/[slug]/editer si POST
  //   - échec : saveStatus = "error", saveError contient le message, isDirty reste true
  //
  // Important : on ne touche PAS au client en base de l'auto-save (POST /api/clients
  // est gardé uniquement pour le save manuel — un brouillon abandonné ne doit pas
  // créer un client fantôme).
  // Service personnalise coche, avec un libelle, mais sans montant : oubli
  // frequent (retour metier du 07.10.2026). Un montant est attendu, 0 compris :
  // seul le champ VIDE declenche l'avertissement. Jamais en auto-save.
  // 24.11.2026 : verifie CHAQUE ligne personnalisee (custom, custom_2…).
  const codesPerso = codesServicesPerso(enabledServices, servicePrices);
  function servicePersoSansPrix(code: string): boolean {
    return !!enabledServices[code] &&
      (servicePrices[cleLibelleServicePerso(code)] || "").trim() !== "" &&
      !servicePrices[cleModeService(code)] &&
      (servicePrices[code] ?? "").toString().trim() === "";
  }
  const codesPersoSansPrix = codesPerso.filter(servicePersoSansPrix);

  function confirmerServicePerso(): boolean {
    if (codesPersoSansPrix.length === 0) return true;
    const libelles = codesPersoSansPrix
      .map((code) => `« ${(servicePrices[cleLibelleServicePerso(code)] || "").trim()} »`)
      .join(", ");
    const ok = window.confirm(
      `⚠ Service personnalisé sans prix.\n\n` +
      `${libelles} ${codesPersoSansPrix.length > 1 ? "sont cochés" : "est coché"} mais aucun montant n'a été saisi.\n` +
      `Saisissez un montant (0 accepté pour un service offert).\n\n` +
      `Enregistrer quand même ?`
    );
    if (!ok) {
      const premier = codesPersoSansPrix[0];
      window.setTimeout(() => (document.getElementById(`srv-perso-prix-${premier}`) as HTMLInputElement | null)?.focus(), 0);
    }
    return ok;
  }

  // Ajout / suppression d'une ligne personnalisee (« + »). La 1re ligne (custom)
  // ne se supprime pas : elle se vide. Plafond : MAX_SERVICES_PERSO lignes.
  const prochainCodePerso = prochainCodeServicePerso(enabledServices, servicePrices);
  function ajouterServicePerso() {
    const code = prochainCodePerso;
    if (!code) return;
    setEnabledServices((c) => ({ ...c, [code]: false }));
    setServicePrices((c) => ({ ...c, [cleLibelleServicePerso(code)]: "" }));
    window.setTimeout(() => (document.getElementById(`srv-perso-label-${code}`) as HTMLTextAreaElement | null)?.focus(), 0);
  }
  function supprimerServicePerso(code: string) {
    if (code === "custom") return;
    setEnabledServices((c) => { const n = { ...c }; delete n[code]; return n; });
    setServicePrices((c) => { const n = { ...c }; for (const k of clesServicePerso(code)) delete n[k]; return n; });
  }

  async function saveDraft(opts: { silent?: boolean } = {}): Promise<boolean> {
    const silent = opts.silent ?? false;

    // Garde : pas de save tant que le chargement initial n'est pas terminé,
    // et pas de save sur un brouillon transformé en offre.
    if (initialLoadStatus === "loading") {
      if (!silent) setSaveError("Brouillon en cours de chargement, veuillez patienter.");
      return false;
    }
    if (initialLoadStatus === "transformed") {
      if (!silent) setSaveError("Ce brouillon a été transformé en offre, modification interdite.");
      return false;
    }
    if (initialLoadStatus === "not_found" || initialLoadStatus === "error") {
      if (!silent) setSaveError("Brouillon non chargé, impossible de sauvegarder.");
      return false;
    }

    // Pré-conditions minimales : on ne crée jamais un brouillon vide en base.
    // Même en mode silencieux, on vérifie ces trois champs pour ne pas polluer
    // la séquence DRA-XXX avec des lignes fantômes.
    const hasMinimum = nom.trim() && email.trim() && commercial.trim();

    if (!silent) {
      // Validation stricte du bouton manuel
      if (!commercial.trim()) { setSaveError("Commercial requis"); setSaveStatus("error"); return false; }
      if (!nom.trim()) { setSaveError("Le nom du client est obligatoire."); setSaveStatus("error"); return false; }
      if (!email.trim()) { setSaveError("L'email du client est obligatoire."); setSaveStatus("error"); return false; }
      if (!ville.trim()) { setSaveError("La ville du client est obligatoire."); setSaveStatus("error"); return false; }
      if (!confirmerServicePerso()) return false;
    } else if (!hasMinimum) {
      // Auto-save silencieux : on ne fait rien tant que les 3 champs ne sont pas là
      return false;
    }

    setIsSaving(true);
    setSaveStatus("saving");
    if (!silent) setSaveError("");

    try {
      const snap = { ...makeSnapshot(), ambianceImages };

      // Création du client en base (seulement au save manuel — éviter de créer
      // des clients fantômes pour des brouillons jamais finalisés)
      // 10.10.2026 : l'API réutilise / complète une fiche existante (même e-mail,
      // ou même nom + prénom + NPA sans e-mail) au lieu d'en créer une 2e ; la
      // fiche retournée est rattachée au formulaire pour les saves suivants.
      if (!silent && !selectedClientId && nom.trim()) {
        try {
          const resClient = await fetch("/api/clients", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nom: nom.trim(),
              prenom: prenom.trim() || null,
              societe: societe.trim() || null,
              complement_nom: complementNom.trim() || null,
              livr_complement_nom: livrComplementNom.trim() || null,
              email: email.trim() || null,
              tel1: telephone1.trim() || null,
              tel2: telephone2.trim() || null,
              rue: rue.trim() || null,
              rue2: rue2.trim() || null,
              numero_rue: numero.trim() || null,
              npa: npa.trim() || null,
              ville: ville.trim() || null,
              source: "draft",
            })
          });
          const jsonClient = await resClient.json().catch(() => null);
          if (resClient.ok && jsonClient?.client?.id) setSelectedClientId(jsonClient.client.id);
        } catch { /* non bloquant */ }
      }

      // ─── POST (création) ou PUT (mise à jour) ───
      // Mode révision : on ne sauve pas un brouillon, on POST la révision
        // de la commande. Court-circuit total du flux drafts.
        // UNIQUEMENT sur save explicite (clic bouton) : jamais un auto-save,
        // beforeunload ou save-avant-aperçu ne doit créer une version + décrément.
        if (revisionMode && commandeSlug && !silent) {
          const res = await fetch(`/api/offres/${commandeSlug}/reviser`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data: snap, commercial }),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) {
            alert(json.error || `Erreur ${res.status} lors de la révision`);
            setSaveStatus("error");
            return false;
          }
          setSaveStatus("saved");
          setLastSavedAt(new Date());
          alert(`Révision enregistrée (V${json.version_num}).`);
          router.push(`/dashboard/${commandeSlug}`);
          return true;
        }

        const isCreate = currentSlug === null;
        const url = isCreate ? "/api/drafts" : `/api/drafts/${currentSlug}`;
        const method = isCreate ? "POST" : "PUT";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: snap }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Erreur serveur");

      if (isCreate) {
        // Première sauvegarde : on récupère le slug et le numéro DRA-XXX
        const newSlug = json.slug as string;
        const newNumero = json.numeroAffiche as string;
        setCurrentSlug(newSlug);
        setOfferNumber(newNumero);
        // L'URL change sans remount du composant — Next.js gère bien ça
        router.replace(`/drafts/${newSlug}/editer`);
      } else {
        // Mise à jour : numero_affiche déjà connu, rien à faire
      }

      setLastSavedAt(new Date());
      setIsDirty(false);
      setSaveStatus("saved");
      setDraftSavedAt(new Date().toLocaleString("fr-CH"));
      return true;
    } catch (err) {
      setSaveError((err as Error).message);
      setSaveStatus("error");
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  // ── Aperçu print — Session 7 ──
  //
  // Ouvre /print/draft/[slug] (filigrane "BROUILLON — DRA-XXX", sans bloc
  // signature, sans lien validation). La page print charge ses données
  // directement via GET /api/drafts/[slug], donc on doit avoir un slug
  // persisté en base.
  //
  // Si le brouillon n'a jamais été sauvegardé, on fait un save préalable
  // puis on relit le slug depuis l'URL (saveDraft remplace l'URL par
  // /drafts/[slug]/editer après création) car la closure React ne voit
  // pas immédiatement la nouvelle valeur de currentSlug après setState.
  async function openPrint() {
    let slug = currentSlug;
    if (!slug) {
      const ok = await saveDraft({ silent: false });
      if (!ok) return;
      const match = window.location.pathname.match(/\/drafts\/([^/]+)\/editer/);
      slug = match?.[1] ?? null;
      if (!slug) {
        alert(
          "Le brouillon a été sauvegardé mais le slug n'a pas pu être récupéré. " +
          "Rechargez la page et réessayez."
        );
        return;
      }
    }
    window.open(`/print/draft/${slug}`, "_blank");
  }

  

  

  // Reset du formulaire — bouton "🔄 Nouveau brouillon".
  // Si on est déjà en mode édition (currentSlug !== null), on remet aussi à null
  // et on navigue vers /drafts/nouveau pour repartir sur une page propre.
  function resetForm() {
    setFormType("Offre"); setClientType("Privé (prix TTC)"); setPaymentMode("Paiement d'avance à la commande");
    setOfferStatus("En cours"); setDate(todayForInput()); setOfferNumber(generateOfferNumber());
    setReference(""); setSociete(""); setNom(""); setPrenom(""); setComplementNom(""); setRue(""); setRue2(""); setNumero(""); setNpa(""); setVille("");
    setTelephone1(""); setTelephone2(""); setEmail(""); setDeliveryMode("Livraison à domicile");
    setLivrDiff(false); setLivrSociete(""); setLivrNom(""); setLivrPrenom(""); setLivrComplementNom("");
    setLivrTel(""); setLivrRue(""); setLivrRue2(""); setLivrNumero(""); setLivrNpa(""); setLivrVille("");
    setLines([]); setDiscount("0");
    setDiscountPercent("0"); setRemarks(""); setNotesInternes(""); setAmbianceImages([]);
    setLeadTime("Dès disponible"); setValiditeDuree("30 jours"); setAccesLivraison(""); setRoundingStr("");
    setEnabledServices({ ...initialEnabledServices }); setServicePrices({ ...initialServicePrices });
    setUndoSnapshot(null); setShowResetConfirm(false);
    // Mode brouillon : on quitte aussi l'édition courante et on retourne à /drafts/nouveau
    if (currentSlug !== null) {
      setCurrentSlug(null);
      setLastSavedAt(null);
      setSaveStatus("idle");
      router.replace("/drafts/nouveau");
    }
    setIsDirty(false);
    // Le formulaire est officiellement neuf : on supprime le drapeau d'init pour que
    // les futures modifs re-activent isDirty proprement.
    isInitializingRef.current = false;
  }

  // ── Bouton "Transformer en offre" sur la page d'édition ──
  //
  // Comportement (validé Session post-S9, 2026-05-16) :
  // 1. Si modifs non sauvées → save auto avant ouverture de la modal
  //    (validation stricte : alerte si nom/email/commercial/ville manquants)
  // 2. Si save OK ou rien à sauver → ouvre la modal de confirmation
  // 3. La modal gère elle-même l'appel à transformer_draft (RPC SQL atomique)
  //    et la redirection vers /dashboard/[offre-slug]
  async function handleTransformClick() {
    if (initialLoadStatus !== "ready") return;
    if (!currentSlug) return; // sécurité : le bouton est censé être caché en mode création

    // Si modifs non sauvées, on save d'abord (validation stricte = affiche l'alerte
    // si nom/email/commercial/ville manquants, exactement comme le bouton manuel)
    if (!isDirty && !confirmerServicePerso()) return;
    if (isDirty) {
      const ok = await saveDraft({ silent: false });
      if (!ok) return; // saveDraft a dÃ©jÃ  settÃ© saveError, modal pas ouverte
    }

    // Garde-fou stock : transformation bloquée tant que les lignes critiques
    // (non-réassortables avec qté > stock) ne sont pas toutes confirmées.
    const unconfirmedCritical = lines.filter(
      (l) => isStockCritical(l) && confirmedCritical[l.id] !== true
    );
    if (unconfirmedCritical.length > 0) {
      const skus = unconfirmedCritical
        .map((l) => `• ${l.title || l.sku || "(sans titre)"} — demandé ${l.qty}, stock ${typeof l.stock === "number" ? l.stock : 0}`)
        .join("\n");
      setSaveError(
        `Transformation bloquée : ${unconfirmedCritical.length} article(s) non-réassortable(s) en rupture.\n\n` +
        `${skus}\n\n` +
        `Ces articles ne peuvent pas être réapprovisionnés chez le fournisseur. ` +
        `Cochez « J'ai vérifié la dispo fournisseur » sur chaque ligne concernée avant de transformer en offre.`
      );
      setSaveStatus("error");
      return;
    }

    const livrEff = adresseLivraisonEffective({ livrDiff, rue, numero, livrRue, livrNumero });
    const factSansNumero = manqueNumero(rue, numero);
    const livrSansNumero = manqueNumero(livrEff.rue, livrEff.numero);
    if (factSansNumero || livrSansNumero) {
      const okAdresse = window.confirm(
        `⚠ Adresse sans numéro de rue détectée.\n\n` +
        `Vérifiez l'adresse de facturation ET de livraison avant de continuer — ` +
        `un numéro manquant empêche souvent le livreur de trouver.\n\n` +
        `Transformer quand même en offre ?`
      );
      if (!okAdresse) return;
    }
    setShowTransformModal(true);
  }

  async function onCustomImageChange(file?: File | null) { if (!file) return; setCustomImage(await readFileAsDataUrl(file)); }
  async function onLineImageChange(id: string, file?: File | null) { if (!file) return; updateLine(id, { image: await readFileAsDataUrl(file) }); }
  async function onLineImageDrop(id: string, event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (file) await onLineImageChange(id, file);
  }

  useEffect(() => {
    // Titre de la page : "Brouillon DRA-001 — Offre" ou "Nouveau brouillon — Offre"
    const numLabel = revisionMode ? `Révision ${offerNumber}` : currentSlug && offerNumber ? `Brouillon ${offerNumber}` : "Nouveau brouillon";
    document.title = `Jardin-Confort | ${numLabel} — ${formType}`;
  }, [formType, offerNumber, currentSlug]);

  // ────────────────────────────────────────────────────────────────────
  // CHARGEMENT INITIAL (mode édition uniquement)
  // ────────────────────────────────────────────────────────────────────
  //
  // Si initialSlug est fourni, on fetch le brouillon depuis l'API au mount.
  // Tous les setters sont appelés AVANT que isInitializingRef passe à false,
  // donc isDirty reste false après hydratation — le formulaire affiche
  // "Brouillon à jour" et pas "Modifications non sauvées".
  //
  // Cas d'erreur :
  //   - 404 → initialLoadStatus = "not_found", affichage d'un message
  //   - 409 (transformed_at non null côté serveur — pas envoyé par le GET,
  //     mais on vérifie côté client si transformed_at est présent) → "transformed"
  //   - 500 / réseau → "error"
  useEffect(() => {
    if (!initialSlug) return;

    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(`/api/drafts/${initialSlug}`);
        if (cancelled) return;

        if (res.status === 404) {
          setInitialLoadStatus("not_found");
          return;
        }
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          setInitialLoadError(json.error || `Erreur ${res.status}`);
          setInitialLoadStatus("error");
          return;
        }

        const json = await res.json();
        const d = json.draft;
        if (!d) {
          setInitialLoadStatus("not_found");
          return;
        }

        // Brouillon déjà transformé en offre → lecture seule, message dédié
        if (d.transformed_at) {
          setTransformedInfo({
            transformed_at: d.transformed_at,
            transformed_into_offre_slug: d.transformed_into_offre_slug,
          });
          setInitialLoadStatus("transformed");
          // On peut quand même hydrater pour que l'utilisateur voie le contenu,
          // mais l'UI bloquera les édits
        }

        // ─── Hydratation des champs depuis d.data + colonnes plates ───
        // La colonne `data` contient le snapshot complet ({lines, services, etc.})
        // tel que stocké au moment du dernier save. Les colonnes plates
        // (client_nom, total_ttc, etc.) sont en doublon pour le listing dashboard
        // mais ne sont PAS source de vérité ici : on lit data en priorité.
        const data = d.data || {};

        // Document
        if (data.formType) setFormType(data.formType);
        if (data.clientType) setClientType(data.clientType);
        if (data.paymentMode) setPaymentMode(data.paymentMode);
        if (data.deliveryMode !== undefined) setDeliveryMode(data.deliveryMode || "");
        if (data.offerStatus) setOfferStatus(data.offerStatus);
        if (data.date) setDate(data.date);
        if (data.commercial) setCommercial(data.commercial);
        setOfferNumber(d.numero_affiche || data.offerNumber || "");
        if (data.reference !== undefined) setReference(data.reference || "");

        // Client
        if (data.societe !== undefined) setSociete(data.societe || "");
        if (data.nom !== undefined) setNom(data.nom || "");
        if (data.prenom !== undefined) setPrenom(data.prenom || "");
        if (data.complement_nom !== undefined) setComplementNom(data.complement_nom || "");
        if (data.rue !== undefined) setRue(data.rue || "");
        if (data.rue2 !== undefined) setRue2(data.rue2 || "");
        if (data.numero !== undefined) setNumero(data.numero || "");
        if (data.npa !== undefined) setNpa(data.npa || "");
        if (data.ville !== undefined) setVille(data.ville || "");
        if (data.telephone1 !== undefined) setTelephone1(data.telephone1 || "");
        if (data.telephone2 !== undefined) setTelephone2(data.telephone2 || "");
        if (data.email !== undefined) setEmail(data.email || "");

        // Livraison
        if (data.livrDiff !== undefined) setLivrDiff(Boolean(data.livrDiff));
        if (data.livrSociete !== undefined) setLivrSociete(data.livrSociete || "");
        if (data.livrNom !== undefined) setLivrNom(data.livrNom || "");
        if (data.livrPrenom !== undefined) setLivrPrenom(data.livrPrenom || "");
        if (data.livr_complement_nom !== undefined) setLivrComplementNom(data.livr_complement_nom || "");
        if (data.livrTel !== undefined) setLivrTel(data.livrTel || "");
        if (data.livrRue !== undefined) setLivrRue(data.livrRue || "");
        if (data.livrRue2 !== undefined) setLivrRue2(data.livrRue2 || "");
        if (data.livrNumero !== undefined) setLivrNumero(data.livrNumero || "");
        if (data.livrNpa !== undefined) setLivrNpa(data.livrNpa || "");
        if (data.livrVille !== undefined) setLivrVille(data.livrVille || "");

        // Lignes + remises + services
        if (Array.isArray(data.lines)) setLines(cloneLines(data.lines));
        if (data.discount !== undefined) setDiscount(String(data.discount ?? "0"));
        if (data.discountPercent !== undefined) setDiscountPercent(String(data.discountPercent ?? "0"));
        if (data.enabledServices) setEnabledServices({ ...initialEnabledServices, ...data.enabledServices });
        if (data.servicePrices) setServicePrices({ ...initialServicePrices, ...data.servicePrices });

        // Notes + métadonnées
        if (data.remarks !== undefined) setRemarks(data.remarks || "");
        if (data.notesInternes !== undefined) setNotesInternes(data.notesInternes || "");
        if (Array.isArray(data.ambianceImages)) setAmbianceImages(data.ambianceImages);
        if (data.leadTime) setLeadTime(data.leadTime);
        if (data.validiteDuree) setValiditeDuree(data.validiteDuree);
        if (data.accesLivraison !== undefined) setAccesLivraison(data.accesLivraison || "");
        if (data.moodboard !== undefined) setMoodboard(lireReglagesMoodboard(data.moodboard));
        if (data.manualRounding !== undefined) setRoundingStr(data.manualRounding || "");

        // Le brouillon vient juste d'être chargé : il est par définition "à jour"
        // côté serveur. lastSavedAt = updated_at de la DB, pas Date.now()
        // (pour que "Enregistré il y a Xs" reflète la vraie réalité).
        if (d.updated_at) setLastSavedAt(new Date(d.updated_at));
        setSaveStatus("saved");

        if (!d.transformed_at) {
          setInitialLoadStatus("ready");
        }
      } catch (err) {
          if (cancelled) return;
          setInitialLoadError(String(err));
          setInitialLoadStatus("error");
        }
      })();

      return () => { cancelled = true; };
    }, [initialSlug]);

    // ─── Hydratation MODE RÉVISION (commande validée) ───
    // Source = GET /api/offres/[slug] (réponse { offre: {...} }), data au
    // même format que draft.data. Pas de notion transformed_at ici.
    // On marque les lignes d'origine pour brider la qté (Set d'ids hérités).
    useEffect(() => {
      if (!revisionMode || !commandeSlug) return;

      let cancelled = false;

      (async () => {
        try {
          const res = await fetch(`/api/offres/${commandeSlug}`);
          if (cancelled) return;

          if (res.status === 404) {
            setInitialLoadStatus("not_found");
            return;
          }
          if (!res.ok) {
            const json = await res.json().catch(() => ({}));
            setInitialLoadError(json.error || `Erreur ${res.status}`);
            setInitialLoadStatus("error");
            return;
          }

          const json = await res.json();
          const o = json.offre;
          if (!o) {
            setInitialLoadStatus("not_found");
            return;
          }

          const data = o.data || {};

          // Document
          if (data.formType) setFormType(data.formType);
          if (data.clientType) setClientType(data.clientType);
          if (data.paymentMode) setPaymentMode(data.paymentMode);
          if (data.deliveryMode !== undefined) setDeliveryMode(data.deliveryMode || "");
          if (data.offerStatus) setOfferStatus(data.offerStatus);
          if (data.date) setDate(data.date);
          if (data.commercial) setCommercial(data.commercial);
          setOfferNumber(o.numero_affiche || data.offerNumber || "");
          if (data.reference !== undefined) setReference(data.reference || "");

          // Client facturation
          if (data.societe !== undefined) setSociete(data.societe || "");
          if (data.nom !== undefined) setNom(data.nom || "");
          if (data.prenom !== undefined) setPrenom(data.prenom || "");
          if (data.complement_nom !== undefined) setComplementNom(data.complement_nom || "");
          if (data.rue !== undefined) setRue(data.rue || "");
          if (data.rue2 !== undefined) setRue2(data.rue2 || "");
          if (data.numero !== undefined) setNumero(data.numero || "");
          if (data.npa !== undefined) setNpa(data.npa || "");
          if (data.ville !== undefined) setVille(data.ville || "");
          if (data.telephone1 !== undefined) setTelephone1(data.telephone1 || "");
          if (data.telephone2 !== undefined) setTelephone2(data.telephone2 || "");
          if (data.email !== undefined) setEmail(data.email || "");

          // Livraison
          if (data.livrDiff !== undefined) setLivrDiff(!!data.livrDiff);
          if (data.livrSociete !== undefined) setLivrSociete(data.livrSociete || "");
          if (data.livrNom !== undefined) setLivrNom(data.livrNom || "");
          if (data.livrPrenom !== undefined) setLivrPrenom(data.livrPrenom || "");
          if (data.livr_complement_nom !== undefined) setLivrComplementNom(data.livr_complement_nom || "");
          if (data.livrRue !== undefined) setLivrRue(data.livrRue || "");
          if (data.livrRue2 !== undefined) setLivrRue2(data.livrRue2 || "");
          if (data.livrNumero !== undefined) setLivrNumero(data.livrNumero || "");
          if (data.livrNpa !== undefined) setLivrNpa(data.livrNpa || "");
          if (data.livrVille !== undefined) setLivrVille(data.livrVille || "");
          if (data.livrTel !== undefined) setLivrTel(data.livrTel || "");

          // Lignes + remises + services
          if (Array.isArray(data.lines)) {
            setLines(cloneLines(data.lines));
            // Marque les ids hérités de la commande → bridage qté (Patch bridage)
            setInheritedQty(new Map(data.lines.map((l: { id: string; qty: number }) => [l.id, l.qty])));
          }
          if (data.discount !== undefined) setDiscount(String(data.discount ?? "0"));
          if (data.discountPercent !== undefined) setDiscountPercent(String(data.discountPercent ?? "0"));
          if (data.enabledServices) setEnabledServices({ ...initialEnabledServices, ...data.enabledServices });
          if (data.servicePrices) setServicePrices({ ...initialServicePrices, ...data.servicePrices });

          // Notes + métadonnées
          if (data.remarks !== undefined) setRemarks(data.remarks || "");
          if (data.notesInternes !== undefined) setNotesInternes(data.notesInternes || "");
          if (Array.isArray(data.ambianceImages)) setAmbianceImages(data.ambianceImages);
          if (data.leadTime) setLeadTime(data.leadTime);
          if (data.validiteDuree) setValiditeDuree(data.validiteDuree);
          if (data.accesLivraison !== undefined) setAccesLivraison(data.accesLivraison || "");
          // Révision : TOUJOURS lire la planche de la commande, même absente.
          // Sinon le réglage par défaut d'un nouveau brouillon (planche + décor)
          // s'appliquerait à une commande qui n'en a pas, et la révision
          // l'ajouterait en douce — avec une version de plus à la clé.
          setMoodboard(lireReglagesMoodboard(data.moodboard));
          if (data.manualRounding !== undefined) setRoundingStr(data.manualRounding || "");

          if (o.updated_at) setLastSavedAt(new Date(o.updated_at));
          setSaveStatus("saved");
          setInitialLoadStatus("ready");
        } catch (err) {
          if (cancelled) return;
          setInitialLoadError(String(err));
          setInitialLoadStatus("error");
        }
      })();

      return () => { cancelled = true; };
    }, [revisionMode, commandeSlug]);

  // ────────────────────────────────────────────────────────────────────
  // GESTION DU MODE BROUILLON (Session 3)
  // ────────────────────────────────────────────────────────────────────

  // ── Dirty tracking : tout changement de champ marque le brouillon "à sauver" ──
  //
  // On évite d'inclure ici les champs UI purement transitoires (search, customSku,
  // dropdowns, etc.) qui ne sont pas persistés dans le snapshot. Seuls les champs
  // qui finissent dans `data` Supabase comptent.
  //
  // isInitializingRef bloque le tracking pendant le premier rendu et pendant les
  // useEffect de préfill (?from_copy=1, ?prefill=...). Le premier effet utilisateur
  // réel (~50ms après le mount) débloquera le drapeau.
  useEffect(() => {
    if (isInitializingRef.current) return;
    setIsDirty(true);
    setSaveStatus((prev) => (prev === "error" ? prev : "idle"));
  }, [
    formType, clientType, paymentMode, deliveryMode, offerStatus, date, commercial, reference,
    societe, nom, prenom, complementNom, rue, rue2, numero, npa, ville,
    telephone1, telephone2, email,
    livrDiff, livrSociete, livrNom, livrPrenom, livrComplementNom,
    livrTel, livrRue, livrRue2, livrNumero, livrNpa, livrVille,
    lines, discount, discountPercent, remarks, notesInternes, ambianceImages,
    leadTime, validiteDuree, accesLivraison, moodboard, roundingStr,
    enabledServices, servicePrices,
  ]);

  // ── Libérer le drapeau d'init après le premier paint ──
  // Délai court (100ms) suffisant pour que les useEffect de préfill aient appliqué
  // leurs setters sans que isDirty ne soit déclenché à tort.
  useEffect(() => {
    const t = setTimeout(() => { isInitializingRef.current = false; }, 100);
    return () => clearTimeout(t);
  }, []);

  // ── Auto-save toutes les 2 minutes si dirty ──
  //
  // Conditions d'exécution (toutes nécessaires) :
  //   1. initialLoadStatus === "ready" (en mode édition, on attend l'hydratation;
  //      en mode création, on est "ready" dès le mount)
  //   2. isDirty === true (au moins une modif depuis le dernier save)
  //   3. !isSaving (pas de save déjà en cours)
  //   4. nom + email + commercial remplis (sinon API refuserait de toute façon)
  //
  // L'interval tourne en permanence ; les checks se font à chaque tick. On évite
  // de re-créer l'interval à chaque dépendance pour ne pas casser le timer.
  // Ref qui pointe toujours vers la DERNIÃˆRE version de la logique d'auto-save.
  // Sans Ã§a, le setInterval capture un saveDraft/makeSnapshot pÃ©rimÃ© (closure
  // figÃ©e) et peut Ã©craser le brouillon avec un snapshot obsolÃ¨te (ex: lignes
  // ajoutÃ©es aprÃ¨s le dernier passage de l'effet â†’ perdues). Mise Ã  jour Ã 
  // chaque render pour toujours voir le state frais.
  const autosaveFnRef = useRef<() => void>(() => {});
  autosaveFnRef.current = () => {
    if (revisionMode) return; // En rÃ©vision, JAMAIS d'auto-save.
    if (initialLoadStatus !== "ready") return;
    if (!isDirty || isSaving) return;
    if (!nom.trim() || !email.trim() || !commercial.trim()) return;
    saveDraft({ silent: true });
  };

  useEffect(() => {
    const interval = setInterval(() => {
      autosaveFnRef.current();
    }, 2 * 60 * 1000); // 2 minutes
    return () => clearInterval(interval);
  }, []);

  // ── Tick toutes les 10s pour rafraîchir "💾 Enregistré il y a Xs" ──
  // Sinon le texte resterait figé entre deux saves.
  useEffect(() => {
    if (!lastSavedAt) return;
    const interval = setInterval(() => setSavedAtTick((t) => t + 1), 10 * 1000);
    return () => clearInterval(interval);
  }, [lastSavedAt]);

  // ── Filet de sécurité beforeunload : prévenir si modifs non sauvées ──
  //
  // Le navigateur affiche le dialogue natif "Modifications non enregistrées,
  // êtes-vous sûr de vouloir quitter ?". Pas personnalisable (sécurité).
  // Ne se déclenche QUE si isDirty === true au moment où l'utilisateur tente
  // de quitter (fermeture onglet, navigation externe, refresh).
  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      if (!isDirty) return;
      e.preventDefault();
      e.returnValue = ""; // Chrome a besoin de cette ligne, le texte est ignoré
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  // ── Helper : "il y a Xs / Xmin" depuis lastSavedAt ──
  // savedAtTick force la réévaluation toutes les 10s.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const savedAgo = useMemo(() => {
    if (!lastSavedAt) return "";
    const elapsed = Math.floor((Date.now() - lastSavedAt.getTime()) / 1000);
    if (elapsed < 5) return "à l'instant";
    if (elapsed < 60) return `il y a ${elapsed}s`;
    const min = Math.floor(elapsed / 60);
    if (min < 60) return `il y a ${min} min`;
    const h = Math.floor(min / 60);
    return `il y a ${h}h${min % 60 ? ` ${min % 60}` : ""}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSavedAt, savedAtTick]);

  // ── Fermer le dropdown client au clic extérieur ──
  useEffect(() => {
    if (clientSuggestions.length === 0) return
    function handleClickOutside(e: MouseEvent) {
      const target = e.target as HTMLElement
      // Si le clic est dans un dropdown ou dans un input avec autocomplétion → ignorer
      if (target.closest(".jc-client-dropdown") || target.closest(".jc-field-with-autocomplete")) return
      forceCloseDropdown()
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [clientSuggestions.length])

  // ── Préfill depuis URL ?prefill=... (venant du dashboard) ──
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);

    // Copie complète depuis dashboard (localStorage)
    if (params.get("from_copy") === "1") {
      const copyRaw = localStorage.getItem("jc-offre-copy")
      localStorage.removeItem("jc-offre-copy")
      if (copyRaw) {
        try {
          const p = JSON.parse(copyRaw)
          if (p.nom) setNom(p.nom); if (p.prenom) setPrenom(p.prenom)
          if (p.societe) setSociete(p.societe); if (p.email) setEmail(p.email)
          if (p.complement_nom) setComplementNom(p.complement_nom)
          if (p.livr_complement_nom) setLivrComplementNom(p.livr_complement_nom)
          if (p.telephone1) setTelephone1(p.telephone1); if (p.rue) setRue(p.rue)
          if (p.numero) setNumero(p.numero)
          if (p.npa) setNpa(p.npa); if (p.ville) setVille(p.ville)
          if (p.commercial) setCommercial(p.commercial)
          if (p.lines) setLines(p.lines.map((l: QuoteLine) => ({...l, id:`copy-${Date.now()}-${Math.random()}`})))
          if (p.discount) setDiscount(p.discount)
          if (p.discountPercent) setDiscountPercent(p.discountPercent)
          if (p.enabledServices) setEnabledServices({...initialEnabledServices, ...p.enabledServices})
          if (p.servicePrices) setServicePrices({...initialServicePrices, ...p.servicePrices})
          if (p.leadTime) setLeadTime(p.leadTime)
          if (p.paymentMode) setPaymentMode(p.paymentMode)
          if (p.deliveryMode) setDeliveryMode(p.deliveryMode as DeliveryMode)
          if (p.remarks) setRemarks(p.remarks)
          if (p.ambianceImages && Array.isArray(p.ambianceImages)) setAmbianceImages(p.ambianceImages)
          if (p.accesLivraison) setAccesLivraison(p.accesLivraison)
        } catch { /* ignore */ }
      }
      return
    }

    const prefillRaw = params.get("prefill");
    if (!prefillRaw) return;
    try {
      const p = JSON.parse(decodeURIComponent(prefillRaw));
      if (p.nom) setNom(p.nom);
      if (p.prenom) setPrenom(p.prenom);
      if (p.societe) setSociete(p.societe);
      if (p.complement_nom) setComplementNom(p.complement_nom);
      if (p.email) setEmail(p.email);
      if (p.telephone1) setTelephone1(p.telephone1);
      if (p.rue) setRue(p.rue);
      if (p.numero) setNumero(p.numero);
      if (p.npa) setNpa(p.npa);
      if (p.ville) setVille(p.ville);
      if (p.commercial) setCommercial(p.commercial);
      if (p.rue) setAdresseChoisie(true);
    } catch { /* ignore */ }
  }, []);

  // ── Auto-resize toutes les textareas titre au rendu ──
  useEffect(() => {
    document.querySelectorAll<HTMLTextAreaElement>("textarea.jc-title-input").forEach((ta) => {
      ta.style.height = "auto";
      ta.style.height = ta.scrollHeight + "px";
    });
  }, [lines]);

  // ── Forcer LTR sur l'éditeur contentEditable — useLayoutEffect + MutationObserver ──
  useLayoutEffect(() => {
    const el = remarksEditorRef.current;
    if (!el) return;
    const forceLTR = () => {
      el.style.setProperty("direction", "ltr", "important");
      el.style.setProperty("text-align", "left", "important");
      el.style.setProperty("unicode-bidi", "embed", "important");
      el.setAttribute("dir", "ltr");
    };
    forceLTR();
    const obs = new MutationObserver(forceLTR);
    obs.observe(el, { attributes: true, attributeFilter: ["style", "dir"] });
    return () => obs.disconnect();
  }, []);

  return (
    <div className={`jc-page${darkMode ? "" : " light-mode"}`}>

      {/* ── TOP BAR ── */}
      <header className="jc-topbar screenOnly">
        <div className="jc-topbar-left">
          {/* Logo Jardin-Confort avec coins arrondis comme le dashboard */}
          <div className="jc-logo-wrap">
            <img
              src="https://cdn.shopify.com/s/files/1/0360/3251/2135/files/picto_jardin_confort_apple_low.png?v=1775944940"
              alt="Jardin-Confort"
              className="jc-logo-img"
            />
          </div>
          <div>
            <div className="jc-eyebrow">Jardin-Confort · Brouillon</div>
            <h1 className="jc-title">
                {revisionMode
                  ? `Révision ${offerNumber} — ${formType}`
                  : currentSlug && offerNumber
                  ? `Brouillon ${offerNumber} — ${formType}`
                  : `Nouveau brouillon — ${formType}`}
              </h1>
          </div>
        </div>
        <div className="jc-toolbar">
          <a href="/dashboard" target="_blank" rel="noopener noreferrer" className="jc-btn jc-btn-ghost">📊 Dashboard</a>
          <button className="jc-btn jc-btn-ghost" onClick={() => setDarkMode((d) => !d)}>
            {darkMode ? "☀️ Mode clair" : "🌙 Mode sombre"}
          </button>
          <button className="jc-btn jc-btn-ghost" onClick={() => setWideMode((w) => !w)} title="Mode grand écran — recherche à droite">
            {wideMode ? "◧ Mode normal" : "⬛ Grand écran"}
          </button>
          {/* ── Bouton "Nouveau brouillon" ──
              Comportement contextuel :
              - Mode création (currentSlug === null) : bouton CACHÉ — on est déjà
                sur la page de création, redirection vers la même page = no-op
              - Brouillon transformé (lecture seule) : lien direct vers /drafts/nouveau,
                pas de confirmation car il n'y a rien à perdre
              - Brouillon actif en édition : confirmation car resetForm() abandonne
                les modifs courantes et navigue */}
          {currentSlug !== null && (
            initialLoadStatus === "transformed" ? (
              <a href="/drafts/nouveau" className="jc-btn jc-btn-ghost">🔄 Nouveau brouillon</a>
            ) : showResetConfirm ? (
              <>
                <span className="jc-warn-inline">Effacer tout ?</span>
                <button className="jc-btn jc-btn-danger" onClick={resetForm}>Confirmer</button>
                <button className="jc-btn jc-btn-ghost" onClick={() => setShowResetConfirm(false)}>Annuler</button>
              </>
            ) : (
              <button className="jc-btn jc-btn-ghost" onClick={() => setShowResetConfirm(true)}>🔄 Nouveau brouillon</button>
            )
          )}
          {/* Undo : désactivé sur brouillon transformé (n'a pas de sens en lecture seule).
              Les boutons Charger / Local ont été retirés post-S9 (vestiges de l'ancien
              parcours localStorage, remplacé par /api/drafts depuis Session 2). */}
          <button
            className="jc-btn jc-btn-ghost"
            disabled={!undoSnapshot || initialLoadStatus === "transformed"}
            onClick={undoLastChange}
          >↩ Undo</button>

          {/* ── Pastille de statut auto-save ──
              vert  : saveStatus === "saved"   (dernier save OK, rien à sauver)
              orange: saveStatus === "saving"  (POST/PUT en cours) OU isDirty (modifs en attente)
              rouge : saveStatus === "error"   (dernier save échoué)
              cachée: saveStatus === "idle" et !isDirty (jamais sauvé, rien à sauver) */}
          {(saveStatus !== "idle" || isDirty) && (
            <span
              className="jc-save-pastille"
              title={
                saveStatus === "saving" ? "Enregistrement en cours…" :
                saveStatus === "error"  ? `Échec du dernier enregistrement : ${saveError}` :
                isDirty                  ? "Modifications non enregistrées" :
                                           "Brouillon à jour"
              }
              style={{
                background:
                  saveStatus === "saving" ? "#f59e0b" :
                  saveStatus === "error"  ? "#ef4444" :
                  isDirty                  ? "#f59e0b" :
                                             "#22c55e",
              }}
            />
          )}

          {/* ── Texte "Enregistré il y a Xs" ── */}
          {lastSavedAt && !isDirty && saveStatus === "saved" && (
            <span className="jc-muted-sm" style={{ fontSize: 12 }}>
              💾 Enregistré {savedAgo}
            </span>
          )}
          {isDirty && lastSavedAt && (
            <span className="jc-muted-sm" style={{ fontSize: 12, color: "#f59e0b" }}>
              Modifications non sauvées
            </span>
          )}

          <button
            className="jc-btn jc-btn-save-cloud"
            onClick={() => saveDraft({ silent: false })}
            disabled={isSaving || initialLoadStatus !== "ready"}
            title={
              initialLoadStatus === "loading"     ? "Chargement en cours…" :
              initialLoadStatus === "transformed" ? "Brouillon transformé en offre — modification interdite" :
              initialLoadStatus === "not_found"   ? "Brouillon introuvable" :
              initialLoadStatus === "error"       ? "Erreur de chargement" :
                revisionMode ? "Enregistrer la révision de la commande" :
                "Enregistrer le brouillon dans Supabase"
            }
          >
            {isSaving ? "⏳ Enregistrement…" : revisionMode ? "💾 Enregistrer la révision" : currentSlug ? "💾 Enregistrer" : "💾 Créer le brouillon"}
          </button>
          {/* ── Bouton "Transformer en offre" ──
              Visible uniquement en mode édition (currentSlug !== null), pas en
              création où il n'y a rien à transformer. Grisé si déjà transformé,
              avec tooltip qui pointe vers le numéro d'offre cible. */}
          {currentSlug !== null && (
            initialLoadStatus === "transformed" ? (
              <button
                className="jc-btn jc-btn-ghost"
                disabled
                title={
                  transformedInfo?.transformed_into_offre_slug
                    ? `Déjà transformé en ${transformedInfo.transformed_into_offre_slug.toUpperCase().split("-").slice(0, 3).join("-")}`
                    : "Déjà transformé en offre"
                }
                style={{ opacity: 0.5, cursor: "not-allowed" }}
              >⚡ Transformer en offre</button>
            ) : (
              <button
                className="jc-btn"
                style={{
                  background: "linear-gradient(135deg, #10b981, #059669)",
                  color: "white",
                  borderColor: "#059669",
                }}
                onClick={handleTransformClick}
                disabled={isSaving || initialLoadStatus !== "ready"}
                title="Transformer ce brouillon en offre définitive (DEV-XXXX). Les modifications en attente seront sauvegardées d'abord."
              >⚡ Transformer en offre</button>
            )
          )}
          <button
            className="jc-btn jc-btn-primary"
            onClick={openPrint}
            disabled={initialLoadStatus !== "ready"}
            title={currentSlug ? "Aperçu du brouillon (filigrane BROUILLON — Session 7)" : "Enregistrez d'abord le brouillon pour voir l'aperçu"}
          >👁 Aperçu</button>
        </div>
      </header>

      {/* ── BANDEAUX D'ÉTAT DU CHARGEMENT INITIAL (mode édition uniquement) ── */}
      {initialLoadStatus === "loading" && (
        <div className="jc-url-banner screenOnly" style={{ background: "rgba(96,165,250,0.12)", borderColor: "rgba(96,165,250,0.3)" }}>
          <span>⏳ Chargement du brouillon {initialSlug}…</span>
        </div>
      )}
      {initialLoadStatus === "not_found" && (
        <div className="jc-url-banner jc-url-banner-error screenOnly">
          <span>❌ Brouillon <code>{initialSlug}</code> introuvable. Il a peut-être été supprimé ou le lien est invalide.</span>
          <a href="/drafts/nouveau" className="jc-btn jc-btn-ghost" style={{ marginLeft: "auto" }}>+ Nouveau brouillon</a>
        </div>
      )}
      {initialLoadStatus === "error" && (
        <div className="jc-url-banner jc-url-banner-error screenOnly">
          <span>❌ Erreur de chargement : {initialLoadError}</span>
          <button onClick={() => window.location.reload()}>🔄 Réessayer</button>
        </div>
      )}
      {revisionMode && commandeSlug && (
          <div className="jc-url-banner screenOnly" style={{ background: "rgba(245,158,11,0.12)", borderColor: "rgba(245,158,11,0.3)" }}>
            🔄 <strong>Révision de commande {offerNumber || commandeSlug}</strong> — tu modifies une commande validée. Les retraits et baisses de quantité partent en attente de remise en stock ; pour ajouter des pièces, utilise le picker (stock temps réel). Une nouvelle version sera archivée à l&apos;enregistrement.
          </div>
        )}
        {initialLoadStatus === "transformed" && transformedInfo && (
          <div className="jc-url-banner screenOnly" style={{ background: "rgba(245,158,11,0.12)", borderColor: "rgba(245,158,11,0.3)" }}>
          <span>
            ⚠ Ce brouillon a été transformé en offre le{" "}
            {new Date(transformedInfo.transformed_at).toLocaleString("fr-CH")}.
            Modification désactivée.
          </span>
          {transformedInfo.transformed_into_offre_slug && (
            <a
              href={`/dashboard/${transformedInfo.transformed_into_offre_slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className="jc-btn jc-btn-primary"
              style={{ marginLeft: "auto" }}
            >
              📄 Voir l&apos;offre →
            </a>
          )}
        </div>
      )}

      {/* ── BANDEAU ERREUR (save échoué) ── */}
      {saveError && (
        <div className="jc-url-banner jc-url-banner-error screenOnly">
          <span>❌ {saveError}</span>
          <button onClick={() => { setSaveError(""); setSaveStatus("idle"); }}>✕</button>
        </div>
      )}

      {/* ── BOUTONS NAVIGATION FLOTTANTS ── */}
      <div className="jc-scroll-btns screenOnly">
        <button className="jc-scroll-btn" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} title="Haut de page">⬆</button>
        <button className="jc-scroll-btn" onClick={() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" })} title="Bas de page">⬇</button>
      </div>

      <div className="jc-sheet">

        {/* ── HEADER CARD ── */}
        <section className="jc-card jc-header-card">
          <div className="jc-header-left">
            <div>
              <div className="jc-brand">JARDIN-CONFORT</div>
              <div className="jc-brand-sub">Route de Lavaux 425 · 1095 Lutry · +41 21 791 36 71</div>
            </div>
            <div className="jc-doc-meta">
              <div className="jc-field">
                <label>Type de document</label>
                <select value={formType} onChange={(e) => setFormType(e.target.value as FormType)}>
                  <option>Offre</option>
                  <option>Commande</option>
                </select>
              </div>
              <div className="jc-field">
                <label>Date</label>
                <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div className="jc-field jc-field-grow">
                <label>Numéro</label>
                <input
                  value={offerNumber}
                  onChange={(e) => setOfferNumber(e.target.value)}
                  placeholder={formType === "Offre" ? "DEV-2026-001 (auto)" : "CMD-80500 (auto)"}
                  readOnly={true}
                  style={offerNumber && (offerNumber.startsWith("DEV-") || offerNumber.startsWith("CMD-"))
                    ? {opacity:1, fontWeight:700, color:"var(--accent)", cursor:"default"}
                    : {}}
                />
              </div>
              <div className="jc-field jc-field-grow">
                <label>Référence client</label>
                <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Ex: Terrasse côté sud" />
              </div>
            </div>
          </div>

          <div className="jc-header-right">
            <div className="jc-field">
              <label>Commercial *</label>
              <select
                className={missingRequired.commercial ? "jc-error" : ""}
                value={commercial}
                onChange={(e) => setCommercial(e.target.value)}
              >
                <option value="">— Choisir un commercial —</option>
                <option>Brice Chappé</option>
                <option>Alejandro Gallegos</option>
                <option>Fabian Coquoz</option>
                <option>Michel Gédéon</option>
                <option>Sabrina Striberni</option>
                <option>Thierry Stricker</option>
              </select>
            </div>
            <div className="jc-field">
              <label>Type de client</label>
              <select value={clientType} onChange={(e) => setClientType(e.target.value as ClientType)}>
                <option>Privé (prix TTC)</option>
                <option>Pro (prix HT)</option>
              </select>
            </div>
            <div className="jc-field">
              <label>Mode de paiement</label>
              <select value={paymentMode} onChange={(e) => setPaymentMode(e.target.value as PaymentMode)}>
                <option>Paiement d'avance à la commande</option>
                <option>Acompte de 50% à la commande</option>
                <option>Paiement à 30 jours</option>
              </select>
            </div>
            <div className="jc-field">
              <label>Mode de livraison *</label>
              <select 
                className={missingRequired.deliveryMode ? "jc-error" : ""}
                value={deliveryMode} 
                onChange={(e) => setDeliveryMode(e.target.value as DeliveryMode | "")}
              >
                <option value="">— Choisir un mode de livraison —</option>
                <option>Livraison à domicile</option>
                <option>À l'emporter</option>
              </select>
            </div>
            
          </div>
        </section>

        {/* ── COORDONNÉES ── */}
        <section className="jc-card">
          <div style={{display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:14}}>
            <div className="jc-section-title" style={{marginBottom:0}}>Adresse de facturation</div>
            <button className="jc-btn jc-btn-ghost" style={{fontSize:11, padding:"4px 10px"}}
              onClick={() => { setNom(""); setPrenom(""); setSociete(""); setEmail(""); setTelephone1(""); setTelephone2(""); setRue(""); setRue2(""); setNumero(""); setNpa(""); setVille(""); setSelectedClientId(null); setClientSuggestions([]); }}>
              🗑 Effacer coordonnées
            </button>
          </div>
          <div className="jc-grid jc-g1">
            <div className="jc-field jc-field-with-autocomplete" style={{position:"relative"}}>
              <label>Société</label>
              <input autoComplete="new-password" value={societe}
                onChange={(e) => onClientFieldChange(e.target.value, "societe", setSociete)}
                onKeyDown={handleClientKeyDown}
                placeholder="Nom de l'entreprise (optionnel)" />
              {clientSuggestions.length > 0 && clientSearchField === "societe" && (
                <div className="jc-client-dropdown">
                  <button className="jc-client-dropdown-close" onClick={forceCloseDropdown} title="Fermer (Esc)">✕</button>
                  {clientSuggestions.map((c, idx) => (
                    <div key={c.id} className={`jc-client-item${idx === clientDropdownIndex ? " jc-client-item-active" : ""}`} onClick={() => applyClient(c)}>
                      <div className="jc-client-item-name">{c.societe || "—"} {c.nom && <span className="jc-client-item-soc">· {c.nom} {c.prenom}</span>}</div>
                      <div className="jc-client-item-detail">{[c.rue, c.npa, c.ville, c.email, c.tel1].filter(Boolean).join(" · ")}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="jc-grid jc-g2 mt12">
            <div className="jc-field jc-field-with-autocomplete" style={{position:"relative"}}>
              <label>Nom *</label>
              <input className={missingRequired.nom ? "jc-error" : ""} autoComplete="new-password" value={nom}
                onChange={(e) => onClientFieldChange(e.target.value, "nom", setNom)}
                onKeyDown={handleClientKeyDown}
                placeholder="Dupont" />
              {clientSuggestions.length > 0 && clientSearchField === "nom" && (
                <div className="jc-client-dropdown">
                  <button className="jc-client-dropdown-close" onClick={forceCloseDropdown} title="Fermer (Esc)">✕</button>
                  {clientSuggestions.map((c, idx) => (
                    <div key={c.id} className={`jc-client-item${idx === clientDropdownIndex ? " jc-client-item-active" : ""}`} onClick={() => applyClient(c)}>
                      <div className="jc-client-item-name">{c.nom} {c.prenom} {c.societe && <span className="jc-client-item-soc">· {c.societe}</span>}</div>
                      <div className="jc-client-item-detail">{[c.rue, c.npa, c.ville, c.email, c.tel1].filter(Boolean).join(" · ")}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="jc-field">
              <label>Prénom</label>
              <input autoComplete="new-password" value={prenom} onChange={(e) => setPrenom(e.target.value)} placeholder="Jean" />
            </div>
          </div>
          <div className="jc-grid jc-g1 mt12">
            <div className="jc-field">
              <label>Complément nom <span className="jc-label-hint">(optionnel — conjoint, c/o, contact...)</span></label>
              <input autoComplete="new-password" value={complementNom} onChange={(e) => setComplementNom(e.target.value)} placeholder="Ex: et Marie, c/o Crédit Suisse, Mesdames Roca et De Marco..." />
            </div>
          </div>
          <div className="jc-grid jc-g-addr mt12">
            <div className="jc-field" style={{position:"relative"}}>
              <label>Rue</label>
              <input value={rue} onChange={(e) => onRueChange(e.target.value)} placeholder="Commencez à taper…" autoComplete="new-password" />
              {addrSuggestions.length > 0 && (
                <div className="jc-addr-dropdown">
                  {addrSuggestions.map((s, i) => (
                    <div key={i} className="jc-addr-item" onClick={() => applyAddrSuggestion(s)}>{s.label}</div>
                  ))}
                </div>
              )}
              {manqueNumero(rue, numero) && (
                <div style={{ color: "#ea580c", fontSize: 11, marginTop: 4, fontWeight: 600 }}>
                  ⚠ Aucun numéro de rue détecté — vérifiez l&apos;adresse
                </div>
              )}
            </div>
            <div className="jc-field">
              <label>No</label>
              <input autoComplete="new-password" value={numero} onChange={(e) => setNumero(e.target.value)} placeholder="12" />
            </div>
            <div className="jc-field">
              <label>NPA</label>
              <input inputMode="numeric" maxLength={4} autoComplete="new-password" value={npa} onChange={(e) => setNpa(sanitizeNpa(e.target.value))} placeholder="1000" />
            </div>
            <div className="jc-field">
              <label>Ville *</label>
              <input autoComplete="new-password" className={missingRequired.ville ? "jc-error" : ""} value={ville} onChange={(e) => setVille(e.target.value)} placeholder="Lausanne" />
            </div>
          </div>
          <div className="jc-grid jc-g1 mt12">
            <div className="jc-field">
              <label>Complément d&apos;adresse</label>
              <input autoComplete="new-password" value={rue2} onChange={(e) => setRue2(e.target.value)} placeholder="Bâtiment, case postale, lieu-dit…" />
            </div>
          </div>
          <div className="jc-grid jc-g3 mt12">
            <div className="jc-field jc-field-with-autocomplete" style={{position:"relative"}}>
              <label>Téléphone 1</label>
              <input autoComplete="new-password" placeholder="+41 79 000 00 00" value={telephone1}
                onChange={(e) => onClientFieldChange(e.target.value, "tel", setTelephone1)}
                onKeyDown={handleClientKeyDown}
                onBlur={(e) => { setTelephone1(normalizeSwissPhone(e.target.value)); }} />
              {clientSuggestions.length > 0 && clientSearchField === "tel" && (
                <div className="jc-client-dropdown">
                  <button className="jc-client-dropdown-close" onClick={forceCloseDropdown} title="Fermer (Esc)">✕</button>
                  {clientSuggestions.map((c, idx) => (
                    <div key={c.id} className={`jc-client-item${idx === clientDropdownIndex ? " jc-client-item-active" : ""}`} onClick={() => applyClient(c)}>
                      <div className="jc-client-item-name">{c.nom} {c.prenom} {c.societe && <span className="jc-client-item-soc">· {c.societe}</span>}</div>
                      <div className="jc-client-item-detail">{[c.rue, c.npa, c.ville, c.email, c.tel1].filter(Boolean).join(" · ")}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="jc-field">
              <label>Téléphone 2 <span className="jc-label-hint">(international accepté)</span></label>
              <input autoComplete="new-password" placeholder="+33 6 12 34 56 78, +49 30 12345…" value={telephone2} onChange={(e) => setTelephone2(sanitizePhoneInternational(e.target.value))} />
            </div>
            <div className="jc-field jc-field-with-autocomplete" style={{position:"relative"}}>
              <label style={{display:"flex", alignItems:"center", justifyContent:"space-between", gap:8}}>
                <span>Email *</span>
                {!email.trim() && (
                  <button type="button" className="jc-btn jc-btn-ghost" style={{fontSize:11, padding:"2px 8px"}}
                    disabled={!nom.trim()}
                    title={nom.trim()
                      ? "Le client ne veut pas donner d'e-mail : génère une adresse interne unique, propre à ce client"
                      : "Saisir d'abord le nom du client"}
                    onClick={() => { setEmail(genererEmailSansContact(nom, npa)); setClientSuggestions([]); }}>
                    Client sans e-mail
                  </button>
                )}
              </label>
              <input autoComplete="new-password" className={missingRequired.email ? "jc-error" : ""} type="email" value={email}
                onChange={(e) => onClientFieldChange(e.target.value, "email", setEmail)}
                onKeyDown={handleClientKeyDown}
                placeholder="jean@exemple.ch" />
              {estEmailSansContact(email) && (
                <div className="jc-label-hint" style={{marginTop:4}}>
                  Adresse interne générée : ce client ne recevra aucun mail. À remplacer par la vraie adresse si le client la donne.
                </div>
              )}
              {clientSuggestions.length > 0 && clientSearchField === "email" && (
                <div className="jc-client-dropdown">
                  <button className="jc-client-dropdown-close" onClick={forceCloseDropdown} title="Fermer (Esc)">✕</button>
                  {clientSuggestions.map((c, idx) => (
                    <div key={c.id} className={`jc-client-item${idx === clientDropdownIndex ? " jc-client-item-active" : ""}`} onClick={() => applyClient(c)}>
                      <div className="jc-client-item-name">{c.nom} {c.prenom} {c.societe && <span className="jc-client-item-soc">· {c.societe}</span>}</div>
                      <div className="jc-client-item-detail">{[c.rue, c.npa, c.ville, c.email, c.tel1].filter(Boolean).join(" · ")}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          {selectedClientId && (
            <div className="mt12" style={{display:"flex", alignItems:"center", gap:10, padding:"8px 14px", borderRadius:10, background:"rgba(74,222,128,0.08)", border:"1px solid rgba(74,222,128,0.25)"}}>
              <span style={{fontSize:13, color:"#4ade80", fontWeight:600}}>👤 Client existant sélectionné</span>
              <a href={`/dashboard/clients/${selectedClientId}`} target="_blank" rel="noopener noreferrer"
                style={{fontSize:12, color:"#60a5fa", textDecoration:"underline"}}>Voir la fiche →</a>
              <button onClick={() => setSelectedClientId(null)}
                style={{marginLeft:"auto", background:"transparent", border:0, color:"#71717a", cursor:"pointer", fontSize:13}}>✕</button>
            </div>
          )}
          <div className="jc-grid jc-g2 mt12">
            <div className="jc-field">
              <label>Délai de livraison</label>
              <input value={leadTime} onChange={(e) => setLeadTime(e.target.value)} />
            </div>
            <div className="jc-field">
              <label>Validité de l&apos;offre</label>
              <div style={{display:"flex", gap:6}}>
<select value={["10 jours","30 jours","60 jours"].includes(validiteDuree) ? validiteDuree : "custom"}                
                  onChange={(e) => { if (e.target.value !== "custom") setValiditeDuree(e.target.value); else setValiditeDuree("") }}
                  style={{flex:"0 0 auto", width:130}}>
                  <option value="10 jours">10 jours</option>
                  <option value="30 jours">30 jours</option>
                  <option value="60 jours">60 jours</option>
                  <option value="custom">Personnalisé…</option>
                </select>
                {!["10 jours","30 jours","60 jours"].includes(validiteDuree) && (
                  <div style={{display:"flex", alignItems:"center", gap:6, flex:1,
                    background:"var(--card-2)", border:"1px solid var(--border-2)",
                    borderRadius:"var(--radius)", padding:"9px 12px"}}>
                    <input
                      type="number" min="1" max="365"
                      value={validiteDuree.replace(/[^\d]/g, "")}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const n = parseInt(e.target.value)
                        if (!isNaN(n) && n > 0) setValiditeDuree(`${n} jours`)
                        else if (e.target.value === "") setValiditeDuree("")
                      }}
                      placeholder="45"
                      style={{width:50, background:"transparent", border:"none",
                        outline:"none", color:"var(--text)", fontSize:14,
                        MozAppearance:"textfield"}}
                      className="no-spin"
                    />
                    <span style={{color:"var(--text-muted)", fontSize:14}}>jours</span>
                  </div>
                )}
              </div>
            </div>
          </div>


{/* Bandeau À l'emporter */}
          {deliveryMode === "À l'emporter" && (
            <div style={{
              marginTop: 20,
              padding: "14px 18px",
              borderRadius: 12,
              background: "rgba(245, 158, 11, 0.1)",
              border: "1.5px solid rgba(245, 158, 11, 0.4)",
              color: "#f59e0b",
              fontSize: 14,
              fontWeight: 600,
              display: "flex",
              alignItems: "center",
              gap: 12,
            }}>
              <span style={{fontSize: 20}}>📦</span>
              <div>
                <div>Retrait en magasin — À l&apos;emporter</div>
                <div style={{fontSize: 11, fontWeight: 400, opacity: 0.8, marginTop: 2}}>
                  Le client viendra retirer la marchandise à Jardin-Confort SA · Route de Lavaux 425 · 1095 Lutry
                </div>
              </div>
            </div>
          )}

          {/* Adresse de livraison — visible UNIQUEMENT si livraison à domicile */}
          {deliveryMode === "Livraison à domicile" && (
          <>
          <div className="jc-section-title smallTop screenOnly" style={{marginTop:20}}>Adresse de livraison</div>
          <div className="jc-livr-toggle screenOnly">
            <label className="jc-check-label">
              <input type="checkbox" checked={livrDiff} onChange={(e) => {
                setLivrDiff(e.target.checked);
                if (e.target.checked) {
                  setLivrNom(nom); setLivrPrenom(prenom);
                  setLivrSociete(""); setLivrTel(""); setLivrRue("");
                  setLivrNumero(""); setLivrNpa(""); setLivrVille(""); setLivrRue2("");
                }
              }} />
              <span>Adresse de livraison différente de l'adresse de facturation</span>
            </label>
          </div>
          {livrDiff && (
            <div className="mt12">
              <div className="jc-livr-header">
                <span className="jc-muted-sm">📦 Adresse de livraison</span>
                <button className="jc-btn jc-btn-ghost" style={{fontSize:11, padding:"4px 10px"}}
                  onClick={() => {
                    setLivrSociete(societe); setLivrNom(nom); setLivrPrenom(prenom);
                    setLivrTel(telephone1); setLivrRue(rue); setLivrNumero(numero);
                    setLivrNpa(npa); setLivrVille(ville);
                  }}>
                  📋 Copier adresse facturation
                </button>
              </div>
              <div className="jc-grid jc-g1 mt12">
                <div className="jc-field">
                  <label>Société livraison</label>
                  <input autoComplete="new-password" value={livrSociete} onChange={(e) => setLivrSociete(e.target.value)} placeholder="Société (optionnel)" />
                </div>
              </div>
              <div className="jc-grid jc-g2 mt12">
                <div className="jc-field">
                  <label>Nom livraison</label>
                  <input autoComplete="new-password" value={livrNom} onChange={(e) => setLivrNom(e.target.value)} placeholder="Dupont" />
                </div>
                <div className="jc-field">
                  <label>Prénom</label>
                  <input autoComplete="new-password" value={livrPrenom} onChange={(e) => setLivrPrenom(e.target.value)} placeholder="Jean" />
                </div>
              </div>
              <div className="jc-grid jc-g1 mt12">
                <div className="jc-field">
                  <label>Complément nom livraison <span className="jc-label-hint">(optionnel — conjoint, c/o, contact...)</span></label>
                  <input autoComplete="new-password" value={livrComplementNom} onChange={(e) => setLivrComplementNom(e.target.value)} placeholder="Ex: et Marie, c/o..." />
                </div>
              </div>
              <div className="jc-grid jc-g-addr mt12">
                <div className="jc-field" style={{position:"relative"}}>
                  <label>Rue livraison</label>
                  <input value={livrRue} onChange={(e) => onLivrRueChange(e.target.value)} placeholder="Commencez à taper…" autoComplete="new-password"/>
                  {livrAddrSuggestions.length > 0 && (
                    <div className="jc-addr-dropdown">
                      {livrAddrSuggestions.map((s, i) => (
                        <div key={i} className="jc-addr-item" onClick={() => applyLivrSuggestion(s)}>{s.label}</div>
                      ))}
                    </div>
                  )}
                  {manqueNumero(livrRue, livrNumero) && (
                    <div style={{ color: "#dc2626", fontSize: 11, marginTop: 4, fontWeight: 600 }}>
                      ⚠ Adresse de livraison sans numéro — le livreur risque de ne pas trouver
                    </div>
                  )}
                </div>
                <div className="jc-field">
                  <label>No</label>
                  <input value={livrNumero} onChange={(e) => setLivrNumero(e.target.value)} placeholder="12" />
                </div>
                <div className="jc-field">
                  <label>NPA</label>
                  <input inputMode="numeric" maxLength={4} value={livrNpa} onChange={(e) => setLivrNpa(sanitizeNpa(e.target.value))} placeholder="1000" />
                </div>
                <div className="jc-field">
                  <label>Ville livraison</label>
                  <input value={livrVille} onChange={(e) => setLivrVille(e.target.value)} placeholder="Genève" />
                </div>
              </div>
              <div className="jc-grid jc-g1 mt12">
                <div className="jc-field">
                  <label>Complément d&apos;adresse livraison</label>
                  <input autoComplete="new-password" value={livrRue2} onChange={(e) => setLivrRue2(e.target.value)} placeholder="Complément livraison…" />
                </div>
              </div>
              <div className="jc-grid jc-g2 mt12">
                <div className="jc-field">
                  <label>Téléphone livraison <span className="jc-label-hint">(international accepté)</span></label>
                  <input autoComplete="new-password" placeholder="+33 6 12 34 56 78…" value={livrTel} onChange={(e) => setLivrTel(sanitizePhoneInternational(e.target.value))} />
                </div>
              </div>
            </div>
          )}

          {/* Champ Accès livraison — uniquement si livraison à domicile */}
          <div className="jc-grid jc-g1 mt12">
            <div className="jc-field">
              <label>
                🏢 Accès livraison / étage
                <span className="jc-label-hint">(visible sur la fiche de travail)</span>
              </label>
              <textarea
                rows={2}
                value={accesLivraison}
                onChange={(e) => setAccesLivraison(e.target.value)}
                placeholder="Ex: 3ème étage avec ascenseur · Code immeuble 1234 · Sonner Famille Dupont · Téléphoner avant livraison · Pas de parking, prévoir diable…"
              />
            </div>
          </div>
          </>
          )}

          <div className="jc-validation-row">
            <span className={isFormValid ? "jc-ok" : "jc-warn"}>
              {isFormValid ? "✓ Champs obligatoires remplis" : `⚠ Manquants : ${[missingRequired.commercial && "Commercial", missingRequired.nom && "Nom", missingRequired.ville && "Ville", missingRequired.email && "Email", missingRequired.deliveryMode && "Mode de livraison"].filter(Boolean).join(", ")}`}
            </span>
            {draftSavedAt && <span className="jc-muted-sm">💾 {draftSavedAt}</span>}
          </div>
        </section>

        {/* ── AJOUT ARTICLES ── */}
        {/* En mode wideMode, cette section est extraite du flux normal via le wide-layout ci-dessous */}
        {!wideMode && (
        <section className="jc-card">
          <div className="jc-section-title">Ajouter des articles</div>
          <div className="jc-tabs screenOnly">
            <button className={`jc-tab ${activeTab === "shopify" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("shopify")}>Catalogue Shopify</button>
            <button className={`jc-tab ${activeTab === "custom" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("custom")}>Article à la volée</button>
            <button className={`jc-tab ${activeTab === "liste" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("liste")}>🛒 Liste d'achat</button>
          </div>

          {activeTab === "shopify" && (
            <>
              <div className="jc-shopify-search-bar">
                <input
                  className="jc-search-input"
                  placeholder="🔍 Rechercher par SKU, titre ou variante sur Shopify…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  autoComplete="new-password"
                />
                {search && (
                  <button className="jc-btn jc-btn-ghost jc-search-clear" onClick={() => { setSearch(""); setShopifyItems([]); }}>✕</button>
                )}
                {/* Filtre en stock */}
                <label className="jc-filter-stock-label">
                  <input
                    type="checkbox"
                    checked={filterInStock}
                    onChange={(e) => setFilterInStock(e.target.checked)}
                  />
                  <span>En stock uniquement</span>
                </label>
                <button type="button" className="jc-btn jc-btn-ghost" onClick={() => setPickerEtendu(true)} title="Ouvrir les resultats en plein ecran : produits / variantes, filtres et tri">
                  Vue étendue{shopifyItems.length ? ` (${shopifyItems.length})` : ""}
                </button>
              </div>

              {/* État vide / loading / erreur */}
              {!search.trim() && (
                <div className="jc-shopify-hint">Tapez un SKU, un nom de produit ou une variante pour chercher dans Jardin-Confort.ch</div>
              )}
              {shopifyLoading && (
                <div className="jc-shopify-loading">
                  <div className="jc-spinner" /> Recherche en cours sur Shopify…
                </div>
              )}
              {shopifyError && (
                <div className="jc-shopify-error">⚠ {shopifyError}</div>
              )}

              {/* Résultats — grille responsive 4/2/1 */}
              {(() => {
                const filtered = filterInStock
                  ? shopifyItems.filter((item) => item.stock !== null && item.stock > 0)
                  : shopifyItems;

                if (!shopifyLoading && search.trim() && filtered.length === 0 && !shopifyError) {
                  return <div className="jc-shopify-hint">Aucun résultat{filterInStock ? " en stock" : ""} pour « {search} »</div>;
                }

                return (
                  <div className="jc-shopify-grid">
                    {filtered.map((item) => {
                      const isFlash = flashProductId === item.id;
                      const stockOk = item.stock !== null && item.stock > 2;
                      const stockLow = item.stock !== null && item.stock > 0 && item.stock <= 2;
                      const stockZero = item.stock !== null && item.stock < 1;

                      return (
                        <div key={item.id} className={`jc-shopify-tile${isFlash ? " jc-product-flash" : ""}`} style={{position:"relative"}}>
                          {/* Flash vert sur toute la tuile */}
                          {isFlash && (
                            <div className="jc-product-flash-overlay">✓</div>
                          )}
                          {/* Images ×4 carrées */}
                          <div className="jc-shopify-imgs">
                            {[item.variantImage, item.image1, item.image2, item.image3].map((src, i) => (
                              src ? (
                                <a key={i} href={src} target="_blank" rel="noopener noreferrer" className="jc-shopify-img-link">
                                  <div className="jc-shopify-img-box">
                                    <img src={src} alt="" />
                                  </div>
                                </a>
                              ) : (
                                <div key={i} className="jc-shopify-img-box jc-shopify-img-empty" />
                              )
                            ))}
                          </div>

                          {/* Infos */}
                          <div className="jc-shopify-meta">
                            <div className="jc-shopify-variant">{item.variant}</div>
                            <div className="jc-shopify-row">
                              <span className="jc-shopify-label">SKU</span>
                              <span className="jc-shopify-val">
                                {item.sku || "—"}
                                {item.has3d && (
                                  <span title="Modèle 3D disponible (planner)" style={{ marginLeft: 6, padding: "0 5px", borderRadius: 4, background: "rgba(16,185,129,.18)", color: "#34d399", fontSize: 10, fontWeight: 700, verticalAlign: "middle" }}>3D</span>
                                )}
                              </span>
                            </div>
                            <div className="jc-shopify-row">
                              <span className="jc-shopify-label">Prix</span>
                              <span>
                                {item.compareAtPrice && Number(item.compareAtPrice) > Number(item.price) && (
                                  <span style={{textDecoration:"line-through", color:"#9CA3AF", fontSize:12, marginRight:6}}>
                                    CHF {item.compareAtPrice}
                                  </span>
                                )}
                                <span className="jc-shopify-price" style={item.compareAtPrice && Number(item.compareAtPrice) > Number(item.price) ? {color:"#dc2626"} : {}}>
                                  CHF {item.price}
                                </span>
                              </span>
                            </div>
                            <div className="jc-shopify-row">
                              <span className="jc-shopify-label">Stock</span>
                              {item.stock === null || item.inventoryPolicy === null ? (
                                <a href={item.productUrl} target="_blank" rel="noopener noreferrer" className="jc-shopify-stock-link">Vérifier ↗</a>
                              ) : stockZero ? (
                                // Meme regle que le picker liste (P1-47) : a 0, seul DENY est une rupture.
                                item.inventoryPolicy === "CONTINUE" ? (
                                  <span className="jc-stock-cmd">Sur commande</span>
                                ) : (
                                  <span className="jc-stock-zero">Rupture</span>
                                )
                              ) : (
                                <span className={stockOk ? "jc-stock-ok" : "jc-stock-low"}>
                                  {item.stock} pce{item.stock > 1 ? "s" : ""}
                                </span>
                              )}
                            </div>
                            <a href={item.productUrl} target="_blank" rel="noopener noreferrer" className="jc-shopify-open-link">Ouvrir sur la boutique ↗</a>
                            <button type="button" className="jc-shopify-reco-link" title="Articles connexes et accessoires proposés par Shopify" onClick={() => setVaBienAvec({ productId: item.productId, variantId: item.id, titre: item.variant })}>✨ Va bien avec</button>
                            {/* Délai de livraison basé sur les tags */}
                            {item.stock !== null && item.stock < 1 && item.inventoryPolicy === "CONTINUE"
                              && item.delaiLivraison && item.delaiLivraison !== "Sur commande" && (
                              <div className="jc-shopify-delai">Sur commande ✓ Délai {item.delaiLivraison}</div>
                            )}
                            {item.orderUnit && item.orderUnit > 1 ? (
                              <div className="jc-shopify-orderunit">Vente par {item.orderUnit} pièces (même couleur)</div>
                            ) : null}
                          </div>

                          {/* Bouton ajouter */}
                          <button className="jc-add-btn" onClick={() => addShopifyItem(item)}>+ Ajouter</button>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </>
          )}

          {activeTab === "liste" && (
            <ListeAchatImport onAjouter={(nouvelles) => { captureUndo(); setLines((c) => [...c, ...nouvelles]); }} />
          )}

          {activeTab === "custom" && (
            <div>
              <div className="jc-grid jc-g-custom mt12">
                <div className="jc-field">
                  <label>SKU libre</label>
                  <input value={customSku} onChange={(e) => setCustomSku(e.target.value)} placeholder="ART-001" />
                </div>
                <div className="jc-field">
                  <label>Titre / Description *</label>
                  <input value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} placeholder="Ex: Parasol Sunbrella Ø 3m…" />
                </div>
                <div className="jc-field">
                  <label>Prix unitaire CHF</label>
                  <input className="no-spin" type="number" step="0.01" value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} placeholder="0.00" />
                </div>
                <div className="jc-field">
                  <label>Qté</label>
                  <input type="number" min="1" step="1" value={customQty} onChange={(e) => setCustomQty(String(Math.max(1, parseInt(e.target.value || "1", 10))))} />
                </div>
                <div className="jc-field">
                  <label>Stock</label>
                  <input className="no-spin" type="number" min="0" step="1" value={customStock} onChange={(e) => setCustomStock(e.target.value)} placeholder="—" />
                </div>
                <div className="jc-field">
                  <label>Image</label>
                  <input ref={customImageInputRef} type="file" accept="image/*" onChange={(e) => onCustomImageChange(e.target.files?.[0])} />
                </div>
                <div className="jc-field jc-align-end">
                  <button className="jc-btn jc-btn-primary jc-btn-wide" onClick={addCustomLine}>+ Ajouter</button>
                </div>
              </div>
              {renderMentionsCustom()}
              {customImage && (
                <div className="jc-custom-preview">
                  <img src={customImage} alt="Aperçu" />
                  <button className="jc-trash-btn" onClick={() => { setCustomImage(""); if (customImageInputRef.current) customImageInputRef.current.value = ""; }}>🗑</button>
                </div>
              )}
            </div>
          )}
        </section>
        )} {/* fin !wideMode */}

        {/* ── LAYOUT WIDE : tableau+totaux à gauche, recherche à droite ── */}
        {/* En mode normal les sections s'affichent simplement en flux */}
        {/* ── WIDE MODE GRID WRAPPER ── */}
        <div className={wideMode ? "jc-wide-grid" : ""}>

        <div className={wideMode ? "jc-wide-left" : ""}>

        {/* ── TABLEAU ── */}
        <section className="jc-card jc-lines-card">
          <div className="jc-section-title-row">
            <div className="jc-section-title">Lignes de l'offre</div>
            <div style={{display:"flex", gap:8, alignItems:"center"}}>
              <button
                className="jc-btn jc-btn-ghost screenOnly"
                style={{fontSize:12, padding:"5px 12px"}}
                onClick={() => {
                  captureUndo();
                  const id = `comment-${Date.now()}`;
                  setLines((c) => [...c, { id, type: "comment", sku: "", title: "", unitPrice: 0, qty: 1 }]);
                  highlightAdded(id);
                }}
              >💬 Ligne commentaire</button>
              <button
                className="jc-btn jc-btn-ghost screenOnly"
                style={{fontSize:12, padding:"5px 12px", background:"rgba(168,85,247,0.1)", color:"#a855f7", borderColor:"rgba(168,85,247,0.25)"}}
                onClick={() => {
                  captureUndo();
                  const id = `media-${Date.now()}`;
                  setLines((c) => [...c, {
                    id,
                    type: "media",
                    sku: "",
                    title: "",
                    unitPrice: 0,
                    qty: 1,
                    mediaUrl: "",
                    mediaSize: "medium",
                    mediaSource: "library",
                  }]);
                  highlightAdded(id);
                }}
              >🖼️ Logo / Image</button>
              <button
                className="jc-btn jc-btn-ghost screenOnly"
                style={{fontSize:12, padding:"5px 12px"}}
                onClick={() => {
                  captureUndo();
                  const id = `custom-${Date.now()}`;
                  setLines((c) => [...c, { id, type: "custom", sku: "", title: "", unitPrice: 0, qty: 1, stock: null }]);
                  highlightAdded(id);
                }}
              >✏️ Article à la volée</button>
              <span className="jc-badge screenOnly">{lines.filter(l => l.type !== "comment" && l.type !== "media").length} article{lines.filter(l => l.type !== "comment" && l.type !== "media").length !== 1 ? "s" : ""}</span>
            </div>
          </div>
          <p className="jc-drag-hint screenOnly">⬆⬇ Glisser-déposer, ou les flèches ▲▼ de la colonne « # », pour réordonner</p>
          <div className="jc-table-wrap">
            <table className="jc-table">
              <thead>
                <tr>
                  <th style={{ width: 48 }}>#</th>
                  <th style={{ width: 82 }}>Img</th>
                  <th style={{ width: 96 }}>Qté</th>
                  <th style={{ width: 130 }}>SKU</th>
                  <th style={{ maxWidth: 280 }}>Désignation</th>
                  <th style={{ width: 130 }}>Prix/pce</th>
                  <th style={{ width: 110 }}>Total</th>
                  <th style={{ width: 80 }}>Stock</th>
                  <th style={{ width: 90 }} className="screenOnly"></th>
                </tr>
              </thead>
              <tbody>
                {lines.length === 0 && (
                  <tr><td colSpan={9} className="jc-empty-row">Aucun article — utilisez la section ci-dessus</td></tr>
                )}
                {lines.map((line, idx) => {
                  const isComment = line.type === "comment";
                  const isMedia = line.type === "media";
                  const isLocked = line.shopifyLocked === true || line.id?.startsWith("shopify-");
                  const lineTotal = (isComment || isMedia) ? 0 : line.qty * line.unitPrice - (line.lineDiscount || 0);

                  // ── Ligne média : rendu dédié sur toute la largeur ──
                  if (isMedia) {
                    return (
                      <tr
                        key={line.id}
                        draggable
                        onMouseDown={bloquerDragDepuisChamp}
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", line.id); setDraggedLineId(line.id); }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => { e.preventDefault(); const from = e.dataTransfer.getData("text/plain") || draggedLineId; if (from) reorderLines(from, line.id); setDraggedLineId(null); }}
                        onDragEnd={() => setDraggedLineId(null)}
                        className={[
                          "tr-media",
                          draggedLineId === line.id ? "tr-dragging" : "",
                          justAddedLineId === line.id ? "tr-added" : "",
                        ].join(" ")}
                      >
                        {renderTdNum(line.id, idx, "🖼️")}
                        <td colSpan={7} className="td-media-cell">
                          <MediaLinePicker
                            line={{
                              kind: "media",
                              id: line.id,
                              image_url: line.mediaUrl || "",
                              name: line.title || undefined,
                              source: line.mediaSource || "library",
                              size: line.mediaSize || "medium",
                            }}
                            onChange={(updated) => {
                              updateLine(line.id, {
                                mediaUrl: updated.image_url,
                                title: updated.name || "",
                                mediaSource: updated.source,
                                mediaSize: updated.size,
                              });
                            }}
                            onRemove={() => removeLine(line.id)}
                          />
                        </td>
                        <td className="screenOnly">
                          <div className="jc-action-btns">
                            <button
                              className="jc-dup-btn" title="Dupliquer"
                              onClick={() => {
                                captureUndo();
                                const newId = `media-dup-${Date.now()}`;
                                setLines((c) => {
                                  const idx2 = c.findIndex((l) => l.id === line.id);
                                  const clone2 = [...c];
                                  clone2.splice(idx2 + 1, 0, { ...line, id: newId });
                                  return clone2;
                                });
                                highlightAdded(newId);
                              }}
                            >⧉</button>
                            <button className="jc-trash-btn" onClick={() => removeLine(line.id)}>🗑</button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr
                      key={line.id}
                      draggable
                      onMouseDown={bloquerDragDepuisChamp}
                      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", line.id); setDraggedLineId(line.id); }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => { e.preventDefault(); const from = e.dataTransfer.getData("text/plain") || draggedLineId; if (from) reorderLines(from, line.id); setDraggedLineId(null); }}
                      onDragEnd={() => setDraggedLineId(null)}
                      className={[
                        isComment ? "tr-comment" : idx % 2 === 0 ? "tr-even" : "tr-odd",
                        draggedLineId === line.id ? "tr-dragging" : "",
                        justAddedLineId === line.id ? "tr-added" : "",
                      ].join(" ")}
                    >
                      {renderTdNum(line.id, idx, isComment ? "💬" : idx + 1)}

                      {isComment ? (
                        /* ── Ligne commentaire : s'étend sur toute la largeur ── */
                        <td colSpan={7} className="td-comment-cell">
                          {/* Textarea (et non input) depuis le 09.12.2026 : le texte passe
                              à la ligne, la zone grandit avec lui et reste agrandissable.
                              Entrée insère un vrai retour à la ligne, enregistré dans le
                              texte ; les documents l'affichent via lib/texte-multiligne. */}
                          <textarea
                            className="jc-cell-input jc-comment-input"
                            value={line.title}
                            placeholder="Commentaire, note ou texte libre…"
                            rows={1}
                            ref={(el) => { if (el) ajusterHauteurCommentaire(el, false); }}
                            onChange={(e) => {
                              updateLine(line.id, { title: e.target.value });
                              ajusterHauteurCommentaire(e.target, true);
                            }}
                          />
                        </td>
                      ) : (
                        <>
                          <td className="td-img-cell">
                            <label className="jc-line-img-label screenOnly" title="Changer l'image">
                              <div className="jc-line-img" onDragOver={(e) => e.preventDefault()} onDrop={(e) => onLineImageDrop(line.id, e)}>
                                {line.image ? <img src={line.image} alt="" /> : <span className="jc-line-img-placeholder">📷</span>}
                                <div className="jc-line-img-overlay">✎</div>
                              </div>
                              <input type="file" accept="image/*" style={{display:"none"}} onChange={(e) => onLineImageChange(line.id, e.target.files?.[0])} />
                            </label>
                            {/* Croix pour supprimer l'image */}
                            {line.image && (
                              <button
                                className="jc-img-clear-btn screenOnly"
                                title="Supprimer l'image"
                                onClick={(e) => { e.stopPropagation(); updateLine(line.id, { image: "" }); }}
                              >✕</button>
                            )}
                            <div className="printOnly jc-line-img">
                              {line.image ? <img src={line.image} alt="" /> : null}
                            </div>
                          </td>
                          <td style={{ paddingRight: 16 }}>
                            <div className="jc-qty-wrap">
                            <input className="jc-qty-input no-spin" type="number" min="1" max={revisionMode && inheritedQty.has(line.id) ? inheritedQty.get(line.id) : undefined} value={line.qty} onChange={(e) => {
                              const raw = Math.max(1, parseInt(e.target.value || "1", 10));
                              const cap = revisionMode && inheritedQty.has(line.id) ? (inheritedQty.get(line.id) as number) : Infinity;
                              if (raw > cap) {
                                alert(`Impossible d'augmenter la quantité d'une ligne existante (quantité d'origine : ${cap}).\n\nPour augmenter la quantité d'un article Shopify déjà sur la commande, ajoutez une nouvelle ligne avec le même article, comme d'habitude.\n\nC'est volontaire : la ligne d'origine conserve l'information de stock du jour de la commande. La nouvelle ligne, elle, repart du stock temps réel — chacune dit ainsi la vérité de son moment.`);
                                updateLine(line.id, { qty: cap });
                                return;
                              }
                              updateLine(line.id, { qty: raw });
                            }} onBlur={(e) => {
                              // Vente par multiple (tag orderunitN) : on laisse taper librement,
                              // puis on arrondit au multiple SUPÉRIEUR quand le champ est quitté.
                              const u = line.orderUnit && line.orderUnit > 1 ? line.orderUnit : 0;
                              if (!u) return;
                              const raw = Math.max(1, parseInt(e.target.value || "1", 10));
                              const rounded = Math.ceil(raw / u) * u;
                              const cap = revisionMode && inheritedQty.has(line.id) ? (inheritedQty.get(line.id) as number) : Infinity;
                              if (rounded !== raw) updateLine(line.id, { qty: Math.min(rounded, cap) });
                            }} onFocus={(e) => e.currentTarget.select()} />
                            <span className="jc-qty-btns screenOnly">
                              <button
                                type="button" className="jc-move-btn"
                                title={line.qty >= capQtyLigne(line) ? "Quantité d'origine atteinte — pour en ajouter, nouvelle ligne via le picker" : `+${pasQtyLigne(line)}`}
                                aria-label="Augmenter la quantité"
                                disabled={line.qty >= capQtyLigne(line)}
                                onClick={() => stepQty(line, 1)}
                              >▲</button>
                              <button
                                type="button" className="jc-move-btn"
                                title={`-${pasQtyLigne(line)}`}
                                aria-label="Diminuer la quantité"
                                disabled={line.qty <= pasQtyLigne(line)}
                                onClick={() => stepQty(line, -1)}
                              >▼</button>
                            </span>
                            </div>
                            {line.orderUnit && line.orderUnit > 1 ? (
                              <div className="jc-qty-orderunit">par {line.orderUnit}</div>
                            ) : null}
                          </td>
                          <td style={{ paddingLeft: 12 }}>
                            <input
                              className={`jc-cell-input jc-sku-input${isLocked ? " jc-locked-input" : ""}`}
                              value={line.sku}
                              onChange={(e) => updateLine(line.id, { sku: e.target.value })}
                              readOnly={isLocked}
                              title={isLocked ? "🔒 SKU Shopify verrouillé — utilisez « Dupliquer comme modèle » pour créer une variante" : undefined}
                            />
                            {cache3d[cle3dLigne(line)] && (
                              <span className="jc-line-3d screenOnly" title="Modèle 3D disponible (planner)">3D</span>
                            )}
                          </td>
                          <td>
                            <textarea
                              className={`jc-cell-input jc-title-input${isLocked ? " jc-locked-input" : ""}`}
                              value={line.title}
                              onChange={(e) => {
                                updateLine(line.id, { title: e.target.value });
                                e.target.style.height = "auto";
                                e.target.style.height = e.target.scrollHeight + "px";
                              }}
                              onFocus={(e) => {
                                e.target.style.height = "auto";
                                e.target.style.height = e.target.scrollHeight + "px";
                              }}
                              rows={1}
                              readOnly={isLocked}
                              title={isLocked ? "🔒 Titre Shopify verrouillé — utilisez « Dupliquer comme modèle »" : undefined}
                            />
                            {line.orderUnit && line.orderUnit > 1 ? (
                              <div className="jc-line-orderunit">Cet article se vend par multiple de {line.orderUnit} pièces dans la même couleur</div>
                            ) : null}
                            {renderMentionsLigne(line)}
                          </td>
                          <td>
                            <div className="jc-price-cell">
                              <div className="jc-price-row">
                                <input
                                  className="jc-cell-input jc-price-input no-spin"
                                  type="number" step="0.01"
                                  placeholder="0"
                                  value={line.unitPrice === 0 ? "" : line.unitPrice}
                                  onFocus={(e) => { if (line.unitPrice === 0) updateLine(line.id, { unitPrice: 0 }); e.currentTarget.select(); }}
                                  onBlur={(e) => { if (e.target.value === "") updateLine(line.id, { unitPrice: 0 }); }}
                                  onChange={(e) => updateLine(line.id, { unitPrice: e.target.value === "" ? 0 : Number(e.target.value) })}
                                />
                                <button
                                  className={`jc-discount-toggle${openDiscountLines.has(line.id) ? " active" : ""}${(line.lineDiscount || 0) > 0 ? " has-value" : ""}`}
                                  title="Remise sur cette ligne"
                                  onClick={() => setOpenDiscountLines((s) => { const n = new Set(s); n.has(line.id) ? n.delete(line.id) : n.add(line.id); return n; })}
                                >%−</button>
                              </div>
                              {openDiscountLines.has(line.id) && (
                                <input
                                  className="jc-cell-input jc-line-discount-input no-spin"
                                  type="number" step="0.01" min="0"
                                  placeholder="Remise CHF/pce"
                                    value={line.lineDiscountPerUnit || ""}
                                    autoFocus
                                    onChange={(e) => updateLine(line.id, { lineDiscountPerUnit: e.target.value === "" ? 0 : Number(e.target.value) })}
                                />
                              )}
                            </div>
                          </td>
                          <td className="td-money">
                            {formatMoney(lineTotal)}
                            {(line.lineDiscount || 0) > 0 && (() => {
                                const lineSub = line.qty * line.unitPrice;
                                const pct = lineSub > 0 ? ((line.lineDiscount || 0) / lineSub) * 100 : 0;
                                const pctStr = pct > 0 && pct <= 100
                                  ? (Math.abs(pct - Math.round(pct)) < 0.05 ? `${Math.round(pct)}` : pct.toFixed(1))
                                  : null;
                                return (
                                  <div className="jc-line-discount-shown">
                                    Remise{pctStr ? ` ${pctStr}%` : ""} : − {formatMoney(line.lineDiscount || 0)} total
                                  </div>
                                );
                              })()}
                          </td>
                          {/* Colonne stock */}
                          <td className="td-stock">
                            {isLocked ? (
                              // Ligne Shopify : stock figÃ© venant de l'API, affichage seul
                              <>
                                {line.stock === undefined || line.stock === null ? (
                                  <span className="jc-stock-cmd" title="ðŸ”’ Stock Shopify introuvable">â€”</span>
                                ) : line.stock === "sur_commande" ? (
                                  <span className="jc-stock-cmd">Sur commande</span>
                                ) : (
                                  <span className={(line.stock as number) > 2 ? "jc-stock-ok" : (line.stock as number) > 0 ? "jc-stock-low" : "jc-stock-cmd"}>
                                    {line.stock === 0 ? "Sur commande" : `${line.stock} pce${(line.stock as number) > 1 ? "s" : ""}`}
                                  </span>
                                )}
                                {/* Délai fournisseur — seulement sur une rupture VENDABLE, exactement
                                    la règle de la page produit du thème (doc 03 §4 ter). Sur une
                                    commande, cette valeur est figée J0 : c'est la promesse faite. */}
                                {(line.stock === "sur_commande" || line.stock === 0)
                                  && line.inventoryPolicy === "CONTINUE"
                                  && line.delaiLivraison
                                  && line.delaiLivraison !== "Sur commande" && (
                                  <div className="jc-line-delai">{line.delaiLivraison}</div>
                                )}
                                {isStockCritical(line) && (
                                  <div className="jc-critical-wrap">
                                    <span className="jc-critical-badge" title="Article non-réassortable (vente bloquée à 0 chez Shopify). La quantité demandée dépasse le stock disponible et aucun réassort n'est possible.">
                                      🔴 Rupture ({typeof line.stock === "number" ? line.stock : 0}/{line.qty})
                                    </span>
                                    <label className="jc-critical-confirm">
                                      <input
                                        type="checkbox"
                                        checked={confirmedCritical[line.id] === true}
                                        onChange={(e) => setConfirmedCritical((c) => ({ ...c, [line.id]: e.target.checked }))}
                                      />
                                      <span>J&apos;ai vérifié la dispo fournisseur</span>
                                    </label>
                                  </div>
                                )}
                              </>
                            ) : (
                              // Ligne à la volée : stock toujours éditable (corrige le bug "one shot")
                              <input
                                className="jc-cell-input jc-stock-input no-spin"
                                type="number" min="0" placeholder="—"
                                value={line.stock === undefined || line.stock === null || line.stock === "sur_commande" ? "" : line.stock}
                                onChange={(e) => updateLine(line.id, { stock: e.target.value === "" ? null : parseInt(e.target.value) })}
                                onFocus={(e) => e.currentTarget.select()}
                              />
                            )}
                          </td>
                        </>
                      )}

                      <td className="screenOnly">
                        {/* « Va bien avec » sur sa propre rangée, AU-DESSUS : une 4e icône
                            sur la rangée poussait la corbeille hors de l'écran. */}
                        {line.type === "product" && line.shopifyVariantId && (
                          <div className="jc-action-btns jc-action-btns-reco">
                            <button
                              className="jc-reco-btn" title="✨ Va bien avec : articles connexes et accessoires proposés par Shopify"
                              onClick={() => setVaBienAvec({ variantId: line.shopifyVariantId, titre: line.title })}
                            >✨</button>
                          </div>
                        )}
                        <div className="jc-action-btns">
                          <button
                            className="jc-dup-btn" title="Dupliquer à l'identique"
                            onClick={() => {
                              captureUndo();
                              const newId = `dup-${Date.now()}`;
                              setLines((c) => {
                                const idx2 = c.findIndex((l) => l.id === line.id);
                                const clone2 = [...c];
                                clone2.splice(idx2 + 1, 0, { ...line, id: newId });
                                return clone2;
                              });
                              highlightAdded(newId);
                            }}
                          >⧉</button>
                          {isLocked && (
                            <button
                              className="jc-template-btn"
                              title="📋 Dupliquer comme modèle (crée un article à la volée — SKU et stock à saisir)"
                              onClick={() => {
                                captureUndo();
                                const newId = `custom-${Date.now()}`;
                                setLines((c) => {
                                  const idx2 = c.findIndex((l) => l.id === line.id);
                                  const clone2 = [...c];
                                  const template: QuoteLine = {
                                    id: newId,
                                    type: "custom",
                                    image: line.image,
                                    sku: "",
                                    title: line.title,
                                    unitPrice: line.unitPrice,
                                    qty: line.qty,
                                    stock: null,
                                    lineDiscount: line.lineDiscount,
                                  };
                                  clone2.splice(idx2 + 1, 0, template);
                                  return clone2;
                                });
                                highlightAdded(newId);
                              }}
                            >📋</button>
                          )}
                          <button className="jc-trash-btn" onClick={() => removeLine(line.id)}>🗑</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* ── TOTAUX + INFOS ── */}
        <section className="jc-grid jc-totals-grid">

          {/* Colonne gauche : infos + services */}
          <div className="jc-card">
            <div className="jc-section-title">Informations complémentaires</div>
            <div className="jc-field">
              <label>Remarques <span className="jc-label-hint">(visibles sur le document)</span></label>
              <textarea
                rows={5}
                dir="ltr"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Notes pour le client, conditions spéciales…"
              />
              <div className="printOnly jc-remarks-print">{remarks}</div>
            </div>

            {/* Notes internes — screenOnly, jamais imprimées */}
            <div className="jc-field mt12 screenOnly">
              <label>
                <span className="jc-internal-badge">🔒 Interne</span>
                Notes internes <span className="jc-label-hint">(non visibles par le client, non imprimées)</span>
              </label>
              <textarea
                className="jc-internal-textarea"
                rows={3}
                value={notesInternes}
                onChange={(e) => setNotesInternes(e.target.value)}
                placeholder="Remarques internes, suivi, rappels pour l'équipe…"
              />
            </div>

            <div className="jc-section-title mt20">Services optionnels</div>
            <div className="jc-service-list">
              {serviceOptions.map((srv) => (
                <div
                  className="jc-service-row"
                  key={srv.code}
                >
                  <label className="jc-check-label jc-check-label-full" htmlFor={`srv-${srv.code}`}>
                    <input
                      id={`srv-${srv.code}`}
                      type="checkbox"
                      checked={enabledServices[srv.code]}
                      onChange={(e) => setEnabledServices((c) => ({ ...c, [srv.code]: e.target.checked }))}
                    />
                    <span>{srv.label}</span>
                  </label>
                  <div className="jc-service-price-wrap" onClick={(e) => e.stopPropagation()}>
                    {renderModeService(srv.code)}
                    <span className="jc-muted-sm">{modeServiceForm(srv.code) === "offert" ? "valeur" : "CHF"}</span>
                    <input
                      className="jc-service-price no-spin"
                      type="number"
                      step="1"
                      placeholder={modeServiceForm(srv.code) === "inclus" ? "—" : "0"}
                      value={prixServiceAffiche(srv.code)}
                      disabled={!enabledServices[srv.code] || modeServiceForm(srv.code) === "inclus"}
                      onChange={(e) => ecrirePrixService(srv.code, e.target.value)}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  </div>
                </div>
              ))}
              {/* Services vierges à la volée — plusieurs lignes depuis le 24.11.2026 */}
              {codesPerso.map((code) => {
                const cleLib = cleLibelleServicePerso(code);
                const sansPrix = servicePersoSansPrix(code);
                return (
              <div className="jc-service-row jc-service-custom-row" key={code}>
                <div className="jc-service-custom-main">
                  <input
                    type="checkbox"
                    className="jc-service-custom-check"
                    checked={enabledServices[code] || false}
                    onChange={(e) => setEnabledServices((c) => ({ ...c, [code]: e.target.checked }))}
                  />
                  {/* Textarea (et non input) : la regle .jc-check-label input imposait
                      15 px de haut au champ, d'ou une zone cliquable minuscule. Le
                      texte passe a la ligne et la case est agrandissable. */}
                  <textarea
                    id={`srv-perso-label-${code}`}
                    className="jc-service-custom-label"
                    placeholder="Service personnalisé… (cliquer pour saisir)"
                    rows={1}
                    value={servicePrices[cleLib] || ""}
                    ref={(el) => { if (el && el.scrollHeight > el.clientHeight) el.style.height = el.scrollHeight + "px"; }}
                    /* Entree insere un vrai retour a la ligne (09.12.2026) : les documents
                       l'affichent via lib/texte-multiligne, l'export WinBiz le remplace par un espace. */
                    onChange={(e) => {
                      const v = e.target.value;
                      // Ecrire un libelle coche le service : sinon le prix reste grise.
                      if (v.trim() && !(servicePrices[cleLib] || "").trim() && !enabledServices[code]) {
                        setEnabledServices((c) => ({ ...c, [code]: true }));
                      }
                      setServicePrices((c) => ({ ...c, [cleLib]: v }));
                      e.target.style.height = "auto";
                      e.target.style.height = e.target.scrollHeight + "px";
                    }}
                  />
                </div>
                <div className="jc-service-price-wrap">
                  {renderModeService(code)}
                  <span className="jc-muted-sm">{modeServiceForm(code) === "offert" ? "valeur" : "CHF"}</span>
                  <input
                    id={`srv-perso-prix-${code}`}
                    className={`jc-service-price no-spin${sansPrix ? " jc-error" : ""}`}
                    type="number" step="1" placeholder={modeServiceForm(code) === "inclus" ? "—" : "0"}
                    value={prixServiceAffiche(code)}
                    disabled={!enabledServices[code] || modeServiceForm(code) === "inclus"}
                    onChange={(e) => ecrirePrixService(code, e.target.value)}
                    onFocus={(e) => e.currentTarget.select()}
                    title={sansPrix ? "Prix manquant — saisir un montant (0 accepté)" : undefined}
                  />
                  {code !== "custom" && (
                    <button
                      type="button"
                      className="jc-service-custom-suppr"
                      title="Supprimer cette ligne"
                      aria-label="Supprimer cette ligne de service"
                      onClick={() => supprimerServicePerso(code)}
                    >×</button>
                  )}
                </div>
                {sansPrix && (
                  <div className="jc-service-custom-warn">Prix manquant — saisir un montant (0 accepté pour un service offert)</div>
                )}
              </div>
                );
              })}
              <button
                type="button"
                className="jc-service-custom-add"
                onClick={ajouterServicePerso}
                disabled={!prochainCodePerso}
                title={prochainCodePerso ? "Ajouter une ligne de service personnalisé" : `${MAX_SERVICES_PERSO} lignes personnalisées au maximum`}
              >+ Ajouter une ligne personnalisée</button>
            </div>
          </div>

          {/* Colonne droite : totaux */}
          <div className="jc-card jc-total-card">
            <div className="jc-section-title">Récapitulatif</div>

            {/* Badge type client */}
            <div
              className="jc-client-badge"
              style={{
                background:   isPrivateTTC ? "rgba(96,165,250,0.1)"   : "rgba(74,222,128,0.1)",
                borderColor:  isPrivateTTC ? "rgba(96,165,250,0.25)"  : "rgba(74,222,128,0.25)",
                color:        isPrivateTTC ? "#60a5fa"                 : "#4ade80",
              }}
            >
              {isPrivateTTC ? "🏠 Client Privé — Prix TTC (TVA incluse)" : "🏢 Client Pro — Prix HT (TVA à ajouter)"}
            </div>

            <div className="jc-total-row">
              <span>Sous-total articles</span>
              <strong>{formatMoney(subTotal)}</strong>
            </div>

            <div className="jc-total-row">
              <span>Rabais CHF</span>
              <input
                className="jc-discount-input no-spin"
                type="number" step="0.01"
                placeholder="0"
                value={discount === "0" ? "" : discount}
                onFocus={(e) => { if (discount === "0") setDiscount(""); }}
                onBlur={(e) => { if (!e.target.value) { setDiscount("0"); } }}
                onChange={(e) => { setDiscount(e.target.value || "0"); setDiscountPercent("0"); }}
              />
            </div>
            <div className="jc-total-row">
              <span>Rabais %</span>
              <input
                className="jc-discount-input no-spin"
                type="number" step="0.5" min="0" max="100"
                placeholder="0"
                value={discountPercent === "0" ? "" : discountPercent}
                onFocus={(e) => { if (discountPercent === "0") setDiscountPercent(""); }}
                onBlur={(e) => { if (!e.target.value) { setDiscountPercent("0"); } }}
                onChange={(e) => { setDiscountPercent(e.target.value || "0"); setDiscount("0"); }}
              />
            </div>
            {discountValue > 0 && (
              <div className="jc-total-row">
                <span>Montant rabais</span>
                <strong className="jc-discount-amt">− {formatMoney(discountValue)}</strong>
              </div>
            )}

            <div className="jc-total-row">
              <span>Total après rabais</span>
              <strong>{formatMoney(totalAfterDiscount)}</strong>
            </div>

            {serviceTotal > 0 && (
              <div className="jc-total-row">
                <span>Services</span>
                <strong>{formatMoney(serviceTotal)}</strong>
              </div>
            )}

            {/* Arrondi : valeur libre, peut être négative */}
            <div className="jc-total-row">
              <div>
                <span>Arrondi</span>
                <div className="jc-arrondi-hint">soustrait du total</div>
              </div>
              <input
                className="jc-discount-input no-spin"
                type="number"
                step="0.05"
                placeholder="0"
                value={roundingStr}
                onChange={(e) => {
                  const raw = e.target.value;
                  // Forcer toujours négatif ou vide
                  if (raw === "" || raw === "-") { setRoundingStr(raw); return; }
                  const n = parseFloat(raw);
                  if (isNaN(n)) { setRoundingStr(""); return; }
                  setRoundingStr(n > 0 ? String(-n) : raw);
                }}
              />
            </div>

            {roundingValue !== 0 && (
              <div className="jc-total-row">
                <span>Sous-total arrondi</span>
                <strong>{formatMoney(totalAfterRounding)}</strong>
              </div>
            )}

            {/* TVA calculée depuis totalAfterRounding */}
            {isPrivateTTC ? (
              <div className="jc-total-row jc-tva-row">
                <span className="jc-tva-label">TVA 8.1% incluse</span>
                <span className="jc-tva-incl">{formatMoney(tvaAmount)}</span>
              </div>
            ) : (
              <div className="jc-total-row jc-tva-row jc-tva-add">
                <span className="jc-tva-label">+ TVA 8.1%</span>
                <strong className="jc-tva-add-amt">{formatMoney(tvaAmount)}</strong>
              </div>
            )}

            <div className="jc-grand-total">
              <span>TOTAL {isPrivateTTC ? "TTC" : "HT + TVA"}</span>
              <strong>{formatMoney(finalTotal)}</strong>
            </div>

            <div className="jc-info-badge">💳 {paymentMode}</div>
            <div className="jc-info-badge">🚚 {deliveryMode} · Délai : {leadTime}</div>
          </div>
        </section>

        </div> {/* fin jc-wide-left */}

        {/* Colonne droite wide mode — recherche articles sticky */}
        {wideMode && (
          <div style={{ position: "sticky", top: 20, maxHeight: "calc(100vh - 100px)", overflowY: "auto" }}>
            <section className="jc-card">
              <div className="jc-section-title">Ajouter des articles</div>
              <div className="jc-tabs screenOnly">
                <button className={`jc-tab ${activeTab === "shopify" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("shopify")}>Catalogue Shopify</button>
                <button className={`jc-tab ${activeTab === "custom" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("custom")}>Article à la volée</button>
                <button className={`jc-tab ${activeTab === "liste" ? "jc-tab-active" : ""}`} onClick={() => setActiveTab("liste")}>🛒 Liste d'achat</button>
              </div>

              {activeTab === "shopify" && (
                <>
                  <div className="jc-shopify-search-bar">
                    <input className="jc-search-input" placeholder="🔍 SKU, titre ou variante…" value={search}
                      onChange={(e) => setSearch(e.target.value)} autoComplete="new-password" style={{ width: "100%" }} />
                    {search && <button className="jc-btn jc-btn-ghost jc-search-clear" onClick={() => { setSearch(""); setShopifyItems([]); }}>✕</button>}
                    <label className="jc-filter-stock-label">
                      <input type="checkbox" checked={filterInStock} onChange={(e) => setFilterInStock(e.target.checked)} />
                      <span>En stock uniquement</span>
                    </label>
                    <button type="button" className="jc-btn jc-btn-ghost" onClick={() => setPickerEtendu(true)} title="Ouvrir les resultats en plein ecran : produits / variantes, filtres et tri">
                      Vue étendue{shopifyItems.length ? ` (${shopifyItems.length})` : ""}
                    </button>
                  </div>
                  {!search.trim() && <div className="jc-shopify-hint">Tapez un SKU ou nom de produit…</div>}
                  {shopifyLoading && <div className="jc-shopify-loading"><div className="jc-spinner" /> Recherche…</div>}
                  {shopifyError && <div className="jc-shopify-error">⚠ {shopifyError}</div>}
                  {(() => {
                    const filtered = filterInStock ? shopifyItems.filter(i => i.stock !== null && i.stock > 0) : shopifyItems;
                    if (!shopifyLoading && search.trim() && filtered.length === 0 && !shopifyError)
                      return <div className="jc-shopify-hint">Aucun résultat pour « {search} »</div>;
                    return (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                        {filtered.map((item) => {
                          const isFlash = flashProductId === item.id;
                          return (
                            <div key={item.id} onClick={() => addShopifyItem(item)}
                              style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 10px", borderRadius: 12, cursor: "pointer", border: "1px solid var(--border)", background: "var(--card)", position: "relative" }}
                              className={isFlash ? "jc-product-flash" : ""}>
                              {isFlash && <div className="jc-product-flash-overlay">✓</div>}
                              {item.variantImage && <img src={item.variantImage} alt="" style={{ width: 52, height: 52, objectFit: "contain", borderRadius: 6, flexShrink: 0 }} />}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.4, wordBreak: "break-word", whiteSpace: "normal" }}>{item.variant}</div>
                                <div style={{ fontSize: 11, opacity: 0.6, marginTop: 2 }}>{item.sku}</div>
                                <div style={{ display: "flex", gap: 8, marginTop: 3 }}>
                                  <span style={{ display:"flex", alignItems:"center", gap:6 }}>
                                    {item.compareAtPrice && Number(item.compareAtPrice) > Number(item.price) && (
                                      <span style={{textDecoration:"line-through", color:"#9CA3AF", fontSize:11}}>CHF {item.compareAtPrice}</span>
                                    )}
                                    <span style={{ fontSize: 13, fontWeight: 700, color: item.compareAtPrice && Number(item.compareAtPrice) > Number(item.price) ? "#dc2626" : "inherit" }}>CHF {item.price}</span>
                                  </span>
                                  {(() => {
                                    const b = badgeStockPicker(item.stock, item.inventoryPolicy);
                                    return <span style={{ fontSize: 11, fontWeight: 600, color: b.couleur }}>{b.texte}</span>;
                                  })()}
                                </div>
                                {/* Le délai, là où le commercial décide. Même règle que la ligne. */}
                                {item.stock !== null && item.stock < 1 && item.inventoryPolicy === "CONTINUE"
                                  && item.delaiLivraison && item.delaiLivraison !== "Sur commande" && (
                                  <div style={{ fontSize: 10, opacity: 0.72, marginTop: 2 }}>{item.delaiLivraison}</div>
                                )}
                                {item.orderUnit && item.orderUnit > 1 ? (
                                  <div style={{ fontSize: 10, fontWeight: 600, color: "#3b82f6", marginTop: 2 }}>Vente par {item.orderUnit} pièces (même couleur)</div>
                                ) : null}
                              </div>
                              <button type="button" className="jc-reco-btn" title="✨ Va bien avec : articles connexes et accessoires proposés par Shopify"
                                onClick={(e) => { e.stopPropagation(); setVaBienAvec({ productId: item.productId, variantId: item.id, titre: item.variant }); }}>✨</button>
                              <button onClick={(e) => { e.stopPropagation(); addShopifyItem(item); }}
                                style={{ flexShrink: 0, background: "var(--accent)", color: "white", border: "none", borderRadius: 8, padding: "6px 12px", fontSize: 18, cursor: "pointer" }}>+</button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </>
              )}

              {activeTab === "liste" && (
                <ListeAchatImport onAjouter={(nouvelles) => { captureUndo(); setLines((c) => [...c, ...nouvelles]); }} />
              )}

              {activeTab === "custom" && (
                <div className="jc-grid jc-g2">
                  <div className="jc-field" style={{ gridColumn: "1/-1" }}>
                    <label>Désignation</label>
                    <input value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} placeholder="Ex: Table en teck 180cm" />
                  </div>
                  <div className="jc-field">
                    <label>SKU</label>
                    <input value={customSku} onChange={(e) => setCustomSku(e.target.value)} placeholder="REF-001" />
                  </div>
                  <div className="jc-field">
                    <label>Prix CHF</label>
                    <input type="number" min="0" step="0.05" value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} />
                  </div>
                  <div className="jc-field">
                    <label>Qté</label>
                    <input type="number" min="1" value={customQty} onChange={(e) => setCustomQty(String(Math.max(1, parseInt(e.target.value || "1", 10))))} />
                  </div>
                  <div className="jc-field">
                    <label>Stock</label>
                    <input className="no-spin" type="number" min="0" value={customStock} onChange={(e) => setCustomStock(e.target.value)} placeholder="—" />
                  </div>
                  <div style={{ gridColumn: "1/-1" }}>
                    {renderMentionsCustom()}
                  </div>
                  <div className="jc-field jc-align-end" style={{ gridColumn: "1/-1" }}>
                    <button className="jc-btn jc-btn-primary jc-btn-wide" onClick={addCustomLine}>+ Ajouter</button>
                  </div>
                </div>
              )}
            </section>
        </div>
        )} {/* fin colonne droite wideMode */}

        </div> {/* fin jc-wide-grid */}

        {/* ── IMAGES D'AMBIANCE ── */}
        <section className="jc-card">
          <div className="jc-section-title-row">
            <div className="jc-section-title">🖼 Images d'ambiance <span className="jc-label-hint" style={{textTransform:"none", letterSpacing:0}}>(page 2 de l'offre)</span></div>
            <label className="jc-btn jc-btn-ghost screenOnly" style={{cursor:"pointer"}}>
              + Ajouter une image
              <input
                type="file"
                accept="image/*"
                multiple
                style={{display:"none"}}
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  const newImgs = await Promise.all(files.map(async (f) => ({
                    id: `amb-${Date.now()}-${Math.random()}`,
                    dataUrl: await readFileAsDataUrl(f),
                    legende: "",
                  })));
                  setAmbianceImages((c) => [...c, ...newImgs]);
                  e.target.value = "";
                }}
              />
            </label>
          </div>

          {ambianceImages.length === 0 && (
            <label className="jc-ambiance-empty screenOnly" style={{cursor:"pointer"}}>
              <input type="file" accept="image/*" multiple style={{display:"none"}}
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  const newImgs = await Promise.all(files.map(async (f) => ({
                    id: `amb-${Date.now()}-${Math.random()}`,
                    dataUrl: await readFileAsDataUrl(f),
                    legende: "",
                  })));
                  setAmbianceImages((c) => [...c, ...newImgs]);
                  e.target.value = "";
                }}
              />
              📁 Aucune image — cliquez ici ou sur « + Ajouter une image » pour illustrer l'offre
            </label>
          )}

          <div className="jc-ambiance-grid">
            {ambianceImages.map((img) => (
              <div
                key={img.id}
                className={`jc-ambiance-tile${draggedAmbianceId === img.id ? " jc-ambiance-dragging" : ""}`}
                draggable
                onDragStart={() => setDraggedAmbianceId(img.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (!draggedAmbianceId || draggedAmbianceId === img.id) { setDraggedAmbianceId(null); return; }
                  setAmbianceImages((c) => {
                    const fi = c.findIndex((i) => i.id === draggedAmbianceId);
                    const ti = c.findIndex((i) => i.id === img.id);
                    if (fi < 0 || ti < 0) return c;
                    const clone = [...c];
                    const [moved] = clone.splice(fi, 1);
                    clone.splice(ti, 0, moved);
                    return clone;
                  });
                  setDraggedAmbianceId(null);
                }}
                onDragEnd={() => setDraggedAmbianceId(null)}
              >
                <div className="jc-ambiance-img-wrap">
                  <img src={img.dataUrl} alt={img.legende || "Ambiance"} />
                  <button
                    className="jc-ambiance-remove screenOnly"
                    onClick={() => setAmbianceImages((c) => c.filter((i) => i.id !== img.id))}
                    title="Supprimer"
                  >✕</button>
                  <div className="jc-ambiance-drag-hint screenOnly">⠿</div>
                </div>
                <input
                  className="jc-ambiance-legende"
                  placeholder="Légende (optionnel)…"
                  value={img.legende}
                  onChange={(e) => setAmbianceImages((c) => c.map((i) => i.id === img.id ? { ...i, legende: e.target.value.slice(0, 25) } : i))}
                />
              </div>
            ))}
          </div>
        </section>

        {/* ── PLANCHE COULEURS ET MATIÈRES (12.10.2026) — écran seulement ── */}
        <MoodboardReglages lines={lines} reglages={moodboard} onChange={setMoodboard} />

        {/* ── SIGNATURE print only ── */}
        <section className="jc-card printOnly jc-sign-block">
          <div className="jc-sign-grid">
            <div>
              <div className="jc-sign-label">Jardin-Confort — {commercial}</div>
              <div className="jc-sign-line"></div>
              <div className="jc-sign-sub">Signature &amp; tampon</div>
            </div>
            <div>
              <div className="jc-sign-label">Client — {nom} {prenom}</div>
              <div className="jc-sign-line"></div>
              <div className="jc-sign-sub">Signature &amp; date</div>
            </div>
          </div>
        </section>

      </div>{/* end sheet */}

      {/* Vue etendue du picker Shopify — panneau plein ecran, meme recherche que les pickers */}
      <ShopifyPickerEtendu
        open={pickerEtendu}
        onClose={() => setPickerEtendu(false)}
        search={search}
        onSearchChange={(v) => { setSearch(v); if (!v) setShopifyItems([]); }}
        items={shopifyItems}
        loading={shopifyLoading}
        error={shopifyError}
        onAdd={addShopifyItem}
        flashId={flashProductId}
        onReco={(item, titre) => setVaBienAvec({ productId: item.productId, variantId: item.id, titre: titre ?? item.variant })}
      />

      {/* « ✨ Va bien avec » — par-dessus le formulaire ou la vue etendue. L'ajout
          passe par addShopifyItem, comme tous les pickers. Ecran uniquement. */}
      {vaBienAvec && (
        <VaBienAvecOffre
          source={vaBienAvec}
          onClose={() => setVaBienAvec(null)}
          onAdd={addShopifyItem}
          flashId={flashProductId}
        />
      )}

      {/* ── Modal de transformation brouillon → offre ──
          Montée conditionnellement, alimentée par le state local du formulaire.
          La modal gère elle-même l'appel à l'API et la redirection vers /dashboard/[slug]. */}
      {showTransformModal && currentSlug && (
        <TransformerModal
          open={showTransformModal}
          onClose={() => setShowTransformModal(false)}
          draft={{
            slug: currentSlug,
            numero_affiche: offerNumber || "DRA-???",
            client_societe: societe || null,
            client_nom: nom || null,
            client_prenom: prenom || null,
            commercial: commercial || null,
            sous_total: subTotal,
            tva_montant: tvaAmount,
            total_ttc: finalTotal,
            remise_chf: discountValue,
            services_total: serviceTotal,
            arrondi: roundingValue,
            discountPercent: discountPercent,
            nb_articles: lines.filter(l => l.type !== "comment" && l.type !== "media").length,
          }}
        />
      )}

      <style jsx global>{`
        /* ─────────────────────────────────────────────────────────────
           Override ciblé pour la modal TransformerModal (Tailwind).
           Le bloc <style jsx global> ci-dessous applique :
           - des règles agressives sur input/select/textarea (width:100%,
             background, border, padding...)
           - un reset universel *, *::before, *::after { margin:0; padding:0 }
           Ces règles cassent le layout flex Tailwind de la modal — même
           quand elle est rendue via React Portal dans document.body, car
           le style jsx global est injecté dans head avec portée globale.
           Solution en 2 volets :
           1. Réinitialiser les inputs checkbox/radio à leur taille native.
           2. Préserver les espacements Tailwind sur les éléments internes
              de la modal (utilise revert-layer pour revenir au comportement
              par défaut du navigateur sans casser Tailwind).
        ───────────────────────────────────────────────────────────── */
        [role="dialog"][aria-modal="true"] input[type="checkbox"],
        [role="dialog"][aria-modal="true"] input[type="radio"] {
          width: auto !important;
          background: transparent !important;
          border: 0 !important;
          padding: 0 !important;
          border-radius: 0 !important;
        }
        /* Restaurer le comportement Tailwind à l'intérieur de la modal.
           On laisse Tailwind (utility classes) gérer les espacements,
           on ne fait que neutraliser les overrides globaux ci-dessous. */
        [role="dialog"][aria-modal="true"],
        [role="dialog"][aria-modal="true"] * {
          margin: revert-layer;
          padding: revert-layer;
        }
        /* Re-cascader les utilities Tailwind après le revert : sans ça,
           les classes p-3, p-4, gap-3, etc. seraient elles aussi revert.
           On cible les conteneurs typiques de la modal (div, label, button,
           h2, p, span) où Tailwind doit reprendre la main. */
        [role="dialog"][aria-modal="true"] [class*="p-"],
        [role="dialog"][aria-modal="true"] [class*="px-"],
        [role="dialog"][aria-modal="true"] [class*="py-"],
        [role="dialog"][aria-modal="true"] [class*="m-"],
        [role="dialog"][aria-modal="true"] [class*="mx-"],
        [role="dialog"][aria-modal="true"] [class*="my-"],
        [role="dialog"][aria-modal="true"] [class*="mt-"],
        [role="dialog"][aria-modal="true"] [class*="mb-"],
        [role="dialog"][aria-modal="true"] [class*="ml-"],
        [role="dialog"][aria-modal="true"] [class*="mr-"],
        [role="dialog"][aria-modal="true"] [class*="pt-"],
        [role="dialog"][aria-modal="true"] [class*="pb-"],
        [role="dialog"][aria-modal="true"] [class*="gap-"],
        [role="dialog"][aria-modal="true"] [class*="space-y-"],
        [role="dialog"][aria-modal="true"] [class*="space-x-"] {
          /* Tailwind utilities prennent le dessus naturellement, ce sélecteur
             garantit juste qu'elles ne sont pas écrasées par le * { margin:0 } */
          margin: revert-layer;
          padding: revert-layer;
        }

        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

        :root {
          --bg:          #1f2125;
          --card:        #2a2d31;
          --card-2:      #34383d;
          --border:      rgba(255,255,255,0.08);
          --border-2:    rgba(255,255,255,0.12);
          --text:        #f4f4f5;
          --text-muted:  #c8c8d0;
          --text-dim:    #71717a;
          --accent:      #3b82f6;
          --accent-h:    #2563eb;
          --ok:          #4ade80;
          --warn:        #f59e0b;
          --danger:      #f87171;
          --radius-sm:   8px;
          --radius:      12px;
          --radius-xl:   16px;
        }

        html, body {
          background: var(--bg);
          color: var(--text);
          font-family: var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          font-size: 14px;
          line-height: 1.5;
          -webkit-font-smoothing: antialiased;
          min-height: 100vh;
        }

        .jc-page {
          padding: 24px;
          background: var(--bg);
          min-height: 100vh;
          transition: background 0.25s, color 0.25s;
        }

        /* ── MODE CLAIR — couleurs Jotform Jardin-Confort ── */
        .light-mode {
          --bg:         #ccdeff;
          --card:       #e6e6e6;
          --card-2:     #d8d8d8;
          --border:     rgba(44,51,69,0.15);
          --border-2:   rgba(44,51,69,0.22);
          --text:       #2C3345;
          --text-muted: #4a5268;
          --text-dim:   #7a8099;
        }
        /* Forcer la couleur de TOUS les textes en mode clair */
        .light-mode,
        .light-mode .jc-card,
        .light-mode .jc-total-card,
        .light-mode .jc-total-row,
        .light-mode .jc-total-row span,
        .light-mode .jc-total-row strong,
        .light-mode .jc-grand-total,
        .light-mode .jc-grand-total span,
        .light-mode .jc-grand-total strong,
        .light-mode .jc-section-title,
        .light-mode .jc-check-label,
        .light-mode .jc-check-label span,
        .light-mode .jc-tva-label,
        .light-mode .jc-brand,
        .light-mode .jc-product-title,
        .light-mode .td-money,
        .light-mode .jc-price-tag { color: #2C3345; }
        .light-mode .jc-brand-sub,
        .light-mode .jc-product-sku,
        .light-mode .jc-product-variant,
        .light-mode .jc-tva-incl,
        .light-mode .jc-arrondi-hint,
        .light-mode .jc-drag-hint,
        .light-mode .jc-section-title { color: #4a5268; }
        .light-mode .jc-discount-amt { color: #16a34a; }
        .light-mode .jc-tva-add-amt  { color: #d97706; }
        .light-mode input, .light-mode select, .light-mode textarea {
          background: #ffffff !important;
          color: #2C3345 !important;
          border-color: rgba(44,51,69,0.2) !important;
        }
        .light-mode input:focus, .light-mode select:focus, .light-mode textarea:focus {
          border-color: var(--accent) !important;
        }
        .light-mode .jc-btn-ghost { background: #d0d0d0; color: #2C3345; border-color: rgba(44,51,69,0.2); }
        .light-mode .jc-btn-ghost:hover { background: #c0c0c0; }
        .light-mode .tr-even td { background: rgba(0,0,0,0.02); }
        .light-mode .tr-odd  td { background: rgba(0,0,0,0.04); }
        .light-mode .jc-table td,
        .light-mode .jc-table tr td:first-child,
        .light-mode .jc-table tr td:last-child { border-color: rgba(0,0,0,0.07); }
        .light-mode .jc-product-tile { background: #f9fafb; border-color: rgba(0,0,0,0.08); }
        .light-mode .jc-service-row  { background: rgba(0,0,0,0.025); border-color: rgba(0,0,0,0.08); }
        .light-mode .jc-total-row { border-color: rgba(0,0,0,0.07); }
        .light-mode .jc-info-badge { background: #f3f4f6; border-color: rgba(0,0,0,0.1); color: #6b7280; }
        .light-mode .jc-cell-input { background: rgba(0,0,0,0.04) !important; color: #111827 !important; }
        .light-mode .jc-line-img { background: #f3f4f6; border-color: rgba(0,0,0,0.12); }
        .light-mode .jc-badge { background: #e5e7eb; color: #6b7280; }
        .light-mode .jc-add-btn { background: rgba(59,130,246,0.08); color: #2563eb; }
        .light-mode .jc-trash-btn { background: rgba(239,68,68,0.08); color: #dc2626; }
        .light-mode .jc-tabs { border-color: rgba(0,0,0,0.1); }
        .light-mode .jc-tab { color: #6b7280; }
        .light-mode .jc-tab:hover { color: #111827; }
        .light-mode .jc-status-chip { color: #6b7280; border-color: rgba(0,0,0,0.12); }
        .light-mode .jc-validation-row { border-color: rgba(0,0,0,0.08); }
        .light-mode .td-num { color: #9ca3af; }

        /* ── TOP BAR ── */
        .jc-topbar {
          display: flex; align-items: center; justify-content: space-between;
          gap: 16px; flex-wrap: wrap; margin-bottom: 24px;
        }
        .jc-topbar-left { display: flex; align-items: center; gap: 14px; }

        /* Logo avec coins arrondis identique au dashboard */
        .jc-logo-wrap {
          width: 48px; height: 48px;
          border-radius: 12px;
          overflow: hidden;
          background: var(--card-2);
          border: 1px solid var(--border-2);
          flex-shrink: 0;
          display: flex; align-items: center; justify-content: center;
        }
        .jc-logo-img { width: 100%; height: 100%; object-fit: cover; display: block; }

        .jc-eyebrow { font-size: 11px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.08em; }
        h1.jc-title { font-size: 22px; font-weight: 700; color: var(--text); }
        .jc-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
        .jc-warn-inline { font-size: 13px; color: var(--warn); }

        /* ── BUTTONS — style dashboard ── */
        .jc-btn {
          display: inline-flex; align-items: center; gap: 6px;
          border: 1px solid var(--border-2);
          border-radius: var(--radius-xl);
          padding: 8px 14px;
          font-size: 13px; font-weight: 600;
          cursor: pointer; transition: all 0.15s; white-space: nowrap;
        }
        .jc-btn-ghost { background: var(--card-2); color: var(--text); }
        .jc-btn-ghost:hover { background: #3d4147; }
        .jc-btn-ghost:disabled { opacity: 0.4; cursor: not-allowed; }
        .jc-btn-primary { background: var(--accent); color: white; border-color: var(--accent); border-radius: var(--radius-xl); }
        .jc-btn-primary:hover { background: var(--accent-h); }
        .jc-btn-save-cloud {
          background: linear-gradient(135deg, #10b981, #059669);
          color: white; border-color: #059669;
          border-radius: var(--radius-xl);
        }
        .jc-btn-save-cloud:hover { background: linear-gradient(135deg, #059669, #047857); }
        .jc-btn-save-cloud:disabled { opacity: 0.6; cursor: not-allowed; }

        /* ── Pastille de statut auto-save brouillon ── */
        .jc-save-pastille {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          display: inline-block;
          margin: 0 2px 0 6px;
          box-shadow: 0 0 0 2px rgba(255,255,255,0.05);
          transition: background 0.2s ease;
          flex-shrink: 0;
        }

        /* ── BANNIÈRE URL PUBLIQUE ── */
        .jc-url-banner {
          background: rgba(16,185,129,0.12);
          border: 1px solid rgba(16,185,129,0.3);
          border-radius: var(--radius);
          padding: 10px 16px;
          margin: 0 0 12px 0;
          display: flex; align-items: center; flex-wrap: wrap; gap: 10px;
        }
        .jc-url-banner-error { background: rgba(248,113,113,0.1); border-color: rgba(248,113,113,0.3); }
        .jc-url-banner-content { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: 1; }
        .jc-url-banner-label { font-size: 13px; font-weight: 600; color: #10b981; white-space: nowrap; }
        .jc-url-banner-link { font-size: 13px; color: var(--accent); text-decoration: underline; word-break: break-all; }
        .jc-url-copy-btn { background: rgba(59,130,246,0.1); color: var(--accent); border: 1px solid rgba(59,130,246,0.2); border-radius: var(--radius-sm); padding: 4px 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
        .jc-url-copy-btn:hover { background: rgba(59,130,246,0.2); }
        .jc-url-close-btn { background: transparent; border: 0; color: var(--text-muted); cursor: pointer; font-size: 14px; padding: 2px 6px; }
        .jc-url-error { font-size: 12px; color: var(--danger); width: 100%; }
        .jc-btn-danger { background: rgba(248,113,113,0.15); color: var(--danger); border-color: rgba(248,113,113,0.3); }
        .jc-btn-wide { width: 100%; justify-content: center; }

        /* ── SHEET ── */
        .jc-sheet { display: flex; flex-direction: column; gap: 16px; max-width: 1600px; margin: 0 auto; }

        /* ── CARDS ── */
        .jc-card {
          background: var(--card);
          border: 1px solid var(--border);
          border-radius: var(--radius-xl);
          padding: 20px 24px;
        }

        /* ── HEADER CARD ── */
        .jc-header-card { display: grid; grid-template-columns: 1.3fr 1fr; gap: 24px; }
        .jc-header-left, .jc-header-right { display: flex; flex-direction: column; gap: 16px; }
        .jc-brand { font-size: 24px; font-weight: 900; letter-spacing: 0.02em; color: var(--text); font-family: 'Arial Black', 'Arial Bold', Arial, sans-serif; }
        .jc-brand-sub { font-size: 12px; color: var(--text-muted); margin-top: 2px; }
        .jc-doc-meta { display: grid; grid-template-columns: 160px 150px 1fr 1fr; gap: 10px; }
        .jc-field-grow { flex: 1; }

        /* ── STATUS CHIPS ── */
        .jc-status-row { display: flex; gap: 6px; flex-wrap: wrap; }
        .jc-status-chip {
          border: 1px solid var(--border-2); background: transparent; color: var(--text-muted);
          border-radius: 20px; padding: 5px 12px; font-size: 12px; font-weight: 600;
          cursor: pointer; transition: all 0.15s;
        }
        .jc-status-chip:hover { color: var(--text); }
        .jc-status-chip.active { font-weight: 700; }

        /* ── SECTION TITLES ── */
        .jc-section-title {
          font-size: 12px; font-weight: 700; color: var(--text-muted);
          text-transform: uppercase; letter-spacing: 0.07em; margin-bottom: 14px;
        }
        .jc-section-title-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
        .jc-badge {
          font-size: 12px; color: var(--text-muted);
          background: var(--card-2); border: 1px solid var(--border);
          border-radius: 20px; padding: 2px 10px;
        }
        .mt12 { margin-top: 12px; }
        .mt20 { margin-top: 20px; }

        /* ── GRIDS ── */
        .jc-grid { display: grid; gap: 10px; }
        .jc-g1 { grid-template-columns: 1fr; }
        .jc-g2 { grid-template-columns: 1fr 1fr; }
        .jc-g3 { grid-template-columns: 1fr 1fr 1fr; }
        .jc-g-addr { grid-template-columns: 1.8fr 0.5fr 0.5fr 1fr; }
        .jc-g-custom { grid-template-columns: 120px 2fr 120px 70px 80px 1fr 150px; align-items: end; }
        .jc-totals-grid { grid-template-columns: 1.3fr 0.7fr; align-items: start; }

        /* ── WIDE MODE ── */
        .jc-wide-grid { display: grid; grid-template-columns: 1fr 400px; gap: 20px; align-items: start; }
        .jc-wide-left { display: flex; flex-direction: column; gap: 20px; min-width: 0; }

        /* ── FIELDS ── */
        .jc-field { display: flex; flex-direction: column; gap: 5px; }
        .jc-field label {
          font-size: 11px; font-weight: 600; color: var(--text-muted);
          text-transform: uppercase; letter-spacing: 0.06em;
        }
        input, select, textarea, button { font: inherit; }
        input, select, textarea {
          width: 100%; background: var(--card-2);
          border: 1px solid var(--border-2);
          border-radius: var(--radius);
          color: var(--text); padding: 9px 12px;
          outline: none;
          -webkit-tap-highlight-color: transparent;
          transition: border-color 0.15s, box-shadow 0.15s;
        }
        /* Placeholder plus visible mais clairement pas une vraie valeur */
        input::placeholder, textarea::placeholder {
          color: var(--text-dim);
          opacity: 0.55;
          font-style: italic;
        }
        /* Empêcher le flash blanc des selects sur Chrome/Edge */
        select { color-scheme: dark; }
        .light-mode select { color-scheme: light; }
        .light-mode input::placeholder, .light-mode textarea::placeholder {
          color: #6b7280;
          opacity: 0.75;
        }
        input:focus, select:focus, textarea:focus {
          border-color: var(--accent);
          box-shadow: 0 0 0 3px rgba(59,130,246,0.15);
        }
        input[readonly] { opacity: 0.55; cursor: default; }
        textarea { resize: vertical; }
        .no-spin::-webkit-outer-spin-button,
        .no-spin::-webkit-inner-spin-button { -webkit-appearance: none; }
        .no-spin { -moz-appearance: textfield; }
        .jc-error { border-color: rgba(248,113,113,0.8) !important; box-shadow: 0 0 0 3px rgba(248,113,113,0.12) !important; }

        /* ── VALIDATION ── */
        .jc-validation-row {
          display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px;
          margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border);
        }
        .jc-ok   { font-size: 13px; font-weight: 600; color: var(--ok); }
        .jc-warn { font-size: 13px; font-weight: 600; color: var(--warn); }
        .jc-muted-sm { font-size: 12px; color: var(--text-muted); }

        /* ── TABS ── */
        .jc-tabs { display: flex; border-bottom: 1px solid var(--border); margin-bottom: 18px; }
        .jc-tab {
          background: transparent; border: 0;
          border-bottom: 2px solid transparent; color: var(--text-muted);
          padding: 8px 18px; font-size: 13px; font-weight: 600;
          cursor: pointer; margin-bottom: -1px; transition: all 0.15s;
        }
        .jc-tab:hover { color: var(--text); }
        .jc-tab-active { color: var(--accent) !important; border-bottom-color: var(--accent) !important; }

        /* ── SEARCH ── */
        .jc-search-input { width: 100%; font-size: 14px; padding: 11px 14px; margin-bottom: 16px; border-radius: var(--radius); }

        /* ── PRODUCT GRID — images carrées ── */
        .jc-product-grid { display: grid; gap: 12px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .jc-product-tile {
          display: flex; flex-direction: column; gap: 10px;
          background: var(--card-2); border: 1px solid var(--border);
          border-radius: var(--radius); padding: 10px; transition: border-color 0.15s;
        }
        .jc-product-tile:hover { border-color: var(--border-2); }
        .jc-product-img-wrap {
          width: 100%; aspect-ratio: 1/1;
          border-radius: var(--radius-sm); overflow: hidden;
          background: var(--card); border: 1px solid var(--border); flex-shrink: 0;
        }
        .jc-product-img-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .jc-product-body { display: flex; flex-direction: column; gap: 4px; flex: 1; }
        .jc-product-sku { font-size: 10px; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.07em; }
        .jc-product-title { font-size: 13px; font-weight: 700; line-height: 1.3; }
        .jc-product-variant { font-size: 12px; color: var(--text-muted); }
        .jc-product-footer { display: flex; justify-content: space-between; align-items: center; margin-top: auto; padding-top: 6px; }
        .jc-price-tag { font-weight: 800; font-size: 14px; }
        .jc-stock-ok  { font-size: 11px; font-weight: 600; color: var(--ok); }
        .jc-stock-low { font-size: 11px; font-weight: 600; color: var(--warn); }
        .jc-add-btn {
          width: 100%;
          background: rgba(59,130,246,0.1); color: var(--accent);
          border: 1px solid rgba(59,130,246,0.2);
          border-radius: var(--radius-sm);
          padding: 8px; font-size: 13px; font-weight: 700;
          cursor: pointer; transition: all 0.15s;
        }
        .jc-add-btn:hover { background: rgba(59,130,246,0.2); }
        .jc-empty-search { color: var(--text-muted); padding: 24px; text-align: center; grid-column: 1/-1; font-style: italic; }
        .jc-custom-preview { display: flex; align-items: center; gap: 12px; margin-top: 14px; }
        .jc-custom-preview img { width: 90px; height: 90px; object-fit: cover; border-radius: var(--radius-sm); border: 1px solid var(--border); }
        .jc-align-end { justify-content: flex-end; }

        /* ── TABLE ── */
        .jc-drag-hint { font-size: 12px; color: var(--text-dim); margin-bottom: 10px; }
        .jc-table-wrap { overflow-x: auto; }
        .jc-table { width: 100%; border-collapse: separate; border-spacing: 0 5px; min-width: 900px; table-layout: fixed; }
        .jc-table thead th {
          text-align: left; font-size: 11px; font-weight: 700; color: var(--text-muted);
          text-transform: uppercase; letter-spacing: 0.06em; padding: 0 8px 8px;
        }
        .jc-table td {
          padding: 8px; vertical-align: middle;
          border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
        }
        .jc-table tr td:first-child { border-left: 1px solid var(--border); border-top-left-radius: var(--radius-sm); border-bottom-left-radius: var(--radius-sm); }
        .jc-table tr td:last-child  { border-right: 1px solid var(--border); border-top-right-radius: var(--radius-sm); border-bottom-right-radius: var(--radius-sm); }
        .jc-table tbody tr { cursor: grab; }
        .tr-even td { background: rgba(255,255,255,0.02); }
        .tr-odd  td { background: rgba(255,255,255,0.04); }
        /* Ligne en cours de drag : très visible en bleu */
        .tr-dragging td {
          background: rgba(59,130,246,0.25) !important;
          border-color: rgba(59,130,246,0.6) !important;
          opacity: 1 !important;
          box-shadow: inset 0 0 0 2px rgba(59,130,246,0.5);
        }
        .tr-added td { animation: rowAdded 1.2s ease; }
        @keyframes rowAdded {
          0%   { box-shadow: inset 0 0 0 9999px rgba(59,130,246,0.2); }
          100% { box-shadow: inset 0 0 0 9999px rgba(59,130,246,0); }
        }
        .td-num   { color: var(--text-dim); font-size: 12px; text-align: center; font-weight: 700; }

        /* ── Flèches de déplacement de ligne (colonne « # ») ── */
        .jc-num-cell  { display: flex; flex-direction: column; align-items: center; gap: 3px; }
        .jc-move-btns { display: flex; gap: 2px; }
        .jc-move-btn {
          width: 18px; height: 16px;
          display: inline-flex; align-items: center; justify-content: center;
          padding: 0; line-height: 1;
          background: transparent; color: var(--text-dim);
          border: 1px solid var(--border-2); border-radius: 3px;
          font-size: 8px; cursor: pointer; transition: all 0.15s;
        }
        .jc-move-btn:hover:not(:disabled) {
          background: rgba(96,165,250,0.22); color: #60a5fa;
          border-color: rgba(96,165,250,0.35);
        }
        .jc-move-btn:disabled { opacity: 0.25; cursor: default; }
        .light-mode .jc-move-btn:hover:not(:disabled) {
          background: rgba(37,99,235,0.12); color: #2563eb;
          border-color: rgba(37,99,235,0.3);
        }
        .td-money { text-align: right; font-weight: 700; font-size: 13px; white-space: nowrap; }
        .jc-line-img {
          width: 58px; height: 58px; border-radius: var(--radius-sm);
          border: 1px dashed var(--border-2); overflow: hidden;
          display: flex; align-items: center; justify-content: center;
          background: var(--card-2); color: var(--text-dim);
        }
        .jc-line-img img { width: 100%; height: 100%; object-fit: cover; }
        .jc-img-file-input { font-size: 11px; padding: 4px; margin-top: 4px; max-width: 140px; }
        .jc-qty-input { width: 56px; text-align: center; }
        .jc-qty-wrap { display: flex; align-items: center; gap: 3px; }
        .jc-qty-btns { display: flex; flex-direction: column; gap: 2px; }
        .jc-line-3d {
          display: inline-block; margin-top: 4px; padding: 0 5px; border-radius: 4px;
          background: rgba(16,185,129,.18); color: #34d399;
          font-size: 10px; font-weight: 700; line-height: 16px;
        }
        .light-mode .jc-line-3d { color: #047857; background: rgba(16,185,129,.16); }
        .jc-cell-input { border-radius: 6px; padding: 8px; background: rgba(255,255,255,0.03); }
        .jc-table tbody td { vertical-align: top; padding-top: 10px; }
        .jc-title-input { width: 100%; resize: none; overflow: hidden; min-height: 32px; line-height: 1.4; padding-top: 6px; padding-bottom: 6px; }
        .jc-price-input { width: 90px; text-align: right; }
        .jc-empty-row { text-align: center; color: var(--text-dim); padding: 24px; font-style: italic; }

        /* ── SERVICES ── */
        .jc-service-list { display: flex; flex-direction: column; gap: 10px; }
        .jc-service-row {
          display: grid; grid-template-columns: 1fr auto;
          gap: 12px; align-items: center;
          padding: 10px 14px;
          border-radius: var(--radius-sm);
          background: rgba(255,255,255,0.02);
          border: 1px solid var(--border);
          transition: border-color 0.15s, background 0.15s;
          cursor: pointer;
        }
        .jc-service-row:hover { background: rgba(59,130,246,0.05); border-color: rgba(59,130,246,0.25); }
        .jc-service-row:has(input[type="checkbox"]:checked) {
          border-color: rgba(59,130,246,0.35);
          background: rgba(59,130,246,0.05);
        }
        .jc-service-price-wrap { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
        .jc-service-price { width: 80px; text-align: right; }
        .jc-service-free { font-size: 12px; color: var(--text-dim); font-style: italic; }
        .jc-check-label { display: flex; align-items: center; gap: 10px; cursor: pointer; font-size: 13px; }
        .jc-check-label-full { width: 100%; padding: 2px 0; }
        .jc-check-label input { width: 15px; height: 15px; flex-shrink: 0; cursor: pointer; }

        /* ── TOTALS ── */
        .jc-total-card { position: sticky; top: 12px; }
        .jc-client-badge {
          display: block; font-size: 12px; font-weight: 700;
          padding: 8px 12px; border-radius: var(--radius-sm);
          border: 1px solid; margin-bottom: 14px;
        }
        .jc-total-row {
          display: flex; justify-content: space-between; align-items: center;
          gap: 10px; padding: 8px 0;
          border-bottom: 1px solid var(--border); font-size: 13px;
        }
        .jc-discount-input { width: 100px; text-align: right; }
        .jc-discount-amt { color: var(--ok); }
        .jc-arrondi-hint { font-size: 10px; color: var(--text-dim); margin-top: 2px; }
        .jc-tva-row { padding: 8px 6px; border-radius: 4px; background: rgba(255,255,255,0.02); }
        .jc-tva-label { font-size: 12px; font-weight: 700; }
        .jc-tva-incl { font-size: 12px; color: var(--text-muted); font-style: italic; }
        .jc-tva-add-amt { color: var(--warn); }
        .jc-grand-total {
          display: flex; justify-content: space-between; align-items: center;
          padding: 14px 0 8px; font-size: 20px; font-weight: 900; color: var(--text);
        }
        .jc-info-badge {
          margin-top: 8px; padding: 8px 12px;
          border-radius: var(--radius-sm);
          background: var(--card-2); border: 1px solid var(--border);
          font-size: 12px; color: var(--text-muted);
        }

        /* ── TRASH ── */
        .jc-trash-btn {
          width: 34px; height: 34px;
          display: inline-flex; align-items: center; justify-content: center;
          background: rgba(248,113,113,0.1); color: var(--danger);
          border: 1px solid rgba(248,113,113,0.2);
          border-radius: var(--radius-sm); font-size: 14px; cursor: pointer; transition: all 0.15s;
        }
        .jc-trash-btn:hover { background: rgba(248,113,113,0.2); }

        /* ── SIGNATURE ── */
        .jc-sign-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 48px; }
        .jc-sign-label { font-size: 13px; font-weight: 600; color: #374151; margin-bottom: 44px; }
        .jc-sign-line { border-bottom: 1.5px solid #9ca3af; margin-bottom: 6px; }
        .jc-sign-sub { font-size: 11px; color: #9ca3af; }
        .jc-cgs { margin-top: 18px; padding-top: 14px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #6b7280; line-height: 1.6; }

        /* ── NOTES INTERNES ── */
        .jc-label-hint { font-size: 10px; color: var(--text-dim); font-weight: 400; text-transform: none; letter-spacing: 0; margin-left: 4px; }
        .jc-internal-badge {
          display: inline-block;
          font-size: 10px; font-weight: 700;
          background: rgba(245,158,11,0.15);
          color: #f59e0b;
          border: 1px solid rgba(245,158,11,0.3);
          border-radius: 4px;
          padding: 1px 6px;
          margin-right: 6px;
        }
        .jc-internal-textarea {
          border-color: rgba(245,158,11,0.25) !important;
          background: rgba(245,158,11,0.04) !important;
        }
        .jc-internal-textarea:focus {
          border-color: rgba(245,158,11,0.6) !important;
          box-shadow: 0 0 0 3px rgba(245,158,11,0.1) !important;
        }

        /* ── IMAGES D'AMBIANCE ── */
        .jc-ambiance-empty {
          display: block;
          color: var(--text-dim); font-style: italic; font-size: 13px;
          padding: 28px; text-align: center;
          border: 2px dashed var(--border-2);
          border-radius: var(--radius);
          transition: border-color 0.15s, background 0.15s;
          width: 100%;
        }
        .jc-ambiance-empty:hover {
          border-color: var(--accent);
          background: rgba(59,130,246,0.04);
          color: var(--accent);
        }
        .jc-ambiance-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 16px;
          margin-top: 14px;
        }
        .jc-ambiance-tile {
          display: flex; flex-direction: column; gap: 8px;
        }
        .jc-ambiance-img-wrap {
          position: relative;
          width: 100%;
          aspect-ratio: 4/3;
          border-radius: var(--radius);
          overflow: hidden;
          border: 1px solid var(--border-2);
          background: var(--card-2);
        }
        .jc-ambiance-img-wrap img {
          width: 100%; height: 100%;
          object-fit: cover; display: block;
        }
        .jc-ambiance-remove {
          position: absolute; top: 8px; right: 8px;
          width: 28px; height: 28px;
          display: flex; align-items: center; justify-content: center;
          background: rgba(0,0,0,0.6); color: white;
          border: 0; border-radius: 50%;
          font-size: 13px; cursor: pointer;
          transition: background 0.15s;
        }
        .jc-ambiance-remove:hover { background: rgba(239,68,68,0.85); }
        .jc-ambiance-legende {
          font-size: 12px !important;
          padding: 7px 10px !important;
          border-radius: var(--radius-sm) !important;
          text-align: center;
        }

        /* ── MOTEUR SHOPIFY ── */
        .jc-shopify-search-bar { display: flex; gap: 8px; margin-bottom: 14px; align-items: center; flex-wrap: wrap; }
        .jc-search-clear { padding: 8px 12px !important; flex-shrink: 0; }
        .jc-filter-stock-label {
          display: flex; align-items: center; gap: 7px;
          font-size: 13px; font-weight: 600; color: var(--text-muted);
          cursor: pointer; white-space: nowrap;
          padding: 8px 12px;
          border: 1px solid var(--border-2);
          border-radius: var(--radius-xl);
          background: var(--card-2);
          transition: all 0.15s;
        }
        .jc-filter-stock-label:has(input:checked) {
          border-color: var(--ok);
          color: var(--ok);
          background: rgba(74,222,128,0.08);
        }
        .jc-filter-stock-label input { width: 14px; height: 14px; }
        .jc-shopify-hint { color: var(--text-dim); font-style: italic; font-size: 13px; padding: 16px 0; }
        .jc-shopify-loading {
          display: flex; align-items: center; gap: 10px;
          color: var(--text-muted); font-size: 13px; padding: 12px 0;
        }
        .jc-spinner {
          width: 16px; height: 16px;
          border: 2px solid var(--border-2);
          border-top-color: var(--accent);
          border-radius: 50%;
          animation: spin 0.7s linear infinite;
          flex-shrink: 0;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        .jc-shopify-error {
          padding: 10px 14px; border-radius: var(--radius-sm);
          background: rgba(248,113,113,0.1);
          border: 1px solid rgba(248,113,113,0.25);
          color: var(--danger); font-size: 13px; margin-bottom: 12px;
        }

        /* Grille résultats responsive : 4 cols grand écran, 2 medium, 1 petit */
        .jc-shopify-grid {
          display: grid;
          gap: 12px;
          grid-template-columns: repeat(4, minmax(0, 1fr));
        }
        @media (max-width: 1400px) { .jc-shopify-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        @media (max-width: 700px)  { .jc-shopify-grid { grid-template-columns: 1fr; } }

        .jc-shopify-tile {
          display: flex;
          flex-direction: column;
          gap: 10px;
          background: var(--card-2);
          border: 1px solid var(--border);
          border-radius: var(--radius);
          padding: 12px;
          transition: border-color 0.15s, box-shadow 0.2s;
        }
        .jc-shopify-tile:hover { border-color: var(--border-2); }
        .jc-product-flash { border-color: #4ade80 !important; box-shadow: 0 0 0 2px rgba(74,222,128,0.3) !important; }

        /* 4 images carrées */
        .jc-shopify-imgs {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          gap: 5px;
        }
        .jc-shopify-img-link { display: block; }
        .jc-shopify-img-box {
          position: relative;
          width: 100%;
          aspect-ratio: 1/1;
          border-radius: var(--radius-sm);
          overflow: hidden;
          border: 1px solid var(--border);
          background: var(--card);
        }
        .jc-shopify-img-box img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .jc-shopify-img-empty { opacity: 0.25; }

        /* Infos */
        .jc-shopify-meta { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1; }
        .jc-shopify-variant { font-size: 13px; font-weight: 700; line-height: 1.3; margin-bottom: 4px; }
        .jc-shopify-row { display: grid; grid-template-columns: 48px 1fr; gap: 8px; font-size: 12px; align-items: center; }
        .jc-shopify-label { color: var(--text-muted); font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; }
        .jc-shopify-val { color: var(--text); }
        .jc-shopify-price { font-weight: 800; font-size: 14px; }
        .jc-shopify-stock-link { color: var(--accent); font-size: 12px; font-weight: 700; text-decoration: underline; }
        .jc-shopify-open-link { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
        .jc-shopify-open-link:hover { color: var(--accent); }
        .jc-shopify-delai {
          margin-top: 4px;
          font-size: 11px; font-weight: 700;
          color: #f59e0b;
          background: rgba(245,158,11,0.1);
          border: 1px solid rgba(245,158,11,0.25);
          border-radius: 4px;
          padding: 3px 6px;
        }
        .jc-shopify-orderunit {
          margin-top: 4px;
          font-size: 11px; font-weight: 700;
          color: #3b82f6;
          background: rgba(59,130,246,0.10);
          border: 1px solid rgba(59,130,246,0.25);
          border-radius: 4px;
          padding: 3px 6px;
        }

        /* Adresse livraison */
        .jc-livr-toggle { padding: 10px 14px; border-radius: var(--radius-sm); border: 1px solid var(--border); background: rgba(255,255,255,0.02); }
        .jc-livr-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }

        /* ── AUTOCOMPLÉTION ADRESSE ── */
        .jc-addr-dropdown {
          position: absolute; top: 100%; left: 0; right: 0; z-index: 50;
          background: var(--card); border: 1px solid var(--border-2);
          border-radius: var(--radius-sm); box-shadow: 0 8px 24px rgba(0,0,0,0.3);
          max-height: 220px; overflow-y: auto; margin-top: 2px;
        }
        .jc-addr-item {
          padding: 9px 12px; font-size: 13px; cursor: pointer;
          border-bottom: 1px solid var(--border);
          transition: background 0.1s;
        }
        .jc-addr-item:last-child { border-bottom: 0; }
        .jc-addr-item:hover { background: rgba(59,130,246,0.1); color: var(--accent); }

        /* ── SERVICE VIERGE ── */
        .jc-svc-modes { display: inline-flex; gap: 4px; margin-right: 4px; }
        .jc-svc-mode {
          border: 1px solid var(--border-2); background: transparent; color: var(--text-dim);
          border-radius: 999px; padding: 2px 9px; font-size: 11px; font-weight: 700; cursor: pointer;
        }
        .jc-svc-mode:hover { color: var(--text); border-color: var(--accent); }
        .jc-svc-mode-on { background: #2C7E3F; border-color: #2C7E3F; color: #fff; }
        .jc-svc-mode:disabled { opacity: 0.45; cursor: not-allowed; }
        /* Mentions Expo / Soldes (10.10.2026) */
        .jc-mention-btns { margin-top: 4px; }
        .jc-mention-custom { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
        .jc-mention-apercu { font-size: 12px; color: var(--text-muted); font-style: italic; }
        .jc-service-custom-row { border-style: dashed !important; cursor: default; align-items: start; }
        .jc-service-custom-main { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
        .jc-service-custom-check { width: 15px !important; height: 15px; flex-shrink: 0; margin-top: 7px !important; cursor: pointer; }
        .jc-service-custom-row .jc-service-price-wrap { padding-top: 2px; }
        .jc-service-custom-warn { grid-column: 1 / -1; font-size: 12px; font-weight: 600; color: #f59e0b; }
        .jc-service-custom-label {
          resize: vertical !important; overflow: hidden; min-height: 30px; line-height: 1.4;
          white-space: pre-wrap; word-break: break-word; cursor: text;
          width: 100% !important;
          background: transparent !important;
          border: 0 !important;
          border-bottom: 1px solid var(--border-2) !important;
          border-radius: 0 !important;
          padding: 4px 0 !important;
          font-size: 13px;
          color: var(--text);
          outline: none !important;
          box-shadow: none !important;
        }
        .jc-service-custom-label:focus { border-color: var(--accent) !important; }
        .jc-service-custom-suppr {
          border: 1px solid var(--border-2); background: transparent; color: var(--text-dim);
          border-radius: 999px; width: 26px; height: 26px; flex-shrink: 0;
          font-size: 16px; line-height: 1; cursor: pointer; margin-left: 4px;
        }
        .jc-service-custom-suppr:hover { color: var(--danger); border-color: var(--danger); }
        .jc-service-custom-add {
          align-self: flex-start; border: 1px dashed var(--border-2); background: transparent;
          color: var(--text-dim); border-radius: 10px; padding: 8px 14px;
          font-size: 13px; font-weight: 600; cursor: pointer;
        }
        .jc-service-custom-add:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
        .jc-service-custom-add:disabled { opacity: 0.45; cursor: not-allowed; }
        .jc-stock-zero { color: var(--danger); font-weight: 700; font-size: 12px; }
        .jc-stock-cmd { color: #f59e0b; font-weight: 700; font-size: 12px; }
        /* .td-stock impose white-space:nowrap (déclarée DEUX fois, l. ~3906 puis
           ~3998 — c'est la seconde qui gagne). Sans ce normal, « 2–3 semaines »
           ne peut pas passer à la ligne et déborde sur la colonne Total. On
           annule ici plutôt que sur la cellule, dont le nowrap protège
           « 2 pces » et « Sur commande » d'être coupés en deux. */
        .jc-line-delai {
          color: var(--text-muted); font-size: 10px; line-height: 1.25;
          margin-top: 3px; white-space: normal; word-break: normal;
        }
        .jc-line-orderunit {
          color: var(--text-muted); font-size: 10px; line-height: 1.3;
          margin-top: 3px; white-space: normal; font-style: italic;
        }
        .jc-qty-orderunit {
          color: var(--text-muted); font-size: 9px; text-align: center;
          margin-top: 2px; white-space: nowrap;
        }
        .jc-critical-wrap { margin-top: 6px; display: flex; flex-direction: column; gap: 4px; }
        .jc-critical-badge {
          display: inline-flex; align-items: center; gap: 4px;
          font-size: 10px; font-weight: 700;
          color: #dc2626; background: rgba(220,38,38,0.10);
          border: 1px solid rgba(220,38,38,0.40); border-radius: 8px;
          padding: 3px 7px; line-height: 1.25; box-sizing: border-box;
          white-space: normal; max-width: 100%;
        }
        .jc-critical-confirm {
          display: flex; align-items: center; gap: 5px;
          font-size: 10.5px; color: #dc2626; cursor: pointer; user-select: none;
        }
        .jc-critical-confirm input { cursor: pointer; }

        /* Colonne stock dans le tableau */
        .td-stock { text-align: center; vertical-align: middle; }
        .jc-stock-input { width: 70px; text-align: center; }

        /* ── ÉDITEUR REMARQUES — forcer LTR absolu ── */
        .jc-editor-content {
          min-height: 90px;
          padding: 10px 12px;
          background: var(--card-2);
          color: var(--text);
          font-size: 14px;
          line-height: 1.6;
          outline: none;
          direction: ltr !important;
          text-align: left !important;
          unicode-bidi: embed !important;
          writing-mode: horizontal-tb !important;
        }
        .jc-editor-content:empty::before {
          content: "Notes pour le client, conditions spéciales…";
          color: var(--text-muted);
          opacity: 0.6;
          font-style: italic;
          pointer-events: none;
        }
        .jc-remarks-print { font-size: 13px; line-height: 1.6; padding: 8px 0; color: #111; }
        .light-mode .jc-editor-content { color: #111827; }
        .light-mode .jc-editor-toolbar { background: #e8eaed; border-color: rgba(0,0,0,0.1); }
        .light-mode .jc-editor-btn { color: #52576b; }
        .light-mode .jc-editor-btn:hover { background: rgba(0,0,0,0.08); color: #111827; }

        /* ── LIGNE COMMENTAIRE ── */
        .tr-comment td {
          background: rgba(96,165,250,0.06) !important;
          border-color: rgba(96,165,250,0.15) !important;
        }
        .td-comment-cell { padding: 8px 10px; }

        /* ── LIGNE MEDIA (logo / image) ── */
        .tr-media td {
          background: rgba(168,85,247,0.05) !important;
          border-color: rgba(168,85,247,0.18) !important;
        }
        .td-media-cell { padding: 6px 8px; }
        .light-mode .tr-media td {
          background: rgba(168,85,247,0.06) !important;
          border-color: rgba(168,85,247,0.22) !important;
        }
        .jc-comment-input {
          display: block;
          width: 100%;
          min-height: 36px;
          line-height: 1.4;
          resize: vertical;
          overflow: hidden;
          white-space: pre-wrap;
          word-break: break-word;
          font-style: italic;
          color: var(--text-muted) !important;
          background: transparent !important;
          border: 1px dashed rgba(96,165,250,0.3) !important;
        }
        .jc-comment-input:focus {
          color: var(--text) !important;
          font-style: normal;
          border-color: var(--accent) !important;
        }

        /* ── REMISE PAR LIGNE — toggle ── */
        .jc-price-cell { display: flex; flex-direction: column; gap: 3px; }
        .jc-price-row { display: flex; align-items: center; gap: 4px; }
        .jc-discount-toggle {
          flex-shrink: 0;
          width: 28px; height: 28px;
          display: flex; align-items: center; justify-content: center;
          font-size: 10px; font-weight: 800;
          background: rgba(255,255,255,0.04);
          color: var(--text-dim);
          border: 1px solid var(--border);
          border-radius: 6px;
          cursor: pointer;
          transition: all 0.15s;
        }
        .jc-discount-toggle:hover { background: rgba(74,222,128,0.1); color: var(--ok); border-color: rgba(74,222,128,0.3); }
        .jc-discount-toggle.active { background: rgba(74,222,128,0.12); color: var(--ok); border-color: rgba(74,222,128,0.4); }
        .jc-discount-toggle.has-value { color: var(--ok); border-color: rgba(74,222,128,0.4); }
        .jc-line-discount-input {
          width: 100% !important;
          font-size: 12px !important;
          padding: 5px 8px !important;
          background: rgba(74,222,128,0.05) !important;
          border-color: rgba(74,222,128,0.25) !important;
          color: var(--ok) !important;
        }
        .jc-line-discount-input::placeholder { color: var(--ok); opacity: 0.4; }
        /* .td-money impose white-space:nowrap pour que « CHF 208.00 » ne soit
           jamais coupé. Mais la mention de remise est longue : sans ce normal,
           elle déborde de sa cellule et s'écrit par-dessus la colonne Stock,
           volontairement étroite (voir « COLONNE STOCK RÉDUITE » plus bas).
           On annule sur l'enfant, jamais sur la cellule. */
        .jc-line-discount-shown {
          font-size: 11px; color: var(--ok); text-align: right; margin-top: 1px;
          white-space: normal; line-height: 1.3;
        }

        /* ── COLONNE STOCK RÉDUITE ── */
        .td-stock { text-align: center; vertical-align: middle; white-space: nowrap; }
        .jc-stock-input { width: 58px !important; text-align: center; font-size: 12px !important; padding: 6px 4px !important; }

        /* ── REMARQUES — textarea simple LTR garanti ── */
        .jc-remarks-textarea {
          direction: ltr !important;
          text-align: left !important;
          unicode-bidi: normal !important;
          resize: vertical;
          width: 100%;
          font-family: inherit;
        }
        .jc-remarks-print { font-size: 13px; line-height: 1.6; padding: 8px 0; color: #111; white-space: pre-wrap; }

        /* ── FOND ET BORDURE NÉON SECTION TABLEAU ── */
        .jc-card.jc-lines-card {
          background: rgba(59, 130, 246, 0.04);
          border: 1.5px solid rgba(59, 130, 246, 0.35);
          box-shadow: 0 0 0 1px rgba(59,130,246,0.10), 0 4px 24px rgba(59,130,246,0.08);
        }
        .light-mode .jc-card.jc-lines-card {
          background: rgba(219, 234, 254, 0.55);
          border: 1.5px solid rgba(59, 130, 246, 0.4);
          box-shadow: 0 0 0 1px rgba(59,130,246,0.15), 0 4px 16px rgba(59,130,246,0.1);
        }

        /* ── CROIX SUPPRESSION IMAGE LIGNE ── */
        .td-img-cell { width: 82px; vertical-align: middle; position: relative; }
        .jc-img-clear-btn {
          display: block;
          width: 72px;
          margin-top: 3px;
          padding: 2px 0;
          font-size: 10px;
          text-align: center;
          background: rgba(248,113,113,0.1);
          color: var(--danger);
          border: 1px solid rgba(248,113,113,0.2);
          border-radius: 4px;
          cursor: pointer;
          transition: all 0.15s;
        }
        .jc-img-clear-btn:hover { background: rgba(248,113,113,0.25); }

        /* ── BOUTONS NAVIGATION FLOTTANTS ── */
        .jc-scroll-btns {
          position: fixed;
          right: 18px;
          top: 50%;
          transform: translateY(-50%);
          display: flex;
          flex-direction: column;
          gap: 8px;
          z-index: 100;
        }
        .jc-scroll-btn {
          width: 40px; height: 40px;
          border-radius: 50%;
          border: 1px solid var(--border-2);
          background: var(--card-2);
          color: var(--text);
          font-size: 16px;
          cursor: pointer;
          display: flex; align-items: center; justify-content: center;
          box-shadow: 0 2px 12px rgba(0,0,0,0.3);
          transition: all 0.15s;
        }
        .jc-scroll-btn:hover { background: var(--accent); color: white; border-color: var(--accent); }

        /* ── BOUTON DUPLIQUER ── */
        .jc-action-btns { display: flex; gap: 6px; align-items: center; }
        .jc-dup-btn {
          width: 34px; height: 34px;
          display: inline-flex; align-items: center; justify-content: center;
          background: rgba(96,165,250,0.1);
          color: #60a5fa;
          border: 1px solid rgba(96,165,250,0.25);
          border-radius: var(--radius-sm);
          font-size: 16px; cursor: pointer;
          transition: all 0.15s;
        }
        .jc-dup-btn:hover { background: rgba(96,165,250,0.22); }

        /* ── BOUTON « VA BIEN AVEC » (lignes Shopify et picker) ── */
        .jc-reco-btn {
          width: 34px; height: 34px; flex-shrink: 0;
          display: inline-flex; align-items: center; justify-content: center;
          background: rgba(234,179,8,0.1);
          border: 1px solid rgba(234,179,8,0.3);
          border-radius: var(--radius-sm);
          font-size: 15px; cursor: pointer;
          transition: all 0.15s;
        }
        .jc-reco-btn:hover { background: rgba(234,179,8,0.24); }
        .jc-action-btns-reco { margin-bottom: 6px; }
        .jc-shopify-reco-link {
          background: transparent; border: none; padding: 0; margin-top: 2px;
          font-size: 11px; font-weight: 600; color: #d9a514;
          text-align: left; cursor: pointer;
        }
        .jc-shopify-reco-link:hover { text-decoration: underline; }

        /* ── BOUTON DUPLIQUER COMME MODÈLE (lignes Shopify uniquement) ── */
        .jc-template-btn {
          width: 34px; height: 34px;
          display: inline-flex; align-items: center; justify-content: center;
          background: rgba(168,85,247,0.1);
          color: #a855f7;
          border: 1px solid rgba(168,85,247,0.25);
          border-radius: var(--radius-sm);
          font-size: 14px; cursor: pointer;
          transition: all 0.15s;
        }
        .jc-template-btn:hover { background: rgba(168,85,247,0.22); }
        .light-mode .jc-template-btn { background: rgba(168,85,247,0.08); color: #9333ea; border-color: rgba(168,85,247,0.25); }
        .light-mode .jc-template-btn:hover { background: rgba(168,85,247,0.18); }

        /* ── CHAMPS VERROUILLÉS (Shopify locked) ── */
        .jc-locked-input {
          background: rgba(168,85,247,0.05) !important;
          border-color: rgba(168,85,247,0.2) !important;
          color: var(--text-muted) !important;
          cursor: not-allowed !important;
        }
        .jc-locked-input:focus {
          border-color: rgba(168,85,247,0.4) !important;
          box-shadow: 0 0 0 2px rgba(168,85,247,0.1) !important;
        }
        .light-mode .jc-locked-input {
          background: rgba(168,85,247,0.06) !important;
          border-color: rgba(168,85,247,0.25) !important;
          color: #6b7280 !important;
        }

        /* ── SKU ÉLARGI ── */
        .jc-sku-input { min-width: 100%; }

        /* ── MINI-ÉDITEUR REMARQUES ── */
        .jc-editor-wrap {
          border: 1px solid var(--border-2);
          border-radius: var(--radius);
          overflow: hidden;
        }
        .jc-editor-toolbar {
          display: flex;
          align-items: center;
          gap: 2px;
          padding: 6px 8px;
          background: var(--card-2);
          border-bottom: 1px solid var(--border);
        }
        .jc-editor-btn {
          background: transparent;
          border: 1px solid transparent;
          border-radius: 6px;
          color: var(--text-muted);
          padding: 4px 8px;
          font-size: 13px;
          cursor: pointer;
          transition: all 0.12s;
          width: auto;
          min-width: 30px;
        }
        .jc-editor-btn:hover { background: var(--border); color: var(--text); border-color: var(--border-2); }
        .jc-editor-sep { width: 1px; height: 18px; background: var(--border-2); margin: 0 4px; }
        .light-mode .jc-editor-content { color: #111827; }
        .light-mode .jc-editor-toolbar { background: #e8eaed; border-color: rgba(0,0,0,0.1); }
        .light-mode .jc-editor-btn { color: #52576b; }
        .light-mode .jc-editor-btn:hover { background: rgba(0,0,0,0.08); color: #111827; }

        /* ── VIGNETTE IMAGE LIGNE — améliorée ── */
        .td-img-cell { width: 82px; vertical-align: middle; }
        .jc-line-img-label { display: block; cursor: pointer; position: relative; }
        .jc-line-img {
          width: 72px; height: 72px; border-radius: var(--radius-sm);
          border: 1px solid var(--border-2); overflow: hidden;
          display: flex; align-items: center; justify-content: center;
          background: var(--card-2); position: relative;
        }
        .jc-line-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .jc-line-img-placeholder { font-size: 22px; color: var(--text-dim); }
        .jc-line-img-overlay {
          position: absolute; inset: 0;
          background: rgba(0,0,0,0.45);
          color: white; font-size: 18px;
          display: flex; align-items: center; justify-content: center;
          opacity: 0; transition: opacity 0.15s;
        }
        .jc-line-img-label:hover .jc-line-img-overlay { opacity: 1; }

        /* ── FLASH PRODUIT SHOPIFY ── */
        .jc-product-tile { transition: border-color 0.15s, box-shadow 0.2s; }
        .jc-product-flash { border-color: #4ade80 !important; box-shadow: 0 0 0 2px rgba(74,222,128,0.3) !important; }
        .jc-product-img-wrap { position: relative; }
        .jc-product-flash-overlay {
          position: absolute; inset: 0;
          background: rgba(74,222,128,0.5);
          display: flex; align-items: center; justify-content: center;
          font-size: 36px; font-weight: 900; color: white;
          animation: flashFade 0.9s ease forwards;
          z-index: 10;
        }
        @keyframes flashFade {
          0%   { opacity: 1; }
          70%  { opacity: 1; }
          100% { opacity: 0; }
        }

        /* ── IMAGES AMBIANCE DRAG ── */
        .jc-ambiance-tile { cursor: grab; }
        .jc-ambiance-dragging { opacity: 0.4; }
        .jc-ambiance-drag-hint {
          position: absolute; bottom: 8px; left: 50%; transform: translateX(-50%);
          background: rgba(0,0,0,0.55); color: white; border-radius: 4px;
          font-size: 16px; padding: 2px 8px; letter-spacing: 2px;
          pointer-events: none;
        }

/* ── RECHERCHE CLIENT LIVE ── */
        .jc-client-dropdown {
          position: absolute; top: 100%; left: 0; right: 0; z-index: 60;
          background: var(--card); border: 1px solid rgba(59,130,246,0.4);
          border-radius: var(--radius-sm); box-shadow: 0 8px 24px rgba(0,0,0,0.4);
          margin-top: 2px; overflow: hidden;
        }
        .jc-client-item {
          padding: 10px 14px; cursor: pointer;
          border-bottom: 1px solid var(--border);
          transition: background 0.1s;
        }
        .jc-client-item:last-child { border-bottom: 0; }
        .jc-client-item:hover { background: rgba(59,130,246,0.1); }
        .jc-client-item-name { font-size: 13px; font-weight: 700; color: var(--text); }
        .jc-client-item-soc { font-weight: 400; color: var(--text-muted); }
        .jc-client-item-detail { font-size: 11px; color: var(--text-muted); margin-top: 2px; }
        .jc-client-item-active { background: rgba(59,130,246,0.18); }
        .jc-client-item-active:hover { background: rgba(59,130,246,0.22); }
        .jc-client-dropdown { padding-top: 28px; }
        .jc-client-dropdown-close {
          position: absolute; top: 4px; right: 4px;
          width: 22px; height: 22px;
          display: flex; align-items: center; justify-content: center;
          background: rgba(248,113,113,0.12); color: var(--danger);
          border: 1px solid rgba(248,113,113,0.25);
          border-radius: 50%;
          font-size: 11px; cursor: pointer;
          z-index: 2; padding: 0;
          transition: all 0.15s;
        }
        .jc-client-dropdown-close:hover { background: rgba(248,113,113,0.25); }

        /* ── PRINT ── */
        .printOnly { display: none; }
        @media print {
          body { background: white; color: #111; -webkit-font-smoothing: auto; }
          .jc-page { padding: 0; }
          .screenOnly { display: none !important; }
          .printOnly { display: block !important; }
          .jc-sheet { gap: 6px; max-width: none; }
          .jc-card { background: white; color: #111; border: 1px solid #d1d5db; box-shadow: none; border-radius: 0; break-inside: avoid; }
          input, select, textarea { color: #111; background: transparent; border: 1px solid #d1d5db; }
          .jc-table td, .jc-table th { color: #111 !important; border: 1px solid #d1d5db !important; background: white !important; border-radius: 0 !important; }
          .jc-table { border-spacing: 0; }
          .jc-line-img { border: 1px solid #d1d5db; background: white; }
          .jc-sign-block { display: block !important; }
          /* Images d'ambiance : page 2, grille 2 colonnes */
          .jc-ambiance-grid { grid-template-columns: repeat(2, 1fr); gap: 12px; }
          .jc-ambiance-img-wrap { aspect-ratio: 4/3; border: 1px solid #d1d5db; }
          .jc-ambiance-legende { font-size: 11px !important; text-align: center; border: 0 !important; background: transparent !important; color: #6b7280 !important; }
          @page { size: A4 portrait; margin: 10mm; }
        }

        /* ── RESPONSIVE ── */
        @media (max-width: 1300px) { .jc-product-grid { grid-template-columns: repeat(2, 1fr); } }
        @media (max-width: 1000px) {
          .jc-header-card, .jc-totals-grid, .jc-doc-meta,
          .jc-g3, .jc-g-addr, .jc-g-custom { grid-template-columns: 1fr; }
          .jc-topbar { flex-direction: column; align-items: flex-start; }
          .jc-product-grid { grid-template-columns: 1fr 1fr; }
          .jc-total-card { position: static; }
          .jc-g2 { grid-template-columns: 1fr; }
        }
        @media (max-width: 600px) { .jc-product-grid { grid-template-columns: 1fr; } }
      `}</style>
    </div>
  );
}

