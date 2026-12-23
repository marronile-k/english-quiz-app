# アイコンを作る（2026-12-24 から）。絵柄：5冊の本を椎体のように積んだ背骨。色は画面の配色（青緑・珊瑚）と同じ。
# 使い方：python tools/make_icons.py （Pillow が要る）。icons/ の4つの PNG を書き直す（通知用の badge-96.png は別の絵なので触らない）。
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'icons'
BG, TEAL, CREAM, CORAL, PAGE = '#23535c', '#7dc5d4', '#f3ead8', '#e08a78', '#fffaf0'
# 上から順に：左右のずれ、表紙の色、ページの色
BOOKS = [(-14, TEAL, PAGE), (8, CORAL, PAGE), (20, CREAM, TEAL), (10, TEAL, PAGE), (-10, CORAL, PAGE)]
S = 4  # 512 の S 倍で描いてから縮める（縁をなめらかにするため）


def books(draw):
    for i, (dx, cover, page) in enumerate(BOOKS):
        x, y = 156 + dx, 104 + i * 62
        def box(x0, y0, x1, y1):
            return [x0 * S, y0 * S, x1 * S - 1, y1 * S - 1]
        draw.rounded_rectangle(box(x, y, x + 200, y + 50), 12 * S, fill=cover)
        # ページ（左は丸く、右は本の端まで）
        draw.rounded_rectangle(box(x + 20, y + 11, x + 200, y + 39), 13 * S, fill=page,
                               corners=(True, False, False, True))


def make(name, size, kind):
    im = Image.new('RGBA', (512 * S, 512 * S), BG if kind == 'maskable' else (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if kind == 'any':  # ブラウザのタブなど用：角を丸く透明に
        d.rounded_rectangle([0, 0, 512 * S - 1, 512 * S - 1], 112 * S, fill=BG)
    books(d)
    im = im.resize((size, size), Image.LANCZOS)
    if kind == 'maskable':
        im = im.convert('RGB')
    im.save(OUT / name)


make('icon-192.png', 192, 'any')
make('icon-512.png', 512, 'any')
make('icon-maskable-192.png', 192, 'maskable')
make('icon-maskable-512.png', 512, 'maskable')
