-- Apply with the reviewed board readers release.
alter table public.ats_companies add column last_success_at timestamptz;
update public.ats_companies set last_success_at = last_fetched_at where last_status = 'ok';
insert into public.ats_companies
  (source, token, display_name, careers_url, board_verification_source, board_verified_at, catalog_enabled)
values
  ('jsonld', 'https://career.elm.sa/search/?q=', 'Elm', 'https://career.elm.sa/', 'https://career.elm.sa/search/?q=', '2026-12-02', true),
  ('jsonld', 'https://jobs.ceermotors.com/search/?q=', 'Ceer Motors', 'https://jobs.ceermotors.com/', 'https://jobs.ceermotors.com/search/?q=', '2026-12-02', true)
on conflict (source, token) do update set catalog_enabled = true;
