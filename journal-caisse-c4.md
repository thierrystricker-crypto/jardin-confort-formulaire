# Journal — Caisse boutique, chantier C4 (caisse et compta)

> Session du 29–30.11.2026. Branche `feature/caisse-c4`, PR #89, merge `ea94797` dans `main`,
> déployé en production le 30.11.2026. Correctif préalable : PR #88 (séparation CA / paiements
> fiche dans « Derniers tickets »). Cadrage de référence : doc 23 du Projet claude.ai.
> Ce journal n'illustre qu'avec des numéros de document.

## Règle comptable (demande de la comptable)

- **Ventes à l'emporter** = chiffre d'affaires de la boutique (TVA 8,1 % incluse).
- **Paiements fiche** (acomptes et soldes de commandes CMD-) = **hors CA** : la commande est
  déjà comptée côté formulaire. Un retour ou une annulation prend la nature de son ticket
  d'origine. Cette séparation vaut partout : « Derniers tickets », rapport Z, journal, CSV,
  statistiques, résumé du dashboard.

## Décisions (Thierry, 29.11.2026)

1. Une seule session de caisse **par série** (TKT en prod, TEST en preview), partagée par tous
   les postes. Le tiroir ne s'ouvre que depuis le poste « comptoir » (jamais à distance).
2. Ventes **bloquées** tant que la caisse n'est pas ouverte.
3. Comptage **par coupure**.
4. N'importe quel vendeur peut fermer ; commentaire obligatoire si |écart| > 5.– ; notification
   en cas d'écart.
5. Fond **fixe** de 1 200.– (non modifiable).
6. Pas de saisie des totaux du terminal : le rapport Z donne les totaux par canal, à comparer
   à la main au relevé du terminal.
7. Statistiques tout de suite.
- Contexte : fermeture ≈ une fois par mois (paiement carte majoritaire), grosses coupures
  montées au coffre entre deux. D'où une fermeture très simple, confiable à un vendeur.

## Ce qui est livré

**Base (SQL Editor, à la main) — `039-caisse-sessions.sql`, exécutée le 30.11.2026**
- `caisse_sessions` (une seule ouverte par série, index unique partiel), `caisse_mouvements`
  (`depot_coffre`, `apport`, `sortie`, `controle`, `tiroir`), `ventes_caisse.session_id`.
- Immutabilité : session fermée figée, en-tête d'ouverture fixe, mouvements en ajout seul.
- RPC (service_role seul) : `ouvrir_session_caisse`, `mouvement_caisse`,
  `fermer_session_caisse` (verrou, rapport figé, réouverture immédiate avec le fond reporté =
  min(compté, 1 200.–), le reste en dépôt coffre, notification `ecart_caisse`),
  `caisse_rapport`, `caisse_attendu`, `caisse_comptage_total`, `caisse_nature`.
- `encaisser_vente_caisse` recopiée de la 038 + `CAISSE_NON_OUVERTE` et rattachement à la session.
- Vues `ventes` / `ventes_lignes` : 3ᵉ source `magasin` (série TKT, sans les tickets qui
  contiennent une ligne fiche). `vente_id = -(année × 1 000 000 + rang)`, négatif pour ne
  jamais croiser un id d'offre ou de commande Shopify.
- Aucune colonne d'`offres`, `clients`, `commandes_shopify` ou `factures_winbiz` touchée :
  les 5 RPC du connecteur ne sont pas concernées. `stats_commandes_periode` n'est pas modifiée.
- Après exécution, la session TKT n°1 a été ouverte par SQL (`ouvrir_session_caisse`) pour
  que la prod, encore en code C1, continue d'encaisser jusqu'au merge.

**Écrans**
- `/caisse` : écran bloquant « Caisse non ouverte » ; bouton 🗄 Caisse (`GestionCaisse`) :
  contrôle de caisse (comptage sans fermer), dépôt coffre, apport, sortie (motif obligatoire),
  ouverture du tiroir (poste comptoir seulement, motif), fermeture (comptage → aperçu de
  l'écart → commentaire → rapport Z). Composant `Comptage` (billets / pièces, Entrée = suivant).
- `/caisse/bon` : bon à signer 80 mm (comme CashFlow) pour dépôt coffre, sortie, apport ;
  référence `M-<id>`. Imprimé d'office sur le poste comptoir (le pilote Star ouvre le tiroir à
  l'impression) ; ouvert sans impression ailleurs.
- `/caisse/rapport/[id]` : rapport Z (session fermée, figé) ou X (session ouverte, admin seul).
- `/caisse/journal` (admin) : par défaut depuis la dernière ouverture (session en cours,
  chiffres provisoires) ; sinon sessions fermées sur une période. Exports CSV : sessions,
  paiements fiche, mouvements (séparateur `;`, BOM UTF-8).
- Statistiques : source « Caisse boutique » ; « Tout cumulé » l'inclut. Tableau par conseiller
  pour la caisse, et ajout de la caisse au résumé « par commercial » du dashboard
  (`/api/stats/summary`). Le prénom du vendeur de caisse est rattaché au nom complet du
  formulaire (`lib/stats-commerciaux.ts`, noms lus en base, jamais écrits dans le code).
- Paiement fiche : un numéro seul (`80666`) est lu comme `CMD-80666`.

**Réglages par poste (localStorage)** : `jc-caisse-poste-comptoir`, `jc-caisse-nom-poste`,
posés par un administrateur dans 🗄 Caisse.

## Pièges rencontrés

- Copie vers le disque : un fichier réécrit sous le même nom de transit a été recopié dans
  son ANCIENNE version (cache). Toujours un nouveau nom de transit, puis vérifier la taille
  sur le disque.
- `app/api/stats/summary/route.ts` était stocké en CRLF dans le dépôt : le premier commit l'a
  normalisé en LF (diff apparent de tout le fichier ; vrai diff = 67 lignes, vérifié avec
  `--ignore-cr-at-eol`).
- Lancer une migration qui exige une session ouverte AVANT le merge du code qui sait l'ouvrir
  bloque la prod : ouvrir la session par SQL dans la foulée.
- La preview écrit dans la vraie base : tickets, sessions, mouvements et notifications de la
  série TEST restent (preuves, non supprimables) ; une vente d'article réel décrémente le vrai
  stock Shopify, même en série TEST.

## Reste ouvert

- Correction d'une session fermée par un administrateur (correction tracée) : non faite.
- Vérifier sur le PC comptoir le réglage du pilote Star « ouvrir le tiroir à chaque impression »
  et cocher « Poste comptoir » sur l'adresse de prod.
- Mesure du scan à la douchette ; `barcode` déprécié dans l'API Shopify 2026-10 ; fiche
  « Test Caisse » à supprimer (hérités de C1).
