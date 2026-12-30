#!/usr/bin/env python3
"""Android 런처 아이콘·스플래시 생성기 — public/icons 와 같은 브랜드(인디고→스카이 그라데이션 + 돋보기)로
Capacitor 기본 리소스를 대체한다. 외부 에셋 없이 Pillow만 사용.

실행: python3 scripts/make-android-icons.py  (npm run cap:icons)
출력: android/app/src/main/res/{mipmap-*,drawable*/splash.png}, values/ic_launcher_background.xml
"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android" / "app" / "src" / "main" / "res"

BRAND_HEX = "#4F46E5"
C1 = (79, 70, 229)    # #4f46e5
C2 = (14, 165, 233)   # #0ea5e9

DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}


def gradient(size, c1=C1, c2=C2):
    """작게 만든 그라데이션을 확대해 빠르고 매끄럽게 채운다."""
    small = Image.new("RGB", (48, 48))
    px = small.load()
    for y in range(48):
        for x in range(48):
            t = (x + y) / (2 * 47)
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
            )
    return small.resize((size, size), Image.BICUBIC)


def draw_lens(draw, size, center=None, span=0.62, color=(255, 255, 255, 255)):
    """size 안에 돋보기(링 + 손잡이 + 하이라이트 점)를 그린다. span = 전체 외형이 차지하는 비율."""
    c = size / 2 if center is None else center
    ring_r = size * span * 0.27
    cx = c - size * span * 0.055
    cy = c - size * span * 0.055
    stroke = max(2, int(size * span * 0.075))
    draw.ellipse([cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r], outline=color, width=stroke)

    # 손잡이 — 링 오른쪽 아래에서 바깥으로 45도
    hx1 = cx + ring_r * 0.70
    hy1 = cy + ring_r * 0.70
    hx2 = cx + ring_r * 1.62
    hy2 = cy + ring_r * 1.62
    draw.line([hx1, hy1, hx2, hy2], fill=color, width=int(stroke * 1.18))

    # 렌즈 하이라이트 점
    dot_r = ring_r * 0.26
    dx = cx - ring_r * 0.42
    dy = cy - ring_r * 0.42
    draw.ellipse([dx - dot_r, dy - dot_r, dx + dot_r, dy + dot_r], fill=color)


def rounded_icon(size, round_shape=False):
    ss = 4
    S = size * ss
    bg = gradient(S)
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    if round_shape:
        md.ellipse([0, 0, S - 1, S - 1], fill=255)
    else:
        md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    base.paste(bg, (0, 0), mask)
    draw_lens(ImageDraw.Draw(base), S, span=0.70)
    return base.resize((size, size), Image.LANCZOS)


def adaptive_foreground(size):
    """어댑티브 아이콘 전경 — 투명 배경 + 흰 돋보기(중앙 안전 영역 66/108 안에 들어오게)."""
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw_lens(ImageDraw.Draw(img), S, span=0.46)
    return img.resize((size, size), Image.LANCZOS)


def splash(width, height):
    """브랜드 그라데이션 배경 + 가운데 흰 돋보기."""
    ss = 2
    W, H = width * ss, height * ss
    bg = gradient(max(W, H)).crop((0, 0, W, H)).convert("RGBA")
    draw_lens(ImageDraw.Draw(bg), min(W, H), span=0.34)
    return bg.resize((width, height), Image.LANCZOS)


def main():
    for name, scale in DENSITIES.items():
        d = RES / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        legacy = int(round(48 * scale))
        rounded_icon(legacy, round_shape=False).save(d / "ic_launcher.png", "PNG", optimize=True)
        rounded_icon(legacy, round_shape=True).save(d / "ic_launcher_round.png", "PNG", optimize=True)
        adaptive_foreground(int(round(108 * scale))).save(d / "ic_launcher_foreground.png", "PNG", optimize=True)

    # 스플래시 (기존 리소스 크기 유지)
    splashes = {
        "drawable/splash.png": (480, 320),
        "drawable-port-mdpi/splash.png": (320, 480),
        "drawable-port-hdpi/splash.png": (480, 800),
        "drawable-port-xhdpi/splash.png": (720, 1280),
        "drawable-port-xxhdpi/splash.png": (960, 1600),
        "drawable-port-xxxhdpi/splash.png": (1280, 1920),
        "drawable-land-mdpi/splash.png": (480, 320),
        "drawable-land-hdpi/splash.png": (800, 480),
        "drawable-land-xhdpi/splash.png": (1280, 720),
        "drawable-land-xxhdpi/splash.png": (1600, 960),
        "drawable-land-xxxhdpi/splash.png": (1920, 1280),
    }
    for rel, (w, h) in splashes.items():
        p = RES / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        splash(w, h).save(p, "PNG", optimize=True)

    # 어댑티브 아이콘 배경색 (mipmap-anydpi-v26 → @color/ic_launcher_background)
    values = RES / "values" / "ic_launcher_background.xml"
    values.write_text(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
        "<resources>\n"
        f"    <color name=\"ic_launcher_background\">{BRAND_HEX}</color>\n"
        "</resources>\n",
        encoding="utf-8",
    )
    print(f"[android-icons] mipmap 5종 · splash {len(splashes)}종 · background {BRAND_HEX} 갱신 완료")


if __name__ == "__main__":
    main()
