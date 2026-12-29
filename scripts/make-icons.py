#!/usr/bin/env python3
"""public/icons/*.png 생성기 — 외부 에셋 없이 Pillow로 앱 아이콘(192/512/maskable/apple-touch)을 만든다.
실행: python3 scripts/make-icons.py
"""
from PIL import Image, ImageDraw
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "public" / "icons"
OUT.mkdir(parents=True, exist_ok=True)


def gradient(size, c1=(79, 70, 229), c2=(14, 165, 233)):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
            )
    return img


def make_icon(size, maskable=False, filename="icon.png"):
    ss = 4  # supersample
    S = size * ss
    img = gradient(S)
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    if maskable:
        md.rectangle([0, 0, S, S], fill=255)  # full bleed
        scale = 0.62  # safe zone
    else:
        r = int(S * 0.22)
        md.rounded_rectangle([0, 0, S - 1, S - 1], radius=r, fill=255)
        scale = 0.78
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    base.paste(img, (0, 0), mask)

    d = ImageDraw.Draw(base)
    c = S / 2
    rad = S * scale * 0.30
    cx, cy = c - S * scale * 0.06, c - S * scale * 0.06
    w = max(2, int(S * scale * 0.085))
    # magnifier ring
    d.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], outline=(255, 255, 255, 255), width=w)
    # handle
    hx1 = cx + rad * 0.72
    hy1 = cy + rad * 0.72
    hx2 = cx + rad * 1.62
    hy2 = cy + rad * 1.62
    d.line([hx1, hy1, hx2, hy2], fill=(255, 255, 255, 255), width=int(w * 1.15))
    # lens highlight dot
    rr = rad * 0.28
    d.ellipse([cx - rad * 0.42 - rr, cy - rad * 0.42 - rr, cx - rad * 0.42 + rr, cy - rad * 0.42 + rr],
              fill=(255, 255, 255, 255))
    out = base.resize((size, size), Image.LANCZOS)
    out.save(OUT / filename, "PNG", optimize=True)
    print("wrote", OUT / filename, out.size)


if __name__ == "__main__":
    make_icon(192, False, "icon-192.png")
    make_icon(512, False, "icon-512.png")
    make_icon(512, True, "icon-maskable-512.png")
    make_icon(180, False, "apple-touch-icon.png")
