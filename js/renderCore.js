import {
  STATE,
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  SEGMENT_LENGTH,
  BASE_MAX_KMH,
  MAX_SPEED,
  SYNTHWAVE_CONFIG
} from './config.js';
import { MathUtil } from './utils.js';
import { state, findSegment } from './state.js';

// Безопасные ближние плоскости отсечения по Z (устраняют взрыв масштаба и 1-кадровые полосы-артефакты)
export const MIN_SAMPLE_CAM_Z = 24;
export const MIN_GUARDRAIL_CAM_Z = 80;
export const MIN_SPRITE_CAM_Z = 120;
export const MIN_CAR_CAM_Z = 160;
export const MIN_BUILDING_CAM_Z = 60;

// Идентификаторы предзапечённых текстур шлейфов на мокром асфальте и анаморфных лучей
export const WET_STREAK_TYPE = Object.freeze({
  RED: 0,
  CYAN: 1,
  PINK: 2,
  AMBER: 3,
  WHITE: 4
});

export const ANAMORPHIC_TYPE = Object.freeze({
  CYAN: 0,
  PINK: 1,
  AMBER: 2
});

// Неизменяемые пресеты радиальных градиентов световых ореолов (ключи WeakMap-кэша offscreen-спрайтов)
export const HALO_STOPS = Object.freeze({
  beaconStart: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 248, 200, 0.82)']),
    Object.freeze([0.35, 'rgba(255, 190, 11, 0.45)']),
    Object.freeze([1.0, 'rgba(255, 190, 11, 0.0)'])
  ]),
  beaconCheckpoint: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 220, 240, 0.82)']),
    Object.freeze([0.35, 'rgba(255, 42, 133, 0.48)']),
    Object.freeze([1.0, 'rgba(255, 42, 133, 0.0)'])
  ]),
  streetLamp: Object.freeze([
    Object.freeze([0.0, 'rgba(215, 252, 255, 0.72)']),
    Object.freeze([0.35, 'rgba(0, 240, 255, 0.34)']),
    Object.freeze([1.0, 'rgba(0, 240, 255, 0.0)'])
  ]),
  headlightPool: Object.freeze([
    Object.freeze([0.0, 'rgba(215, 250, 255, 0.20)']),
    Object.freeze([0.55, 'rgba(165, 238, 255, 0.08)']),
    Object.freeze([1.0, 'rgba(140, 225, 255, 0.0)'])
  ]),
  backfire: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 252, 225, 0.96)']),
    Object.freeze([0.28, 'rgba(255, 165, 20, 0.78)']),
    Object.freeze([0.62, 'rgba(255, 72, 0, 0.34)']),
    Object.freeze([1.0, 'rgba(255, 45, 0, 0.0)'])
  ]),
  flameSlipstream: Object.freeze([
    Object.freeze([0.0, 'rgba(235, 255, 230, 0.95)']),
    Object.freeze([0.30, 'rgba(57, 255, 20, 0.72)']),
    Object.freeze([0.65, 'rgba(20, 210, 45, 0.28)']),
    Object.freeze([1.0, 'rgba(0, 180, 40, 0.0)'])
  ]),
  flameNormal: Object.freeze([
    Object.freeze([0.0, 'rgba(235, 253, 255, 0.95)']),
    Object.freeze([0.30, 'rgba(0, 240, 255, 0.72)']),
    Object.freeze([0.65, 'rgba(0, 150, 255, 0.26)']),
    Object.freeze([1.0, 'rgba(0, 110, 255, 0.0)'])
  ]),
  oncomingHighBeam: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 255, 255, 0.95)']),
    Object.freeze([0.32, 'rgba(200, 250, 255, 0.62)']),
    Object.freeze([0.68, 'rgba(120, 235, 255, 0.22)']),
    Object.freeze([1.0, 'rgba(120, 235, 255, 0.0)'])
  ]),
  oncomingLowBeam: Object.freeze([
    Object.freeze([0.0, 'rgba(240, 252, 255, 0.72)']),
    Object.freeze([0.38, 'rgba(180, 242, 255, 0.34)']),
    Object.freeze([1.0, 'rgba(140, 225, 255, 0.0)'])
  ]),
  brakeLight: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 195, 210, 0.82)']),
    Object.freeze([0.34, 'rgba(255, 42, 95, 0.50)']),
    Object.freeze([1.0, 'rgba(255, 20, 75, 0.0)'])
  ]),
  reverseLight: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 255, 255, 0.90)']),
    Object.freeze([0.35, 'rgba(200, 245, 255, 0.48)']),
    Object.freeze([1.0, 'rgba(180, 240, 255, 0.0)'])
  ]),
  turnSignal: Object.freeze([
    Object.freeze([0.0, 'rgba(255, 250, 215, 0.95)']),
    Object.freeze([0.26, 'rgba(255, 195, 20, 0.62)']),
    Object.freeze([0.58, 'rgba(255, 115, 0, 0.24)']),
    Object.freeze([1.0, 'rgba(255, 90, 0, 0.0)'])
  ])
});

// Предрасчитанный кэш оттенков дымки горизонта (0 строковых аллокаций в горячем цикле сегментов)
export const FOG_COLOR_CACHE = Object.freeze(
  Array.from({ length: 101 }, (_, i) => `rgba(26, 9, 52, ${(i / 100).toFixed(2)})`)
);

// Размеры предзапечённых offscreen-спрайтов освещения
const HALO_SPRITE_SIZE = 64;
const WET_STREAK_TEX_W = 32;
const WET_STREAK_TEX_H = 64;
const ANAMORPHIC_TEX_W = 128;
const ANAMORPHIC_TEX_H = 12;

// Углы периферийных штрихов скорости (верхне-боковые и боковые сектора, оставляют центр дороги чистым)
const SPEED_LINE_ANGLES = Object.freeze([
  -2.92, -2.56, -2.18, -0.96, -0.58, -0.22, 0.16, 2.98
]);

let wetStreakSprites = null;
let anamorphicSprites = null;

const haloWeakCache = new WeakMap();
const haloStringCache = new Map();

// Типизированные плоские пакетные буферы спецэффектов (0 аллокаций и 1 смена compositeOp за кадр)
const MAX_WET_STREAKS = 128;
const WET_STREAK_STRIDE = 7;
const _wetStreakBuf = new Float32Array(MAX_WET_STREAKS * WET_STREAK_STRIDE);
let _wetStreakCount = 0;

const MAX_ANAMORPHIC_FLARES = 64;
const ANAMORPHIC_STRIDE = 6;
const _anamorphicBuf = new Float32Array(MAX_ANAMORPHIC_FLARES * ANAMORPHIC_STRIDE);
let _anamorphicCount = 0;

/**
 * Сброс пакетных очередей спецэффектов в начале каждого кадра (вызывается из renderer.js)
 */
export function resetSynthwaveFxBatches() {
  _wetStreakCount = 0;
  _anamorphicCount = 0;
}

/**
 * Создаёт один предзапечённый вертикальный спрайт отражения огня на мокром асфальте (32 × 64 px)
 */
function buildWetStreakTexture(coreRgb, glowRgb) {
  const c = document.createElement('canvas');
  c.width = WET_STREAK_TEX_W;
  c.height = WET_STREAK_TEX_H;
  const g = c.getContext('2d');
  if (!g) return c;

  const cx = WET_STREAK_TEX_W * 0.5;
  const vGrad = g.createLinearGradient(0, 0, 0, WET_STREAK_TEX_H);
  vGrad.addColorStop(0.00, `rgba(${coreRgb}, 0.00)`);
  vGrad.addColorStop(0.10, `rgba(${coreRgb}, 0.86)`);
  vGrad.addColorStop(0.30, `rgba(${glowRgb}, 0.52)`);
  vGrad.addColorStop(0.66, `rgba(${glowRgb}, 0.20)`);
  vGrad.addColorStop(1.00, `rgba(${glowRgb}, 0.00)`);
  g.fillStyle = vGrad;
  g.fillRect(0, 0, WET_STREAK_TEX_W, WET_STREAK_TEX_H);

  // Мягкое горизонтальное скругление краёв мазка (destination-in) для естественного рассеивания на воде
  g.globalCompositeOperation = 'destination-in';
  const hGrad = g.createLinearGradient(0, 0, WET_STREAK_TEX_W, 0);
  hGrad.addColorStop(0.00, 'rgba(0,0,0,0)');
  hGrad.addColorStop(0.24, 'rgba(0,0,0,0.62)');
  hGrad.addColorStop(0.50, 'rgba(0,0,0,1)');
  hGrad.addColorStop(0.76, 'rgba(0,0,0,0.62)');
  hGrad.addColorStop(1.00, 'rgba(0,0,0,0)');
  g.fillStyle = hGrad;
  g.fillRect(0, 0, WET_STREAK_TEX_W, WET_STREAK_TEX_H);

  // Деликатная зернистость мокрого асфальта (горизонтальные микро-перепады)
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = 'rgba(0,0,0,0.14)';
  for (let y = 5; y < WET_STREAK_TEX_H; y += 6) {
    g.fillRect(0, y, WET_STREAK_TEX_W, 1.4);
  }

  // Мягкое эллиптическое световое ядро без резкой прямоугольной кромки
  g.globalCompositeOperation = 'source-over';
  const coreGrad = g.createRadialGradient(cx, 10, 1, cx, 11, 8.5);
  coreGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.34)');
  coreGrad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  g.fillStyle = coreGrad;
  g.beginPath();
  g.ellipse(cx, 11, 5.5, 9.5, 0, 0, Math.PI * 2);
  g.fill();
  return c;
}

/**
 * Создаёт один предзапечённый спрайт горизонтальной анаморфной иглы света 80-х (128 × 12 px)
 */
function buildAnamorphicTexture(midRgb, tailRgb) {
  const c = document.createElement('canvas');
  c.width = ANAMORPHIC_TEX_W;
  c.height = ANAMORPHIC_TEX_H;
  const g = c.getContext('2d');
  if (!g) return c;

  const cy = ANAMORPHIC_TEX_H * 0.5;
  const hGrad = g.createLinearGradient(0, 0, ANAMORPHIC_TEX_W, 0);
  hGrad.addColorStop(0.00, `rgba(${tailRgb}, 0.0)`);
  hGrad.addColorStop(0.24, `rgba(${tailRgb}, 0.22)`);
  hGrad.addColorStop(0.43, `rgba(${midRgb}, 0.68)`);
  hGrad.addColorStop(0.50, 'rgba(255, 255, 255, 0.94)');
  hGrad.addColorStop(0.57, `rgba(${midRgb}, 0.68)`);
  hGrad.addColorStop(0.76, `rgba(${tailRgb}, 0.22)`);
  hGrad.addColorStop(1.00, `rgba(${tailRgb}, 0.0)`);

  g.fillStyle = hGrad;
  g.beginPath();
  g.moveTo(0, cy);
  g.quadraticCurveTo(ANAMORPHIC_TEX_W * 0.5, 1.0, ANAMORPHIC_TEX_W, cy);
  g.quadraticCurveTo(ANAMORPHIC_TEX_W * 0.5, ANAMORPHIC_TEX_H - 1.0, 0, cy);
  g.closePath();
  g.fill();

  return c;
}

/**
 * Гарантирует однократное запекание текстур мокрых шлейфов и анаморфных лучей
 */
function ensureSynthwaveFxCaches() {
  if (!wetStreakSprites) {
    try {
      wetStreakSprites = [
        buildWetStreakTexture('255, 110, 140', '255, 34, 92'),   // RED
        buildWetStreakTexture('210, 252, 255', '0, 224, 255'),   // CYAN
        buildWetStreakTexture('255, 160, 220', '255, 42, 133'),  // PINK
        buildWetStreakTexture('255, 240, 175', '255, 182, 18'),  // AMBER
        buildWetStreakTexture('255, 255, 255', '196, 238, 255')  // WHITE
      ];
    } catch (e) {
      wetStreakSprites = null;
    }
  }
  if (!anamorphicSprites) {
    try {
      anamorphicSprites = [
        buildAnamorphicTexture('120, 245, 255', '0, 180, 255'),  // CYAN
        buildAnamorphicTexture('255, 130, 200', '255, 30, 125'), // PINK
        buildAnamorphicTexture('255, 228, 130', '255, 138, 0')   // AMBER
      ];
    } catch (e) {
      anamorphicSprites = null;
    }
  }
}

/**
 * Добавляет вертикальный световой шлейф мокрого асфальта в плоский пакетный буфер
 */
export function queueWetStreak(type, x, y, w, h, alpha, clipY = LOGICAL_HEIGHT + 24) {
  if (_wetStreakCount >= MAX_WET_STREAKS || alpha <= 0.01 || w <= 0.5 || h <= 0.5) return;
  const idx = _wetStreakCount * WET_STREAK_STRIDE;
  _wetStreakBuf[idx] = type;
  _wetStreakBuf[idx + 1] = x;
  _wetStreakBuf[idx + 2] = y;
  _wetStreakBuf[idx + 3] = w;
  _wetStreakBuf[idx + 4] = h;
  _wetStreakBuf[idx + 5] = alpha;
  _wetStreakBuf[idx + 6] = clipY;
  _wetStreakCount++;
}

/**
 * Отрисовка всех накопленных шлейфов на мокром асфальте за один пакетный проход
 */
export function flushWetStreaks(ctx) {
  if (_wetStreakCount === 0) return;
  ensureSynthwaveFxCaches();
  if (!wetStreakSprites) {
    _wetStreakCount = 0;
    return;
  }

  const isSoftLight = state.settings.lightStyle === 'soft';
  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;

  if (isSoftLight) {
    ctx.globalCompositeOperation = 'screen';
  }

  for (let i = 0; i < _wetStreakCount; i++) {
    const idx = i * WET_STREAK_STRIDE;
    const tex = wetStreakSprites[_wetStreakBuf[idx] | 0];
    if (!tex) continue;

    const x = _wetStreakBuf[idx + 1];
    const y = _wetStreakBuf[idx + 2];
    const w = _wetStreakBuf[idx + 3];
    const h = _wetStreakBuf[idx + 4];
    const alpha = _wetStreakBuf[idx + 5];
    const clipY = _wetStreakBuf[idx + 6];

    const maxH = clipY - y;
    if (maxH <= 1) continue;

    const drawH = maxH < h ? maxH : h;
    ctx.globalAlpha = prevAlpha * (isSoftLight ? alpha : alpha * 0.85);
    if (drawH < h) {
      const srcH = Math.max(1, (drawH / h) * WET_STREAK_TEX_H);
      ctx.drawImage(tex, 0, 0, WET_STREAK_TEX_W, srcH, x - w * 0.5, y, w, drawH);
    } else {
      ctx.drawImage(tex, x - w * 0.5, y, w, h);
    }
  }

  ctx.globalAlpha = prevAlpha;
  if (isSoftLight) {
    ctx.globalCompositeOperation = prevComp;
  }
  _wetStreakCount = 0;
}

/**
 * Немедленная отрисовка горизонтальной анаморфной иглы света строго на 3D-глубине источника
 * (ближние автомобили, арки и 3D-дома честно перекрывают лучи от более дальних огней).
 */
export function drawAnamorphicFlareImmediate(ctx, type, cx, cy, w, h, alpha) {
  if (alpha <= 0.01 || w <= 2 || h <= 0.5) return;
  ensureSynthwaveFxCaches();
  if (!anamorphicSprites) return;
  const tex = anamorphicSprites[type | 0];
  if (!tex) return;

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
  ctx.globalAlpha = prevAlpha * alpha;
  ctx.drawImage(tex, cx - w * 0.5, cy - h * 0.5, w, h);
  ctx.globalAlpha = prevAlpha;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
}

/**
 * Добавляет горизонтальный анаморфный блик оптики 80-х в плоский пакетный буфер
 */
export function queueAnamorphicFlare(type, cx, cy, w, h, alpha) {
  if (_anamorphicCount >= MAX_ANAMORPHIC_FLARES || alpha <= 0.01 || w <= 2 || h <= 0.5) return;
  const idx = _anamorphicCount * ANAMORPHIC_STRIDE;
  _anamorphicBuf[idx] = type;
  _anamorphicBuf[idx + 1] = cx;
  _anamorphicBuf[idx + 2] = cy;
  _anamorphicBuf[idx + 3] = w;
  _anamorphicBuf[idx + 4] = h;
  _anamorphicBuf[idx + 5] = alpha;
  _anamorphicCount++;
}

/**
 * Отрисовка всех накопленных анаморфных лучей за единственный пакетный проход
 */
export function flushAnamorphicFlares(ctx) {
  if (_anamorphicCount === 0) return;
  ensureSynthwaveFxCaches();
  if (!anamorphicSprites) {
    _anamorphicCount = 0;
    return;
  }

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  ctx.globalCompositeOperation = 'screen';

  for (let i = 0; i < _anamorphicCount; i++) {
    const idx = i * ANAMORPHIC_STRIDE;
    const tex = anamorphicSprites[_anamorphicBuf[idx] | 0];
    if (!tex) continue;

    const cx = _anamorphicBuf[idx + 1];
    const cy = _anamorphicBuf[idx + 2];
    const w = _anamorphicBuf[idx + 3];
    const h = _anamorphicBuf[idx + 4];
    const alpha = _anamorphicBuf[idx + 5];

    ctx.globalAlpha = prevAlpha * alpha;
    ctx.drawImage(tex, cx - w * 0.5, cy - h * 0.5, w, h);
  }

  ctx.globalAlpha = prevAlpha;
  ctx.globalCompositeOperation = prevComp;
  _anamorphicCount = 0;
}

/**
 * Возвращает кэшированный offscreen-спрайт мягкого светового ореола (запекается 1 раз на пресет).
 * Заменяет десятки тяжёлых createRadialGradient() на быстрый аппаратный drawImage().
 */
export function getLightHaloSprite(softStops) {
  if (!softStops || !softStops.length) return null;

  const fromWeak = haloWeakCache.get(softStops);
  if (fromWeak) return fromWeak;

  let key = '';
  for (let i = 0; i < softStops.length; i++) {
    key += `${softStops[i][0]}:${softStops[i][1]}|`;
  }
  const fromMap = haloStringCache.get(key);
  if (fromMap) {
    haloWeakCache.set(softStops, fromMap);
    return fromMap;
  }

  const size = HALO_SPRITE_SIZE;
  const half = size * 0.5;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (octx) {
    const grad = octx.createRadialGradient(half, half, half * 0.08, half, half, half);
    for (let i = 0; i < softStops.length; i++) {
      grad.addColorStop(softStops[i][0], softStops[i][1]);
    }
    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(half, half, half, 0, Math.PI * 2);
    octx.fill();
  }

  if (haloStringCache.size >= 32) {
    haloStringCache.delete(haloStringCache.keys().next().value);
  }
  haloStringCache.set(key, off);
  haloWeakCache.set(softStops, off);
  return off;
}

/**
 * Отрисовка ореола источника света без накладных расходов ctx.save()/restore() и без создания градиентов
 */
export function drawLightHalo(ctx, x, y, hardRadius, hardColor, softRadius, softStops, alphaScale = 1) {
  const clampedAlpha = MathUtil.clamp(alphaScale, 0, 1);
  if (clampedAlpha <= 0.01) return;

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * clampedAlpha;

  if (state.settings.lightStyle === 'soft') {
    const r = Math.max(2, softRadius);
    const sprite = getLightHaloSprite(softStops);
    if (sprite) {
      const prevComp = ctx.globalCompositeOperation;
      if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
      ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
      if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
      ctx.globalAlpha = prevAlpha;
      return;
    }
  }

  ctx.fillStyle = hardColor;
  ctx.beginPath();
  ctx.arc(x, y, hardRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = prevAlpha;
}

/**
 * Перспективная проекция мировой точки в экранные координаты
 */
export function project(p, cameraX, cameraY, cameraZ, cameraDepth, width, height, roadWidth, pitchOffset = 0) {
  p.camera.x = (p.world.x || 0) - cameraX;
  p.camera.y = (p.world.y || 0) - cameraY;
  p.camera.z = (p.world.z || 0) - cameraZ;
  p.screen.scale = cameraDepth / Math.max(1, p.camera.z);
  p.screen.x = (width * 0.5) + (p.screen.scale * p.camera.x * PROJ_HALF_WIDTH);
  p.screen.y = (height * 0.5) + pitchOffset - (p.screen.scale * p.camera.y * height * 0.5);
  p.screen.w = p.screen.scale * roadWidth * PROJ_HALF_WIDTH;
}

/**
 * Вычисляет экранное положение оси дороги в произвольной продольной координате worldZ.
 * Поддерживает передачу выходного объекта out для работы с нулевыми аллокациями в горячем цикле.
 */
export function sampleRoadAtZ(worldZ, out = null) {
  const seg = findSegment(worldZ);
  if (!seg || seg.projectedFrame !== state.frameCounter) return null;

  const wrappedZ = ((worldZ % state.trackLength) + state.trackLength) % state.trackLength;
  const t = MathUtil.percentRemaining(wrappedZ, SEGMENT_LENGTH);

  const camX = MathUtil.lerp(seg.p1.camera.x, seg.p2.camera.x, t);
  const camY = MathUtil.lerp(seg.p1.camera.y, seg.p2.camera.y, t);
  const camZ = MathUtil.lerp(seg.p1.camera.z, seg.p2.camera.z, t);
  if (camZ <= MIN_SAMPLE_CAM_Z) return null;

  const scale = state.activeCameraDepth / camZ;
  const target = out || { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
  target.camZ = camZ;
  target.scale = scale;
  target.roadCenterX = (state.logicalWidth * 0.5) + scale * camX * PROJ_HALF_WIDTH;
  target.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch - scale * camY * (LOGICAL_HEIGHT * 0.5);
  target.clipY = seg.clip;
  return target;
}

/**
 * Применяет отсечение по гребню рельефа (clipY) с запасом сверху на случай крена камеры
 */
export function beginHorizonClip(ctx, clipY) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(-48, -64, state.logicalWidth + 96, Math.max(0, clipY + 64));
  ctx.clip();
}

/**
 * Отрисовка непрозрачного полигона полотна с 0.55 px нижним перекрытием для устранения швов
 */
export function renderPolygon(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  const by1 = y1 + 0.55;
  const by2 = y2 + 0.55;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, by1);
  ctx.lineTo(x2, by2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
  ctx.fill();
}

/**
 * Точная отрисовка четырёхугольника без нахлёста (используется для полупрозрачных слоёв и 3D-граней)
 */
export function fillQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
  ctx.fill();
}

/**
 * Отрисовка четырёхугольника со скруглёнными углами в перспективе (для мягкой тени автомобилей)
 */
export function fillRoundedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, roundFrac, color) {
  const r = MathUtil.clamp(roundFrac, 0, 0.48);
  const inv = 1 - r;

  const ax1 = x1 * inv + x2 * r;
  const ay1 = y1 * inv + y2 * r;
  const bx1 = x1 * r + x2 * inv;
  const by1 = y1 * r + y2 * inv;

  const ax2 = x2 * inv + x3 * r;
  const ay2 = y2 * inv + y3 * r;
  const bx2 = x2 * r + x3 * inv;
  const by2 = y2 * r + y3 * inv;

  const ax3 = x3 * inv + x4 * r;
  const ay3 = y3 * inv + y4 * r;
  const bx3 = x3 * r + x4 * inv;
  const by3 = y3 * r + y4 * inv;

  const ax4 = x4 * inv + x1 * r;
  const ay4 = y4 * inv + y1 * r;
  const bx4 = x4 * r + x1 * inv;
  const by4 = y4 * r + y1 * inv;

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(ax1, ay1);
  ctx.lineTo(bx1, by1);
  ctx.quadraticCurveTo(x2, y2, ax2, ay2);
  ctx.lineTo(bx2, by2);
  ctx.quadraticCurveTo(x3, y3, ax3, ay3);
  ctx.lineTo(bx3, by3);
  ctx.quadraticCurveTo(x4, y4, ax4, ay4);
  ctx.lineTo(bx4, by4);
  ctx.quadraticCurveTo(x1, y1, ax1, ay1);
  ctx.closePath();
  ctx.fill();
}

/**
 * Периферийные неоновые штрихи рассекаемого воздуха на максимальной скорости (> 275 км/ч) или в слипстриме.
 * Не заходят в центральную зону обзора дороги и рисуются за один пакетный stroke().
 */
export function renderSpeedLines(ctx) {
  if (state.gameState !== STATE.PLAYING || state.isPaused) return;

  const currentKmh = (Math.max(0, state.speed) / MAX_SPEED) * BASE_MAX_KMH;
  const minKmh = SYNTHWAVE_CONFIG.speedLinesMinKmh;
  if (!state.isSlipstreaming && currentKmh < minKmh) return;

  const speedIntensity = state.isSlipstreaming
    ? 0.92
    : MathUtil.clamp((currentKmh - minKmh) / Math.max(1, BASE_MAX_KMH - minKmh), 0, 1);
  if (speedIntensity <= 0.02) return;

  const LOGICAL_WIDTH = state.logicalWidth;
  const quality = state.fxQualityScale || 1.0;
  const lineCount = Math.min(
    SPEED_LINE_ANGLES.length,
    Math.max(4, Math.round(SYNTHWAVE_CONFIG.speedLinesCount * quality))
  );

  const vanishX = LOGICAL_WIDTH * 0.5 - state.cameraLagX * 45;
  const vanishY = LOGICAL_HEIGHT * 0.48 + state.cameraPitch;
  const maxR = Math.hypot(LOGICAL_WIDTH * 0.55, LOGICAL_HEIGHT * 0.55);
  const timePhase = state.animClockMs * 0.0055 * (0.8 + speedIntensity * 0.7);

  ctx.save();
  ctx.lineWidth = state.isSlipstreaming ? 1.8 : 1.4;
  ctx.lineCap = 'round';
  ctx.strokeStyle = state.isSlipstreaming
    ? `rgba(57, 255, 20, ${(0.34 * speedIntensity).toFixed(2)})`
    : `rgba(0, 240, 255, ${(0.28 * speedIntensity).toFixed(2)})`;

  ctx.beginPath();
  for (let i = 0; i < lineCount; i++) {
    const ang = SPEED_LINE_ANGLES[i];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    // Циклическое вылетание штриха только во внешней периферийной зоне (от 0.62 до 1.05 maxR)
    const phase = (timePhase + i * 0.37) % 1;
    const r0 = maxR * (0.62 + phase * 0.34);
    const len = maxR * (0.08 + speedIntensity * 0.09);
    const r1 = r0 + len;

    ctx.moveTo(vanishX + cosA * r0, vanishY + sinA * r0);
    ctx.lineTo(vanishX + cosA * r1, vanishY + sinA * r1);
  }
  ctx.stroke();
  ctx.restore();
}