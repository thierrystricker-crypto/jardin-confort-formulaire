-- ============================================================================
-- Migration 040 : caisse — terminal de paiement piloté (chantier C2)
-- Date : 2026-11-30. À exécuter dans le SQL Editor Supabase (base de l'APP),
-- APRÈS 036 à 039, et AVANT de pousser le code qui la lit.
--
-- 1. caisse_terminal_operations : le JOURNAL des opérations du terminal fixe
--    (débit, reversal), en AJOUT SEUL. L'autorisation y est écrite AVANT que la
--    caisse demande la validation au terminal (transaction-finish) : un débit
--    n'est jamais engagé sans trace en base. Une ligne par événement :
--      auth          → autorisation reçue du terminal (références, marque, ticket carte)
--      valide        → débit / reversal engagé par le terminal
--      refuse_caisse → la caisse a refusé la validation : rien n'est débité
--      a_verifier    → issue incertaine : contrôler sur le terminal
--    Pas de clé étrangère vers ventes_caisse : à l'autorisation, le ticket
--    n'existe pas encore (son uuid, si : il est généré par le navigateur).
-- 2. caisse_rapport : ajoute le détail par marque de carte (carte_par_marque).
--    Les rapports déjà figés dans caisse_sessions.rapport ne changent pas.
--
-- Aucun trigger existant n'est modifié ; ventes_caisse_paiements reste immuable.
-- Aucune donnée de carte : le relais ne transmet qu'une liste blanche de champs.
-- Aucune colonne d'offres / clients / commandes_shopify / factures_winbiz
-- touchée : les 5 RPC du connecteur ne sont pas concernées.
-- ============================================================================

begin;

-- ─── 1. Journal des opérations du terminal (ajout seul) ─────────────────────
create table if not exists public.caisse_terminal_operations (
  id               bigint generated always as identity primary key,
  operation_id     text not null check (operation_id ~ '^[0-9a-f]{16}$'),  -- identifiant donné par le relais
  evt              text not null check (evt in ('auth', 'valide', 'refuse_caisse', 'a_verifier')),
  type             text not null check (type in ('debit', 'reversal')),
  serie            text not null check (serie in ('TKT', 'TEST')),
  vente_id         uuid not null,                 -- ticket en cours (débit) ou ticket d'annulation (reversal)
  position         int  not null check (position > 0),
  montant_cts      bigint not null check (montant_cts > 0),
  ref_number       text check (ref_number is null or length(ref_number) <= 20),
  trx_ref_num      text check (trx_ref_num is null or length(trx_ref_num) <= 20),
  auth_code        text check (auth_code is null or length(auth_code) <= 20),
  trx_seq_num      text check (trx_seq_num is null or length(trx_seq_num) <= 20),
  marque           text check (marque is null or length(marque) <= 60),          -- application-name
  marque_libelle   text check (marque_libelle is null or length(marque_libelle) <= 60), -- application-label
  brand_id         text check (brand_id is null or length(brand_id) <= 10),
  mode_saisie      text check (mode_saisie is null or length(mode_saisie) <= 10),
  ticket           text check (ticket is null or length(ticket) <= 4000),    -- ticket carte, numéro masqué
  engage_cts       bigint,                        -- montant engagé lu dans transaction-end
  origine_operation_id text check (origine_operation_id is null or origine_operation_id ~ '^[0-9a-f]{16}$'), -- reversal : débit annulé
  vendeur_id       bigint references public.vendeurs_caisse(id),
  vendeur_prenom   text,
  poste            text check (poste is null or length(poste) <= 60),
  created_at       timestamptz not null default now(),
  unique (operation_id, evt),                     -- un réessai réseau ne double rien
  check (evt <> 'auth' or (ref_number is not null and trx_ref_num is not null and auth_code is not null)),
  check (type <> 'reversal' or origine_operation_id is not null)
);

create index if not exists caisse_terminal_operations_vente_idx on public.caisse_terminal_operations (vente_id, position);
create index if not exists caisse_terminal_operations_origine_idx on public.caisse_terminal_operations (origine_operation_id)
  where origine_operation_id is not null;
create index if not exists caisse_terminal_operations_recent_idx on public.caisse_terminal_operations (created_at desc);

drop trigger if exists caisse_terminal_operations_immuable on public.caisse_terminal_operations;
create trigger caisse_terminal_operations_immuable
  before update or delete on public.caisse_terminal_operations
  for each row execute function public.caisse_refuser_modification();

alter table public.caisse_terminal_operations enable row level security;  -- sans policy : service_role seul

-- ─── 2. Rapport de session : + détail par marque de carte ───────────────────
-- Identique à la 039, sauf : marque et terminal lus dans carte_ref, et la clé
-- carte_par_marque (paiements pilotés seulement ; remboursements en négatif).
create or replace function public.caisse_rapport(p_session bigint)
returns jsonb language plpgsql stable as $$
declare
  v_s record;
  v_r jsonb;
begin
  select * into v_s from caisse_sessions where id = p_session;
  if not found then raise exception 'SESSION_INCONNUE'; end if;

  with t as (
    select v.*, caisse_nature(v.id) as nature from ventes_caisse v where v.session_id = p_session
  ),
  pay as (
    select t.nature, p.moyen, p.sens, p.montant_cts,
           p.carte_ref->>'terminal' as terminal,
           coalesce(nullif(p.carte_ref->>'marque_libelle', ''), nullif(p.carte_ref->>'marque', ''), 'Non renseignée') as marque,
           case when p.moyen = 'cash' then 'cash'
                when p.carte_ref->>'appareil' = 'mobile' then 'terminal_mobile'
                when p.carte_ref->>'appareil' = 'fixe' then 'terminal_fixe'
                else 'terminal' end as canal
      from t join ventes_caisse_paiements p on p.vente_id = t.id
  )
  select jsonb_build_object(
    'session_id', v_s.id,
    'serie', v_s.serie,
    'debut', v_s.ouverte_at,
    'fin', coalesce(v_s.fermee_at, now()),
    'emporter', jsonb_build_object(
      'nb_tickets', (select count(*) from t where nature = 'emporter'),
      'nb_ventes', (select count(*) from t where nature = 'emporter' and type in ('vente', 'echange')),
      'nb_retours', (select count(*) from t where nature = 'emporter' and type = 'retour'),
      'nb_annulations', (select count(*) from t where nature = 'emporter' and type = 'annulation'),
      'ca_cts', (select coalesce(sum(total_cts), 0) from t where nature = 'emporter'),
      'tva_cts', (select coalesce(sum(tva_cts), 0) from t where nature = 'emporter'),
      'par_canal', coalesce((select jsonb_object_agg(canal, montant) from (
          select canal, sum(case when sens = 'encaissement' then montant_cts else -montant_cts end) as montant
            from pay where nature = 'emporter' group by canal) x), '{}'::jsonb),
      'par_vendeur', coalesce((select jsonb_agg(jsonb_build_object('prenom', vendeur_prenom, 'nb', nb, 'ca_cts', ca) order by ca desc) from (
          select vendeur_prenom, count(*) as nb, sum(total_cts) as ca from t where nature = 'emporter' group by vendeur_prenom) x), '[]'::jsonb),
      'par_marque', coalesce((select jsonb_agg(jsonb_build_object('marque', marque, 'qty', qty, 'valeur_cts', valeur) order by valeur desc) from (
          select coalesce(case when l.type = 'shopify' then jc_marque(l.titre) end,
                          case when l.type = 'libre' then 'Articles à la volée' else 'Non identifiée' end) as marque,
                 sum(l.qty) as qty, sum(l.net_cts) as valeur
            from t join ventes_caisse_lignes l on l.vente_id = t.id
           where t.nature = 'emporter' group by 1) x), '[]'::jsonb)
    ),
    'fiche', jsonb_build_object(
      'nb_tickets', (select count(*) from t where nature = 'fiche'),
      'total_cts', (select coalesce(sum(total_cts), 0) from t where nature = 'fiche'),
      'par_canal', coalesce((select jsonb_object_agg(canal, montant) from (
          select canal, sum(case when sens = 'encaissement' then montant_cts else -montant_cts end) as montant
            from pay where nature = 'fiche' group by canal) x), '{}'::jsonb),
      'liste', coalesce((select jsonb_agg(jsonb_build_object(
            'ticket', t.numero, 'commande', l.commande_numero, 'tranche', l.tranche,
            'montant_cts', t.total_cts, 'vendeur', t.vendeur_prenom, 'date', t.payee_at) order by t.payee_at)
          from t join ventes_caisse_lignes l on l.vente_id = t.id and l.type = 'fiche'
         where t.nature = 'fiche'), '[]'::jsonb)
    ),
    -- C2 : détail par marque de carte des paiements PILOTÉS (terminal fixe via le relais),
    -- tickets à l'emporter et fiche confondus : c'est ce que totalise le terminal.
    'carte_par_marque', coalesce((select jsonb_agg(jsonb_build_object('marque', marque, 'nb', nb, 'montant_cts', montant) order by montant desc) from (
        select marque, count(*) as nb, sum(case when sens = 'encaissement' then montant_cts else -montant_cts end) as montant
          from pay where moyen = 'carte' and terminal = 'pilote' group by marque) x), '[]'::jsonb),
    'total_par_canal', coalesce((select jsonb_object_agg(canal, montant) from (
        select canal, sum(case when sens = 'encaissement' then montant_cts else -montant_cts end) as montant
          from pay group by canal) x), '{}'::jsonb),
    'especes', jsonb_build_object(
      'fond_cts', v_s.fond_cts,
      'cash_encaisse_cts', (select coalesce(sum(montant_cts), 0) from pay where canal = 'cash' and sens = 'encaissement'),
      'cash_rembourse_cts', (select coalesce(sum(montant_cts), 0) from pay where canal = 'cash' and sens = 'remboursement'),
      'apports_cts', (select coalesce(sum(montant_cts), 0) from caisse_mouvements where session_id = p_session and type = 'apport'),
      'depots_coffre_cts', (select coalesce(sum(montant_cts), 0) from caisse_mouvements where session_id = p_session and type = 'depot_coffre'),
      'sorties_cts', (select coalesce(sum(montant_cts), 0) from caisse_mouvements where session_id = p_session and type = 'sortie'),
      'attendu_cts', caisse_attendu(p_session)
    ),
    'mouvements', coalesce((select jsonb_agg(jsonb_build_object(
          'type', m.type, 'montant_cts', m.montant_cts, 'motif', m.motif, 'vendeur', m.vendeur_prenom,
          'poste', m.poste, 'compte_cts', m.compte_cts, 'attendu_cts', m.attendu_cts, 'ecart_cts', m.ecart_cts,
          'date', m.created_at) order by m.created_at)
        from caisse_mouvements m where m.session_id = p_session), '[]'::jsonb)
  ) into v_r;
  return v_r;
end;
$$;


commit;

-- ============================================================================
-- CONTRÔLES après exécution (lecture seule) :
--   select count(*) from caisse_terminal_operations;                       → 0
--   select tgname from pg_trigger where tgrelid = 'caisse_terminal_operations'::regclass and not tgisinternal;
--                                                                           → caisse_terminal_operations_immuable
--   select relrowsecurity from pg_class where relname = 'caisse_terminal_operations';  → true
--   select caisse_rapport(id) ? 'carte_par_marque' from caisse_sessions where statut = 'ouverte';  → true
-- ============================================================================
