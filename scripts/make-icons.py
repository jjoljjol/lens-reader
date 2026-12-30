#!/usr/bin/env python3
"""public/icons/*.png · favicon 생성기 — 외부 에셋 없이 Pillow로
`02 Mirror E` 아이콘(192/512/maskable/apple-touch/favicon)을 만든다.
실행: python3 scripts/make-icons.py
"""
from pathlib import Path

from mirror_e import render_fullbleed, render_tile

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "icons"
PUBLIC = ROOT / "public"
OUT.mkdir(parents=True, exist_ok=True)


def save(img, path):
    img.save(path, "PNG", optimize=True)
    print("wrote", path, img.size)


if __name__ == "__main__":
    # PWA any 아이콘: 라운드 스퀘어 타일(기존 관례 유지)
    save(render_tile(192), OUT / "icon-192.png")
    save(render_tile(512), OUT / "icon-512.png")
    # maskable: 풀 블리드 + 심볼을 안전 영역(80%) 안으로 축소
    save(render_fullbleed(512, symbol_scale=0.80), OUT / "icon-maskable-512.png")
    # apple-touch-icon: iOS가 자체 마스킹하므로 꽉 찬 불투명 정사각형
    save(render_fullbleed(180), OUT / "apple-touch-icon.png")
    # 웹 파비콘 PNG(48) — SVG 파비콘은 public/favicon.svg(= icon.svg)
    save(render_tile(48), PUBLIC / "favicon.png")
