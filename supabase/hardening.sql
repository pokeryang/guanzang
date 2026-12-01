-- 观·藏密壁画：数据层硬化（在 Supabase Dashboard → SQL Editor 粘贴执行一次）
-- 目标：
--   1) 公开站只读：任何游客都不能再写 overrides 表（原来 anon 可 insert/update，等于全站数据可被任意人清空）
--   2) 写入必须登录：只有 authenticated（管理员账号）能写
--   3) 并发保护：rev 列 + 触发器自增，客户端用 PATCH ?rev=eq.N 做乐观锁
--   4) 写入校验：payload 必须是 v1 对象、<= 2MB、不含内联 base64
--   5) 上传桶同样收紧：只有登录用户能往 uploads 桶里写
--
-- 执行后必须完成两步，编辑功能才可用：
--   a) Dashboard → Authentication → Users → Add user（邮箱 + 密码，勾选 Auto Confirm）
--   b) 用该邮箱密码在网站右上角「登录」
-- 读取（select）保持公开，访客照常浏览。

-- ---------------------------------------------------------------------------
-- 1. 乐观锁版本号
-- ---------------------------------------------------------------------------
alter table public.overrides add column if not exists rev integer not null default 0;

create or replace function public.overrides_touch() returns trigger
language plpgsql as $$
begin
  new.rev := coalesce(old.rev, 0) + 1;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists overrides_touch on public.overrides;
create trigger overrides_touch
  before update on public.overrides
  for each row execute function public.overrides_touch();

-- ---------------------------------------------------------------------------
-- 2. 写入校验（NOT VALID：不扫描历史行，只约束此后的写入）
-- ---------------------------------------------------------------------------
alter table public.overrides drop constraint if exists overrides_payload_shape;
alter table public.overrides add constraint overrides_payload_shape check (
  jsonb_typeof(payload) = 'object'
  and payload ->> 'v' = '1'
  and octet_length(payload::text) <= 2097152
  and position('data:image' in payload::text) = 0
) not valid;

-- ---------------------------------------------------------------------------
-- 3. RLS：公开读，登录写
-- ---------------------------------------------------------------------------
alter table public.overrides enable row level security;

drop policy if exists "public read overrides" on public.overrides;
create policy "public read overrides" on public.overrides
  for select using (true);

-- 关闭匿名写入（这两个策略是旧的公开写入口）
drop policy if exists "public insert overrides" on public.overrides;
drop policy if exists "public update overrides" on public.overrides;

drop policy if exists "authed insert overrides" on public.overrides;
create policy "authed insert overrides" on public.overrides
  for insert to authenticated with check (id = 1);

drop policy if exists "authed update overrides" on public.overrides;
create policy "authed update overrides" on public.overrides
  for update to authenticated using (id = 1) with check (id = 1);

-- ---------------------------------------------------------------------------
-- 4. 上传桶：只有登录用户能写（读取仍是公开桶）
-- ---------------------------------------------------------------------------
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and cmd in ('INSERT', 'ALL')
      and 'anon' = any(roles)
      and (coalesce(qual, '') like '%uploads%' or coalesce(with_check, '') like '%uploads%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

drop policy if exists "uploads authenticated insert" on storage.objects;
create policy "uploads authenticated insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'uploads');

-- 校验结果
select id, rev, octet_length(payload::text) as payload_bytes, updated_at
from public.overrides where id = 1;
