#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从「藏密神明数据表-数据版.xlsx」生成站点数据与壁画图片资源。

输出：
  js/data.generated.js                 window.MURAL_DATA
  assets/murals/thumb/{mural_id}.jpg   卡片图（320×320 智能方裁）
  assets/murals/detail/{mural_id}.jpg  详情方框图（720×720 智能方裁 + 轻锐化）
  assets/murals/large/{mural_id}.jpg   原比例大图（保留给画廊第二张起）
  assets/design/placeholder.jpg        无图实体的统一占位图
  tools/import-report.json             导入与关联校验报告

用法：
  python3 tools/import_data.py                    # 增量：已存在的图片跳过（默认读桌面那份表）
  python3 tools/import_data.py --xlsx 路径.xlsx    # 指定数据表
  python3 tools/import_data.py --strict           # 有无关联系警告/缺图就非零退出
  python3 tools/import_data.py --force-images     # 忽略缓存，三档图全部重做

重导流程（改完 Excel 后按顺序执行）：
  1. python3 tools/import_data.py --strict
     通过条件：关联警告 0、缺失图片 0、图片处理失败 0；不通过先补 Excel 或图片路径。
  2. python3 tools/oss_sync.py zangmi-assets
     图片与设计资源按大小增量上传，重复执行安全。
  3. git add js/data.generated.js assets tools/import-report.json && git commit && git push
     site-sync 工作流会自动把 js/css 同步到 OSS；本地直开仍读仓库文件。
  4. 线上复核：首页各 tab 计数、随机点开几个详情；人工修改在 Supabase overrides 里，
     按 id 覆盖基础数据，重导不会丢失，也不需要清空。
"""

import argparse
import collections
import io
import json
import os
import re
import sys
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

import openpyxl
from PIL import Image, ImageDraw, ImageOps, ImageFilter, ImageStat

# 甲方扫描件有 9 千万像素级大图：PIL 默认 8947 万上限先告警、再大直接抛异常中断导入
Image.MAX_IMAGE_PIXELS = 200 * 1000 * 1000

ROOT = Path(__file__).resolve().parent.parent
XLSX = Path('/Users/a309649/Desktop/藏密神明数据表-数据版.xlsx')
OUT_JS = ROOT / 'js' / 'data.generated.js'
THUMB_DIR = ROOT / 'assets' / 'murals' / 'thumb'
DETAIL_DIR = ROOT / 'assets' / 'murals' / 'detail'
LARGE_DIR = ROOT / 'assets' / 'murals' / 'large'
PLACEHOLDER = ROOT / 'assets' / 'design' / 'placeholder.jpg'
CONDITION_LABELS = ('良好', '一般', '较差', '其他')
REPORT = ROOT / 'tools' / 'import-report.json'
# 藏文名兜底表：甲方 Excel 没加「藏文名」列时，按 person id 补第一批神明藏文名。
TIB_NAMES = ROOT / 'tools' / 'tibetan_names.tsv'

# 卡片与详情 hero 都是 1:1 方框（144px / 360px，2x 屏即 288 / 720），
# 方裁派生图才能避免「长图缩到 400 后短边只剩几十像素再被放大」的模糊。
THUMB_PX = 320
THUMB_Q = 72
DETAIL_PX = 720
DETAIL_Q = 74

# 教派封面取自设计稿 21:68867 四个卡片的图片填充（paint_50:3385/3389/3393/3397），
# 按卡片顺序落盘为 assets/design/sect/{id}.jpg
SECT_COVERS = {
    '格鲁派': 'assets/design/sect/S04.jpg',
    '宁玛派': 'assets/design/sect/S01.jpg',
    '噶举派': 'assets/design/sect/S03.jpg',
    '萨迦派': 'assets/design/sect/S02.jpg',
    # 以下封面为甲方按教派逐一提供的原图（@2x，800×1600），按文件名对应落盘。
    # 觉囊派甲方未提供图片，按“无图”处理（不配置封面，展示占位图）。
    '苯教': 'assets/design/sect/S05.jpg',
    '噶当派': 'assets/design/sect/S07.jpg',
    '直贡噶举': 'assets/design/sect/S09.jpg',
    '夏鲁派': 'assets/design/sect/S13.jpg',
    '噶玛噶举': 'assets/design/sect/S14.jpg',
    '帕竹噶举': 'assets/design/sect/S19.jpg',
}
# 人物 3D 转台视频（360° 环绕 mp4，站点内相对路径）：Excel 未填时按姓名兜底，
# 资源随仓库一起发布；重导数据不会把已接好的演示视频冲掉。
MODEL3D = {
    '释迦牟尼佛': 'assets/3d/shakyamuni-360.mp4',
    '观世音菩萨': 'assets/3d/guanyin-360.mp4',
    '文殊菩萨': 'assets/3d/wenshu-360.mp4',
    '阿弥陀佛': 'assets/3d/amituo-360.mp4',
    '吉祥天母': 'assets/3d/paldenlhamo-360.mp4',
    '大黑天': 'assets/3d/mahakala-360.mp4',
    '密集金刚': 'assets/3d/guhyasamaja-360.mp4',
    '白财神': 'assets/3d/jambhala-360.mp4',
}
LARGE_MAX = 720
LARGE_Q = 72
# 详情 hero 为 600×600 + object-fit:cover：large 的短边至少备到 600，避免方框内放大发虚
HERO_PX = 600
LARGE_LONG_CAP = 3600

DASHES = {'', '—', '–', '-', '－', '/', '无图'}
# 教派表 S99「无」是占位项（所有字段为空），不作为教派实体，引用它的实体按无教派处理
SECT_NONE = {'无'}


def clean(v):
    if v is None:
        return ''
    s = str(v).strip()
    return '' if s in DASHES else s


def num(v):
    s = clean(v)
    if not s:
        return None
    try:
        f = float(s.replace(',', ''))
    except ValueError:
        return None
    return int(f) if f.is_integer() else f


def rows_of(wb, sheet):
    ws = wb[sheet]
    out = []
    for r in ws.iter_rows(min_row=4, values_only=True):
        if r[0] is None or str(r[0]).strip() == '':
            continue
        out.append(r)
    return out


def column_index(wb, sheet, needles):
    """按表头文字（前 3 行）找列序号，找不到返回 -1。"""
    try:
        for row in wb[sheet].iter_rows(min_row=1, max_row=3, values_only=True):
            for i, v in enumerate(row):
                s = str(v or '').strip().lower()
                if s and any(n.lower() in s for n in needles):
                    return i
    except Exception:
        pass
    return -1


def cell(row, i):
    if i is None or i < 0 or i >= len(row):
        return None
    return row[i]


def load_tibetan_names():
    """读 tools/tibetan_names.tsv（id / name / tibetan）；Excel 自带列有值时以 Excel 为准。"""
    out = {}
    if not TIB_NAMES.exists():
        return out
    for line in TIB_NAMES.read_text(encoding='utf-8').splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        parts = line.split('\t')
        if len(parts) < 3 or parts[0].strip() == 'id':
            continue
        pid, tib = parts[0].strip(), parts[2].strip()
        if pid and tib:
            out[pid] = tib
    return out


def load(wb):
    return {
        'person': rows_of(wb, '人物表'),
        'sect': rows_of(wb, '教派表'),
        'temple': rows_of(wb, '寺庙表'),
        'event': rows_of(wb, '事件表'),
        'mural': rows_of(wb, '壁画表'),
        'region': rows_of(wb, '地区表'),
        'school': rows_of(wb, '绘画流派表'),
        'subject': rows_of(wb, '壁画题材分类表'),
        'identity': rows_of(wb, '人物身份表'),
        'source': rows_of(wb, '资料来源表'),
        'personEvent': rows_of(wb, '人物-事件关联表'),
        'personMural': rows_of(wb, '人物-壁画关联表'),
    }


def build_indexes(raw):
    by_name = lambda rows, idx: {clean(r[idx]): r[0] for r in rows if clean(r[idx])}
    return {
        'person': {r[0]: r for r in raw['person']},
        'personName': by_name(raw['person'], 1),
        'sect': {r[0]: r for r in raw['sect']},
        'sectName': by_name(raw['sect'], 1),
        'temple': {r[0]: r for r in raw['temple']},
        'templeName': by_name(raw['temple'], 1),
        'event': {r[0]: r for r in raw['event']},
        'eventName': by_name(raw['event'], 1),
        'mural': {r[0]: r for r in raw['mural']},
        'muralName': by_name(raw['mural'], 1),
        'regionName': by_name(raw['region'], 1),
        'sourceName': by_name(raw['source'], 1),
        'identityName': by_name(raw['identity'], 1),
        'subjectName': by_name(raw['subject'], 1),
        'schoolName': by_name(raw['school'], 1),
    }


def parse_xlsx(xlsx=XLSX):
    wb = openpyxl.load_workbook(xlsx, read_only=True, data_only=True)
    raw = load(wb)
    idx = build_indexes(raw)
    # 藏文名是后加列：按「人物表」表头文字识别，找不到就全部留空。
    # 新增时请把该列追加在人物表最右侧，避免打乱既有的固定列序。
    tib_col = column_index(wb, '人物表', ('藏文名', '藏文名称', 'tibetan'))

    enums = {
        'identity': [{'id': r[0], 'label': clean(r[1])} for r in raw['identity']],
        'subject': [{'id': r[0], 'label': clean(r[1])} for r in raw['subject']],
        'artSchool': [{'id': r[0], 'label': clean(r[1]), 'intro': clean(r[2])} for r in raw['school']],
        'condition': [{'id': 'C%d' % (i + 1), 'label': k} for i, k in enumerate(CONDITION_LABELS)],
    }
    condition_ids = {e['label']: e['id'] for e in enums['condition']}
    regions = [
        {'id': r[0], 'name': clean(r[1]), 'level': clean(r[2]), 'parentId': clean(r[3])}
        for r in raw['region']
    ]
    sources = [
        {'id': r[0], 'name': clean(r[1]), 'type': clean(r[2]), 'author': clean(r[3]),
         'eraText': clean(r[4]), 'intro': clean(r[5])}
        for r in raw['source']
    ]

    warnings = []

    def resolve(d, name, kind):
        key = clean(name)
        if not key:
            return None
        hit = d.get(key)
        if not hit:
            warnings.append('未匹配%s：%s' % (kind, key))
        return hit

    def resolve_sect(v):
        if clean(v) in SECT_NONE:
            return None
        return resolve(idx['sectName'], v, '所属教派')

    def source_of(v):
        s = clean(v)
        if not s:
            return (None, '', [])
        sid = idx['sourceName'].get(s)
        if not sid:
            warnings.append('未匹配资料来源：%s' % s)
        return (sid, s, [s])

    def resolve_names(d, v, kind):
        s = clean(v)
        if not s:
            return []
        if s in d:
            return [d[s]]
        out = []
        for part in re.split(r'[、,，;；]', s):
            part = part.strip()
            if not part:
                continue
            hit = d.get(part)
            if hit:
                if hit not in out:
                    out.append(hit)
            else:
                warnings.append('未匹配%s：%s' % (kind, part))
        return out

    # ---------------- 壁画 ----------------
    mural_imgs = {}
    missing_files = []
    path_by_id = {}
    for r in raw['mural']:
        mid, name, url = r[0], clean(r[1]), clean(r[2])
        src_path = urllib.parse.unquote(url.replace('file://', '')) if url else ''
        path_by_id[mid] = src_path
        if not src_path or not os.path.exists(src_path):
            missing_files.append({'id': mid, 'path': src_path})
        thumb = 'assets/murals/thumb/%s.jpg' % mid
        large = 'assets/murals/large/%s.jpg' % mid
        detail = 'assets/murals/detail/%s.jpg' % mid
        mural_imgs[mid] = (thumb, large, detail)

    mural_persons = collections.defaultdict(list)
    for r in raw['personMural']:
        pid, mid = idx['personName'].get(clean(r[1])), idx['muralName'].get(clean(r[2]))
        if pid and mid and pid not in mural_persons[mid]:
            mural_persons[mid].append(pid)

    murals = []
    for r in raw['mural']:
        mid = r[0]
        thumb, large, detail = mural_imgs[mid]
        sid, sname, slist = source_of(r[11])
        # 绘制人物 = 人物-壁画关联表 ∪ 壁画表「主要绘制人物」列
        pids = list(mural_persons.get(mid, []))
        for pid in resolve_names(idx['personName'], r[5], '主要绘制人物'):
            if pid not in pids:
                pids.append(pid)
        murals.append({
            'id': mid,
            'name': clean(r[1]),
            'pinyin': '',
            'images': [large],
            'thumb': thumb,
            'detail': detail,
            'subjectId': resolve(idx['subjectName'], r[9], '题材分类'),
            'personIds': pids,
            'eventIds': resolve_names(idx['eventName'], r[13], '绘制事件'),
            'period': num(r[7]),
            'eraText': clean(r[6]),
            'eraPrecision': clean(r[8]),
            'templeId': resolve(idx['templeName'], r[3], '存放寺庙'),
            'location': clean(r[4]),
            'artSchoolId': resolve(idx['schoolName'], r[10], '绘画流派'),
            'conditionId': condition_ids.get(clean(r[15])),
            'imageSource': sname,
            'sourceId': sid,
            'sources': slist,
            'note': clean(r[12]),
        })

    mural_by_id = {m['id']: m for m in murals}

    # ---------------- 教派 ----------------
    sects = []
    for r in raw['sect']:
        sid, sname, slist = source_of(r[11])
        name = clean(r[1])
        if name in SECT_NONE:
            continue
        cover = SECT_COVERS.get(name, '')
        if cover and not (ROOT / cover).exists():
            cover = ''
        sects.append({
            'id': r[0],
            'name': name,
            'pinyin': '',
            'founder': resolve(idx['personName'], r[2], '创派人'),
            'foundedYear': num(r[4]),
            'eraText': clean(r[3]),
            'eraPrecision': clean(r[5]),
            'motherTemple': resolve(idx['templeName'], r[6], '教派祖寺'),
            'templeCount': clean(r[7]),
            'buddhaCount': clean(r[8]),
            'intro': clean(r[9]),
            'images': [cover] if cover else [],
            'thumb': cover,
            'sourceId': sid,
            'sources': slist,
            'note': clean(r[12]),
        })

    # ---------------- 寺庙 ----------------
    temples = []
    for r in raw['temple']:
        sid, sname, slist = source_of(r[12])
        temples.append({
            'id': r[0],
            'name': clean(r[1]),
            'pinyin': '',
            'builtYear': num(r[5]),
            'eraText': clean(r[4]),
            'eraPrecision': clean(r[6]),
            'regionId': resolve(idx['regionName'], r[7], '地区'),
            'lng': num(r[9]),
            'lat': num(r[8]),
            'builder': resolve(idx['personName'], r[2], '修建人'),
            'sectId': resolve_sect(r[3]),
            'intro': clean(r[10]),
            'images': [],
            'thumb': '',
            'sourceId': sid,
            'sources': slist,
            'note': clean(r[13]),
        })

    # ---------------- 人物 ----------------
    persons = []
    for r in raw['person']:
        sid, sname, slist = source_of(r[11])
        persons.append({
            'id': r[0],
            'name': clean(r[1]),
            'tibetanName': clean(cell(r, tib_col)),
            'pinyin': '',
            'identityId': resolve(idx['identityName'], r[4], '身份类型'),
            'aliases': clean(r[2]),
            'honorific': clean(r[3]),
            'birthYear': num(r[7]),
            'eraText': clean(r[6]),
            'eraPrecision': clean(r[8]),
            'sectId': resolve_sect(r[5]),
            'intro': clean(r[9]),
            'muralStyle': clean(r[10]),
            'model3dUrl': clean(r[13]) or MODEL3D.get(clean(r[1]), ''),
            'images': [],
            'thumb': '',
            'sourceId': sid,
            'sources': slist,
            'note': clean(r[12]),
        })
    tib_fallback = load_tibetan_names()
    for p in persons:
        if not p['tibetanName'] and p['id'] in tib_fallback:
            p['tibetanName'] = tib_fallback[p['id']]
    person_by_id = {p['id']: p for p in persons}

    # ---------------- 事件 ----------------
    event_persons = collections.defaultdict(list)
    for r in raw['personEvent']:
        pid, eid = idx['personName'].get(clean(r[1])), idx['eventName'].get(clean(r[2]))
        if pid and eid and pid not in event_persons[eid]:
            event_persons[eid].append(pid)

    events = []
    for r in raw['event']:
        sid, sname, slist = source_of(r[7])
        pids = list(event_persons.get(r[0], []))
        for pid in resolve_names(idx['personName'], r[9], '关联人物'):
            if pid not in pids:
                pids.append(pid)
        events.append({
            'id': r[0],
            'name': clean(r[1]),
            'pinyin': '',
            'year': num(r[3]),
            'eraText': clean(r[2]),
            'eraPrecision': clean(r[4]),
            'regionId': resolve(idx['regionName'], r[5], '地区'),
            'personIds': pids,
            'intro': clean(r[6]),
            'images': [],
            'thumb': '',
            'sourceId': sid,
            'sources': slist,
            'note': clean(r[8]),
        })

    # ---------------- 关联 ----------------
    person_mural_links = []
    for r in raw['personMural']:
        pid, mid = idx['personName'].get(clean(r[1])), idx['muralName'].get(clean(r[2]))
        sid, sname, slist = source_of(r[4])
        person_mural_links.append({
            'id': r[0], 'personId': pid, 'muralId': mid,
            'image': mural_imgs[mid][0] if mid in mural_imgs else '',
            'sourceId': sid, 'sources': slist, 'note': clean(r[5]),
        })

    # 「主要绘制人物」里已填但关联表缺行的组合补一条关联，保证人物详情能反查到壁画
    linked_pairs = set((l['personId'], l['muralId']) for l in person_mural_links
                       if l['personId'] and l['muralId'])
    next_pm = 1 + max([int(re.sub(r'\D', '', str(l['id'])) or 0)
                       for l in person_mural_links] or [0])
    for m in murals:
        for pid in m['personIds']:
            if (pid, m['id']) in linked_pairs:
                continue
            linked_pairs.add((pid, m['id']))
            person_mural_links.append({
                'id': 'PM%03d' % next_pm, 'personId': pid, 'muralId': m['id'],
                'image': m['thumb'], 'sourceId': m['sourceId'], 'sources': m['sources'],
                'note': '由壁画表「主要绘制人物」补录',
            })
            next_pm += 1

    person_event_links = []
    for r in raw['personEvent']:
        pid, eid = idx['personName'].get(clean(r[1])), idx['eventName'].get(clean(r[2]))
        sid, sname, slist = source_of(r[3])
        person_event_links.append({
            'id': r[0], 'personId': pid, 'eventId': eid,
            'sourceId': sid, 'sources': slist, 'note': clean(r[4]),
        })

    # 事件封面只取壁画表「绘制事件」直连的壁画；无直连则为空（前端显示占位图）
    event_murals = collections.defaultdict(list)
    for m in murals:
        for eid in m['eventIds']:
            event_murals[eid].append(m['id'])
    for e in events:
        mids = event_murals.get(e['id'], [])
        e['images'] = [mural_by_id[mid]['images'][0] for mid in mids[:3] if mid in mural_by_id]
        e['thumb'] = mural_by_id[mids[0]]['thumb'] if mids and mids[0] in mural_by_id else ''

    data = {
        'version': 1,
        'generatedAt': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'sourceFile': xlsx.name,
        'enums': enums,
        'regions': regions,
        'sources': sources,
        'entities': {
            'sect': sects,
            'temple': temples,
            'person': persons,
            'event': events,
            'mural': murals,
            'personMural': person_mural_links,
            'personEvent': person_event_links,
        },
    }

    stats = {
        'counts': {k: len(v) for k, v in data['entities'].items()},
        'enums': {k: len(v) for k, v in enums.items()},
        'regions': len(regions),
        'sources': len(sources),
        'gaps': {
            'personsWithoutImage': sum(1 for p in persons if not p['thumb']),
            'templesWithoutImage': sum(1 for t in temples if not t['thumb']),
            'sectsWithoutImage': sum(1 for s in sects if not s['thumb']),
            'eventsWithoutImage': sum(1 for e in events if not e['thumb']),
            'muralsWithoutTemple': sum(1 for m in murals if not m['templeId']),
            'muralsWithoutCondition': sum(1 for m in murals if not m['conditionId']),
            'eventsWithoutYear': sum(1 for e in events if e['year'] is None),
            'personsWithoutSect': sum(1 for p in persons if not p['sectId']),
            'personsWithout3d': sum(1 for p in persons if not p['model3dUrl']),
        },
        'derived': {
            'eventPersons': '人物-事件关联表 ∪ 事件表「关联人物」列',
            'muralPersons': '人物-壁画关联表反查',
            'muralEvents': '壁画表「绘制事件」列直接解析',
            'eventCover': '壁画表「绘制事件」直连壁画（无直连则为空）',
            'personImage': '人物表无图片列，未录入时展示占位图',
            'sectImage': '教派表无图片列，未录入时展示占位图',
            'templeImage': '寺庙表无图片列，未录入时展示占位图',
        },
        'warnings': warnings,
        'missingFiles': missing_files,
        'imagePaths': path_by_id,
    }
    data['meta'] = {
        'counts': stats['counts'],
        'gaps': stats['gaps'],
        'derived': stats['derived'],
    }
    return data, stats, path_by_id


def write_placeholder():
    PLACEHOLDER.parent.mkdir(parents=True, exist_ok=True)
    w, h = 900, 1200
    img = Image.new('RGB', (w, h), '#080808')
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / (h - 1)
        c = int(7 + 20 * (1 - abs(t - 0.42) * 2) if t < 0.92 else 7)
        c = max(7, min(27, c))
        d.line([(0, y), (w, y)], fill=(c, c, c))
    # 柔和中心光
    glow = Image.radial_gradient('L').resize((int(w * 1.6), int(h * 1.6)))
    glow = glow.filter(ImageFilter.GaussianBlur(60))
    layer = Image.new('RGB', (w, h), '#2b2b2b')
    img = Image.composite(layer, img, glow.crop((int(w * .3), int(h * .25), int(w * 1.3), int(h * 1.25))).resize((w, h)))
    # 细同心圆
    ov = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    cx, cy = w // 2, int(h * 0.44)
    for rr in range(90, 560, 78):
        od.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(255, 255, 255, 12), width=1)
    od.line([(w * .12, h * .78), (w * .88, h * .78)], fill=(255, 255, 255, 14), width=1)
    img = Image.alpha_composite(img.convert('RGBA'), ov).convert('RGB')
    # 品牌标志极淡叠印
    logo_path = ROOT / 'assets' / 'design' / 'logo.png'
    if logo_path.exists():
        logo = Image.open(logo_path).convert('RGBA').resize((150, 150), Image.LANCZOS)
        a = logo.split()[3].point(lambda v: int(v * 0.12))
        logo.putalpha(a)
        img.paste(logo, (w // 2 - 75, int(h * 0.44) - 75), logo)
    # 轻噪点
    noise = Image.effect_noise((w, h), 7).convert('RGB')
    img = Image.blend(img, noise, 0.025)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=84, optimize=True, progressive=True)
    PLACEHOLDER.write_bytes(buf.getvalue())
    return len(buf.getvalue())


def large_target(w, h):
    if not w or not h:
        return LARGE_MAX
    short, long_ = min(w, h), max(w, h)
    edge = int(round(HERO_PX * long_ / short))
    return min(long_, max(LARGE_MAX, edge), LARGE_LONG_CAP)


def src_size(path):
    with Image.open(path) as im:
        w, h = im.size
        try:
            orient = im.getexif().get(0x0112, 1)
        except Exception:
            orient = 1
    return (h, w) if orient in (5, 6, 7, 8) else (w, h)


def square_crop(im, size, probes=10):
    """按原图居中裁方图，不做信息量选窗（选窗会偏向衣纹/莲座等繁忙带，把主尊头面裁掉）。"""
    w, h = im.size
    side = min(w, h)
    x = (w - side) // 2
    y = (h - side) // 2
    return im.crop((x, y, x + side, y + side)).resize((size, size), Image.LANCZOS)


def make_image(src, thumb, detail, large, force=False):
    t, d, l = Path(thumb), Path(detail), Path(large)
    if not force:
        w, h = src_size(src)
        need = large_target(w, h)
        if all(p.exists() and p.stat().st_size > 0 for p in (t, d, l)):
            with Image.open(d) as dim, Image.open(l) as lim:
                if max(dim.size) >= DETAIL_PX - 1 and max(lim.size) >= need - 1:
                    return t.stat().st_size, d.stat().st_size, l.stat().st_size, True
    edge = large_target(*src_size(src))
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert('RGB')
        sq_t = square_crop(im, THUMB_PX)
        sq_d = square_crop(im, DETAIL_PX)
        sq_d = sq_d.filter(ImageFilter.UnsharpMask(radius=1.1, percent=55, threshold=3))
        big = im.copy()
        big.thumbnail((edge, edge), Image.LANCZOS)
        for dst, x, q in ((t, sq_t, THUMB_Q), (d, sq_d, DETAIL_Q), (l, big, LARGE_Q)):
            dst.parent.mkdir(parents=True, exist_ok=True)
            x.save(dst, 'JPEG', quality=q, optimize=True, progressive=True)
    return t.stat().st_size, d.stat().st_size, l.stat().st_size, False


def process_images(path_by_id, force=False):
    tasks = []
    for mid, src in path_by_id.items():
        if not src or not os.path.exists(src):
            continue
        tasks.append((
            mid, src,
            str(THUMB_DIR / (mid + '.jpg')),
            str(DETAIL_DIR / (mid + '.jpg')),
            str(LARGE_DIR / (mid + '.jpg')),
            force,
        ))
    done = skipped = 0
    bytes_t = bytes_d = bytes_l = 0
    failures = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(make_image, s, t, d, l, f): (mid, s) for mid, s, t, d, l, f in tasks}
        for fut in as_completed(futures):
            mid, src = futures[fut]
            try:
                ts, ds, ls, skip = fut.result()
                bytes_t += ts
                bytes_d += ds
                bytes_l += ls
                done += 1
                skipped += 1 if skip else 0
                if done % 100 == 0:
                    print('  图片 %d/%d ...' % (done, len(tasks)), flush=True)
            except Exception as exc:  # noqa: BLE001
                failures.append({'id': mid, 'src': src, 'error': str(exc)})
    return {
        'total': len(tasks), 'done': done, 'cached': skipped,
        'thumbMB': round(bytes_t / 1e6, 1), 'detailMB': round(bytes_d / 1e6, 1),
        'largeMB': round(bytes_l / 1e6, 1),
        'failures': failures,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--xlsx', default=str(XLSX), help='数据表路径（默认桌面那份）')
    ap.add_argument('--force-images', action='store_true')
    ap.add_argument('--strict', action='store_true',
                    help='有关联警告/缺图/图片处理失败时以非零码退出，防止坏数据上线')
    args = ap.parse_args()

    xlsx = Path(args.xlsx)
    if not xlsx.exists():
        sys.exit('找不到数据表：%s' % xlsx)

    print('读取 %s ...' % xlsx.name, flush=True)
    data, stats, path_by_id = parse_xlsx(xlsx)
    print('实体：', json.dumps(stats['counts'], ensure_ascii=False), flush=True)
    if stats['warnings']:
        print('关联警告 %d 条（详见报告）' % len(stats['warnings']), flush=True)
    if stats['missingFiles']:
        print('缺失图片 %d 张（详见报告）' % len(stats['missingFiles']), flush=True)

    print('生成占位图 ...', flush=True)
    ph = write_placeholder()

    print('压缩壁画图片 ...', flush=True)
    img_stats = process_images(path_by_id, args.force_images)
    print('图片完成：%d 张，缓存 %d，thumb %.1fMB / detail %.1fMB / large %.1fMB' % (
        img_stats['done'], img_stats['cached'], img_stats['thumbMB'],
        img_stats['detailMB'], img_stats['largeMB']), flush=True)
    if img_stats['failures']:
        print('图片失败 %d 张（详见报告）' % len(img_stats['failures']), flush=True)

    OUT_JS.parent.mkdir(parents=True, exist_ok=True)
    js = '/* 自动生成，请勿手改。源：%s */\n' % xlsx.name
    js += 'window.MURAL_DATA = '
    js += json.dumps(data, ensure_ascii=False, separators=(',', ':'))
    js += ';\n'
    OUT_JS.write_text(js, encoding='utf-8')

    report = dict(stats)
    report.pop('imagePaths', None)
    report['images'] = img_stats
    report['placeholderBytes'] = ph
    report['dataBytes'] = OUT_JS.stat().st_size
    REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print('已写入 %s（%.2f MB）' % (OUT_JS, OUT_JS.stat().st_size / 1e6), flush=True)
    print('报告 %s' % REPORT, flush=True)

    problems = (len(stats['warnings']) + len(stats['missingFiles']) +
                len(img_stats['failures']))
    if args.strict and problems:
        sys.exit('严格模式未通过：关联警告 %d / 缺失图片 %d / 图片失败 %d，详见 %s' % (
            len(stats['warnings']), len(stats['missingFiles']),
            len(img_stats['failures']), REPORT))


if __name__ == '__main__':
    main()