-- Use of a deployed agent: what an officer asked it and whether the reply helped, as an append-only, hash-chained log. Run after supabase/un-federal.sql
-- and supabase/un-log-guards.sql (this file reuses un_log_no_update and un_log_no_delete from it).
-- WRITTEN, NOT APPLIED to any database, and not tested against Supabase: the code is tested with pure functions (src/lib/un/use-events.ts) and the offline
-- store. Applying it is a person's step, and needs the owner's approval first (the hackathon project is over its egress quota).
-- Until it is applied the app says "Usage tracking is not enabled" and nothing breaks. Needs PRISM_USE=1 to show at all.
-- ROLL BACK: drop table public.un_use_events;   (the triggers go with it; un-log-guards.sql is untouched)
--
-- One chain per use case (appendEntry in src/lib/un/tuning.ts). Case text is NOT stored: only case_ref (a short reference the officer types or
-- the system makes) and the hash of the reply. A feedback row points to its reply by payload.reply_seq.
--   reply    the agent answered a case
--   accept   the officer used the reply as it was
--   reject   the officer did not (reason required)
-- (edit and escalate are allowed here so a later version needs no second migration; nothing writes them yet)
-- user_id and synthetic are also inside payload, so the hash covers them; the columns are copies for filtering.
create table if not exists public.un_use_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  use_case_id uuid not null references public.un_use_cases(id) on delete cascade,
  seq int not null check (seq > 0),
  kind text not null check (kind in ('reply','accept','edit','reject','escalate')),
  at timestamptz not null,
  actor text not null,
  user_id uuid,
  synthetic boolean not null default false,
  payload jsonb not null,
  prev_hash text not null,
  hash text not null,
  created_at timestamptz not null default now(),
  unique (use_case_id, seq)
);
create index if not exists un_use_events_uc_at_idx on public.un_use_events (use_case_id, at);
alter table public.un_use_events enable row level security;  -- service role only, like the other un_ tables

drop trigger if exists un_use_events_no_update on public.un_use_events;
create trigger un_use_events_no_update before update on public.un_use_events for each row execute function public.un_log_no_update();
drop trigger if exists un_use_events_no_delete on public.un_use_events;
create trigger un_use_events_no_delete before delete on public.un_use_events for each row execute function public.un_log_no_delete();
