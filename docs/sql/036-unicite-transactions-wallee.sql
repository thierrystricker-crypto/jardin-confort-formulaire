-- 036 — Unicité des transactions Wallee vivantes
-- 14.12.2026
--
-- POURQUOI
-- Le 13.12.2026, un seul clic a créé DEUX transactions Wallee sur CMD-81041,
-- à 122 ms d'écart (642528489 et 642528491). Le garde-fou applicatif de
-- app/api/wallee-transactions/route.ts lit les transactions existantes, PUIS
-- appelle Wallee (~1,5 s), PUIS insère. Deux requêtes concurrentes passent
-- donc toutes les deux la lecture avant que l'une ait inséré.
--
-- Deux QR-factures pour une même commande = deux références QRR distinctes
-- pour un seul montant dû : la réconciliation devient fausse sans prévenir.
-- C'est le préalable au déclenchement automatique par webhook, qui peut se
-- rejouer (pg_net réessaie).
--
-- CE QUE FAIT L'INDEX
-- Au plus UNE transaction vivante par (commande_slug, mode, tranche).
-- « Vivante » = tout sauf un échec terminal. Une transaction FAILED, VOIDED
-- ou DECLINE n'occupe donc pas la place : on peut recréer après un échec,
-- exactement comme le fait déjà ETATS_ECHEC côté applicatif.
--
-- Vérifié avant création : aucun doublon existant (requête du 14.12.2026).

create unique index if not exists transactions_wallee_vivante_uniq
  on public.transactions_wallee (commande_slug, mode, tranche)
  where state not in ('FAILED', 'VOIDED', 'DECLINE');

comment on index public.transactions_wallee_vivante_uniq is
  'Au plus une transaction Wallee vivante par (commande, mode, tranche). Garantit en base ce que le garde-fou applicatif ne peut pas garantir seul : entre sa lecture et son insertion il y a un appel réseau à Wallee.';
