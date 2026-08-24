/**
 * filters.js
 * 필름/레트로 감성 필터 6종의 색보정 + 그레인 로직.
 * Canvas 2D ImageData를 직접 다뤄서 픽셀 단위로 처리한다.
 * (Node/Python 검증 스크립트에서도 동일한 파라미터/공식을 그대로 옮겨 사용한다.)
 *
 * toneDirection: "warm" | "cool" | "neutral"
 *   recommendSettings()가 사진 원본의 색편향(colorBias)과 이 필터의 톤 방향을 비교해서
 *   반대 방향이면 강도를 낮추는 데 쓴다. "neutral"(흑백 등 색상 자체가 없는 필터)이면
 *   이 판단 자체를 건너뛴다. 필터명을 하드코딩해 분기하지 않고 이 필드 하나로 판단한다.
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
    grain: { amount: 9, scale: 1 },   // 미세 그레인 (밝은 배경 위주 사진에서도 체감되도록 상향)
    toneDirection: "cool",
  },
  "kodak-gold200": {
    label: "코닥 골드200",
    description: "노랑-주황 웜톤 컬러캐스트, 중간 굵기 그레인",
    wb: { r: 16, g: 6, b: -16 },      // 웜톤 (레드/그린 올리고 블루 낮춤)
    saturation: 0.9,
    contrast: 1.06,
    exposureLift: 0,
    rolloff: { threshold: 200, ratio: 1.3 },
    grain: { amount: 14, scale: 1.8 }, // 중간 굵기 그레인 (상향)
    toneDirection: "warm",
  },
  "fuji-superia400": {
    label: "후지 수페리아400",
    description: "청록-블루 컬러캐스트, 고콘트라스트, 미세 그레인 (기본값)",
    wb: { r: -12, g: -2, b: 16 },     // 쿨톤 (청록-블루)
    saturation: 1.08,
    contrast: 1.2,                    // 고콘트라스트
    exposureLift: 0,
    rolloff: { threshold: 210, ratio: 1.15 },
    grain: { amount: 8, scale: 1 },   // 미세 그레인 (상향)
    toneDirection: "cool",
  },
  "kodak-portra400": {
    label: "코닥 포트라400",
    description: "미세 입자, 정확한 피부톤, 부드러운 웜톤 (인물 사진용)",
    wb: { r: 8, g: 3, b: -6 },        // 골드200 대비 절반 정도로 절제된 웜톤
    saturation: 0.85,                 // 차분하고 자연스러운 채도
    contrast: 0.95,                   // 소프트한 대비
    exposureLift: 0,
    rolloff: { threshold: 205, ratio: 1.6 }, // 하이라이트 계조 보존 (포트라의 특장점)
    grain: { amount: 6, scale: 1 },   // 6종 중 가장 미세한 그레인
    toneDirection: "warm",
  },
  "fuji-c200": {
    label: "후지 C200",
    description: "저채도 데일리 톤, 쿨~그린 틴트, 가벼운 일상 사진용",
    wb: { r: -6, g: 2, b: 8 },        // 수페리아400보다 약한 쿨톤
    saturation: 0.88,                 // 수페리아400과 반대로 채도를 낮춤
    contrast: 0.92,                   // 저콘트라스트 데일리 느낌
    exposureLift: 0,
    rolloff: { threshold: 195, ratio: 1.4 },
    grain: { amount: 10, scale: 1.4 }, // 예산형 필름다운 다소 뚜렷한 그레인
    toneDirection: "cool",
  },
  "bw-classic": {
    label: "흑백 클래식",
    description: "완전 흑백, 뚜렷한 대비, 클래식 필름 그레인",
    wb: { r: 0, g: 0, b: 0 },
    saturation: 0,                    // 휘도 기준 보간 공식이라 0을 주면 완전 흑백이 됨
    contrast: 1.15,                   // 클래식 흑백 필름 특유의 펀치感
    exposureLift: 0,
    rolloff: { threshold: 190, ratio: 1.5 },
    grain: { amount: 16, scale: 1.3 }, // 6종 중 가장 눈에 띄는 그레인
    toneDirection: "neutral",         // 색상 자체가 없으므로 색편향 로직 대상에서 제외
  },
};

const DEFAULT_FILTER = "fuji-superia400";

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * 원본 픽셀의 휘도(origLum, 0~255)에 따라 그레인을 얼마나 반영할지 가중치(0~1)를 계산한다.
 *
 * 어두운 영역(t <= 0)은 기존과 동일하게 완전히 죽을 수 있게 둔다 (암부 노이즈 방지 의도 유지).
 * 밝은 영역(t > 0)은 기존에 대칭 포물선(1 - t^2)이라 순백색에 가까울수록 그레인이 거의 0에
 * 수렴했는데, 이 앱의 핵심 타겟인 밝은 배경 인물사진에서 그레인이 안 느껴지는 원인이었다.
 * 그래서 밝은 영역에는 최소 하한(HIGHLIGHT_FLOOR)을 둬서 완전히 죽지 않게 한다.
 */
const HIGHLIGHT_GRAIN_FLOOR = 0.22;
function grainWeight(origLum) {
  const t = (origLum - 127.5) / 127.5; // -1(검정) ~ 0(중간톤) ~ 1(흰색)
  if (t <= 0) {
    return Math.max(0, 1 - t * t);
  }
  return Math.max(HIGHLIGHT_GRAIN_FLOOR, 1 - t * t * (1 - HIGHLIGHT_GRAIN_FLOOR));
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
 * generateGrain() 결과 캐시 (슬롯 1개).
 * 슬라이더를 드래그하는 동안 사진/필터/그레인양이 그대로인데 강도나 비네팅만 바뀌는 경우가
 * 대부분이라, 매 applyFilter 호출마다 노이즈 배열을 새로 만들 필요가 없다. 게다가 기존 방식은
 * 매번 새 랜덤 노이즈를 생성해서 강도만 조절해도 그레인 패턴이 미세하게 계속 바뀌어 보이는
 * 부작용도 있었는데, 캐싱하면 이 깜빡임도 같이 없어진다.
 * (해상도(width x height)가 바뀌면 - 예: 프리뷰 해상도 <-> 원본 해상도 전환 - 자동으로 재생성된다.)
 */
let grainCache = { key: null, data: null };
function getCachedGrain(width, height, filterKey, amount, scale, grainPct) {
  const key = width + "x" + height + ":" + filterKey + ":" + grainPct;
  if (grainCache.key === key) return grainCache.data;
  const data = generateGrain(width, height, amount, scale);
  grainCache = { key, data };
  return data;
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
 * (x, y) 픽셀의 중심 대비 거리 기반 falloff(0~1, 모서리로 갈수록 1에 가까워짐)를 계산한다.
 * vignetteStrength와 무관한 순수 기하 계산이라 사진 해상도가 같으면 슬라이더 값이 바뀌어도
 * 매번 다시 계산할 필요가 없다 (getCachedVignetteFalloffMap()에서 해상도별로 1회만 계산).
 */
function vignetteFalloffAt(x, y, cx, cy, maxDist) {
  const dx = x - cx;
  const dy = y - cy;
  const dist = Math.sqrt(dx * dx + dy * dy) / maxDist; // 0(중심) ~ 1(모서리)
  return Math.pow(Math.min(1, Math.max(0, dist)), 1.8);
}

/**
 * 사진 중심에서 멀어질수록(모서리로 갈수록) 어두워지는 배율(0~1)을 계산한다.
 * vignettePct가 0이면 항상 1(효과 없음)을 반환한다.
 *
 * falloff 지수를 낮추고(2.2 → 1.8) 최대 감광 계수를 올려서(0.7 → 0.8),
 * 슬라이더를 중간(50%) 정도만 올려도 모서리뿐 아니라 화면 중간 영역에서도
 * 눈에 띄게 어두워지도록 조정했다.
 */
function vignetteFactor(x, y, cx, cy, maxDist, vignetteStrength) {
  const falloff = vignetteFalloffAt(x, y, cx, cy, maxDist);
  return 1 - falloff * vignetteStrength * 0.8; // 최대치(100%, 정중앙 대비 모서리)에서 약 80% 감광
}

/**
 * 픽셀별 vignetteFalloffAt() 결과를 해상도(width x height) 기준으로 1회 계산해 캐싱한 맵.
 * Math.sqrt/Math.pow는 픽셀당 연산 비용이 커서, 강도/그레인 슬라이더만 바뀌고 비네팅 값이나
 * 해상도가 그대로인 경우에도 매번 다시 계산하던 게 실측 기준 전체 처리시간의 20~25%를
 * 차지했다. 슬롯 1개짜리 캐시라 프리뷰 해상도<->원본 해상도를 오갈 때는 재계산되지만,
 * 같은 해상도로 연속 렌더링하는 동안(=슬라이더 드래그 중)에는 재사용된다.
 */
let vignetteFalloffCache = { key: null, data: null };
function getCachedVignetteFalloffMap(width, height, cx, cy, maxDist) {
  const key = width + "x" + height;
  if (vignetteFalloffCache.key === key) return vignetteFalloffCache.data;
  const data = new Float32Array(width * height);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      data[p] = vignetteFalloffAt(x, y, cx, cy, maxDist);
    }
  }
  vignetteFalloffCache = { key, data };
  return data;
}

/**
 * ImageData에 필터를 적용한다. intensity는 0~100.
 * 원본과 완전히 필터를 적용한 결과를 intensity 비율로 선형 블렌딩한다.
 *
 * options.grainPct (0~150, 기본 100): 필터 프리셋이 원래 쓰던 그레인 양에 곱해지는 비율.
 *   100이면 프리셋 원래 그레인과 동일, 0이면 그레인 없음. 100을 넘기면 프리셋 기본보다
 *   더 강한 그레인을 줄 수 있다(자동 추천이 밝은 사진에 대해 이 범위를 사용한다).
 * options.vignettePct (0~100, 기본 0): 모서리 비네팅 강도. 0이면 비네팅 없음(기존 결과와 동일).
 */
function applyFilter(srcImageData, filterKey, intensityPct, options) {
  const params = FILTERS[filterKey];
  if (!params) throw new Error("Unknown filter: " + filterKey);
  const opts = options || {};
  const intensity = clamp255(intensityPct) / 100; // 0~1 (0~100 범위 재사용해 clamp)
  const grainPct = opts.grainPct == null ? 100 : Math.min(150, Math.max(0, opts.grainPct));
  const vignettePct = opts.vignettePct == null ? 0 : Math.min(100, Math.max(0, opts.vignettePct));
  const { width, height, data } = srcImageData;
  const out = new Uint8ClampedArray(data.length);

  const grainAmount = params.grain.amount * (grainPct / 100);
  const grain = getCachedGrain(width, height, filterKey, grainAmount, params.grain.scale, grainPct);

  const vignetteEnabled = vignettePct > 0;
  const vignetteStrength = vignettePct / 100;
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const maxDist = Math.sqrt(cx * cx + cy * cy) || 1;
  const vignetteFalloffMap = vignetteEnabled
    ? getCachedVignetteFalloffMap(width, height, cx, cy, maxDist)
    : null;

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

    // 필름 그레인 (미드톤~하이라이트에서 잘 보이고, 암부에서는 노이즈 방지를 위해 약해지도록 가중치)
    const origLum = 0.299 * or_ + 0.587 * og + 0.114 * ob;
    const w = grainWeight(origLum);
    const gval = grain[p] * w;
    r += gval;
    g += gval;
    b += gval;

    // 비네팅 (모서리로 갈수록 어둡게, 곱셈 방식)
    // falloff는 해상도 기준으로 미리 계산해둔 캐시에서 읽고, 강도(vignetteStrength)만 곱해서
    // 매 픽셀마다 Math.sqrt/Math.pow를 다시 하지 않게 한다.
    if (vignetteEnabled) {
      const vf = 1 - vignetteFalloffMap[p] * vignetteStrength * 0.8;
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

/**
 * 업로드된 사진의 픽셀 통계를 계산한다. 외부 데이터/API 없이 순수하게
 * 그 사진의 픽셀 값만 훑어서 계산하며, 필터 적용 전 원본 ImageData에 대해 호출한다.
 *
 * 반환값:
 *  - meanLuminance: 전체 픽셀 휘도 평균 (0~255)
 *  - brightRatio: 휘도 235 이상인 픽셀의 비율 (0~1) — 흰 배경 스튜디오 사진 감지용
 *  - contrastStdDev: 휘도의 표준편차 — 명암 대비 폭
 *  - colorBias: R 평균 - B 평균. 양수면 원본이 이미 웜톤, 음수면 이미 쿨톤 쪽으로 치우침
 */
function analyzePhoto(imageData) {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  if (totalPixels === 0) {
    return { meanLuminance: 128, brightRatio: 0, contrastStdDev: 0, colorBias: 0 };
  }
  // 큰 사진은 전체 픽셀을 다 훑지 않고 일정 간격으로 샘플링해서 계산 비용을 줄인다.
  const step = totalPixels > 500000 ? 4 : 1;

  let sumLum = 0;
  let sumLumSq = 0;
  let sumR = 0;
  let sumB = 0;
  let brightCount = 0;
  let sampleCount = 0;

  const stride = 4 * step;
  for (let i = 0; i < data.length; i += stride) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    sumLum += lum;
    sumLumSq += lum * lum;
    sumR += r;
    sumB += b;
    if (lum >= 235) brightCount++;
    sampleCount++;
  }

  const meanLuminance = sumLum / sampleCount;
  const meanR = sumR / sampleCount;
  const meanB = sumB / sampleCount;
  const brightRatio = brightCount / sampleCount;
  // 분산 = E[X^2] - E[X]^2 (한 번의 순회로 표준편차까지 계산)
  const variance = Math.max(0, sumLumSq / sampleCount - meanLuminance * meanLuminance);
  const contrastStdDev = Math.sqrt(variance);

  return {
    meanLuminance,
    brightRatio,
    contrastStdDev,
    colorBias: meanR - meanB,
  };
}

/**
 * analyzePhoto()가 계산한 통계와 선택된 필터를 바탕으로
 * 강도/그레인/비네팅 슬라이더의 추천 시작값을 계산한다.
 * 규칙은 전부 이 사진 자체의 픽셀 통계에서만 유도되며 외부 기준값은 쓰지 않는다.
 */
function recommendSettings(stats, filterKey) {
  const params = FILTERS[filterKey] || FILTERS[DEFAULT_FILTER];

  let intensity = 100;
  let grainPct = 100;
  let vignettePct = 0;

  // 1) 밝은 영역이 많은 사진일수록 그레인을 더 준다.
  //    (작업1 튜닝 이후에도 밝은 영역은 그레인이 상대적으로 약하게 나오므로 보정)
  //    brightRatio(휘도 235 이상)는 완전히 흰 배경일 때만 잡히므로, 밝은 회색 스튜디오
  //    배경(예: 휘도 180~230대)처럼 화면 전체가 밝은 사진도 놓치지 않도록
  //    meanLuminance 조건을 함께 본다.
  if (stats.brightRatio >= 0.45 || stats.meanLuminance >= 195) {
    grainPct = 140;
  } else if (stats.brightRatio >= 0.25 || stats.meanLuminance >= 170) {
    grainPct = 120;
  }

  // 2) 이미 명암 대비가 강한 사진은 강도를 낮춰서 대비가 과하게 겹치지 않게 한다.
  if (stats.contrastStdDev >= 70) {
    intensity = 78;
  } else if (stats.contrastStdDev >= 55) {
    intensity = 88;
  }

  // 3) 전체적으로 밝고 화사한 사진은 비네팅을 중간 정도 줘서 입체감을 보탠다.
  if (stats.meanLuminance >= 190 && stats.brightRatio >= 0.3) {
    vignettePct = 38;
  } else if (stats.meanLuminance >= 165) {
    vignettePct = 25;
  }

  // 4) 원본 색 편향이 필터가 의도한 방향과 반대면(예: 이미 아주 웜톤인 사진에
  //    쿨톤 필터를 강하게 걸면 색이 탁해질 수 있음) 강도를 살짝 낮춰 안전하게 잡는다.
  //    필터명을 하드코딩해서 분기하지 않고 FILTERS[filterKey].toneDirection 필드로 판단한다.
  //    toneDirection이 "neutral"인 필터(흑백 등 색상 자체가 없는 필터)는 이 로직 전체를 건너뛴다.
  const toneSign = params.toneDirection === "warm" ? 1 : params.toneDirection === "cool" ? -1 : 0;
  if (toneSign !== 0 && Math.abs(stats.colorBias) >= 12) {
    const sameDirection = toneSign === Math.sign(stats.colorBias);
    if (!sameDirection) {
      intensity = Math.max(60, intensity - 15);
    }
  }

  return {
    intensity: Math.round(intensity),
    grainPct: Math.round(grainPct),
    vignettePct: Math.round(vignettePct),
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    FILTERS,
    DEFAULT_FILTER,
    applyFilter,
    analyzePhoto,
    recommendSettings,
    grainWeight,
    vignetteFactor,
    vignetteFalloffAt,
    generateGrain,
  };
}
