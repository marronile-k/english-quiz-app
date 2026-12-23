# 通知に出る2つの絵を作る（2026-12-24）。絵柄：5冊の本を椎体のように積んだ背骨。色は画面の配色（青緑・珊瑚）と同じ。
# 使い方：python tools/make_notify_icons.py （Pillow が要る）。アプリのアイコン（骨盤と本の絵）には触らない。
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / 'icons'
S = 8  # S 倍で描いてから縮める（縁をなめらかにするため）


def box(x0, y0, x1, y1, s=S):
    return [x0 * s, y0 * s, x1 * s - 1, y1 * s - 1]


# 通知の右側に出るカラーの絵（192 ピクセル。下の数字は 512 で描いたときの位置）
def color():
    bg, teal, cream, coral, page = '#23535c', '#7dc5d4', '#f3ead8', '#e08a78', '#fffaf0'
    books = [(-14, teal, page), (8, coral, page), (20, cream, teal), (10, teal, page), (-10, coral, page)]
    im = Image.new('RGBA', (512 * 4, 512 * 4), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle(box(0, 0, 512, 512, 4), 112 * 4, fill=bg)
    for i, (dx, cover, inner) in enumerate(books):
        x, y = 156 + dx, 104 + i * 62
        d.rounded_rectangle(box(x, y, x + 200, y + 50, 4), 12 * 4, fill=cover)
        d.rounded_rectangle(box(x + 20, y + 11, x + 200, y + 39, 4), 13 * 4, fill=inner,
                            corners=(True, False, False, True))
    im.resize((192, 192), Image.LANCZOS).save(OUT / 'notify-192.png')


# 通知バーに出る白い小さな絵（Android は形だけを使う。小さくてもつぶれないよう、背の線だけ抜く）
def badge():
    mask = Image.new('L', (96 * S, 96 * S), 0)
    d = ImageDraw.Draw(mask)
    y = 2.5
    for dx in (-5, 2, 6, 3, -4):
        x = 13 + dx
        d.rounded_rectangle(box(x, y, x + 70, y + 15), 4 * S, fill=255)
        d.rectangle(box(x + 12, y, x + 16, y + 15), fill=0)
        y += 19
    im = Image.new('RGBA', (96, 96), (255, 255, 255, 0))
    im.putalpha(mask.resize((96, 96), Image.LANCZOS))
    im.save(OUT / 'notify-badge-96.png')


color()
badge()
