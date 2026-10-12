-- K線研究室：觀察筆記（每位使用者自己的筆記，記下當時的日期與股價）
-- 在 Supabase 專案的 SQL Editor 貼上整段執行一次即可（可重複執行）。

create table if not exists public.notes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  symbol     text not null,
  body       text not null,
  price      numeric,
  created_at timestamptz not null default now(),
  -- 防止塞入過量資料：代號格式固定、每則 1–1000 字
  constraint notes_symbol_format check (symbol ~ '^[A-Z0-9.^=-]{1,15}$'),
  constraint notes_body_length check (char_length(body) between 1 and 1000)
);

create index if not exists notes_user_symbol_time on public.notes (user_id, symbol, created_at desc);

-- 每人最多 2000 則
create or replace function public.notes_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.notes where user_id = new.user_id) >= 2000 then
    raise exception '筆記已達 2000 則上限';
  end if;
  return new;
end;
$$;

drop trigger if exists notes_limit on public.notes;
create trigger notes_limit before insert on public.notes
  for each row execute function public.notes_limit();

-- 權限：每個人只能讀寫自己的筆記，其他人（包含未登入）完全看不到
alter table public.notes enable row level security;

drop policy if exists "read own notes" on public.notes;
create policy "read own notes" on public.notes
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "insert own notes" on public.notes;
create policy "insert own notes" on public.notes
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "delete own notes" on public.notes;
create policy "delete own notes" on public.notes
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.notes from anon;
grant select, insert, delete on public.notes to authenticated;
