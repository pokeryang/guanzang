-- 观·藏密壁画：数据库内每日快照备份（在 Supabase Dashboard → SQL Editor 粘贴执行一次）
-- 作用：每天把 overrides(id=1) 的 payload 复制一份到 overrides_backup，保留 90 天。
--
-- 说明：
--   1) 该表开启 RLS 且不建任何策略：匿名访客和登录用户都读不到，只有 postgres/service_role 可见。
--   2) 每天 03:17 UTC（北京时间 11:17）自动执行；脚本末尾会立刻做一次快照并回显结果。
--   3) 依赖 pg_cron。若下面的 create extension 报权限错误：
--      Dashboard → Database → Extensions → 搜索 pg_cron → 打开开关，再重新执行本文件。

create extension if not exists pg_cron;

create table if not exists public.overrides_backup (
  id bigserial primary key,
  rev integer,
  payload jsonb not null,
  captured_at timestamptz not null default now()
);

alter table public.overrides_backup enable row level security;

create index if not exists overrides_backup_captured_at_idx
  on public.overrides_backup (captured_at desc);

create or replace function public.snapshot_overrides() returns void
language sql as $$
  insert into public.overrides_backup (rev, payload)
  select rev, payload from public.overrides where id = 1;

  delete from public.overrides_backup
  where captured_at < now() - interval '90 days';
$$;

-- 幂等：同名任务已存在则先移除
do $$
begin
  if exists (select 1 from cron.job where jobname = 'overrides-daily-backup') then
    perform cron.unschedule('overrides-daily-backup');
  end if;
end $$;

select cron.schedule('overrides-daily-backup', '17 3 * * *', 'select public.snapshot_overrides()');

-- 立即快照一次，并回显备份表状态（应看到 snapshots = 1，latest 是刚才的时间）
select public.snapshot_overrides();

select count(*) as snapshots,
       max(captured_at) as latest,
       pg_size_pretty(sum(pg_column_size(payload))::bigint) as payload_total
from public.overrides_backup;
