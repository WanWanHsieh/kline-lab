-- K線研究室：記錄每家公司的月營收第一次出現在官方資料的日期（用來篩選「最新公布」）
-- 在 Supabase 專案的 SQL Editor 貼上整段執行一次即可（可重複執行）。

create table if not exists public.revenue_seen (
  ym         text not null,      -- 營收年月，例如 2026-09
  code       text not null,      -- 公司代號
  first_seen date not null,      -- 第一次出現的日期；1900-01-01 代表記錄開始前就已公布
  primary key (ym, code),
  constraint revenue_seen_ym check (ym ~ '^\d{4}-\d{2}$'),
  constraint revenue_seen_code check (code ~ '^[0-9A-Z]{4,6}$')
);

alter table public.revenue_seen enable row level security;
revoke all on public.revenue_seen from anon, authenticated;

-- 伺服器每次更新營收資料時呼叫：新出現的公司記下今天，回傳這個月份所有公司的日期
create or replace function public.mark_revenue_seen(p_ym text, p_codes text[])
returns table (code text, first_seen date)
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Taipei')::date;
  first_time boolean := not exists (select 1 from public.revenue_seen s where s.ym = p_ym);
begin
  if p_ym !~ '^\d{4}-\d{2}$' or coalesce(array_length(p_codes, 1), 0) > 3000 then
    raise exception 'invalid input';
  end if;
  insert into public.revenue_seen (ym, code, first_seen)
  select p_ym, c, case when first_time then date '1900-01-01' else today end
  from unnest(p_codes) as c
  where c ~ '^[0-9A-Z]{4,6}$'
  on conflict do nothing;
  -- 只保留最近 6 個月份
  delete from public.revenue_seen s where s.ym < to_char((today - interval '6 months'), 'YYYY-MM');
  return query select s.code, s.first_seen from public.revenue_seen s where s.ym = p_ym;
end;
$$;
revoke execute on function public.mark_revenue_seen(text, text[]) from public;
grant execute on function public.mark_revenue_seen(text, text[]) to anon, authenticated;
