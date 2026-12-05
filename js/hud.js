import {
  GAME_CONFIG, STATE, LOGICAL_HEIGHT, SEGMENT_LENGTH, BASE_MAX_KMH,
  MAX_SPEED, MAX_REVERSE_SPEED, COLLISION_TIME_PENALTY, MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil, formatRaceTime } from './utils.js';
import {
  state, findSegment, getPlayerWorldZ, getCurrentMaxAllowedKmh,
  isOncomingBonusActive, getActiveRenderProfile
} from './state.js';
import { getLang, t } from './i18n.js';

const UI_FONT = "'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif";
const SHARP_CURVE_THRESHOLD = 5.4;
const SPEEDO_SEGMENTS = 22;
const MAX_CHROME_GRADIENTS = 32;
const SNAP_IMM_COUNT = 19;
const SNAP_TOTAL_COUNT = 31;

const CHROME_THEMES = Object.freeze({
  gold:    Object.freeze([[0.00, '#ffffff'], [0.38, '#fff3b0'], [0.72, '#ffbe0b'], [1.00, '#ff7b00']]),
  cyan:    Object.freeze([[0.00, '#ffffff'], [0.42, '#90f8ff'], [0.78, '#00f0ff'], [1.00, '#0096c7']]),
  green:   Object.freeze([[0.00, '#ffffff'], [0.42, '#b8ff9e'], [0.78, '#39ff14'], [1.00, '#1b8a08']]),
  reverse: Object.freeze([[0.00, '#ffffff'], [0.55, '#e2e8f0'], [1.00, '#94a3b8']]),
  chrome:  Object.freeze([[0.00, '#ffffff'], [0.45, '#e0faff'], [0.54, '#ff7ab8'], [1.00, '#ffe066']])
});

const CHECK_ENGINE_CONTOUR = Object.freeze([
  -7.8, -3.0, -5.8, -4.0, 3.6, -4.0, 5.2, -2.0, 7.4, -2.0, 7.4, -0.4,
   9.2, -0.4,  9.2, -2.4, 11.0, -2.4, 11.0, 5.2, 9.2, 5.2, 9.2, 3.2,
   7.4,  3.2,  7.4,  5.2, -2.8,  5.2, -5.2, 3.2, -7.8, 3.2
]);
const CHECK_ENGINE_TICKS = Object.freeze([
  -4.6, -6.2, 2.4, -6.2, -1.1, -6.2, -1.1, -4.0, -10.6, -2.6, -10.6, 3.8, -10.6, 0.6, -7.8, 0.6
]);

const reducedMotionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

let hudOverlayCanvas = null, hudOverlayCtx = null, hudCanvasVisible = true;
let hudLayerPhysW = 0, hudLayerPhysH = 0, hudLayerForceDirty = true;
let lastHudRedrawMs = -10000, lastMinimapRedrawMs = -10000;
let _hudHasContent = false, _wasPlayingActive = false;
let minimapCacheCanvas = null, _hadMinimapOnCanvas = false;
let fpsCachedValue = -1, fpsCachedScaleKey = '', _hadFpsOnCanvas = false;
let cachedBannerMeasureKey = '', cachedBannerMeasuredW = 0;
let chromeGradCtx = null, desktopMuteBtnEl = null;
let cachedFpsLayoutKey = '', cachedDesktopFpsRightPad = 10, cachedDesktopFpsY = 30;

const chromeGradCache = new Map();
const _minimapPrevRect = { px: 0, py: 0, pw: 0, ph: 0 };
const _fpsPrevRect = { px: 0, py: 0, pw: 0, ph: 0 };
const _hudRects = Array.from({ length: 4 }, () => ({ x: 0, y: 0, w: 0, h: 0 }));
const _prevPhysRects = Array.from({ length: 4 }, () => ({ px: 0, py: 0, pw: 0, ph: 0 }));
let _hudRectCount = 0, _prevPhysRectCount = 0;
const _currSnap = new Array(SNAP_TOTAL_COUNT).fill(null);
const _nextSnap = new Array(SNAP_TOTAL_COUNT).fill(null);
const _mapPose = { mapX: 0, mapY: 0, mapHeading: 0 };

export function invalidateHudCache() {
  hudLayerForceDirty = true;
  fpsCachedValue = -1;
  cachedBannerMeasureKey = '';
}

function resetOverlayTracking(clearW = 0, clearH = 0) {
  if (clearW > 0 && clearH > 0 && hudOverlayCtx) {
    hudOverlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    hudOverlayCtx.clearRect(0, 0, clearW, clearH);
  }
  _prevPhysRectCount = 0;
  _hadMinimapOnCanvas = false;
  _hadFpsOnCanvas = false;
  fpsCachedValue = -1;
}

function ensureHudOverlayCanvas(mainCanvas) {
  if (hudOverlayCanvas && hudOverlayCanvas.isConnected && hudOverlayCtx) return true;
  if (typeof document === 'undefined') return false;
  let el = document.getElementById('hudCanvas');
  if (!el && mainCanvas && mainCanvas.parentNode) {
    el = document.createElement('canvas');
    el.id = 'hudCanvas';
    mainCanvas.insertAdjacentElement('afterend', el);
  }
  if (!el) return false;
  Object.assign(el.style, {
    position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '6'
  });
  hudOverlayCanvas = el;
  hudOverlayCtx = el.getContext('2d');
  hudCanvasVisible = el.style.visibility !== 'hidden';
  hudLayerPhysW = hudLayerPhysH = 0;
  return Boolean(hudOverlayCtx);
}

function setHudCanvasVisible(visible) {
  if (!hudOverlayCanvas || hudCanvasVisible === visible) return;
  hudCanvasVisible = visible;
  hudOverlayCanvas.style.visibility = visible ? 'visible' : 'hidden';
}

function formatScoreInt(n) {
  const str = String(Math.floor(Math.max(0, n))), len = str.length;
  if (len <= 3) return str;
  const sep = getLang() === 'en' ? ',' : '\u00A0', first = len % 3 || 3;
  let out = str.slice(0, first);
  for (let i = first; i < len; i += 3) out += sep + str.slice(i, i + 3);
  return out;
}

function pushHudRect(x, y, w, h, logicalWidth) {
  if (_hudRectCount >= _hudRects.length) return;
  const rx = MathUtil.clamp(x, 0, logicalWidth), ry = MathUtil.clamp(y, 0, LOGICAL_HEIGHT);
  const slot = _hudRects[_hudRectCount++];
  slot.x = rx; slot.y = ry;
  slot.w = Math.max(0, MathUtil.clamp(x + w, 0, logicalWidth) - rx);
  slot.h = Math.max(0, MathUtil.clamp(y + h, 0, LOGICAL_HEIGHT) - ry);
}

function clearPreviousHudRects(targetCtx, physW, physH) {
  if (_prevPhysRectCount === 0) {
    resetOverlayTracking(physW, physH);
    return;
  }
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  for (let i = 0; i < _prevPhysRectCount; i++) {
    const r = _prevPhysRects[i];
    targetCtx.clearRect(r.px, r.py, r.pw, r.ph);
  }
}

function snapshotHudPhysRects(scaleX, scaleY, physW, physH) {
  _prevPhysRectCount = _hudRectCount;
  for (let i = 0; i < _hudRectCount; i++) {
    const src = _hudRects[i], dst = _prevPhysRects[i];
    const px = Math.max(0, Math.floor(src.x * scaleX) - 3);
    const py = Math.max(0, Math.floor(src.y * scaleY) - 3);
    dst.px = px; dst.py = py;
    dst.pw = Math.max(0, Math.min(physW, Math.ceil((src.x + src.w) * scaleX) + 3) - px);
    dst.ph = Math.max(0, Math.min(physH, Math.ceil((src.y + src.h) * scaleY) + 3) - py);
  }
}

function clearTrackedOverlayBox(targetCtx, boxX, boxY, boxW, boxH, pad, scaleX, scaleY, physW, physH, prevRect, hadPrev) {
  const px = Math.max(0, Math.floor((boxX - pad) * scaleX));
  const py = Math.max(0, Math.floor((boxY - pad) * scaleY));
  const pw = Math.min(physW - px, Math.ceil((boxW + pad * 2) * scaleX));
  const ph = Math.min(physH - py, Math.ceil((boxH + pad * 2) * scaleY));
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (hadPrev) targetCtx.clearRect(prevRect.px, prevRect.py, prevRect.pw, prevRect.ph);
  targetCtx.clearRect(px, py, pw, ph);
  prevRect.px = px; prevRect.py = py; prevRect.pw = pw; prevRect.ph = ph;
}

function drawHudText(ctx, text, x, y, weight, sizePx, color, align = 'left') {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${sizePx}px ${UI_FONT}`;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

function traceChamferRect(ctx, x, y, w, h, cut) {
  const c = Math.max(0, Math.min(cut, w * 0.42, h * 0.42));
  ctx.beginPath();
  ctx.moveTo(x + c, y); ctx.lineTo(x + w - c, y); ctx.lineTo(x + w, y + c); ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h); ctx.lineTo(x + c, y + h); ctx.lineTo(x, y + h - c); ctx.lineTo(x, y + c);
  ctx.closePath();
}

function drawHudCard(ctx, x, y, w, h, chamfer, fillColor, strokeColor = null, lineWidth = 1.5) {
  const c = Math.max(2, Math.min(chamfer, w * 0.36, h * 0.36));
  traceChamferRect(ctx, x, y, w, h, c);
  if (fillColor) { ctx.fillStyle = fillColor; ctx.fill(); }
  if (strokeColor) {
    ctx.strokeStyle = strokeColor; ctx.lineWidth = lineWidth; ctx.stroke();
    if (w >= 54 && h >= 28) {
      traceChamferRect(ctx, x + 3, y + 3, w - 6, h - 6, Math.max(1.5, c - 2));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'; ctx.lineWidth = 0.85; ctx.stroke();
    }
  }
}

function fillSlantedRange(ctx, x, y, segW, stride, h, skew, fromIdx, toIdx, color) {
  if (toIdx <= fromIdx) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = fromIdx; i < toIdx; i++) {
    const sx = x + i * stride;
    ctx.moveTo(sx + skew, y); ctx.lineTo(sx + segW + skew, y); ctx.lineTo(sx + segW, y + h); ctx.lineTo(sx, y + h);
    ctx.closePath();
  }
  ctx.fill();
}

function fillTriZoneSlantedBar(ctx, x, y, segW, stride, h, skew, litCount, cyanLim, amberLim) {
  const cEnd = Math.min(litCount, cyanLim), aEnd = Math.min(litCount, amberLim);
  fillSlantedRange(ctx, x, y, segW, stride, h, skew, 0, cEnd, '#00f0ff');
  fillSlantedRange(ctx, x, y, segW, stride, h, skew, cEnd, aEnd, '#ffbe0b');
  fillSlantedRange(ctx, x, y, segW, stride, h, skew, aEnd, litCount, '#ff2a85');
}

function getChromeTextGradient(ctx, fontPx, theme = 'chrome') {
  if (chromeGradCtx !== ctx) { chromeGradCtx = ctx; chromeGradCache.clear(); }
  const sizePx = Math.round(fontPx), key = `${theme}_${sizePx}`;
  let grad = chromeGradCache.get(key);
  if (grad) return grad;
  const stops = CHROME_THEMES[theme] || CHROME_THEMES.chrome;
  grad = ctx.createLinearGradient(0, -sizePx * 0.82, 0, 2);
  for (let i = 0; i < stops.length; i++) grad.addColorStop(stops[i][0], stops[i][1]);
  if (chromeGradCache.size >= MAX_CHROME_GRADIENTS) chromeGradCache.delete(chromeGradCache.keys().next().value);
  chromeGradCache.set(key, grad);
  return grad;
}

function drawChromeSkewText(ctx, text, x, y, fontPx, align = 'left', theme = 'chrome') {
  ctx.save();
  ctx.transform(1, 0, -0.14, 1, x, y);
  ctx.font = `900 ${fontPx}px ${UI_FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#18032e';
  ctx.fillText(text, 2.2, 2.4);
  ctx.fillStyle = getChromeTextGradient(ctx, fontPx, theme);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawEngineHeatMeter(ctx, x, textY, barY, width) {
  const over = state.isOverheated;
  drawHudText(ctx, over ? t('hudOverheat') : t('hudEngineTemp', { pct: Math.round(state.engineHeat) }), x, textY, 800, 10.5, over ? '#ff2a85' : '#00f0ff');
  const segCount = 14, gap = 2.2, skew = 2.2;
  const segW = (width - skew - gap * (segCount - 1)) / segCount, stride = segW + gap;
  const lit = Math.round(MathUtil.clamp(state.engineHeat / 100, 0, 1) * segCount);
  fillSlantedRange(ctx, x, barY, segW, stride, 7, skew, lit, segCount, 'rgba(255, 255, 255, 0.13)');
  if (over) fillSlantedRange(ctx, x, barY, segW, stride, 7, skew, 0, lit, '#ff2a85');
  else fillTriZoneSlantedBar(ctx, x, barY, segW, stride, 7, skew, lit, segCount - 6, segCount - 3);
}

function drawCheckEngineIcon(ctx, cx, cy, scale, isLit) {
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(scale, scale);
  ctx.strokeStyle = isLit ? '#ffaa00' : 'rgba(255, 130, 0, 0.42)';
  ctx.fillStyle = isLit ? 'rgba(255, 158, 0, 0.26)' : 'rgba(255, 110, 0, 0.08)';
  ctx.lineWidth = 1.55; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(CHECK_ENGINE_CONTOUR[0], CHECK_ENGINE_CONTOUR[1]);
  for (let i = 2; i < CHECK_ENGINE_CONTOUR.length; i += 2) ctx.lineTo(CHECK_ENGINE_CONTOUR[i], CHECK_ENGINE_CONTOUR[i + 1]);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath();
  for (let i = 0; i < CHECK_ENGINE_TICKS.length; i += 4) {
    ctx.moveTo(CHECK_ENGINE_TICKS[i], CHECK_ENGINE_TICKS[i + 1]);
    ctx.lineTo(CHECK_ENGINE_TICKS[i + 2], CHECK_ENGINE_TICKS[i + 3]);
  }
  ctx.stroke();
  ctx.restore();
}

function getInterpolatedMapPose(worldZ) {
  const seg = findSegment(worldZ);
  if (!seg || state.trackLength <= 0) return null;
  const nextSeg = state.segments[(seg.index + 1) % state.segments.length];
  const frac = MathUtil.percentRemaining(worldZ, SEGMENT_LENGTH);
  _mapPose.mapX = MathUtil.lerp(seg.mapX, nextSeg.mapX, frac);
  _mapPose.mapY = MathUtil.lerp(seg.mapY, nextSeg.mapY, frac);
  _mapPose.mapHeading = seg.mapHeading + MathUtil.normalizeAngle(nextSeg.mapHeading - seg.mapHeading) * frac;
  return _mapPose;
}

function buildCircuitMinimapCache(boxSize, isCompact, cachePhysW, cachePhysH) {
  if (!minimapCacheCanvas) minimapCacheCanvas = document.createElement('canvas');
  minimapCacheCanvas.width = cachePhysW;
  minimapCacheCanvas.height = cachePhysH;
  const mctx = minimapCacheCanvas.getContext('2d');
  if (!mctx) return;
  const segments = state.segments, totalSegs = segments.length;
  const pad = isCompact ? 16 : 20, mapSize = boxSize - pad * 2, ox = pad, oy = pad - 3;

  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.clearRect(0, 0, cachePhysW, cachePhysH);
  mctx.setTransform(cachePhysW / boxSize, 0, 0, cachePhysH / boxSize, 0, 0);
  drawHudCard(mctx, 1, 1, boxSize - 2, boxSize - 2, 10, 'rgba(13, 2, 33, 0.82)', 'rgba(57, 255, 20, 0.60)', 1.5);

  const step = totalSegs > 1000 ? 2 : 1;
  mctx.strokeStyle = 'rgba(255, 42, 133, 0.48)';
  mctx.lineWidth = isCompact ? 6 : 7; mctx.lineJoin = 'round'; mctx.lineCap = 'round';
  mctx.beginPath();
  for (let i = 0; i < totalSegs; i += step) {
    const s = segments[i], px = ox + s.mapX * mapSize, py = oy + s.mapY * mapSize;
    if (i === 0) mctx.moveTo(px, py); else mctx.lineTo(px, py);
  }
  mctx.closePath(); mctx.stroke();
  mctx.strokeStyle = '#00f0ff'; mctx.lineWidth = isCompact ? 2.8 : 3.2; mctx.stroke();

  mctx.strokeStyle = '#ffbe0b';
  mctx.beginPath();
  let inArc = false;
  for (let i = 0; i < totalSegs; i++) {
    const s1 = segments[i];
    if (Math.abs(s1.curve) > SHARP_CURVE_THRESHOLD) {
      const s2 = segments[(i + 1) % totalSegs];
      if (!inArc) { mctx.moveTo(ox + s1.mapX * mapSize, oy + s1.mapY * mapSize); inArc = true; }
      mctx.lineTo(ox + s2.mapX * mapSize, oy + s2.mapY * mapSize);
    } else inArc = false;
  }
  mctx.stroke();

  mctx.fillStyle = '#39ff14';
  mctx.beginPath();
  mctx.arc(ox + segments[0].mapX * mapSize, oy + segments[0].mapY * mapSize, 4.0, 0, Math.PI * 2);
  mctx.fill();
  mctx.strokeStyle = '#ffffff'; mctx.lineWidth = 1.2; mctx.stroke();
  mctx.textBaseline = 'alphabetic';
  drawHudText(mctx, t('hudTrackNum', { seed: state.circuitSeedId }), boxSize * 0.5, boxSize - 7, 800, 9, '#a992d1', 'center');
}

function renderCircuitMinimapDirect(targetCtx, isCompact, scaleX, scaleY, physW, physH, nowMs, intervalMs) {
  if (state.gameMode !== 'circuit' || !state.segments.length) return;
  const boxSize = isCompact ? 126 : 152, boxX = 14, boxY = LOGICAL_HEIGHT - boxSize - 14;
  const cachePhysW = Math.max(64, Math.round(boxSize * scaleX)), cachePhysH = Math.max(64, Math.round(boxSize * scaleY));
  const cacheKey = `${state.circuitSeedId}_${cachePhysW}_${cachePhysH}_${isCompact ? 1 : 0}_${getLang()}`;
  const cacheMiss = !minimapCacheCanvas || state.minimapCacheKey !== cacheKey;
  const elapsed = nowMs - lastMinimapRedrawMs;
  if (_hadMinimapOnCanvas && !cacheMiss && intervalMs > 0 && elapsed >= 0 && elapsed < intervalMs) return;
  lastMinimapRedrawMs = nowMs;

  if (cacheMiss) {
    buildCircuitMinimapCache(boxSize, isCompact, cachePhysW, cachePhysH);
    state.minimapCacheKey = cacheKey;
  }
  clearTrackedOverlayBox(targetCtx, boxX, boxY, boxSize, boxSize, 2, scaleX, scaleY, physW, physH, _minimapPrevRect, _hadMinimapOnCanvas);
  _hadMinimapOnCanvas = true;
  if (minimapCacheCanvas) targetCtx.drawImage(minimapCacheCanvas, Math.round(boxX * scaleX), Math.round(boxY * scaleY));

  const pad = isCompact ? 16 : 20, mapSize = boxSize - pad * 2, ox = boxX + pad, oy = boxY + pad - 3;
  targetCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  targetCtx.strokeStyle = '#090218'; targetCtx.lineWidth = 1;
  for (let i = 0; i < state.rivals.length; i++) {
    const r = state.rivals[i], rPose = getInterpolatedMapPose(r.z);
    if (!rPose) continue;
    targetCtx.fillStyle = r.primary;
    targetCtx.beginPath();
    targetCtx.arc(ox + rPose.mapX * mapSize, oy + rPose.mapY * mapSize, 3.0, 0, Math.PI * 2);
    targetCtx.fill(); targetCtx.stroke();
  }
  const pPose = getInterpolatedMapPose(getPlayerWorldZ());
  if (pPose) {
    const posX = ox + pPose.mapX * mapSize, posY = oy + pPose.mapY * mapSize;
    const cosH = Math.cos(pPose.mapHeading), sinH = Math.sin(pPose.mapHeading);
    targetCtx.fillStyle = '#ffffff'; targetCtx.strokeStyle = '#ff2a85'; targetCtx.lineWidth = 1.6;
    targetCtx.beginPath();
    targetCtx.moveTo(posX + 6.0 * cosH, posY + 6.0 * sinH);
    targetCtx.lineTo(posX - 4.2 * cosH + 4.2 * sinH, posY - 4.2 * sinH - 4.2 * cosH);
    targetCtx.lineTo(posX - 2.4 * cosH, posY - 2.4 * sinH);
    targetCtx.lineTo(posX - 4.2 * cosH - 4.2 * sinH, posY - 4.2 * sinH + 4.2 * cosH);
    targetCtx.closePath(); targetCtx.fill(); targetCtx.stroke();
  }
}

function renderFpsCounter(targetCtx, mainCanvas, scaleX, scaleY, physW, physH) {
  if (!state.settings.showFps) return;
  const fps = Math.max(0, state.fpsValue || 0), boxW = 78, boxH = 22;
  let boxX = state.logicalWidth - boxW - 14, boxY = 14;

  if (!state.cachedIsTouch) {
    if (!desktopMuteBtnEl && typeof document !== 'undefined') desktopMuteBtnEl = document.getElementById('desktop-mute-btn');
    const cssW = state.viewportCssW || (mainCanvas && mainCanvas.clientWidth) || state.logicalWidth;
    const cssH = state.viewportCssH || (mainCanvas && mainCanvas.clientHeight) || LOGICAL_HEIGHT;
    const btnW = desktopMuteBtnEl ? desktopMuteBtnEl.offsetWidth : 0, btnH = desktopMuteBtnEl ? desktopMuteBtnEl.offsetHeight : 0;
    const layoutKey = `${cssW}_${cssH}_${state.logicalWidth}_${btnW}_${btnH}`;
    if (layoutKey !== cachedFpsLayoutKey) {
      cachedFpsLayoutKey = layoutKey;
      const cssScaleX = state.logicalWidth / Math.max(1, cssW), cssScaleY = LOGICAL_HEIGHT / Math.max(1, cssH);
      cachedDesktopFpsY = Math.round((desktopMuteBtnEl && btnH > 0 ? desktopMuteBtnEl.offsetTop + btnH + 6 : 44) * cssScaleY);
      cachedDesktopFpsRightPad = Math.round((desktopMuteBtnEl && btnH > 0 ? Math.max(0, cssW - (desktopMuteBtnEl.offsetLeft + btnW)) : 10) * cssScaleX);
    }
    boxX = state.logicalWidth - boxW - cachedDesktopFpsRightPad;
    boxY = cachedDesktopFpsY;
  }

  const scaleKey = `${boxX}_${boxY}_${physW}_${physH}`;
  if (_hadFpsOnCanvas && fpsCachedValue === fps && fpsCachedScaleKey === scaleKey) return;
  fpsCachedValue = fps; fpsCachedScaleKey = scaleKey;
  clearTrackedOverlayBox(targetCtx, boxX, boxY, boxW, boxH, 3, scaleX, scaleY, physW, physH, _fpsPrevRect, _hadFpsOnCanvas);
  _hadFpsOnCanvas = true;
  targetCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  if ('fontVariantNumeric' in targetCtx) targetCtx.fontVariantNumeric = 'tabular-nums';
  drawHudCard(targetCtx, boxX, boxY, boxW, boxH, 5, 'rgba(13, 2, 33, 0.82)', 'rgba(184, 163, 224, 0.48)', 1.1);
  targetCtx.textBaseline = 'middle';
  const midY = boxY + boxH * 0.5 + 0.5;
  drawHudText(targetCtx, 'FPS', boxX + 8, midY, 800, 11, '#b8a3e0', 'left');
  drawHudText(targetCtx, `${fps}`, boxX + boxW - 8, midY, 800, 11, fps >= 50 ? '#39ff14' : (fps >= 30 ? '#ffbe0b' : '#ff2a85'), 'right');
}

function renderSegmentedSpeedBar(ctx, barX, barY, barW, barH, barFillRatio, damageMaxKmh, isReversing) {
  const segCount = SPEEDO_SEGMENTS, gap = 2.0, skew = 3.2;
  const segW = (barW - skew - gap * (segCount - 1)) / segCount, stride = segW + gap;
  const allowedRatio = MathUtil.clamp(damageMaxKmh / BASE_MAX_KMH, 0, 1);
  const allowedCount = isReversing ? segCount : Math.ceil(allowedRatio * segCount);
  const litEnd = Math.min(Math.round(barFillRatio * segCount), allowedCount);

  if (litEnd > 0) {
    if (isReversing) fillSlantedRange(ctx, barX, barY, segW, stride, barH, skew, 0, litEnd, '#ffffff');
    else fillTriZoneSlantedBar(ctx, barX, barY, segW, stride, barH, skew, litEnd, 12, 18);
    fillSlantedRange(ctx, barX + skew * 0.72, barY, segW, stride, 2.0, skew * 0.28, 0, litEnd, 'rgba(255, 255, 255, 0.42)');
  }
  fillSlantedRange(ctx, barX, barY, segW, stride, barH, skew, litEnd, allowedCount, 'rgba(255, 255, 255, 0.12)');
  if (!isReversing) {
    fillSlantedRange(ctx, barX, barY, segW, stride, barH, skew, allowedCount, segCount, 'rgba(255, 34, 88, 0.42)');
    if (allowedRatio < 1) {
      const limitX = barX + allowedCount * stride - gap * 0.5;
      fillSlantedRange(ctx, limitX - 1.5, barY - 2, 3.0, 0, barH + 4, skew, 0, 1, '#ff2a55');
      fillSlantedRange(ctx, limitX - 0.5, barY - 1, 1.0, 0, barH + 2, skew, 0, 1, '#ffffff');
    }
  }
}

function drawPlayingHudWidgets(ctx, logicalWidth, isCompact, isReversing, kmh, damageMaxKmh, barFillRatio, oncomingBonus, countdownDigit, hasPenaltyFlash, timerBlink, checkEngineBlink) {
  _hudRectCount = 0;
  ctx.globalAlpha = 1; ctx.textBaseline = 'alphabetic';
  if ('fontVariantNumeric' in ctx) ctx.fontVariantNumeric = 'tabular-nums';

  const isCircuit = state.gameMode === 'circuit', distStr = t('hudDistance', { km: (state.distanceMeters / 1000).toFixed(2) });
  const leftW = isCircuit && isCompact ? 186 : 218, padX = isCircuit ? 25 : 26;
  drawHudCard(ctx, 14, 14, leftW, 76, 9, isCircuit ? 'rgba(13, 2, 33, 0.82)' : 'rgba(13, 2, 33, 0.78)', isCircuit ? 'rgba(57, 255, 20, 0.62)' : 'rgba(0, 240, 255, 0.56)', 1.6);

  let leftBottomY = 90;
  if (isCircuit) {
    drawHudText(ctx, t('hudPosition'), padX, 32, 800, 10.5, '#39ff14');
    drawChromeSkewText(ctx, `${state.playerRank} / ${state.rivals.length + 1}`, padX, 58, 23, 'left', state.playerRank === 1 ? 'gold' : 'cyan');
    drawHudText(ctx, t('hudLap', { cur: Math.min(state.circuitTotalLaps, Math.max(1, state.circuitCurrentLap)), total: state.circuitTotalLaps }), 14 + leftW - 11, 56, 800, 12, '#00f0ff', 'right');
    drawHudText(ctx, distStr, padX, 78, 700, 11.5, '#ffd6e7');
    if (state.isSlipstreaming) {
      drawHudCard(ctx, 14, 98, leftW, 24, 6, 'rgba(57, 255, 20, 0.92)', '#d8ffcb', 1);
      drawHudText(ctx, t('hudSlipstream'), 14 + leftW * 0.5, 114, 900, 11, '#0b1c08', 'center');
      leftBottomY = 122;
    }
    const centerW = isCompact ? 170 : 190, hasGrace = state.raceFinishCountdown > 0;
    drawHudCard(ctx, logicalWidth * 0.5 - centerW * 0.5, 14, centerW, 72, 10, 'rgba(13, 2, 33, 0.84)', hasGrace ? '#ffbe0b' : '#39ff14', 2);
    drawHudText(ctx, hasGrace ? t('hudFinishIn', { sec: state.raceFinishCountdown.toFixed(1) }) : t('hudRaceTime'), logicalWidth * 0.5, 30, 800, 10.5, hasGrace ? '#ffbe0b' : '#39ff14', 'center');
    drawChromeSkewText(ctx, formatRaceTime(state.raceElapsedTime), logicalWidth * 0.5, 57, isCompact ? 22 : 24, 'center', hasGrace ? 'gold' : 'cyan');
    drawHudText(ctx, t('hudBestLap', { time: state.bestLapTime !== null ? formatRaceTime(state.bestLapTime) : '--:--.--' }), logicalWidth * 0.5, 76, 700, 10, '#ffbe0b', 'center');
    let centerBottomY = 86;
    if (countdownDigit > 0) {
      drawHudCard(ctx, logicalWidth * 0.5 - 70, 108, 140, 62, 12, 'rgba(13, 2, 33, 0.88)', '#ffbe0b', 2.5);
      drawChromeSkewText(ctx, `${countdownDigit}`, logicalWidth * 0.5, 151, 38, 'center', countdownDigit === 1 ? 'green' : 'gold');
      centerBottomY = 170;
    }
    pushHudRect(logicalWidth * 0.5 - centerW * 0.5 - 5, 10, centerW + 10, centerBottomY - 5, logicalWidth);
  } else {
    drawHudText(ctx, t('hudScore'), padX, 32, 800, 10.5, '#00f0ff');
    drawChromeSkewText(ctx, formatScoreInt(state.score), padX, 58, 24, 'left', 'cyan');
    drawHudText(ctx, distStr, padX, 78, 700, 12, '#ffd6e7');
    if (oncomingBonus) {
      drawHudCard(ctx, 14, 98, 166, 26, 6, 'rgba(255, 190, 11, 0.94)', '#fff3b0', 1);
      drawHudText(ctx, t('hudOncoming2x'), 97, 115, 900, 12, '#140326', 'center');
      leftBottomY = 124;
    }
    const isLowTime = state.timeLeft <= 10.0;
    drawHudCard(ctx, logicalWidth * 0.5 - 80, 14, 160, 68, 10, hasPenaltyFlash ? 'rgba(170, 12, 58, 0.92)' : (isLowTime ? 'rgba(120, 8, 45, 0.88)' : 'rgba(13, 2, 33, 0.82)'), hasPenaltyFlash ? '#ff4d8d' : (isLowTime ? '#ff2a85' : '#ffbe0b'), hasPenaltyFlash ? 2.5 : 2);
    drawHudText(ctx, t('hudTime'), logicalWidth * 0.5, 31, 800, 10.5, hasPenaltyFlash ? '#ffffff' : (isLowTime ? '#ffd6e7' : '#ffbe0b'), 'center');
    drawChromeSkewText(ctx, state.timeLeft.toFixed(1), logicalWidth * 0.5, 67, 32, 'center', timerBlink ? 'gold' : 'chrome');
    let centerBottomY = 82;
    if (hasPenaltyFlash) {
      const prevA = ctx.globalAlpha;
      ctx.globalAlpha = Math.min(1, state.timePenaltyFlash * 1.4);
      drawHudCard(ctx, logicalWidth * 0.5 - 48, 86, 96, 22, 5, '#ff2a85', '#ffd6e7', 1);
      drawHudText(ctx, t('hudPenaltySec', { sec: Math.round(COLLISION_TIME_PENALTY) }), logicalWidth * 0.5, 101, 900, 13, '#ffffff', 'center');
      ctx.globalAlpha = prevA;
      centerBottomY = 108;
    }
    pushHudRect(logicalWidth * 0.5 - 86, 10, 172, centerBottomY - 5, logicalWidth);
  }
  pushHudRect(10, 10, leftW + 8, leftBottomY - 6, logicalWidth);

  const speedoW = 198, speedoH = 82, speedoX = logicalWidth - speedoW - 14, speedoY = LOGICAL_HEIGHT - speedoH - 14;
  let rightStackTopY = speedoY;
  if (state.difficulty === 'hardcore') {
    const statusInnerX = speedoX + 13, statusInnerW = speedoW - 26;
    const statusCardH = isCircuit ? 39 : 67, statusCardY = speedoY - 8 - statusCardH;
    drawHudCard(ctx, speedoX, statusCardY, speedoW, statusCardH, 8, 'rgba(13, 2, 33, 0.82)', state.isOverheated ? '#ff2a85' : 'rgba(255, 190, 11, 0.60)', 1.5);
    if (isCircuit) {
      drawEngineHeatMeter(ctx, statusInnerX, statusCardY + 16, statusCardY + 23, statusInnerW);
    } else {
      drawHudText(ctx, t('hudDurability', { cur: state.collisionsLeft, max: MAX_HARDCORE_COLLISIONS }), statusInnerX, statusCardY + 18, 800, 10.5, '#ffbe0b');
      const cellGap = 5, cellSkew = 3.0;
      const cellW = (statusInnerW - cellSkew - cellGap * Math.max(0, MAX_HARDCORE_COLLISIONS - 1)) / Math.max(1, MAX_HARDCORE_COLLISIONS);
      const litDur = MathUtil.clamp(state.collisionsLeft, 0, MAX_HARDCORE_COLLISIONS);
      fillSlantedRange(ctx, statusInnerX, statusCardY + 24, cellW, cellW + cellGap, 8, cellSkew, 0, litDur, state.collisionsLeft <= 2 ? '#ffbe0b' : '#39ff14');
      fillSlantedRange(ctx, statusInnerX, statusCardY + 24, cellW, cellW + cellGap, 8, cellSkew, litDur, MAX_HARDCORE_COLLISIONS, 'rgba(255, 255, 255, 0.14)');
      drawEngineHeatMeter(ctx, statusInnerX, statusCardY + 47, statusCardY + 52, statusInnerW);
    }
    rightStackTopY = statusCardY;
  }

  drawHudCard(ctx, speedoX, speedoY, speedoW, speedoH, 11, 'rgba(13, 2, 33, 0.86)', isReversing ? 'rgba(255, 255, 255, 0.80)' : 'rgba(255, 42, 133, 0.65)', 1.6);
  const badgeX = speedoX + 12, badgeW = 58;
  if (isReversing) {
    drawHudCard(ctx, badgeX, speedoY + 15, 28, 30, 5, '#ffffff', null, 1);
    drawHudText(ctx, 'R', badgeX + 14, speedoY + 37, 900, 19, '#0d0221', 'center');
  } else if (damageMaxKmh < BASE_MAX_KMH) {
    drawHudCard(ctx, badgeX, speedoY + 10, badgeW, 17, 4, 'rgba(255, 42, 95, 0.25)', 'rgba(255, 77, 120, 0.78)', 1);
    drawHudText(ctx, `MAX ${damageMaxKmh}`, badgeX + badgeW * 0.5, speedoY + 22, 800, 10, '#ff6b93', 'center');
    if (!isCircuit && state.visualDamage >= 3) {
      drawHudCard(ctx, badgeX, speedoY + 30, badgeW, 22, 4, checkEngineBlink ? 'rgba(255, 145, 0, 0.20)' : 'rgba(255, 110, 0, 0.06)', checkEngineBlink ? 'rgba(255, 174, 0, 0.85)' : 'rgba(255, 130, 0, 0.30)', 1);
      drawCheckEngineIcon(ctx, badgeX + badgeW * 0.5, speedoY + 41.5, 1.12, checkEngineBlink);
    }
  }
  drawChromeSkewText(ctx, `${kmh}`, logicalWidth - 64, LOGICAL_HEIGHT - 46, 34, 'right', isReversing ? 'reverse' : 'chrome');
  drawHudText(ctx, t('hudKmh'), logicalWidth - 22, LOGICAL_HEIGHT - 46, 800, 12.5, isReversing ? '#ffffff' : '#00f0ff', 'right');
  renderSegmentedSpeedBar(ctx, speedoX + 13, LOGICAL_HEIGHT - 32, speedoW - 26, 11, barFillRatio, damageMaxKmh, isReversing);
  pushHudRect(speedoX - 4, rightStackTopY - 4, speedoW + 8, (speedoY + speedoH) - rightStackTopY + 8, logicalWidth);

  if (state.bannerTimer > 0 && state.bannerText) {
    const maxBannerW = logicalWidth - 48, bannerY = 224, fontPx = isCompact ? 18 : 22;
    ctx.globalAlpha = Math.min(1, state.bannerTimer * 2);
    ctx.font = `900 ${fontPx}px ${UI_FONT}`; ctx.textAlign = 'center';
    const measureKey = `${fontPx}_${state.bannerText}`;
    if (measureKey !== cachedBannerMeasureKey) {
      cachedBannerMeasureKey = measureKey;
      cachedBannerMeasuredW = ctx.measureText(state.bannerText).width;
    }
    const pillW = Math.min(maxBannerW, cachedBannerMeasuredW) + 34, pillH = isCompact ? 32 : 36;
    const pillX = logicalWidth * 0.5 - pillW * 0.5, pillY = bannerY - pillH * 0.68;
    drawHudCard(ctx, pillX, pillY, pillW, pillH, 8, 'rgba(13, 2, 33, 0.84)', state.bannerColor, 1.5);
    ctx.save();
    ctx.transform(1, 0, -0.10, 1, logicalWidth * 0.5, bannerY);
    ctx.fillStyle = '#140326'; ctx.fillText(state.bannerText, 2, 2, maxBannerW);
    ctx.fillStyle = state.bannerColor; ctx.fillText(state.bannerText, 0, 0, maxBannerW);
    ctx.restore();
    ctx.globalAlpha = 1;
    pushHudRect(pillX - 6, pillY - 6, pillW + 12, pillH + 12, logicalWidth);
  }
}

export function renderHUD(ctx) {
  const logicalWidth = state.logicalWidth, mainCanvas = ctx.canvas, profile = getActiveRenderProfile();
  if (!ensureHudOverlayCanvas(mainCanvas)) return;

  if (state.gameState !== STATE.PLAYING && !state.settings.showFps) {
    if (_hudHasContent) {
      resetOverlayTracking(hudLayerPhysW, hudLayerPhysH);
      _hudHasContent = _wasPlayingActive = false;
    }
    setHudCanvasVisible(false);
    hudLayerForceDirty = true;
    return;
  }
  setHudCanvasVisible(true);

  const cssW = state.viewportCssW || (mainCanvas && mainCanvas.clientWidth) || logicalWidth;
  const cssH = state.viewportCssH || (mainCanvas && mainCanvas.clientHeight) || LOGICAL_HEIGHT;
  const effDpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.0);
  const physW = Math.max(240, Math.round(cssW * effDpr)), physH = Math.max(135, Math.round(cssH * effDpr));
  const scaleX = physW / Math.max(1, logicalWidth), scaleY = physH / LOGICAL_HEIGHT;

  if (hudLayerPhysW !== physW || hudLayerPhysH !== physH) {
    hudOverlayCanvas.width = hudLayerPhysW = physW;
    hudOverlayCanvas.height = hudLayerPhysH = physH;
    resetOverlayTracking();
    _hudHasContent = false;
    hudLayerForceDirty = true;
  }

  if (state.gameState !== STATE.PLAYING) {
    if (_wasPlayingActive) { resetOverlayTracking(physW, physH); _wasPlayingActive = false; }
    renderFpsCounter(hudOverlayCtx, mainCanvas, scaleX, scaleY, physW, physH);
    _hudHasContent = hudLayerForceDirty = true;
    return;
  }
  _wasPlayingActive = true;

  if (_hadMinimapOnCanvas && state.gameMode !== 'circuit') {
    hudOverlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    hudOverlayCtx.clearRect(_minimapPrevRect.px, _minimapPrevRect.py, _minimapPrevRect.pw, _minimapPrevRect.ph);
    _hadMinimapOnCanvas = false;
  }
  if (_hadFpsOnCanvas && !state.settings.showFps) {
    hudOverlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    hudOverlayCtx.clearRect(_fpsPrevRect.px, _fpsPrevRect.py, _fpsPrevRect.pw, _fpsPrevRect.ph);
    _hadFpsOnCanvas = false;
    fpsCachedValue = -1;
  }

  const rawInt = profile.hudUpdateIntervalMs !== undefined ? profile.hudUpdateIntervalMs : 16;
  const effectiveIntervalMs = rawInt >= 30 ? 28 : (rawInt > 0 ? 14 : 0);
  const reduceMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  const isCompact = state.cachedIsTouch || logicalWidth <= 780, input = state.input, isCircuit = state.gameMode === 'circuit';

  const isReversing = state.raceCountdownTimer <= 0 && (state.speed < -2 || (input.down && !input.up && state.speed <= 2));
  const kmh = Math.round((Math.abs(state.speed) / MAX_SPEED) * BASE_MAX_KMH);
  const damageMaxKmh = getCurrentMaxAllowedKmh();
  const barFillRatio = MathUtil.clamp(Math.abs(state.speed) / (isReversing ? MAX_REVERSE_SPEED : MAX_SPEED), 0, 1);
  const checkEngineVisible = !isReversing && damageMaxKmh < BASE_MAX_KMH && !isCircuit && state.visualDamage >= 3;
  const checkEngineBlink = checkEngineVisible && (Math.floor(state.animClockMs / (reduceMotion ? 600 : 260)) % 2 === 0);
  const oncomingBonus = !isCircuit && isOncomingBonusActive();
  const displayLap = Math.min(state.circuitTotalLaps, Math.max(1, state.circuitCurrentLap));
  const countdownDigit = isCircuit && state.raceCountdownTimer > 0 ? Math.max(1, Math.ceil((state.raceCountdownTimer / GAME_CONFIG.circuit.countdownSec) * 3)) : 0;
  const hasPenaltyFlash = !isCircuit && state.timePenaltyFlash > 0;
  const timerBlink = hasPenaltyFlash || (!isCircuit && state.timeLeft <= 10.0 && Math.floor(state.animClockMs / (reduceMotion ? 600 : 200)) % 2 === 0);
  const hasBanner = state.bannerTimer > 0 && Boolean(state.bannerText);

  _nextSnap[0] = state.gameMode; _nextSnap[1] = state.difficulty; _nextSnap[2] = getLang(); _nextSnap[3] = isCompact;
  _nextSnap[4] = state.isPaused; _nextSnap[5] = state.circuitSeedId; _nextSnap[6] = isReversing; _nextSnap[7] = state.isSlipstreaming;
  _nextSnap[8] = oncomingBonus; _nextSnap[9] = state.isOverheated; _nextSnap[10] = state.playerRank; _nextSnap[11] = state.rivals.length;
  _nextSnap[12] = displayLap; _nextSnap[13] = state.circuitTotalLaps; _nextSnap[14] = state.collisionsLeft; _nextSnap[15] = damageMaxKmh;
  _nextSnap[16] = countdownDigit; _nextSnap[17] = hasPenaltyFlash;
  _nextSnap[18] = (hasBanner ? state.bannerText : '') + (checkEngineVisible ? '|1' : '|0') + (hasBanner ? state.bannerColor : '');
  _nextSnap[19] = kmh; _nextSnap[20] = Math.round(barFillRatio * SPEEDO_SEGMENTS); _nextSnap[21] = checkEngineBlink;
  _nextSnap[22] = hasBanner ? Math.round(Math.min(1, state.bannerTimer * 2) * 20) : 0;
  _nextSnap[23] = hasPenaltyFlash ? Math.round(Math.min(1, state.timePenaltyFlash * 1.4) * 16) : 0;
  _nextSnap[24] = timerBlink; _nextSnap[25] = Math.floor(state.distanceMeters / 10);
  _nextSnap[26] = state.difficulty === 'hardcore' ? Math.round(state.engineHeat) : 0;
  _nextSnap[27] = !isCircuit ? Math.floor(state.score) : 0; _nextSnap[28] = !isCircuit ? Math.round(state.timeLeft * 10) : 0;
  _nextSnap[29] = isCircuit ? Math.floor(state.raceElapsedTime * (profile.tier === 'high' || profile.tier === 'ultra' ? 100 : 30)) : 0;
  _nextSnap[30] = isCircuit ? `${Math.round(state.raceFinishCountdown * 10)}_${state.bestLapTime}` : '';

  const nowMs = typeof performance !== 'undefined' ? performance.now() : state.animClockMs;
  const elapsedMs = nowMs - lastHudRedrawMs;
  const checkLimit = (elapsedMs >= effectiveIntervalMs || elapsedMs < 0) ? SNAP_TOTAL_COUNT : SNAP_IMM_COUNT;
  let dirty = hudLayerForceDirty;
  if (!dirty) {
    for (let i = 0; i < checkLimit; i++) {
      if (_currSnap[i] !== _nextSnap[i]) { dirty = true; break; }
    }
  }

  if (dirty) {
    hudLayerForceDirty = false;
    lastHudRedrawMs = nowMs;
    for (let i = 0; i < SNAP_TOTAL_COUNT; i++) _currSnap[i] = _nextSnap[i];
    clearPreviousHudRects(hudOverlayCtx, physW, physH);
    hudOverlayCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    drawPlayingHudWidgets(hudOverlayCtx, logicalWidth, isCompact, isReversing, kmh, damageMaxKmh, barFillRatio, oncomingBonus, countdownDigit, hasPenaltyFlash, timerBlink, checkEngineBlink);
    snapshotHudPhysRects(scaleX, scaleY, physW, physH);
    _hudHasContent = true;
  }

  if (isCircuit) {
    renderCircuitMinimapDirect(hudOverlayCtx, isCompact, scaleX, scaleY, physW, physH, nowMs, effectiveIntervalMs);
    _hudHasContent = true;
  }
  if (state.settings.showFps) {
    renderFpsCounter(hudOverlayCtx, mainCanvas, scaleX, scaleY, physW, physH);
    _hudHasContent = true;
  }
}