-- K線研究室：匿名使用統計（只記每天的匿名代碼與最後出現時間，不記 IP、不記帳號）
-- 在 Supabase 專案的 SQL Editor 貼上整段執行一次即可（可重複執行）。

create table if not exists public.site_visits (
  day        date not null,
  visitor    uuid not null,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  primary key (day, visitor)
);
create index if not exists site_visits_last_seen on public.site_visits (last_seen);

-- 沒有任何讀寫權限：只能透過下面兩個函式記錄與查詢
alter table public.site_visits enable row level security;
revoke all on public.site_visits from anon, authenticated;

-- 可以看統計的管理員帳號
create table if not exists public.site_admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.site_admins enable row level security;
revoke all on public.site_admins from anon, authenticated;

-- 訪客回報（網頁開著時每 2 分鐘一次）；順便清掉 90 天以前的紀錄
create or replace function public.record_visit(p_visitor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Asia/Taipei')::date;
begin
  if p_visitor is null then return; end if;
  insert into public.site_visits (day, visitor) values (today, p_visitor)
  on conflict (day, visitor) do update set last_seen = now();
  if random() < 0.01 then
    delete from public.site_visits where day < today - 90;
  end if;
end;
$$;
revoke execute on function public.record_visit(uuid) from public;
grant execute on function public.record_visit(uuid) to anon, authenticated;

-- 管理員查詢：目前線上（5 分鐘內有回報）、今天、近 7 天、近 30 天每天的人數
create or replace function public.get_visit_stats() returns json
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'Asia/Taipei')::date;
begin
  if not exists (select 1 from public.site_admins where user_id = auth.uid()) then
    raise exception 'not allowed';
  end if;
  return json_build_object(
    'online', (select count(distinct visitor) from public.site_visits where last_seen > now() - interval '5 minutes'),
    'today', (select count(*) from public.site_visits where day = today),
    'week', (select count(distinct visitor) from public.site_visits where day > today - 7),
    'days', (select coalesce(json_agg(json_build_object('day', day, 'n', n) order by day), '[]'::json)
             from (select day, count(*) as n from public.site_visits where day > today - 30 group by day) t)
  );
end;
$$;
revoke execute on function public.get_visit_stats() from public, anon;
grant execute on function public.get_visit_stats() to authenticated;
