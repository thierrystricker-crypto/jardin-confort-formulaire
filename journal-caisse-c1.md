# Journal — Caisse boutique, chantier C1 (socle de la vente)

> Session du 29.11.2026. Branche `feature/caisse-c1`, PR #86, merge `7b68c54` dans `main`,
> déployé en production le 29.11.2026 au soir. Cadrage de référence : doc 23 du Projet claude.ai
> (§5, chantier C1). Ce journal n'illustre qu'avec des numéros de document.

## Ce qui est livré

**Base (SQL Editor, à la main)**
- `036-caisse-socle.sql` : 7 tables (`vendeurs_caisse`, `caisse_compteurs`, `ventes_caisse`,
  `ventes_caisse_lignes`, `ventes_caisse_paiements`, `ventes_caisse_attente`,
  `ventes_caisse_impressions`), RLS sans policy, triggers d'immutabilité, RPC atomique
  `encaisser_vente_caisse(p jsonb)` (service_role seul).
- `037-caisse-commentaire-note.sql` : `ventes_caisse.note`, `ventes_caisse_lignes.commentaire`.
- `038-caisse-paiement-fiche.sql` : type de ticket `paiement_fiche`, ligne `fiche`
  (`commande_slug`, `commande_numero`, `tranche`), notification `paiement_caisse`.
- Aucune colonne d'`offres`, `clients`, `commandes_shopify` ou `factures_winbiz` touchée :
  les 5 RPC du connecteur ne sont pas concernées.

**Écrans** : `/caisse` (vente), `/caisse/tickets`, `/caisse/vendeurs`, `/caisse/ticket/[id]`
(80 mm, hors `app/print` dont le layout force l'A4), `/caisse/afficheur` (second écran).

**Fonctions**
- Déverrouillage vendeur (code 4 chiffres, scrypt, 5 essais puis 5 min de blocage), session
  signée 5 min sans activité, verrouillage manuel et après impression.
- Recherche réutilisant `/api/shopify-search` (+ mode `?exact=` pour le scan EAN/SKU),
  cartes / liste / code-barres, vignettes, liens vers la fiche webshop publiée, panneau
  détail article (toutes les variantes avec stock, recommandations Shopify sur demande).
- Panier : rabais de ligne et de panier, remise cumulée soldé + rabais affichée, article à
  la volée, frais de service, commentaire par ligne, note de ticket, vente par multiple
  (`orderunitN`), alerte hors stock à l'ajout, garde-fous 0.– et 100 %.
- Arrondi à 5 ct, TVA 8,1 % incluse calculée sur le total arrondi. La base recalcule tout
  et refuse un écart (`TOTAL_DIFFERENT`).
- Retours (ligne en négatif), retour sans ticket avec motif, annulation complète depuis
  « Derniers tickets », notification et ligne dans « Stock à remettre ». Jamais d'incrément.
- Tickets en attente (7 jours, sans stock réservé), listes d'achat (créer depuis le panier,
  charger une liste ou un modèle).
- Paiement cash, paiement par terminal EXTERNE confirmé par le vendeur (mobile, ou fixe via
  CashFlow), paiement en plusieurs moyens.
- Paiement fiche : acompte ou solde d'une commande **CMD- uniquement**, scan des QR de la
  commande, encaissements connus affichés, jamais de « reste à payer » affirmé.
  `/api/acomptes` lit désormais aussi la caisse (`lib/encaissements.ts`).
- Ticket : DUPLICATA dès la 2ᵉ impression, F9 (dernier ticket, repli sur la base), conditions
  de vente, bon cadeau webshop sur les ventes encaissées. Aucune information de stock.
- Afficheur client par BroadcastChannel (même PC, même Chrome), sans stock ni commentaire,
  ouverture automatique au déverrouillage (option du poste).
- Création d'un client depuis la caisse (annuaire en fenêtre, `?nouveau=1&cadre=caisse`).
- Retour visuel uniforme des boutons (`app/caisse/layout.tsx`).

## Fichiers partagés modifiés
`app/api/shopify-search/route.ts` (mode exact), `components/ShopifyPickerEtendu.tsx`
(groupement extrait dans `lib/picker-groupes.ts`), `app/api/acomptes/route.ts` (via
`lib/encaissements.ts`), `components/AcompteWalleeBadge.tsx` (source « caisse »),
`app/dashboard/clients/page.tsx` (`?nouveau=1`, `postMessage`), `app/dashboard/page.tsx`
(lien Caisse), `app/v2/_components/V2Shell.tsx` (menu), `app/v2/_lib/routes.ts`
(`cadre=caisse` reste en v1). Fichiers sanctuarisés : appelés (`adjustInventory`,
`shopifyAdminGraphQL`), jamais modifiés.

## Pièges rencontrés
- **Colonne générée `test` vue à NULL dans un trigger BEFORE** : la comparaison
  d'immutabilité bloquait des mises à jour légitimes. Colonne exclue de la comparaison.
- **Migrations écrites mais pas exécutées** : la page ticket a planté (`column … note does
  not exist`) tant que 037 n'était pas passée. Toujours lancer la migration AVANT le push
  du code qui la lit.
- **Hooks React après un retour anticipé** : page blanche (« This page couldn't load »).
  `tsc` et `next build` ne le voient pas. Tout hook avant le premier `return`.
- **Erreur affichée derrière une fenêtre modale** : la mise en attente semblait « ne pas
  réagir ». Les erreurs d'une fenêtre s'affichent DANS la fenêtre.
- **`localStorage` propre à chaque adresse de preview** : F9 ne trouvait rien sur une
  nouvelle preview. Repli sur la base.
- **Chrome ignore `autoComplete="off"`** : nom de champ aléatoire + `new-password`.
- **Vercel ne s'est pas déclenché sur un push** : un commit vide l'a relancé.
- **Un fichier partagé modifié n'a pas été commité** (annuaire) : repéré au `git status`
  d'avant merge. Toujours lire le `git status` avant `gh pr create`.

## Contrôles faits
- Base locale : 300 paniers aléatoires, zéro écart écran / base, numérotation sans trou,
  remboursements partiels jusqu'au dernier centime (avant et après 038).
- Preview : smoke test complet sur l'article de test 400001000 et des commandes de test.

## Ouvert
- **Mesure du scan à la douchette** (critère du doc 23 : sous ~1 s, sinon index nocturne
  EAN/SKU → variante). Deux scans seulement : 1,23 s à froid, 0,62 s à chaud.
- L'API Shopify 2026-10 retire `barcode` au profit de `barcodes` : l'app reste en 2026-04,
  à traiter avant la montée de version.
- Chantiers suivants : C4 (ouverture / fermeture, rapport de clôture, back-office,
  statistiques, tiroir), C2 (relais local : terminal piloté, impression directe, tiroir
  physique), C3 (sur facture QR, ticket par mail, A4).
