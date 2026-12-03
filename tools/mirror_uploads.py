#!/usr/bin/env python3
"""把 Supabase Storage 上的图片镜像到阿里云 OSS，补齐后前端统一走 OSS（国内 CDN）。

背景：后台上传/重导的图片只落到 Supabase Storage（跨境发原图，国内很慢），
而本地 assets/ 的同步脚本不覆盖它们。此脚本拉取云端 overrides 里所有
Supabase uploads 图片，把 OSS 上缺失的下载并上传到 OSS 的 assets/uploads/<同名>。
只增不改：OSS 已有同名对象一律跳过。

凭据：
  - 本地：读 ~/.ossutilconfig 的 [Credentials]（与 oss_sync.py 一致）。
  - CI：读环境变量 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET，可选 OSS_ENDPOINT。

用法：
    python3 tools/mirror_uploads.py            # 同步
    python3 tools/mirror_uploads.py --dry-run  # 只列出缺失、不下载
"""
import configparser
import json
import os
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

import oss2

SUPABASE_URL = 'https://nxyzfdrahwmtphngssmy.supabase.co'
SUPABASE_KEY = 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q'  # publishable，可公开
BUCKET = 'zangmi-assets'
PREFIX = 'assets/uploads/'
CACHE_CONTROL = 'public, max-age=31536000'
EXTRA_TYPES = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
               '.webp': 'image/webp', '.gif': 'image/gif'}
UPLOAD_RE = '/storage/v1/object/public/uploads/'


def oss_config():
    endpoint = os.environ.get('OSS_ENDPOINT')
    key = os.environ.get('OSS_ACCESS_KEY_ID')
    secret = os.environ.get('OSS_ACCESS_KEY_SECRET')
    if key and secret:
        return (endpoint or 'https://oss-cn-hangzhou.aliyuncs.com'), key, secret
    cfg = configparser.ConfigParser()
    if not cfg.read(os.path.expanduser('~/.ossutilconfig')):
        sys.exit('缺少 OSS 凭据：设 OSS_ACCESS_KEY_ID/OSS_ACCESS_KEY_SECRET 或提供 ~/.ossutilconfig')
    s = cfg['Credentials']
    ep = s['endpoint'] if s['endpoint'].startswith('http') else 'https://' + s['endpoint']
    return ep, s['accesskeyid'], s['accesskeysecret']


def fetch_payload():
    url = SUPABASE_URL + '/rest/v1/overrides?id=eq.1&select=payload'
    req = urllib.request.Request(url, headers={
        'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY})
    data = json.loads(urllib.request.urlopen(req, timeout=45).read().decode('utf-8'))
    if not data:
        return {}
    return data[0].get('payload') or {}


def collect_urls(payload):
    """递归找出所有 Supabase uploads 公开 URL，返回 {文件名: URL}。"""
    found = {}

    def walk(node):
        if isinstance(node, str):
            if UPLOAD_RE in node:
                name = urllib.parse.unquote(node.split(UPLOAD_RE, 1)[1].split('?')[0])
                if name:
                    found[name] = node
        elif isinstance(node, list):
            for x in node:
                walk(x)
        elif isinstance(node, dict):
            for v in node.values():
                walk(v)

    walk(payload)
    return found


def main():
    dry = '--dry-run' in sys.argv
    payload = fetch_payload()
    imgs = collect_urls(payload)
    print('云端 overrides 中 Supabase 图片：%d 张' % len(imgs))

    endpoint, key, secret = oss_config()
    bucket = oss2.Bucket(oss2.Auth(key, secret), endpoint, BUCKET)

    missing = []
    for name in sorted(imgs):
        try:
            bucket.head_object(PREFIX + name)
        except oss2.exceptions.NotFound:
            missing.append(name)
    print('OSS 缺失：%d 张%s' % (len(missing), '（dry-run，不下载）' if dry else ''))
    if dry or not missing:
        for n in missing[:20]:
            print('  缺失', n)
        return

    def job(name):
        url = imgs[name]
        req = urllib.request.Request(url, headers={'User-Agent': 'mirror/1.0'})
        body = urllib.request.urlopen(req, timeout=60).read()
        ext = os.path.splitext(name)[1].lower()
        bucket.put_object(PREFIX + name, body, headers={
            'Content-Type': EXTRA_TYPES.get(ext, 'application/octet-stream'),
            'Cache-Control': CACHE_CONTROL,
            'x-oss-object-acl': 'public-read',
        })
        return len(body)

    ok = 0
    total = 0
    failed = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(job, n): n for n in missing}
        for f in as_completed(futs):
            try:
                total += f.result()
                ok += 1
                if ok % 20 == 0:
                    print('  已镜像 %d/%d' % (ok, len(missing)))
            except Exception as e:  # noqa: BLE001
                failed.append((futs[f], repr(e)))
    print('完成：上传 %d，失败 %d，共 %.1f MB' % (ok, len(failed), total / 1048576.0))
    for n, e in failed[:10]:
        print('  失败', n, e)
    if failed:
        sys.exit(1)


if __name__ == '__main__':
    main()
