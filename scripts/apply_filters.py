#!/usr/bin/env python3
"""
apply_filters.py

filters.js에 정의된 6종 필름 필터(스튜디오 플래시 / 코닥 골드200 / 후지 수페리아400 /
코닥 포트라400 / 후지 C200 / 흑백 클래식)를 동일한 파라미터·공식으로 재구현한 검증용 스크립트.

Node.js가 없는 환경이라 브라우저 없이도 결과를 눈으로 확인할 수 있도록
Pillow + numpy로 동일한 로직을 벡터 연산으로 구현했다.

사용법:
    python3 apply_filters.py <입력 이미지 경로> <출력 디렉토리> <파일명 접두사>
"""

import sys
import os
import math
import numpy as np
from PIL import Image

# filters.js와 동일한 파라미터 (반드시 두 파일을 함께 수정할 것)
FILTERS = {
    "studio-flash": {
        "wb": (-3, 0, 5),
        "saturation": 0.82,
        "contrast": 1.0,
        "exposure_lift": 22,
        "rolloff_threshold": 175,
        "rolloff_ratio": 2.6,
        "grain_amount": 9,
        "grain_scale": 1,
        "tone_direction": "cool",
    },
    "kodak-gold200": {
        "wb": (16, 6, -16),
        "saturation": 0.9,
        "contrast": 1.06,
        "exposure_lift": 0,
        "rolloff_threshold": 200,
        "rolloff_ratio": 1.3,
        "grain_amount": 14,
        "grain_scale": 1.8,
        "tone_direction": "warm",
    },
    "fuji-superia400": {
        "wb": (-12, -2, 16),
        "saturation": 1.08,
        "contrast": 1.2,
        "exposure_lift": 0,
        "rolloff_threshold": 210,
        "rolloff_ratio": 1.15,
        "grain_amount": 8,
        "grain_scale": 1,
        "tone_direction": "cool",
    },
    "kodak-portra400": {
        "wb": (8, 3, -6),
        "saturation": 0.85,
        "contrast": 0.95,
        "exposure_lift": 0,
        "rolloff_threshold": 205,
        "rolloff_ratio": 1.6,
        "grain_amount": 6,
        "grain_scale": 1,
        "tone_direction": "warm",
    },
    "fuji-c200": {
        "wb": (-6, 2, 8),
        "saturation": 0.88,
        "contrast": 0.92,
        "exposure_lift": 0,
        "rolloff_threshold": 195,
        "rolloff_ratio": 1.4,
        "grain_amount": 10,
        "grain_scale": 1.4,
        "tone_direction": "cool",
    },
    "bw-classic": {
        "wb": (0, 0, 0),
        "saturation": 0,
        "contrast": 1.15,
        "exposure_lift": 0,
        "rolloff_threshold": 190,
        "rolloff_ratio": 1.5,
        "grain_amount": 16,
        "grain_scale": 1.3,
        "tone_direction": "neutral",
    },
}

# 밝은 영역(하이라이트)에서 그레인이 완전히 죽지 않도록 두는 최소 가중치.
# filters.js의 HIGHLIGHT_GRAIN_FLOOR와 동일한 값이어야 한다.
HIGHLIGHT_GRAIN_FLOOR = 0.22


def grain_weight(orig_lum):
    """filters.js의 grainWeight()와 동일한 공식.
    어두운 영역은 기존처럼 완전히 죽을 수 있게 두고(암부 노이즈 방지),
    밝은 영역은 HIGHLIGHT_GRAIN_FLOOR 이하로는 떨어지지 않게 한다."""
    t = (orig_lum - 127.5) / 127.5
    dark = np.clip(1 - t ** 2, 0, None)
    bright = np.clip(1 - (t ** 2) * (1 - HIGHLIGHT_GRAIN_FLOOR), HIGHLIGHT_GRAIN_FLOOR, None)
    return np.where(t <= 0, dark, bright)


def generate_grain(w, h, amount, scale, seed=None):
    """저해상도 노이즈를 생성한 뒤 nearest로 원본 해상도까지 확대해서
    scale > 1이면 굵은(chunky) 그레인, scale = 1이면 픽셀 단위 미세 그레인이 되게 한다."""
    rng = np.random.default_rng(seed)
    gw = max(1, round(w / scale))
    gh = max(1, round(h / scale))
    small = rng.normal(0, 1, (gh, gw)).astype(np.float32) * amount
    noise_img = Image.fromarray(small).resize((w, h), Image.NEAREST)
    return np.array(noise_img, dtype=np.float32)


def rolloff(channel, threshold, ratio):
    over = np.clip(channel - threshold, 0, None)
    compressed = threshold + over / ratio
    return np.where(channel > threshold, compressed, channel)


def clamp_range(v, lo, hi):
    return min(hi, max(lo, v))


def round_js(v):
    """JS의 Math.round()와 동일하게 반올림한다(0.5는 항상 위로 올림).
    Python 내장 round()는 banker's rounding(0.5를 가장 가까운 짝수로)을 쓰기 때문에
    recommend_settings()처럼 filters.js와 1:1로 비교해야 하는 곳에서는 이 함수를 써야 한다."""
    return math.floor(v + 0.5) if v >= 0 else math.ceil(v - 0.5)


def vignette_falloff(w, h):
    """filters.js의 vignetteFalloffAt()과 동일한 공식으로 (h, w) 크기의 falloff 맵(0~1)을 만든다."""
    cx = (w - 1) / 2
    cy = (h - 1) / 2
    max_dist = (cx ** 2 + cy ** 2) ** 0.5 or 1
    ys, xs = np.mgrid[0:h, 0:w]
    dist = np.sqrt((xs - cx) ** 2 + (ys - cy) ** 2) / max_dist
    return np.clip(dist, 0, 1) ** 1.8


def apply_filter(
    img_array,
    params,
    intensity_pct=100,
    seed=None,
    grain_pct=100,
    vignette_pct=0,
    exposure_offset=0,
    saturation_pct=100,
    contrast_pct=100,
    wb_shift=0,
    highlight_pct=100,
):
    """filters.js의 applyFilter()와 동일한 로직 (반드시 두 파일을 함께 수정할 것).

    grain_pct/vignette_pct 및 아래 5개(세부 조정 슬라이더 대응) 옵션은 전부 filters.js의
    applyFilter() options와 동일한 이름·의미·기본값·범위를 쓴다:
      - exposure_offset(-25~25, 기본 0), saturation_pct/contrast_pct(60~140, 기본 100),
        wb_shift(-20~20, 기본 0), highlight_pct(60~140, 기본 100).
    """
    intensity = np.clip(intensity_pct, 0, 100) / 100.0
    grain_pct = clamp_range(grain_pct, 0, 150)
    vignette_pct = clamp_range(vignette_pct, 0, 100)
    exposure_offset = clamp_range(exposure_offset, -25, 25)
    saturation_pct = clamp_range(saturation_pct, 60, 140)
    contrast_pct = clamp_range(contrast_pct, 60, 140)
    wb_shift = clamp_range(wb_shift, -20, 20)
    highlight_pct = clamp_range(highlight_pct, 60, 140)

    orig = img_array.astype(np.float32)
    r, g, b = orig[..., 0].copy(), orig[..., 1].copy(), orig[..., 2].copy()

    # 1. 화이트밸런스 시프트 (wb_shift: 양수=웜톤 방향, 음수=쿨톤 방향)
    r += params["wb"][0] + wb_shift
    g += params["wb"][1]
    b += params["wb"][2] - wb_shift

    # 2. 채도 조정 (휘도 기준 보간) - saturation_pct(%)를 프리셋 saturation에 곱함
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    sat = params["saturation"] * (saturation_pct / 100)
    r = lum + (r - lum) * sat
    g = lum + (g - lum) * sat
    b = lum + (b - lum) * sat

    # 3. 콘트라스트 (128 중심 선형 스케일) - contrast_pct(%)를 프리셋 contrast에 곱함
    c = params["contrast"] * (contrast_pct / 100)
    r = (r - 128) * c + 128
    g = (g - 128) * c + 128
    b = (b - 128) * c + 128

    # 4. 노출 리프트 (하이라이트일수록 더 크게) - exposure_offset을 프리셋 exposure_lift에 더함
    lift = params["exposure_lift"] + exposure_offset
    if lift:
        r += lift * (r / 255)
        g += lift * (g / 255)
        b += lift * (b / 255)

    # 5. 하이라이트 롤오프 (부드러운 압축, 클리핑 방지)
    #    highlight_pct가 클수록 ratio가 작아져서 하이라이트를 더 부드럽게 보존한다.
    th = params["rolloff_threshold"]
    ratio = clamp_range(params["rolloff_ratio"] * (100 / highlight_pct), 1.05, 8)
    r = rolloff(r, th, ratio)
    g = rolloff(g, th, ratio)
    b = rolloff(b, th, ratio)

    # 6. 필름 그레인 (미드톤에서 가장 잘 보이도록 가중치) - grain_pct(%)를 프리셋 grain_amount에 곱함
    h, w = orig.shape[:2]
    grain_amount = params["grain_amount"] * (grain_pct / 100)
    noise = generate_grain(w, h, grain_amount, params["grain_scale"], seed=seed)
    orig_lum = 0.299 * orig[..., 0] + 0.587 * orig[..., 1] + 0.114 * orig[..., 2]
    weight = grain_weight(orig_lum)
    noise = noise * weight
    r += noise
    g += noise
    b += noise

    # 7. 비네팅 (모서리로 갈수록 어둡게, 곱셈 방식) - vignette_pct가 0이면 기존 결과와 동일
    if vignette_pct > 0:
        falloff = vignette_falloff(w, h)
        vf = 1 - falloff * (vignette_pct / 100) * 0.8
        r *= vf
        g *= vf
        b *= vf

    r = np.clip(r, 0, 255)
    g = np.clip(g, 0, 255)
    b = np.clip(b, 0, 255)
    filtered = np.stack([r, g, b], axis=-1)

    out = orig * (1 - intensity) + filtered * intensity
    out = np.clip(out, 0, 255).astype(np.uint8)
    return out


# grainPct 계산의 기준이 되는 "절대 그레인 세기" 범위 (filters.js와 동일)
GRAIN_ABS_MIN = 6
GRAIN_ABS_MAX = 17


def analyze_photo(img_array):
    """filters.js의 analyzePhoto()와 동일한 통계를 계산한다."""
    arr = img_array.astype(np.float64)
    r, g, b = arr[..., 0], arr[..., 1], arr[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    mean_luminance = float(lum.mean())
    bright_ratio = float((lum >= 235).mean())
    contrast_std_dev = float(lum.std())
    color_bias = float(r.mean() - b.mean())
    return {
        "meanLuminance": mean_luminance,
        "brightRatio": bright_ratio,
        "contrastStdDev": contrast_std_dev,
        "colorBias": color_bias,
    }


def recommend_settings(stats, filter_key):
    """filters.js의 recommendSettings()와 동일한 로직 (반드시 두 파일을 함께 수정할 것)."""
    params = FILTERS.get(filter_key, FILTERS["fuji-superia400"])

    intensity = 100.0

    lum_score = clamp_range((stats["meanLuminance"] - 130) / 110, 0, 1)
    bright_ratio_score = clamp_range(stats["brightRatio"] / 0.55, 0, 1)
    brightness = max(lum_score, bright_ratio_score)

    target_grain_abs = GRAIN_ABS_MIN + brightness * (GRAIN_ABS_MAX - GRAIN_ABS_MIN)
    grain_pct = clamp_range((target_grain_abs / params["grain_amount"]) * 100, 40, 150)

    if stats["contrastStdDev"] >= 70:
        intensity = 78.0
    elif stats["contrastStdDev"] >= 55:
        intensity = 88.0

    contrast_factor = params["contrast"] / 1.05
    vignette_pct = clamp_range(brightness * 42 * contrast_factor, 0, 48)

    tone_direction = params.get("tone_direction", "neutral")
    tone_sign = 1 if tone_direction == "warm" else (-1 if tone_direction == "cool" else 0)
    if tone_sign != 0 and abs(stats["colorBias"]) >= 12:
        color_sign = 1 if stats["colorBias"] > 0 else (-1 if stats["colorBias"] < 0 else 0)
        if tone_sign != color_sign:
            intensity = max(60.0, intensity - 15)

    return {
        "intensity": round_js(intensity),
        "grainPct": round_js(grain_pct),
        "vignettePct": round_js(vignette_pct),
        "exposureOffset": 0,
        "saturationPct": 100,
        "contrastPct": 100,
        "wbShift": 0,
        "highlightPct": 100,
    }


def main():
    if len(sys.argv) < 4:
        print(f"usage: {sys.argv[0]} <input_image> <output_dir> <prefix> [intensity]")
        sys.exit(1)

    input_path = sys.argv[1]
    output_dir = sys.argv[2]
    prefix = sys.argv[3]
    intensity = int(sys.argv[4]) if len(sys.argv) > 4 else 100

    os.makedirs(output_dir, exist_ok=True)
    img = Image.open(input_path).convert("RGB")
    arr = np.array(img)

    for key, params in FILTERS.items():
        result = apply_filter(arr, params, intensity_pct=intensity, seed=42)
        out_img = Image.fromarray(result)
        out_path = os.path.join(output_dir, f"{prefix}_{key}.jpg")
        out_img.save(out_path, quality=92)
        print(f"saved: {out_path}")


if __name__ == "__main__":
    main()
