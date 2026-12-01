#!/usr/bin/env bash
# 把 assets/（壁画、人物图、3D 视频、设计资源）同步到阿里云 OSS 桶。
# 站点 HTML/JS/CSS 仍由 GitHub Pages 托管，页面里的图片前缀通过 js/config.js 的 assetBase 指向 OSS。
#
# 前置：
#   1) 安装 ossutil：https://help.aliyun.com/zh/oss/developer-reference/install-ossutil
#   2) 写入凭据（AK/SK 只落在本机 ossutil 配置里，不进仓库、不进命令行历史）：
#        ossutil config -e oss-cn-hangzhou.aliyuncs.com -i <AccessKeyId> -k <AccessKeySecret>
#   3) 桶权限设为公共读（读图片不需要登录），并按需开启 CDN。
#
# 用法：
#   OSS_BUCKET=zangmi-assets ./tools/oss_sync.sh            # 增量同步（按 mtime/size 跳过未变文件）
#   OSS_BUCKET=zangmi-assets ./tools/oss_sync.sh --delete   # 同时删除 OSS 上多余文件（谨慎）
set -euo pipefail

: "${OSS_BUCKET:?请先设置 OSS_BUCKET（桶名，不含 oss:// 前缀）}"

cd "$(dirname "$0")/.."

EXTRA=()
if [ "${1:-}" = "--delete" ]; then
  EXTRA=(--delete)
fi

ossutil cp -r assets "oss://$OSS_BUCKET/assets/" --update --jobs 8 "${EXTRA[@]}"

echo "同步完成。把 js/config.js 里的 assetBase 设为："
echo "  https://$OSS_BUCKET.oss-cn-hangzhou.aliyuncs.com/assets"
