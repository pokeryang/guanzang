/* 站点运行配置：集中放后端地址与资源前缀，data.js / auth.js 都从这里读。
 *
 * assetBase：把数据里的 "assets/..." 改写到国内对象存储/CDN。
 *   留空 = 使用仓库内静态文件（GitHub Pages）。
 *   现用阿里云 OSS（公共读），同步脚本 tools/oss_sync.py。
 */
window.MURAL_CONFIG = Object.assign({}, window.MURAL_CONFIG || {}, {
  supabaseUrl: 'https://nxyzfdrahwmtphngssmy.supabase.co',
  /* publishable key 可以出现在前端；service_role / secret key 永远不要放进仓库 */
  supabaseKey: 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q',
  /* 管理员 uid：与 supabase/allowlist.sql 一致，只用于前端隐藏编辑入口 */
  adminUid: '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48',
  storageBucket: 'uploads',
  assetBase: 'https://zangmi-assets.oss-cn-hangzhou.aliyuncs.com/assets'
});
