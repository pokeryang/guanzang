-- 普通游客收藏：每人只能读写自己的行。
-- 收藏内容与内容编辑无关，因此这里不写 allowlist，按 auth.uid() 隔离即可。
-- 前置：Supabase → Authentication → Sign In / Providers → Email 打开
--       “Allow new users to sign up”（否则游客注册直接失败）。

create table if not exists public.favorites (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entity text not null check (entity in ('person', 'mural')),
  item_id text not null,
  name text not null default '',
  img text not null default '',
  created_at timestamptz not null default now(),
  primary key (user_id, entity, item_id)
);

alter table public.favorites enable row level security;

drop policy if exists "own favorites read" on public.favorites;
create policy "own favorites read" on public.favorites
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "own favorites insert" on public.favorites;
create policy "own favorites insert" on public.favorites
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "own favorites update" on public.favorites;
create policy "own favorites update" on public.favorites
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "own favorites delete" on public.favorites;
create policy "own favorites delete" on public.favorites
  for delete to authenticated
  using (auth.uid() = user_id);

-- 按用户倒序读最近收藏
create index if not exists favorites_user_created_idx
  on public.favorites (user_id, created_at desc);
