#!/usr/bin/env python3
"""观·藏密壁画 — 本地后端（静态站点 + 持久化 API）

启动：python3 tools/server.py [port]   # 默认 8765
- 静态文件照常从项目根目录提供；
- 修改(新增/编辑/删除/设主图)由前端 PUT /api/overrides 落盘到 data/overrides.json，
  并同步生成 js/data.overrides.js 供页面同步加载；
- 上传图片 POST /api/upload，存入 assets/uploads/，返回站点内 URL。
"""
import hashlib
import json
import os
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / 'data'
OVERRIDES_JSON = DATA_DIR / 'overrides.json'
OVERRIDES_JS = ROOT / 'js' / 'data.overrides.js'
BACKUP_DIR = DATA_DIR / 'backups'
BACKUP_KEEP = 50
UPLOAD_DIR = ROOT / 'assets' / 'uploads'
MAX_JSON = 20 * 1024 * 1024
MAX_UPLOAD = 12 * 1024 * 1024
EXT = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif'}
LOCK = threading.Lock()


def js_literal(obj):
    # '<' 转义，避免内容里的 </script> 提前结束内联脚本
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')


def normalize(d):
    if not isinstance(d, dict) or d.get('v') != 1:
        raise ValueError('invalid overrides')
    out = {'v': 1, 'adds': {}, 'patches': {}, 'dels': {}}
    for key in ('adds', 'patches', 'dels'):
        val = d.get(key) or {}
        if not isinstance(val, dict):
            raise ValueError(key + ' must be an object')
        out[key] = val
    for entity, rows in out['adds'].items():
        if not isinstance(rows, list):
            raise ValueError('adds.' + entity + ' must be an array')
    out['dels'] = {
        entity: [str(i) for i in ids if i is not None]
        for entity, ids in out['dels'].items() if isinstance(ids, list)
    }
    return out


def delta_count(d):
    return (sum(len(v or {}) for v in (d.get('adds') or {}).values()) +
            sum(len(v or {}) for v in (d.get('patches') or {}).values()) +
            sum(len(v or []) for v in (d.get('dels') or {}).values()))


def backup_current(new):
    # 覆盖前若条数变少（重置/批量删除），先留一份快照，避免误覆盖丢改动
    try:
        if not OVERRIDES_JSON.exists():
            return
        cur = json.loads(OVERRIDES_JSON.read_text(encoding='utf-8'))
        if delta_count(cur) <= delta_count(new):
            return
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime('%Y%m%d-%H%M%S')
        (BACKUP_DIR / ('overrides-%s.json' % stamp)).write_text(
            json.dumps(cur, ensure_ascii=False, indent=1), encoding='utf-8')
        for old_file in sorted(BACKUP_DIR.glob('overrides-*.json'))[:-BACKUP_KEEP]:
            old_file.unlink()
    except Exception as e:
        print('备份 overrides 失败：', e, file=sys.stderr)


def write_overrides(d):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    backup_current(d)
    tmp = OVERRIDES_JSON.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding='utf-8')
    os.replace(tmp, OVERRIDES_JSON)
    OVERRIDES_JS.write_text('window.MURAL_OVERRIDES = ' + js_literal(d) + ';\n', encoding='utf-8')


def read_overrides():
    try:
        return normalize(json.loads(OVERRIDES_JSON.read_text(encoding='utf-8')))
    except FileNotFoundError:
        fresh = {'v': 1, 'adds': {}, 'patches': {}, 'dels': {}}
        write_overrides(fresh)
        return fresh
    except Exception as e:
        print('overrides 读取失败，使用空数据：', e, file=sys.stderr)
        return {'v': 1, 'adds': {}, 'patches': {}, 'dels': {}}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        path = urlparse(self.path).path
        if path.endswith(('.html', '.js', '.json', '.css')):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write('%s - %s\n' % (self.log_date_time_string(), fmt % args))

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit):
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > limit:
            return None
        return self.rfile.read(n)

    def do_GET(self):
        if urlparse(self.path).path == '/api/health':
            self._json(200, {'ok': True})
            return
        if urlparse(self.path).path == '/api/overrides':
            self._json(200, read_overrides())
            return
        super().do_GET()

    def do_PUT(self):
        if urlparse(self.path).path != '/api/overrides':
            self._json(404, {'error': 'not found'})
            return
        raw = self._body(MAX_JSON)
        if raw is None:
            self._json(413, {'error': 'body too large'})
            return
        try:
            data = normalize(json.loads(raw.decode('utf-8')))
        except Exception as e:
            self._json(400, {'error': str(e)})
            return
        with LOCK:
            write_overrides(data)
        self._json(200, {'ok': True})
        print('保存本地修改：%d adds / %d patches / %d dels' % (
            sum(len(v) for v in data['adds'].values()),
            sum(len(v) for v in data['patches'].values()),
            sum(len(v) for v in data['dels'].values())), flush=True)

    def do_POST(self):
        if urlparse(self.path).path != '/api/upload':
            self._json(404, {'error': 'not found'})
            return
        ctype = (self.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        if ctype not in EXT:
            self._json(415, {'error': 'unsupported image type'})
            return
        raw = self._body(MAX_UPLOAD)
        if raw is None:
            self._json(413, {'error': 'file too large'})
            return
        name = hashlib.sha1(raw).hexdigest()[:16] + EXT[ctype]
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        with LOCK:
            target = UPLOAD_DIR / name
            if not target.exists():
                target.write_bytes(raw)
        self._json(200, {'url': '/assets/uploads/' + name})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    read_overrides()
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    srv = ThreadingHTTPServer(('0.0.0.0', port), Handler)
    print('观·藏密壁画 后端已启动：http://127.0.0.1:%d/index.html' % port, flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()