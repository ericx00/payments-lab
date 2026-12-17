-- Payments Lab schema.
--
-- Design rules:
--  * Money logic lives in the database, inside transactions, so correctness does not
--    depend on how many serverless instances run the same code at once.
--  * Idempotency is enforced by UNIQUE constraints, not by "check then insert" in app code.
--  * The ledger is append-only (triggers reject UPDATE, DELETE and TRUNCATE) and double-entry
--    (every journal's postings sum to zero).
--  * Every table has row-level security on and no policies, and every function is revoked from
--    anon/authenticated: only the server (service role) can touch payments data.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.orders (
  id                uuid primary key default gen_random_uuid(),
  reference         text not null unique check (reference ~ '^[A-Za-z0-9.=-]{6,100}$'),
  idempotency_key   text not null unique check (length(idempotency_key) between 16 and 200),
  request_hash      text not null,
  provider          text not null check (provider in ('paystack', 'simulator')),
  lab_run_id        uuid,
  email             text not null,
  amount            bigint not null check (amount > 0 and amount <= 100000000),
  currency          text not null check (currency ~ '^[A-Z]{3}$'),
  status            text not null default 'pending'
                    check (status in ('pending', 'paid', 'failed', 'abandoned', 'flagged')),
  status_reason     text,
  authorization_url text,
  provider_txn_id   text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  paid_at           timestamptz
);
create index orders_pending_idx on public.orders (created_at) where status = 'pending';
create index orders_lab_run_idx on public.orders (lab_run_id) where lab_run_id is not null;

-- Durable webhook inbox. A delivery is stored before any processing, so a crash or a provider
-- outage after the 200 OK never loses an event: the retry worker picks it up.
create table public.webhook_events (
  id                   bigint generated always as identity primary key,
  provider             text not null check (provider in ('paystack', 'simulator')),
  dedupe_key           text not null,
  event_type           text not null,
  reference            text,
  raw_body             text not null,
  signature_scheme     text not null,
  lab_run_id           uuid,
  status               text not null default 'received'
                       check (status in ('received', 'processing', 'processed', 'ignored', 'retrying', 'dead')),
  attempts             int not null default 0,
  locked_until         timestamptz,
  next_attempt_at      timestamptz,
  outcome              text,
  last_error           text,
  duplicate_deliveries int not null default 0,
  received_at          timestamptz not null default now(),
  processed_at         timestamptz,
  unique (provider, dedupe_key)
);
create index webhook_events_due_idx on public.webhook_events (next_attempt_at)
  where status in ('received', 'retrying');

-- Double-entry ledger. One journal per (order, kind): the UNIQUE constraint is what makes
-- "credit this payment" safe to call any number of times from any number of places.
create table public.ledger_journal (
  id              bigint generated always as identity primary key,
  order_id        uuid not null references public.orders (id),
  kind            text not null check (kind in ('capture')),
  source          text not null check (source in ('webhook', 'callback', 'reconcile')),
  provider_txn_id text not null,
  amount          bigint not null check (amount > 0),
  currency        text not null,
  created_at      timestamptz not null default now(),
  unique (order_id, kind)
);

create table public.ledger_postings (
  id         bigint generated always as identity primary key,
  journal_id bigint not null references public.ledger_journal (id),
  account    text not null check (account in ('provider_clearing', 'revenue')),
  amount     bigint not null check (amount <> 0), -- debit positive, credit negative
  currency   text not null,
  created_at timestamptz not null default now()
);
create index ledger_postings_journal_idx on public.ledger_postings (journal_id);

-- Stand-in for the payment provider in the chaos lab and in the no-keys demo. It plays
-- Paystack's role: it holds the "truth" about a transaction that our server re-verifies.
create table public.sim_transactions (
  reference       text primary key,
  provider_txn_id bigint generated always as identity,
  amount          bigint not null check (amount > 0),
  currency        text not null,
  status          text not null default 'pending' check (status in ('pending', 'success', 'failed', 'abandoned')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table public.reconcile_runs (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  summary     jsonb
);

-- Fixed-window rate limits for the public endpoints. Buckets hold a hash, never a raw IP.
create table public.rate_limits (
  bucket       text not null,
  window_start timestamptz not null,
  hits         int not null default 0,
  primary key (bucket, window_start)
);

alter table public.orders           enable row level security;
alter table public.webhook_events   enable row level security;
alter table public.ledger_journal   enable row level security;
alter table public.ledger_postings  enable row level security;
alter table public.sim_transactions enable row level security;
alter table public.reconcile_runs   enable row level security;
alter table public.rate_limits      enable row level security;

-- ---------------------------------------------------------------------------
-- Append-only ledger
-- ---------------------------------------------------------------------------

create function public.ledger_is_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- One narrow exception: purge_lab_data() may delete rows that belong to chaos-lab runs
  -- (orders with a lab_run_id), so the public lab cannot grow the database forever.
  -- Real orders can never be deleted or edited, and TRUNCATE is always refused.
  if tg_op = 'DELETE' and tg_level = 'ROW'
     and current_setting('payments_lab.purging_lab_data', true) = 'on' then
    if tg_table_name = 'ledger_journal' then
      if exists (select 1 from public.orders o where o.id = old.order_id and o.lab_run_id is not null) then
        return old;
      end if;
    elsif tg_table_name = 'ledger_postings' then
      if exists (select 1 from public.ledger_journal j join public.orders o on o.id = j.order_id
                  where j.id = old.journal_id and o.lab_run_id is not null) then
        return old;
      end if;
    end if;
  end if;
  raise exception 'ledger is append-only: % on % is not allowed', tg_op, tg_table_name
    using errcode = 'P0001';
end $$;

create trigger ledger_journal_append_only before update or delete on public.ledger_journal
  for each row execute function public.ledger_is_append_only();
create trigger ledger_journal_no_truncate before truncate on public.ledger_journal
  for each statement execute function public.ledger_is_append_only();
create trigger ledger_postings_append_only before update or delete on public.ledger_postings
  for each row execute function public.ledger_is_append_only();
create trigger ledger_postings_no_truncate before truncate on public.ledger_postings
  for each statement execute function public.ledger_is_append_only();

-- ---------------------------------------------------------------------------
-- Orders and checkout
-- ---------------------------------------------------------------------------

-- Idempotent order creation with the same semantics as Stripe's Idempotency-Key header:
-- same key + same request returns the first result; same key + different request is an error.
create function public.create_order(
  p_idempotency_key text, p_request_hash text, p_reference text, p_provider text,
  p_email text, p_amount bigint, p_currency text, p_lab_run_id uuid default null
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  o public.orders;
begin
  insert into public.orders (idempotency_key, request_hash, reference, provider, email, amount, currency, lab_run_id)
  values (p_idempotency_key, p_request_hash, p_reference, p_provider, p_email, p_amount, p_currency, p_lab_run_id)
  on conflict (idempotency_key) do nothing
  returning * into o;

  if found then
    return jsonb_build_object('created', true, 'order', to_jsonb(o));
  end if;

  select * into o from public.orders where idempotency_key = p_idempotency_key;
  if o.request_hash <> p_request_hash then
    return jsonb_build_object('error', 'idempotency_key_reused');
  end if;
  return jsonb_build_object('created', false, 'order', to_jsonb(o));
end $$;

create function public.set_checkout_url(p_reference text, p_authorization_url text) returns void
language sql set search_path = '' as $$
  update public.orders
     set authorization_url = p_authorization_url, updated_at = now()
   where reference = p_reference and authorization_url is null;
$$;

create function public.get_order(p_reference text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'order', to_jsonb(o),
    'journal', (select coalesce(jsonb_agg(to_jsonb(j) order by j.id), '[]'::jsonb)
                  from public.ledger_journal j where j.order_id = o.id),
    'events', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', e.id, 'event_type', e.event_type, 'status', e.status, 'outcome', e.outcome,
                  'attempts', e.attempts, 'duplicate_deliveries', e.duplicate_deliveries,
                  'received_at', e.received_at) order by e.id), '[]'::jsonb)
                 from public.webhook_events e where e.reference = o.reference)
  )
  from public.orders o where o.reference = p_reference;
$$;

-- Non-success outcomes only move a pending order; they never undo a capture.
create function public.mark_order(p_reference text, p_status text, p_reason text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  n int;
begin
  if p_status not in ('failed', 'abandoned', 'flagged') then
    raise exception 'mark_order cannot set status %', p_status;
  end if;
  update public.orders set status = p_status, status_reason = p_reason, updated_at = now()
   where reference = p_reference and status = 'pending';
  get diagnostics n = row_count;
  return jsonb_build_object('updated', n = 1);
end $$;

-- ---------------------------------------------------------------------------
-- Capturing money: the one place a payment becomes revenue
-- ---------------------------------------------------------------------------

create function public.apply_capture(
  p_reference text, p_provider_txn_id text, p_amount bigint, p_currency text, p_source text
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  o public.orders;
  j_id bigint;
begin
  -- Row lock: concurrent callers for the same order queue up here.
  select * into o from public.orders where reference = p_reference for update;
  if not found then
    return jsonb_build_object('result', 'unknown_reference');
  end if;

  if o.amount <> p_amount or o.currency <> p_currency then
    update public.orders
       set status = case when status = 'paid' then status else 'flagged' end,
           status_reason = format('provider reported %s %s, order expects %s %s',
                                  p_amount, p_currency, o.amount, o.currency),
           updated_at = now()
     where id = o.id;
    return jsonb_build_object('result', 'amount_mismatch');
  end if;

  -- Second line of defence: even without the row lock, this insert can only win once.
  insert into public.ledger_journal (order_id, kind, source, provider_txn_id, amount, currency)
  values (o.id, 'capture', p_source, p_provider_txn_id, p_amount, p_currency)
  on conflict (order_id, kind) do nothing
  returning id into j_id;

  if j_id is null then
    return jsonb_build_object('result', 'already_applied');
  end if;

  insert into public.ledger_postings (journal_id, account, amount, currency) values
    (j_id, 'provider_clearing', p_amount, p_currency),
    (j_id, 'revenue', -p_amount, p_currency);

  update public.orders
     set status = 'paid', status_reason = null, paid_at = now(),
         provider_txn_id = p_provider_txn_id, updated_at = now()
   where id = o.id;

  return jsonb_build_object('result', 'applied', 'journal_id', j_id);
end $$;

-- ---------------------------------------------------------------------------
-- Webhook inbox
-- ---------------------------------------------------------------------------

create function public.record_webhook_event(
  p_provider text, p_dedupe_key text, p_event_type text, p_reference text,
  p_raw_body text, p_signature_scheme text, p_lab_run_id uuid default null
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  r record;
begin
  insert into public.webhook_events
    (provider, dedupe_key, event_type, reference, raw_body, signature_scheme, lab_run_id, next_attempt_at)
  values
    (p_provider, p_dedupe_key, p_event_type, p_reference, p_raw_body, p_signature_scheme, p_lab_run_id, now())
  on conflict (provider, dedupe_key)
    do update set duplicate_deliveries = public.webhook_events.duplicate_deliveries + 1
  returning id, status, (xmax = 0) as inserted into r;

  return jsonb_build_object('event_id', r.id, 'is_new', r.inserted, 'status', r.status);
end $$;

-- Lease an event for processing. Only one worker can hold it; a crashed worker's lease expires.
create function public.claim_webhook_event(p_event_id bigint, p_ignore_schedule boolean default false)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  e public.webhook_events;
begin
  update public.webhook_events
     set status = 'processing', attempts = attempts + 1, locked_until = now() + interval '2 minutes'
   where id = p_event_id
     and (status in ('received', 'retrying') or (status = 'processing' and locked_until < now()))
     and (p_ignore_schedule or next_attempt_at is null or next_attempt_at <= now())
  returning * into e;

  if not found then
    return jsonb_build_object('claimed', false);
  end if;
  return jsonb_build_object('claimed', true, 'event', to_jsonb(e));
end $$;

-- Finish an attempt. Retries back off exponentially (1, 2, 4 ... minutes, capped at 6 hours)
-- and an event that fails 8 times is parked as 'dead' for a human to look at.
create function public.complete_webhook_event(
  p_event_id bigint, p_status text, p_outcome text, p_error text default null
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  e public.webhook_events;
begin
  if p_status not in ('processed', 'ignored', 'retrying') then
    raise exception 'complete_webhook_event cannot set status %', p_status;
  end if;

  update public.webhook_events w
     set status = case
                    when p_status = 'retrying' and w.attempts >= 8 then 'dead'
                    else p_status
                  end,
         outcome = p_outcome,
         last_error = p_error,
         locked_until = null,
         next_attempt_at = case
                             when p_status = 'retrying'
                               then now() + least(interval '1 minute' * power(2, w.attempts - 1), interval '6 hours')
                             else null
                           end,
         processed_at = case when p_status in ('processed', 'ignored') then now() else null end
   where w.id = p_event_id and w.status = 'processing'
  returning * into e;

  return jsonb_build_object('status', e.status, 'next_attempt_at', e.next_attempt_at);
end $$;

create function public.due_webhook_events(p_limit int default 25, p_lab_run_id uuid default null)
returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(id order by id), '[]'::jsonb)
  from (
    select id from public.webhook_events
     where (status in ('received', 'retrying') or (status = 'processing' and locked_until < now()))
       and (
             -- A chaos-lab run drains its own events at once, ignoring the backoff schedule.
             (p_lab_run_id is not null and lab_run_id = p_lab_run_id)
             -- The real retry worker only touches real events, and only when they are due.
             or (p_lab_run_id is null and lab_run_id is null
                 and (next_attempt_at is null or next_attempt_at <= now()))
           )
     order by id
     limit p_limit
  ) d;
$$;

-- ---------------------------------------------------------------------------
-- Reconciliation and invariants
-- ---------------------------------------------------------------------------

create function public.reconcile_candidates(p_min_age_seconds int default 600, p_limit int default 50)
returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('reference', reference, 'provider', provider) order by created_at), '[]'::jsonb)
  from (
    select reference, provider, created_at from public.orders
     where status = 'pending' and lab_run_id is null
       and created_at < now() - make_interval(secs => p_min_age_seconds)
       and created_at > now() - interval '7 days'
     order by created_at
     limit p_limit
  ) c;
$$;

-- Returns null when a run started within the cooldown, which makes the public cron URL harmless.
create function public.reconcile_begin(p_cooldown_seconds int default 600) returns bigint
language plpgsql set search_path = '' as $$
declare
  run_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('payments-lab:reconcile'));
  if exists (select 1 from public.reconcile_runs
              where started_at > now() - make_interval(secs => p_cooldown_seconds)) then
    return null;
  end if;
  insert into public.reconcile_runs default values returning id into run_id;
  return run_id;
end $$;

create function public.reconcile_finish(p_run_id bigint, p_summary jsonb) returns void
language sql set search_path = '' as $$
  update public.reconcile_runs set finished_at = now(), summary = p_summary where id = p_run_id;
$$;

-- The properties that must always hold. The chaos lab and the reconciler check them after every run.
create function public.ledger_invariants(p_lab_run_id uuid default null) returns jsonb
language sql stable set search_path = '' as $$
  with scoped_orders as (
    select * from public.orders
     -- null means the real ledger only; a lab run id means that run only.
     where (p_lab_run_id is null and lab_run_id is null) or lab_run_id = p_lab_run_id
  ),
  scoped_journal as (
    select j.* from public.ledger_journal j join scoped_orders o on o.id = j.order_id
  ),
  journal_sums as (
    select j.id, coalesce(sum(p.amount), 0) as total, count(p.id) as postings
      from scoped_journal j left join public.ledger_postings p on p.journal_id = j.id
     group by j.id
  )
  select jsonb_build_object(
    'orders', (select count(*) from scoped_orders),
    'paid_orders', (select count(*) from scoped_orders where status = 'paid'),
    'captures', (select count(*) from scoped_journal),
    'revenue', (select coalesce(-sum(p.amount), 0) from public.ledger_postings p
                  join scoped_journal j on j.id = p.journal_id where p.account = 'revenue'),
    'unbalanced_journals', (select count(*) from journal_sums where total <> 0 or postings <> 2),
    'orders_captured_twice', (select count(*) from (select order_id from scoped_journal
                                group by order_id, kind having count(*) > 1) d),
    'paid_without_capture', (select count(*) from scoped_orders o where o.status = 'paid'
                               and not exists (select 1 from scoped_journal j where j.order_id = o.id)),
    'capture_without_paid', (select count(*) from scoped_journal j join scoped_orders o on o.id = j.order_id
                               where o.status <> 'paid'),
    'capture_amount_mismatch', (select count(*) from scoped_journal j join scoped_orders o on o.id = j.order_id
                                  where j.amount <> o.amount or j.currency <> o.currency)
  );
$$;

create function public.recent_activity(p_limit int default 8) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'orders', (select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
                 select reference, provider, amount, currency, status, created_at, paid_at
                   from public.orders where lab_run_id is null
                  order by created_at desc limit p_limit) x),
    'events', (select coalesce(jsonb_agg(x order by x.id desc), '[]'::jsonb) from (
                 select id, provider, event_type, reference, status, outcome, attempts,
                        duplicate_deliveries, received_at
                   from public.webhook_events where lab_run_id is null
                  order by id desc limit p_limit) x),
    'last_reconcile', (select to_jsonb(r) from public.reconcile_runs r order by id desc limit 1),
    'invariants', public.ledger_invariants(null)
  );
$$;

-- ---------------------------------------------------------------------------
-- Rate limiting
-- ---------------------------------------------------------------------------

create function public.rate_limit_hit(p_bucket text, p_limit int, p_window_seconds int) returns boolean
language plpgsql set search_path = '' as $$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  n int;
begin
  insert into public.rate_limits (bucket, window_start, hits) values (p_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = public.rate_limits.hits + 1
  returning hits into n;
  delete from public.rate_limits where window_start < now() - interval '1 day';
  return n <= p_limit;
end $$;

-- ---------------------------------------------------------------------------
-- Simulated provider
-- ---------------------------------------------------------------------------

create function public.sim_create(p_reference text, p_amount bigint, p_currency text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  t public.sim_transactions;
begin
  insert into public.sim_transactions (reference, amount, currency) values (p_reference, p_amount, p_currency)
  on conflict (reference) do nothing;
  select * into t from public.sim_transactions where reference = p_reference;
  return to_jsonb(t);
end $$;

create function public.sim_set_status(p_reference text, p_status text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  t public.sim_transactions;
begin
  update public.sim_transactions set status = p_status, updated_at = now()
   where reference = p_reference and status = 'pending'
  returning * into t;
  if not found then
    select * into t from public.sim_transactions where reference = p_reference;
  end if;
  return to_jsonb(t);
end $$;

create function public.sim_get(p_reference text) returns jsonb
language sql stable set search_path = '' as $$
  select to_jsonb(t) from public.sim_transactions t where t.reference = p_reference;
$$;

-- ---------------------------------------------------------------------------
-- Housekeeping: chaos-lab rows are deleted after a day; real orders are kept.
-- ---------------------------------------------------------------------------

create function public.purge_lab_data(p_older_than_seconds int default 86400) returns jsonb
language plpgsql set search_path = '' as $$
declare
  cutoff   timestamptz := now() - make_interval(secs => p_older_than_seconds);
  n_orders int;
  n_events int;
begin
  perform set_config('payments_lab.purging_lab_data', 'on', true);
  delete from public.ledger_postings p
   using public.ledger_journal j, public.orders o
   where p.journal_id = j.id and j.order_id = o.id and o.lab_run_id is not null and o.created_at < cutoff;
  delete from public.ledger_journal j
   using public.orders o
   where j.order_id = o.id and o.lab_run_id is not null and o.created_at < cutoff;
  delete from public.sim_transactions s
   using public.orders o
   where s.reference = o.reference and o.lab_run_id is not null and o.created_at < cutoff;
  delete from public.orders o where o.lab_run_id is not null and o.created_at < cutoff;
  get diagnostics n_orders = row_count;
  delete from public.webhook_events e where e.lab_run_id is not null and e.received_at < cutoff;
  get diagnostics n_events = row_count;
  perform set_config('payments_lab.purging_lab_data', 'off', true);
  return jsonb_build_object('lab_orders_deleted', n_orders, 'lab_events_deleted', n_events);
end $$;

-- ---------------------------------------------------------------------------
-- Privileges: nothing is reachable with the public (anon) key.
-- ---------------------------------------------------------------------------

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('create_order', 'set_checkout_url', 'get_order', 'mark_order', 'apply_capture',
                         'record_webhook_event', 'claim_webhook_event', 'complete_webhook_event',
                         'due_webhook_events', 'reconcile_candidates', 'reconcile_begin', 'reconcile_finish',
                         'ledger_invariants', 'recent_activity', 'rate_limit_hit', 'sim_create',
                         'sim_set_status', 'sim_get', 'purge_lab_data', 'ledger_is_append_only')
  loop
    execute format('revoke all on function %s from public', f.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon, authenticated', f.sig);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on all tables in schema public from anon, authenticated;
    revoke all on all sequences in schema public from anon, authenticated;
  end if;
end $$;
