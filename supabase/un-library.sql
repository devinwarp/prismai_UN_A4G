-- The shared library of process targets and generated test cases, and the super user's per-country sharing switch. Run after supabase/un-federal.sql.
-- WRITTEN, NOT APPLIED to any database: the code is tested with pure functions (src/lib/un/library.ts) and the offline store. Applying it is a person's step.
--
-- un_library_entry   a snapshot of one use case's approved targets, or of the generated cases accepted into one job profile's approved test set,
--                    with where it came from (source: country, entity, use case, profile, procedure fingerprint). Never deleted: withdrawing sets
--                    withdrawn_at so an adopted copy stays traceable.
-- un_library_sharing one row per change of a country's switch (allowed true or false); the latest row of a country wins.
create table if not exists public.un_library_entry (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('targets','tests')),
  title text not null,
  source jsonb not null,
  payload jsonb not null,
  published_by text not null,
  published_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  withdrawn_by text,
  withdraw_reason text,
  created_at timestamptz not null default now()
);
create index if not exists un_library_entry_org_idx on public.un_library_entry (org_id, kind, published_at desc);
alter table public.un_library_entry enable row level security;  -- service role only, like the other un_ tables

create table if not exists public.un_library_sharing (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  country text not null,
  allowed boolean not null,
  set_by text not null,
  at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists un_library_sharing_org_idx on public.un_library_sharing (org_id, country, at);
alter table public.un_library_sharing enable row level security;
