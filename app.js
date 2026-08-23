/**
 * app.js — UI 로직 (업로드, 필터 선택, 강도 조절, before/after 비교, 다운로드)
 */

const MAX_DIMENSION = 2400; // 긴 변 기준 최대 처리 해상도 (성능 확보용)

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
const downloadBtn = document.getElementById("downloadBtn");
const resetBtn = document.getElementById("resetBtn");
const statusText = document.getElementById("statusText");

const ctxBefore = canvasBefore.getContext("2d");
const ctxAfter = canvasAfter.getContext("2d");

// 세부 조정(그레인/비네팅) 기본값. 그레인 100%는 "필터 프리셋 원래 그레인 그대로"를 뜻하고,
// 비네팅 0%는 "비네팅 없음(기존 결과와 동일)"을 뜻한다. 필터를 바꾸거나 새 사진을 올리면 이 값으로 리셋된다.
const DEFAULT_GRAIN_PCT = 100;
const DEFAULT_VIGNETTE_PCT = 0;

let originalImageData = null; // 작업 해상도의 원본 픽셀 데이터
let currentFilter = DEFAULT_FILTER;
let currentIntensity = 100;
let currentGrainPct = DEFAULT_GRAIN_PCT;
let currentVignettePct = DEFAULT_VIGNETTE_PCT;
let renderTimer = null;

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

  dropzone.classList.add("hidden");
  editor.classList.remove("hidden");

  resetAdvancedSettings(); // 새 사진을 올리면 세부 조정도 기본값으로
  resetDivider();
  render();
}

// ---------- 필터 선택 ----------

filterButtons.forEach((btn) => {
  if (btn.dataset.filter === DEFAULT_FILTER) btn.classList.add("active");
  btn.addEventListener("click", () => {
    filterButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentFilter = btn.dataset.filter;
    resetAdvancedSettings(); // 필터를 바꾸면 세부 조정도 기본값으로 리셋
    render();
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

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 30);
}

function render() {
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

downloadBtn.addEventListener("click", () => {
  canvasAfter.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `filtered_${currentFilter}.jpg`;
    a.click();
    URL.revokeObjectURL(url);
  }, "image/jpeg", 0.95);
});

resetBtn.addEventListener("click", () => {
  originalImageData = null;
  fileInput.value = "";
  editor.classList.add("hidden");
  dropzone.classList.remove("hidden");
  statusText.textContent = "";
});
