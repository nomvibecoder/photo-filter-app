/**
 * filters.js
 * 필름/레트로 감성 필터 3종의 색보정 + 그레인 로직.
 * Canvas 2D ImageData를 직접 다뤄서 픽셀 단위로 처리한다.
 * (Node/Python 검증 스크립트에서도 동일한 파라미터/공식을 그대로 옮겨 사용한다.)
 */

const FILTERS = {
  "studio-flash": {
    label: "스튜디오 플래시",
    description: "정면 플래시로 촬영한 듯한 하이키 화이트, 뉴트럴~쿨톤",
    wb: { r: -3, g: 0, b: 5 },       // 살짝 쿨톤 (레드 낮추고 블루 살짝 추가)
    saturation: 0.82,                 // 채도 낮춤
    contrast: 1.0,
    exposureLift: 22,                 // 하이라이트 위주로 노출 살짝 올림 (하이키)
    rolloff: { threshold: 175, ratio: 2.6 }, // 하이라이트 부드러운 롤오프 (클리핑 방지)
    grain: { amount: 7, scale: 1 },   // 미세 그레인
  },
  "kodak-gold200": {
    label: "코닥 골드200",
    description: "노랑-주황 웜톤 컬러캐스트, 중간 굵기 그레인",
    wb: { r: 16, g: 6, b: -16 },      // 웜톤 (레드/그린 올리고 블루 낮춤)
    saturation: 0.9,
    contrast: 1.06,
    exposureLift: 0,
    rolloff: { threshold: 200, ratio: 1.3 },
    grain: { amount: 11, scale: 1.8 }, // 중간 굵기 그레인
  },
  "fuji-superia400": {
    label: "후지 수페리아400",
    description: "청록-블루 컬러캐스트, 고콘트라스트, 미세 그레인 (기본값)",
    wb: { r: -12, g: -2, b: 16 },     // 쿨톤 (청록-블루)
    saturation: 1.08,
    contrast: 1.2,                    // 고콘트라스트
    exposureLift: 0,
    rolloff: { threshold: 210, ratio: 1.15 },
    grain: { amount: 6, scale: 1 },   // 미세 그레인
  },
};

const DEFAULT_FILTER = "fuji-superia400";

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * 하이라이트 소프트 롤오프 (소프트 니 압축).
 * threshold 이하는 그대로 두고, 이상인 값은 ratio로 압축해서
 * 255 근처에서 급격히 잘리지(clip) 않고 부드럽게 눌리도록 한다.
 */
function rolloff(v, threshold, ratio) {
  if (v <= threshold) return v;
  const over = v - threshold;
  return threshold + over / ratio;
}

/**
 * 저해상도 그리드에서 노이즈를 생성한 뒤 nearest 방식으로 원본 해상도에 매핑해서
 * scale > 1이면 더 굵은(chunky) 그레인, scale = 1이면 픽셀 단위의 미세 그레인이 되도록 한다.
 */
function generateGrain(width, height, amount, scale) {
  const gw = Math.max(1, Math.round(width / scale));
  const gh = Math.max(1, Math.round(height / scale));
  const small = new Float32Array(gw * gh);
  for (let i = 0; i < small.length; i++) {
    // Box-Muller近似: 균등분포 3개 합으로 정규분포 근사 (충분히 빠르고 자연스러움)
    const u = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
    small[i] = u * amount;
  }
  const full = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const gy = Math.min(gh - 1, Math.floor((y * gh) / height));
    const rowOffset = gy * gw;
    const fullRowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const gx = Math.min(gw - 1, Math.floor((x * gw) / width));
      full[fullRowOffset + x] = small[rowOffset + gx];
    }
  }
  return full;
}

/**
 * 사진 중심에서 멀어질수록(모서리로 갈수록) 어두워지는 배율(0~1)을 계산한다.
 * vignettePct가 0이면 항상 1(효과 없음)을 반환한다.
 */
function vignetteFactor(x, y, cx, cy, maxDist, vignetteStrength) {
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.sqrt(dx * dx + dy * dy) / maxDist; // 0(중심) ~ 1(모서리)
  const falloff = Math.pow(Math.min(1, Math.max(0, dist)), 2.2);
  return 1 - falloff * vignetteStrength * 0.7; // 최대치(100%, 정중앙 대비 모서리)에서 약 70% 감광
}

/**
 * ImageData에 필터를 적용한다. intensity는 0~100.
 * 원본과 완전히 필터를 적용한 결과를 intensity 비율로 선형 블렌딩한다.
 *
 * options.grainPct (0~100, 기본 100): 필터 프리셋이 원래 쓰던 그레인 양에 곱해지는 비율.
 *   100이면 프리셋 원래 그레인과 동일, 0이면 그레인 없음.
 * options.vignettePct (0~100, 기본 0): 모서리 비네팅 강도. 0이면 비네팅 없음(기존 결과와 동일).
 */
function applyFilter(srcImageData, filterKey, intensityPct, options) {
  const params = FILTERS[filterKey];
  if (!params) throw new Error("Unknown filter: " + filterKey);
  const opts = options || {};
  const intensity = clamp255(intensityPct) / 100; // 0~1 (0~100 범위 재사용해 clamp)
  const grainPct = opts.grainPct == null ? 100 : Math.min(100, Math.max(0, opts.grainPct));
  const vignettePct = opts.vignettePct == null ? 0 : Math.min(100, Math.max(0, opts.vignettePct));
  const { width, height, data } = srcImageData;
  const out = new Uint8ClampedArray(data.length);

  const grainAmount = params.grain.amount * (grainPct / 100);
  const grain = generateGrain(width, height, grainAmount, params.grain.scale);

  const vignetteEnabled = vignettePct > 0;
  const vignetteStrength = vignettePct / 100;
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const maxDist = Math.sqrt(cx * cx + cy * cy) || 1;

  for (let p = 0, i = 0; i < data.length; i += 4, p++) {
    const or_ = data[i], og = data[i + 1], ob = data[i + 2], oa = data[i + 3];

    let r = or_ + params.wb.r;
    let g = og + params.wb.g;
    let b = ob + params.wb.b;

    // 채도 조정 (휘도 기준 보간)
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r = lum + (r - lum) * params.saturation;
    g = lum + (g - lum) * params.saturation;
    b = lum + (b - lum) * params.saturation;

    // 콘트라스트 (128 중심 선형 스케일)
    r = (r - 128) * params.contrast + 128;
    g = (g - 128) * params.contrast + 128;
    b = (b - 128) * params.contrast + 128;

    // 노출 리프트 (하이라이트일수록 더 크게 - 스튜디오 플래시 전용)
    if (params.exposureLift) {
      r += params.exposureLift * (r / 255);
      g += params.exposureLift * (g / 255);
      b += params.exposureLift * (b / 255);
    }

    // 하이라이트 롤오프
    r = rolloff(r, params.rolloff.threshold, params.rolloff.ratio);
    g = rolloff(g, params.rolloff.threshold, params.rolloff.ratio);
    b = rolloff(b, params.rolloff.threshold, params.rolloff.ratio);

    // 필름 그레인 (미드톤에서 가장 잘 보이고, 완전 암부/명부에서는 약해지도록 가중치)
    const origLum = 0.299 * or_ + 0.587 * og + 0.114 * ob;
    const w = Math.max(0, 1 - Math.pow((origLum - 127.5) / 127.5, 2));
    const gval = grain[p] * w;
    r += gval;
    g += gval;
    b += gval;

    // 비네팅 (모서리로 갈수록 어둡게, 곱셈 방식)
    if (vignetteEnabled) {
      const x = p % width;
      const y = (p / width) | 0;
      const vf = vignetteFactor(x, y, cx, cy, maxDist, vignetteStrength);
      r *= vf;
      g *= vf;
      b *= vf;
    }

    r = clamp255(r);
    g = clamp255(g);
    b = clamp255(b);

    // 강도(intensity) 만큼 원본과 블렌딩
    out[i] = or_ * (1 - intensity) + r * intensity;
    out[i + 1] = og * (1 - intensity) + g * intensity;
    out[i + 2] = ob * (1 - intensity) + b * intensity;
    out[i + 3] = oa;
  }

  return new ImageData(out, width, height);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { FILTERS, DEFAULT_FILTER, applyFilter };
}
