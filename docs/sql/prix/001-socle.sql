-- docs/sql/prix/001-socle.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Listes de prix fournisseurs — socle (lot 1)
--
-- 🔴 À lancer dans le SQL Editor du projet Supabase « jardin-confort-index-pdfs »
--    (ajcnyzljvhjigxmuhmxx). PAS dans la base de l'app, PAS dans celle du webshop.
--    Troisième projet Supabase, dédié : les routes publiques des listes de prix
--    n'auront jamais de clé capable d'atteindre les offres ou les clients.
--
-- Rejouable : tout est en « if not exists » / « on conflict do nothing ».
--
-- Accès : RLS activée sur toutes les tables, AUCUNE policy. Seule la clé
-- serveur (service_role) lit et écrit ; la clé anonyme ne voit rien.
-- ─────────────────────────────────────────────────────────────────────────────

create extension if not exists pg_trgm with schema extensions;

-- ── 1. Réglages (année attendue par la page de statut) ──────────────────────
create table if not exists public.reglages (
  cle        text primary key,
  valeur     text not null,
  updated_at timestamptz not null default now()
);

insert into public.reglages (cle, valeur)
values ('annee_attendue', '2027')
on conflict (cle) do nothing;

-- ── 2. Emplacements : la liste ATTENDUE (une marque + une gamme) ────────────
-- Ex. « Gloster / Mobilier », « Marque X / Luminaires ».
create table if not exists public.emplacements (
  id         uuid primary key default gen_random_uuid(),
  marque     text not null,
  gamme      text not null default 'Mobilier',
  actif      boolean not null default true,
  ordre      integer not null default 0,
  notes      text,
  created_at timestamptz not null default now()
);

create unique index if not exists emplacements_marque_gamme_uniq
  on public.emplacements (lower(marque), lower(gamme));

-- ── 3. Documents : un PDF déposé dans un emplacement ────────────────────────
-- statut      : brouillon (déposé, sommaire pas encore validé — visible nulle part)
--               valide    (utilisable par la recherche)
--               archive   (remplacé par un autre PDF de la même année et devise)
-- visibilite  : interne (dashboard + Jardi) | public (bornes, /prix, liens clients)
-- chemin_public : copie expurgée des pages masquées, fabriquée à la publication (lot 3).
create table if not exists public.documents (
  id              uuid primary key default gen_random_uuid(),
  emplacement_id  uuid not null references public.emplacements (id) on delete restrict,
  annee           integer not null check (annee between 2000 and 2100),
  devise          text not null default 'CHF' check (devise in ('CHF', 'EUR')),
  titre           text,
  fichier_nom     text not null,
  chemin_original text not null,
  chemin_public   text,
  taille_octets   bigint,
  nb_pages        integer,
  visibilite      text not null default 'interne' check (visibilite in ('interne', 'public')),
  statut          text not null default 'brouillon' check (statut in ('brouillon', 'valide', 'archive')),
  pages_masquees  integer[] not null default '{}',
  depose_par      text,
  created_at      timestamptz not null default now(),
  valide_le       timestamptz
);

create index if not exists documents_emplacement_idx
  on public.documents (emplacement_id, annee desc);

-- Un seul PDF « valide » par emplacement, année et devise : en déposer un
-- second oblige à archiver le premier (jamais deux versions en service).
create unique index if not exists documents_un_valide_uniq
  on public.documents (emplacement_id, annee, devise)
  where statut = 'valide';

-- ── 4. Pages : le texte de chaque page, extrait au dépôt ────────────────────
-- texte_compact : minuscules, sans espaces ni . - _ / — pour retrouver une
-- référence quelle que soit sa mise en forme (« 1234.56 » = « 123456 »).
create table if not exists public.pages (
  document_id   uuid not null references public.documents (id) on delete cascade,
  page          integer not null check (page >= 1),
  texte         text not null default '',
  texte_compact text generated always as (
    lower(regexp_replace(texte, '[\s.\-_/]', '', 'g'))
  ) stored,
  tsv           tsvector generated always as (
    to_tsvector('simple', texte)
  ) stored,
  primary key (document_id, page)
);

create index if not exists pages_tsv_idx
  on public.pages using gin (tsv);

create index if not exists pages_compact_trgm_idx
  on public.pages using gin (texte_compact extensions.gin_trgm_ops);

-- ── 5. Collections : le sommaire maison (collection → page de début) ────────
-- source : auto (proposée par la détection des titres) | manuel (corrigée ou ajoutée)
create table if not exists public.collections (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents (id) on delete cascade,
  nom         text not null,
  page_debut  integer not null check (page_debut >= 1),
  page_fin    integer check (page_fin is null or page_fin >= page_debut),
  ordre       integer not null default 0,
  source      text not null default 'auto' check (source in ('auto', 'manuel'))
);

create index if not exists collections_document_idx
  on public.collections (document_id, ordre);

create index if not exists collections_nom_trgm_idx
  on public.collections using gin ((lower(nom)) extensions.gin_trgm_ops);

-- ── 6. Accès : RLS partout, aucune policy, droits au seul service_role ──────
alter table public.reglages     enable row level security;
alter table public.emplacements enable row level security;
alter table public.documents    enable row level security;
alter table public.pages        enable row level security;
alter table public.collections  enable row level security;

revoke all on public.reglages, public.emplacements, public.documents,
              public.pages, public.collections
  from anon, authenticated;

grant select, insert, update, delete
  on public.reglages, public.emplacements, public.documents,
     public.pages, public.collections
  to service_role;

-- ── 7. Stockage : deux buckets PRIVÉS, PDF uniquement, 200 Mo par fichier ───
-- listes-prix-originaux : le PDF tel que déposé (jamais servi au public)
-- listes-prix-publies   : la copie expurgée des pages masquées (lot 3)
-- Aucune policy sur storage.objects : dépôt et lecture passent par des liens
-- signés émis par l'app avec la clé serveur.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('listes-prix-originaux', 'listes-prix-originaux', false, 209715200, array['application/pdf']),
  ('listes-prix-publies',   'listes-prix-publies',   false, 209715200, array['application/pdf'])
on conflict (id) do nothing;

-- ── 8. Contrôle (à lire dans le résultat) ───────────────────────────────────
select 'tables' as quoi, count(*)::text as valeur
  from information_schema.tables
 where table_schema = 'public'
   and table_name in ('reglages', 'emplacements', 'documents', 'pages', 'collections')
union all
select 'tables avec RLS', count(*)::text
  from pg_tables
 where schemaname = 'public' and rowsecurity
   and tablename in ('reglages', 'emplacements', 'documents', 'pages', 'collections')
union all
select 'buckets', count(*)::text
  from storage.buckets
 where id in ('listes-prix-originaux', 'listes-prix-publies')
union all
select 'annee_attendue', valeur
  from public.reglages
 where cle = 'annee_attendue';
