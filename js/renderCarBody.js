import {
  SEGMENT_LENGTH,
  OFF_ROAD_THRESHOLD_X,
  SYNTHWAVE_CONFIG
} from './config.js';
import { MathUtil, getShortestTrackDz } from './utils.js';
import { state, findSegment, isWetRoadActive, getActiveRenderProfile } from './state.js';
import { fillQuad, fillRoundedQuad } from './renderCore.js';

// Продольные и колёсные пропорции 3D-кузовов по архетипам автомобилей
export const CAR_BODY_PROFILES = Object.freeze({
  coupe: Object.freeze({ tCR: 0.18, tRR: 0.30, tRF: 0.64, tCF: 0.76, roofHalfFrac: 0.315, tAxleNear: 0.22, tAxleFar: 0.82, dtWheel: 0.086, wheelRFrac: 0.215 }),
  sport: Object.freeze({ tCR: 0.16, tRR: 0.28, tRF: 0.62, tCF: 0.75, roofHalfFrac: 0.300, tAxleNear: 0.22, tAxleFar: 0.82, dtWheel: 0.088, wheelRFrac: 0.215 }),
  sedan: Object.freeze({ tCR: 0.16, tRR: 0.26, tRF: 0.67, tCF: 0.78, roofHalfFrac: 0.330, tAxleNear: 0.21, tAxleFar: 0.82, dtWheel: 0.084, wheelRFrac: 0.210 }),
  van:   Object.freeze({ tCR: 0.07, tRR: 0.13, tRF: 0.82, tCF: 0.91, roofHalfFrac: 0.360, tAxleNear: 0.21, tAxleFar: 0.81, dtWheel: 0.078, wheelRFrac: 0.175 })
});

// Константы вертикального и поперечного сечения кузова
export const BODY_MID = 0.40;
export const BODY_SHOULDER = 0.59;
export const GLASS_BOT = 0.63;
export const GLASS_TOP = 0.92;
export const ROOF_TOP = 0.98;

export const BODY_W_BOT = 0.466;
export const BODY_W_BUMPER_TOP = 0.468;
export const BODY_W_MID = 0.470;
export const BODY_W_TOP = 0.468;
export const TIRE_OUTER_FRAC = 0.460;

// Базовый порог дистанционного LOD (для обратной совместимости; активные пороги берутся из renderProfile)
export const CAR_SILHOUETTE_LOD_W = 8.5;

// Конфигурации стоек бокового остекления без аллокации массивов на кадр
const PILLARS_VAN = Object.freeze([0.36, 0.68]);
const PILLARS_SEDAN = Object.freeze([0.50]);

// Лучи трещин заднего стекла при повреждениях игрока
const REAR_GLASS_CRACK_RAYS = Object.freeze([
  Object.freeze([-0.14, -0.22]),
  Object.freeze([0.16, -0.18]),
  Object.freeze([-0.18, 0.14]),
  Object.freeze([0.14, 0.16]),
  Object.freeze([0.02, -0.25]),
  Object.freeze([-0.05, 0.18])
]);

// Слои полутени для мягкого режима освещения (используются только при profile.enableSoftShadows)
const SOFT_SHADOW_LAYERS = Object.freeze([
  Object.freeze({ wPad: 0.095, rExt: 0.085, fExt: 0.090, round: 0.17, color: 'rgba(7, 2, 18, 0.05)' }),
  Object.freeze({ wPad: 0.058, rExt: 0.055, fExt: 0.058, round: 0.15, color: 'rgba(7, 2, 18, 0.07)' }),
  Object.freeze({ wPad: 0.028, rExt: 0.028, fExt: 0.030, round: 0.13, color: 'rgba(7, 2, 18, 0.10)' }),
  Object.freeze({ wPad: 0.004, rExt: 0.008, fExt: 0.008, round: 0.11, color: 'rgba(7, 2, 18, 0.14)' }),
  Object.freeze({ wPad: -0.022, rExt: -0.018, fExt: -0.018, round: 0.09, color: 'rgba(7, 2, 18, 0.20)' })
]);

const SOFT_SHADOW_FAR_LAYERS = Object.freeze([
  Object.freeze({ wPad: 0.055, rExt: 0.045, fExt: 0.050, round: 0.14, color: 'rgba(7, 2, 18, 0.14)' }),
  Object.freeze({ wPad: -0.005, rExt: 0.000, fExt: 0.000, round: 0.10, color: 'rgba(7, 2, 18, 0.28)' })
]);

// Цветовые таблицы для мягкого двухслойного бегущего блика по кузову игрока (0 аллокаций строк в кадре)
const SWEEP_COLOR_STEPS = 20;
const SWEEP_CYAN_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(148, 248, 255, ${(i * 0.018).toFixed(3)})`)
);
const SWEEP_PINK_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(255, 118, 206, ${(i * 0.020).toFixed(3)})`)
);
const SWEEP_AMBER_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(255, 232, 132, ${(i * 0.020).toFixed(3)})`)
);
const SWEEP_CYAN_HALO_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(80, 232, 255, ${(i * 0.009).toFixed(3)})`)
);
const SWEEP_PINK_HALO_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(255, 68, 172, ${(i * 0.010).toFixed(3)})`)
);
const SWEEP_AMBER_HALO_COLORS = Object.freeze(
  Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(255, 198, 72, ${(i * 0.010).toFixed(3)})`)
);

// Предрасчитанные таблицы единичных многоугольников для быстрых колёс и арок (заменяют save/transform/arc/restore)
function buildUnitPolygonLut(sides) {
  const cos = new Float32Array(sides);
  const sin = new Float32Array(sides);
  const step = (Math.PI * 2) / sides;
  for (let i = 0; i < sides; i++) {
    const ang = i * step;
    cos[i] = Math.cos(ang);
    sin[i] = Math.sin(ang);
  }
  return Object.freeze({ sides, cos, sin });
}

const WHEEL_HEX_LUT = buildUnitPolygonLut(6);
const WHEEL_OCT_LUT = buildUnitPolygonLut(8);
const WHEEL_DODEC_LUT = buildUnitPolygonLut(12);

const ARCH_RADIUS_LOCAL = 1.18;

function buildWheelArchLut(bodyClearance, wheelRFrac, segments = 9) {
  const ySill = (bodyClearance / wheelRFrac) - 1;
  const startAng = Math.asin(MathUtil.clamp(ySill / ARCH_RADIUS_LOCAL, -0.35, 0.72));
  const endAng = Math.PI - startAng;
  const count = segments + 1;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const ang = startAng + ((endAng - startAng) * i) / segments;
    x[i] = ARCH_RADIUS_LOCAL * Math.cos(ang);
    y[i] = ARCH_RADIUS_LOCAL * Math.sin(ang);
  }
  return Object.freeze({ startAng, count, x, y });
}

const ARCH_LUT_SPORT = buildWheelArchLut(0.22, 0.215, 9);
const ARCH_LUT_SEDAN = buildWheelArchLut(0.22, 0.210, 9);
const ARCH_LUT_VAN   = buildWheelArchLut(0.20, 0.175, 9);

function selectWheelArchLut(C) {
  if (C.isVan) return ARCH_LUT_VAN;
  return C.wheelRFrac < 0.213 ? ARCH_LUT_SEDAN : ARCH_LUT_SPORT;
}

// Высота запечённых градиентных LUT-текстур (заменяют ежекадровые ctx.createLinearGradient)
const GRAD_LUT_W = 4;
const GRAD_LUT_H = 64;

const GRAD_PRESETS = Object.freeze({
  sideOncoming: Object.freeze([[0.0, '#48cae4'], [0.45, '#1b4965'], [1.0, '#0b132b']]),
  sideSameDir:  Object.freeze([[0.0, '#2c7da0'], [0.45, '#162647'], [1.0, '#091124']]),
  nearOncoming: Object.freeze([[0.0, '#90e0ef'], [0.55, '#0096c7'], [1.0, '#14213d']]),
  nearSameDir:  Object.freeze([[0.0, '#4cc9f0'], [0.45, '#1d4e89'], [1.0, '#102542']]),
  hoodSoot:     Object.freeze([[0.0, 'rgba(12, 8, 20, 0.58)'], [1.0, 'rgba(12, 8, 20, 0.16)']]),
  oncomingCone: Object.freeze([[0.0, 'rgba(215, 252, 255, 0.26)'], [0.6, 'rgba(170, 242, 255, 0.10)'], [1.0, 'rgba(140, 230, 255, 0.0)']])
});

// Кэш запечённых CanvasPattern и переиспользуемая матрица трансформации (0 аллокаций на кадр)
let cachedGradCtx = null;
let cachedGradPatterns = null;
const _gradMatrix = typeof DOMMatrix !== 'undefined' ? new DOMMatrix() : null;

/**
 * Добавляет четырёхугольник в текущий открытый путь (для пакетного fill() стоек и панелей)
 */
function traceQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

/**
 * Аналитически проецирует предрасчитанный многоугольник колеса в экранные координаты без ctx.transform() и ctx.arc()
 */
function traceProjectedWheelPoly(ctx, ox, oy, ux, uy, wheelR, radiusMult, lut) {
  const ex = ux * radiusMult;
  const ey = uy * radiusMult;
  const er = wheelR * radiusMult;
  const cosArr = lut.cos;
  const sinArr = lut.sin;
  const n = lut.sides;

  ctx.moveTo(ox + ex * cosArr[0], oy + ey * cosArr[0] - er * sinArr[0]);
  for (let i = 1; i < n; i++) {
    const c = cosArr[i];
    const s = sinArr[i];
    ctx.lineTo(ox + ex * c, oy + ey * c - er * s);
  }
  ctx.closePath();
}

/**
 * Аналитически проецирует вырез колёсной арки крыла в экранные координаты без ctx.transform() и ctx.arc()
 */
function traceProjectedArchPoly(ctx, ox, oy, ux, uy, wheelR, archLut) {
  const xArr = archLut.x;
  const yArr = archLut.y;
  const n = archLut.count;

  ctx.moveTo(ox + ux * xArr[0], oy + uy * xArr[0] - wheelR * yArr[0]);
  for (let i = 1; i < n; i++) {
    const lx = xArr[i];
    const ly = yArr[i];
    ctx.lineTo(ox + ux * lx, oy + uy * lx - wheelR * ly);
  }
  ctx.closePath();
}

/**
 * Однократно запекает градиентные текстуры стёкол, копоти капота и конуса фар в CanvasPattern
 */
function ensureCarGradientPatterns(ctx) {
  if (cachedGradPatterns && cachedGradCtx === ctx) return cachedGradPatterns;
  if (!_gradMatrix) return null;

  try {
    const patterns = {};
    const keys = Object.keys(GRAD_PRESETS);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const stops = GRAD_PRESETS[key];
      const off = document.createElement('canvas');
      off.width = GRAD_LUT_W;
      off.height = GRAD_LUT_H;
      const g = off.getContext('2d');
      if (g) {
        const grad = g.createLinearGradient(0, 1, 0, GRAD_LUT_H - 1);
        for (let s = 0; s < stops.length; s++) {
          grad.addColorStop(stops[s][0], stops[s][1]);
        }
        g.fillStyle = grad;
        g.fillRect(0, 0, GRAD_LUT_W, GRAD_LUT_H);
      }
      const pat = ctx.createPattern(off, 'repeat');
      if (!pat || typeof pat.setTransform !== 'function') {
        cachedGradPatterns = null;
        return null;
      }
      patterns[key] = pat;
    }
    cachedGradPatterns = patterns;
    cachedGradCtx = ctx;
    return patterns;
  } catch (e) {
    cachedGradPatterns = null;
    return null;
  }
}

/**
 * Привязывает запечённый вертикальный градиент-паттерн к интервалу [topY..botY].
 * На пресете Low и при сильном авто-снижении fxQualityScale возвращает плоский цвет,
 * а на High/Ultra работает без искусственного порога высоты стекла, исключая скачок цвета вблизи.
 */
export function getMappedGradientFill(ctx, presetKey, topY, botY, fallbackColor) {
  const span = botY - topY;
  const profile = getActiveRenderProfile();
  const minSpan = profile.tier === 'medium' ? 3.5 : 1.2;
  if (span < minSpan || profile.tier === 'low' || (state.fxQualityScale || 1.0) < 0.70) {
    return fallbackColor;
  }

  const patterns = ensureCarGradientPatterns(ctx);
  if (!patterns) return fallbackColor;
  const pat = patterns[presetKey];
  if (!pat) return fallbackColor;

  const scaleY = span / (GRAD_LUT_H - 2);
  _gradMatrix.a = 1;
  _gradMatrix.b = 0;
  _gradMatrix.c = 0;
  _gradMatrix.d = scaleY;
  _gradMatrix.e = 0;
  _gradMatrix.f = topY - scaleY;
  pat.setTransform(_gradMatrix);
  return pat;
}

export function createSectionSlot() {
  return { t: 0, cx: 0, cy: 0, w: 0, h: 0 };
}

function createPointSlot() {
  return { x: 0, y: 0, t: 0 };
}

function createWheelMetricsSlot() {
  return {
    saW: 0,
    wheelR: 0,
    ox: 0,
    oy: 0,
    ix: 0,
    iy: 0,
    uxOut: 0,
    uxIn: 0,
    uy: 0,
    effUx: 0,
    effUxMag: 0,
    valid: false
  };
}

// Переиспользуемые scratch-буферы сечений, колёс обеих осей, точек кабины и фазы бегущего света (0 аллокаций в кадре)
const _bodyLightSweep = { active: false, phase: 0, sourceType: 1, intensity: 0 };
const _secW0 = createSectionSlot();
const _secW1 = createSectionSlot();
const _secW2 = createSectionSlot();
const _secTmpA = createSectionSlot();
const _secTmpB = createSectionSlot();

const _wheelTreadSlot = createWheelMetricsSlot();
const _axleSlots = [createWheelMetricsSlot(), createWheelMetricsSlot()];

const _pt1 = createPointSlot();
const _pt2 = createPointSlot();
const _pt3 = createPointSlot();
const _pt4 = createPointSlot();

/**
 * Перспективно-корректная интерполяция (1/z) поперечного сечения автомобиля вдоль его продольной оси [0..1]
 */
export function evalCarSection(C, t, out) {
  const u = MathUtil.clamp((t - C.nearFrac) / C.visibleSpanFrac, 0, 1);
  const denom = Math.max(1e-6, (1 - u) * C.farScale + u * C.nearScale);
  const uProj = (u * C.nearScale) / denom;
  out.t = t;
  out.cx = MathUtil.lerp(C.cxNear, C.cxFar, uProj);
  out.cy = MathUtil.lerp(C.cyNear, C.cyFar, uProj);
  out.w = MathUtil.lerp(C.wNear, C.wFar, uProj);
  out.h = MathUtil.lerp(C.hNear, C.hFar, uProj);
  return out;
}

/**
 * Вычисляет точку на наклонной боковой грани кабины (для окон и средних стоек) без создания объектов
 */
function evalCabinPoint(C, sideSign, u, v, outPt) {
  const tRearU = MathUtil.lerp(C.tCR, C.tRR, u);
  const tFrontU = MathUtil.lerp(C.tCF, C.tRF, u);
  const spanU = Math.max(0.001, tFrontU - tRearU);
  const vClamped = Math.max(v, (C.nearFrac - tRearU) / spanU);
  const t = MathUtil.lerp(tRearU, tFrontU, MathUtil.clamp(vClamped, 0, 1));
  const s = evalCarSection(C, t, _secTmpA);
  const hFrac = MathUtil.lerp(BODY_SHOULDER, ROOF_TOP, u);
  const wFrac = MathUtil.lerp(BODY_W_TOP, C.roofHalfFrac, u);
  outPt.x = s.cx + sideSign * s.w * wFrac;
  outPt.y = s.cy - s.h * hFrac;
  outPt.t = t;
  return outPt;
}

/**
 * Точная проверка видимости нижней боковины кузова (backface-culling без скачка при переходе через оптическую ось)
 */
export function computeLowerFlankSpanPx(C, sideSign) {
  const edge0X = C.s0.cx + sideSign * C.s0.w * BODY_W_TOP;
  const edge1X = C.s1.cx + sideSign * C.s1.w * BODY_W_TOP;
  return sideSign * (edge1X - edge0X);
}

/**
 * Расчёт 3D-геометрии колеса на оси tAxle в перспективе кузова в переданный мономорфный слот out
 */
function computeWheelMetrics(C, sideSign, tAxle, out) {
  if (tAxle < C.nearFrac) {
    out.valid = false;
    return null;
  }

  const sa = evalCarSection(C, tAxle, _secW0);
  const wheelR = Math.min(sa.h * 0.28, Math.max(0.5, sa.h * C.wheelRFrac));
  const t1 = Math.max(C.nearFrac, tAxle - C.dtWheel);
  const t2 = Math.min(1.0, tAxle + C.dtWheel);
  const spanT = Math.max(0.01, t2 - t1);
  const sBack = evalCarSection(C, t1, _secW1);
  const sFront = evalCarSection(C, t2, _secW2);
  const halfScale = C.dtWheel / spanT;

  const ox = sa.cx + sideSign * sa.w * TIRE_OUTER_FRAC;
  const oy = sa.cy - wheelR;
  const ix = sa.cx + sideSign * sa.w * C.tireInnerFrac;

  out.saW = sa.w;
  out.wheelR = wheelR;
  out.ox = ox;
  out.oy = oy;
  out.ix = ix;
  out.iy = oy;
  out.uxOut = ((sFront.cx + sideSign * sFront.w * TIRE_OUTER_FRAC) - (sBack.cx + sideSign * sBack.w * TIRE_OUTER_FRAC)) * halfScale;
  out.uxIn = ((sFront.cx + sideSign * sFront.w * C.tireInnerFrac) - (sBack.cx + sideSign * sBack.w * C.tireInnerFrac)) * halfScale;
  out.uy = (sFront.cy - sBack.cy) * halfScale;
  out.valid = true;

  return out;
}

/**
 * Сбрасывает состояние бегущего светового блика (для остановленного авто на экране Game Over)
 */
export function resetPlayerBodyLightSweep() {
  _bodyLightSweep.active = false;
}

/**
 * Вычисляет фазу бегущего блика по кузову автомобиля игрока от ближайшего фонаря или арки над трассой
 */
export function computePlayerBodyLightSweep(playerWorldZ) {
  _bodyLightSweep.active = false;

  if (!getActiveRenderProfile().enableBodyLightSweep) return _bodyLightSweep;

  const absPlayerX = Math.abs(state.playerX);
  if (absPlayerX >= OFF_ROAD_THRESHOLD_X) return _bodyLightSweep;

  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  if (!totalSegs || trackLength <= 0) return _bodyLightSweep;

  const rangeZ = SYNTHWAVE_CONFIG.bodyLightSweepRangeZ;
  const behindPadZ = 140;
  const centerSeg = findSegment(playerWorldZ);
  if (!centerSeg) return _bodyLightSweep;

  const segSpanAhead = Math.ceil(rangeZ / SEGMENT_LENGTH) + 1;
  let bestDist = Infinity;
  let bestSourceType = 0;

  for (let offset = -1; offset <= segSpanAhead; offset++) {
    const seg = segments[(centerSeg.index + offset + totalSegs) % totalSegs];
    if (!seg || seg.lightSource === 0) continue;

    const dz = getShortestTrackDz(playerWorldZ, seg.p1.world.z, trackLength);
    if (dz < -behindPadZ || dz > rangeZ) continue;

    if (seg.lightSource > bestSourceType || (seg.lightSource === bestSourceType && dz < bestDist)) {
      bestDist = dz;
      bestSourceType = seg.lightSource;
    }
  }

  if (bestSourceType === 0) return _bodyLightSweep;

  const roadEdgeFade = absPlayerX <= 1.0
    ? 1.0
    : MathUtil.clamp((OFF_ROAD_THRESHOLD_X - absPlayerX) / Math.max(0.01, OFF_ROAD_THRESHOLD_X - 1.0), 0, 1);

  const phase = MathUtil.clamp((rangeZ - bestDist) / (rangeZ + behindPadZ), 0, 1);
  const envelope = Math.sin(phase * Math.PI);
  const surfaceMult = isWetRoadActive() ? 1.0 : 0.52;
  const sourceBoost = bestSourceType >= 2 ? 1.2 : 0.88;
  const intensity = MathUtil.clamp(envelope * surfaceMult * sourceBoost * roadEdgeFade, 0, 1);

  _bodyLightSweep.active = intensity > 0.04;
  _bodyLightSweep.phase = phase;
  _bodyLightSweep.sourceType = bestSourceType;
  _bodyLightSweep.intensity = intensity;
  return _bodyLightSweep;
}

function getSweepColor(sourceType, intensity, isHalo = false) {
  const idx = MathUtil.clamp(Math.round(intensity * SWEEP_COLOR_STEPS), 1, SWEEP_COLOR_STEPS);
  if (isHalo) {
    if (sourceType === 2) return SWEEP_PINK_HALO_COLORS[idx];
    if (sourceType === 3) return SWEEP_AMBER_HALO_COLORS[idx];
    return SWEEP_CYAN_HALO_COLORS[idx];
  }
  if (sourceType === 2) return SWEEP_PINK_COLORS[idx];
  if (sourceType === 3) return SWEEP_AMBER_COLORS[idx];
  return SWEEP_CYAN_COLORS[idx];
}

function drawSweepBandOnPanel(
  ctx,
  sStart,
  hStart,
  wStartFrac,
  sEnd,
  hEnd,
  wEndFrac,
  localT,
  bandHalfWidth,
  coreColor,
  haloColor
) {
  const h0 = MathUtil.clamp(localT - bandHalfWidth * 1.65, 0, 1);
  const h1 = MathUtil.clamp(localT + bandHalfWidth * 1.65, 0, 1);
  if (h1 - h0 >= 0.02) {
    const hx0 = MathUtil.lerp(sStart.cx, sEnd.cx, h0);
    const hy0 = MathUtil.lerp(sStart.cy - sStart.h * hStart, sEnd.cy - sEnd.h * hEnd, h0);
    const hhw0 = MathUtil.lerp(sStart.w * wStartFrac, sEnd.w * wEndFrac, h0);

    const hx1 = MathUtil.lerp(sStart.cx, sEnd.cx, h1);
    const hy1 = MathUtil.lerp(sStart.cy - sStart.h * hStart, sEnd.cy - sEnd.h * hEnd, h1);
    const hhw1 = MathUtil.lerp(sStart.w * wStartFrac, sEnd.w * wEndFrac, h1);

    fillQuad(ctx, hx0 - hhw0, hy0, hx0 + hhw0, hy0, hx1 + hhw1, hy1, hx1 - hhw1, hy1, haloColor);
  }

  const a0 = MathUtil.clamp(localT - bandHalfWidth * 0.72, 0, 1);
  const a1 = MathUtil.clamp(localT + bandHalfWidth * 0.72, 0, 1);
  if (a1 - a0 < 0.015) return;

  const cx0 = MathUtil.lerp(sStart.cx, sEnd.cx, a0);
  const cy0 = MathUtil.lerp(sStart.cy - sStart.h * hStart, sEnd.cy - sEnd.h * hEnd, a0);
  const hw0 = MathUtil.lerp(sStart.w * wStartFrac, sEnd.w * wEndFrac, a0);

  const cx1 = MathUtil.lerp(sStart.cx, sEnd.cx, a1);
  const cy1 = MathUtil.lerp(sStart.cy - sStart.h * hStart, sEnd.cy - sEnd.h * hEnd, a1);
  const hw1 = MathUtil.lerp(sStart.w * wStartFrac, sEnd.w * wEndFrac, a1);

  fillQuad(ctx, cx0 - hw0, cy0, cx0 + hw0, cy0, cx1 + hw1, cy1, cx1 - hw1, cy1, coreColor);
}

function drawSweepPanelIfActive(ctx, p, pStart, pEnd, sStart, hStart, wStartFrac, sEnd, hEnd, wEndFrac, halfW) {
  if (p < pStart || p > pEnd) return;
  const localT = MathUtil.clamp((p - pStart) / (pEnd - pStart), 0, 1);
  const edgeFade = Math.sin(localT * Math.PI);
  const effInt = _bodyLightSweep.intensity * (0.38 + 0.62 * edgeFade);
  if (effInt <= 0.03) return;
  drawSweepBandOnPanel(
    ctx,
    sStart,
    hStart,
    wStartFrac,
    sEnd,
    hEnd,
    wEndFrac,
    localT,
    halfW,
    getSweepColor(_bodyLightSweep.sourceType, effInt, false),
    getSweepColor(_bodyLightSweep.sourceType, effInt, true)
  );
}

export function renderPlayerBodyLightSweep(ctx, C, opts) {
  if (
    !opts.isPlayer ||
    opts.isParkedDetach ||
    !_bodyLightSweep.active ||
    C.wNear < 26 ||
    !getActiveRenderProfile().enableBodyLightSweep
  ) {
    return;
  }

  const p = _bodyLightSweep.phase;
  const prevComp = ctx.globalCompositeOperation;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';

  drawSweepPanelIfActive(ctx, p, 0.00, 0.28, C.s1, BODY_SHOULDER, 0.42, C.sCabinFront, BODY_SHOULDER, 0.42, 0.18);
  drawSweepPanelIfActive(ctx, p, 0.22, 0.44, C.sCabinFront, GLASS_BOT, 0.35, C.sRoofFront, GLASS_TOP, C.innerGlassRoofFrac, 0.20);
  drawSweepPanelIfActive(ctx, p, 0.38, 0.68, C.sRoofFront, ROOF_TOP, C.roofHalfFrac * 0.94, C.sRoofRear, ROOF_TOP, C.roofHalfFrac * 0.94, 0.19);
  drawSweepPanelIfActive(ctx, p, 0.62, 0.86, C.sRoofRear, GLASS_TOP, C.innerGlassRoofFrac, C.sCabinRear, GLASS_BOT, 0.35, 0.20);
  drawSweepPanelIfActive(ctx, p, 0.80, 1.00, C.sCabinRear, BODY_SHOULDER, 0.42, C.s0, BODY_SHOULDER, 0.42, 0.22);

  if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
}

/**
 * Отрисовка контактной тени под днищем автомобиля:
 * 5-слойная скруглённая полутень используется только на High/Ultra, на Low/Medium — быстрый 1-слойный полигон.
 */
export function renderCarShadow(ctx, C, isSilhouetteLod) {
  const s0 = C.s0;
  const s1 = C.s1;
  const shadowHalfW = 0.505;
  const invSpan = 1 / Math.max(0.25, C.visibleSpanFrac);
  const shadowAxisDx = (s1.cx - s0.cx) * invSpan;
  const shadowAxisDy = Math.min(-Math.max(1.2, s1.h * 0.18), (s1.cy - s0.cy) * invSpan);
  const rearExtFactor = C.showRearPanel ? 1 : 0;
  const baseRearExt = rearExtFactor * 0.10;
  const baseFrontExt = 0.12;

  const shRearBaseW = s0.w * (C.showRearPanel ? 1.02 : 1.0);
  const shFrontBaseW = s1.w * 1.01;
  const profile = getActiveRenderProfile();

  if (!isSilhouetteLod && state.settings.lightStyle === 'soft' && profile.enableSoftShadows) {
    const fullSoftMinW = profile.tier === 'ultra' ? 0 : 24;
    const layers = C.wNear >= fullSoftMinW ? SOFT_SHADOW_LAYERS : SOFT_SHADOW_FAR_LAYERS;
    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      const hwNear = shRearBaseW * (shadowHalfW + layer.wPad);
      const hwFar = shFrontBaseW * (shadowHalfW + layer.wPad);
      const rExt = rearExtFactor * (baseRearExt + layer.rExt);
      const fExt = baseFrontExt + layer.fExt;
      const rearCx = s0.cx - shadowAxisDx * rExt;
      const rearY = s0.cy - shadowAxisDy * rExt;
      const frontCx = s1.cx + shadowAxisDx * fExt;
      const frontY = s1.cy + shadowAxisDy * fExt;
      fillRoundedQuad(
        ctx,
        rearCx - hwNear, rearY,
        rearCx + hwNear, rearY,
        frontCx + hwFar, frontY,
        frontCx - hwFar, frontY,
        layer.round,
        layer.color
      );
    }
    return;
  }

  const shRearCx = s0.cx - shadowAxisDx * baseRearExt;
  const shRearY = s0.cy - shadowAxisDy * baseRearExt;
  const shFrontCx = s1.cx + shadowAxisDx * baseFrontExt;
  const shFrontY = s1.cy + shadowAxisDy * baseFrontExt;
  fillQuad(
    ctx,
    shRearCx - shRearBaseW * shadowHalfW, shRearY,
    shRearCx + shRearBaseW * shadowHalfW, shRearY,
    shFrontCx + shFrontBaseW * shadowHalfW, shFrontY,
    shFrontCx - shFrontBaseW * shadowHalfW, shFrontY,
    'rgba(7, 2, 18, 0.44)'
  );
}

/**
 * Отрисовка 3D-цилиндра протектора колеса под днищем.
 * При активном fastCarWheels (Low/Medium) полностью пропускает боковые крышки и трансформации матриц.
 */
export function renderWheelTread(ctx, C, sideSign, tAxle) {
  const m = computeWheelMetrics(C, sideSign, tAxle, _wheelTreadSlot);
  if (!m) return;

  const profile = getActiveRenderProfile();
  const fastWheels = Boolean(profile.fastCarWheels);
  const isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const capMinW = isUltra ? 0 : (midLodW > 0 ? midLodW : 14);
  const drawCaps = !fastWheels && C.wNear >= capMinW;
  const minCapUxIn = isUltra ? 0.65 : 0.85;
  const minCapUxOut = isUltra ? 0.65 : 0.95;

  const H = Math.hypot(m.uy, m.wheelR);
  const cosExt = m.uy / Math.max(1e-4, H);

  let topOutX = m.ox - m.uxOut * cosExt;
  const topOutY = m.oy - H;
  let botOutX = m.ox + m.uxOut * cosExt;
  const botOutY = m.oy + H;
  let topInX = m.ix - m.uxIn * cosExt;
  const topInY = m.iy - H;
  let botInX = m.ix + m.uxIn * cosExt;
  const botInY = m.iy + H;

  const treadW = Math.abs(botOutX - botInX);
  const minTreadW = Math.min(0.9, m.saW * 0.16);
  if (treadW < minTreadW) {
    const halfPad = (minTreadW - treadW) * 0.5 * sideSign;
    botOutX += halfPad;
    botInX -= halfPad;
    topOutX += halfPad;
    topInX -= halfPad;
  }

  if (drawCaps && (profile.tier === 'high' || isUltra) && Math.abs(m.uxIn) > minCapUxIn) {
    ctx.fillStyle = '#07050e';
    ctx.beginPath();
    traceProjectedWheelPoly(ctx, m.ix, m.iy, m.uxIn, m.uy, m.wheelR, 1.0, WHEEL_OCT_LUT);
    ctx.fill();
  }

  const treadColor = C.wNear < 26 ? '#171326' : '#0b0816';
  fillQuad(ctx, topInX, topInY, topOutX, topOutY, botOutX, botOutY, botInX, botInY, treadColor);

  if (drawCaps && Math.abs(m.uxOut) > minCapUxOut) {
    ctx.fillStyle = '#100c1c';
    ctx.beginPath();
    traceProjectedWheelPoly(ctx, m.ox, m.oy, m.uxOut, m.uy, m.wheelR, 1.0, WHEEL_OCT_LUT);
    ctx.fill();
  }
}

/**
 * Единая аналитическая отрисовка колёсных арок, шин, дисков и ступиц для всех пресетов:
 * обе оси объединяются в пакетные вызовы fill() с 0 вызовов ctx.save / transform / arc / restore.
 */
export function renderSideWheelsAndArches(ctx, C, opts, sideSign, flankSpanPx) {
  const profile = getActiveRenderProfile();
  const isUltra = profile.tier === 'ultra';
  const fastWheels = Boolean(profile.fastCarWheels);
  const minFlankSpan = fastWheels ? 0.75 : 0.35;
  if ((!isUltra && C.wNear < profile.carSilhouetteLodW) || flankSpanPx <= minFlankSpan) return;

  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const fullWheelDetail = opts.isPlayer || isUltra || midLodW <= 0 || C.wNear >= midLodW;
  const minEffUx = isUltra ? 0.35 : 0.45;
  const maxFlankRx = flankSpanPx * 0.24;

  let validCount = 0;
  for (let a = 0; a < 2; a++) {
    const slot = _axleSlots[a];
    const tAxle = a === 0 ? C.tAxleFar : C.tAxleNear;
    if (!computeWheelMetrics(C, sideSign, tAxle, slot)) continue;

    const absUx = Math.abs(slot.uxOut);
    const uxSign = slot.uxOut < 0 ? -1 : (slot.uxOut > 0 ? 1 : (C.lateralDeltaX >= 0 ? 1 : -1));
    const minVisibleRx = Math.min(maxFlankRx, slot.wheelR * 0.38);
    const effUxMag = Math.max(absUx, minVisibleRx);
    if (effUxMag < minEffUx) {
      slot.valid = false;
      continue;
    }
    slot.effUxMag = effUxMag;
    slot.effUx = uxSign * effUxMag;
    validCount++;
  }

  if (validCount === 0) return;

  // Средний LOD чужих автомобилей: обе шины за 1 общий полигональный fill()
  if (!fullWheelDetail) {
    const polyLut = C.wNear < 32 ? WHEEL_HEX_LUT : WHEEL_OCT_LUT;
    ctx.fillStyle = '#100c1c';
    ctx.beginPath();
    for (let a = 0; a < 2; a++) {
      const m = _axleSlots[a];
      if (!m.valid) continue;
      traceProjectedWheelPoly(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 1.0, polyLut);
    }
    ctx.fill();
    return;
  }

  const archLut = selectWheelArchLut(C);
  const tireLut = fastWheels ? WHEEL_OCT_LUT : WHEEL_DODEC_LUT;
  const rimLut = fastWheels ? WHEEL_HEX_LUT : WHEEL_OCT_LUT;

  // Обе ниши арок за 1 вызов fill()
  ctx.fillStyle = '#05030a';
  ctx.beginPath();
  for (let a = 0; a < 2; a++) {
    const m = _axleSlots[a];
    if (!m.valid) continue;
    traceProjectedArchPoly(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, archLut);
  }
  ctx.fill();

  const prevAlpha = ctx.globalAlpha;

  // Блик кромки колёсной арки на High и Ultra
  if (!fastWheels && C.wNear > 14) {
    const wFade = MathUtil.clamp((C.wNear - 14) / 14, 0, 1);
    ctx.strokeStyle = MathUtil.shadeHex(opts.primary, 1.12);
    const xArr = archLut.x;
    const yArr = archLut.y;
    const endIdx = archLut.count - 2;
    const rimScale = (ARCH_RADIUS_LOCAL + 0.03) / ARCH_RADIUS_LOCAL;

    for (let a = 0; a < 2; a++) {
      const m = _axleSlots[a];
      if (!m.valid) continue;
      const archRimAlpha = wFade * MathUtil.clamp((m.effUxMag - 0.9) / 1.2, 0, 1);
      if (archRimAlpha <= 0.01) continue;

      ctx.globalAlpha = prevAlpha * archRimAlpha;
      ctx.lineWidth = MathUtil.clamp(m.wheelR * 0.068, 0.65, 1.5);
      const rUx = m.effUx * rimScale;
      const rUy = m.uy * rimScale;
      const rWr = m.wheelR * rimScale;
      ctx.beginPath();
      ctx.moveTo(m.ox + rUx * xArr[1], m.oy + rUy * xArr[1] - rWr * yArr[1]);
      for (let i = 2; i <= endIdx; i++) {
        ctx.lineTo(m.ox + rUx * xArr[i], m.oy + rUy * xArr[i] - rWr * yArr[i]);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = prevAlpha;
  }

  // Обе боковины шин за 1 вызов fill()
  ctx.fillStyle = '#141022';
  ctx.beginPath();
  for (let a = 0; a < 2; a++) {
    const m = _axleSlots[a];
    if (!m.valid) continue;
    traceProjectedWheelPoly(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 1.0, tireLut);
  }
  ctx.fill();

  // Колёсные диски и центральные ступицы
  for (let a = 0; a < 2; a++) {
    const m = _axleSlots[a];
    if (!m.valid) continue;
    const rimAlpha = MathUtil.clamp((m.effUxMag - 0.35) / 0.85, 0, 1) * MathUtil.clamp((m.wheelR - 0.85) / 1.35, 0, 1);
    if (rimAlpha <= 0.02) continue;

    ctx.globalAlpha = prevAlpha * rimAlpha;
    ctx.fillStyle = '#9aa5b1';
    ctx.beginPath();
    traceProjectedWheelPoly(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 0.56, rimLut);
    ctx.fill();

    if (!fastWheels) {
      const hubAlpha = rimAlpha * MathUtil.clamp((m.effUxMag - 1.1) / 1.4, 0, 1) * MathUtil.clamp((m.wheelR - 2.2) / 2.2, 0, 1);
      if (hubAlpha > 0.02) {
        ctx.globalAlpha = prevAlpha * hubAlpha;
        ctx.fillStyle = '#334155';
        ctx.beginPath();
        traceProjectedWheelPoly(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 0.22, WHEEL_HEX_LUT);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = prevAlpha;
}

/**
 * Отрисовка нижней боковины кузова, торцов бамперов и боковых царапин
 */
export function renderLowerFlank(ctx, C, opts, sideSign, flankSpanPx, isSilhouetteLod) {
  if (flankSpanPx <= 0.35) return;

  const s0 = C.s0;
  const s1 = C.s1;
  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';

  if (isSilhouetteLod) {
    fillQuad(
      ctx,
      s0.cx + sideSign * s0.w * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance,
      s1.cx + sideSign * s1.w * BODY_W_BOT, s1.cy - s1.h * C.bodyClearance,
      s1.cx + sideSign * s1.w * BODY_W_TOP, s1.cy - s1.h * BODY_SHOULDER,
      s0.cx + sideSign * s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER,
      C.flankUpperColor
    );
    return;
  }

  fillQuad(
    ctx,
    s0.cx + sideSign * s0.w * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance,
    s1.cx + sideSign * s1.w * BODY_W_BOT, s1.cy - s1.h * C.bodyClearance,
    s1.cx + sideSign * s1.w * BODY_W_MID, s1.cy - s1.h * BODY_MID,
    s0.cx + sideSign * s0.w * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    C.flankLowerColor
  );
  fillQuad(
    ctx,
    s0.cx + sideSign * s0.w * BODY_W_MID, s0.cy - s0.h * BODY_MID,
    s1.cx + sideSign * s1.w * BODY_W_MID, s1.cy - s1.h * BODY_MID,
    s1.cx + sideSign * s1.w * BODY_W_TOP, s1.cy - s1.h * BODY_SHOULDER,
    s0.cx + sideSign * s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER,
    C.flankUpperColor
  );

  // Боковые завороты чёрного бампера рисуются до отсечки midLodW (1 батч), исключая вспышку бампера вблизи
  if (flankSpanPx > 0.75) {
    const rearWrapEndT = Math.min(0.11, Math.max(0.04, C.tAxleNear - C.dtWheel * 1.04));
    const sRearBumper = evalCarSection(C, Math.max(rearWrapEndT, C.nearFrac), _secTmpA);
    const frontWrapStartT = Math.max(0.89, Math.min(0.96, C.tAxleFar + C.dtWheel * 1.04));
    const sFrontBumper = evalCarSection(C, Math.max(frontWrapStartT, C.nearFrac), _secTmpB);
    const drawRearWrap = sRearBumper.t > s0.t + 0.004;
    const drawFrontWrap = s1.t > sFrontBumper.t + 0.004;

    if (drawRearWrap || drawFrontWrap) {
      ctx.fillStyle = '#151124';
      ctx.beginPath();
      if (drawRearWrap) {
        traceQuad(
          ctx,
          s0.cx + sideSign * s0.w * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance,
          sRearBumper.cx + sideSign * sRearBumper.w * BODY_W_BOT, sRearBumper.cy - sRearBumper.h * C.bodyClearance,
          sRearBumper.cx + sideSign * sRearBumper.w * BODY_W_BUMPER_TOP, sRearBumper.cy - sRearBumper.h * C.bumperTop,
          s0.cx + sideSign * s0.w * BODY_W_BUMPER_TOP, s0.cy - s0.h * C.bumperTop
        );
      }
      if (drawFrontWrap) {
        const farBumperTop = opts.dir === -1 ? (C.bodyClearance + 0.13) : (C.bodyClearance + 0.12);
        traceQuad(
          ctx,
          sFrontBumper.cx + sideSign * sFrontBumper.w * BODY_W_BOT, sFrontBumper.cy - sFrontBumper.h * C.bodyClearance,
          s1.cx + sideSign * s1.w * BODY_W_BOT, s1.cy - s1.h * C.bodyClearance,
          s1.cx + sideSign * s1.w * BODY_W_BUMPER_TOP, s1.cy - s1.h * farBumperTop,
          sFrontBumper.cx + sideSign * sFrontBumper.w * BODY_W_BUMPER_TOP, sFrontBumper.cy - sFrontBumper.h * farBumperTop
        );
      }
      ctx.fill();
    }
  }

  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  if (!opts.isPlayer && midLodW > 0 && C.wNear < midLodW) return;

  if (!isLowTier && C.wNear >= 14) {
    ctx.strokeStyle = MathUtil.shadeHex(opts.secondary, 1.18);
    ctx.lineWidth = MathUtil.clamp(C.wNear * 0.009, 0.9, 3.5);
    ctx.beginPath();
    ctx.moveTo(s0.cx + sideSign * s0.w * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance);
    ctx.lineTo(s1.cx + sideSign * s1.w * BODY_W_BOT, s1.cy - s1.h * C.bodyClearance);
    ctx.stroke();
  }

  if (opts.isPlayer && C.wNear >= 24 && C.flankVisibility > 0.14) {
    const sideDmg = sideSign < 0 ? opts.leftDamageLevel : opts.rightDamageLevel;
    if (sideDmg >= 1) {
      const sScrapeA = evalCarSection(C, Math.max(C.nearFrac, 0.30), _secTmpA);
      const sScrapeB = evalCarSection(C, Math.max(C.nearFrac, sideDmg >= 2 ? 0.72 : 0.56), _secTmpB);
      if (sScrapeB.t > sScrapeA.t + 0.03) {
        ctx.strokeStyle = 'rgba(220, 228, 242, 0.42)';
        ctx.lineWidth = MathUtil.clamp(C.wNear * 0.012, 1.0, 4.0);
        ctx.beginPath();
        ctx.moveTo(sScrapeA.cx + sideSign * sScrapeA.w * BODY_W_MID, sScrapeA.cy - sScrapeA.h * 0.44);
        ctx.lineTo(sScrapeB.cx + sideSign * sScrapeB.w * BODY_W_MID, sScrapeB.cy - sScrapeB.h * 0.46);
        ctx.stroke();
        if (sideDmg >= 2) {
          ctx.strokeStyle = 'rgba(28, 4, 16, 0.55)';
          ctx.lineWidth = MathUtil.clamp(C.wNear * 0.010, 1.0, 3.5);
          ctx.beginPath();
          ctx.moveTo(sScrapeA.cx + sideSign * sScrapeA.w * BODY_W_BUMPER_TOP, sScrapeA.cy - sScrapeA.h * 0.40);
          ctx.lineTo(sScrapeB.cx + sideSign * sScrapeB.w * BODY_W_BUMPER_TOP, sScrapeB.cy - sScrapeB.h * 0.42);
          ctx.stroke();
        }
      }
    }
  }

  if (!isLowTier || opts.isPlayer) {
    ctx.strokeStyle = MathUtil.shadeHex(opts.primary, 1.15);
    ctx.lineWidth = MathUtil.clamp(C.wNear * 0.011, 1.0, 4.0);
    ctx.beginPath();
    ctx.moveTo(s0.cx + sideSign * s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER);
    ctx.lineTo(s1.cx + sideSign * s1.w * BODY_W_TOP, s1.cy - s1.h * BODY_SHOULDER);
    ctx.stroke();
  }
}

/**
 * Отрисовка боковины кабины и бокового остекления
 */
export function renderCabinFlankAndWindow(ctx, C, opts, sideSign, isSilhouetteLod) {
  if (C.nearFrac >= C.tCF) return;

  const sCR = C.sCabinRear;
  const sCF = C.sCabinFront;
  const sRF = C.sRoofFront;
  const sRR = C.sRoofRear;

  const cAx = sCR.cx + sideSign * sCR.w * BODY_W_TOP;
  const cAy = sCR.cy - sCR.h * BODY_SHOULDER;
  const cBx = sCF.cx + sideSign * sCF.w * BODY_W_TOP;
  const cBy = sCF.cy - sCF.h * BODY_SHOULDER;
  const cCx = sRF.cx + sideSign * sRF.w * C.roofHalfFrac;
  const cCy = sRF.cy - sRF.h * ROOF_TOP;
  const cDx = sRR.cx + sideSign * sRR.w * C.roofHalfFrac;
  const cDy = sRR.cy - sRR.h * ROOF_TOP;

  const cross = (cBx - cAx) * (cDy - cAy) - (cBy - cAy) * (cDx - cAx);
  if (sideSign * cross >= -0.5) return;

  fillQuad(ctx, cAx, cAy, cBx, cBy, cCx, cCy, cDx, cDy, C.flankUpperColor);

  if (isSilhouetteLod) return;

  const uBot = 0.16;
  const uTop = 0.84;
  const vRear = C.isVan ? 0.09 : 0.16;
  const vFront = C.isVan ? 0.91 : 0.83;

  evalCabinPoint(C, sideSign, uBot, vRear, _pt1);
  evalCabinPoint(C, sideSign, uBot, vFront, _pt2);
  evalCabinPoint(C, sideSign, uTop, vFront, _pt3);
  evalCabinPoint(C, sideSign, uTop, vRear, _pt4);

  if (_pt2.t <= _pt1.t + 0.025 || _pt3.t <= _pt4.t + 0.025) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const sideGradMinW = isUltra ? 0 : (midLodW > 0 ? midLodW : 22);
  const sideDetailMinW = isUltra ? 4 : (midLodW > 0 ? midLodW : 14);
  const useDetailedGlass = !isLowTier && (opts.isPlayer || isUltra || C.wNear >= sideGradMinW);

  const fallbackSideColor = opts.dir === -1 ? '#1b4965' : '#162647';
  const sideGlassFill = useDetailedGlass
    ? getMappedGradientFill(
        ctx,
        opts.dir === -1 ? 'sideOncoming' : 'sideSameDir',
        Math.min(_pt4.y, _pt3.y),
        Math.max(_pt1.y, _pt2.y),
        fallbackSideColor
      )
    : fallbackSideColor;

  fillQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y, sideGlassFill);

  if (!opts.isPlayer && C.wNear < sideDetailMinW) return;

  if (!isLowTier || opts.isPlayer) {
    const sideGlareFade = opts.isPlayer
      ? 1
      : MathUtil.clamp((C.wNear - sideDetailMinW) / (isUltra ? 5 : 9), 0, 1);
    if (sideGlareFade > 0.02) {
      evalCabinPoint(C, sideSign, uBot, MathUtil.lerp(vRear, vFront, 0.24), _pt1);
      evalCabinPoint(C, sideSign, uBot, MathUtil.lerp(vRear, vFront, 0.44), _pt2);
      evalCabinPoint(C, sideSign, uTop, MathUtil.lerp(vRear, vFront, 0.55), _pt3);
      evalCabinPoint(C, sideSign, uTop, MathUtil.lerp(vRear, vFront, 0.35), _pt4);
      if (_pt2.t > _pt1.t + 0.008 && _pt3.t > _pt4.t + 0.008) {
        const prevAlpha = ctx.globalAlpha;
        if (sideGlareFade < 0.999) ctx.globalAlpha = prevAlpha * sideGlareFade;
        fillQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y, 'rgba(210, 244, 255, 0.36)');
        ctx.globalAlpha = prevAlpha;
      }
    }
  }

  if (opts.type !== 'coupe') {
    const pillarFracs = C.isVan ? PILLARS_VAN : PILLARS_SEDAN;
    const halfPillarV = C.isVan ? 0.028 : 0.034;
    const uPillarBot = uBot - 0.015;
    const uPillarTop = uTop + 0.015;
    ctx.fillStyle = C.flankUpperColor;
    ctx.beginPath();
    let hasPillar = false;
    for (let p = 0; p < pillarFracs.length; p++) {
      const vCenter = MathUtil.lerp(vRear, vFront, pillarFracs[p]);
      evalCabinPoint(C, sideSign, uPillarBot, vCenter - halfPillarV, _pt1);
      evalCabinPoint(C, sideSign, uPillarBot, vCenter + halfPillarV, _pt2);
      evalCabinPoint(C, sideSign, uPillarTop, vCenter + halfPillarV, _pt3);
      evalCabinPoint(C, sideSign, uPillarTop, vCenter - halfPillarV, _pt4);
      if (_pt2.t > _pt1.t + 0.004 && _pt3.t > _pt4.t + 0.004) {
        traceQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y);
        hasPillar = true;
      }
    }
    if (hasPillar) ctx.fill();
  }
}

/**
 * Точное аналитическое отсечение луча трещины заднего стекла по трапеции окна без трафаретного ctx.clip()
 */
function traceClippedGlassCrackRay(
  ctx,
  impactX,
  impactY,
  rawEndX,
  rawEndY,
  botLeftX,
  botRightX,
  glassBotY,
  topLeftX,
  topRightX,
  glassTopY
) {
  const minY = Math.min(glassTopY, glassBotY) + 0.8;
  const maxY = Math.max(glassTopY, glassBotY) - 0.8;
  if (maxY <= minY) return;

  let tx = rawEndX;
  let ty = rawEndY;

  if (ty < minY && ty < impactY - 1e-3) {
    const sY = (minY - impactY) / (ty - impactY);
    tx = impactX + (tx - impactX) * sY;
    ty = minY;
  } else if (ty > maxY && ty > impactY + 1e-3) {
    const sY = (maxY - impactY) / (ty - impactY);
    tx = impactX + (tx - impactX) * sY;
    ty = maxY;
  }

  const spanY = glassTopY - glassBotY;
  const vImp = Math.abs(spanY) > 1e-3 ? (impactY - glassBotY) / spanY : 0.42;
  const vEnd = Math.abs(spanY) > 1e-3 ? (ty - glassBotY) / spanY : 0.42;

  const leftAtImp = MathUtil.lerp(botLeftX, topLeftX, vImp) + 0.8;
  const rightAtImp = MathUtil.lerp(botRightX, topRightX, vImp) - 0.8;
  const leftAtEnd = MathUtil.lerp(botLeftX, topLeftX, vEnd) + 0.8;
  const rightAtEnd = MathUtil.lerp(botRightX, topRightX, vEnd) - 0.8;

  if (tx < leftAtEnd && impactX > leftAtImp) {
    const denom = (impactX - leftAtImp) + (leftAtEnd - tx);
    if (denom > 1e-4) {
      const sX = (impactX - leftAtImp) / denom;
      tx = impactX + (tx - impactX) * sX;
      ty = impactY + (ty - impactY) * sX;
    }
  } else if (tx > rightAtEnd && impactX < rightAtImp) {
    const denom = (rightAtImp - impactX) + (tx - rightAtEnd);
    if (denom > 1e-4) {
      const sX = (rightAtImp - impactX) / denom;
      tx = impactX + (tx - impactX) * sX;
      ty = impactY + (ty - impactY) * sX;
    }
  }

  ctx.moveTo(impactX, impactY);
  ctx.lineTo(tx, ty);
}

/**
 * Отрисовка ближнего (заднего для попутных / лобового для встречных) стекла и ближней палубы
 * с аналитическим отсечением трещин без непрямоугольного ctx.clip().
 */
export function renderNearGlassAndDeck(ctx, C, opts, isSilhouetteLod) {
  const s0 = C.s0;
  const sCR = C.sCabinRear;
  const sRR = C.sRoofRear;
  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const nearGradMinW = isUltra ? 0 : (midLodW > 0 ? midLodW : 22);
  const nearGlareMinW = isUltra ? 4.5 : (midLodW > 0 ? midLodW : 18);

  if (C.nearFrac < C.tRR) {
    fillQuad(
      ctx,
      sCR.cx - sCR.w * BODY_W_TOP, sCR.cy - sCR.h * BODY_SHOULDER,
      sCR.cx + sCR.w * BODY_W_TOP, sCR.cy - sCR.h * BODY_SHOULDER,
      sRR.cx + sRR.w * C.roofHalfFrac, sRR.cy - sRR.h * ROOF_TOP,
      sRR.cx - sRR.w * C.roofHalfFrac, sRR.cy - sRR.h * ROOF_TOP,
      C.pillarFrameColor
    );

    const glassBotY = sCR.cy - sCR.h * GLASS_BOT;
    const glassTopY = sRR.cy - sRR.h * GLASS_TOP;
    const botLeftX = sCR.cx - sCR.w * 0.375;
    const botRightX = sCR.cx + sCR.w * 0.375;
    const topLeftX = sRR.cx - sRR.w * C.innerGlassRoofFrac;
    const topRightX = sRR.cx + sRR.w * C.innerGlassRoofFrac;

    const fallbackNearColor = opts.dir === -1 ? '#0077b6' : '#1d4e89';
    const useGlassGradient = !isLowTier && (isUltra || !isSilhouetteLod) && (opts.isPlayer || isUltra || C.wNear >= nearGradMinW);
    const nearGlassFill = useGlassGradient
      ? getMappedGradientFill(
          ctx,
          opts.dir === -1 ? 'nearOncoming' : 'nearSameDir',
          glassTopY,
          glassBotY,
          fallbackNearColor
        )
      : fallbackNearColor;

    fillQuad(
      ctx,
      botLeftX, glassBotY,
      botRightX, glassBotY,
      topRightX, glassTopY,
      topLeftX, glassTopY,
      nearGlassFill
    );

    if ((isUltra || !isSilhouetteLod) && (opts.isPlayer || (!isLowTier && C.wNear >= nearGlareMinW))) {
      const glareFade = opts.isPlayer
        ? 1
        : MathUtil.clamp((C.wNear - nearGlareMinW) / (isUltra ? 5.5 : 10), 0, 1);
      if (glareFade > 0.02) {
        const glShift = MathUtil.clamp(opts.yaw * 0.35, -0.14, 0.14);
        const prevAlpha = ctx.globalAlpha;
        if (glareFade < 0.999) ctx.globalAlpha = prevAlpha * glareFade;
        fillQuad(
          ctx,
          sCR.cx + sCR.w * (-0.11 + glShift), sCR.cy - sCR.h * (GLASS_BOT + 0.015),
          sCR.cx + sCR.w * (0.07 + glShift), sCR.cy - sCR.h * (GLASS_BOT + 0.015),
          sRR.cx + sRR.w * (0.03 + glShift), sRR.cy - sRR.h * (GLASS_TOP - 0.015),
          sRR.cx + sRR.w * (-0.09 + glShift), sRR.cy - sRR.h * (GLASS_TOP - 0.015),
          opts.dir === -1 ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 224, 178, 0.34)'
        );
        ctx.globalAlpha = prevAlpha;
      }
    }

    // Трещины заднего стекла при повреждениях без трафаретной маски ctx.clip()
    if (opts.isPlayer && opts.visualDamageLevel >= 1 && C.wNear > 22) {
      const crackLeft = opts.spoilerDamageSide !== 0
        ? opts.spoilerDamageSide < 0
        : (opts.leftDamageLevel >= opts.rightDamageLevel);
      const impactX = crackLeft ? (sCR.cx - sCR.w * 0.18) : (sCR.cx + sCR.w * 0.18);
      const impactY = MathUtil.lerp(glassBotY, glassTopY, 0.42);

      ctx.strokeStyle = 'rgba(220, 245, 255, 0.78)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const rayCount = Math.min(REAR_GLASS_CRACK_RAYS.length, 2 + opts.visualDamageLevel);
      for (let r = 0; r < rayCount; r++) {
        const ray = REAR_GLASS_CRACK_RAYS[r];
        traceClippedGlassCrackRay(
          ctx,
          impactX,
          impactY,
          impactX + ray[0] * sCR.w,
          impactY + ray[1] * sCR.h,
          botLeftX,
          botRightX,
          glassBotY,
          topLeftX,
          topRightX,
          glassTopY
        );
      }
      ctx.stroke();
    }
  }

  if (C.nearFrac < C.tCR) {
    fillQuad(
      ctx,
      s0.cx - s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER,
      s0.cx + s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER,
      sCR.cx + sCR.w * BODY_W_TOP, sCR.cy - sCR.h * BODY_SHOULDER,
      sCR.cx - sCR.w * BODY_W_TOP, sCR.cy - sCR.h * BODY_SHOULDER,
      C.deckColor
    );

    if (opts.isPlayer && opts.visualDamageLevel >= 1 && C.wNear > 24) {
      const deckY0 = s0.cy - s0.h * BODY_SHOULDER;
      const deckY1 = sCR.cy - sCR.h * BODY_SHOULDER;
      const deckMidY = MathUtil.lerp(deckY0, deckY1, 0.52);

      if (opts.rearDamageLevel >= 1) {
        const dentSide = opts.spoilerDamageSide !== 0
          ? opts.spoilerDamageSide
          : (opts.leftDamageLevel >= opts.rightDamageLevel ? -1 : 1);
        const dInX0 = s0.cx + dentSide * s0.w * 0.04;
        const dOutX0 = s0.cx + dentSide * s0.w * 0.24;
        const dMidX = MathUtil.lerp(s0.cx, sCR.cx, 0.55) + dentSide * sCR.w * 0.16;
        fillQuad(ctx, dInX0, deckY0, dOutX0, deckY0, dMidX, deckMidY, dInX0 + dentSide * s0.w * 0.04, deckMidY, 'rgba(34, 4, 18, 0.36)');
        ctx.strokeStyle = 'rgba(255, 195, 220, 0.34)';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.moveTo(dOutX0, deckY0);
        ctx.lineTo(dMidX, deckMidY);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(225, 232, 244, 0.36)';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      if (opts.leftDamageLevel >= 1 || opts.visualDamageLevel >= 1) {
        ctx.moveTo(s0.cx - s0.w * 0.36, deckY0);
        ctx.lineTo(sCR.cx - sCR.w * 0.28, MathUtil.lerp(deckY0, deckY1, 0.65));
      }
      if (opts.rightDamageLevel >= 1 || opts.visualDamageLevel >= 2) {
        ctx.moveTo(s0.cx + s0.w * 0.36, deckY0);
        ctx.lineTo(sCR.cx + sCR.w * 0.28, MathUtil.lerp(deckY0, deckY1, 0.65));
      }
      ctx.stroke();
    }
  }
}