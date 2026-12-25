"""pics.json（単語の絵）の点検と、一覧ページの作成。

使い方：
  python tools/check_pics.py words.json pics.json
  python tools/check_pics.py words.json pics.json --sheet 一覧.html [--only 単語 単語 …]
  python tools/check_pics.py words.json pics.json --merge 足す分.json [--sheet 一覧.html]

点検：単語が words.json にあるか、SVG として読めるか、使ってよい要素だけか、大きすぎないか。
問題があれば終了コード 1。--sheet は、絵を目で確かめるための HTML を書き出す（リポジトリには入れない）。
--merge は {"単語": "SVG の中身"} を取り込む（同じ単語は置き換え、null なら絵を外す）。問題があれば何も書き換えない。
--merge と --sheet を一緒に使うと、足した分だけの一覧になる。--dry-run なら pics.json は書き換えない。
絵の決まりは README の「pics.json の形」。
"""
import argparse
import base64
import html
import json
import sys
import xml.etree.ElementTree as ET

ALLOWED = {'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'polyline', 'polygon', 'line', 'text'}
MAX_CHARS = 6000  # 1枚の長さの上限（ふつうは 1000〜3000 字）


def wrap(inner):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150">{inner}</svg>'


def no_duplicates(pairs):
    seen = {}
    for k, v in pairs:
        if k in seen:
            raise ValueError(f'同じ単語が2回ある：{k}')
        seen[k] = v
    return seen


def check(words, pics):
    problems = []
    for word, inner in pics.items():
        if word not in words:
            problems.append(f'{word}：words.json にない')
        if len(inner) > MAX_CHARS:
            problems.append(f'{word}：長すぎる（{len(inner)} 字）')
        try:
            root = ET.fromstring(wrap(inner))
        except ET.ParseError as e:
            problems.append(f'{word}：SVG として読めない（{e}）')
            continue
        for node in root.iter():
            tag = node.tag.split('}')[-1]
            if tag not in ALLOWED:
                problems.append(f'{word}：使えない要素 <{tag}>')
            for attr, value in node.attrib.items():
                name = attr.split('}')[-1].lower()
                if name.startswith('on') or name in ('href', 'style') or 'url(' in value:
                    problems.append(f'{word}：使えない属性 {name}')
    return problems


def sheet(words, pics, path):
    cells = ''.join(
        f'<div><img alt="" src="data:image/svg+xml;base64,{base64.b64encode(wrap(p).encode()).decode()}">'
        f'<b>{html.escape(w)}</b><span>{html.escape(words.get(w, ""))}</span></div>'
        for w, p in pics.items())
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('<!DOCTYPE html><meta charset="utf-8"><title>単語の絵</title><style>'
                'body{margin:0;padding:10px;background:#111;color:#eee;font:15px sans-serif;'
                'display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}'
                'div{background:#242424;padding:6px;text-align:center;border-radius:8px}'
                'img{width:100%;aspect-ratio:8/5;display:block}b,span{display:block}'
                f'span{{color:#aaa;font-size:13px}}</style>{cells}')


def save(words, pics, path):
    # 1行に1語、words.json の順
    lines = ',\n'.join(f'{json.dumps(w, ensure_ascii=False)}: {json.dumps(pics[w], ensure_ascii=False)}'
                       for w in words if w in pics)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('{\n' + lines + '\n}\n')


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f, object_pairs_hook=no_duplicates)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser()
    ap.add_argument('words')
    ap.add_argument('pics')
    ap.add_argument('--sheet')
    ap.add_argument('--only', nargs='+')
    ap.add_argument('--merge')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    with open(a.words, encoding='utf-8') as f:
        words = {w['word']: w['meaning'] for w in json.load(f)}
    try:
        pics = load(a.pics)
        added = load(a.merge) if a.merge else {}
    except ValueError as e:
        print(f'JSON を読めない：{e}')
        return 1
    for w, p in added.items():
        if p is None:
            pics.pop(w, None)
        else:
            pics[w] = str(p)
    if a.merge and not a.only:
        a.only = [w for w, p in added.items() if p is not None]
    problems = check(words, pics)
    if a.merge and not problems and not a.dry_run:
        save(words, pics, a.pics)
    print(f'絵 {len(pics)}語／単語 {len(words)}語')
    print('絵のない単語：' + '、'.join(w for w in words if w not in pics))
    for p in problems:
        print('問題：' + p)
    if a.sheet:
        sheet(words, {w: p for w, p in pics.items() if a.only is None or w in a.only}, a.sheet)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
