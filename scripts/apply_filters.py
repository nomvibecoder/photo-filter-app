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


def apply_filter(img_array, params, intensity_pct=100, seed=None):
    intensity = np.clip(intensity_pct, 0, 100) / 100.0
    orig = img_array.astype(np.float32)
    r, g, b = orig[..., 0].copy(), orig[..., 1].copy(), orig[..., 2].copy()

    # 1. 화이트밸런스 시프트
    r += params["wb"][0]
    g += params["wb"][1]
    b += params["wb"][2]

    # 2. 채도 조정 (휘도 기준 보간)
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    sat = params["saturation"]
    r = lum + (r - lum) * sat
    g = lum + (g - lum) * sat
    b = lum + (b - lum) * sat

    # 3. 콘트라스트 (128 중심 선형 스케일)
    c = params["contrast"]
    r = (r - 128) * c + 128
    g = (g - 128) * c + 128
    b = (b - 128) * c + 128

    # 4. 노출 리프트 (하이라이트일수록 더 크게 - 스튜디오 플래시 전용)
    lift = params["exposure_lift"]
    if lift:
        r += lift * (r / 255)
        g += lift * (g / 255)
        b += lift * (b / 255)

    # 5. 하이라이트 롤오프 (부드러운 압축, 클리핑 방지)
    th, ratio = params["rolloff_threshold"], params["rolloff_ratio"]
    r = rolloff(r, th, ratio)
    g = rolloff(g, th, ratio)
    b = rolloff(b, th, ratio)

    # 6. 필름 그레인 (미드톤에서 가장 잘 보이도록 가중치)
    h, w = orig.shape[:2]
    noise = generate_grain(w, h, params["grain_amount"], params["grain_scale"], seed=seed)
    orig_lum = 0.299 * orig[..., 0] + 0.587 * orig[..., 1] + 0.114 * orig[..., 2]
    weight = grain_weight(orig_lum)
    noise = noise * weight
    r += noise
    g += noise
    b += noise

    r = np.clip(r, 0, 255)
    g = np.clip(g, 0, 255)
    b = np.clip(b, 0, 255)
    filtered = np.stack([r, g, b], axis=-1)

    out = orig * (1 - intensity) + filtered * intensity
    out = np.clip(out, 0, 255).astype(np.uint8)
    return out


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
