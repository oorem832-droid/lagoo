-- =====================================================================
-- LAGOO : Gestion locative (property management)
-- To run once in Supabase > SQL Editor, AFTER the existing schema.
-- Safe to run again: it only creates what is missing and never deletes data.
--
-- Who sees what
--   admin     : everything (your team account)
--   manager   : the properties assigned to them (profiles.role = 'manager')
--   landlord  : the properties whose "landlord_email" is their login email (read-only,
--               plus approving repair quotes and confirming payouts)
--   tenant    : the leases whose "tenant_email" is their login email (their payments,
--               reporting breakdowns and following them)
-- Every change to money (rent, costs, payouts) is written to a journal the landlord can read.
-- =====================================================================

-- ---------- roles: allow 'manager' ----------
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.profiles'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.profiles add constraint profiles_role_check
  check (role in ('user', 'manager', 'admin'));

-- ---------- helper functions ----------
-- the login email, only once it has been confirmed (nobody can claim a landlord's or tenant's email)
create or replace function public.gl_my_email() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null), '')
$$;

create or replace function public.gl_is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

create or replace function public.gl_is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('admin', 'manager'))
$$;

-- ---------- tables ----------
create table if not exists public.gl_properties (
  id               bigint generated always as identity primary key,
  name             text not null check (length(name) between 2 and 120),
  commune          text not null default '',
  quartier         text not null default '',
  address          text not null default '',
  property_type    text not null default 'immeuble',
  notes            text not null default '',
  landlord_name    text not null default '',
  landlord_email   text not null default '' check (landlord_email = lower(landlord_email)),
  landlord_phone   text not null default '',
  commission_pct   numeric(5,2) not null default 10 check (commission_pct between 0 and 100),
  manager_id       uuid references public.profiles(id) on delete set null,
  archived         boolean not null default false,
  created_at       timestamptz not null default now()
);
create index if not exists gl_properties_landlord on public.gl_properties (landlord_email);
create index if not exists gl_properties_manager on public.gl_properties (manager_id);

create table if not exists public.gl_units (
  id           bigint generated always as identity primary key,
  property_id  bigint not null references public.gl_properties(id) on delete cascade,
  label        text not null check (length(label) between 1 and 80),
  unit_type    text not null default 'appartement',
  bedrooms     smallint not null default 0 check (bedrooms between 0 and 50),
  rent_default integer not null default 0 check (rent_default >= 0),
  notes        text not null default '',
  created_at   timestamptz not null default now()
);
create index if not exists gl_units_property on public.gl_units (property_id);

create table if not exists public.gl_leases (
  id            bigint generated always as identity primary key,
  unit_id       bigint not null references public.gl_units(id) on delete cascade,
  tenant_name   text not null check (length(tenant_name) between 2 and 120),
  tenant_phone  text not null default '',
  tenant_email  text not null default '' check (tenant_email = lower(tenant_email)),
  rent          integer not null check (rent >= 0),
  charges       integer not null default 0 check (charges >= 0),
  due_day       smallint not null default 5 check (due_day between 1 and 28),
  start_date    date not null,
  end_date      date,
  deposit       integer not null default 0 check (deposit >= 0),
  status        text not null default 'active' check (status in ('active', 'ended')),
  notes         text not null default '',
  created_at    timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index if not exists gl_leases_unit on public.gl_leases (unit_id);
create index if not exists gl_leases_tenant on public.gl_leases (tenant_email);
-- only one active lease per unit
create unique index if not exists gl_leases_one_active on public.gl_leases (unit_id) where status = 'active';

create table if not exists public.gl_payments (
  id           bigint generated always as identity primary key,
  lease_id     bigint not null references public.gl_leases(id) on delete cascade,
  period       date not null check (extract(day from period) = 1),   -- month paid for (1st of month)
  amount       integer not null check (amount > 0),
  paid_on      date not null default current_date,
  method       text not null default 'especes'
               check (method in ('especes', 'wave', 'orange_money', 'mtn_momo', 'moov_money', 'virement', 'cheque', 'autre')),
  reference    text not null default '',
  note         text not null default '',
  recorded_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists gl_payments_lease on public.gl_payments (lease_id, period);

create table if not exists public.gl_tickets (
  id            bigint generated always as identity primary key,
  unit_id       bigint not null references public.gl_units(id) on delete cascade,
  lease_id      bigint references public.gl_leases(id) on delete set null,
  reported_by   uuid default auth.uid() references public.profiles(id) on delete set null,
  reporter_name text not null default '',
  title         text not null check (length(title) between 3 and 120),
  description   text not null default '' check (length(description) <= 4000),
  category      text not null default 'autre'
                check (category in ('plomberie', 'electricite', 'climatisation', 'menuiserie', 'toiture', 'peinture', 'securite', 'nuisibles', 'autre')),
  urgency       text not null default 'normale' check (urgency in ('normale', 'urgente')),
  status        text not null default 'nouveau' check (status in ('nouveau', 'en_cours', 'attente_accord', 'resolu', 'ferme')),
  quote_amount  integer check (quote_amount >= 0),
  quote_status  text not null default 'aucun' check (quote_status in ('aucun', 'en_attente', 'accepte', 'refuse')),
  final_cost    integer check (final_cost >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  resolved_at   timestamptz
);
create index if not exists gl_tickets_unit on public.gl_tickets (unit_id, status);

create table if not exists public.gl_ticket_events (
  id          bigint generated always as identity primary key,
  ticket_id   bigint not null references public.gl_tickets(id) on delete cascade,
  author_id   uuid default auth.uid() references public.profiles(id) on delete set null,
  author_name text not null default '',
  author_role text not null default '',
  body        text not null default '' check (length(body) <= 4000),
  photo_path  text,
  created_at  timestamptz not null default now()
);
create index if not exists gl_ticket_events_ticket on public.gl_ticket_events (ticket_id, created_at);

create table if not exists public.gl_expenses (
  id           bigint generated always as identity primary key,
  property_id  bigint not null references public.gl_properties(id) on delete cascade,
  unit_id      bigint references public.gl_units(id) on delete set null,
  ticket_id    bigint references public.gl_tickets(id) on delete set null,
  category     text not null default 'reparation'
               check (category in ('reparation', 'entretien', 'eau_electricite', 'gardiennage', 'impots', 'assurance', 'autre')),
  description  text not null check (length(description) between 2 and 300),
  amount       integer not null check (amount > 0),
  spent_on     date not null default current_date,
  paid_by      text not null default 'gestionnaire' check (paid_by in ('gestionnaire', 'proprietaire', 'locataire')),
  receipt_path text,
  recorded_by  uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists gl_expenses_property on public.gl_expenses (property_id, spent_on);

create table if not exists public.gl_payouts (
  id            bigint generated always as identity primary key,
  property_id   bigint not null references public.gl_properties(id) on delete cascade,
  amount        integer not null check (amount > 0),
  paid_on       date not null default current_date,
  method        text not null default 'virement'
                check (method in ('especes', 'wave', 'orange_money', 'mtn_momo', 'moov_money', 'virement', 'cheque', 'autre')),
  reference     text not null default '',
  note          text not null default '',
  confirmed_at  timestamptz,           -- set by the landlord: "I received it"
  disputed_note text,                  -- set by the landlord: "I did not receive this"
  recorded_by   uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists gl_payouts_property on public.gl_payouts (property_id, paid_on);

create table if not exists public.gl_journal (
  id          bigint generated always as identity primary key,
  property_id bigint references public.gl_properties(id) on delete cascade,
  table_name  text not null,
  row_id      bigint,
  action      text not null,
  actor_id    uuid,
  actor_name  text not null default '',
  summary     text not null default '',
  old_data    jsonb,
  new_data    jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists gl_journal_property on public.gl_journal (property_id, created_at desc);

-- ---------- access helpers (security definer: they read past RLS on purpose) ----------
create or replace function public.gl_can_manage(pid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select gl_is_admin()
      or exists (select 1 from gl_properties p join profiles pr on pr.id = auth.uid()
                 where p.id = pid and p.manager_id = auth.uid() and pr.role = 'manager')
$$;

create or replace function public.gl_is_landlord(pid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select gl_my_email() <> '' and exists (select 1 from gl_properties p where p.id = pid and p.landlord_email = gl_my_email())
$$;

create or replace function public.gl_can_view(pid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select gl_can_manage(pid) or gl_is_landlord(pid)
$$;

create or replace function public.gl_unit_property(uid bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select property_id from gl_units where id = uid
$$;

create or replace function public.gl_lease_property(lid bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select u.property_id from gl_leases l join gl_units u on u.id = l.unit_id where l.id = lid
$$;

create or replace function public.gl_is_tenant(lid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select gl_my_email() <> '' and exists (select 1 from gl_leases l where l.id = lid and l.tenant_email = gl_my_email())
$$;

create or replace function public.gl_ticket_property(tid bigint) returns bigint
language sql stable security definer set search_path = public as $$
  select u.property_id from gl_tickets t join gl_units u on u.id = t.unit_id where t.id = tid
$$;

create or replace function public.gl_can_view_ticket(tid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from gl_tickets t join gl_units u on u.id = t.unit_id
                 where t.id = tid
                   and (gl_can_view(u.property_id) or (t.lease_id is not null and gl_is_tenant(t.lease_id))))
$$;

-- ---------- row level security ----------
alter table public.gl_properties    enable row level security;
alter table public.gl_units         enable row level security;
alter table public.gl_leases        enable row level security;
alter table public.gl_payments      enable row level security;
alter table public.gl_tickets       enable row level security;
alter table public.gl_ticket_events enable row level security;
alter table public.gl_expenses      enable row level security;
alter table public.gl_payouts       enable row level security;
alter table public.gl_journal       enable row level security;

do $$
declare t text;
begin
  -- start from a clean set of policies on our own tables (only gl_ tables are touched)
  for t in select format('drop policy %I on public.%I', policyname, tablename) from pg_policies
           where schemaname = 'public' and tablename like 'gl\_%'
  loop execute t; end loop;
end $$;

-- properties
-- (columns are checked directly here so that a freshly inserted row can be read back)
create policy gl_prop_select on public.gl_properties for select to authenticated
  using (gl_is_admin() or (manager_id = auth.uid() and gl_is_staff()) or (landlord_email <> '' and landlord_email = gl_my_email()));
create policy gl_prop_insert on public.gl_properties for insert to authenticated
  with check (gl_is_admin() or (gl_is_staff() and manager_id = auth.uid()));
create policy gl_prop_update on public.gl_properties for update to authenticated
  using (gl_can_manage(id)) with check (gl_is_admin() or manager_id = auth.uid());
create policy gl_prop_delete on public.gl_properties for delete to authenticated using (gl_is_admin());

-- units
create policy gl_unit_select on public.gl_units for select to authenticated using (gl_can_view(property_id));
create policy gl_unit_write  on public.gl_units for all to authenticated
  using (gl_can_manage(property_id)) with check (gl_can_manage(property_id));

-- leases (tenants read their own lease)
create policy gl_lease_select on public.gl_leases for select to authenticated
  using (gl_can_view(gl_unit_property(unit_id)) or tenant_email = gl_my_email() and gl_my_email() <> '');
create policy gl_lease_write on public.gl_leases for all to authenticated
  using (gl_can_manage(gl_unit_property(unit_id))) with check (gl_can_manage(gl_unit_property(unit_id)));

-- payments (tenants read their own)
create policy gl_pay_select on public.gl_payments for select to authenticated
  using (gl_can_view(gl_lease_property(lease_id)) or gl_is_tenant(lease_id));
create policy gl_pay_write on public.gl_payments for all to authenticated
  using (gl_can_manage(gl_lease_property(lease_id))) with check (gl_can_manage(gl_lease_property(lease_id)));

-- tickets
create policy gl_tk_select on public.gl_tickets for select to authenticated
  using (gl_can_view(gl_unit_property(unit_id)) or (lease_id is not null and gl_is_tenant(lease_id)));
create policy gl_tk_insert_staff on public.gl_tickets for insert to authenticated
  with check (gl_can_manage(gl_unit_property(unit_id)));
create policy gl_tk_insert_tenant on public.gl_tickets for insert to authenticated
  with check (lease_id is not null and gl_is_tenant(lease_id)
              and reported_by = auth.uid() and status = 'nouveau'
              and quote_amount is null and quote_status = 'aucun' and final_cost is null
              and exists (select 1 from public.gl_leases l where l.id = lease_id and l.unit_id = gl_tickets.unit_id and l.status = 'active'));
create policy gl_tk_update on public.gl_tickets for update to authenticated
  using (gl_can_manage(gl_unit_property(unit_id))) with check (gl_can_manage(gl_unit_property(unit_id)));
create policy gl_tk_delete on public.gl_tickets for delete to authenticated using (gl_is_admin());

-- ticket events (anyone who can see the ticket can add a message, signed with their own id)
create policy gl_te_select on public.gl_ticket_events for select to authenticated using (gl_can_view_ticket(ticket_id));
create policy gl_te_insert on public.gl_ticket_events for insert to authenticated
  with check (gl_can_view_ticket(ticket_id) and author_id = auth.uid());
create policy gl_te_delete on public.gl_ticket_events for delete to authenticated using (gl_is_admin());

-- expenses
create policy gl_exp_select on public.gl_expenses for select to authenticated using (gl_can_view(property_id));
create policy gl_exp_write on public.gl_expenses for all to authenticated
  using (gl_can_manage(property_id)) with check (gl_can_manage(property_id));

-- payouts
create policy gl_po_select on public.gl_payouts for select to authenticated using (gl_can_view(property_id));
create policy gl_po_write on public.gl_payouts for all to authenticated
  using (gl_can_manage(property_id)) with check (gl_can_manage(property_id));

-- journal: read-only for everyone who can see the property; written only by triggers
create policy gl_jr_select on public.gl_journal for select to authenticated using (gl_can_view(property_id));

grant select, insert, update, delete on public.gl_properties, public.gl_units, public.gl_leases, public.gl_payments,
  public.gl_tickets, public.gl_ticket_events, public.gl_expenses, public.gl_payouts to authenticated;
grant select on public.gl_journal to authenticated;
revoke all on public.gl_properties, public.gl_units, public.gl_leases, public.gl_payments, public.gl_tickets,
  public.gl_ticket_events, public.gl_expenses, public.gl_payouts, public.gl_journal from anon;

-- ---------- protections enforced by triggers ----------
-- Tenants and staff fill names automatically; the reporter cannot be faked.
create or replace function public.gl_ticket_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.reported_by := auth.uid();
    new.reporter_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()), gl_my_email(), '');
    new.created_at := now();
  else
    new.reported_by := old.reported_by; new.reporter_name := old.reporter_name; new.created_at := old.created_at;
    new.unit_id := old.unit_id; new.lease_id := old.lease_id;
    if new.status in ('resolu', 'ferme') and old.status not in ('resolu', 'ferme') then new.resolved_at := now(); end if;
    if new.status not in ('resolu', 'ferme') then new.resolved_at := null; end if;
    -- the landlord's decision on a quote can only be changed by the landlord (see gl_quote_decision)
    if current_setting('gl.landlord_decision', true) is distinct from 'on' then
      if new.quote_amount is distinct from old.quote_amount then
        new.quote_status := case when new.quote_amount is null then 'aucun' else 'en_attente' end;
      else
        new.quote_status := old.quote_status;
      end if;
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists gl_ticket_defaults on public.gl_tickets;
create trigger gl_ticket_defaults before insert or update on public.gl_tickets
  for each row execute function public.gl_ticket_defaults();

create or replace function public.gl_event_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
declare pid bigint := gl_ticket_property(new.ticket_id);
begin
  new.author_id := auth.uid();
  new.author_name := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()), gl_my_email(), '');
  new.author_role := case when gl_can_manage(pid) then 'gestionnaire'
                          when gl_is_landlord(pid) then 'proprietaire' else 'locataire' end;
  new.created_at := now();
  return new;
end $$;
drop trigger if exists gl_event_defaults on public.gl_ticket_events;
create trigger gl_event_defaults before insert on public.gl_ticket_events
  for each row execute function public.gl_event_defaults();

-- Money rows: who recorded them is always the logged-in user; payout confirmation is the landlord's alone.
create or replace function public.gl_money_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.recorded_by := auth.uid(); new.created_at := now();
  else
    new.recorded_by := old.recorded_by; new.created_at := old.created_at;
  end if;
  if tg_table_name = 'gl_payouts' and current_setting('gl.landlord_decision', true) is distinct from 'on' then
    if tg_op = 'INSERT' then new.confirmed_at := null; new.disputed_note := null;
    else
      -- any change to an already confirmed payout cancels the confirmation
      if (new.amount, new.paid_on, new.method, new.reference) is distinct from (old.amount, old.paid_on, old.method, old.reference) then
        new.confirmed_at := null;
      else
        new.confirmed_at := old.confirmed_at;
      end if;
      new.disputed_note := old.disputed_note;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists gl_money_defaults on public.gl_payments;
drop trigger if exists gl_money_defaults on public.gl_expenses;
drop trigger if exists gl_money_defaults on public.gl_payouts;
create trigger gl_money_defaults before insert or update on public.gl_payments for each row execute function public.gl_money_defaults();
create trigger gl_money_defaults before insert or update on public.gl_expenses for each row execute function public.gl_money_defaults();
create trigger gl_money_defaults before insert or update on public.gl_payouts  for each row execute function public.gl_money_defaults();

-- A manager can only assign a property to themselves; only an admin chooses another manager.
create or replace function public.gl_property_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.landlord_email := lower(trim(new.landlord_email));
  if not gl_is_admin() then
    if tg_op = 'INSERT' then new.manager_id := auth.uid(); else new.manager_id := old.manager_id; end if;
  end if;
  return new;
end $$;
drop trigger if exists gl_property_guard on public.gl_properties;
create trigger gl_property_guard before insert or update on public.gl_properties
  for each row execute function public.gl_property_guard();

create or replace function public.gl_lease_guard() returns trigger
language plpgsql as $$
begin
  new.tenant_email := lower(trim(new.tenant_email));
  return new;
end $$;
drop trigger if exists gl_lease_guard on public.gl_leases;
create trigger gl_lease_guard before insert or update on public.gl_leases
  for each row execute function public.gl_lease_guard();

-- ---------- journal (audit trail) ----------
create or replace function public.gl_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  pid bigint;
  who text := coalesce((select nullif(full_name, '') from profiles where id = auth.uid()), gl_my_email(), 'système');
  label text;
begin
  pid := case tg_table_name
    when 'gl_properties' then (r ->> 'id')::bigint
    when 'gl_units'      then (r ->> 'property_id')::bigint
    when 'gl_expenses'   then (r ->> 'property_id')::bigint
    when 'gl_payouts'    then (r ->> 'property_id')::bigint
    when 'gl_leases'     then gl_unit_property((r ->> 'unit_id')::bigint)
    when 'gl_payments'   then gl_lease_property((r ->> 'lease_id')::bigint)
    when 'gl_tickets'    then gl_unit_property((r ->> 'unit_id')::bigint)
  end;
  if pid is not null and not exists (select 1 from gl_properties where id = pid) then pid := null; end if;  -- whole property being deleted
  label := case tg_table_name
    when 'gl_payments' then 'Loyer ' || to_char((r ->> 'period')::date, 'MM/YYYY') || ' : ' || (r ->> 'amount') || ' FCFA'
    when 'gl_expenses' then 'Dépense « ' || (r ->> 'description') || ' » : ' || (r ->> 'amount') || ' FCFA'
    when 'gl_payouts'  then 'Reversement au propriétaire : ' || (r ->> 'amount') || ' FCFA'
    when 'gl_leases'   then 'Bail de ' || (r ->> 'tenant_name') || ' (' || (r ->> 'rent') || ' FCFA/mois)'
    when 'gl_units'    then 'Logement « ' || (r ->> 'label') || ' »'
    when 'gl_tickets'  then 'Panne « ' || (r ->> 'title') || ' » : ' || (r ->> 'status')
    else 'Bien « ' || (r ->> 'name') || ' »'
  end;
  if tg_op = 'UPDATE' and tg_table_name = 'gl_tickets' then
    -- only log ticket changes that matter (status, quote, cost)
    if (to_jsonb(new) ->> 'status', to_jsonb(new) ->> 'quote_amount', to_jsonb(new) ->> 'quote_status', to_jsonb(new) ->> 'final_cost')
       is not distinct from (to_jsonb(old) ->> 'status', to_jsonb(old) ->> 'quote_amount', to_jsonb(old) ->> 'quote_status', to_jsonb(old) ->> 'final_cost') then
      return null;
    end if;
  end if;
  insert into gl_journal (property_id, table_name, row_id, action, actor_id, actor_name, summary, old_data, new_data)
  values (pid, tg_table_name, (r ->> 'id')::bigint,
          case tg_op when 'INSERT' then 'ajout' when 'UPDATE' then 'modification' else 'suppression' end,
          auth.uid(), who, label,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['gl_properties', 'gl_units', 'gl_leases', 'gl_payments', 'gl_expenses', 'gl_payouts', 'gl_tickets'] loop
    execute format('drop trigger if exists gl_log on public.%I', t);
    -- property deletion cascades to the journal anyway, so log the other tables only after the fact
    execute format('create trigger gl_log after insert or update or delete on public.%I for each row execute function public.gl_log()', t);
  end loop;
end $$;

-- ---------- actions reserved to the landlord ----------
drop function if exists public.gl_quote_decision(bigint, boolean, text);
create function public.gl_quote_decision(tid bigint, accept boolean, p_note text default '')
returns void language plpgsql security definer set search_path = public as $$
declare pid bigint := gl_ticket_property(tid);
begin
  if pid is null or not gl_is_landlord(pid) then raise exception 'Réservé au propriétaire du bien'; end if;
  if not exists (select 1 from gl_tickets where id = tid and quote_status = 'en_attente') then
    raise exception 'Aucun devis en attente pour cette panne';
  end if;
  perform set_config('gl.landlord_decision', 'on', true);
  update gl_tickets set quote_status = case when accept then 'accepte' else 'refuse' end,
                        status = case when accept then 'en_cours' else status end
  where id = tid;
  insert into gl_ticket_events (ticket_id, body)
  values (tid, case when accept then 'Devis accepté par le propriétaire.' else 'Devis refusé par le propriétaire.' end
               || case when coalesce(trim(p_note), '') <> '' then ' ' || trim(p_note) else '' end);
  perform set_config('gl.landlord_decision', 'off', true);
end $$;

drop function if exists public.gl_payout_answer(bigint, boolean, text);
create function public.gl_payout_answer(pid_payout bigint, received boolean, p_note text default '')
returns void language plpgsql security definer set search_path = public as $$
declare pid bigint := (select property_id from gl_payouts where id = pid_payout);
begin
  if pid is null or not gl_is_landlord(pid) then raise exception 'Réservé au propriétaire du bien'; end if;
  perform set_config('gl.landlord_decision', 'on', true);
  update gl_payouts
     set confirmed_at = case when received then now() else null end,
         disputed_note = case when received then null else coalesce(nullif(trim(p_note), ''), 'Non reçu') end
   where id = pid_payout;
  perform set_config('gl.landlord_decision', 'off', true);
end $$;

-- ---------- team: the admin names managers (by email) ----------
create or replace function public.gl_set_role(target_email text, new_role text)
returns text language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not gl_is_admin() then raise exception 'Réservé à l''administrateur'; end if;
  if new_role not in ('user', 'manager') then raise exception 'Rôle invalide'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(target_email));
  if uid is null then raise exception 'Aucun compte avec cet email. La personne doit d''abord créer son compte sur le site.'; end if;
  if uid = auth.uid() then raise exception 'Vous ne pouvez pas changer votre propre rôle'; end if;
  if exists (select 1 from profiles where id = uid and role = 'admin') then raise exception 'Ce compte est administrateur'; end if;
  update profiles set role = new_role where id = uid;
  return new_role;
end $$;

create or replace function public.gl_team() returns table (id uuid, full_name text, email text, role text)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, u.email::text, p.role from profiles p join auth.users u on u.id = p.id
  where gl_is_admin() and p.role in ('admin', 'manager') order by p.role, p.full_name
$$;

-- Tenants see their own home in simple words, without the landlord's private details.
create or replace function public.gl_my_homes()
returns table (lease_id bigint, unit_id bigint, property_id bigint, unit_label text, property_name text, commune text, quartier text,
               address text, rent integer, charges integer, due_day smallint, start_date date, end_date date,
               status text, manager_name text, manager_phone text)
language sql stable security definer set search_path = public as $$
  select l.id, u.id, p.id, u.label, p.name, p.commune, p.quartier, p.address, l.rent, l.charges, l.due_day,
         l.start_date, l.end_date, l.status, coalesce(m.full_name, ''), coalesce(nullif(m.whatsapp, ''), m.phone, '')
  from gl_leases l join gl_units u on u.id = l.unit_id join gl_properties p on p.id = u.property_id
  left join profiles m on m.id = p.manager_id
  where gl_my_email() <> '' and l.tenant_email = gl_my_email()
  order by l.status, l.start_date desc
$$;

-- What the logged-in person can do in Gestion locative (drives the menu).
create or replace function public.gl_my_access() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'staff', gl_is_staff(),
    'admin', gl_is_admin(),
    'landlord', gl_my_email() <> '' and exists (select 1 from gl_properties where landlord_email = gl_my_email() and not archived),
    'tenant', gl_my_email() <> '' and exists (select 1 from gl_leases where tenant_email = gl_my_email()))
$$;

revoke all on function public.gl_quote_decision(bigint, boolean, text), public.gl_payout_answer(bigint, boolean, text),
  public.gl_set_role(text, text), public.gl_team(), public.gl_my_homes(), public.gl_my_access() from public, anon;
grant execute on function public.gl_quote_decision(bigint, boolean, text), public.gl_payout_answer(bigint, boolean, text),
  public.gl_set_role(text, text), public.gl_team(), public.gl_my_homes(), public.gl_my_access() to authenticated;

-- ---------- private storage for breakdown photos and receipts ----------
insert into storage.buckets (id, name, public)
values ('gestion', 'gestion', false)
on conflict (id) do update set public = false;

-- paths: <property_id>/<anything> for the manager and landlord of that property;
--        <property_id>/l<lease_id>/<file> for the tenant of that lease (breakdown photos),
--        so neighbours in the same building never see each other's files.
create or replace function public.gl_can_use_file(path text, writing boolean) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare pid bigint; lid bigint;
begin
  begin pid := split_part(path, '/', 1)::bigint; exception when others then return false; end;
  if gl_can_manage(pid) then return true; end if;
  if not writing and gl_is_landlord(pid) then return true; end if;
  if split_part(path, '/', 2) !~ '^l[0-9]+$' then return false; end if;
  lid := substr(split_part(path, '/', 2), 2)::bigint;
  return gl_my_email() <> '' and exists (
    select 1 from gl_leases l join gl_units u on u.id = l.unit_id
    where l.id = lid and u.property_id = pid and l.tenant_email = gl_my_email()
      and (not writing or l.status = 'active'));
end $$;

create or replace function public.gl_can_delete_file(path text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare pid bigint;
begin
  begin pid := split_part(path, '/', 1)::bigint; exception when others then return false; end;
  return gl_can_manage(pid);
end $$;

drop policy if exists gl_files_read on storage.objects;
drop policy if exists gl_files_insert on storage.objects;
drop policy if exists gl_files_delete on storage.objects;
create policy gl_files_read on storage.objects for select to authenticated
  using (bucket_id = 'gestion' and public.gl_can_use_file(name, false));
create policy gl_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'gestion' and public.gl_can_use_file(name, true));
create policy gl_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'gestion' and public.gl_can_delete_file(name));
