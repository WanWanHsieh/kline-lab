-- K線研究室：每位使用者的自選股
-- 在 Supabase 專案的 SQL Editor 貼上整段執行一次即可（可重複執行）。

create table if not exists public.watchlists (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  symbols    text[] not null default '{}',
  updated_at timestamptz not null default now(),
  -- 防止塞入過量資料：最多 50 檔、每個代號 1–15 字元
  constraint watchlists_max_symbols check (cardinality(symbols) <= 50),
  constraint watchlists_symbol_format check (array_to_string(symbols, ',') ~ '^([A-Z0-9.^=-]{1,15}(,[A-Z0-9.^=-]{1,15})*)?$')
);

-- 每次更新自動記錄時間
create or replace function public.watchlists_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists watchlists_touch on public.watchlists;
create trigger watchlists_touch before update on public.watchlists
  for each row execute function public.watchlists_touch();

-- 權限：每個人只能讀寫自己的那一筆，其他人（包含未登入）完全看不到
alter table public.watchlists enable row level security;

drop policy if exists "read own watchlist" on public.watchlists;
create policy "read own watchlist" on public.watchlists
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own watchlist" on public.watchlists;
create policy "insert own watchlist" on public.watchlists
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "update own watchlist" on public.watchlists;
create policy "update own watchlist" on public.watchlists
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "delete own watchlist" on public.watchlists;
create policy "delete own watchlist" on public.watchlists
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.watchlists from anon;
grant select, insert, update, delete on public.watchlists to authenticated;
