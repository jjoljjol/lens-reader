#!/usr/bin/env python3
"""Android 런처 아이콘·스플래시 생성기 — public/icons 와 같은 `02 Mirror E` 브랜드
(WiseyE 3색 그라디언트 #be3a4c→#6d448f→#2d5da1 + 눈 윤곽·반전 E 심볼)로
Capacitor 기본 리소스를 대체한다. 외부 에셋 없이 Pillow만 사용.

실행: python3 scripts/make-android-icons.py  (npm run cap:icons)
출력: android/app/src/main/res/{mipmap-*,drawable*/splash.png}, values/ic_launcher_background.xml
"""
from pathlib import Path

from mirror_e import render_foreground, render_splash, render_tile

ROOT = Path(__file__).resolve().parent.parent
RES = ROOT / "android" / "app" / "src" / "main" / "res"

# 어댑티브 아이콘 배경색(단색 리소스) — WiseyE 3색의 중심 딥 플럼
BRAND_HEX = "#6D448F"

DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}


def main():
    for name, scale in DENSITIES.items():
        d = RES / f"mipmap-{name}"
        d.mkdir(parents=True, exist_ok=True)
        legacy = int(round(48 * scale))
        # 레거시 아이콘: 라운드 스퀘어 / 원형
        render_tile(legacy, radius_ratio=0.21875).save(d / "ic_launcher.png", "PNG", optimize=True)
        render_tile(legacy, circle=True).save(d / "ic_launcher_round.png", "PNG", optimize=True)
        # 어댑티브 전경(108dp, 투명) — 심볼이 안전 영역(66/108) 안에 들어오게
        adaptive = int(round(108 * scale))
        render_foreground(adaptive, symbol_scale=0.58).save(d / "ic_launcher_foreground.png", "PNG", optimize=True)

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
        render_splash(w, h).save(p, "PNG", optimize=True)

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
