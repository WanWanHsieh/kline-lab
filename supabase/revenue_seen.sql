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
--
-- 權限：只開放 service_role（伺服器用 SUPABASE_SERVICE_KEY 呼叫），anon／authenticated 不能執行。
-- 函式內仍保留下面的防護，作為第二層（例如 service key 外洩或伺服器 bug 時限制可寫入的範圍）：
--   * p_ym 必須是 YYYY-MM，而且只能是台北時間的「當月」、「上個月」或「上上個月」（月初官方資料可能還停在上上個月），否則回傳空結果、不寫入
--   * p_codes 超過 3000 個直接回傳空結果；元素只接受台股代號格式（4~6 碼大寫英數），去重後才寫入
--   * 每個月份最多 4000 列（上市櫃約 1800 家，留餘裕），超過就不再新增
--   * 用 pg_advisory_xact_lock 把同一個月份的呼叫排隊，「是否第一次記錄」的判斷與寫入不會互相搶
--   * 每次呼叫順便清掉 6 個月前與「未來月份」的資料（含先前可能被灌進去的垃圾）
--
-- 殘留風險：只有持有 service_role key 的人能呼叫；key 外洩的話仍可在「當月／上個月／上上個月」
-- 搶先寫入真實代號，改寫 first_seen（但 service_role 本來就能直接讀寫整個資料庫，風險等同 key 外洩本身）。
-- 注意：舊版把這個函式 grant 給 anon；已部署的正式庫要先部署新版程式並設定 SUPABASE_SERVICE_KEY，
-- 再執行本檔（或 2026-11-lock-to-service-role.sql），否則伺服器會呼叫失敗。
create or replace function public.mark_revenue_seen(p_ym text, p_codes text[])
returns table (code text, first_seen date)
language plpgsql security definer set search_path = '' as $$
declare
  today      date := (now() at time zone 'Asia/Taipei')::date;
  this_ym    text := to_char((now() at time zone 'Asia/Taipei')::date, 'YYYY-MM');
  prev_ym    text := to_char((now() at time zone 'Asia/Taipei')::date - interval '1 month', 'YYYY-MM');
  prev2_ym   text := to_char((now() at time zone 'Asia/Taipei')::date - interval '2 months', 'YYYY-MM');
  max_codes  constant int := 3000;
  max_rows   constant int := 4000;
  first_time boolean;
  n_rows     int;
  clean      text[];
begin
  if p_ym is null or p_ym !~ '^\d{4}-\d{2}$' or p_ym not in (this_ym, prev_ym, prev2_ym) then
    return;
  end if;
  if p_codes is null or coalesce(array_length(p_codes, 1), 0) > max_codes then
    return;
  end if;

  perform pg_advisory_xact_lock(hashtext('mark_revenue_seen:' || p_ym));

  select coalesce(array_agg(distinct c), '{}') into clean
  from unnest(p_codes) as c
  where c ~ '^[0-9A-Z]{4,6}$';

  select count(*) into n_rows from public.revenue_seen s where s.ym = p_ym;
  first_time := (n_rows = 0);

  if n_rows < max_rows and coalesce(array_length(clean, 1), 0) > 0 then
    insert into public.revenue_seen (ym, code, first_seen)
    select p_ym, c, case when first_time then date '1900-01-01' else today end
    from unnest(clean) as c
    order by c
    limit max_rows - n_rows
    on conflict do nothing;
  end if;

  -- 只保留最近 6 個月份，並清掉未來月份
  delete from public.revenue_seen s
  where s.ym < to_char(today - interval '6 months', 'YYYY-MM') or s.ym > this_ym;

  return query select s.code, s.first_seen from public.revenue_seen s where s.ym = p_ym;
end;
$$;
revoke execute on function public.mark_revenue_seen(text, text[]) from public, anon, authenticated;
grant execute on function public.mark_revenue_seen(text, text[]) to service_role;
