-- Apply as the owner after the Elm/Ceer catalogue migration.
alter table public.ats_companies
  add column company_search_names text[] not null default '{}',
  add column company_identity_domain text,
  add column last_listing_complete boolean;

-- No user, query, résumé or career URL is stored in the lease or usage ledger.
create table public.company_search_leases (
  key text primary key,
  lease_until timestamptz not null,
  outcome text not null check (outcome in ('checking', 'found', 'unverified', 'unavailable'))
);
create table public.company_search_usage (reserved_at timestamptz not null default now());
alter table public.company_search_leases enable row level security;
alter table public.company_search_usage enable row level security;
revoke all on public.company_search_leases, public.company_search_usage from anon, authenticated;
grant select, update on public.company_search_leases to service_role;

create function public.claim_company_search(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_lease public.company_search_leases;
begin
  insert into public.company_search_leases values (p_key, now() + interval '45 seconds', 'checking')
    on conflict (key) do update set lease_until = excluded.lease_until, outcome = 'checking'
    where company_search_leases.lease_until <= now()
    returning * into current_lease;
  if found then
    return jsonb_build_object('status', 'claimed', 'until', current_lease.lease_until);
  end if;
  select * into current_lease from public.company_search_leases where key = p_key;
  return jsonb_build_object('status', current_lease.outcome);
end;
$$;

-- A rolling 32-day window covers any provider billing month, even when it
-- starts mid-month. Reserve before sending, and keep attempted calls counted.
create function public.reserve_company_web_search()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(19876402);
  delete from public.company_search_usage where reserved_at <= now() - interval '32 days';
  if (select count(*) from public.company_search_usage) >= 900 then
    return false;
  end if;
  insert into public.company_search_usage default values;
  return true;
end;
$$;

create function public.find_discovered_employers(p_name text)
returns setof public.ats_companies language sql stable security definer set search_path = '' as $$
  select c.* from public.ats_companies c
  where p_name <> '' and exists (
    select 1 from unnest(c.company_search_names) as n(name)
    where n.name = p_name or (length(p_name) >= 2 and strpos(n.name, p_name) > 0)
  )
  order by (p_name = any(c.company_search_names)) desc, c.display_name, c.id
  limit 30;
$$;

create function public.register_discovered_employer(
  p_source text, p_token text, p_name text, p_careers text, p_verified_on text, p_names text[], p_domain text
)
returns uuid language sql security definer set search_path = '' as $$
  insert into public.ats_companies as c
    (source, token, display_name, careers_url, board_verification_source, board_verified_at, company_search_names, company_identity_domain)
  values
    (p_source, p_token, p_name, p_careers, p_verified_on, now(), p_names, p_domain)
  on conflict (source, token) do update
    set company_search_names = array(select distinct unnest(c.company_search_names || excluded.company_search_names)),
        company_identity_domain = coalesce(c.company_identity_domain, excluded.company_identity_domain),
        board_verification_source = coalesce(c.board_verification_source, excluded.board_verification_source),
        board_verified_at = coalesce(c.board_verified_at, excluded.board_verified_at),
        display_name = case when c.board_verified_at is null then excluded.display_name else c.display_name end,
        careers_url = coalesce(case when c.board_verified_at is not null then c.careers_url end, excluded.careers_url)
  -- A different site must not take over an existing verified board or attach
  -- new aliases to it. Reviewed catalogue rows without a recorded domain must
  -- agree with the reviewed employer name before accepting more aliases.
  where c.company_identity_domain = excluded.company_identity_domain
     or (c.company_identity_domain is null and
       (c.board_verified_at is null or lower(btrim(c.display_name)) = any(excluded.company_search_names)))
  returning id;
$$;

revoke all on function public.claim_company_search(text), public.reserve_company_web_search(),
  public.find_discovered_employers(text), public.register_discovered_employer(text,text,text,text,text,text[],text)
  from public, anon, authenticated;
grant execute on function public.claim_company_search(text), public.reserve_company_web_search(),
  public.find_discovered_employers(text), public.register_discovered_employer(text,text,text,text,text,text[],text)
  to service_role;
