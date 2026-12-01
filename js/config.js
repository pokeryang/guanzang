/* 站点运行配置：集中放后端地址与资源前缀，data.js / auth.js 都从这里读。
 *
 * assetBase：把数据里的 "assets/..." 改写到国内对象存储/CDN。
 *   留空 = 使用仓库内静态文件（GitHub Pages）。
 *   例：assets/ 整体传到 OSS 桶根目录后，
 *       assetBase: 'https://img.example.com/assets'（自定义域名，需备案）
 *       或 'https://bucket.oss-cn-hangzhou.aliyuncs.com/assets'（默认域名，无需备案）
 *   同步脚本见 tools/oss_sync.sh。
 */
window.MURAL_CONFIG = Object.assign({}, window.MURAL_CONFIG || {}, {
  supabaseUrl: 'https://nxyzfdrahwmtphngssmy.supabase.co',
  /* publishable key 可以出现在前端；service_role / secret key 永远不要放进仓库 */
  supabaseKey: 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q',
  storageBucket: 'uploads',
  assetBase: ''
});
