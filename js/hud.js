import {
  GAME_CONFIG,
  STATE,
  LOGICAL_HEIGHT,
  SEGMENT_LENGTH,
  BASE_MAX_KMH,
  MAX_SPEED,
  MAX_REVERSE_SPEED,
  COLLISION_TIME_PENALTY,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil, formatRaceTime } from './utils.js';
import {
  state,
  findSegment,
  getPlayerWorldZ,
  getCurrentMaxAllowedKmh,
  isOncomingBonusActive,
  getActiveRenderProfile
} from './state.js';
import { getLang, t } from './i18n.js';

// Единый стек шрифтов, синхронизированный с css/styles.css
const UI_FONT = "'Segoe UI', 'Roboto', 'Helvetica Neue', Arial, sans-serif";
// Порог подсветки крутого поворота на миникарте (синхронизирован с js/track.js)
const SHARP_CURVE_THRESHOLD = 5.8;

// Количество дискретных наклонных сегментов в аркадной шкале скорости
const SPEEDO_SEGMENTS = 22;
// Верхний предел кэша хромированных градиентов с плавным FIFO-вытеснением
const MAX_CHROME_GRADIENTS = 32;

const reducedMotionQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

// Нативный HiDPI-холст приборной панели (#hudCanvas) и offscreen-кэш статичной подложки миникарты
let hudOverlayCanvas = null;
let hudOverlayCtx = null;
let hudCanvasVisible = true;
let hudLayerPhysW = 0;
let hudLayerPhysH = 0;
let hudLayerForceDirty = true;
let lastHudRedrawMs = -10000;
let _hudHasContent = false;
let _wasPlayingActive = false;

let minimapCacheCanvas = null;
let _hadMinimapOnCanvas = false;
const _minimapPrevRect = { px: 0, py: 0, pw: 0, ph: 0 };

let fpsCachedValue = -1;
let fpsCachedScaleKey = '';
let _hadFpsOnCanvas = false;
const _fpsPrevRect = { px: 0, py: 0, pw: 0, ph: 0 };

// Кэш ширины текста баннера (исключает повторные вызовы measureText на каждом шаге затухания прозрачности)
let cachedBannerMeasureKey = '';
let cachedBannerMeasuredW = 0;

// Фиксированный пул логических прямоугольников текущих виджетов HUD и физических прямоугольников предыдущего кадра
// для локального clearRect (экономит 85–90% fill-rate очистки offscreen-холста)
const _hudRects = [
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 }
];
let _hudRectCount = 0;

const _prevPhysRects = [
  { px: 0, py: 0, pw: 0, ph: 0 },
  { px: 0, py: 0, pw: 0, ph: 0 },
  { px: 0, py: 0, pw: 0, ph: 0 },
  { px: 0, py: 0, pw: 0, ph: 0 }
];
let _prevPhysRectCount = 0;

// Снимок последнего отрисованного состояния HUD (0 аллокаций строк при проверке необходимости перерисовки)
const _hudSnap = {
  gameMode: '',
  difficulty: '',
  lang: '',
  isCompact: false,
  isPaused: false,
  seedId: -1,
  isReversing: false,
  isSlipstreaming: false,
  oncomingBonus: false,
  isOverheated: false,
  rank: -1,
  rivalsCount: -1,
  lap: -1,
  totalLaps: -1,
  collisionsLeft: -1,
  damageMaxKmh: -1,
  countdownDigit: -1,
  hasPenalty: false,
  bannerText: '',
  bannerColor: '',
  kmh: -1,
  barLit: -1,
  checkEngineVisible: false,
  checkEngineBlink: false,
  bannerAlphaStep: -1,
  penaltyStep: -1,
  timerBlink: false,
  distStep: -1,
  heatPct: -1,
  scoreInt: -1,
  timeDec: -1,
  raceTimeTick: -1,
  finishDec: -1,
  bestLapTime: null
};

// Переиспользуемый объект позы на миникарте (0 аллокаций за кадр)
const _mapPose = { mapX: 0, mapY: 0, mapHeading: 0 };

// Кэш хромированных градиентов для крупных цифр HUD (создаётся 1 раз на размер и тему)
let chromeGradCtx = null;
const chromeGradCache = new Map();

// Кэш привязки счётчика FPS к реальным CSS-габаритам холста и кнопки звука на ПК
let desktopMuteBtnEl = null;
let cachedFpsLayoutKey = '';
let cachedDesktopFpsRightPad = 10;
let cachedDesktopFpsY = 30;

/**
 * Принудительно помечает кэш HUD устаревшим (например, при смене языка или параметров интерфейса)
 */
export function invalidateHudCache() {
  hudLayerForceDirty = true;
  fpsCachedValue = -1;
  cachedBannerMeasureKey = '';
}

/**
 * Привязывает (или создаёт при отсутствии в DOM) прозрачный верхний холст #hudCanvas поверх #gameCanvas
 */
function ensureHudOverlayCanvas(mainCanvas) {
  if (hudOverlayCanvas && hudOverlayCanvas.isConnected && hudOverlayCtx) {
    return true;
  }
  if (typeof document === 'undefined') return false;

  let el = document.getElementById('hudCanvas');
  if (!el && mainCanvas && mainCanvas.parentNode) {
    el = document.createElement('canvas');
    el.id = 'hudCanvas';
    mainCanvas.insertAdjacentElement('afterend', el);
  }
  if (!el) return false;

  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.width = '100%';
  el.style.height = '100%';
  el.style.pointerEvents = 'none';
  el.style.zIndex = '6';

  hudOverlayCanvas = el;
  hudOverlayCtx = el.getContext('2d');
  hudCanvasVisible = el.style.visibility !== 'hidden';
  hudLayerPhysW = 0;
  hudLayerPhysH = 0;
  return Boolean(hudOverlayCtx);
}

/**
 * Скрывает #hudCanvas из дерева композитинга в меню при выключенном счётчике FPS (0 затрат GPU)
 */
function setHudCanvasVisible(visible) {
  if (!hudOverlayCanvas || hudCanvasVisible === visible) return;
  hudCanvasVisible = visible;
  hudOverlayCanvas.style.visibility = visible ? 'visible' : 'hidden';
}

/**
 * Сверхбыстрое форматирование целых очков с разделителем разрядов без вызовов Intl / toLocaleString
 */
function formatScoreInt(n) {
  const str = String(Math.floor(Math.max(0, n)));
  const len = str.length;
  if (len <= 3) return str;
  const sep = getLang() === 'en' ? ',' : '\u00A0';
  const firstGroup = len % 3 || 3;
  let out = str.slice(0, firstGroup);
  for (let i = firstGroup; i < len; i += 3) {
    out += sep + str.slice(i, i + 3);
  }
  return out;
}

/**
 * Регистрирует логический прямоугольник виджета HUD для последующей точечной очистки
 */
function pushHudRect(x, y, w, h, logicalWidth) {
  if (_hudRectCount >= _hudRects.length) return;
  const rx = MathUtil.clamp(x, 0, logicalWidth);
  const ry = MathUtil.clamp(y, 0, LOGICAL_HEIGHT);
  const rx2 = MathUtil.clamp(x + w, 0, logicalWidth);
  const ry2 = MathUtil.clamp(y + h, 0, LOGICAL_HEIGHT);
  const slot = _hudRects[_hudRectCount++];
  slot.x = rx;
  slot.y = ry;
  slot.w = Math.max(0, rx2 - rx);
  slot.h = Math.max(0, ry2 - ry);
}

/**
 * Очищает на HiDPI-слое HUD только те физические области, где в прошлом кадре находились виджеты
 */
function clearPreviousHudRects(targetCtx, physW, physH) {
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (_prevPhysRectCount === 0) {
    targetCtx.clearRect(0, 0, physW, physH);
    _hadMinimapOnCanvas = false;
    _hadFpsOnCanvas = false;
    fpsCachedValue = -1;
    return;
  }
  for (let i = 0; i < _prevPhysRectCount; i++) {
    const r = _prevPhysRects[i];
    targetCtx.clearRect(r.px, r.py, r.pw, r.ph);
  }
}

/**
 * Сохраняет физические координаты текущих виджетов (с запасом 3px) для точечной очистки на следующем обновлении
 */
function snapshotHudPhysRects(scaleX, scaleY, physW, physH) {
  _prevPhysRectCount = _hudRectCount;
  for (let i = 0; i < _hudRectCount; i++) {
    const src = _hudRects[i];
    const dst = _prevPhysRects[i];
    const px = Math.max(0, Math.floor(src.x * scaleX) - 3);
    const py = Math.max(0, Math.floor(src.y * scaleY) - 3);
    const px2 = Math.min(physW, Math.ceil((src.x + src.w) * scaleX) + 3);
    const py2 = Math.min(physH, Math.ceil((src.y + src.h) * scaleY) + 3);
    dst.px = px;
    dst.py = py;
    dst.pw = Math.max(0, px2 - px);
    dst.ph = Math.max(0, py2 - py);
  }
}

/**
 * Построение контура прямоугольника со срезанными под 45° углами (chamfered arcade panel)
 */
function traceChamferRect(ctx, x, y, w, h, cut) {
  const c = Math.max(0, Math.min(cut, w * 0.42, h * 0.42));
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w - c, y);
  ctx.lineTo(x + w, y + c);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x + c, y + h);
  ctx.lineTo(x, y + h - c);
  ctx.lineTo(x, y + c);
  ctx.closePath();
}

/**
 * Общий хелпер отрисовки аркадной HUD-плашки со срезанными углами и двойной неоновой обводкой
 */
function drawHudCard(ctx, x, y, w, h, chamfer, fillColor, strokeColor = null, lineWidth = 1.5) {
  const c = Math.max(2, Math.min(chamfer, w * 0.36, h * 0.36));

  traceChamferRect(ctx, x, y, w, h, c);
  if (fillColor) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }

  if (strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.stroke();

    if (w >= 54 && h >= 28) {
      const inset = 3;
      traceChamferRect(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, Math.max(1.5, c - 2));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }
  }
}

/**
 * Добавляет наклонный параллелограмм-сегмент в текущий открытый путь (для пакетного fill())
 */
function traceSlantedBlock(ctx, x, y, w, h, skewPx) {
  ctx.moveTo(x + skewPx, y);
  ctx.lineTo(x + w + skewPx, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

/**
 * Заливка одиночного наклонного параллелограмма заданным цветом
 */
function fillSlantedBlock(ctx, x, y, w, h, skewPx, fillColor) {
  ctx.fillStyle = fillColor;
  ctx.beginPath();
  traceSlantedBlock(ctx, x, y, w, h, skewPx);
  ctx.fill();
}

/**
 * Возвращает закэшированный вертикальный хромированный градиент для крупных наклонных цифр HUD
 * в локальных координатах глифа [-fontPx * 0.82 .. 2].
 */
function getChromeTextGradient(ctx, fontPx, theme = 'chrome') {
  if (chromeGradCtx !== ctx) {
    chromeGradCtx = ctx;
    chromeGradCache.clear();
  }

  const sizePx = Math.round(fontPx);
  const key = `${theme}_${sizePx}`;
  const cached = chromeGradCache.get(key);
  if (cached) return cached;

  const grad = ctx.createLinearGradient(0, -sizePx * 0.82, 0, 2);
  if (theme === 'gold') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.38, '#fff3b0');
    grad.addColorStop(0.72, '#ffbe0b');
    grad.addColorStop(1.00, '#ff7b00');
  } else if (theme === 'cyan') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.42, '#90f8ff');
    grad.addColorStop(0.78, '#00f0ff');
    grad.addColorStop(1.00, '#0096c7');
  } else if (theme === 'green') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.42, '#b8ff9e');
    grad.addColorStop(0.78, '#39ff14');
    grad.addColorStop(1.00, '#1b8a08');
  } else if (theme === 'reverse') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.55, '#e2e8f0');
    grad.addColorStop(1.00, '#94a3b8');
  } else {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.45, '#e0faff');
    grad.addColorStop(0.54, '#ff7ab8');
    grad.addColorStop(1.00, '#ffe066');
  }

  if (chromeGradCache.size >= MAX_CHROME_GRADIENTS) {
    chromeGradCache.delete(chromeGradCache.keys().next().value);
  }
  chromeGradCache.set(key, grad);
  return grad;
}

/**
 * Отрисовка крупных аркадных цифр с матричным наклоном (-0.14) и закэшированным хромированным градиентом
 */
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

/**
 * Пакетная отрисовка сегментированной шкалы температуры и перегрева двигателя
 */
function drawEngineHeatMeter(ctx, x, textY, barY, width) {
  ctx.fillStyle = state.isOverheated ? '#ff2a85' : '#00f0ff';
  ctx.font = `800 10.5px ${UI_FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText(
    state.isOverheated ? t('hudOverheat') : t('hudEngineTemp', { pct: Math.round(state.engineHeat) }),
    x,
    textY
  );

  const segCount = 14;
  const gap = 2.2;
  const skew = 2.2;
  const step = (width - skew - gap * (segCount - 1)) / segCount;
  const stride = step + gap;
  const heatRatio = MathUtil.clamp(state.engineHeat / 100, 0, 1);
  const litSegs = Math.round(heatRatio * segCount);

  if (litSegs < segCount) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.13)';
    ctx.beginPath();
    for (let i = litSegs; i < segCount; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }

  if (litSegs <= 0) return;

  if (state.isOverheated) {
    ctx.fillStyle = '#ff2a85';
    ctx.beginPath();
    for (let i = 0; i < litSegs; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
    return;
  }

  const cyanEnd = Math.min(litSegs, segCount - 6);
  if (cyanEnd > 0) {
    ctx.fillStyle = '#00f0ff';
    ctx.beginPath();
    for (let i = 0; i < cyanEnd; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }

  const amberEnd = Math.min(litSegs, segCount - 3);
  if (amberEnd > cyanEnd) {
    ctx.fillStyle = '#ffbe0b';
    ctx.beginPath();
    for (let i = cyanEnd; i < amberEnd; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }

  if (litSegs > amberEnd) {
    ctx.fillStyle = '#ff2a85';
    ctx.beginPath();
    for (let i = amberEnd; i < litSegs; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }
}

/**
 * Векторная иконка Check Engine (ISO 7000 / MIL)
 */
function drawCheckEngineIcon(ctx, cx, cy, scale, isLit) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  const strokeColor = isLit ? '#ffaa00' : 'rgba(255, 130, 0, 0.42)';
  const fillColor = isLit ? 'rgba(255, 158, 0, 0.26)' : 'rgba(255, 110, 0, 0.08)';

  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = fillColor;
  ctx.lineWidth = 1.55;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.moveTo(-7.8, -3.0);
  ctx.lineTo(-5.8, -4.0);
  ctx.lineTo(3.6, -4.0);
  ctx.lineTo(5.2, -2.0);
  ctx.lineTo(7.4, -2.0);
  ctx.lineTo(7.4, -0.4);
  ctx.lineTo(9.2, -0.4);
  ctx.lineTo(9.2, -2.4);
  ctx.lineTo(11.0, -2.4);
  ctx.lineTo(11.0, 5.2);
  ctx.lineTo(9.2, 5.2);
  ctx.lineTo(9.2, 3.2);
  ctx.lineTo(7.4, 3.2);
  ctx.lineTo(7.4, 5.2);
  ctx.lineTo(-2.8, 5.2);
  ctx.lineTo(-5.2, 3.2);
  ctx.lineTo(-7.8, 3.2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-4.6, -6.2);
  ctx.lineTo(2.4, -6.2);
  ctx.moveTo(-1.1, -6.2);
  ctx.lineTo(-1.1, -4.0);

  ctx.moveTo(-10.6, -2.6);
  ctx.lineTo(-10.6, 3.8);
  ctx.moveTo(-10.6, 0.6);
  ctx.lineTo(-7.8, 0.6);
  ctx.stroke();

  ctx.restore();
}

/**
 * Интерполяция позиции и направления на миникарте по мировой координате Z
 */
function getInterpolatedMapPose(worldZ) {
  const seg = findSegment(worldZ);
  if (!seg || state.trackLength <= 0) return null;
  const segments = state.segments;
  const nextSeg = segments[(seg.index + 1) % segments.length];
  const t = MathUtil.percentRemaining(worldZ, SEGMENT_LENGTH);

  _mapPose.mapX = MathUtil.lerp(seg.mapX, nextSeg.mapX, t);
  _mapPose.mapY = MathUtil.lerp(seg.mapY, nextSeg.mapY, t);
  const dAngle = Math.atan2(
    Math.sin(nextSeg.mapHeading - seg.mapHeading),
    Math.cos(nextSeg.mapHeading - seg.mapHeading)
  );
  _mapPose.mapHeading = seg.mapHeading + dAngle * t;
  return _mapPose;
}

/**
 * Однократная отрисовка статической подложки и плавного контура кольцевой трассы в физическом HiDPI-разрешении
 */
function buildCircuitMinimapCache(boxSize, isCompact, cachePhysW, cachePhysH) {
  if (!minimapCacheCanvas) {
    minimapCacheCanvas = document.createElement('canvas');
  }
  minimapCacheCanvas.width = cachePhysW;
  minimapCacheCanvas.height = cachePhysH;
  const mctx = minimapCacheCanvas.getContext('2d');
  if (!mctx) return;

  const segments = state.segments;
  const pad = isCompact ? 16 : 20;
  const mapSize = boxSize - pad * 2;
  const offsetX = pad;
  const offsetY = pad - 3;

  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.clearRect(0, 0, cachePhysW, cachePhysH);
  mctx.setTransform(cachePhysW / boxSize, 0, 0, cachePhysH / boxSize, 0, 0);

  drawHudCard(mctx, 1, 1, boxSize - 2, boxSize - 2, 10, 'rgba(13, 2, 33, 0.82)', 'rgba(57, 255, 20, 0.60)', 1.5);

  mctx.strokeStyle = 'rgba(255, 42, 133, 0.48)';
  mctx.lineWidth = isCompact ? 6 : 7;
  mctx.lineJoin = 'round';
  mctx.lineCap = 'round';
  mctx.beginPath();
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const px = offsetX + s.mapX * mapSize;
    const py = offsetY + s.mapY * mapSize;
    if (i === 0) mctx.moveTo(px, py);
    else mctx.lineTo(px, py);
  }
  mctx.closePath();
  mctx.stroke();

  mctx.strokeStyle = '#00f0ff';
  mctx.lineWidth = isCompact ? 2.8 : 3.2;
  mctx.stroke();

  mctx.strokeStyle = '#ffbe0b';
  mctx.beginPath();
  let inSharpArc = false;
  for (let i = 0; i < segments.length; i++) {
    const s1 = segments[i];
    if (Math.abs(s1.curve) > SHARP_CURVE_THRESHOLD) {
      const s2 = segments[(i + 1) % segments.length];
      if (!inSharpArc) {
        mctx.moveTo(offsetX + s1.mapX * mapSize, offsetY + s1.mapY * mapSize);
        inSharpArc = true;
      }
      mctx.lineTo(offsetX + s2.mapX * mapSize, offsetY + s2.mapY * mapSize);
    } else {
      inSharpArc = false;
    }
  }
  mctx.stroke();

  const startSeg = segments[0];
  const sx = offsetX + startSeg.mapX * mapSize;
  const sy = offsetY + startSeg.mapY * mapSize;
  mctx.fillStyle = '#39ff14';
  mctx.beginPath();
  mctx.arc(sx, sy, 4.0, 0, Math.PI * 2);
  mctx.fill();
  mctx.strokeStyle = '#ffffff';
  mctx.lineWidth = 1.2;
  mctx.stroke();

  mctx.fillStyle = '#a992d1';
  mctx.font = `800 9px ${UI_FONT}`;
  mctx.textAlign = 'center';
  mctx.textBaseline = 'alphabetic';
  mctx.fillText(t('hudTrackNum', { seed: state.circuitSeedId }), boxSize * 0.5, boxSize - 7);
}

/**
 * Отрисовка миникарты и динамических маркеров гонщиков в нативном разрешении #hudCanvas.
 * Очищает и обновляет только свой компактный квадрат в левом нижнем углу, не затрагивая плашки HUD.
 */
function renderCircuitMinimapDirect(targetCtx, isCompact, scaleX, scaleY, physW, physH) {
  if (state.gameMode !== 'circuit' || !state.segments.length) return;

  const boxSize = isCompact ? 126 : 152;
  const boxX = 14;
  const boxY = LOGICAL_HEIGHT - boxSize - 14;
  const pad = isCompact ? 16 : 20;
  const mapSize = boxSize - pad * 2;
  const offsetX = boxX + pad;
  const offsetY = boxY + pad - 3;

  const cachePhysW = Math.max(64, Math.round(boxSize * scaleX));
  const cachePhysH = Math.max(64, Math.round(boxSize * scaleY));
  const cacheKey = `${state.circuitSeedId}_${cachePhysW}_${cachePhysH}_${isCompact ? 1 : 0}_${getLang()}`;
  if (!minimapCacheCanvas || state.minimapCacheKey !== cacheKey) {
    buildCircuitMinimapCache(boxSize, isCompact, cachePhysW, cachePhysH);
    state.minimapCacheKey = cacheKey;
  }

  const px = Math.max(0, Math.floor((boxX - 2) * scaleX));
  const py = Math.max(0, Math.floor((boxY - 2) * scaleY));
  const pw = Math.min(physW - px, Math.ceil((boxSize + 4) * scaleX));
  const ph = Math.min(physH - py, Math.ceil((boxSize + 4) * scaleY));

  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (_hadMinimapOnCanvas) {
    targetCtx.clearRect(_minimapPrevRect.px, _minimapPrevRect.py, _minimapPrevRect.pw, _minimapPrevRect.ph);
  }
  targetCtx.clearRect(px, py, pw, ph);
  _minimapPrevRect.px = px;
  _minimapPrevRect.py = py;
  _minimapPrevRect.pw = pw;
  _minimapPrevRect.ph = ph;
  _hadMinimapOnCanvas = true;

  if (minimapCacheCanvas) {
    targetCtx.drawImage(minimapCacheCanvas, Math.round(boxX * scaleX), Math.round(boxY * scaleY));
  }

  targetCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const rivals = state.rivals;
  targetCtx.strokeStyle = '#090218';
  targetCtx.lineWidth = 1;
  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    const rPose = getInterpolatedMapPose(r.z);
    if (!rPose) continue;
    const rx = offsetX + rPose.mapX * mapSize;
    const ry = offsetY + rPose.mapY * mapSize;
    targetCtx.fillStyle = r.primary;
    targetCtx.beginPath();
    targetCtx.arc(rx, ry, 3.0, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.stroke();
  }

  const pPose = getInterpolatedMapPose(getPlayerWorldZ());
  if (pPose) {
    const posX = offsetX + pPose.mapX * mapSize;
    const posY = offsetY + pPose.mapY * mapSize;
    const cosH = Math.cos(pPose.mapHeading);
    const sinH = Math.sin(pPose.mapHeading);

    // Аналитический поворот вершин стрелки игрока без накладных расходов ctx.save/translate/rotate/restore
    targetCtx.fillStyle = '#ffffff';
    targetCtx.strokeStyle = '#ff2a85';
    targetCtx.lineWidth = 1.6;
    targetCtx.beginPath();
    targetCtx.moveTo(posX + 6.0 * cosH, posY + 6.0 * sinH);
    targetCtx.lineTo(posX - 4.2 * cosH + 4.2 * sinH, posY - 4.2 * sinH - 4.2 * cosH);
    targetCtx.lineTo(posX - 2.4 * cosH, posY - 2.4 * sinH);
    targetCtx.lineTo(posX - 4.2 * cosH - 4.2 * sinH, posY - 4.2 * sinH + 4.2 * cosH);
    targetCtx.closePath();
    targetCtx.fill();
    targetCtx.stroke();
  }
}

/**
 * Компактный счётчик кадров (FPS) на HiDPI-холсте: перерисовывается только при смене значения FPS (≤ 4 раза/сек)
 */
function renderFpsCounter(targetCtx, mainCanvas, scaleX, scaleY, physW, physH) {
  if (!state.settings.showFps) return;

  const fps = Math.max(0, state.fpsValue || 0);
  const boxW = 78;
  const boxH = 22;

  let boxX = state.logicalWidth - boxW - 14;
  let boxY = 14;

  if (!state.cachedIsTouch) {
    if (!desktopMuteBtnEl && typeof document !== 'undefined') {
      desktopMuteBtnEl = document.getElementById('desktop-mute-btn');
    }
    const cssW = state.viewportCssW || (mainCanvas && mainCanvas.clientWidth) || state.logicalWidth;
    const cssH = state.viewportCssH || (mainCanvas && mainCanvas.clientHeight) || LOGICAL_HEIGHT;
    const btnW = desktopMuteBtnEl ? desktopMuteBtnEl.offsetWidth : 0;
    const btnH = desktopMuteBtnEl ? desktopMuteBtnEl.offsetHeight : 0;
    const layoutKey = `${cssW}_${cssH}_${state.logicalWidth}_${btnW}_${btnH}`;
    if (layoutKey !== cachedFpsLayoutKey) {
      cachedFpsLayoutKey = layoutKey;
      const cssScaleX = state.logicalWidth / Math.max(1, cssW);
      const cssScaleY = LOGICAL_HEIGHT / Math.max(1, cssH);

      if (desktopMuteBtnEl && btnH > 0) {
        const btnBottomCss = desktopMuteBtnEl.offsetTop + btnH;
        const btnRightCss = Math.max(0, cssW - (desktopMuteBtnEl.offsetLeft + btnW));
        cachedDesktopFpsY = Math.round((btnBottomCss + 6) * cssScaleY);
        cachedDesktopFpsRightPad = Math.round(btnRightCss * cssScaleX);
      } else {
        cachedDesktopFpsY = Math.round(44 * cssScaleY);
        cachedDesktopFpsRightPad = Math.round(10 * cssScaleX);
      }
    }
    boxX = state.logicalWidth - boxW - cachedDesktopFpsRightPad;
    boxY = cachedDesktopFpsY;
  }

  const scaleKey = `${boxX}_${boxY}_${physW}_${physH}`;
  if (_hadFpsOnCanvas && fpsCachedValue === fps && fpsCachedScaleKey === scaleKey) {
    return;
  }

  fpsCachedValue = fps;
  fpsCachedScaleKey = scaleKey;

  const px = Math.max(0, Math.floor((boxX - 3) * scaleX));
  const py = Math.max(0, Math.floor((boxY - 3) * scaleY));
  const pw = Math.min(physW - px, Math.ceil((boxW + 6) * scaleX));
  const ph = Math.min(physH - py, Math.ceil((boxH + 6) * scaleY));

  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  if (_hadFpsOnCanvas) {
    targetCtx.clearRect(_fpsPrevRect.px, _fpsPrevRect.py, _fpsPrevRect.pw, _fpsPrevRect.ph);
  }
  targetCtx.clearRect(px, py, pw, ph);
  _fpsPrevRect.px = px;
  _fpsPrevRect.py = py;
  _fpsPrevRect.pw = pw;
  _fpsPrevRect.ph = ph;
  _hadFpsOnCanvas = true;

  const fpsColor = fps >= 50 ? '#39ff14' : (fps >= 30 ? '#ffbe0b' : '#ff2a85');
  targetCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  if ('fontVariantNumeric' in targetCtx) {
    targetCtx.fontVariantNumeric = 'tabular-nums';
  }
  drawHudCard(targetCtx, boxX, boxY, boxW, boxH, 5, 'rgba(13, 2, 33, 0.82)', 'rgba(184, 163, 224, 0.48)', 1.1);

  targetCtx.font = `800 11px ${UI_FONT}`;
  targetCtx.textAlign = 'left';
  targetCtx.textBaseline = 'middle';
  targetCtx.fillStyle = '#b8a3e0';
  targetCtx.fillText('FPS', boxX + 8, boxY + boxH * 0.5 + 0.5);

  targetCtx.textAlign = 'right';
  targetCtx.fillStyle = fpsColor;
  targetCtx.fillText(`${fps}`, boxX + boxW - 8, boxY + boxH * 0.5 + 0.5);
}

/**
 * Пакетная сегментированная шкала спидометра из 22 наклонных делений
 */
function renderSegmentedSpeedBar(ctx, barX, barY, barW, barH, barFillRatio, damageMaxKmh, isReversing) {
  const segCount = SPEEDO_SEGMENTS;
  const gap = 2.0;
  const skew = 3.2;
  const segW = (barW - skew - gap * (segCount - 1)) / segCount;
  const stride = segW + gap;

  const litCount = Math.round(barFillRatio * segCount);
  const allowedRatio = MathUtil.clamp(damageMaxKmh / BASE_MAX_KMH, 0, 1);
  const allowedCount = isReversing ? segCount : Math.ceil(allowedRatio * segCount);
  const litEnd = Math.min(litCount, allowedCount);

  if (litEnd > 0) {
    if (isReversing) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let i = 0; i < litEnd; i++) {
        traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
      }
      ctx.fill();
    } else {
      const cyanEnd = Math.min(litEnd, 12);
      if (cyanEnd > 0) {
        ctx.fillStyle = '#00f0ff';
        ctx.beginPath();
        for (let i = 0; i < cyanEnd; i++) {
          traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
        }
        ctx.fill();
      }
      const amberEnd = Math.min(litEnd, 18);
      if (amberEnd > cyanEnd) {
        ctx.fillStyle = '#ffbe0b';
        ctx.beginPath();
        for (let i = cyanEnd; i < amberEnd; i++) {
          traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
        }
        ctx.fill();
      }
      if (litEnd > amberEnd) {
        ctx.fillStyle = '#ff2a85';
        ctx.beginPath();
        for (let i = amberEnd; i < litEnd; i++) {
          traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
        }
        ctx.fill();
      }
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.beginPath();
    const glossShift = skew * 0.72;
    const glossSkew = skew * 0.28;
    for (let i = 0; i < litEnd; i++) {
      traceSlantedBlock(ctx, barX + i * stride + glossShift, barY, segW, 2.0, glossSkew);
    }
    ctx.fill();
  }

  if (litEnd < allowedCount) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    for (let i = litEnd; i < allowedCount; i++) {
      traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
    }
    ctx.fill();
  }

  if (!isReversing && allowedCount < segCount) {
    ctx.fillStyle = 'rgba(255, 34, 88, 0.42)';
    ctx.beginPath();
    for (let i = allowedCount; i < segCount; i++) {
      traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
    }
    ctx.fill();
  }

  if (!isReversing && allowedRatio < 1) {
    const limitX = barX + allowedCount * stride - gap * 0.5;
    fillSlantedBlock(ctx, limitX - 1.5, barY - 2, 3.0, barH + 4, skew, '#ff2a55');
    fillSlantedBlock(ctx, limitX - 0.5, barY - 1, 1.0, barH + 2, skew, '#ffffff');
  }
}

/**
 * Отрисовка текстовых виджетов и спидометра в кэш-слой HUD (без миникарты, которая рисуется напрямую)
 */
function drawPlayingHudWidgets(
  ctx,
  logicalWidth,
  isCompact,
  isReversing,
  kmh,
  damageMaxKmh,
  barFillRatio,
  oncomingBonus,
  countdownDigit,
  hasPenaltyFlash,
  timerBlink,
  checkEngineBlink
) {
  _hudRectCount = 0;

  ctx.globalAlpha = 1;
  ctx.textBaseline = 'alphabetic';
  if ('fontVariantNumeric' in ctx) {
    ctx.fontVariantNumeric = 'tabular-nums';
  }

  if (state.gameMode === 'circuit') {
    const leftBoxW = isCompact ? 186 : 218;
    drawHudCard(ctx, 14, 14, leftBoxW, 76, 9, 'rgba(13, 2, 33, 0.82)', 'rgba(57, 255, 20, 0.62)', 1.6);

    ctx.fillStyle = '#39ff14';
    ctx.font = `800 10.5px ${UI_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(t('hudPosition'), 25, 32);

    const totalRacers = state.rivals.length + 1;
    drawChromeSkewText(
      ctx,
      `${state.playerRank} / ${totalRacers}`,
      25,
      58,
      23,
      'left',
      state.playerRank === 1 ? 'gold' : 'cyan'
    );

    const displayLap = Math.min(state.circuitTotalLaps, Math.max(1, state.circuitCurrentLap));
    ctx.fillStyle = '#00f0ff';
    ctx.font = `800 12px ${UI_FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(t('hudLap', { cur: displayLap, total: state.circuitTotalLaps }), 14 + leftBoxW - 11, 56);

    ctx.fillStyle = '#ffd6e7';
    ctx.font = `700 11.5px ${UI_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(t('hudDistance', { km: (state.distanceMeters / 1000).toFixed(2) }), 25, 78);

    let leftBottomY = 90;
    let nextLeftPanelY = 98;

    if (state.isSlipstreaming) {
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 24, 6, 'rgba(57, 255, 20, 0.92)', '#d8ffcb', 1);
      ctx.fillStyle = '#0b1c08';
      ctx.font = `900 11px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudSlipstream'), 14 + leftBoxW * 0.5, nextLeftPanelY + 16);
      ctx.textAlign = 'left';
      leftBottomY = nextLeftPanelY + 24;
      nextLeftPanelY += 30;
    }

    if (state.difficulty === 'hardcore') {
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 39, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5);
      drawEngineHeatMeter(ctx, 25, nextLeftPanelY + 16, nextLeftPanelY + 23, leftBoxW - 22);
      leftBottomY = nextLeftPanelY + 39;
    }

    pushHudRect(10, 10, leftBoxW + 8, leftBottomY - 6, logicalWidth);

    const centerW = isCompact ? 170 : 190;
    drawHudCard(
      ctx,
      logicalWidth * 0.5 - centerW * 0.5,
      14,
      centerW,
      72,
      10,
      'rgba(13, 2, 33, 0.84)',
      state.raceFinishCountdown > 0 ? '#ffbe0b' : '#39ff14',
      2
    );

    ctx.fillStyle = state.raceFinishCountdown > 0 ? '#ffbe0b' : '#39ff14';
    ctx.font = `800 10.5px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      state.raceFinishCountdown > 0
        ? t('hudFinishIn', { sec: state.raceFinishCountdown.toFixed(1) })
        : t('hudRaceTime'),
      logicalWidth * 0.5,
      30
    );

    drawChromeSkewText(
      ctx,
      formatRaceTime(state.raceElapsedTime),
      logicalWidth * 0.5,
      57,
      isCompact ? 22 : 24,
      'center',
      state.raceFinishCountdown > 0 ? 'gold' : 'cyan'
    );

    ctx.fillStyle = '#ffbe0b';
    ctx.font = `700 10px ${UI_FONT}`;
    ctx.textAlign = 'center';
    const bestLapStr = state.bestLapTime !== null ? formatRaceTime(state.bestLapTime) : '--:--.--';
    ctx.fillText(t('hudBestLap', { time: bestLapStr }), logicalWidth * 0.5, 76);

    let centerBottomY = 86;
    if (countdownDigit > 0) {
      drawHudCard(ctx, logicalWidth * 0.5 - 70, 108, 140, 62, 12, 'rgba(13, 2, 33, 0.88)', '#ffbe0b', 2.5);

      drawChromeSkewText(
        ctx,
        `${countdownDigit}`,
        logicalWidth * 0.5,
        151,
        38,
        'center',
        countdownDigit === 1 ? 'green' : 'gold'
      );
      centerBottomY = 170;
    }

    pushHudRect(logicalWidth * 0.5 - centerW * 0.5 - 5, 10, centerW + 10, centerBottomY - 5, logicalWidth);
  } else {
    const leftPanelW = 218;
    const innerPad = 12;
    const innerW = leftPanelW - innerPad * 2;

    drawHudCard(ctx, 14, 14, leftPanelW, 76, 9, 'rgba(13, 2, 33, 0.78)', 'rgba(0, 240, 255, 0.56)', 1.6);

    ctx.fillStyle = '#00f0ff';
    ctx.font = `800 10.5px ${UI_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(t('hudScore'), 14 + innerPad, 32);

    drawChromeSkewText(
      ctx,
      formatScoreInt(state.score),
      14 + innerPad,
      58,
      24,
      'left',
      'cyan'
    );

    ctx.fillStyle = '#ffd6e7';
    ctx.font = `700 12px ${UI_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(t('hudDistance', { km: (state.distanceMeters / 1000).toFixed(2) }), 14 + innerPad, 78);

    let leftBottomY = 90;

    if (oncomingBonus) {
      drawHudCard(ctx, 14, 98, 166, 26, 6, 'rgba(255, 190, 11, 0.94)', '#fff3b0', 1);
      ctx.fillStyle = '#140326';
      ctx.font = `900 12px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudOncoming2x'), 97, 115);
      ctx.textAlign = 'left';
      leftBottomY = 124;
    }

    if (state.difficulty === 'hardcore') {
      const panelY = oncomingBonus ? 132 : 98;
      drawHudCard(ctx, 14, panelY, leftPanelW, 67, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5);

      ctx.fillStyle = '#ffbe0b';
      ctx.font = `800 10.5px ${UI_FONT}`;
      ctx.fillText(
        t('hudDurability', { cur: state.collisionsLeft, max: MAX_HARDCORE_COLLISIONS }),
        14 + innerPad,
        panelY + 18
      );

      const cellGap = 5;
      const cellSkew = 3.0;
      const cellW = (innerW - cellSkew - cellGap * Math.max(0, MAX_HARDCORE_COLLISIONS - 1)) / Math.max(1, MAX_HARDCORE_COLLISIONS);
      const cellStride = cellW + cellGap;
      const litDur = MathUtil.clamp(state.collisionsLeft, 0, MAX_HARDCORE_COLLISIONS);

      if (litDur > 0) {
        ctx.fillStyle = state.collisionsLeft <= 2 ? '#ffbe0b' : '#39ff14';
        ctx.beginPath();
        for (let i = 0; i < litDur; i++) {
          traceSlantedBlock(ctx, 14 + innerPad + i * cellStride, panelY + 24, cellW, 8, cellSkew);
        }
        ctx.fill();
      }
      if (litDur < MAX_HARDCORE_COLLISIONS) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.beginPath();
        for (let i = litDur; i < MAX_HARDCORE_COLLISIONS; i++) {
          traceSlantedBlock(ctx, 14 + innerPad + i * cellStride, panelY + 24, cellW, 8, cellSkew);
        }
        ctx.fill();
      }

      drawEngineHeatMeter(ctx, 14 + innerPad, panelY + 47, panelY + 52, innerW);
      leftBottomY = panelY + 67;
    }

    pushHudRect(10, 10, leftPanelW + 8, leftBottomY - 6, logicalWidth);

    const isLowTime = state.timeLeft <= 10.0;
    drawHudCard(
      ctx,
      logicalWidth * 0.5 - 80,
      14,
      160,
      68,
      10,
      hasPenaltyFlash
        ? 'rgba(170, 12, 58, 0.92)'
        : (isLowTime ? 'rgba(120, 8, 45, 0.88)' : 'rgba(13, 2, 33, 0.82)'),
      hasPenaltyFlash ? '#ff4d8d' : (isLowTime ? '#ff2a85' : '#ffbe0b'),
      hasPenaltyFlash ? 2.5 : 2
    );

    ctx.fillStyle = hasPenaltyFlash ? '#ffffff' : (isLowTime ? '#ffd6e7' : '#ffbe0b');
    ctx.font = `800 10.5px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(t('hudTime'), logicalWidth * 0.5, 31);

    drawChromeSkewText(
      ctx,
      state.timeLeft.toFixed(1),
      logicalWidth * 0.5,
      67,
      32,
      'center',
      timerBlink ? 'gold' : 'chrome'
    );

    let centerBottomY = 82;
    if (hasPenaltyFlash) {
      const prevA = ctx.globalAlpha;
      ctx.globalAlpha = Math.min(1, state.timePenaltyFlash * 1.4);
      drawHudCard(ctx, logicalWidth * 0.5 - 48, 86, 96, 22, 5, '#ff2a85', '#ffd6e7', 1);
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 13px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudPenaltySec', { sec: Math.round(COLLISION_TIME_PENALTY) }), logicalWidth * 0.5, 101);
      ctx.globalAlpha = prevA;
      centerBottomY = 108;
    }

    pushHudRect(logicalWidth * 0.5 - 86, 10, 172, centerBottomY - 5, logicalWidth);
  }

  // Правый нижний угол: аркадный цифровой спидометр
  const speedoW = 198;
  const speedoH = 82;
  const speedoX = logicalWidth - speedoW - 14;
  const speedoY = LOGICAL_HEIGHT - speedoH - 14;

  drawHudCard(
    ctx,
    speedoX,
    speedoY,
    speedoW,
    speedoH,
    11,
    'rgba(13, 2, 33, 0.86)',
    isReversing ? 'rgba(255, 255, 255, 0.80)' : 'rgba(255, 42, 133, 0.65)',
    1.6
  );

  const badgeX = speedoX + 12;
  const badgeW = 58;

  if (isReversing) {
    drawHudCard(ctx, badgeX, speedoY + 15, 28, 30, 5, '#ffffff', null, 1);
    ctx.fillStyle = '#0d0221';
    ctx.font = `900 19px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText('R', badgeX + 14, speedoY + 37);
  } else if (damageMaxKmh < BASE_MAX_KMH) {
    drawHudCard(
      ctx,
      badgeX,
      speedoY + 10,
      badgeW,
      17,
      4,
      'rgba(255, 42, 95, 0.25)',
      'rgba(255, 77, 120, 0.78)',
      1
    );

    ctx.fillStyle = '#ff6b93';
    ctx.font = `800 10px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(`MAX ${damageMaxKmh}`, badgeX + badgeW * 0.5, speedoY + 22);

    if (state.gameMode !== 'circuit' && state.visualDamage >= 3) {
      const lampY = speedoY + 30;
      const lampH = 22;
      drawHudCard(
        ctx,
        badgeX,
        lampY,
        badgeW,
        lampH,
        4,
        checkEngineBlink ? 'rgba(255, 145, 0, 0.20)' : 'rgba(255, 110, 0, 0.06)',
        checkEngineBlink ? 'rgba(255, 174, 0, 0.85)' : 'rgba(255, 130, 0, 0.30)',
        1
      );
      drawCheckEngineIcon(ctx, badgeX + badgeW * 0.5, lampY + lampH * 0.5 + 0.5, 1.12, checkEngineBlink);
    }
  }

  drawChromeSkewText(
    ctx,
    `${kmh}`,
    logicalWidth - 64,
    LOGICAL_HEIGHT - 46,
    34,
    'right',
    isReversing ? 'reverse' : 'chrome'
  );

  ctx.fillStyle = isReversing ? '#ffffff' : '#00f0ff';
  ctx.font = `800 12.5px ${UI_FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(t('hudKmh'), logicalWidth - 22, LOGICAL_HEIGHT - 46);

  const barX = speedoX + 13;
  const barY = LOGICAL_HEIGHT - 32;
  const barW = speedoW - 26;
  const barH = 11;

  renderSegmentedSpeedBar(ctx, barX, barY, barW, barH, barFillRatio, damageMaxKmh, isReversing);
  pushHudRect(speedoX - 4, speedoY - 4, speedoW + 8, speedoH + 8, logicalWidth);

  // Центральный аркадный баннер уведомлений с кэшированным измерением ширины текста
  if (state.bannerTimer > 0 && state.bannerText) {
    const alpha = Math.min(1, state.bannerTimer * 2);
    const maxBannerW = logicalWidth - 48;
    const bannerY = 224;
    const fontPx = isCompact ? 18 : 22;
    const bannerFont = `900 ${fontPx}px ${UI_FONT}`;

    ctx.globalAlpha = alpha;
    ctx.font = bannerFont;
    ctx.textAlign = 'center';

    const measureKey = `${fontPx}_${state.bannerText}`;
    if (measureKey !== cachedBannerMeasureKey) {
      cachedBannerMeasureKey = measureKey;
      cachedBannerMeasuredW = ctx.measureText(state.bannerText).width;
    }

    const measuredW = Math.min(maxBannerW, cachedBannerMeasuredW);
    const pillW = measuredW + 34;
    const pillH = isCompact ? 32 : 36;
    const pillX = logicalWidth * 0.5 - pillW * 0.5;
    const pillY = bannerY - pillH * 0.68;

    drawHudCard(
      ctx,
      pillX,
      pillY,
      pillW,
      pillH,
      8,
      'rgba(13, 2, 33, 0.84)',
      state.bannerColor,
      1.5
    );

    ctx.save();
    ctx.transform(1, 0, -0.10, 1, logicalWidth * 0.5, bannerY);
    ctx.fillStyle = '#140326';
    ctx.fillText(state.bannerText, 2, 2, maxBannerW);
    ctx.fillStyle = state.bannerColor;
    ctx.fillText(state.bannerText, 0, 0, maxBannerW);
    ctx.restore();

    ctx.globalAlpha = 1;
    pushHudRect(pillX - 6, pillY - 6, pillW + 12, pillH + 12, logicalWidth);
  }
}

/**
 * Основная отрисовка HUD поверх игровой сцены:
 * - рисуется в отдельный прозрачный холст #hudCanvas в точном физическом разрешении экрана (CSS × DPR),
 *   полностью устраняя мыло от апскейла 540p и пикселизацию от сниженного renderScale на Low/Medium;
 * - плашки перерисовываются только при изменении цифр (0 вызовов drawImage на остальных кадрах).
 */
export function renderHUD(ctx) {
  const logicalWidth = state.logicalWidth;
  const mainCanvas = ctx.canvas;
  const profile = getActiveRenderProfile();

  if (!ensureHudOverlayCanvas(mainCanvas)) {
    return;
  }

  const wantVisible = state.gameState === STATE.PLAYING || Boolean(state.settings.showFps);
  if (!wantVisible) {
    if (_hudHasContent) {
      hudOverlayCtx.setTransform(1, 0, 0, 1, 0, 0);
      hudOverlayCtx.clearRect(0, 0, hudLayerPhysW, hudLayerPhysH);
      _prevPhysRectCount = 0;
      _hadMinimapOnCanvas = false;
      _hadFpsOnCanvas = false;
      _hudHasContent = false;
      _wasPlayingActive = false;
      fpsCachedValue = -1;
    }
    setHudCanvasVisible(false);
    hudLayerForceDirty = true;
    return;
  }

  setHudCanvasVisible(true);

  const cssW = state.viewportCssW || (mainCanvas && mainCanvas.clientWidth) || logicalWidth;
  const cssH = state.viewportCssH || (mainCanvas && mainCanvas.clientHeight) || LOGICAL_HEIGHT;
  const rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const maxDpr = (profile.tier === 'low' && state.cachedIsTouch) ? 2.0 : 3.0;
  const effDpr = Math.min(rawDpr, maxDpr);
  const physW = Math.max(240, Math.round(cssW * effDpr));
  const physH = Math.max(135, Math.round(cssH * effDpr));
  const scaleX = physW / Math.max(1, logicalWidth);
  const scaleY = physH / LOGICAL_HEIGHT;

  if (hudLayerPhysW !== physW || hudLayerPhysH !== physH) {
    hudOverlayCanvas.width = physW;
    hudOverlayCanvas.height = physH;
    hudLayerPhysW = physW;
    hudLayerPhysH = physH;
    _prevPhysRectCount = 0;
    _hadMinimapOnCanvas = false;
    _hadFpsOnCanvas = false;
    _hudHasContent = false;
    hudLayerForceDirty = true;
    fpsCachedValue = -1;
  }

  if (state.gameState !== STATE.PLAYING) {
    if (_wasPlayingActive) {
      hudOverlayCtx.setTransform(1, 0, 0, 1, 0, 0);
      hudOverlayCtx.clearRect(0, 0, physW, physH);
      _prevPhysRectCount = 0;
      _hadMinimapOnCanvas = false;
      _hadFpsOnCanvas = false;
      _wasPlayingActive = false;
      fpsCachedValue = -1;
    }
    renderFpsCounter(hudOverlayCtx, mainCanvas, scaleX, scaleY, physW, physH);
    _hudHasContent = true;
    hudLayerForceDirty = true;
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

  const hudIntervalMs = profile.hudUpdateIntervalMs !== undefined ? profile.hudUpdateIntervalMs : 16;
  const reduceMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  const isCompact = state.cachedIsTouch || logicalWidth <= 780;
  const lang = getLang();

  const input = state.input;
  const isReversing =
    state.raceCountdownTimer <= 0 &&
    (state.speed < -2 || (input.down && !input.up && state.speed <= 2));
  const kmh = Math.round((Math.abs(state.speed) / MAX_SPEED) * BASE_MAX_KMH);
  const damageMaxKmh = getCurrentMaxAllowedKmh();
  const barFillRatio = isReversing
    ? MathUtil.clamp(Math.abs(state.speed) / MAX_REVERSE_SPEED, 0, 1)
    : MathUtil.clamp(state.speed / MAX_SPEED, 0, 1);
  const barLitCount = Math.round(barFillRatio * SPEEDO_SEGMENTS);

  const checkEngineVisible = !isReversing && damageMaxKmh < BASE_MAX_KMH && state.gameMode !== 'circuit' && state.visualDamage >= 3;
  const engineBlinkPeriod = reduceMotion ? 600 : 260;
  const checkEngineBlink = checkEngineVisible && (Math.floor(state.animClockMs / engineBlinkPeriod) % 2 === 0);

  const oncomingBonus = state.gameMode !== 'circuit' && isOncomingBonusActive();
  const displayLap = Math.min(state.circuitTotalLaps, Math.max(1, state.circuitCurrentLap));
  const countdownDigit = state.gameMode === 'circuit' && state.raceCountdownTimer > 0
    ? Math.max(1, Math.ceil((state.raceCountdownTimer / GAME_CONFIG.circuit.countdownSec) * 3))
    : 0;
  const hasPenaltyFlash = state.gameMode !== 'circuit' && state.timePenaltyFlash > 0;
  const penaltyStep = hasPenaltyFlash ? Math.round(Math.min(1, state.timePenaltyFlash * 1.4) * 16) : 0;
  const isLowTime = state.gameMode !== 'circuit' && state.timeLeft <= 10.0;
  const timerBlinkPeriod = reduceMotion ? 600 : 200;
  const timerBlink = hasPenaltyFlash || (isLowTime && Math.floor(state.animClockMs / timerBlinkPeriod) % 2 === 0);

  const hasBanner = state.bannerTimer > 0 && Boolean(state.bannerText);
  const activeBannerText = hasBanner ? state.bannerText : '';
  const activeBannerColor = hasBanner ? state.bannerColor : '';
  const bannerAlphaStep = hasBanner ? Math.round(Math.min(1, state.bannerTimer * 2) * 20) : 0;

  const distStep = Math.floor(state.distanceMeters / 10);
  const heatPct = state.difficulty === 'hardcore' ? Math.round(state.engineHeat) : 0;
  const scoreInt = state.gameMode !== 'circuit' ? Math.floor(state.score) : 0;
  const timeDec = state.gameMode !== 'circuit' ? Math.round(state.timeLeft * 10) : 0;
  const raceTimeTick = state.gameMode === 'circuit'
    ? Math.floor(state.raceElapsedTime * (profile.tier === 'high' || profile.tier === 'ultra' ? 100 : 30))
    : 0;
  const finishDec = state.gameMode === 'circuit' ? Math.round(state.raceFinishCountdown * 10) : 0;

  const S = _hudSnap;
  const immediateDirty =
    hudLayerForceDirty ||
    S.gameMode !== state.gameMode ||
    S.difficulty !== state.difficulty ||
    S.lang !== lang ||
    S.isCompact !== isCompact ||
    S.isPaused !== state.isPaused ||
    S.seedId !== state.circuitSeedId ||
    S.isReversing !== isReversing ||
    S.isSlipstreaming !== state.isSlipstreaming ||
    S.oncomingBonus !== oncomingBonus ||
    S.isOverheated !== state.isOverheated ||
    S.rank !== state.playerRank ||
    S.rivalsCount !== state.rivals.length ||
    S.lap !== displayLap ||
    S.totalLaps !== state.circuitTotalLaps ||
    S.collisionsLeft !== state.collisionsLeft ||
    S.damageMaxKmh !== damageMaxKmh ||
    S.countdownDigit !== countdownDigit ||
    S.hasPenalty !== hasPenaltyFlash ||
    S.bannerText !== activeBannerText ||
    S.bannerColor !== activeBannerColor ||
    S.checkEngineVisible !== checkEngineVisible;

  const nowMs = typeof performance !== 'undefined' ? performance.now() : state.animClockMs;
  const elapsedMs = nowMs - lastHudRedrawMs;
  const intervalReady = elapsedMs >= hudIntervalMs || elapsedMs < 0;

  const throttledDirty = !immediateDirty && intervalReady && (
    S.kmh !== kmh ||
    S.barLit !== barLitCount ||
    S.checkEngineBlink !== checkEngineBlink ||
    S.bannerAlphaStep !== bannerAlphaStep ||
    S.penaltyStep !== penaltyStep ||
    S.timerBlink !== timerBlink ||
    S.distStep !== distStep ||
    S.heatPct !== heatPct ||
    S.scoreInt !== scoreInt ||
    S.timeDec !== timeDec ||
    S.raceTimeTick !== raceTimeTick ||
    S.finishDec !== finishDec ||
    S.bestLapTime !== state.bestLapTime
  );

  if (immediateDirty || throttledDirty) {
    hudLayerForceDirty = false;
    lastHudRedrawMs = nowMs;

    S.gameMode = state.gameMode;
    S.difficulty = state.difficulty;
    S.lang = lang;
    S.isCompact = isCompact;
    S.isPaused = state.isPaused;
    S.seedId = state.circuitSeedId;
    S.isReversing = isReversing;
    S.isSlipstreaming = state.isSlipstreaming;
    S.oncomingBonus = oncomingBonus;
    S.isOverheated = state.isOverheated;
    S.rank = state.playerRank;
    S.rivalsCount = state.rivals.length;
    S.lap = displayLap;
    S.totalLaps = state.circuitTotalLaps;
    S.collisionsLeft = state.collisionsLeft;
    S.damageMaxKmh = damageMaxKmh;
    S.countdownDigit = countdownDigit;
    S.hasPenalty = hasPenaltyFlash;
    S.bannerText = activeBannerText;
    S.bannerColor = activeBannerColor;
    S.kmh = kmh;
    S.barLit = barLitCount;
    S.checkEngineVisible = checkEngineVisible;
    S.checkEngineBlink = checkEngineBlink;
    S.bannerAlphaStep = bannerAlphaStep;
    S.penaltyStep = penaltyStep;
    S.timerBlink = timerBlink;
    S.distStep = distStep;
    S.heatPct = heatPct;
    S.scoreInt = scoreInt;
    S.timeDec = timeDec;
    S.raceTimeTick = raceTimeTick;
    S.finishDec = finishDec;
    S.bestLapTime = state.bestLapTime;

    clearPreviousHudRects(hudOverlayCtx, physW, physH);
    hudOverlayCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

    drawPlayingHudWidgets(
      hudOverlayCtx,
      logicalWidth,
      isCompact,
      isReversing,
      kmh,
      damageMaxKmh,
      barFillRatio,
      oncomingBonus,
      countdownDigit,
      hasPenaltyFlash,
      timerBlink,
      checkEngineBlink
    );

    snapshotHudPhysRects(scaleX, scaleY, physW, physH);
    _hudHasContent = true;
  }

  if (state.gameMode === 'circuit') {
    renderCircuitMinimapDirect(hudOverlayCtx, isCompact, scaleX, scaleY, physW, physH);
    _hudHasContent = true;
  }

  if (state.settings.showFps) {
    renderFpsCounter(hudOverlayCtx, mainCanvas, scaleX, scaleY, physW, physH);
    _hudHasContent = true;
  }
}