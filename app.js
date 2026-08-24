/**
 * app.js — UI 로직 (업로드, 필터 선택, 강도 조절, before/after 비교, 다운로드)
 */

const MAX_DIMENSION = 2400; // 긴 변 기준 최대 처리 해상도 (다운로드/최종 결과용)
const PREVIEW_MAX_DIMENSION = 800; // 슬라이더 드래그 중 빠른 미리보기용 저해상도

// 터치 기기(모바일)는 저사양인 경우가 많고 손가락으로 슬라이더를 빠르게 움직이는 동안
// 계속 이벤트가 들어오므로, "손을 뗀 뒤"에 원본 해상도로 한 번 더 정확하게 렌더링하는
// 타이밍을 데스크톱보다 넉넉하게 준다.
const isTouchDevice = "ontouchstart" in window || (navigator.maxTouchPoints || 0) > 0;
const FINAL_RENDER_DELAY_MS = isTouchDevice ? 180 : 90;

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const editor = document.getElementById("editor");
const canvasBefore = document.getElementById("canvasBefore");
const canvasAfter = document.getElementById("canvasAfter");
const compareContainer = document.getElementById("compareContainer");
const dividerLine = document.getElementById("dividerLine");
const dividerHandle = document.getElementById("dividerHandle");
const filterButtons = document.querySelectorAll(".filter-btn");
const intensitySlider = document.getElementById("intensitySlider");
const intensityValue = document.getElementById("intensityValue");
const advancedToggle = document.getElementById("advancedToggle");
const advancedPanel = document.getElementById("advancedPanel");
const grainSlider = document.getElementById("grainSlider");
const grainValue = document.getElementById("grainValue");
const vignetteSlider = document.getElementById("vignetteSlider");
const vignetteValue = document.getElementById("vignetteValue");
const autoRecommendBtn = document.getElementById("autoRecommendBtn");
const downloadBtn = document.getElementById("downloadBtn");
const resetBtn = document.getElementById("resetBtn");
const statusText = document.getElementById("statusText");

const ctxBefore = canvasBefore.getContext("2d");
const ctxAfter = canvasAfter.getContext("2d");

// 세부 조정(그레인/비네팅) 기본값. 그레인 100%는 "필터 프리셋 원래 그레인 그대로"를 뜻하고,
// 비네팅 0%는 "비네팅 없음(기존 결과와 동일)"을 뜻한다. 필터를 바꾸거나 새 사진을 올리면 이 값으로 리셋된다.
const DEFAULT_GRAIN_PCT = 100;
const DEFAULT_VIGNETTE_PCT = 0;

let originalImageData = null; // 작업 해상도(최대 2400px)의 원본 픽셀 데이터 — 최종/정확한 렌더링용
let previewImageData = null; // 축소 해상도(최대 800px)의 원본 픽셀 데이터 — 드래그 중 빠른 렌더링용
let cachedPhotoStats = null; // 현재 업로드된 사진의 analyzePhoto() 결과 (같은 사진이면 재계산 안 함)
let currentFilter = DEFAULT_FILTER;
let currentIntensity = 100;
let currentGrainPct = DEFAULT_GRAIN_PCT;
let currentVignettePct = DEFAULT_VIGNETTE_PCT;
let renderTimer = null;
let previewRafPending = false; // 프리뷰 렌더링용 rAF가 이미 예약돼 있으면 중복 예약하지 않기 위한 플래그

// 프리뷰 해상도로 필터 결과를 그린 뒤 canvasAfter 크기로 확대해서 보여주기 위한 오프스크린 캔버스.
// DOM에 붙이지 않고 메모리상에서만 사용한다.
const previewSrcCanvas = document.createElement("canvas");
const previewSrcCtx = previewSrcCanvas.getContext("2d");
const previewOutCanvas = document.createElement("canvas");
const previewOutCtx = previewOutCanvas.getContext("2d");

function resetAdvancedSettings() {
  currentGrainPct = DEFAULT_GRAIN_PCT;
  currentVignettePct = DEFAULT_VIGNETTE_PCT;
  grainSlider.value = String(DEFAULT_GRAIN_PCT);
  grainValue.textContent = DEFAULT_GRAIN_PCT + "%";
  vignetteSlider.value = String(DEFAULT_VIGNETTE_PCT);
  vignetteValue.textContent = DEFAULT_VIGNETTE_PCT + "%";
}

// ---------- 업로드 (드래그앤드롭 + 파일선택) ----------

dropzone.addEventListener("click", () => fileInput.click());

dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.classList.add("dragover");
});

dropzone.addEventListener("dragleave", () => {
  dropzone.classList.remove("dragover");
});

dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("dragover");
  const file = e.dataTransfer.files[0];
  if (file) loadFile(file);
});

fileInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) loadFile(file);
});

function loadFile(file) {
  if (!file.type.startsWith("image/")) {
    statusText.textContent = "이미지 파일만 업로드할 수 있어요.";
    return;
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    setupCanvases(img);
    URL.revokeObjectURL(url);
  };
  img.src = url;
}

function setupCanvases(img) {
  let { width, height } = img;
  const longSide = Math.max(width, height);
  if (longSide > MAX_DIMENSION) {
    const ratio = MAX_DIMENSION / longSide;
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  canvasBefore.width = width;
  canvasBefore.height = height;
  canvasAfter.width = width;
  canvasAfter.height = height;

  ctxBefore.drawImage(img, 0, 0, width, height);
  originalImageData = ctxBefore.getImageData(0, 0, width, height);
  cachedPhotoStats = analyzePhoto(originalImageData); // 새 사진의 통계는 업로드 시 한 번만 계산해서 캐싱

  // 드래그 중 빠른 미리보기용 축소 해상도 버퍼도 함께 준비 (원본 img에서 직접 축소해서 그림)
  let pw = width, ph = height;
  const previewLongSide = Math.max(width, height);
  if (previewLongSide > PREVIEW_MAX_DIMENSION) {
    const pr = PREVIEW_MAX_DIMENSION / previewLongSide;
    pw = Math.round(width * pr);
    ph = Math.round(height * pr);
  }
  previewSrcCanvas.width = pw;
  previewSrcCanvas.height = ph;
  previewSrcCtx.drawImage(img, 0, 0, pw, ph);
  previewImageData = previewSrcCtx.getImageData(0, 0, pw, ph);
  previewOutCanvas.width = pw;
  previewOutCanvas.height = ph;

  dropzone.classList.add("hidden");
  editor.classList.remove("hidden");

  resetAdvancedSettings(); // 새 사진을 올리면 세부 조정도 기본값으로
  resetDivider();
  renderFull();
}

// ---------- 필터 선택 ----------

filterButtons.forEach((btn) => {
  if (btn.dataset.filter === DEFAULT_FILTER) btn.classList.add("active");
  btn.addEventListener("click", () => {
    filterButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentFilter = btn.dataset.filter;
    resetAdvancedSettings(); // 필터를 바꾸면 세부 조정도 기본값으로 리셋
    renderFull();
  });
});

// ---------- 강도 슬라이더 ----------

intensitySlider.addEventListener("input", () => {
  currentIntensity = Number(intensitySlider.value);
  intensityValue.textContent = currentIntensity + "%";
  scheduleRender();
});

// ---------- 세부 조정 (그레인 / 비네팅) ----------

advancedToggle.addEventListener("click", () => {
  const willOpen = advancedPanel.classList.contains("hidden");
  advancedPanel.classList.toggle("hidden", !willOpen);
  advancedToggle.classList.toggle("open", willOpen);
  advancedToggle.setAttribute("aria-expanded", String(willOpen));
});

grainSlider.addEventListener("input", () => {
  currentGrainPct = Number(grainSlider.value);
  grainValue.textContent = currentGrainPct + "%";
  scheduleRender();
});

vignetteSlider.addEventListener("input", () => {
  currentVignettePct = Number(vignetteSlider.value);
  vignetteValue.textContent = currentVignettePct + "%";
  scheduleRender();
});

// ---------- 자동 추천 (사진 분석 기반) ----------

autoRecommendBtn.addEventListener("click", () => {
  if (!cachedPhotoStats) return; // 사진이 아직 로드되지 않은 상태

  const rec = recommendSettings(cachedPhotoStats, currentFilter);

  currentIntensity = rec.intensity;
  currentGrainPct = rec.grainPct;
  currentVignettePct = rec.vignettePct;

  intensitySlider.value = String(currentIntensity);
  intensityValue.textContent = currentIntensity + "%";
  grainSlider.value = String(currentGrainPct);
  grainValue.textContent = currentGrainPct + "%";
  vignetteSlider.value = String(currentVignettePct);
  vignetteValue.textContent = currentVignettePct + "%";

  // 추천값이 세부 조정 슬라이더에도 반영됐다는 걸 바로 보여주기 위해 패널을 펼친다
  if (advancedPanel.classList.contains("hidden")) {
    advancedPanel.classList.remove("hidden");
    advancedToggle.classList.add("open");
    advancedToggle.setAttribute("aria-expanded", "true");
  }

  renderFull();
});

/**
 * 슬라이더를 드래그하는 동안 호출된다. 두 단계로 렌더링한다:
 *  1) 즉시: 축소 해상도(previewImageData)로 빠르게 그려서 손가락/마우스를 움직이는 동안
 *     버벅임 없이 반응하게 한다 (rAF 1개로 코얼레싱해서 중복 예약 방지).
 *  2) 마지막 입력 후 FINAL_RENDER_DELAY_MS만큼 조작이 없으면(=드래그가 끝났다고 판단),
 *     원본 해상도로 한 번 더 정확하게 다시 그려서 최종 품질을 맞춘다.
 */
function scheduleRender() {
  if (!previewRafPending) {
    previewRafPending = true;
    requestAnimationFrame(() => {
      previewRafPending = false;
      renderPreview();
    });
  }
  clearTimeout(renderTimer);
  renderTimer = setTimeout(renderFull, FINAL_RENDER_DELAY_MS);
}

// 드래그 중 빠른 저해상도 렌더링. previewImageData를 필터링해서 previewOutCanvas에 그린 뒤
// canvasAfter 크기에 맞게 확대해서 보여준다 (드래그 중이라 살짝 흐려 보이는 건 의도된 트레이드오프).
function renderPreview() {
  if (!originalImageData || !previewImageData) return;
  const result = applyFilter(previewImageData, currentFilter, currentIntensity, {
    grainPct: currentGrainPct,
    vignettePct: currentVignettePct,
  });
  previewOutCtx.putImageData(result, 0, 0);
  ctxAfter.drawImage(
    previewOutCanvas,
    0, 0, previewOutCanvas.width, previewOutCanvas.height,
    0, 0, canvasAfter.width, canvasAfter.height
  );
}

// 원본(최대 2400px) 해상도로 정확하게 렌더링. 필터/사진 변경 등 단발성 동작과,
// 드래그가 끝난 뒤 마지막 한 번의 정밀 렌더링에 쓰인다.
function renderFull() {
  if (!originalImageData) return;
  statusText.textContent = "처리 중...";
  // 다음 프레임에 실행해서 슬라이더 UI가 먼저 반영되게 함
  requestAnimationFrame(() => {
    const result = applyFilter(originalImageData, currentFilter, currentIntensity, {
      grainPct: currentGrainPct,
      vignettePct: currentVignettePct,
    });
    ctxAfter.putImageData(result, 0, 0);
    statusText.textContent = "";
  });
}

// ---------- Before/After 비교 슬라이더(디바이더) ----------

let dragging = false;

function setDivider(pct) {
  const clamped = Math.min(100, Math.max(0, pct));
  canvasAfter.style.clipPath = `inset(0 0 0 ${clamped}%)`;
  dividerLine.style.left = clamped + "%";
  dividerHandle.style.left = clamped + "%";
}

function resetDivider() {
  setDivider(50);
}

function pointerToPercent(clientX) {
  const rect = compareContainer.getBoundingClientRect();
  return ((clientX - rect.left) / rect.width) * 100;
}

function startDrag(e) {
  dragging = true;
  moveDrag(e);
}
function moveDrag(e) {
  if (!dragging) return;
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  setDivider(pointerToPercent(clientX));
}
function endDrag() {
  dragging = false;
}

dividerHandle.addEventListener("mousedown", startDrag);
compareContainer.addEventListener("mousedown", startDrag);
window.addEventListener("mousemove", moveDrag);
window.addEventListener("mouseup", endDrag);

dividerHandle.addEventListener("touchstart", startDrag, { passive: true });
compareContainer.addEventListener("touchstart", startDrag, { passive: true });
window.addEventListener("touchmove", moveDrag, { passive: true });
window.addEventListener("touchend", endDrag);

// ---------- 다운로드 / 초기화 ----------

/**
 * 결과 이미지를 저장한다.
 * 1순위: Web Share API로 OS 공유시트를 띄운다. 모바일(iOS/Android)에서
 * 공유시트의 "이미지 저장"을 선택하면 파일함이 아닌 사진첩(갤러리)에 바로 저장된다.
 * 2순위(Web Share 미지원 브라우저, 주로 데스크톱): 기존 <a download> 방식으로 저장한다.
 */
async function saveResultImage(blob, filename) {
  if (navigator.share && navigator.canShare) {
    const file = new File([blob], filename, { type: "image/jpeg" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: "필터 실험실 결과",
          text: "필터를 적용한 사진이에요.",
        });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
        console.warn("navigator.share 실패:", err && err.name, err && err.message);
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

downloadBtn.addEventListener("click", () => {
  canvasAfter.toBlob((blob) => {
    if (!blob) return;
    saveResultImage(blob, `filtered_${currentFilter}.jpg`);
  }, "image/jpeg", 0.95);
});

resetBtn.addEventListener("click", () => {
  originalImageData = null;
  previewImageData = null;
  cachedPhotoStats = null;
  fileInput.value = "";
  editor.classList.add("hidden");
  dropzone.classList.remove("hidden");
  statusText.textContent = "";
});
