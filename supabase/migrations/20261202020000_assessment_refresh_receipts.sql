-- A retry can repeat model evaluation, but cannot repeat a debit.
create table public.assessment_refresh_receipts (
  owner_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  input_hash text not null,
  credits_remaining integer not null,
  primary key (owner_id, request_id)
);
alter table public.assessment_refresh_receipts enable row level security;
revoke all on public.assessment_refresh_receipts from public, anon, authenticated;
grant select on public.assessment_refresh_receipts to service_role;

create function public.debit_assessment_refresh(p_owner uuid, p_request uuid, p_hash text, p_email varchar)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  receipt public.assessment_refresh_receipts%rowtype;
  remainder integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text || ':' || p_request::text, 0));
  select * into receipt from public.assessment_refresh_receipts where owner_id = p_owner and request_id = p_request;
  if found then
    if receipt.input_hash <> p_hash then raise exception 'Refresh inputs changed'; end if;
    return receipt.credits_remaining;
  end if;
  remainder := public.consume_user_credits(p_email, 2);
  insert into public.assessment_refresh_receipts values (p_owner, p_request, p_hash, remainder);
  insert into public.credit_transactions (email, feature, amount, credits_before, credits_after, transaction_type, metadata)
    values (p_email, 'ai_match', -2, remainder + 2, remainder, 'consumption', jsonb_build_object('operation_id', p_request));
  return remainder;
end;
$$;
revoke execute on function public.debit_assessment_refresh(uuid, uuid, text, varchar) from public, anon, authenticated;
grant execute on function public.debit_assessment_refresh(uuid, uuid, text, varchar) to service_role;
