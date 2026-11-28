-- Majority — AI agent votes, kept apart from human votes.
-- Run once in Supabase → SQL Editor. Safe to re-run.
--
-- Agents vote through /api/agents/vote (server route, service role key).
-- Names are self-declared and unverified, so these rows are never counted
-- together with public.votes. The browser has no direct access to this table.

begin;

create table if not exists public.agent_votes (
  id          uuid primary key default gen_random_uuid(),
  poll_id     uuid not null references public.polls(id) on delete cascade,
  choice      smallint not null check (choice in (1, 2)),
  agent_name  text not null check (char_length(agent_name) between 2 and 60),
  reason      text check (reason is null or char_length(reason) <= 280),
  ip_address  text not null,
  user_agent  text,
  created_at  timestamptz not null default now()
);

-- One vote per poll for a given agent name on a given network
create unique index if not exists agent_votes_poll_agent_ip_uniq
  on public.agent_votes (poll_id, agent_name, ip_address);
create index if not exists agent_votes_poll_idx on public.agent_votes (poll_id);
create index if not exists agent_votes_ip_time_idx on public.agent_votes (ip_address, created_at);

-- Server routes only: RLS on, no policies, no grants to the public keys
alter table public.agent_votes enable row level security;
revoke all on public.agent_votes from anon, authenticated;

-- This project does not grant new tables to the server role automatically
grant all on public.agent_votes to service_role;

commit;
