-- =====================================================================
-- LAGOO : calendrier de disponibilité des séjours courts
-- To run once in Supabase > SQL Editor, after the main schema. Safe to run again.
--   * listing_blocks : nights that are not available (confirmed booking, owner unavailable…)
--     Each block covers the nights from start_date up to the night before end_date
--     (end_date = departure day, so a departure and a new arrival can share a day).
--   * visitors only see WHICH nights are taken (never who booked or why)
--   * requests can now carry arrival / departure dates and the number of guests;
--     the database refuses dates that are already taken.
-- =====================================================================

alter table public.leads add column if not exists check_in date;
alter table public.leads add column if not exists check_out date;
alter table public.leads add column if not exists guests smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'leads_stay_check') then
    alter table public.leads add constraint leads_stay_check check (
      (check_in is null and check_out is null)
      or (check_in is not null and check_out is not null and check_out > check_in and check_out - check_in <= 365));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'leads_guests_check') then
    alter table public.leads add constraint leads_guests_check check (guests is null or guests between 1 and 50);
  end if;
end $$;
grant insert (check_in, check_out, guests) on public.leads to anon, authenticated;
grant select (check_in, check_out, guests), update (check_in, check_out, guests) on public.leads to authenticated;

create table if not exists public.listing_blocks (
  id          bigint generated always as identity primary key,
  listing_id  bigint not null references public.listings(id) on delete cascade,
  start_date  date not null,
  end_date    date not null,
  kind        text not null default 'reserve' check (kind in ('reserve', 'indisponible')),
  note        text not null default '' check (length(note) <= 300),
  lead_id     bigint references public.leads(id) on delete set null,
  created_at  timestamptz not null default now(),
  check (end_date > start_date and end_date - start_date <= 366)
);
create index if not exists listing_blocks_listing on public.listing_blocks (listing_id, start_date);

alter table public.listing_blocks enable row level security;
drop policy if exists "blocks: admin all" on public.listing_blocks;
create policy "blocks: admin all" on public.listing_blocks for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.listing_blocks from anon;
grant select, insert, update, delete on public.listing_blocks to authenticated;

-- Public: only the taken nights of an open short-stay listing, from today on.
create or replace function public.listing_busy(lid bigint)
returns table (start_date date, end_date date)
language sql stable security definer set search_path = public as $$
  select b.start_date, b.end_date from listing_blocks b
  where b.listing_id = lid and b.end_date > current_date and listing_is_open(lid)
    and exists (select 1 from listings l where l.id = lid and l.listing_type = 'short_stay')
  order by b.start_date
$$;
revoke all on function public.listing_busy(bigint) from public;
grant execute on function public.listing_busy(bigint) to anon, authenticated;

-- Refuse a request for dates in the past, nights already taken, or too many guests.
create or replace function public.leads_check_stay() returns trigger
language plpgsql security definer set search_path = public as $$
declare mx integer;
begin
  if new.check_in is null then return new; end if;
  if new.check_in < current_date then raise exception 'La date d''arrivée est déjà passée.'; end if;
  if exists (select 1 from listing_blocks b where b.listing_id = new.listing_id
             and new.check_in < b.end_date and new.check_out > b.start_date) then
    raise exception 'Ces dates ne sont plus disponibles. Choisissez d''autres dates dans le calendrier.';
  end if;
  select max_guests into mx from listings where id = new.listing_id;
  if mx is not null and new.guests is not null and new.guests > mx then
    raise exception 'Ce logement accueille % voyageurs au maximum.', mx;
  end if;
  return new;
end $$;
drop trigger if exists leads_check_stay on public.leads;
create trigger leads_check_stay before insert on public.leads
  for each row execute function public.leads_check_stay();
