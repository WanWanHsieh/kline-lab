-- K線研究室：每位使用者的個人設定（停損停利的成本與張數、手續費折扣、到價提醒）
-- 在 Supabase 專案的 SQL Editor 貼上整段執行一次即可（可重複執行）。

create table if not exists public.user_prefs (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  -- 防止塞入過量資料：整份設定不超過 64 KB
  constraint user_prefs_size check (pg_column_size(data) <= 65536)
);

create or replace function public.user_prefs_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists user_prefs_touch on public.user_prefs;
create trigger user_prefs_touch before update on public.user_prefs
  for each row execute function public.user_prefs_touch();

-- 權限：每個人只能讀寫自己的那一筆，其他人（包含未登入）完全看不到
alter table public.user_prefs enable row level security;

drop policy if exists "read own prefs" on public.user_prefs;
create policy "read own prefs" on public.user_prefs
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own prefs" on public.user_prefs;
create policy "insert own prefs" on public.user_prefs
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "update own prefs" on public.user_prefs;
create policy "update own prefs" on public.user_prefs
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

revoke all on public.user_prefs from anon;
grant select, insert, update on public.user_prefs to authenticated;
