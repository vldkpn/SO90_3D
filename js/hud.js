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
  isOncomingBonusActive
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

let minimapCacheCanvas = null;

// Переиспользуемый объект позы на миникарте (0 аллокаций за кадр)
const _mapPose = { mapX: 0, mapY: 0, mapHeading: 0 };

// Кэш хромированных градиентов для крупных цифр HUD (создаётся 1 раз на размер и тему)
let chromeGradCtx = null;
const chromeGradCache = new Map();

// Предрасчитанная палитра сегментов спидометра (циан -> янтарь -> неоновый розовый)
const SPEEDO_SEG_COLORS = Object.freeze(
  Array.from({ length: SPEEDO_SEGMENTS }, (_, i) => {
    const ratio = i / Math.max(1, SPEEDO_SEGMENTS - 1);
    if (ratio < 0.56) return '#00f0ff';
    if (ratio < 0.82) return '#ffbe0b';
    return '#ff2a85';
  })
);

// Кэш привязки счётчика FPS к реальным CSS-габаритам холста и кнопки звука на ПК
let desktopMuteBtnEl = null;
let cachedFpsLayoutKey = '';
let cachedDesktopFpsRightPad = 10;
let cachedDesktopFpsY = 30;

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
 * Общий хелпер отрисовки аркадной HUD-плашки со срезанными углами и двойной тонкой неоновой обводкой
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

    // Вторая тонкая внутренняя неоновая рамка для крупных панелей (стиль аркадного автомата 1990 года)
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
 * Рисует наклонный параллелограмм-сегмент (используется в спидометре, прочности и шкале перегрева)
 */
function fillSlantedBlock(ctx, x, y, w, h, skewPx, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x + skewPx, y);
  ctx.lineTo(x + w + skewPx, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.closePath();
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
 * Общий хелпер сегментированной шкалы температуры и перегрева двигателя (для режима «Нормально»)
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
  const segW = (width - skew - gap * (segCount - 1)) / segCount;
  const heatRatio = MathUtil.clamp(state.engineHeat / 100, 0, 1);
  const litSegs = Math.round(heatRatio * segCount);

  for (let i = 0; i < segCount; i++) {
    const sx = x + i * (segW + gap);
    let col = 'rgba(255, 255, 255, 0.13)';
    if (i < litSegs) {
      if (state.isOverheated || i >= segCount - 3) col = '#ff2a85';
      else if (i >= segCount - 6) col = '#ffbe0b';
      else col = '#00f0ff';
    }
    fillSlantedBlock(ctx, sx, barY, segW, 7, skew, col);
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
function renderCircuitMinimap(ctx) {
  if (state.gameMode !== 'circuit' || !state.segments.length) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const isCompact = state.cachedIsTouch || LOGICAL_WIDTH <= 780;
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
}

/**
 * Компактный счётчик кадров (FPS) в правом верхнем углу экрана (вплотную под кнопкой звука на ПК)
 */
function renderFpsCounter(ctx) {
  if (!state.settings.showFps) return;

  const fps = Math.max(0, state.fpsValue || 0);
  const fpsColor = fps >= 50 ? '#39ff14' : (fps >= 30 ? '#ffbe0b' : '#ff2a85');
  const boxW = 78;
  const boxH = 22;

  let boxX = state.logicalWidth - boxW - 14;
  let boxY = 14;

  if (!state.cachedIsTouch) {
    if (!desktopMuteBtnEl && typeof document !== 'undefined') {
      desktopMuteBtnEl = document.getElementById('desktop-mute-btn');
    }
    const canvasEl = ctx.canvas;
    const cssW = (canvasEl && canvasEl.clientWidth) || state.logicalWidth;
    const cssH = (canvasEl && canvasEl.clientHeight) || LOGICAL_HEIGHT;
    const btnW = desktopMuteBtnEl ? desktopMuteBtnEl.offsetWidth : 0;
    const btnH = desktopMuteBtnEl ? desktopMuteBtnEl.offsetHeight : 0;
    const layoutKey = `${cssW}_${cssH}_${state.logicalWidth}_${btnW}_${btnH}`;
    if (layoutKey !== cachedFpsLayoutKey) {
      cachedFpsLayoutKey = layoutKey;
      const scaleX = state.logicalWidth / Math.max(1, cssW);
      const scaleY = LOGICAL_HEIGHT / Math.max(1, cssH);

      if (desktopMuteBtnEl && btnH > 0) {
        const btnBottomCss = desktopMuteBtnEl.offsetTop + btnH;
        const btnRightCss = Math.max(0, cssW - (desktopMuteBtnEl.offsetLeft + btnW));
        cachedDesktopFpsY = Math.round((btnBottomCss + 6) * scaleY);
        cachedDesktopFpsRightPad = Math.round(btnRightCss * scaleX);
      } else {
        cachedDesktopFpsY = Math.round(44 * scaleY);
        cachedDesktopFpsRightPad = Math.round(10 * scaleX);
      }
    }
    boxX = state.logicalWidth - boxW - cachedDesktopFpsRightPad;
    boxY = cachedDesktopFpsY;
  }

  ctx.save();
  drawHudCard(ctx, boxX, boxY, boxW, boxH, 5, 'rgba(13, 2, 33, 0.78)', 'rgba(184, 163, 224, 0.42)', 1);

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
 * Сегментированная шкала спидометра из наклонных аркадных делений с индикацией зоны штрафа скорости
 */
function renderSegmentedSpeedBar(ctx, barX, barY, barW, barH, barFillRatio, damageMaxKmh, isReversing) {
  const segCount = SPEEDO_SEGMENTS;
  const gap = 2.0;
  const skew = 3.2;
  const segW = (barW - skew - gap * (segCount - 1)) / segCount;

  const litCount = Math.round(barFillRatio * segCount);
  const allowedRatio = MathUtil.clamp(damageMaxKmh / BASE_MAX_KMH, 0, 1);
  const allowedCount = isReversing ? segCount : Math.ceil(allowedRatio * segCount);

  for (let i = 0; i < segCount; i++) {
    const sx = barX + i * (segW + gap);
    const isRestricted = !isReversing && i >= allowedCount;
    const isLit = i < litCount && !isRestricted;

    let color;
    if (isLit) {
      color = isReversing ? '#ffffff' : SPEEDO_SEG_COLORS[i];
    } else if (isRestricted) {
      color = 'rgba(255, 34, 88, 0.42)';
    } else {
      color = 'rgba(255, 255, 255, 0.12)';
    }

    fillSlantedBlock(ctx, sx, barY, segW, barH, skew, color);

    // Верхний блик-кант на активных делениях усиливает неоновое свечение приборной панели
    if (isLit) {
      fillSlantedBlock(ctx, sx + skew * 0.72, barY, segW, 2.0, skew * 0.28, 'rgba(255, 255, 255, 0.42)');
    }
  }

  // Яркая наклонная отсечка текущего лимита скорости при повреждениях кузова
  if (!isReversing && allowedRatio < 1) {
    const limitX = barX + allowedCount * (segW + gap) - gap * 0.5;
    fillSlantedBlock(ctx, limitX - 1.5, barY - 2, 3.0, barH + 4, skew, '#ff2a55');
    fillSlantedBlock(ctx, limitX - 0.5, barY - 1, 1.0, barH + 2, skew, '#ffffff');
  }
}

/**
 * Основная отрисовка HUD поверх игровой сцены
 */
export function renderHUD(ctx) {
  renderFpsCounter(ctx);
  if (state.gameState !== STATE.PLAYING) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const reduceMotion = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  // Табличная ширина цифр устраняет горизонтальное дрожание таймеров и спидометра
  if ('fontVariantNumeric' in ctx) {
    ctx.fontVariantNumeric = 'tabular-nums';
  }
  const isCompact = state.cachedIsTouch || LOGICAL_WIDTH <= 780;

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

    let nextLeftPanelY = 98;

    if (state.isSlipstreaming) {
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 24, 6, 'rgba(57, 255, 20, 0.92)', '#d8ffcb', 1);
      ctx.fillStyle = '#0b1c08';
      ctx.font = `900 11px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudSlipstream'), 14 + leftBoxW * 0.5, nextLeftPanelY + 16);
      ctx.textAlign = 'left';
      nextLeftPanelY += 30;
    }

    if (state.difficulty === 'hardcore') {
      drawHudCard(ctx, 14, nextLeftPanelY, leftBoxW, 39, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5);
      drawEngineHeatMeter(ctx, 25, nextLeftPanelY + 16, nextLeftPanelY + 23, leftBoxW - 22);
    }

    const centerW = isCompact ? 170 : 190;
    drawHudCard(
      ctx,
      LOGICAL_WIDTH * 0.5 - centerW * 0.5,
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
      LOGICAL_WIDTH * 0.5,
      30
    );

    drawChromeSkewText(
      ctx,
      formatRaceTime(state.raceElapsedTime),
      LOGICAL_WIDTH * 0.5,
      57,
      isCompact ? 22 : 24,
      'center',
      state.raceFinishCountdown > 0 ? 'gold' : 'cyan'
    );

    ctx.fillStyle = '#ffbe0b';
    ctx.font = `700 10px ${UI_FONT}`;
    ctx.textAlign = 'center';
    const bestLapStr = state.bestLapTime !== null ? formatRaceTime(state.bestLapTime) : '--:--.--';
    ctx.fillText(t('hudBestLap', { time: bestLapStr }), LOGICAL_WIDTH * 0.5, 76);

    if (state.raceCountdownTimer > 0) {
      const countNum = Math.max(1, Math.ceil((state.raceCountdownTimer / GAME_CONFIG.circuit.countdownSec) * 3));
      drawHudCard(ctx, LOGICAL_WIDTH * 0.5 - 70, 108, 140, 62, 12, 'rgba(13, 2, 33, 0.88)', '#ffbe0b', 2.5);

      drawChromeSkewText(
        ctx,
        `${countNum}`,
        LOGICAL_WIDTH * 0.5,
        151,
        38,
        'center',
        countNum === 1 ? 'green' : 'gold'
      );
    }

    renderCircuitMinimap(ctx);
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

    const showOncomingBadge = isOncomingBonusActive();
    if (showOncomingBadge) {
      drawHudCard(ctx, 14, 98, 166, 26, 6, 'rgba(255, 190, 11, 0.94)', '#fff3b0', 1);
      ctx.fillStyle = '#140326';
      ctx.font = `900 12px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudOncoming2x'), 97, 115);
      ctx.textAlign = 'left';
    }

    if (state.difficulty === 'hardcore') {
      const panelY = showOncomingBadge ? 132 : 98;
      drawHudCard(ctx, 14, panelY, leftPanelW, 67, 8, 'rgba(13, 2, 33, 0.82)', 'rgba(255, 190, 11, 0.60)', 1.5);

      ctx.fillStyle = '#ffbe0b';
      ctx.font = `800 10.5px ${UI_FONT}`;
      ctx.fillText(
        t('hudDurability', { cur: state.collisionsLeft, max: MAX_HARDCORE_COLLISIONS }),
        14 + innerPad,
        panelY + 18
      );

      // Динамический расчёт наклонных ячеек прочности по ширине панели
      const cellGap = 5;
      const cellSkew = 3.0;
      const cellW = (innerW - cellSkew - cellGap * Math.max(0, MAX_HARDCORE_COLLISIONS - 1)) / Math.max(1, MAX_HARDCORE_COLLISIONS);
      for (let i = 0; i < MAX_HARDCORE_COLLISIONS; i++) {
        const cellCol = i < state.collisionsLeft
          ? (state.collisionsLeft <= 2 ? '#ffbe0b' : '#39ff14')
          : 'rgba(255, 255, 255, 0.14)';
        fillSlantedBlock(ctx, 14 + innerPad + i * (cellW + cellGap), panelY + 24, cellW, 8, cellSkew, cellCol);
      }

      drawEngineHeatMeter(ctx, 14 + innerPad, panelY + 47, panelY + 52, innerW);
    }

    const isLowTime = state.timeLeft <= 10.0;
    const hasPenaltyFlash = state.timePenaltyFlash > 0;
    drawHudCard(
      ctx,
      LOGICAL_WIDTH * 0.5 - 80,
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
    ctx.fillText(t('hudTime'), LOGICAL_WIDTH * 0.5, 31);

    const timerBlinkPeriod = reduceMotion ? 600 : 200;
    const timerBlink = hasPenaltyFlash || (isLowTime && Math.floor(state.animClockMs / timerBlinkPeriod) % 2 === 0);
    drawChromeSkewText(
      ctx,
      state.timeLeft.toFixed(1),
      LOGICAL_WIDTH * 0.5,
      67,
      32,
      'center',
      timerBlink ? 'gold' : 'chrome'
    );

    if (hasPenaltyFlash) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, state.timePenaltyFlash * 1.4);
      drawHudCard(ctx, LOGICAL_WIDTH * 0.5 - 48, 86, 96, 22, 5, '#ff2a85', '#ffd6e7', 1);
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 13px ${UI_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(t('hudPenaltySec', { sec: Math.round(COLLISION_TIME_PENALTY) }), LOGICAL_WIDTH * 0.5, 101);
      ctx.restore();
    }
  }

  // Правый нижний угол: аркадный цифровой спидометр со срезанными углами, хромом и сегментированной шкалой
  const input = state.input;
  const isReversing =
    state.raceCountdownTimer <= 0 &&
    (state.speed < -2 || (input.down && !input.up && state.speed <= 2));
  const kmh = Math.round((Math.abs(state.speed) / MAX_SPEED) * BASE_MAX_KMH);
  const damageMaxKmh = getCurrentMaxAllowedKmh();
  const barFillRatio = isReversing
    ? MathUtil.clamp(Math.abs(state.speed) / MAX_REVERSE_SPEED, 0, 1)
    : MathUtil.clamp(state.speed / MAX_SPEED, 0, 1);

  const speedoW = 198;
  const speedoH = 82;
  const speedoX = LOGICAL_WIDTH - speedoW - 14;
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
    drawHudCard(ctx, badgeX, speedoY + 15, 28, 30, 5, '#ffffff');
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

    // Приборный значок Check Engine
    if (state.gameMode !== 'circuit' && state.visualDamage >= 3) {
      const engineBlinkPeriod = reduceMotion ? 600 : 260;
      const blinkEngine = Math.floor(state.animClockMs / engineBlinkPeriod) % 2 === 0;
      const lampY = speedoY + 30;
      const lampH = 22;
      drawHudCard(
        ctx,
        badgeX,
        lampY,
        badgeW,
        lampH,
        4,
        blinkEngine ? 'rgba(255, 145, 0, 0.20)' : 'rgba(255, 110, 0, 0.06)',
        blinkEngine ? 'rgba(255, 174, 0, 0.85)' : 'rgba(255, 130, 0, 0.30)',
        1
      );
      drawCheckEngineIcon(ctx, badgeX + badgeW * 0.5, lampY + lampH * 0.5 + 0.5, 1.12, blinkEngine);
    }
  }

  // Наклонные хромированные цифры текущей скорости
  drawChromeSkewText(
    ctx,
    `${kmh}`,
    LOGICAL_WIDTH - 64,
    LOGICAL_HEIGHT - 46,
    34,
    'right',
    isReversing ? 'reverse' : 'chrome'
  );

  ctx.fillStyle = isReversing ? '#ffffff' : '#00f0ff';
  ctx.font = `800 12.5px ${UI_FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(t('hudKmh'), LOGICAL_WIDTH - 22, LOGICAL_HEIGHT - 46);

  const barX = speedoX + 13;
  const barY = LOGICAL_HEIGHT - 32;
  const barW = speedoW - 26;
  const barH = 11;

  renderSegmentedSpeedBar(ctx, barX, barY, barW, barH, barFillRatio, damageMaxKmh, isReversing);

  // Центральный аркадный баннер уведомлений со срезанными углами и курсивным наклоном текста
  if (state.bannerTimer > 0 && state.bannerText) {
    const alpha = Math.min(1, state.bannerTimer * 2);
    const maxBannerW = LOGICAL_WIDTH - 48;
    const bannerY = 224;
    const fontPx = isCompact ? 18 : 22;
    ctx.globalAlpha = alpha;
    ctx.font = `900 ${fontPx}px ${UI_FONT}`;
    ctx.textAlign = 'center';

    const measuredW = Math.min(maxBannerW, ctx.measureText(state.bannerText).width);
    const pillW = measuredW + 34;
    const pillH = isCompact ? 32 : 36;
    drawHudCard(
      ctx,
      LOGICAL_WIDTH * 0.5 - pillW * 0.5,
      bannerY - pillH * 0.68,
      pillW,
      pillH,
      8,
      'rgba(13, 2, 33, 0.84)',
      state.bannerColor,
      1.5
    );

    ctx.save();
    ctx.transform(1, 0, -0.10, 1, LOGICAL_WIDTH * 0.5, bannerY);
    ctx.fillStyle = '#140326';
    ctx.fillText(state.bannerText, 2, 2, maxBannerW);
    ctx.fillStyle = state.bannerColor;
    ctx.fillText(state.bannerText, 0, 0, maxBannerW);
    ctx.restore();
  }

  ctx.restore();
}