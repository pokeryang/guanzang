#!/usr/bin/env python3
"""构建「投稿试用版」静态快照并（可选）上传到 OSS 的 test/ 前缀。

线上正式页面在仓库根，js/css 由 GitHub Actions 同步到桶根；本脚本不动桶根，
只把 index.html + js/ + css/ 的副本放到 test/ 下，并用绝对地址引用，
供 `https://zangmi-assets.oss-cn-hangzhou.aliyuncs.com/test/index.html?contrib=1&guest=1`
试用。assets/ 仍走桶根（index 与 css 已改为绝对地址）。

用法：
    python3 tools/build_test_site.py                  # 只构建到 build/contrib-test
    python3 tools/build_test_site.py --upload         # 构建并上传 test/ 前缀
    python3 tools/build_test_site.py --upload --dry-run
"""
import configparser
import gzip
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OSS_ROOT = 'https://zangmi-assets.oss-cn-hangzhou.aliyuncs.com'
OUT = os.path.join(ROOT, 'build', 'contrib-test')
PREFIX = 'test/'
CONFIG = os.path.expanduser('~/.ossutilconfig')
GZIP_MIN = 50 * 1024

TYPES = {
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
}


def rel_files():
    files = ['index.html']
    for d in ('css', 'js'):
        for dirpath, _, names in os.walk(os.path.join(ROOT, d)):
            for fn in names:
                if fn.endswith(('.js', '.css')):
                    files.append(os.path.relpath(os.path.join(dirpath, fn), ROOT).replace(os.sep, '/'))
    return files


def patch_index(html):
    html = re.sub(r'(href|src)="(css|js)/', r'\1="' + OSS_ROOT + '/' + PREFIX + r'\2/', html)
    # assets/ 走桶根；改成绝对地址后，本机/localhost 直接打开也有 logo、leaflet
    html = re.sub(r'(href|src)="assets/', r'\1="' + OSS_ROOT + '/assets/', html)
    html = html.replace('<meta name="viewport"',
                        '<meta name="robots" content="noindex">\n<meta name="viewport"', 1)
    html = html.replace('<title>观藏·壁画</title>', '<title>观藏·壁画（投稿试用）</title>', 1)
    return html


def patch_css(text):
    return text.replace('url("../assets/', 'url("' + OSS_ROOT + '/assets/')


def build():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    count = 0
    for rel in rel_files():
        src = os.path.join(ROOT, rel)
        dst = os.path.join(OUT, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(src, 'r', encoding='utf-8') as fh:
            text = fh.read()
        if rel == 'index.html':
            text = patch_index(text)
        elif rel.endswith('.css'):
            text = patch_css(text)
        with open(dst, 'w', encoding='utf-8') as fh:
            fh.write(text)
        count += 1
    total = sum(os.path.getsize(os.path.join(OUT, f)) for f in rel_files())
    print('构建完成：%d 个文件，%.1f MB → %s' % (count, total / 1048576.0, OUT))


def load_bucket(name):
    import oss2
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


def upload(bucket_name, dry):
    import oss2
    bucket = load_bucket(bucket_name)
    sent = failed = 0
    for rel in rel_files():
        full = os.path.join(OUT, rel)
        key = PREFIX + rel
        with open(full, 'rb') as fh:
            data = fh.read()
        if dry:
            print('  待传 %-28s %8.1f KB' % (key, len(data) / 1024.0))
            continue
        body = data
        headers = {
            'Content-Type': TYPES.get(os.path.splitext(rel)[1].lower(), 'application/octet-stream'),
            'Cache-Control': 'no-cache',
            'x-oss-object-acl': 'public-read',
        }
        if rel.endswith(('.js', '.css')) and len(data) >= GZIP_MIN:
            body = gzip.compress(data, mtime=0)
            headers['Content-Encoding'] = 'gzip'
        try:
            bucket.put_object(key, body, headers=headers)
            sent += 1
        except oss2.exceptions.OssError as e:  # noqa: PERF203
            failed += 1
            print('  失败 %s：%r' % (key, e))
    print('上传完成：%d 个，失败 %d' % (sent, failed))
    print('试用地址：%s/%sindex.html?contrib=1&guest=1' % (OSS_ROOT, PREFIX))
    if failed:
        sys.exit(1)


def main():
    args = sys.argv[1:]
    bucket = None
    for a in args:
        if a.startswith('zangmi-'):
            bucket = a
    build()
    if '--upload' in args:
        upload(bucket or 'zangmi-assets', '--dry-run' in args)


if __name__ == '__main__':
    main()
