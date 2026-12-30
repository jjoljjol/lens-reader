#!/usr/bin/env python3
"""혜안 · WiseyE `02 Mirror E` 아이콘 공용 렌더러 (Pillow 전용).

public/icons/icon.svg 와 같은 512×512 좌표계의 베지어 곡선을 그대로 샘플링해
초승달 눈 윤곽 + 좌우 반전 E(Ǝ) 심볼을 그린다. make-icons.py(PWA)와
make-android-icons.py(Android 런처·스플래시)가 함께 쓴다.

브랜드 3색(WiseyE 에디토리얼): #be3a4c(뮤트 크림슨) → #6d448f(딥 플럼) → #2d5da1(스틸 블루)
심볼: #fbfbfe
"""
from PIL import Image, ImageDraw

# 좌상단 → 정중앙 → 우하단 대각선 그라디언트 3스톱
STOPS = [
    (0.0, (0xBE, 0x3A, 0x4C)),
    (0.5, (0x6D, 0x44, 0x8F)),
    (1.0, (0x2D, 0x5D, 0xA1)),
]
SYMBOL_RGB = (0xFB, 0xFB, 0xFE)
MONO_BLACK = (0x0B, 0x0B, 0x0F)


def _cubic(p0, p1, p2, p3, n=40):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        mt = 1 - t
        x = mt ** 3 * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t ** 3 * p3[0]
        y = mt ** 3 * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t ** 3 * p3[1]
        pts.append((x, y))
    return pts


def _mirror_y(points):
    return [(x, 512 - y) for x, y in points]


def _eye_upper():
    pts = [(64.0, 246.5)]
    pts += _cubic((64, 246.5), (85.8, 174.5), (172.8, 113), (256, 113))
    pts += _cubic((256, 113), (339.2, 113), (426.2, 174.5), (448, 246.5))
    pts += _cubic((448, 246.5), (424.2, 224.8), (349.7, 146.7), (256, 146.7))
    pts += _cubic((256, 146.7), (162.3, 146.7), (87.8, 224.8), (64, 246.5))
    return pts


def _glyph_polygons():
    top = [(331.5, 176.3), (240.0, 176.3)]
    top += _cubic((240, 176.3), (214.5, 176.3), (177.5, 207), (177.5, 242.8))
    top += [(207.5, 242.8)]
    top += _cubic((207.5, 242.8), (207.5, 223), (232, 203.7), (240, 203.7))
    top += [(331.5, 203.7)]
    bottom = _mirror_y(top)
    middle = [(247.7, 242.8), (331.5, 242.8), (331.5, 269.2), (247.7, 269.2)]
    stem = [(303.2, 176.3), (331.5, 176.3), (331.5, 334.6), (303.2, 334.6)]
    return [top, bottom, middle, stem]


EYE_UPPER = _eye_upper()
EYE_LOWER = _mirror_y(EYE_UPPER)
GLYPH = _glyph_polygons()


def gradient(size, width=None, height=None):
    """대각선 3스톱 그라디언트를 작은 이미지에서 계산해 확대한다."""
    width = width or size
    height = height or size
    small = Image.new("RGB", (96, 96))
    px = small.load()
    for y in range(96):
        for x in range(96):
            t = (x + y) / (2 * 95)
            if t <= 0.5:
                u = t / 0.5
                a, b = STOPS[0][1], STOPS[1][1]
            else:
                u = (t - 0.5) / 0.5
                a, b = STOPS[1][1], STOPS[2][1]
            px[x, y] = (
                int(round(a[0] + (b[0] - a[0]) * u)),
                int(round(a[1] + (b[1] - a[1]) * u)),
                int(round(a[2] + (b[2] - a[2]) * u)),
            )
    return small.resize((width, height), Image.BICUBIC)


def draw_symbol(layer, scale, ox, oy, fill):
    """RGBA layer 에 심볼(눈 윤곽 + Ǝ)을 그린다. scale = 512 좌표 → 픽셀 배율."""
    d = ImageDraw.Draw(layer)
    for poly in (EYE_UPPER, EYE_LOWER, *GLYPH):
        d.polygon([(ox + x * scale, oy + y * scale) for x, y in poly], fill=fill)


def _rounded_mask(size, radius, circle=False):
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    if circle:
        md.ellipse([0, 0, size - 1, size - 1], fill=255)
    else:
        md.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def render_tile(size, circle=False, radius_ratio=0.21875, symbol_scale=1.0,
                background="gradient", symbol_rgb=SYMBOL_RGB):
    """풀 타일 아이콘(둥근 사각형/원) — 그라디언트 배경 + 심볼."""
    ss = 4 if size <= 256 else 2
    S = size * ss
    if background == "gradient":
        base = gradient(S)
    else:
        base = Image.new("RGB", (S, S), background)
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    mask = _rounded_mask(S, int(round(S * radius_ratio)), circle=circle)
    out.paste(base, (0, 0), mask)
    k = S / 512 * symbol_scale
    ox = (S - 512 * k) / 2
    oy = (S - 512 * k) / 2
    draw_symbol(out, k, ox, oy, (*symbol_rgb, 255))
    # 둥근 모서리 밖으로 새지 않게 다시 마스킹
    alpha = out.getchannel("A")
    from PIL import ImageChops
    out.putalpha(ImageChops.multiply(alpha, mask))
    return out.resize((size, size), Image.LANCZOS)


def render_fullbleed(size, symbol_scale=1.0, background="gradient", symbol_rgb=SYMBOL_RGB):
    """투명 여백 없는 정사각형(Play 스토어 512 · apple-touch · maskable)."""
    ss = 4 if size <= 256 else 2
    S = size * ss
    if background == "gradient":
        base = gradient(S).convert("RGBA")
    else:
        base = Image.new("RGBA", (S, S), (*background, 255))
    k = S / 512 * symbol_scale
    ox = (S - 512 * k) / 2
    oy = (S - 512 * k) / 2
    draw_symbol(base, k, ox, oy, (*symbol_rgb, 255))
    return base.resize((size, size), Image.LANCZOS)


def render_foreground(size, symbol_scale=0.60):
    """Android 어댑티브 전경(투명) — 심볼 외곽이 안전 영역(66/108) 안에 들어오게."""
    ss = 4 if size <= 256 else 2
    S = size * ss
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    k = S / 512 * symbol_scale
    ox = (S - 512 * k) / 2
    oy = (S - 512 * k) / 2
    draw_symbol(layer, k, ox, oy, (*SYMBOL_RGB, 255))
    return layer.resize((size, size), Image.LANCZOS)


def render_splash(width, height):
    """브랜드 3색 그라디언트 배경 + 가운데 심볼."""
    ss = 2
    W, H = width * ss, height * ss
    base = gradient(max(W, H), W, H).convert("RGBA")
    # 심볼 폭(외곽 384/512)이 짧은 변의 약 40%가 되게
    k = (0.40 * min(W, H)) / 384
    ox = (W - 512 * k) / 2
    oy = (H - 512 * k) / 2
    draw_symbol(base, k, ox, oy, (*SYMBOL_RGB, 255))
    return base.resize((width, height), Image.LANCZOS)
