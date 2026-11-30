-- ============================================================================
-- Migration 039 : caisse — sessions (ouverture / fermeture), mouvements
-- d'espèces, rapport de clôture, et ventes magasin dans les statistiques.
-- Date : 2026-11-30. À exécuter dans le SQL Editor Supabase (base de l'APP),
-- APRÈS 036, 037 et 038.
--
-- Règles (cadrage C4, décisions de Thierry du 29-30.11.2026) :
--   - UNE session ouverte à la fois par série (TKT = production, TEST = preview :
--     la preview et la prod partagent la base, leurs caisses ne se mélangent pas).
--   - Pas de vente sans session ouverte (RPC encaisser_vente_caisse).
--   - Fond de caisse FIXE : 1 200.– (non modifiable par les vendeurs).
--   - La fermeture fige le rapport, puis rouvre aussitôt la session suivante
--     avec le fond reporté (1 200.–, ou moins si le comptage est inférieur).
--   - Comptage par coupure. Écart > 5.– : commentaire obligatoire. Tout écart
--     non nul crée une notification.
--   - Une session fermée et un mouvement sont des PREUVES : jamais modifiés.
--   - Le rapport sépare TOUJOURS les ventes à l'emporter (chiffre d'affaires)
--     des paiements fiche (acomptes / soldes de commandes CMD-, hors CA).
--   - Statistiques : 3e source 'magasin' dans les vues ventes / ventes_lignes,
--     ventes à l'emporter seulement, série TEST exclue.
--
-- Aucune colonne d'offres / clients / commandes_shopify / factures_winbiz
-- touchée : les 5 RPC du connecteur ne sont pas concernées.
-- ============================================================================

begin;

-- ─── 1. Sessions de caisse ──────────────────────────────────────────────────
create table if not exists public.caisse_sessions (
  id                 bigint generated always as identity primary key,
  serie              text not null check (serie in ('TKT', 'TEST')),
  statut             text not null default 'ouverte' check (statut in ('ouverte', 'fermee')),
  ouverte_at         timestamptz not null default now(),
  ouverte_par        bigint references public.vendeurs_caisse(id),
  ouverte_par_prenom text,
  fond_cts           bigint not null check (fond_cts >= 0),
  fermee_at          timestamptz,
  fermee_par         bigint references public.vendeurs_caisse(id),
  fermee_par_prenom  text,
  comptage           jsonb,          -- { "100000": 1, "5000": 3, ... } (coupure en centimes → nombre)
  compte_cts         bigint,
  attendu_cts        bigint,
  ecart_cts          bigint,
  commentaire        text check (commentaire is null or length(commentaire) <= 500),
  depot_cts          bigint,
  fond_reporte_cts   bigint,
  rapport            jsonb,          -- figé à la fermeture
  check (statut = 'ouverte' or (fermee_at is not null and compte_cts is not null and rapport is not null))
);

create unique index if not exists caisse_sessions_une_ouverte
  on public.caisse_sessions (serie) where statut = 'ouverte';
create index if not exists caisse_sessions_ouverte_at_idx on public.caisse_sessions (ouverte_at desc);

-- ─── 2. Mouvements d'espèces, contrôles, tiroir (ajout seul) ────────────────
create table if not exists public.caisse_mouvements (
  id              bigint generated always as identity primary key,
  session_id      bigint not null references public.caisse_sessions(id),
  type            text not null check (type in ('depot_coffre', 'apport', 'sortie', 'controle', 'tiroir')),
  montant_cts     bigint not null default 0 check (montant_cts >= 0),
  motif           text check (motif is null or length(motif) <= 300),
  comptage        jsonb,
  compte_cts      bigint,
  attendu_cts     bigint,
  ecart_cts       bigint,
  vendeur_id      bigint references public.vendeurs_caisse(id),
  vendeur_prenom  text,
  poste           text check (poste is null or length(poste) <= 60),
  created_at      timestamptz not null default now(),
  check (type not in ('depot_coffre', 'apport', 'sortie') or montant_cts > 0),
  check (type <> 'controle' or (comptage is not null and compte_cts is not null))
);
create index if not exists caisse_mouvements_session_idx on public.caisse_mouvements (session_id, created_at);

-- ─── 3. Rattachement des ventes ─────────────────────────────────────────────
alter table public.ventes_caisse add column if not exists session_id bigint references public.caisse_sessions(id);
create index if not exists ventes_caisse_session_idx on public.ventes_caisse (session_id);

-- ─── 4. Immutabilité ────────────────────────────────────────────────────────
create or replace function public.caisse_sessions_maj_limitee()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'caisse_sessions : une session de caisse est une preuve — suppression interdite';
  end if;
  if old.statut = 'fermee' then
    raise exception 'caisse_sessions : session fermée — aucune modification (preuve)';
  end if;
  -- Une session ouverte ne change qu'une fois : sa fermeture. L'en-tête d'ouverture reste.
  if new.serie is distinct from old.serie or new.ouverte_at is distinct from old.ouverte_at
     or new.ouverte_par is distinct from old.ouverte_par or new.fond_cts is distinct from old.fond_cts then
    raise exception 'caisse_sessions : l''ouverture d''une session ne se modifie pas';
  end if;
  return new;
end;
$$;

drop trigger if exists caisse_sessions_immuable on public.caisse_sessions;
create trigger caisse_sessions_immuable
  before update or delete on public.caisse_sessions
  for each row execute function public.caisse_sessions_maj_limitee();

create or replace function public.caisse_mouvements_refuser()
returns trigger language plpgsql as $$
begin
  raise exception 'caisse_mouvements : un mouvement de caisse est une preuve — % interdit', tg_op;
end;
$$;

drop trigger if exists caisse_mouvements_immuable on public.caisse_mouvements;
create trigger caisse_mouvements_immuable
  before update or delete on public.caisse_mouvements
  for each row execute function public.caisse_mouvements_refuser();

alter table public.caisse_sessions   enable row level security;
alter table public.caisse_mouvements enable row level security;

-- ─── 5. Outils ──────────────────────────────────────────────────────────────
-- Coupures suisses admises au comptage (centimes).
create or replace function public.caisse_comptage_total(p_comptage jsonb)
returns bigint language plpgsql immutable as $$
declare
  v_k text; v_n jsonb; v_total bigint := 0;
  v_admises bigint[] := array[100000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5];
begin
  if p_comptage is null or jsonb_typeof(p_comptage) <> 'object' then raise exception 'COMPTAGE_INVALIDE'; end if;
  for v_k, v_n in select * from jsonb_each(p_comptage) loop
    if v_k !~ '^\d+$' or not (v_k::bigint = any (v_admises)) then raise exception 'COUPURE_INCONNUE'; end if;
    if jsonb_typeof(v_n) <> 'number' or (v_n::text)::numeric < 0 or (v_n::text)::numeric <> trunc((v_n::text)::numeric)
       or (v_n::text)::numeric > 100000 then
      raise exception 'COMPTAGE_INVALIDE';
    end if;
    v_total := v_total + v_k::bigint * (v_n::text)::bigint;
  end loop;
  return v_total;
end;
$$;

-- Nature comptable d'un ticket : 'fiche' (paiement de commande CMD-, hors CA)
-- ou 'emporter' (vente boutique, chiffre d'affaires). Une ligne fiche est
-- toujours seule sur son ticket.
create or replace function public.caisse_nature(p_vente uuid)
returns text language sql stable as $$
  select case when exists (select 1 from ventes_caisse_lignes l where l.vente_id = p_vente and l.type = 'fiche')
              then 'fiche' else 'emporter' end;
$$;

-- Espèces attendues dans le tiroir pour une session.
create or replace function public.caisse_attendu(p_session bigint)
returns bigint language sql stable as $$
  select s.fond_cts
       + coalesce((select sum(case when p.sens = 'encaissement' then p.montant_cts else -p.montant_cts end)
                     from ventes_caisse v join ventes_caisse_paiements p on p.vente_id = v.id
                    where v.session_id = s.id and p.moyen = 'cash'), 0)
       + coalesce((select sum(case m.type when 'apport' then m.montant_cts
                                          when 'depot_coffre' then -m.montant_cts
                                          when 'sortie' then -m.montant_cts else 0 end)
                     from caisse_mouvements m where m.session_id = s.id), 0)
  from caisse_sessions s where s.id = p_session;
$$;

-- Rapport d'une session (live si ouverte ; figé dans caisse_sessions.rapport à la fermeture).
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

-- ─── 6. Ouverture (première fois, ou après une session fermée sans suite) ───
create or replace function public.ouvrir_session_caisse(p_serie text, p_vendeur_id bigint)
returns jsonb language plpgsql as $$
declare v_v record; v_id bigint;
begin
  if p_serie not in ('TKT', 'TEST') then raise exception 'SERIE_INVALIDE'; end if;
  select id, prenom, actif into v_v from vendeurs_caisse where id = p_vendeur_id;
  if not found or not v_v.actif then raise exception 'VENDEUR_INCONNU'; end if;
  if exists (select 1 from caisse_sessions where serie = p_serie and statut = 'ouverte') then
    raise exception 'CAISSE_DEJA_OUVERTE';
  end if;
  insert into caisse_sessions (serie, ouverte_par, ouverte_par_prenom, fond_cts)
  values (p_serie, v_v.id, v_v.prenom, 120000)   -- fond FIXE : 1 200.–
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'fond_cts', 120000);
end;
$$;

-- ─── 7. Mouvement : dépôt coffre, apport, sortie, contrôle, tiroir ──────────
-- p : serie, vendeur_id, type, montant_cts?, motif?, comptage? (contrôle), poste?
create or replace function public.mouvement_caisse(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_v record; v_s bigint; v_type text := p->>'type';
  v_montant bigint := coalesce((p->>'montant_cts')::bigint, 0);
  v_compte bigint; v_attendu bigint; v_id bigint;
begin
  select id, prenom, actif into v_v from vendeurs_caisse where id = (p->>'vendeur_id')::bigint;
  if not found or not v_v.actif then raise exception 'VENDEUR_INCONNU'; end if;
  select id into v_s from caisse_sessions where serie = p->>'serie' and statut = 'ouverte' for update;
  if v_s is null then raise exception 'CAISSE_NON_OUVERTE'; end if;
  if v_type not in ('depot_coffre', 'apport', 'sortie', 'controle', 'tiroir') then raise exception 'MOUVEMENT_INVALIDE'; end if;
  if v_type in ('sortie', 'tiroir') and coalesce(trim(p->>'motif'), '') = '' then raise exception 'MOTIF_OBLIGATOIRE'; end if;

  if v_type = 'controle' then
    v_compte := caisse_comptage_total(p->'comptage');
    v_attendu := caisse_attendu(v_s);
    v_montant := 0;
  elsif v_type = 'tiroir' then
    v_montant := 0;
  elsif v_montant <= 0 then
    raise exception 'MONTANT_INVALIDE';
  end if;

  insert into caisse_mouvements (session_id, type, montant_cts, motif, comptage, compte_cts, attendu_cts, ecart_cts,
                                 vendeur_id, vendeur_prenom, poste)
  values (v_s, v_type, v_montant, nullif(left(trim(coalesce(p->>'motif', '')), 300), ''),
          case when v_type = 'controle' then p->'comptage' end, v_compte, v_attendu,
          case when v_type = 'controle' then v_compte - v_attendu end,
          v_v.id, v_v.prenom, nullif(left(trim(coalesce(p->>'poste', '')), 60), ''))
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'session_id', v_s, 'compte_cts', v_compte, 'attendu_cts', v_attendu,
                            'ecart_cts', case when v_type = 'controle' then v_compte - v_attendu end);
end;
$$;

-- ─── 8. Fermeture + réouverture immédiate ───────────────────────────────────
-- p : serie, vendeur_id, comptage, commentaire?
create or replace function public.fermer_session_caisse(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_v record; v_s record; v_compte bigint; v_attendu bigint; v_ecart bigint;
  v_fond_suivant bigint; v_depot bigint; v_rapport jsonb; v_nouvelle bigint;
  v_commentaire text := nullif(left(trim(coalesce(p->>'commentaire', '')), 500), '');
begin
  select id, prenom, actif into v_v from vendeurs_caisse where id = (p->>'vendeur_id')::bigint;
  if not found or not v_v.actif then raise exception 'VENDEUR_INCONNU'; end if;
  select * into v_s from caisse_sessions where serie = p->>'serie' and statut = 'ouverte' for update;
  if not found then raise exception 'CAISSE_NON_OUVERTE'; end if;

  v_compte  := caisse_comptage_total(p->'comptage');
  v_attendu := caisse_attendu(v_s.id);
  v_ecart   := v_compte - v_attendu;
  if abs(v_ecart) > 500 and v_commentaire is null then raise exception 'COMMENTAIRE_OBLIGATOIRE'; end if;

  -- Le fond reste dans le tiroir (1 200.–, ou tout le compté s'il est inférieur) ; le reste part en dépôt.
  v_fond_suivant := least(v_compte, 120000);
  v_depot        := v_compte - v_fond_suivant;

  v_rapport := caisse_rapport(v_s.id) || jsonb_build_object(
    'fin', now(),
    'cloture', jsonb_build_object(
      'comptage', p->'comptage', 'compte_cts', v_compte, 'attendu_cts', v_attendu, 'ecart_cts', v_ecart,
      'commentaire', v_commentaire, 'depot_cts', v_depot, 'fond_reporte_cts', v_fond_suivant,
      'fermee_par', v_v.prenom));

  update caisse_sessions set
    statut = 'fermee', fermee_at = now(), fermee_par = v_v.id, fermee_par_prenom = v_v.prenom,
    comptage = p->'comptage', compte_cts = v_compte, attendu_cts = v_attendu, ecart_cts = v_ecart,
    commentaire = v_commentaire, depot_cts = v_depot, fond_reporte_cts = v_fond_suivant, rapport = v_rapport
  where id = v_s.id;

  insert into caisse_sessions (serie, ouverte_par, ouverte_par_prenom, fond_cts)
  values (v_s.serie, v_v.id, v_v.prenom, v_fond_suivant)
  returning id into v_nouvelle;

  if v_ecart <> 0 then
    insert into notifications (type, numero_affiche, type_document, commercial, total_ttc, titre, message)
    values ('ecart_caisse', 'Session ' || v_s.id, 'Caisse', v_v.prenom, v_ecart / 100.0,
            case when v_s.serie = 'TEST' then '[TEST] ' else '' end
              || '⚠ Écart de caisse ' || case when v_ecart > 0 then '+' else '' end
              || to_char(v_ecart / 100.0, 'FM999999990.00') || ' CHF à la fermeture',
            'Fermeture par ' || v_v.prenom || ' — compté ' || to_char(v_compte / 100.0, 'FM999999990.00')
              || ', attendu ' || to_char(v_attendu / 100.0, 'FM999999990.00')
              || coalesce('. Commentaire : ' || v_commentaire, '.'));
  end if;

  return jsonb_build_object('session_fermee', v_s.id, 'session_ouverte', v_nouvelle,
                            'compte_cts', v_compte, 'attendu_cts', v_attendu, 'ecart_cts', v_ecart,
                            'depot_cts', v_depot, 'fond_reporte_cts', v_fond_suivant);
end;
$$;

revoke all on function public.ouvrir_session_caisse(text, bigint) from public, anon, authenticated;
revoke all on function public.mouvement_caisse(jsonb)              from public, anon, authenticated;
revoke all on function public.fermer_session_caisse(jsonb)         from public, anon, authenticated;
revoke all on function public.caisse_rapport(bigint)               from public, anon, authenticated;
revoke all on function public.caisse_attendu(bigint)               from public, anon, authenticated;
grant execute on function public.ouvrir_session_caisse(text, bigint) to service_role;
grant execute on function public.mouvement_caisse(jsonb)              to service_role;
grant execute on function public.fermer_session_caisse(jsonb)         to service_role;
grant execute on function public.caisse_rapport(bigint)               to service_role;
grant execute on function public.caisse_attendu(bigint)               to service_role;

-- ─── 9. RPC d'encaissement : identique à la 038, + session obligatoire ──────
create or replace function public.encaisser_vente_caisse(p jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id             uuid := (p->>'id')::uuid;
  v_serie          text := coalesce(p->>'serie', 'TKT');
  v_annee          int  := extract(year from (now() at time zone 'Europe/Zurich'))::int;
  v_vendeur_id     bigint := (p->>'vendeur_id')::bigint;
  v_vendeur        record;
  v_existant       record;
  v_l              jsonb;
  v_pay            jsonb;
  v_q              int;
  v_pu             bigint;
  v_rab            bigint;
  v_tot            bigint;
  v_brut           bigint;
  v_orig           record;
  v_deja           bigint;
  v_deja_montant   bigint;
  v_attendu        bigint;
  v_idx            int := 0;
  v_dernier_pos    int := 0;
  v_sous_total     bigint := 0;
  v_base_positive  bigint := 0;
  v_rab_panier     bigint := coalesce((p->>'rabais_panier_cts')::bigint, 0);
  v_avant          bigint;
  v_total          bigint;
  v_arrondi        bigint;
  v_tva            bigint;
  v_nb_pos         int := 0;
  v_nb_neg         int := 0;
  v_type           text;
  v_origine_id     uuid;
  v_nb_origines    int;
  v_rang           int;
  v_numero         text;
  v_pos            int := 0;
  v_reparti        bigint := 0;
  v_part           bigint;
  v_net            bigint;
  v_net_paye       bigint := 0;
  v_montant        bigint;
  v_recu           bigint;
  v_stock_statut   text;
  v_nb_retours     int := 0;
  v_nb_fiche       int := 0;
  v_fiche          jsonb;
  v_cmd            record;
  v_session_id     bigint;
begin
  -- Idempotence : un double-clic renvoie la vente déjà enregistrée.
  select id, numero into v_existant from ventes_caisse where id = v_id;
  if found then
    return jsonb_build_object('id', v_existant.id, 'numero', v_existant.numero, 'deja', true);
  end if;

  if v_serie not in ('TKT', 'TEST') then
    raise exception 'SERIE_INVALIDE';
  end if;

  select id, prenom, actif into v_vendeur from vendeurs_caisse where id = v_vendeur_id;
  if not found or not v_vendeur.actif then
    raise exception 'VENDEUR_INVALIDE';
  end if;

  if jsonb_array_length(coalesce(p->'lignes', '[]'::jsonb)) = 0 then
    raise exception 'PANIER_VIDE';
  end if;

  -- Une même ligne d'origine ne peut figurer qu'une fois dans un ticket.
  if exists (
    select 1 from jsonb_array_elements(p->'lignes') e
    where nullif(e->>'origine_vente_id', '') is not null
    group by e->>'origine_vente_id', e->>'origine_position'
    having count(*) > 1
  ) then
    raise exception 'LIGNE_ORIGINE_EN_DOUBLE';
  end if;

  -- ── Paiement fiche (038) : une seule ligne « fiche », jamais mêlée à des articles ──
  select count(*) into v_nb_fiche from jsonb_array_elements(p->'lignes') e where e->>'type' = 'fiche';
  if v_nb_fiche > 0 then
    if jsonb_array_length(p->'lignes') > 1 then raise exception 'FICHE_SEULE_SUR_LE_TICKET'; end if;
    if coalesce((p->>'rabais_panier_cts')::bigint, 0) <> 0 then raise exception 'PAS_DE_RABAIS_SUR_UNE_FICHE'; end if;
    v_fiche := p->'lignes'->0;
    if abs((v_fiche->>'qty')::int) <> 1
       or coalesce((v_fiche->>'rabais_ligne_cts')::bigint, 0) <> 0
       or (v_fiche->>'prix_unitaire_cts')::bigint <= 0
       or (v_fiche->>'prix_unitaire_cts')::bigint % 5 <> 0 then
      raise exception 'LIGNE_FICHE_INVALIDE';
    end if;
    if coalesce(v_fiche->>'tranche', '') not in ('acompte', 'solde') then raise exception 'TRANCHE_INVALIDE'; end if;
    -- Seules les COMMANDES (CMD-) : relues ici, par slug, jamais par numéro seul
    -- (numero_affiche n'est pas unique).
    select slug, numero_affiche, type_document into v_cmd
      from offres where slug = v_fiche->>'commande_slug';
    if not found
       or v_cmd.type_document is distinct from 'Commande'
       or v_cmd.numero_affiche is distinct from v_fiche->>'commande_numero'
       or v_cmd.numero_affiche not like 'CMD-%' then
      raise exception 'COMMANDE_INVALIDE';
    end if;
    if (v_fiche->>'qty')::int < 0 and nullif(v_fiche->>'origine_vente_id', '') is null then
      raise exception 'REMBOURSEMENT_FICHE_SANS_TICKET';
    end if;
  end if;

  -- ── Passe 1 : contrôle des lignes ──
  for v_l in select value from jsonb_array_elements(p->'lignes') loop
    v_idx  := v_idx + 1;
    v_q    := (v_l->>'qty')::int;
    v_pu   := (v_l->>'prix_unitaire_cts')::bigint;
    v_rab  := coalesce((v_l->>'rabais_ligne_cts')::bigint, 0);
    v_tot  := (v_l->>'total_ligne_cts')::bigint;
    v_brut := v_q::bigint * v_pu;

    if v_q is null or v_q = 0 then raise exception 'QTE_INVALIDE'; end if;
    if v_tot is distinct from v_brut - v_rab then raise exception 'TOTAL_LIGNE_INCOHERENT'; end if;

    -- Le rabais réduit la ligne, jamais au-delà de son montant brut.
    if v_q > 0 and (v_rab < 0 or v_rab > v_brut) then raise exception 'RABAIS_LIGNE_INVALIDE'; end if;
    if v_q < 0 and (v_rab > 0 or v_rab < v_brut) then raise exception 'RABAIS_LIGNE_INVALIDE'; end if;

    if v_q > 0 then
      v_nb_pos := v_nb_pos + 1;
      v_base_positive := v_base_positive + v_tot;
      if v_tot > 0 then v_dernier_pos := v_idx; end if;   -- absorbera le reste du rabais panier

      -- Garde-fou : ligne vendue à 0.– (prix oublié ou rabais 100 %).
      if v_tot = 0 and not coalesce((v_l->>'prix_zero_confirme')::boolean, false) then
        raise exception 'PRIX_ZERO_NON_CONFIRME';
      end if;

      -- Garde-fou stock : DENY en rupture → confirmation exigée.
      if v_l->>'inventory_policy' = 'DENY'
         and (v_l->>'stock_au_moment') is not null
         and v_q > (v_l->>'stock_au_moment')::int
         and not coalesce((v_l->>'hors_stock_confirme')::boolean, false) then
        raise exception 'HORS_STOCK_NON_CONFIRME';
      end if;
    else
      v_nb_neg := v_nb_neg + 1;

      if nullif(v_l->>'origine_vente_id', '') is not null then
        -- Retour AVEC ticket : verrou sur la vente d'origine (deux postes ne
        -- remboursent pas deux fois), même série, pas plus que vendu, au net payé.
        perform 1 from ventes_caisse
          where id = (v_l->>'origine_vente_id')::uuid and serie = v_serie
          for update;
        if not found then raise exception 'TICKET_ORIGINE_INTROUVABLE'; end if;

        select l.qty, l.net_cts, l.prix_unitaire_cts, l.type, l.shopify_variant_id, l.commande_slug
          into v_orig
          from ventes_caisse_lignes l
          where l.vente_id = (v_l->>'origine_vente_id')::uuid
            and l.position = (v_l->>'origine_position')::int;
        if not found or v_orig.qty <= 0 then raise exception 'LIGNE_ORIGINE_INVALIDE'; end if;

        if v_orig.type <> (v_l->>'type')
           or v_orig.shopify_variant_id is distinct from nullif(v_l->>'shopify_variant_id', '')
           or v_orig.commande_slug is distinct from nullif(v_l->>'commande_slug', '') then
          raise exception 'ARTICLE_DIFFERENT_DE_L_ORIGINE';
        end if;

        select coalesce(-sum(r.qty), 0), coalesce(-sum(r.total_ligne_cts), 0)
          into v_deja, v_deja_montant
          from ventes_caisse_lignes r
          where r.origine_vente_id = (v_l->>'origine_vente_id')::uuid
            and r.origine_position = (v_l->>'origine_position')::int;
        if v_deja + abs(v_q) > v_orig.qty then raise exception 'RETOUR_SUPERIEUR_AU_VENDU'; end if;

        if v_pu <> v_orig.prix_unitaire_cts then raise exception 'PRIX_RETOUR_DIFFERENT_DE_L_ORIGINE'; end if;
        if v_deja + abs(v_q) = v_orig.qty then
          -- Dernier retour sur cette ligne : on rend exactement ce qui reste,
          -- pour que la somme des retours partiels égale le net payé au centime.
          v_attendu := -(v_orig.net_cts - v_deja_montant);
        else
          v_attendu := -round(v_orig.net_cts::numeric * abs(v_q) / v_orig.qty)::bigint;
        end if;
        if v_tot <> v_attendu then raise exception 'MONTANT_RETOUR_INCORRECT (attendu %)', v_attendu; end if;
      else
        -- Retour SANS ticket : motif obligatoire.
        if length(trim(coalesce(v_l->>'motif_retour', ''))) < 3 then
          raise exception 'MOTIF_RETOUR_OBLIGATOIRE';
        end if;
      end if;
    end if;

    v_sous_total := v_sous_total + v_tot;
  end loop;

  -- ── Totaux : la base fait foi ──
  -- Le rabais panier ne porte que sur les lignes vendues, jamais sur les retours.
  if v_rab_panier < 0 or v_rab_panier > greatest(v_base_positive, 0) then
    raise exception 'RABAIS_PANIER_INVALIDE';
  end if;

  v_avant   := v_sous_total - v_rab_panier;
  v_total   := (round(v_avant::numeric / 5) * 5)::bigint;
  v_arrondi := v_total - v_avant;
  v_tva     := round(v_total::numeric * 0.081 / 1.081)::bigint;

  if (p->>'total_attendu_cts')::bigint is distinct from v_total then
    raise exception 'TOTAL_DIFFERENT (base %, écran %)', v_total, p->>'total_attendu_cts';
  end if;

  v_type := case
    when v_nb_fiche > 0 and v_nb_neg = 0 then 'paiement_fiche'
    when v_nb_neg = 0 then 'vente'
    when v_nb_pos = 0 then 'retour'
    else 'echange'
  end;

  select count(distinct e->>'origine_vente_id'), min(e->>'origine_vente_id')::uuid
    into v_nb_origines, v_origine_id
    from jsonb_array_elements(p->'lignes') e
    where nullif(e->>'origine_vente_id', '') is not null;
  if v_nb_origines <> 1 then v_origine_id := null; end if;

  if coalesce((p->>'annulation')::boolean, false) then
    if v_type <> 'retour' or v_origine_id is null then raise exception 'ANNULATION_INVALIDE'; end if;
    v_type := 'annulation';
  end if;

  -- ── Paiements : contrôle avant toute écriture ──
  for v_pay in select value from jsonb_array_elements(coalesce(p->'paiements', '[]'::jsonb)) loop
    v_montant := (v_pay->>'montant_cts')::bigint;
    if v_montant is null or v_montant <= 0 then raise exception 'PAIEMENT_INVALIDE'; end if;
    if v_pay->>'sens' = 'encaissement' then
      v_net_paye := v_net_paye + v_montant;
    elsif v_pay->>'sens' = 'remboursement' then
      v_net_paye := v_net_paye - v_montant;
    else
      raise exception 'PAIEMENT_SENS_INVALIDE';
    end if;
  end loop;
  if v_net_paye <> v_total then
    raise exception 'PAIEMENTS_DIFFERENTS_DU_TOTAL (payé %, total %)', v_net_paye, v_total;
  end if;

  -- ── Numéro : attribué ICI, dans la transaction ; annulée = numéro non consommé ──
  insert into caisse_compteurs (serie, annee, dernier) values (v_serie, v_annee, 1)
    on conflict (serie, annee) do update set dernier = caisse_compteurs.dernier + 1
    returning dernier into v_rang;

  v_numero := case when v_serie = 'TEST' then 'TKT-TEST-' else 'TKT-' end
              || v_annee::text || '-' || lpad(v_rang::text, 5, '0');

  v_stock_statut := case
    when exists (
      select 1 from jsonb_array_elements(p->'lignes') e
      where e->>'type' = 'shopify' and (e->>'qty')::int > 0
    ) then 'a_faire'
    else 'sans_objet'
  end;

  -- ── Session de caisse (039) : pas de vente sans caisse ouverte ──
  select id into v_session_id from caisse_sessions
   where serie = v_serie and statut = 'ouverte'
   for share;
  if v_session_id is null then raise exception 'CAISSE_NON_OUVERTE'; end if;

  insert into ventes_caisse (
    session_id,
    id, numero, serie, annee, rang, type, vente_origine_id,
    vendeur_id, vendeur_prenom, client_id, client_snapshot,
    sous_total_cts, rabais_panier_cts, rabais_panier_pct, arrondi_cts,
    total_cts, tva_taux, tva_cts, stock_statut, note
  ) values (
    v_session_id,
    v_id, v_numero, v_serie, v_annee, v_rang, v_type, v_origine_id,
    v_vendeur.id, v_vendeur.prenom,
    nullif(p->>'client_id', '')::bigint, p->'client_snapshot',
    v_sous_total, v_rab_panier, nullif(p->>'rabais_panier_pct', '')::numeric, v_arrondi,
    v_total, 8.10, v_tva, v_stock_statut,
    nullif(left(trim(coalesce(p->>'note', '')), 500), '')
  );

  -- ── Passe 2 : lignes, avec le net (rabais panier réparti au prorata) ──
  for v_l in select value from jsonb_array_elements(p->'lignes') loop
    v_pos := v_pos + 1;
    v_q   := (v_l->>'qty')::int;
    v_tot := (v_l->>'total_ligne_cts')::bigint;

    if v_q > 0 and v_rab_panier > 0 and v_tot > 0 then
      if v_pos = v_dernier_pos then
        v_part := v_rab_panier - v_reparti;   -- la dernière ligne payante absorbe le reste d'arrondi
      else
        v_part := round(v_rab_panier::numeric * v_tot / v_base_positive)::bigint;
      end if;
      v_reparti := v_reparti + v_part;
      v_net := v_tot - v_part;
    else
      v_net := v_tot;
    end if;

    insert into ventes_caisse_lignes (
      vente_id, position, type, shopify_variant_id, product_id, sku, barcode,
      titre, variante_titre, qty, prix_unitaire_cts, compare_at_cts,
      rabais_ligne_cts, total_ligne_cts, net_cts, inventory_policy,
      stock_au_moment, hors_stock_confirme, prix_zero_confirme,
      origine_vente_id, origine_position, motif_retour, commentaire,
      commande_slug, commande_numero, tranche
    ) values (
      v_id, v_pos, v_l->>'type',
      nullif(v_l->>'shopify_variant_id', ''), nullif(v_l->>'product_id', ''),
      nullif(v_l->>'sku', ''), nullif(v_l->>'barcode', ''),
      v_l->>'titre', nullif(v_l->>'variante_titre', ''),
      v_q, (v_l->>'prix_unitaire_cts')::bigint, nullif(v_l->>'compare_at_cts', '')::bigint,
      coalesce((v_l->>'rabais_ligne_cts')::bigint, 0), v_tot, v_net,
      nullif(v_l->>'inventory_policy', ''), nullif(v_l->>'stock_au_moment', '')::int,
      coalesce((v_l->>'hors_stock_confirme')::boolean, false),
      coalesce((v_l->>'prix_zero_confirme')::boolean, false),
      nullif(v_l->>'origine_vente_id', '')::uuid, nullif(v_l->>'origine_position', '')::int,
      nullif(trim(coalesce(v_l->>'motif_retour', '')), ''),
      nullif(left(trim(coalesce(v_l->>'commentaire', '')), 300), ''),
      case when v_l->>'type' = 'fiche' then v_l->>'commande_slug' end,
      case when v_l->>'type' = 'fiche' then v_l->>'commande_numero' end,
      case when v_l->>'type' = 'fiche' then v_l->>'tranche' end
    );

    -- Retour : JAMAIS d'incrément Shopify. File « à remettre en stock ».
    -- (Une ligne « fiche » n'est pas un article : rien à remettre en stock.)
    if v_q < 0 and v_l->>'type' <> 'fiche' then
      v_nb_retours := v_nb_retours + 1;
      insert into stock_remises_attente (
        commande_slug, numero_affiche, version_num, sku, product_title,
        variant_id, quantity, inventory_policy, status, retire_par, note, is_shopify
      ) values (
        v_numero, v_numero, null,
        coalesce(nullif(v_l->>'sku', ''), '(à la volée)'),
        v_l->>'titre' || coalesce(' / ' || nullif(v_l->>'variante_titre', ''), ''),
        nullif(v_l->>'shopify_variant_id', ''), abs(v_q),
        nullif(v_l->>'inventory_policy', ''), 'a_remettre', v_vendeur.prenom,
        case when v_serie = 'TEST' then '[TEST] ' else '' end
          || 'Retour caisse'
          || coalesce(' — ' || nullif(trim(coalesce(v_l->>'motif_retour', '')), ''), ''),
        (v_l->>'type') = 'shopify'
      );
    end if;
  end loop;

  -- ── Paiements ──
  v_pos := 0;
  for v_pay in select value from jsonb_array_elements(coalesce(p->'paiements', '[]'::jsonb)) loop
    v_pos := v_pos + 1;
    v_montant := (v_pay->>'montant_cts')::bigint;
    v_recu := nullif(v_pay->>'recu_cts', '')::bigint;
    insert into ventes_caisse_paiements (
      vente_id, position, moyen, sens, montant_cts, recu_cts, rendu_cts, simule, carte_ref
    ) values (
      v_id, v_pos, v_pay->>'moyen', v_pay->>'sens', v_montant,
      v_recu, case when v_recu is not null then v_recu - v_montant end,
      coalesce((v_pay->>'simule')::boolean, false), v_pay->'carte_ref'
    );
  end loop;

  -- ── Notification de retour ──
  if v_nb_retours > 0 then
    insert into notifications (type, numero_affiche, type_document, commercial, total_ttc, titre, message, client_nom)
    values (
      'retour_caisse', v_numero, 'Ticket', v_vendeur.prenom, v_total / 100.0,
      case when v_serie = 'TEST' then '[TEST] ' else '' end
        || '↩ Retour caisse ' || v_numero || ' — ' || v_nb_retours || ' ligne(s) à remettre en stock',
      'Articles à contrôler puis remettre en stock à la main dans Shopify (Stock à remettre).',
      p->'client_snapshot'->>'nom'
    );
  end if;

  -- ── Notification d'un paiement fiche (ou de son annulation) ──
  if v_nb_fiche > 0 then
    insert into notifications (type, offre_slug, numero_affiche, type_document, commercial, total_ttc, titre, message, client_nom)
    values (
      'paiement_caisse', v_fiche->>'commande_slug', v_fiche->>'commande_numero', 'Commande', v_vendeur.prenom, v_total / 100.0,
      case when v_serie = 'TEST' then '[TEST] ' else '' end
        || case when v_total < 0 then '↩ Paiement caisse annulé ' else '💳 Paiement encaissé en caisse ' end
        || (v_fiche->>'commande_numero') || ' — CHF ' || to_char(v_total / 100.0, 'FM999999990.00')
        || ' (' || case when (v_fiche->>'tranche') = 'solde' then 'solde' else 'acompte' end || ')',
      'Ticket ' || v_numero || ' — vendeur ' || v_vendeur.prenom || '.',
      p->'client_snapshot'->>'nom'
    );
  end if;

  return jsonb_build_object(
    'id', v_id, 'numero', v_numero, 'deja', false, 'type', v_type,
    'total_cts', v_total, 'tva_cts', v_tva, 'arrondi_cts', v_arrondi,
    'stock_statut', v_stock_statut
  );
end;
$$;

revoke all on function public.encaisser_vente_caisse(jsonb) from public, anon, authenticated;
grant execute on function public.encaisser_vente_caisse(jsonb) to service_role;

-- ─── 10. Statistiques : 3e source 'magasin' ─────────────────────────────────
-- Ventes à l'emporter seulement (jamais les paiements fiche, même annulés),
-- série TEST exclue. vente_id est un bigint dans ces vues : on prend
-- -(année × 1 000 000 + rang), négatif pour ne jamais rencontrer un id d'offre
-- ou de commande Shopify (count(distinct vente_id) mélange les sources).
-- Un retour ou une annulation compte comme une ligne de CA négative.
create or replace view public.ventes with (security_invoker = on) as
 SELECT 'app'::text AS source,
    o.id AS vente_id,
    o.created_at AS date_vente,
    COALESCE(o.total_ttc, 0::numeric) AS ca,
    COALESCE(o.nb_articles, 0)::numeric AS nb_articles,
    COALESCE(NULLIF(TRIM(BOTH FROM o.commercial), ''::text), '— Non assigné'::text) AS commercial,
    o.numero_affiche AS numero,
    o.slug
   FROM offres o
  WHERE o.type_document = 'Commande'::text AND (COALESCE(o.statut, 'En cours'::text) <> ALL (ARRAY['Refusée'::text, 'Abandonnée'::text, 'Refusee'::text, 'Abandonnee'::text]))
UNION ALL
 SELECT 'shopify'::text AS source,
    c.id AS vente_id,
    c.created_at_shopify AS date_vente,
    COALESCE(c.total_price, 0::numeric) AS ca,
    COALESCE(a.q, 0::numeric) AS nb_articles,
    NULL::text AS commercial,
    c.shopify_order_name AS numero,
    NULL::text AS slug
   FROM commandes_shopify c
     LEFT JOIN ( SELECT commandes_shopify_articles.commande_id,
            sum(COALESCE(commandes_shopify_articles.qty, 0::numeric)) AS q
           FROM commandes_shopify_articles
          GROUP BY commandes_shopify_articles.commande_id) a ON a.commande_id = c.id
  WHERE c.cancelled_at IS NULL AND COALESCE(c.test, false) = false
UNION ALL
 SELECT 'magasin'::text AS source,
    -(v.annee::bigint * 1000000 + v.rang) AS vente_id,
    v.payee_at AS date_vente,
    round(v.total_cts::numeric / 100, 2) AS ca,
    COALESCE((SELECT sum(l.qty) FROM ventes_caisse_lignes l WHERE l.vente_id = v.id), 0)::numeric AS nb_articles,
    v.vendeur_prenom AS commercial,
    v.numero,
    NULL::text AS slug
   FROM ventes_caisse v
  WHERE v.serie = 'TKT'
    AND NOT EXISTS (SELECT 1 FROM ventes_caisse_lignes f WHERE f.vente_id = v.id AND f.type = 'fiche');

create or replace view public.ventes_lignes with (security_invoker = on) as
 SELECT 'app'::text AS source,
    o.id AS vente_id,
    o.created_at AS date_vente,
    a.sku,
    a.titre,
    a.marque,
    a.type_ligne,
    COALESCE(a.qty, 0::numeric) AS qty,
    COALESCE(a.qty, 0::numeric) * COALESCE(a.prix_unitaire, 0::numeric) - COALESCE(a.remise_ligne, 0::numeric) AS valeur,
    a.marque_presumee
   FROM offres o
     JOIN offres_articles a ON a.offre_id = o.id
  WHERE o.type_document = 'Commande'::text AND (COALESCE(o.statut, 'En cours'::text) <> ALL (ARRAY['Refusée'::text, 'Abandonnée'::text, 'Refusee'::text, 'Abandonnee'::text]))
UNION ALL
 SELECT 'shopify'::text AS source,
    c.id AS vente_id,
    c.created_at_shopify AS date_vente,
    a.sku,
    a.titre,
    a.marque,
    'product'::text AS type_ligne,
    COALESCE(a.qty, 0::numeric) AS qty,
    COALESCE(a.qty, 0::numeric) * COALESCE(a.prix_unitaire, 0::numeric) AS valeur,
    a.marque AS marque_presumee
   FROM commandes_shopify c
     JOIN commandes_shopify_articles a ON a.commande_id = c.id
  WHERE c.cancelled_at IS NULL AND COALESCE(c.test, false) = false
UNION ALL
 SELECT 'magasin'::text AS source,
    -(v.annee::bigint * 1000000 + v.rang) AS vente_id,
    v.payee_at AS date_vente,
    l.sku,
    l.titre,
    CASE WHEN l.type = 'shopify' THEN jc_marque(l.titre) END AS marque,
    CASE WHEN l.type = 'shopify' THEN 'product' ELSE 'custom' END AS type_ligne,
    l.qty::numeric AS qty,
    round(l.net_cts::numeric / 100, 2) AS valeur,
    jc_marque(l.titre) AS marque_presumee
   FROM ventes_caisse v
     JOIN ventes_caisse_lignes l ON l.vente_id = v.id
  WHERE v.serie = 'TKT'
    AND NOT EXISTS (SELECT 1 FROM ventes_caisse_lignes f WHERE f.vente_id = v.id AND f.type = 'fiche');

commit;

-- ============================================================================
-- CONTRÔLES après exécution (lecture seule) :
--   select count(*) from caisse_sessions;                         → 0 (aucune session : la caisse est BLOQUÉE
--                                                                    jusqu'à la première ouverture dans /caisse)
--   select source, count(*) from ventes group by 1 order by 1;    → app, magasin, shopify
--   select * from stats_totaux('magasin', now() - interval '7 days', now());
-- ============================================================================
