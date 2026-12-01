-- 第二层防护：写权限只认管理员账号，即使有人注册成功也写不进去。
-- 管理员 uid 已填好（Authentication → Users 里那个账号）；换账号时改这里重跑。
-- 前提：hardening.sql 已执行过（会覆盖同名 policy）。

drop policy if exists "authed insert overrides" on public.overrides;
create policy "authed insert overrides" on public.overrides
  for insert to authenticated
  with check (id = 1 and auth.uid()::text = '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48');

drop policy if exists "authed update overrides" on public.overrides;
create policy "authed update overrides" on public.overrides
  for update to authenticated
  using (id = 1 and auth.uid()::text = '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48')
  with check (id = 1 and auth.uid()::text = '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48');

drop policy if exists "uploads authenticated insert" on storage.objects;
create policy "uploads authenticated insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'uploads' and auth.uid()::text = '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48');
