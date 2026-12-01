#!/usr/bin/env python3
"""把 assets/ 同步到阿里云 OSS 桶（增量：按对象大小判断，跳过未变文件）。

凭据只从本机 ~/.ossutilconfig 的 [Credentials] 段读取（endpoint / accessKeyID / accessKeySecret），
不接受命令行传密钥，也不进仓库。

用法：
    python3 tools/oss_sync.py zangmi-assets           # 增量同步
    python3 tools/oss_sync.py zangmi-assets --dry-run # 只列出要传的文件
"""
import configparser
import mimetypes
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

import oss2

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'assets')
CONFIG = os.path.expanduser('~/.ossutilconfig')
CACHE_CONTROL = 'public, max-age=31536000'

EXTRA_TYPES = {
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.m4v': 'video/mp4',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
}


def content_type(path):
    ext = os.path.splitext(path)[1].lower()
    return EXTRA_TYPES.get(ext) or mimetypes.guess_type(path)[0] or 'application/octet-stream'


def load_bucket(name):
    cfg = configparser.ConfigParser()
    if not cfg.read(CONFIG):
        sys.exit('缺少 ~/.ossutilconfig')
    s = cfg['Credentials']
    return oss2.Bucket(oss2.Auth(s['accesskeyid'], s['accesskeysecret']),
                       'https://' + s['endpoint'], name)


def remote_size(bucket, key):
    try:
        return bucket.head_object(key).content_length
    except oss2.exceptions.NotFound:
        return None


def main():
    if len(sys.argv) < 2:
        sys.exit('用法：python3 tools/oss_sync.py <bucket> [--dry-run]')
    bucket_name = sys.argv[1]
    dry = '--dry-run' in sys.argv
    bucket = load_bucket(bucket_name)

    jobs = []
    for dirpath, _, files in os.walk(ASSETS):
        for fn in files:
            full = os.path.join(dirpath, fn)
            key = os.path.relpath(full, ROOT).replace(os.sep, '/')
            jobs.append((full, key, os.path.getsize(full)))

    print('本地文件 %d 个，合计 %.1f MB' % (len(jobs), sum(j[2] for j in jobs) / 1048576.0))

    def upload(job):
        full, key, size = job
        if remote_size(bucket, key) == size:
            return (key, 'skip')
        if dry:
            return (key, 'dry')
        with open(full, 'rb') as fh:
            bucket.put_object(key, fh, headers={
                'Content-Type': content_type(full),
                'Cache-Control': CACHE_CONTROL,
                'x-oss-object-acl': 'public-read',
            })
        return (key, 'put')

    done, failed, sent = 0, [], 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(upload, j) for j in jobs]
        for fut in as_completed(futures):
            done += 1
            try:
                key, action = fut.result()
                if action == 'put':
                    sent += 1
            except Exception as e:  # noqa: BLE001
                failed.append((fut, repr(e)))
            if done % 200 == 0:
                print('  %d/%d  已上传 %d' % (done, len(jobs), sent))

    print('完成：上传 %d，跳过 %d，失败 %d' % (sent, done - sent - len(failed), len(failed)))
    for _, err in failed[:10]:
        print('  失败：', err)
    if failed:
        sys.exit(1)


if __name__ == '__main__':
    main()
