-- 观·藏密壁画：用户投稿 + 审核发布（期1/期2）
--
-- 目标：
--   1) 注册用户可以「提交新条目」和「提议修改已有条目」，写入 contributions 表（默认 pending）；
--   2) 普通用户只能看到/撤回自己的投稿，不能写 overrides（发布数据仍只有一条，由审核放行）；
--   3) 审核（staff）通过时由 promote_contribution 以 security definer 权限把结果合并进
--      overrides 单行 JSON，并对「新增」在服务端分配 id，避免多端并发时客户端 nextId 撞号；
--   4) 期2：编辑类投稿带 base（提交时被改字段的基线快照），审核界面逐字段对比提示过期，
--      通过时可携带修改后的 payload（审核人先编辑再放行）。
--
-- 本文件只创建新表/函数，不改动现有 overrides 数据。执行后站点行为不变，
-- 直到前端带 ?contrib=1（或测试版）并放开注册才会出现投稿入口。
--
-- 执行顺序：schema.sql → hardening.sql → allowlist.sql → 本文件。
-- 媒体说明：投稿图片仍走 oss-upload-url 直传 OSS（uploads/ 前缀，公共读、键名不可猜）。
-- 审核前图片技术上可被拿到直链的人访问；「私有待审前缀 + 签名读取」需要改桶策略，暂缓。

-- ---------------------------------------------------------------------------
-- 1. 审核角色（staff）
-- ---------------------------------------------------------------------------
create table if not exists public.staff (
  uid uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'moderator' check (role in ('admin', 'moderator')),
  created_at timestamptz not null default now()
);

insert into public.staff(uid, role)
values ('08210ea6-c7e2-4e81-9fb6-a82afbfcfa48', 'admin')
on conflict (uid) do nothing;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff where uid = auth.uid());
$$;

revoke all on function public.is_staff() from public, anon;
grant execute on function public.is_staff() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. 投稿表
-- ---------------------------------------------------------------------------
create table if not exists public.contributions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  user_email text default (auth.jwt() ->> 'email'),
  kind text not null check (kind in ('new', 'edit')),
  entity text not null check (entity in ('person', 'mural', 'temple', 'event', 'sect')),
  target_id text,
  payload jsonb not null,
  /* 提交时被修改字段的基线值（仅 edit）；审核时逐字段对比判断原记录是否已被改过 */
  base jsonb,
  base_hash text,
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'withdrawn')),
  reject_reason text,
  result_id text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  constraint contributions_edit_target check (kind <> 'edit' or target_id is not null),
  constraint contributions_payload_shape check (
    jsonb_typeof(payload) = 'object'
    and octet_length(payload::text) <= 524288
    and position('data:image' in payload::text) = 0
  ),
  constraint contributions_note_len check (note is null or char_length(note) <= 500)
);

create index if not exists contributions_status_created on public.contributions (status, created_at);
create index if not exists contributions_user_created on public.contributions (user_id, created_at desc);

alter table public.contributions enable row level security;

drop policy if exists "contrib select own or staff" on public.contributions;
create policy "contrib select own or staff" on public.contributions
  for select to authenticated
  using (user_id = auth.uid() or public.is_staff());

drop policy if exists "contrib insert own pending" on public.contributions;
create policy "contrib insert own pending" on public.contributions
  for insert to authenticated
  with check (user_id = auth.uid() and status = 'pending');

-- 用户只能把自己的待审投稿撤回；通过/驳回只能走 RPC（或 staff 更新）
drop policy if exists "contrib withdraw own" on public.contributions;
create policy "contrib withdraw own" on public.contributions
  for update to authenticated
  using (user_id = auth.uid() and status = 'pending')
  with check (user_id = auth.uid() and status = 'withdrawn');

drop policy if exists "contrib staff update" on public.contributions;
create policy "contrib staff update" on public.contributions
  for update to authenticated
  using (public.is_staff())
  with check (public.is_staff());

grant select, insert, update on public.contributions to authenticated;

-- ---------------------------------------------------------------------------
-- 3. 审核动作流水（通过/驳回留痕）
-- ---------------------------------------------------------------------------
create table if not exists public.moderation_actions (
  id bigserial primary key,
  contribution_id uuid not null references public.contributions(id) on delete cascade,
  actor uuid default auth.uid() references auth.users(id) on delete set null,
  action text not null check (action in ('approve', 'reject', 'comment')),
  note text,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists moderation_actions_contrib on public.moderation_actions (contribution_id, created_at);

alter table public.moderation_actions enable row level security;

drop policy if exists "moderation staff read" on public.moderation_actions;
create policy "moderation staff read" on public.moderation_actions
  for select to authenticated
  using (public.is_staff());

grant select on public.moderation_actions to authenticated;

-- ---------------------------------------------------------------------------
-- 4. 新增记录的 id 序列：9 开头五位，避开 Excel 基础数据的 P001.. / M1541 等
-- ---------------------------------------------------------------------------
create table if not exists public.id_seq (
  entity text primary key,
  n bigint not null default 0
);

insert into public.id_seq(entity)
values ('sect'), ('temple'), ('person'), ('event'), ('mural')
on conflict (entity) do nothing;

-- ---------------------------------------------------------------------------
-- 5. 审核通过：把投稿结果合并进 overrides 单行
--    - 新增：服务端分配 id（P900001 …）并追加到 adds
--    - 修改：把 payload 并入 patches[entity][target_id]
--    - p_payload 非空 = 审核人调整后再放行
-- ---------------------------------------------------------------------------
create or replace function public.promote_contribution(
  p_id uuid,
  p_payload jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.contributions;
  v_payload jsonb;
  v_delta jsonb;
  v_prefix text;
  v_seq bigint;
  v_new_id text;
  v_result text;
  v_rev integer;
begin
  if not public.is_staff() then
    raise exception '没有审核权限' using errcode = '42501';
  end if;

  select * into c from public.contributions where id = p_id for update;
  if not found then raise exception '投稿不存在'; end if;
  if c.status <> 'pending' then raise exception '该投稿已处理：%', c.status; end if;

  v_payload := coalesce(p_payload, c.payload);
  if jsonb_typeof(v_payload) <> 'object' then
    raise exception '投稿内容格式错误';
  end if;
  if position('data:image' in v_payload::text) > 0 then
    raise exception '图片必须先上传为文件，不能以 base64 内联提交';
  end if;

  select payload into v_delta from public.overrides where id = 1 for update;
  if v_delta is null then
    raise exception '发布数据行不存在（先执行 schema.sql）';
  end if;
  /* jsonb 的 || 是浅合并且右侧优先，不能拿空模板兜底：会把已有 adds/patches/dels 整体覆盖成空。
     逐键兜底，只补缺失的顶层键，保留全部已有增量。 */
  v_delta := jsonb_build_object(
    'v', coalesce(v_delta -> 'v', '1'::jsonb),
    'adds', coalesce(v_delta -> 'adds', '{}'::jsonb),
    'patches', coalesce(v_delta -> 'patches', '{}'::jsonb),
    'dels', coalesce(v_delta -> 'dels', '{}'::jsonb)
  );

  if c.kind = 'new' then
    v_prefix := case c.entity
      when 'sect' then 'S' when 'temple' then 'T' when 'person' then 'P'
      when 'event' then 'E' else 'M' end;
    update public.id_seq set n = n + 1 where entity = c.entity returning n into v_seq;
    if v_seq is null then
      insert into public.id_seq(entity, n) values (c.entity, 1)
      on conflict (entity) do update set n = public.id_seq.n + 1
      returning n into v_seq;
    end if;
    v_new_id := v_prefix || '9' || lpad(v_seq::text, 5, '0');
    v_payload := v_payload || jsonb_build_object('id', v_new_id);
    v_delta := jsonb_set(
      v_delta,
      array['adds', c.entity],
      coalesce(v_delta -> 'adds' -> c.entity, '[]'::jsonb) || jsonb_build_array(v_payload),
      true
    );
    v_result := v_new_id;
  else
    v_result := c.target_id;
    v_delta := jsonb_set(
      v_delta,
      array['patches', c.entity, c.target_id],
      coalesce(v_delta -> 'patches' -> c.entity -> c.target_id, '{}'::jsonb)
        || v_payload
        || jsonb_build_object('id', c.target_id),
      true
    );
  end if;

  update public.overrides set payload = v_delta where id = 1 returning rev into v_rev;

  update public.contributions
     set status = 'approved', result_id = v_result,
         decided_by = auth.uid(), decided_at = now()
   where id = p_id;

  insert into public.moderation_actions(contribution_id, actor, action, payload)
  values (p_id, auth.uid(), 'approve', v_payload);

  return jsonb_build_object('ok', true, 'entity', c.entity, 'id', v_result, 'rev', v_rev);
end $$;

revoke all on function public.promote_contribution(uuid, jsonb) from public, anon;
grant execute on function public.promote_contribution(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. 驳回：必须给原因（提交者在「我的提交」里能看到）
-- ---------------------------------------------------------------------------
create or replace function public.reject_contribution(
  p_id uuid,
  p_reason text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  c public.contributions;
begin
  if not public.is_staff() then
    raise exception '没有审核权限' using errcode = '42501';
  end if;

  select * into c from public.contributions where id = p_id for update;
  if not found then raise exception '投稿不存在'; end if;
  if c.status <> 'pending' then raise exception '该投稿已处理：%', c.status; end if;

  update public.contributions
     set status = 'rejected', reject_reason = nullif(trim(p_reason), ''),
         decided_by = auth.uid(), decided_at = now()
   where id = p_id;

  insert into public.moderation_actions(contribution_id, actor, action, note)
  values (p_id, auth.uid(), 'reject', nullif(trim(p_reason), ''));
end $$;

revoke all on function public.reject_contribution(uuid, text) from public, anon;
grant execute on function public.reject_contribution(uuid, text) to authenticated;
