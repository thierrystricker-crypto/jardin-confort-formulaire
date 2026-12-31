// lib/image-variante.ts
// Image d'une VARIANTE Shopify : même ordre que le thème Jardin-Confort et le
// configurateur de parasols (31.12.2026).
//   1. métachamp de variante custom.image_variante (file_reference -> MediaImage) ;
//   2. image de la variante ;
//   3. image du produit.
// Le métachamp n'est rempli que là où l'image normale est fausse ou absente
// (fiches Glatz au plafond de 250 médias). Vide = l'appelant garde exactement
// son repli d'avant, d'où un helper qui ne rend QUE l'étape 1.
// Lecture seule. Le champ s'écrit pareil côté Admin et côté Storefront (la
// définition du métachamp est exposée au Storefront en PUBLIC_READ).

export type AvecImageVariante = {
  imageVariante?: { reference?: { image?: { url: string } | null } | null } | null;
};

/** Champ GraphQL à placer dans un ProductVariant. maxPx : côté max de l'image rendue. */
export function champImageVariante(maxPx?: number): string {
  const taille = maxPx ? `(transform: { maxWidth: ${maxPx}, maxHeight: ${maxPx} })` : "";
  return `imageVariante: metafield(namespace: "custom", key: "image_variante") { reference { ... on MediaImage { image { url${taille} } } } }`;
}

/** URL du métachamp, ou null s'il est vide : enchaîner avec le repli habituel. */
export function urlImageVariante(v: AvecImageVariante | null | undefined): string | null {
  return v?.imageVariante?.reference?.image?.url || null;
}
