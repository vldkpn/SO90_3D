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
import { getLang, getNumberLocale, t } from './i18n.js';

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

// Offscreen-кэши: статичная подложка миникарты, слой игрового HUD и отдельный бейдж счётчика FPS
let minimapCacheCanvas = null;
let hudLayerCanvas = null;
let hudLayerCtx = null;
let hudLayerPhysW = 0;
let hudLayerPhysH = 0;
let hudLayerForceDirty = true;
let lastHudRedrawMs = -10000;

let fpsCacheCanvas = null;
let fpsCacheCtx = null;
let fpsCachePhysW = 0;
let fpsCachePhysH = 0;
let fpsCachedValue = -1;
let fpsCachedScaleKey = '';

// Фиксированный пул логических прямоугольников активных виджетов HUD (исключает альфа-блиттинг пустого центра экрана)
const _hudRects = [
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 },
  { x: 0, y: 0, w: 0, h: 0 }
];
let _hudRectCount = 0;

// Снимок последнего отрисованного состояния HUD (0 аллокаций строк при проверке необходимости перерисовки)
const _hudSnap = {
  gameMode: '',
  difficulty: '',
  lang: '',
  tier: '',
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
}

/**
 * Регистрирует логический прямоугольник активного виджета HUD для быстрого регионального блиттинга
 */
function pushHudRect(x, y, w, h, logicalWidth) {
  if (_hudRectCount >= _hudRects.length) return;
  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rx2 = Math.min(logicalWidth, Math.ceil(x + w));
  const ry2 = Math.min(LOGICAL_HEIGHT, Math.ceil(y + h));
  const rw = rx2 - rx;
  const rh = ry2 - ry;
  if (rw <= 0 || rh <= 0) return;

  const slot = _hudRects[_hudRectCount++];
  slot.x = rx;
  slot.y = ry;
  slot.w = rw;
  slot.h = rh;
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
function drawHudCard(ctx, x, y, w, h, chamfer, fillColor, strokeColor = null, lineWidth = 1.5, skipInnerBorder = false) {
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

    // Вторая тонкая внутренняя неоновая рамка для крупных панелей (пропускается на Low для экономии прохода)
    if (!skipInnerBorder && w >= 54 && h >= 28) {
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
 * Рисует одиночный наклонный параллелограмм-сегмент
 */
function fillSlantedBlock(ctx, x, y, w, h, skewPx, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceSlantedBlock(ctx, x, y, w, h, skewPx);
  ctx.fill();
}

/**
 * Кэшированный двухцветный хромированный градиент в локальных координатах текста (базовая линия y = 0)
 */
function getChromeTextGradient(ctx, fontPx, theme) {
  if (chromeGradCtx !== ctx) {
    chromeGradCache.clear();
    chromeGradCtx = ctx;
  }

  const key = `${theme}_${fontPx}`;
  const cached = chromeGradCache.get(key);
  if (cached) return cached;

  const topY = -fontPx * 0.78;
  const botY = fontPx * 0.06;
  const grad = ctx.createLinearGradient(0, topY, 0, botY);

  if (theme === 'chrome') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.38, '#80f4ff');
    grad.addColorStop(0.72, '#ff5ca8');
    grad.addColorStop(1.00, '#ffbe0b');
  } else if (theme === 'gold') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.40, '#fff3b0');
    grad.addColorStop(0.76, '#ffbe0b');
    grad.addColorStop(1.00, '#ff5c00');
  } else if (theme === 'green') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.42, '#b9ff9e');
    grad.addColorStop(1.00, '#39ff14');
  } else if (theme === 'reverse') {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.55, '#d6f8ff');
    grad.addColorStop(1.00, '#90e0ef');
  } else {
    grad.addColorStop(0.00, '#ffffff');
    grad.addColorStop(0.48, '#b8f8ff');
    grad.addColorStop(1.00, '#00e5ff');
  }

  if (chromeGradCache.size >= MAX_CHROME_GRADIENTS) {
    chromeGradCache.delete(chromeGradCache.keys().next().value);
  }
  chromeGradCache.set(key, grad);
  return grad;
}

/**
 * Отрисовка крупных аркадных цифр с матричным наклоном (-0.14) и хромированной заливкой
 */
function drawChromeSkewText(ctx, text, x, y, fontPx, align = 'left', theme = 'chrome') {
  ctx.save();
  ctx.transform(1, 0, -0.14, 1, x, y);
  ctx.font = `900 ${fontPx}px ${UI_FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';

  // Контрастная ретро-тень для мгновенной читаемости на фоне неоновой дороги
  ctx.fillStyle = '#18032e';
  ctx.fillText(text, 2.2, 2.4);

  ctx.fillStyle = getChromeTextGradient(ctx, fontPx, theme);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/**
 * Пакетная отрисовка сегментированной шкалы температуры и перегрева двигателя (2..4 draw calls вместо 14)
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

  // Неактивные деления (1 пакетный вызов)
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

  // Нормальная зона (0..7)
  const cyanEnd = Math.min(litSegs, segCount - 6);
  if (cyanEnd > 0) {
    ctx.fillStyle = '#00f0ff';
    ctx.beginPath();
    for (let i = 0; i < cyanEnd; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }

  // Предупредительная зона (8..10)
  const amberEnd = Math.min(litSegs, segCount - 3);
  if (amberEnd > cyanEnd) {
    ctx.fillStyle = '#ffbe0b';
    ctx.beginPath();
    for (let i = cyanEnd; i < amberEnd; i++) {
      traceSlantedBlock(ctx, x + i * stride, barY, step, 7, skew);
    }
    ctx.fill();
  }

  // Критическая зона (11..13)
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
 * Векторная иконка Check Engine (ISO 7000 / MIL), как на приборной панели реального автомобиля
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

  // Основной силуэт блока двигателя с поддоном и задним фланцем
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

  // Верхняя крышка (клапанная крышка / горловина) и передняя планка вентилятора слева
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
 * Однократная отрисовка статической подложки и плавного контура кольцевой трассы в offscreen-канвас
 */
function buildCircuitMinimapCache(boxSize, isCompact) {
  if (!minimapCacheCanvas) {
    minimapCacheCanvas = document.createElement('canvas');
  }
  minimapCacheCanvas.width = boxSize;
  minimapCacheCanvas.height = boxSize;
  const mctx = minimapCacheCanvas.getContext('2d');
  if (!mctx) return;

  const segments = state.segments;
  const pad = isCompact ? 16 : 20;
  const mapSize = boxSize - pad * 2;
  const offsetX = pad;
  const offsetY = pad - 3;

  mctx.clearRect(0, 0, boxSize, boxSize);

  // Отступ 1px по периметру предотвращает обрезку внешней половины обводки границами offscreen-канваса
  drawHudCard(mctx, 1, 1, boxSize - 2, boxSize - 2, 10, 'rgba(13, 2, 33, 0.82)', 'rgba(57, 255, 20, 0.60)', 1.5);

  // Неоновая подложка контура трассы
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

  // Базовая линия трека одним замкнутым проходом (без узелков на стыках отдельных сегментов)
  mctx.strokeStyle = '#00f0ff';
  mctx.lineWidth = isCompact ? 2.8 : 3.2;
  mctx.stroke();

  // Объединённые непрерывные дуги крутых поворотов поверх базовой линии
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

  // Маркер линии старта / финиша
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
 * Отрисовка миникарты и маркеров гонщиков в кольцевом режиме (левый нижний угол)
 */
function renderCircuitMinimap(ctx, logicalWidth, isCompact) {
  if (state.gameMode !== 'circuit' || !state.segments.length) return;

  const boxSize = isCompact ? 126 : 152;
  const boxX = 14;
  const boxY = LOGICAL_HEIGHT - boxSize - 14;
  const pad = isCompact ? 16 : 20;
  const mapSize = boxSize - pad * 2;
  const offsetX = boxX + pad;
  const offsetY = boxY + pad - 3;

  const cacheKey = `${state.circuitSeedId}_${boxSize}_${getLang()}`;
  if (!minimapCacheCanvas || state.minimapCacheKey !== cacheKey) {
    buildCircuitMinimapCache(boxSize, isCompact);
    state.minimapCacheKey = cacheKey;
  }

  ctx.save();
  if (minimapCacheCanvas) {
    ctx.drawImage(minimapCacheCanvas, boxX, boxY);
  }

  for (let i = 0; i < state.rivals.length; i++) {
    const r = state.rivals[i];
    const rPose = getInterpolatedMapPose(r.z);
    if (!rPose) continue;
    const rx = offsetX + rPose.mapX * mapSize;
    const ry = offsetY + rPose.mapY * mapSize;
    ctx.fillStyle = r.primary;
    ctx.beginPath();
    ctx.arc(rx, ry, 3.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#090218';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const pPose = getInterpolatedMapPose(getPlayerWorldZ());
  if (pPose) {
    const px = offsetX + pPose.mapX * mapSize;
    const py = offsetY + pPose.mapY * mapSize;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(pPose.mapHeading);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ff2a85';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(6.0, 0);
    ctx.lineTo(-4.2, -4.2);
    ctx.lineTo(-2.4, 0);
    ctx.lineTo(-4.2, 4.2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
  pushHudRect(boxX - 4, boxY - 4, boxSize + 8, boxSize + 8, logicalWidth);
}

/**
 * Компактный кэшированный счётчик кадров (FPS): перерисовывается только при смене числа FPS (≤ 4 раза/сек)
 * и выводится на экран за 1 выровненный по пикселям drawImage.
 */
function renderFpsCounter(ctx, mainCanvas, scaleX, scaleY) {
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
    const cssW = (mainCanvas && mainCanvas.clientWidth) || state.logicalWidth;
    const cssH = (mainCanvas && mainCanvas.clientHeight) || LOGICAL_HEIGHT;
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

  const pad = 2;
  const targetPhysW = Math.max(16, Math.ceil((boxW + pad * 2) * scaleX));
  const targetPhysH = Math.max(12, Math.ceil((boxH + pad * 2) * scaleY));
  const scaleKey = `${targetPhysW}_${targetPhysH}`;

  if (!fpsCacheCanvas && typeof document !== 'undefined') {
    fpsCacheCanvas = document.createElement('canvas');
    fpsCacheCtx = fpsCacheCanvas.getContext('2d');
  }

  if (fpsCacheCanvas && fpsCacheCtx) {
    if (fpsCachePhysW !== targetPhysW || fpsCachePhysH !== targetPhysH) {
      fpsCacheCanvas.width = targetPhysW;
      fpsCacheCanvas.height = targetPhysH;
      fpsCachePhysW = targetPhysW;
      fpsCachePhysH = targetPhysH;
      fpsCachedScaleKey = '';
    }

    if (fpsCachedValue !== fps || fpsCachedScaleKey !== scaleKey) {
      fpsCachedValue = fps;
      fpsCachedScaleKey = scaleKey;
      const fpsColor = fps >= 50 ? '#39ff14' : (fps >= 30 ? '#ffbe0b' : '#ff2a85');

      fpsCacheCtx.setTransform(1, 0, 0, 1, 0, 0);
      fpsCacheCtx.clearRect(0, 0, targetPhysW, targetPhysH);
      fpsCacheCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      drawHudCard(fpsCacheCtx, pad, pad, boxW, boxH, 5, 'rgba(13, 2, 33, 0.78)', 'rgba(184, 163, 224, 0.42)', 1, true);

      fpsCacheCtx.font = '800 11px monospace';
      fpsCacheCtx.textAlign = 'left';
      fpsCacheCtx.textBaseline = 'middle';
      fpsCacheCtx.fillStyle = '#b8a3e0';
      fpsCacheCtx.fillText('FPS', pad + 8, pad + boxH * 0.5 + 0.5);

      fpsCacheCtx.textAlign = 'right';
      fpsCacheCtx.fillStyle = fpsColor;
      fpsCacheCtx.fillText(`${fps}`, pad + boxW - 8, pad + boxH * 0.5 + 0.5);
    }

    // 1:1 пиксельное копирование бейджа FPS без масштабирования
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(
      fpsCacheCanvas,
      Math.round((boxX - pad) * scaleX),
      Math.round((boxY - pad) * scaleY)
    );
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    return;
  }

  // Резервная прямая отрисовка, если offscreen-канвас недоступен
  const fpsColor = fps >= 50 ? '#39ff14' : (fps >= 30 ? '#ffbe0b' : '#ff2a85');
  ctx.save();
  drawHudCard(ctx, boxX, boxY, boxW, boxH, 5, 'rgba(13, 2, 33, 0.78)', 'rgba(184, 163, 224, 0.42)', 1, true);
  ctx.font = '800 11px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#b8a3e0';
  ctx.fillText('FPS', boxX + 8, boxY + boxH * 0.5 + 0.5);
  ctx.textAlign = 'right';
  ctx.fillStyle = fpsColor;
  ctx.fillText(`${fps}`, boxX + boxW - 8, boxY + boxH * 0.5 + 0.5);
  ctx.restore();
}

/**
 * Пакетная сегментированная шкала спидометра из 22 наклонных делений (4..6 draw calls вместо 44)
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

  // 1. Активные деления (пакетно по цветовым зонам)
  if (litEnd > 0) {
    if (isReversing) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      for (let i = 0; i < litEnd; i++) {
        traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
      }
      ctx.fill();
    } else {
      // Зона циана (0..11), янтаря (12..17) и неон-розового (18..21)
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

    // Верхний блик-кант по всем активным делениям за один пакетный draw call
    ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.beginPath();
    const glossShift = skew * 0.72;
    const glossSkew = skew * 0.28;
    for (let i = 0; i < litEnd; i++) {
      traceSlantedBlock(ctx, barX + i * stride + glossShift, barY, segW, 2.0, glossSkew);
    }
    ctx.fill();
  }

  // 2. Неактивные доступные деления (1 пакетный draw call)
  if (litEnd < allowedCount) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    for (let i = litEnd; i < allowedCount; i++) {
      traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
    }
    ctx.fill();
  }

  // 3. Заблокированная повреждениями зона шкалы (1 пакетный draw call)
  if (!isReversing && allowedCount < segCount) {
    ctx.fillStyle = 'rgba(255, 34, 88, 0.42)';
    ctx.beginPath();
    for (let i = allowedCount; i < segCount; i++) {
      traceSlantedBlock(ctx, barX + i * stride, barY, segW, barH, skew);
    }
    ctx.fill();
  }

  // 4. Яркая наклонная отсечка текущего лимита скорости при повреждениях кузова
  if (!isReversing && allowedRatio < 1) {
    const limitX = barX + allowedCount * stride - gap * 0.5;
    fillSlantedBlock(ctx, limitX - 1.5, barY - 2, 3.0, barH + 4, skew, '#ff2a55');
    fillSlantedBlock(ctx, limitX - 0.5, barY - 1, 1.0, barH + 2, skew, '#ffffff');
  }
}

/**
 * Отрисовка всех виджетов игрового HUD в целевой контекст (offscreen-кэш или резервный ctx)
 * с одновременной записью точных границ занятых областей в _hudRects.
 */
function drawPlayingHudWidgets(
  ctx,
  logicalWidth,
  isCompact,
  isLowTier,
  reduceMotion,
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

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  if ('fontVariantNumeric' in ctx) {
    ctx.fontVariantNumeric = 'tabular-nums';
  }

  if (state.gameMode === 'circuit') {
    const leftBoxW = isCompact ? 186 : 218;
    drawHudCard(ctx, 14, 14, leftBoxW, 76, 9, 'rgba(13, 2, 33, 0.82)', 'rgba(57, 255, 20, 0.62)', 1.6, isLowTier);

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
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 24, 6, 'rgba(57, 255, 20, 0.92)', '#d8ffcb', 1, true);
      ctx.fillStyle = '#0b1c08';
      ctx.font = `900 11px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudSlipstream'), 14 + leftBoxW * 0.5, nextLeftPanelY + 16);
      ctx.textAlign = 'left';
      leftBottomY = nextLeftPanelY + 24;
      nextLeftPanelY += 30;
    }

    if (state.difficulty === 'hardcore') {
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 39, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5, isLowTier);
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
      2,
      isLowTier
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
      drawHudCard(ctx, logicalWidth * 0.5 - 70, 108, 140, 62, 12, 'rgba(13, 2, 33, 0.88)', '#ffbe0b', 2.5, isLowTier);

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

    renderCircuitMinimap(ctx, logicalWidth, isCompact);
  } else {
    const leftPanelW = 218;
    const innerPad = 12;
    const innerW = leftPanelW - innerPad * 2;

    drawHudCard(ctx, 14, 14, leftPanelW, 76, 9, 'rgba(13, 2, 33, 0.78)', 'rgba(0, 240, 255, 0.56)', 1.6, isLowTier);

    ctx.fillStyle = '#00f0ff';
    ctx.font = `800 10.5px ${UI_FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(t('hudScore'), 14 + innerPad, 32);

    drawChromeSkewText(
      ctx,
      Math.floor(state.score).toLocaleString(getNumberLocale()),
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
      drawHudCard(ctx, 14, 98, 166, 26, 6, 'rgba(255, 190, 11, 0.94)', '#fff3b0', 1, true);
      ctx.fillStyle = '#140326';
      ctx.font = `900 12px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudOncoming2x'), 97, 115);
      ctx.textAlign = 'left';
      leftBottomY = 124;
    }

    if (state.difficulty === 'hardcore') {
      const panelY = oncomingBonus ? 132 : 98;
      drawHudCard(ctx, 14, panelY, leftPanelW, 67, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5, isLowTier);

      ctx.fillStyle = '#ffbe0b';
      ctx.font = `800 10.5px ${UI_FONT}`;
      ctx.fillText(
        t('hudDurability', { cur: state.collisionsLeft, max: MAX_HARDCORE_COLLISIONS }),
        14 + innerPad,
        panelY + 18
      );

      // Пакетная отрисовка ячеек прочности (2 draw calls вместо 5)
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
      hasPenaltyFlash ? 2.5 : 2,
      isLowTier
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
      ctx.save();
      ctx.globalAlpha = Math.min(1, state.timePenaltyFlash * 1.4);
      drawHudCard(ctx, logicalWidth * 0.5 - 48, 86, 96, 22, 5, '#ff2a85', '#ffd6e7', 1, true);
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 13px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudPenaltySec', { sec: Math.round(COLLISION_TIME_PENALTY) }), logicalWidth * 0.5, 101);
      ctx.restore();
      centerBottomY = 108;
    }

    pushHudRect(logicalWidth * 0.5 - 86, 10, 172, centerBottomY - 5, logicalWidth);
  }

  // Правый нижний угол: аркадный цифровой спидометр со срезанными углами, хромом и сегментированной шкалой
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
    1.6,
    isLowTier
  );

  const badgeX = speedoX + 12;
  const badgeW = 58;

  if (isReversing) {
    drawHudCard(ctx, badgeX, speedoY + 15, 28, 30, 5, '#ffffff', null, 1, true);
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
      1,
      true
    );

    ctx.fillStyle = '#ff6b93';
    ctx.font = `800 10px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(`MAX ${damageMaxKmh}`, badgeX + badgeW * 0.5, speedoY + 22);

    // Приборный значок Check Engine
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
        1,
        true
      );
      drawCheckEngineIcon(ctx, badgeX + badgeW * 0.5, lampY + lampH * 0.5 + 0.5, 1.12, checkEngineBlink);
    }
  }

  // Наклонные хромированные цифры текущей скорости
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

  // Центральный аркадный баннер уведомлений со срезанными углами и курсивным наклоном текста
  if (state.bannerTimer > 0 && state.bannerText) {
    const alpha = Math.min(1, state.bannerTimer * 2);
    const maxBannerW = logicalWidth - 48;
    const bannerY = 224;
    const fontPx = isCompact ? 18 : 22;
    ctx.globalAlpha = alpha;
    ctx.font = `900 ${fontPx}px ${UI_FONT}`;
    ctx.textAlign = 'center';

    const measuredW = Math.min(maxBannerW, ctx.measureText(state.bannerText).width);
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
      1.5,
      isLowTier
    );

    ctx.save();
    ctx.transform(1, 0, -0.10, 1, logicalWidth * 0.5, bannerY);
    ctx.fillStyle = '#140326';
    ctx.fillText(state.bannerText, 2, 2, maxBannerW);
    ctx.fillStyle = state.bannerColor;
    ctx.fillText(state.bannerText, 0, 0, maxBannerW);
    ctx.restore();

    pushHudRect(pillX - 6, pillY - 6, pillW + 12, pillH + 12, logicalWidth);
  }

  ctx.restore();
}

/**
 * Основная отрисовка HUD поверх игровой сцены.
 * Использует offscreen-кэш с обновлением по бюджету profile.hudUpdateIntervalMs и региональный 1:1 блиттинг.
 */
export function renderHUD(ctx) {
  const logicalWidth = state.logicalWidth;
  const mainCanvas = ctx.canvas;
  const physW = (mainCanvas && mainCanvas.width) || logicalWidth;
  const physH = (mainCanvas && mainCanvas.height) || LOGICAL_HEIGHT;
  const scaleX = logicalWidth > 0 ? physW / logicalWidth : 1;
  const scaleY = physH / LOGICAL_HEIGHT;

  if (state.gameState !== STATE.PLAYING) {
    if (state.settings.showFps) {
      renderFpsCounter(ctx, mainCanvas, scaleX, scaleY);
    }
    hudLayerForceDirty = true;
    return;
  }

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const hudIntervalMs = profile.hudUpdateIntervalMs || 16;
  const reduceMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  const isCompact = state.cachedIsTouch || logicalWidth <= 780;
  const lang = getLang();

  // Собираем текущие показатели для проверки необходимости перерисовки кэша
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
  const finishDec = state.gameMode === 'circuit' ? Math.round(state.raceFinishCountdown * 10) : 0;

  // Инициализируем offscreen-канвас слоя HUD при первом вызове или изменении физического разрешения
  if (!hudLayerCanvas && typeof document !== 'undefined') {
    hudLayerCanvas = document.createElement('canvas');
    hudLayerCtx = hudLayerCanvas.getContext('2d');
  }

  if (hudLayerCanvas && hudLayerCtx) {
    if (hudLayerPhysW !== physW || hudLayerPhysH !== physH) {
      hudLayerCanvas.width = physW;
      hudLayerCanvas.height = physH;
      hudLayerPhysW = physW;
      hudLayerPhysH = physH;
      hudLayerForceDirty = true;
    }

    const S = _hudSnap;
    // Дискретные события перерисовываются мгновенно (0 мс задержки реакции интерфейса)
    const immediateDirty =
      hudLayerForceDirty ||
      S.gameMode !== state.gameMode ||
      S.difficulty !== state.difficulty ||
      S.lang !== lang ||
      S.tier !== profile.tier ||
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

    // Непрерывно тикающие показатели обновляются с частотой hudUpdateIntervalMs (20/30/60 Гц)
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
      S.finishDec !== finishDec ||
      S.bestLapTime !== state.bestLapTime ||
      (state.gameMode === 'circuit' && !state.isPaused)
    );

    if (immediateDirty || throttledDirty) {
      hudLayerForceDirty = false;
      lastHudRedrawMs = nowMs;

      S.gameMode = state.gameMode;
      S.difficulty = state.difficulty;
      S.lang = lang;
      S.tier = profile.tier;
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
      S.finishDec = finishDec;
      S.bestLapTime = state.bestLapTime;

      hudLayerCtx.setTransform(1, 0, 0, 1, 0, 0);
      hudLayerCtx.clearRect(0, 0, physW, physH);
      hudLayerCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

      drawPlayingHudWidgets(
        hudLayerCtx,
        logicalWidth,
        isCompact,
        isLowTier,
        reduceMotion,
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
    }

    // Региональный 1:1 пиксельный блиттинг только занятых виджетами областей (~5–8× меньше овердроу)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let i = 0; i < _hudRectCount; i++) {
      const r = _hudRects[i];
      const px = Math.max(0, Math.floor(r.x * scaleX));
      const py = Math.max(0, Math.floor(r.y * scaleY));
      const px2 = Math.min(physW, Math.ceil((r.x + r.w) * scaleX));
      const py2 = Math.min(physH, Math.ceil((r.y + r.h) * scaleY));
      const pw = px2 - px;
      const ph = py2 - py;
      if (pw > 0 && ph > 0) {
        ctx.drawImage(hudLayerCanvas, px, py, pw, ph, px, py, pw, ph);
      }
    }
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  } else {
    // Резервный прямой рендер HUD, если offscreen-канвас недоступен
    drawPlayingHudWidgets(
      ctx,
      logicalWidth,
      isCompact,
      isLowTier,
      reduceMotion,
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
  }

  if (state.settings.showFps) {
    renderFpsCounter(ctx, mainCanvas, scaleX, scaleY);
  }
}