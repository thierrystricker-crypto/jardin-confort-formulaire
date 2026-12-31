import { NextRequest, NextResponse } from 'next/server';
import { resoudreLignes3d } from "@/lib/modeles-3d-lookup";
import { champImageVariante, urlImageVariante, type AvecImageVariante } from "@/lib/image-variante";

const SHOP = process.env.SHOPIFY_STORE_DOMAIN;
const STOREFRONT_TOKEN = process.env.SHOPIFY_STOREFRONT_ACCESS_TOKEN;
const ADMIN_CLIENT_ID = process.env.SHOPIFY_ADMIN_CLIENT_ID;
const ADMIN_CLIENT_SECRET = process.env.SHOPIFY_ADMIN_CLIENT_SECRET;

type ShopifyProduct = {
  id: string; // gid://shopify/Product/N — identique côté Admin
  title: string;
  handle: string;
  vendor?: string | null; // marque (filtre de la vue etendue du picker)
  onlineStoreUrl: string | null;
  tags: string[]; // ← tags pour délais de livraison
  images?: {
    nodes?: Array<{
      url: string;
      altText: string | null;
    }>;
  };
  variants?: {
    // true = le produit a plus de variantes que les 100 chargées (ex. Schaffner
    // Rigi / Säntis : 460). Complété par completerVariantesTronquees().
    pageInfo?: { hasNextPage: boolean };
    nodes?: Array<{
      id: string;
      title: string;
      sku: string | null;
      quantityAvailable: number | null;
      image?: {
        url: string;
        altText: string | null;
      } | null;
      price: {
                amount: string;
                currencyCode: string;
              };
              compareAtPrice: {
                amount: string;
                currencyCode: string;
              } | null;
    } & AvecImageVariante>;
  };
};

type ShopifyResponse = {
  data?: {
    search?: {
      nodes?: ShopifyProduct[];
    };
  };
  errors?: unknown;
};

type AdminTokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

type AdminInventoryResponse = {
  data?: {
    productVariants?: {
      nodes?: Array<{
        sku: string | null;
        inventoryPolicy?: "DENY" | "CONTINUE" | null;
        inventoryItem?: {
          inventoryLevels?: {
            nodes?: Array<{
              quantities?: Array<{
                name: string;
                quantity: number;
              }>;
            }>;
          };
        } | null;
      }>;
    };
  };
  errors?: unknown;
};

type AdminInventoryByIdResponse = {
  data?: {
    nodes?: Array<{
      id: string;
      inventoryPolicy?: "DENY" | "CONTINUE" | null;
      metafield?: { value?: string | null } | null;
      inventoryItem?: {
        inventoryLevels?: {
          nodes?: Array<{
            quantities?: Array<{
              name: string;
              quantity: number;
            }>;
          }>;
        };
      } | null;
    } | null>;
  };
  errors?: unknown;
};

type ResultItem = {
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
  delaiLivraison: string; // ← délai basé sur les tags
  orderUnit: number | null; // ← vente par multiple de N pièces (tag produit orderunitN)
  // Champs produit (07.10.2026) — regroupement produit/variante de la vue etendue du picker.
  // Purement additifs : les consommateurs existants lisent toujours `variant`.
  productHandle: string;
  productTitle: string;
  variantTitle: string;
  vendor: string;
  productImage: string;
  // Id du produit (gid Shopify, identique Storefront / Admin) — 30.11.2026 :
  // la caisse en a besoin pour ouvrir le détail et « Va bien avec » après une
  // recherche texte (jusque-là, seul le scan exact le renvoyait). Additif.
  productId?: string;
};

let cachedAdminToken: string | null = null;
let cachedAdminTokenExpiresAt = 0;

function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

// Champs d'une fiche produit Storefront — partagés par la recherche texte et
// par le chargement d'UNE fiche (?produit=, 12.12.2026) : les deux rendent
// exactement les mêmes objets.
const CHAMPS_PRODUIT_STOREFRONT = `
            id
            title
            handle
            vendor
            onlineStoreUrl
            tags
            images(first: 4) {
              nodes {
                url
                altText
              }
            }
            variants(first: 100) {
              pageInfo { hasNextPage }
              nodes {
                id
                title
                sku
                quantityAvailable
                image {
                  url
                  altText
                }
                ${champImageVariante()}
                price {
                  amount
                  currencyCode
                }
                compareAtPrice {
                  amount
                  currencyCode
                }
              }
            }
`;

async function runStorefrontSearch(query: string): Promise<ShopifyProduct[]> {
  const graphqlQuery = `
    query SearchProducts($query: String!) {
      search(first: 20, types: PRODUCT, query: $query) {
        nodes {
          ... on Product {
${CHAMPS_PRODUIT_STOREFRONT}
          }
        }
      }
    }
  `;

  const response = await fetch(`https://${SHOP}/api/2026-04/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Storefront-Access-Token': STOREFRONT_TOKEN as string,
    },
    body: JSON.stringify({ query: graphqlQuery, variables: { query } }),
    cache: 'no-store',
  });

  const json = (await response.json()) as ShopifyResponse;
  if (!response.ok || json.errors) throw new Error('Erreur Shopify Storefront');
  return json.data?.search?.nodes ?? [];
}

async function getAdminAccessToken() {
  const now = Date.now();
  if (cachedAdminToken && now < cachedAdminTokenExpiresAt) return cachedAdminToken;

  const body = new URLSearchParams();
  body.set('grant_type', 'client_credentials');
  body.set('client_id', ADMIN_CLIENT_ID as string);
  body.set('client_secret', ADMIN_CLIENT_SECRET as string);

  const response = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    cache: 'no-store',
  });

  const json = (await response.json()) as AdminTokenResponse;
  if (!response.ok || !json.access_token)
    throw new Error(json.error_description || json.error || 'Impossible d\'obtenir le token Admin');

  cachedAdminToken = json.access_token;
  const expiresInMs = (json.expires_in ?? 86400) * 1000;
  cachedAdminTokenExpiresAt = now + expiresInMs - 5 * 60 * 1000;
  return cachedAdminToken;
}

async function getAdminAvailableByVariantId(variantIds: string[]) {
  if (!variantIds.length) return new Map<string, { qty: number; inventoryPolicy: "DENY" | "CONTINUE"; delaiMetachamp: string | null }>();
  const adminToken = await getAdminAccessToken();
  const graphqlQuery = `
    query VariantInventoryByIds($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant {
          id
          inventoryPolicy
          metafield(namespace: "fournisseur", key: "delai_semaines") { value }
          inventoryItem {
            inventoryLevels(first: 20) {
              nodes {
                quantities(names: ["available"]) {
                  name
                  quantity
                }
              }
            }
          }
        }
      }
    }
  `;

  // nodes(ids) plafonne à 250 ids : au-delà, Shopify refuse TOUT l'appel et le
  // catch du GET renvoyait les lignes sans stock ni inventoryPolicy (garde-fou
  // DENY muet). Lots de 250, en parallèle (20.11.2026).
  const lots: string[][] = [];
  for (let i = 0; i < variantIds.length; i += 250) lots.push(variantIds.slice(i, i + 250));
  const reponses = await Promise.all(
    lots.map(async (ids) => {
      const response = await fetch(`https://${SHOP}/admin/api/2026-04/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': adminToken },
        body: JSON.stringify({ query: graphqlQuery, variables: { ids } }),
        cache: 'no-store',
      });
      const json = (await response.json()) as AdminInventoryByIdResponse;
      if (!response.ok || json.errors) throw new Error('Erreur Shopify Admin Inventory');
      return json.data?.nodes ?? [];
    })
  );
  const map = new Map<string, { qty: number; inventoryPolicy: "DENY" | "CONTINUE"; delaiMetachamp: string | null }>();
  for (const node of reponses.flat()) {
    if (!node?.id) continue;
    // Somme du stock "available" sur tous les emplacements (robuste multi-locations).
    const qty = (node.inventoryItem?.inventoryLevels?.nodes ?? []).reduce((sum, lvl) => {
      const avail = lvl.quantities?.find((q) => q.name === 'available')?.quantity ?? 0;
      return sum + avail;
    }, 0);
    const inventoryPolicy = (node.inventoryPolicy === 'DENY' ? 'DENY' : 'CONTINUE') as "DENY" | "CONTINUE";
    map.set(node.id, { qty, inventoryPolicy, delaiMetachamp: getDelaiFromMetachamp(node.metafield?.value) });
  }
  return map;
}

// ── Décoder les tags Shopify en délai de livraison ──
// Barème relevé DANS LE THÈME de la boutique (assets/product-inventory.js, thème
// MAIN « Enterprise by Claude »), relevé le 23.08.2026. Deux points à ne pas
// « simplifier » : le pas passe à +2 dès 6weeks, et la chaîne du thème est
// ASCENDANTE — sur un produit multi-tags, c'est le délai le plus COURT qui
// s'affiche au client. Ne pas réordonner cette liste. Voir doc 03 par. 4 ter.
// FORME COURTE, identique a celle de lib/shopify-refresh-stock.ts : c'est la
// meme donnee, elle doit s'ecrire pareil partout. Une ligne fraichement ajoutee
// au formulaire et la meme ligne rechargee depuis la base afficheraient sinon
// deux textes differents pour un seul et meme delai. Chaque affichage habille
// (le picker en tuiles recompose « Sur commande ✓ Délai … »).
// Chaine vide = aucun delai connu : rien ne s'affiche, on n'invente pas.
function getDelaiFromTags(tags: string[]): string {
  if (tags.includes('1week'))   return '1–2 semaines';
  if (tags.includes('2weeks'))  return '2–3 semaines';
  if (tags.includes('3weeks'))  return '3–4 semaines';
  if (tags.includes('4weeks'))  return '4–5 semaines';
  if (tags.includes('5weeks'))  return '5–6 semaines';
  if (tags.includes('6weeks'))  return '6–8 semaines';
  if (tags.includes('8weeks'))  return '8–10 semaines';
  if (tags.includes('10weeks')) return '10–12 semaines';
  return '';
}

// ── Décoder le tag orderunitN (vente par multiple) ──
// Côté webshop, une app bloque la vente à la pièce des produits taggés
// orderunit2 / orderunit4 / orderunit6 / orderunit8 (tag PRODUIT, minuscules,
// relevé sur la boutique le 29.08.2026). On relaie le nombre tel quel : c'est
// le formulaire qui applique la règle (qté par pas de N, phrase client).
// Null = aucune contrainte. Le pattern accepte tout N à 1–2 chiffres ≥ 2 pour
// couvrir un futur orderunit3 ou orderunit10 sans retouche ici.
function getOrderUnitFromTags(tags: string[]): number | null {
  for (const tag of tags) {
    const m = /^orderunit(\d{1,2})$/.exec(tag.trim().toLowerCase());
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 2) return n;
    }
  }
  return null;
}

// Métachamp de VARIANTE "fournisseur.delai_semaines" ("2-3", "10-12"…) : le délai
// client FINAL, acheminement compris, sans mot d'unité (boutique trilingue).
// Il PRIME sur les tags depuis la publication du thème le 23.08.2026.
// Rend null si la valeur ne parse pas : on retombe alors sur les tags.
function getDelaiFromMetachamp(valeur: string | null | undefined): string | null {
  if (!valeur) return null;
  const m = /^\s*(\d{1,2})(?:\s*-\s*(\d{1,2}))?\s*$/.exec(valeur);
  if (!m) return null;
  const bas = parseInt(m[1], 10);
  const haut = m[2] ? parseInt(m[2], 10) : null;
  if (bas < 1 || bas > 52) return null;
  if (haut !== null && (haut < bas || haut > 52)) return null;
  return haut !== null ? `${bas}–${haut} semaines` : `${bas} semaines`;
}

// « Va bien avec » du formulaire (12.12.2026) : UNE fiche produit par son id,
// dans la même forme que les résultats de recherche. null si la fiche n'est
// pas publiée sur le webshop (Storefront ne rend que les fiches publiées).
async function chargerProduitStorefront(productId: string): Promise<ShopifyProduct | null> {
  const graphqlQuery = `
    query PickerProduit($id: ID!) {
      product(id: $id) {
${CHAMPS_PRODUIT_STOREFRONT}
      }
    }
  `;
  const response = await fetch(`https://${SHOP}/api/2026-04/graphql.json`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Storefront-Access-Token': STOREFRONT_TOKEN as string,
    },
    body: JSON.stringify({ query: graphqlQuery, variables: { id: productId } }),
    cache: 'no-store',
  });
  const json = (await response.json()) as { data?: { product?: ShopifyProduct | null }; errors?: unknown };
  if (!response.ok || json.errors) throw new Error('Erreur Shopify Storefront');
  return json.data?.product ?? null;
}

function buildStorefrontItems(products: ShopifyProduct[], words: string[]): ResultItem[] {
  return products.flatMap((product) => {
    const productImages = product.images?.nodes ?? [];
    const variants = product.variants?.nodes ?? [];
    const delaiLivraison = getDelaiFromTags(product.tags ?? []);
    const orderUnit = getOrderUnitFromTags(product.tags ?? []);

    return variants
      .filter((variant) => {
        const haystack = normalize(
          [product.title, variant.title ?? '', variant.sku ?? ''].join(' ')
        );
        return words.every((word) => haystack.includes(word));
      })
      .map((variant) => {
        const variantNumericId = variant.id.split('/').pop() || '';
        return {
          id: variant.id,
          sku: variant.sku ?? '',
          variant:
            variant.title && variant.title !== 'Default Title'
              ? `${product.title} / ${variant.title}`
              : product.title,
          price: Number(variant.price.amount).toFixed(2),
          compareAtPrice: variant.compareAtPrice ? Number(variant.compareAtPrice.amount).toFixed(2) : null,
          stock: null,
          inventoryPolicy: null,
          productUrl: product.onlineStoreUrl
            ? `${product.onlineStoreUrl}?variant=${variantNumericId}`
            : `https://${SHOP}/products/${product.handle}?variant=${variantNumericId}`,
          variantImage: urlImageVariante(variant) || variant.image?.url || productImages[0]?.url || '',
          image1: productImages[1]?.url || '',
          image2: productImages[2]?.url || '',
          image3: productImages[3]?.url || '',
          delaiLivraison,
          orderUnit,
          productHandle: product.handle,
          productTitle: product.title,
          variantTitle: variant.title && variant.title !== 'Default Title' ? variant.title : '',
          vendor: product.vendor ?? '',
          productImage: productImages[0]?.url || '',
          productId: product.id,
        };
      });
  });
}

// ── Produits à plus de 100 variantes (20.11.2026) ──
// La requête Storefront ne charge que variants(first: 100) par produit, et le
// filtre par mots ne s'applique qu'à ces 100-là. Les tables Schaffner Rigi /
// Säntis en ont 460 (plateau × piètement) : toute couleur de plateau en fin de
// liste (ex. Rigi 240x90 Vert Sapin 66 / Galvanisé 02, 14115.6602) était
// INTROUVABLE, sans aucun message. Le Storefront plafonne à 250 : on complète
// donc par l'Admin, produit par produit, TOUTES les variantes, puis le même
// filtre par mots que d'habitude s'applique. On ne complète que des produits
// déjà rendus par le Storefront : le périmètre (fiches publiées) ne change pas.
// Pas de recherche texte Admin ici : son index est flou (« galvanise » sans
// accent ne trouve rien) et son ordre de résultats n'est pas maîtrisé.
const MAX_PRODUITS_COMPLETES = 10;
const MAX_PAGES_PAR_PRODUIT = 8; // 8 × 250 = 2 000 variantes (Shopify en autorise 2 048)

type AdminVariantesPage = {
  data?: {
    product?: {
      variants?: {
        pageInfo?: { hasNextPage: boolean; endCursor: string | null };
        nodes?: Array<{
          id: string;
          title: string;
          sku: string | null;
          price: string;
          compareAtPrice: string | null;
        }>;
      };
    } | null;
  };
  errors?: unknown;
};

type VarianteStorefront = NonNullable<NonNullable<ShopifyProduct['variants']>['nodes']>[number];

async function chargerToutesVariantesAdmin(productId: string): Promise<VarianteStorefront[]> {
  const adminToken = await getAdminAccessToken();
  const graphqlQuery = `
    query PickerToutesVariantes($id: ID!, $after: String) {
      product(id: $id) {
        variants(first: 250, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { id title sku price compareAtPrice }
        }
      }
    }
  `;
  const toutes: VarianteStorefront[] = [];
  let after: string | null = null; // null, jamais "" : Shopify rejette un curseur vide
  for (let page = 0; page < MAX_PAGES_PAR_PRODUIT; page++) {
    const response = await fetch(`https://${SHOP}/admin/api/2026-04/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': adminToken },
      body: JSON.stringify({ query: graphqlQuery, variables: { id: productId, after } }),
      cache: 'no-store',
    });
    const json = (await response.json()) as AdminVariantesPage;
    if (!response.ok || json.errors) throw new Error('Erreur Shopify Admin variantes');
    const conn = json.data?.product?.variants;
    for (const v of conn?.nodes ?? []) {
      toutes.push({
        id: v.id,
        title: v.title,
        sku: v.sku,
        quantityAvailable: null, // le stock vient ensuite de getAdminAvailableByVariantId
        image: null,             // repli sur la première image du produit
        price: { amount: v.price, currencyCode: 'CHF' },
        compareAtPrice: v.compareAtPrice ? { amount: v.compareAtPrice, currencyCode: 'CHF' } : null,
      });
    }
    if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) break;
    after = conn.pageInfo.endCursor;
  }
  return toutes;
}

// Remplace, pour les produits tronqués, la liste de variantes par la liste
// complète. En cas d'échec Admin, le produit garde ses 100 variantes : on ne
// casse jamais la recherche, on revient simplement au comportement d'avant.
// Rend aussi les ids des variantes ajoutées SANS image propre : leur image est
// chargée après le filtre par mots (completerImagesVariantes), pour ne pas
// demander 460 médias par produit.
async function completerVariantesTronquees(
  products: ShopifyProduct[]
): Promise<{ products: ShopifyProduct[]; idsSansImage: Set<string> }> {
  const idsSansImage = new Set<string>();
  if (!ADMIN_CLIENT_ID || !ADMIN_CLIENT_SECRET) return { products, idsSansImage };
  const tronques = products
    .filter((p) => p.variants?.pageInfo?.hasNextPage && p.id)
    .slice(0, MAX_PRODUITS_COMPLETES);
  if (!tronques.length) return { products, idsSansImage };

  const completes = new Map<string, VarianteStorefront[]>();
  await Promise.all(
    tronques.map(async (p) => {
      try {
        const variantes = await chargerToutesVariantesAdmin(p.id);
        if (variantes.length) completes.set(p.handle, variantes);
      } catch (e) {
        console.warn(`shopify-search : variantes complètes indisponibles pour ${p.handle} —`, e);
      }
    })
  );

  const resultat = products.map((p) => {
    const variantes = completes.get(p.handle);
    if (!variantes) return p;
    // On garde l'image propre aux 100 premières variantes quand le Storefront l'a donnée
    // (métachamp image_variante compris).
    const dejaLues = new Map((p.variants?.nodes ?? []).map((v) => [v.id, v]));
    return {
      ...p,
      variants: {
        ...p.variants,
        nodes: variantes.map((v) => {
          const lue = dejaLues.get(v.id);
          const image = lue?.image ?? null;
          if (!image) idsSansImage.add(v.id);
          return { ...v, image, imageVariante: lue?.imageVariante ?? null };
        }),
      },
    };
  });
  return { products: resultat, idsSansImage };
}

type AdminMediaVariantes = {
  data?: {
    nodes?: Array<{
      id?: string;
      media?: { nodes?: Array<{ preview?: { image?: { url: string } | null } | null }> };
    } & AvecImageVariante | null>;
  };
  errors?: unknown;
};

// Image propre des variantes complétées par l'Admin et RETENUES par le filtre :
// sans elle, la tuile montrait l'image principale du produit (ex. plateau
// jaune pour une Rigi Vert Sapin 66). ProductVariant.image est dépréciée côté
// Admin : on lit le premier média de la variante. Lots de 100. Jamais
// bloquant : en cas d'échec, on garde l'image du produit.
async function completerImagesVariantes(items: ResultItem[], idsSansImage: Set<string>): Promise<ResultItem[]> {
  const ids = items.map((i) => i.id).filter((id) => idsSansImage.has(id));
  if (!ids.length) return items;
  try {
    const adminToken = await getAdminAccessToken();
    const graphqlQuery = `
      query PickerImagesVariantes($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on ProductVariant {
            id
            media(first: 1) { nodes { preview { image { url } } } }
            ${champImageVariante()}
          }
        }
      }
    `;
    const lots: string[][] = [];
    for (let i = 0; i < ids.length; i += 100) lots.push(ids.slice(i, i + 100));
    const reponses = await Promise.all(
      lots.map(async (lot) => {
        const response = await fetch(`https://${SHOP}/admin/api/2026-04/graphql.json`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': adminToken },
          body: JSON.stringify({ query: graphqlQuery, variables: { ids: lot } }),
          cache: 'no-store',
        });
        const json = (await response.json()) as AdminMediaVariantes;
        if (!response.ok || json.errors) throw new Error('Erreur Shopify Admin médias');
        return json.data?.nodes ?? [];
      })
    );
    const urlParId = new Map<string, string>();
    for (const node of reponses.flat()) {
      const url = urlImageVariante(node) || node?.media?.nodes?.[0]?.preview?.image?.url;
      if (node?.id && url) urlParId.set(node.id, url);
    }
    return items.map((i) => (urlParId.has(i.id) ? { ...i, variantImage: urlParId.get(i.id) as string } : i));
  } catch (e) {
    console.warn('shopify-search : images de variantes indisponibles —', e);
    return items;
  }
}

// ── Recherche EXACTE pour la caisse (?exact=<code>, 29.11.2026) ──
// Un scan de code-barres ou un SKU tapé en entier doit rendre LA variante, pas
// une liste filtrée par mots. Le Storefront ne cherche ni par EAN ni par SKU
// exact : on interroge l'Admin, puis on filtre STRICTEMENT (sku === code ou
// barcode === code) — Shopify rend aussi des correspondances partielles.
// Règles (doc 04) :
//   - un EAN n'a jamais de point : chiffres seuls, 8 ou 12 à 14 caractères ;
//     tout le reste est un SKU (« 21038.1502 » est un SKU) ;
//   - SKU entre guillemets dans la requête (espaces, points) ;
//   - un même SKU peut vivre sur plusieurs produits (doublon DRAFT « GALAXUS ») :
//     on ne garde que les fiches ACTIVE. DRAFT et ARCHIVED ne sont jamais
//     proposés à la caisse (décision du 29.11.2026) ;
//   - plusieurs variantes ACTIVE restantes : toutes renvoyées, la caisse fait
//     choisir — jamais de choix silencieux.
// Même forme de résultat que la recherche texte, plus `barcode`.
type AdminExactResponse = {
  data?: {
    productVariants?: {
      nodes?: Array<{
        id: string;
        title: string;
        sku: string | null;
        barcode: string | null;
        price: string;
        compareAtPrice: string | null;
        inventoryPolicy?: "DENY" | "CONTINUE" | null;
        metafield?: { value?: string | null } | null;
        media?: { nodes?: Array<{ preview?: { image?: { url: string } | null } | null }> };
        inventoryItem?: {
          inventoryLevels?: { nodes?: Array<{ quantities?: Array<{ name: string; quantity: number }> }> };
        } | null;
        product: {
          id: string;
          title: string;
          handle: string;
          status: string;
          vendor?: string | null;
          onlineStoreUrl: string | null;
          tags: string[];
          featuredMedia?: { preview?: { image?: { url: string } | null } | null } | null;
        };
      } & AvecImageVariante>;
    };
  };
  errors?: unknown;
};

function estEan(code: string): boolean {
  return /^(\d{8}|\d{12,14})$/.test(code);
}

async function rechercheExacte(code: string) {
  const adminToken = await getAdminAccessToken();
  const guillemets = code.replace(/\\/g, '').replace(/"/g, '');
  const filtre = estEan(guillemets) ? `barcode:"${guillemets}" OR sku:"${guillemets}"` : `sku:"${guillemets}"`;
  const graphqlQuery = `
    query CaisseRechercheExacte($q: String!) {
      productVariants(first: 20, query: $q) {
        nodes {
          id
          title
          sku
          barcode
          price
          compareAtPrice
          inventoryPolicy
          metafield(namespace: "fournisseur", key: "delai_semaines") { value }
          media(first: 1) { nodes { preview { image { url } } } }
          ${champImageVariante()}
          inventoryItem {
            inventoryLevels(first: 20) {
              nodes { quantities(names: ["available"]) { name quantity } }
            }
          }
          product {
            id
            title
            handle
            status
            vendor
            onlineStoreUrl
            tags
            featuredMedia { preview { image { url } } }
          }
        }
      }
    }
  `;
  const response = await fetch(`https://${SHOP}/admin/api/2026-04/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': adminToken },
    body: JSON.stringify({ query: graphqlQuery, variables: { q: filtre } }),
    cache: 'no-store',
  });
  const json = (await response.json()) as AdminExactResponse;
  if (!response.ok || json.errors) throw new Error('Erreur Shopify Admin (recherche exacte)');

  return (json.data?.productVariants?.nodes ?? [])
    .filter((v) => v.product.status === 'ACTIVE' && ((v.sku ?? '').trim() === code || (v.barcode ?? '').trim() === code))
    .map((v) => {
      const variantNumericId = v.id.split('/').pop() || '';
      const qty = (v.inventoryItem?.inventoryLevels?.nodes ?? []).reduce(
        (somme, lvl) => somme + (lvl.quantities?.find((q) => q.name === 'available')?.quantity ?? 0),
        0
      );
      const imageProduit = v.product.featuredMedia?.preview?.image?.url || '';
      const titreVariante = v.title && v.title !== 'Default Title' ? v.title : '';
      return {
        id: v.id,
        sku: v.sku ?? '',
        barcode: v.barcode ?? '',
        variant: titreVariante ? `${v.product.title} / ${titreVariante}` : v.product.title,
        price: Number(v.price).toFixed(2),
        compareAtPrice: v.compareAtPrice ? Number(v.compareAtPrice).toFixed(2) : null,
        stock: v.inventoryItem ? qty : null,
        inventoryPolicy: (v.inventoryPolicy === 'DENY' ? 'DENY' : 'CONTINUE') as "DENY" | "CONTINUE",
        productUrl: v.product.onlineStoreUrl
          ? `${v.product.onlineStoreUrl}?variant=${variantNumericId}`
          : `https://${SHOP}/products/${v.product.handle}?variant=${variantNumericId}`,
        variantImage: urlImageVariante(v) || v.media?.nodes?.[0]?.preview?.image?.url || imageProduit,
        image1: '',
        image2: '',
        image3: '',
        delaiLivraison: getDelaiFromMetachamp(v.metafield?.value) ?? getDelaiFromTags(v.product.tags ?? []),
        orderUnit: getOrderUnitFromTags(v.product.tags ?? []),
        productHandle: v.product.handle,
        productTitle: v.product.title,
        productId: v.product.id,
        variantTitle: titreVariante,
        vendor: v.product.vendor ?? '',
        productImage: imageProduit,
      };
    });
}

export async function GET(request: NextRequest) {
  try {
    if (!SHOP || !STOREFRONT_TOKEN)
      return NextResponse.json({ error: 'Variables Storefront manquantes dans Vercel.' }, { status: 500 });

    // Caisse : scan / EAN / SKU exact → la variante directe (voir rechercheExacte).
    const codeExact = request.nextUrl.searchParams.get('exact')?.trim() || '';
    if (codeExact) {
      if (!ADMIN_CLIENT_ID || !ADMIN_CLIENT_SECRET)
        return NextResponse.json({ error: 'Variables Admin manquantes dans Vercel.' }, { status: 500 });
      return NextResponse.json({ items: await rechercheExacte(codeExact), exact: true });
    }

    // « Va bien avec » du formulaire (12.12.2026) : ?produit=gid → TOUTES les
    // variantes d'une fiche, par le même circuit que la recherche texte (stock,
    // politique, délai, vente par multiple). Sans mots, aucun filtre de variante.
    const produitSeul = request.nextUrl.searchParams.get('produit')?.trim() || '';
    if (produitSeul && !/^gid:\/\/shopify\/Product\/\d+$/.test(produitSeul))
      return NextResponse.json({ error: 'produit invalide' }, { status: 400 });

    const rawQuery = produitSeul ? '' : request.nextUrl.searchParams.get('q')?.trim() || '';
    if (!rawQuery && !produitSeul) return NextResponse.json({ items: [] });

    const normalizedQuery = normalize(rawQuery);
    const words = normalizedQuery.split(/\s+/).filter(Boolean);
    const searchQueries = Array.from(new Set([rawQuery, ...words])).filter(Boolean);

    const allProductsMap = new Map<string, ShopifyProduct>();
    for (const q of searchQueries) {
      try {
        const products = await runStorefrontSearch(q);
        for (const product of products) allProductsMap.set(product.handle, product);
      } catch { /* ignore */ }
    }
    if (produitSeul) {
      const produit = await chargerProduitStorefront(produitSeul);
      if (produit) allProductsMap.set(produit.handle, produit);
    }

    const { products, idsSansImage } = await completerVariantesTronquees(Array.from(allProductsMap.values()));
    const storefrontItems = await completerImagesVariantes(buildStorefrontItems(products, words), idsSansImage);

    if (!ADMIN_CLIENT_ID || !ADMIN_CLIENT_SECRET)
      return NextResponse.json({ items: storefrontItems });

    try {
      const variantIds = storefrontItems.map((item) => item.id).filter(Boolean);
      const [adminAvailableMap, modeles3d] = await Promise.all([
        getAdminAvailableByVariantId(variantIds),
        // Badge « 3D » du picker (21.09.2026) : index Supabase modeles_3d, par gid
        // de variante. Jamais bloquant : sans index, pas de badge.
        // Par lots de 100 : resoudreLignes3d passe les gid dans l'URL (.overlaps),
        // des milliers d'ids la rendraient trop longue et plus aucun badge ne s'afficherait.
        (async () => {
          const fusion = new Map<string, { has_3d?: boolean }>();
          const lots: string[][] = [];
          for (let i = 0; i < variantIds.length; i += 100) lots.push(variantIds.slice(i, i + 100));
          const cartes = await Promise.all(
            lots.map((ids) => resoudreLignes3d(ids.map((id) => ({ id, shopifyVariantId: id }))).catch(() => new Map()))
          );
          for (const carte of cartes) for (const [k, v] of carte) fusion.set(k, v);
          return fusion;
        })(),
      ]);
      const items = storefrontItems.map((item) => {
        const adminData = adminAvailableMap.get(item.id);
        return {
          ...item,
          has3d: Boolean(modeles3d.get(item.id)?.has_3d),
          stock: adminData ? adminData.qty : null,
          inventoryPolicy: adminData ? adminData.inventoryPolicy : null,
          // Cascade du thème : le métachamp de variante prime, le tag (déjà posé
          // par buildStorefrontItems) reste le repli.
          delaiLivraison: adminData?.delaiMetachamp ?? item.delaiLivraison,
        };
      });
      return NextResponse.json({ items });
    } catch {
      return NextResponse.json({ items: storefrontItems.map((item) => ({ ...item, stock: null, inventoryPolicy: null })) });
    }
  } catch (error) {
    return NextResponse.json({ error: 'Erreur serveur', details: String(error) }, { status: 500 });
  }
}