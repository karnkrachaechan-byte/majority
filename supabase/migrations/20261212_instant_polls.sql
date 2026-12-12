-- Majority — instant "settle an argument" polls.
-- Run once in Supabase → SQL Editor. Safe to re-run.
--
-- 1. A poll can now be created with only a question and two sides, so the
--    creator's email / age / gender become optional.
-- 2. is_listed: a poll made this way is reachable by its link only (false)
--    until it has earned a place on the public sky. Existing polls stay listed.

begin;

alter table public.polls alter column creator_email  drop not null;
alter table public.polls alter column creator_age    drop not null;
alter table public.polls alter column creator_gender drop not null;

alter table public.polls add column if not exists is_listed boolean not null default true;

-- The browser reads polls with the public key and filters on this column
grant select (is_listed) on public.polls to anon, authenticated;

-- Per-device / per-network daily limits on new polls
create index if not exists polls_creator_fp_time_idx on public.polls (creator_fingerprint, created_at);
create index if not exists polls_creator_ip_time_idx on public.polls (creator_ip, created_at);

commit;
