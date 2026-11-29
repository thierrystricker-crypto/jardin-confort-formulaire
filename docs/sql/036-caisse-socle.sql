-- ============================================================================
-- Migration 036 : caisse boutique — socle de la vente (chantier C1)
-- Date : 2026-11-29
-- À exécuter dans le SQL Editor Supabase (projet de l'APPLICATION).
--
-- Ce que fait cette migration :
--   - crée 7 tables NEUVES, toutes préfixées vendeurs_caisse / caisse_ / ventes_caisse ;
--   - crée la RPC encaisser_vente_caisse(p jsonb), seule porte d'écriture d'une vente ;
--   - n'ALTÈRE aucune table existante. Elle ÉCRIT (insert seulement) dans
--     stock_remises_attente (retours) et notifications (retour_caisse), dont les
--     colonnes ont été relevées le 29.11.2026.
--   - offres / clients / commandes_shopify / factures_winbiz : aucune colonne
--     touchée → les 5 RPC du connecteur ne sont pas concernées. Seule une clé
--     étrangère pointe vers clients(id), en ON DELETE SET NULL.
--
-- Règles portées par la base (et non par le seul code) :
--   - numérotation TKT-AAAA-NNNNN attribuée AU PAIEMENT, par compteur (pas de
--     séquence : une séquence saute un numéro à chaque transaction annulée) ;
--     série TEST séparée (TKT-TEST-AAAA-NNNNN) pour les essais en preview ;
--   - montants en CENTIMES entiers, TTC ; total arrondi aux 5 centimes ;
--     TVA 8,1 % calculée sur le total FINAL arrondi ;
--   - une vente payée est une PREUVE : lignes, paiements et impressions ne se
--     modifient ni ne se suppriment ; sur ventes_caisse seul stock_statut bouge ;
--   - un retour ne rend jamais plus que ce qui a été vendu, au net réellement payé ;
--   - un retour n'incrémente JAMAIS Shopify : il part dans stock_remises_attente.
-- ============================================================================

begin;

-- ─── 1. Vendeurs ─────────────────────────────────────────────────────────────
-- Le code à 4 chiffres est haché par l'application (scrypt + sel) ; il n'est
-- jamais stocké ni renvoyé en clair. code_hash NULL = code pas encore défini.
create table public.vendeurs_caisse (
  id              bigint generated always as identity primary key,
  prenom          text not null unique check (length(trim(prenom)) >= 2),
  code_hash       text,
  admin           boolean not null default false,
  actif           boolean not null default true,
  essais_echoues  int not null default 0 check (essais_echoues >= 0),
  bloque_jusqua   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

insert into public.vendeurs_caisse (prenom, admin) values
  ('Thierry', true),
  ('Michel', false),
  ('Fabian', false),
  ('Alejandro', false),
  ('Brice', false),
  ('Sabrina', false);

-- ─── 2. Compteurs de numérotation (une ligne par série et par année) ─────────
create table public.caisse_compteurs (
  serie    text not null check (serie in ('TKT', 'TEST')),
  annee    int  not null check (annee between 2026 and 2100),
  dernier  int  not null default 0 check (dernier >= 0),
  primary key (serie, annee)
);

-- ─── 3. Ventes (tickets payés) ───────────────────────────────────────────────
create table public.ventes_caisse (
  id                 uuid primary key,              -- fourni par le navigateur : anti double-clic
  numero             text not null unique,          -- TKT-2026-00001 / TKT-TEST-2026-00001
  serie              text not null check (serie in ('TKT', 'TEST')),
  annee              int  not null,
  rang               int  not null check (rang > 0),
  test               boolean generated always as (serie = 'TEST') stored,
  type               text not null check (type in ('vente', 'retour', 'echange', 'annulation')),
  vente_origine_id   uuid references public.ventes_caisse(id),
  vendeur_id         bigint not null references public.vendeurs_caisse(id),
  vendeur_prenom     text not null,
  client_id          bigint references public.clients(id) on delete set null,
  client_snapshot    jsonb,                         -- nom / société / e-mail figés au paiement
  sous_total_cts     bigint not null,               -- somme des total_ligne_cts
  rabais_panier_cts  bigint not null default 0 check (rabais_panier_cts >= 0),
  rabais_panier_pct  numeric(5,2) check (rabais_panier_pct is null or (rabais_panier_pct > 0 and rabais_panier_pct <= 100)),
  arrondi_cts        bigint not null check (arrondi_cts between -2 and 2),
  total_cts          bigint not null check (total_cts % 5 = 0),
  tva_taux           numeric(4,2) not null default 8.10,
  tva_cts            bigint not null,
  stock_statut       text not null check (stock_statut in ('a_faire', 'fait', 'partiel', 'erreur', 'sans_objet')),
  stock_maj_at       timestamptz,
  payee_at           timestamptz not null default now(),
  unique (serie, annee, rang)
);

create index ventes_caisse_payee_idx   on public.ventes_caisse (payee_at desc);
create index ventes_caisse_client_idx  on public.ventes_caisse (client_id);
create index ventes_caisse_origine_idx on public.ventes_caisse (vente_origine_id);

-- ─── 4. Lignes ───────────────────────────────────────────────────────────────
-- qty SIGNÉE : négative = retour. Tous les montants d'une ligne de retour sont
-- négatifs. net_cts = ce que la ligne a réellement coûté au client, rabais
-- panier réparti au prorata : c'est lui qu'on rembourse.
create table public.ventes_caisse_lignes (
  vente_id             uuid not null references public.ventes_caisse(id),
  position             int  not null check (position > 0),
  type                 text not null check (type in ('shopify', 'libre')),
  shopify_variant_id   text,
  product_id           text,
  sku                  text,
  barcode              text,
  titre                text not null check (length(trim(titre)) > 0),
  variante_titre       text,
  qty                  int  not null check (qty <> 0),
  prix_unitaire_cts    bigint not null check (prix_unitaire_cts >= 0),
  compare_at_cts       bigint,
  rabais_ligne_cts     bigint not null default 0,
  total_ligne_cts      bigint not null,
  net_cts              bigint not null,
  inventory_policy     text check (inventory_policy is null or inventory_policy in ('DENY', 'CONTINUE')),
  stock_au_moment      int,                        -- interne, JAMAIS imprimé
  hors_stock_confirme  boolean not null default false,
  prix_zero_confirme   boolean not null default false,
  origine_vente_id     uuid,
  origine_position     int,
  motif_retour         text,
  primary key (vente_id, position),
  foreign key (origine_vente_id, origine_position)
    references public.ventes_caisse_lignes (vente_id, position),
  check (type = 'libre' or shopify_variant_id is not null),
  check (total_ligne_cts = qty::bigint * prix_unitaire_cts - rabais_ligne_cts),
  check ((origine_vente_id is null) = (origine_position is null)),
  check (qty < 0 or (origine_vente_id is null and motif_retour is null)),
  -- retour SANS ticket : motif obligatoire
  check (qty > 0 or origine_vente_id is not null or length(trim(coalesce(motif_retour, ''))) >= 3)
);

create index ventes_caisse_lignes_origine_idx
  on public.ventes_caisse_lignes (origine_vente_id, origine_position)
  where origine_vente_id is not null;

-- ─── 5. Paiements ────────────────────────────────────────────────────────────
-- montant toujours positif ; le sens dit si l'argent entre ou sort.
create table public.ventes_caisse_paiements (
  id           bigint generated always as identity primary key,
  vente_id     uuid not null references public.ventes_caisse(id),
  position     int  not null check (position > 0),
  moyen        text not null check (moyen in ('cash', 'carte')),
  sens         text not null check (sens in ('encaissement', 'remboursement')),
  montant_cts  bigint not null check (montant_cts > 0),
  recu_cts     bigint,                              -- cash encaissé : montant tendu par le client
  rendu_cts    bigint,                              -- cash encaissé : monnaie rendue
  simule       boolean not null default false,      -- faux terminal (C1) : jamais un vrai paiement
  carte_ref    jsonb,                               -- références terminal (C2)
  created_at   timestamptz not null default now(),
  unique (vente_id, position),
  check (moyen = 'cash' or (recu_cts is null and rendu_cts is null)),
  check (recu_cts is null or (sens = 'encaissement' and recu_cts >= montant_cts and rendu_cts = recu_cts - montant_cts))
);

create index ventes_caisse_paiements_vente_idx on public.ventes_caisse_paiements (vente_id);

-- ─── 6. Tickets en attente (aucun numéro, aucun stock réservé) ───────────────
create table public.ventes_caisse_attente (
  id              uuid primary key default gen_random_uuid(),
  libelle         text,
  vendeur_id      bigint references public.vendeurs_caisse(id),
  vendeur_prenom  text,
  client_id       bigint references public.clients(id) on delete set null,
  panier          jsonb not null,                   -- lignes, prix et rabais tels qu'annoncés
  nb_articles     int,
  total_cts       bigint,
  created_at      timestamptz not null default now(),
  expire_at       timestamptz not null default (now() + interval '7 days')
);

create index ventes_caisse_attente_expire_idx on public.ventes_caisse_attente (expire_at);

-- ─── 7. Impressions (journal, ajout seul) ────────────────────────────────────
create table public.ventes_caisse_impressions (
  id          bigint generated always as identity primary key,
  vente_id    uuid not null references public.ventes_caisse(id),
  vendeur_id  bigint references public.vendeurs_caisse(id),
  duplicata   boolean not null,
  created_at  timestamptz not null default now()
);

create index ventes_caisse_impressions_vente_idx on public.ventes_caisse_impressions (vente_id);

-- ─── 8. Immutabilité ─────────────────────────────────────────────────────────
create or replace function public.caisse_refuser_modification()
returns trigger language plpgsql as $$
begin
  raise exception '% : une vente payée est une preuve — % interdit', tg_table_name, tg_op;
end;
$$;

create trigger ventes_caisse_lignes_immuable
  before update or delete on public.ventes_caisse_lignes
  for each row execute function public.caisse_refuser_modification();

create trigger ventes_caisse_paiements_immuable
  before update or delete on public.ventes_caisse_paiements
  for each row execute function public.caisse_refuser_modification();

create trigger ventes_caisse_impressions_immuable
  before update or delete on public.ventes_caisse_impressions
  for each row execute function public.caisse_refuser_modification();

create or replace function public.caisse_ventes_maj_limitee()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ventes_caisse : une vente payée est une preuve — suppression interdite';
  end if;
  -- client_id peut seulement passer à NULL : c'est le ON DELETE SET NULL d'une
  -- fiche client supprimée (fusion de doublons). L'identité reste dans client_snapshot.
  if new.client_id is distinct from old.client_id and new.client_id is not null then
    raise exception 'ventes_caisse : le client d''une vente payée ne se change pas (correction tracée, C3)';
  end if;
  -- 'test' est une colonne GÉNÉRÉE : dans un trigger BEFORE, NEW ne la porte
  -- pas encore (NULL). L'exclure, sinon toute mise à jour légitime est refusée.
  if (to_jsonb(new) - 'stock_statut' - 'stock_maj_at' - 'client_id' - 'test')
     is distinct from (to_jsonb(old) - 'stock_statut' - 'stock_maj_at' - 'client_id' - 'test') then
    raise exception 'ventes_caisse : seules stock_statut et stock_maj_at peuvent changer';
  end if;
  return new;
end;
$$;

create trigger ventes_caisse_immuable
  before update or delete on public.ventes_caisse
  for each row execute function public.caisse_ventes_maj_limitee();

-- ─── 9. RLS : activée sans policy (service_role uniquement, comme le reste) ──
alter table public.vendeurs_caisse           enable row level security;
alter table public.caisse_compteurs          enable row level security;
alter table public.ventes_caisse             enable row level security;
alter table public.ventes_caisse_lignes      enable row level security;
alter table public.ventes_caisse_paiements   enable row level security;
alter table public.ventes_caisse_attente     enable row level security;
alter table public.ventes_caisse_impressions enable row level security;

-- ─── 10. RPC encaisser_vente_caisse ──────────────────────────────────────────
-- Entrée (jsonb) :
--   id uuid, serie 'TKT'|'TEST', vendeur_id, client_id?, client_snapshot?,
--   rabais_panier_cts, rabais_panier_pct?, total_attendu_cts, annulation bool?,
--   lignes[] : type, shopify_variant_id?, product_id?, sku?, barcode?, titre,
--              variante_titre?, qty, prix_unitaire_cts, compare_at_cts?,
--              rabais_ligne_cts, total_ligne_cts, inventory_policy?,
--              stock_au_moment?, hors_stock_confirme?, prix_zero_confirme?,
--              origine_vente_id?, origine_position?, motif_retour?
--   paiements[] : moyen, sens, montant_cts, recu_cts?, simule?, carte_ref?
-- La base RECALCULE net, arrondi, total et TVA ; elle refuse si le total
-- qu'affichait l'écran (total_attendu_cts) diffère.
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

        select l.qty, l.net_cts, l.prix_unitaire_cts, l.type, l.shopify_variant_id
          into v_orig
          from ventes_caisse_lignes l
          where l.vente_id = (v_l->>'origine_vente_id')::uuid
            and l.position = (v_l->>'origine_position')::int;
        if not found or v_orig.qty <= 0 then raise exception 'LIGNE_ORIGINE_INVALIDE'; end if;

        if v_orig.type <> (v_l->>'type')
           or v_orig.shopify_variant_id is distinct from nullif(v_l->>'shopify_variant_id', '') then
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

  insert into ventes_caisse (
    id, numero, serie, annee, rang, type, vente_origine_id,
    vendeur_id, vendeur_prenom, client_id, client_snapshot,
    sous_total_cts, rabais_panier_cts, rabais_panier_pct, arrondi_cts,
    total_cts, tva_taux, tva_cts, stock_statut
  ) values (
    v_id, v_numero, v_serie, v_annee, v_rang, v_type, v_origine_id,
    v_vendeur.id, v_vendeur.prenom,
    nullif(p->>'client_id', '')::bigint, p->'client_snapshot',
    v_sous_total, v_rab_panier, nullif(p->>'rabais_panier_pct', '')::numeric, v_arrondi,
    v_total, 8.10, v_tva, v_stock_statut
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
      origine_vente_id, origine_position, motif_retour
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
      nullif(trim(coalesce(v_l->>'motif_retour', '')), '')
    );

    -- Retour : JAMAIS d'incrément Shopify. File « à remettre en stock ».
    if v_q < 0 then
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

  return jsonb_build_object(
    'id', v_id, 'numero', v_numero, 'deja', false, 'type', v_type,
    'total_cts', v_total, 'tva_cts', v_tva, 'arrondi_cts', v_arrondi,
    'stock_statut', v_stock_statut
  );
end;
$$;

revoke all on function public.encaisser_vente_caisse(jsonb) from public, anon, authenticated;
grant execute on function public.encaisser_vente_caisse(jsonb) to service_role;

commit;

-- ============================================================================
-- CONTRÔLE après exécution (lecture seule) :
--   select id, prenom, admin, actif, code_hash is not null as a_un_code from vendeurs_caisse order by id;
--   select table_name from information_schema.tables
--    where table_schema = 'public' and table_name like any (array['ventes_caisse%', 'vendeurs_caisse', 'caisse_%']);
--   → 6 vendeurs (Thierry admin, aucun code), 7 tables.
--
-- RETOUR ARRIÈRE (tant qu'aucune vente réelle n'existe) :
--   begin;
--   drop function if exists public.encaisser_vente_caisse(jsonb);
--   drop table if exists public.ventes_caisse_impressions, public.ventes_caisse_attente,
--     public.ventes_caisse_paiements, public.ventes_caisse_lignes, public.ventes_caisse,
--     public.caisse_compteurs, public.vendeurs_caisse cascade;
--   drop function if exists public.caisse_refuser_modification(), public.caisse_ventes_maj_limitee();
--   commit;
-- ============================================================================
