#!/usr/bin/env python3
"""把 js/ 与 css/ 同步到 OSS 桶根（index.html 以绝对地址引用）。

GitHub Pages 在国内对 2MB 级文件只有 1–5KB/s，data.generated.js 会卡住整页；
放到 OSS 杭州后同网络实测 7MB/s。key 与仓库目录同构（js/x.js、css/x.css），
CSS 里的 ../assets/... 因此正好落在桶根的 assets/ 上。

大于 50KB 的文件 gzip 后上传并标 Content-Encoding: gzip；Cache-Control 用 no-cache，
浏览器每次用 ETag 协商，改完一推就生效，不会拿到旧 JS。

凭据：优先环境变量 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_ENDPOINT（CI），
否则读本机 ~/.ossutilconfig 的 [Credentials]。

用法：
    python3 tools/oss_sync_site.py zangmi-assets
    python3 tools/oss_sync_site.py zangmi-assets --dry-run
"""
import configparser
import gzip
import hashlib
import os
import sys

import oss2

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIRS = ('js', 'css')
CONFIG = os.path.expanduser('~/.ossutilconfig')
GZIP_MIN = 50 * 1024

TYPES = {
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
}


def load_bucket(name):
    ak = os.environ.get('OSS_ACCESS_KEY_ID')
    sk = os.environ.get('OSS_ACCESS_KEY_SECRET')
    endpoint = os.environ.get('OSS_ENDPOINT') or 'https://oss-cn-hangzhou.aliyuncs.com'
    if not (ak and sk):
        cfg = configparser.ConfigParser()
        if not cfg.read(CONFIG):
            sys.exit('缺少 ~/.ossutilconfig，或设置 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET')
        s = cfg['Credentials']
        ak, sk = s['accesskeyid'], s['accesskeysecret']
        endpoint = 'https://' + s['endpoint']
    return oss2.Bucket(oss2.Auth(ak, sk), endpoint, name)


def remote_md5(bucket, key):
    try:
        return bucket.head_object(key).headers.get('x-oss-meta-srcmd5')
    except oss2.exceptions.NotFound:
        return None


def main():
    if len(sys.argv) < 2:
        sys.exit('用法：python3 tools/oss_sync_site.py <bucket> [--dry-run]')
    bucket_name = sys.argv[1]
    dry = '--dry-run' in sys.argv
    bucket = load_bucket(bucket_name)

    jobs = []
    for d in DIRS:
        base = os.path.join(ROOT, d)
        for dirpath, _, files in os.walk(base):
            for fn in files:
                if not fn.endswith(('.js', '.css')):
                    continue
                full = os.path.join(dirpath, fn)
                key = os.path.relpath(full, ROOT).replace(os.sep, '/')
                with open(full, 'rb') as fh:
                    data = fh.read()
                jobs.append((full, key, data))

    total = sum(len(j[2]) for j in jobs)
    print('本地文件 %d 个，合计 %.1f MB' % (len(jobs), total / 1048576.0))

    sent = skipped = 0
    failed = []
    for full, key, data in jobs:
        src_md5 = hashlib.md5(data).hexdigest()
        if remote_md5(bucket, key) == src_md5:
            skipped += 1
            continue
        if dry:
            print('  待传 %-32s %7.1f KB' % (key, len(data) / 1024.0))
            continue
        body = data
        headers = {
            'Content-Type': TYPES.get(os.path.splitext(full)[1].lower(), 'application/octet-stream'),
            'Cache-Control': 'no-cache',
            'x-oss-object-acl': 'public-read',
            'x-oss-meta-srcmd5': src_md5,
        }
        if len(data) >= GZIP_MIN:
            body = gzip.compress(data, mtime=0)
            headers['Content-Encoding'] = 'gzip'
        try:
            bucket.put_object(key, body, headers=headers)
            sent += 1
        except Exception as e:  # noqa: BLE001
            failed.append((key, repr(e)))

    print('完成：上传 %d，跳过 %d，失败 %d' % (sent, skipped, len(failed)))
    for key, err in failed[:10]:
        print('  失败 %s：%s' % (key, err))
    if failed:
        sys.exit(1)


if __name__ == '__main__':
    main()
