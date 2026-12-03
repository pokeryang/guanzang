/* 上传入口：校验当前 Supabase 登录用户就是管理员，签发一个只能用 5 分钟的 OSS 预签名 PUT URL。
 * 浏览器拿到 URL 后直传华东 OSS，AccessKey 永远不出服务端；数据里只保存公开 URL。
 * Secrets（项目 → Edge Functions → Secrets）：OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET /
 * OSS_ENDPOINT / OSS_BUCKET / ADMIN_UID；SUPABASE_URL 与 SUPABASE_ANON_KEY 由平台自动注入。 */
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const AK = Deno.env.get('OSS_ACCESS_KEY_ID') || '';
const SK = Deno.env.get('OSS_ACCESS_KEY_SECRET') || '';
const ENDPOINT = (Deno.env.get('OSS_ENDPOINT') || 'https://oss-cn-hangzhou.aliyuncs.com')
  .replace(/^https?:\/\//, '').replace(/\/+$/, '');
const BUCKET = Deno.env.get('OSS_BUCKET') || 'zangmi-assets';
const ADMIN_UID = Deno.env.get('ADMIN_UID') || '';
const MAX_BYTES = 8 * 1024 * 1024;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, CORS),
  });
}

async function hmacSha1Base64(secret: string, data: string) {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  let bin = '';
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const auth = req.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return json({ error: '未登录' }, 401);
  const userRes = await fetch(SUPABASE_URL + '/auth/v1/user', {
    headers: { Authorization: auth, apikey: ANON_KEY },
  });
  if (!userRes.ok) return json({ error: '登录已失效，请重新登录' }, 401);
  const user = await userRes.json();
  if (!ADMIN_UID || user?.id !== ADMIN_UID) return json({ error: '没有上传权限' }, 403);

  let body: { type?: string; size?: number } = {};
  try { body = await req.json(); } catch { /* 空 body 按 jpeg 处理 */ }
  const type = String(body.type || 'image/jpeg').toLowerCase();
  if (!/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: '只允许 jpeg/png/webp' }, 400);
  if (Number(body.size) > MAX_BYTES) return json({ error: '图片超过 8MB' }, 400);

  const ext = type.endsWith('png') ? 'png' : type.endsWith('webp') ? 'webp' : 'jpg';
  const key = 'uploads/u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + '.' + ext;
  const expires = Math.floor(Date.now() / 1000) + 300;
  /* OSS V1 签名把请求头 Content-Type 纳入校验，前端 PUT 必须带同一个值 */
  const stringToSign = 'PUT\n\n' + type + '\n' + expires + '\n/' + BUCKET + '/' + key;
  const signature = await hmacSha1Base64(SK, stringToSign);
  const host = BUCKET + '.' + ENDPOINT;
  const uploadUrl = 'https://' + host + '/' + key +
    '?OSSAccessKeyId=' + encodeURIComponent(AK) +
    '&Expires=' + expires +
    '&Signature=' + encodeURIComponent(signature);

  return json({
    uploadUrl,
    publicUrl: 'https://' + host + '/' + key,
    contentType: type,
    expires,
  });
});
