import {
  STATE,
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  ROAD_WIDTH,
  SEGMENT_LENGTH,
  CAMERA_HEIGHT,
  DRAW_DISTANCE,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  PLAYER_LEN_Z,
  PLAYER_WIDTH_NORM,
  HEADLIGHT_BEAM_DIST_Z,
  MAX_HARDCORE_COLLISIONS,
  WHEEL_TRACK_OFFSET,
  WHEEL_SKID_HALF_W,
  OFF_ROAD_THRESHOLD_X,
  SYNTHWAVE_CONFIG
} from './config.js';
import { MathUtil } from './utils.js';
import { state, findSegment, getSunX, isWetRoadActive, getActiveRenderProfile } from './state.js';
import {
  MIN_SPRITE_CAM_Z,
  MIN_CAR_CAM_Z,
  WET_STREAK_TYPE,
  FOG_COLOR_CACHE,
  queueWetStreak,
  flushWetStreaks,
  sampleRoadAtZ,
  renderPolygon
} from './renderCore.js';
import { OCEAN_SHORE_NORM, getTrackSeaLevelY } from './renderBackdrop.js';

// Максимальное число сегментов в одном криволинейном батче полотна
export const MAX_ROAD_BATCH_SEGS = 10;

// Внешняя граница асфальтовой обочины за краевой разметкой (синхронизирована с OFF_ROAD_THRESHOLD_X = 1.14)
const SHOULDER_OUTER_NORM = OFF_ROAD_THRESHOLD_X;

// Постоянные массивы разметки, колей и продольных линий неоновой сетки на обочине
const GROOVES_ONCOMING = Object.freeze([-0.66, -0.23, 0.23, 0.66]);
const GROOVES_CIRCUIT = Object.freeze([-0.45, 0.45]);
const GROOVES_ONEWAY = Object.freeze([-0.64, 0, 0.64]);
const LANES_ONCOMING = Object.freeze([-0.45, 0.45]);
const LANES_CIRCUIT = Object.freeze([0]);
const LANES_ONEWAY = Object.freeze([-0.33, 0.33]);
const WHEEL_SIDES = Object.freeze([-WHEEL_TRACK_OFFSET, WHEEL_TRACK_OFFSET]);
// Продольные линии неоновой сетки остаются на суше справа, чтобы не перекрывать океан слева
const GRID_LONG_OFFSETS = Object.freeze([1.62, 2.48, 3.75, 5.4]);
// Симметричные продольные линии тротуарной сетки в городском кольцевом режиме
const GRID_CITY_OFFSETS = Object.freeze([1.56, 2.15]);

// Предрасчитанные цвета полос неоновой сетки (0 строковых аллокаций в кадре)
const GRID_CIRCUIT_WET_COLORS = Object.freeze([
  'rgba(0, 240, 255, 0.164)',
  'rgba(0, 240, 255, 0.101)',
  'rgba(0, 240, 255, 0.047)'
]);
const GRID_CIRCUIT_DRY_COLORS = Object.freeze([
  'rgba(0, 240, 255, 0.128)',
  'rgba(0, 240, 255, 0.079)',
  'rgba(0, 240, 255, 0.036)'
]);
const GRID_HIGHWAY_WET_COLORS = Object.freeze([
  'rgba(255, 42, 133, 0.210)',
  'rgba(255, 42, 133, 0.130)',
  'rgba(255, 42, 133, 0.060)'
]);
const GRID_HIGHWAY_DRY_COLORS = Object.freeze([
  'rgba(255, 42, 133, 0.164)',
  'rgba(255, 42, 133, 0.101)',
  'rgba(255, 42, 133, 0.047)'
]);

// Параметры прибрежной полосы и пляжа слева от трассы
const BEACH_START_NORM = 1.38;
const BEACH_WET_NORM = 2.45;

// Сумеречная палитра сухого пляжа и плавные LUT-таблицы перехода «влажный берег -> прибрежный утёс»
const BEACH_DRY_DARK = '#4b3242';
const BEACH_DRY_LIGHT = '#503646';

function buildColorLerpLut(c0, c1, steps) {
  const arr = new Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const r = Math.round(MathUtil.lerp(c0[0], c1[0], t));
    const g = Math.round(MathUtil.lerp(c0[1], c1[1], t));
    const b = Math.round(MathUtil.lerp(c0[2], c1[2], t));
    arr[i] = `rgb(${r},${g},${b})`;
  }
  return Object.freeze(arr);
}

const COAST_BLEND_STEPS = 16;
const COAST_UPPER_DARK_LUT = buildColorLerpLut([42, 25, 50], [43, 24, 56], COAST_BLEND_STEPS);
const COAST_UPPER_LIGHT_LUT = buildColorLerpLut([46, 28, 54], [48, 27, 61], COAST_BLEND_STEPS);
const COAST_LOWER_DARK_LUT = buildColorLerpLut([42, 25, 50], [25, 13, 42], COAST_BLEND_STEPS);
const COAST_LOWER_LIGHT_LUT = buildColorLerpLut([46, 28, 54], [28, 15, 47], COAST_BLEND_STEPS);

// Предрасчитанные LUT-таблицы цветов следов торможения, колей, отсветов мокрого асфальта и пены прибоя
const SKID_COLOR_CACHE = Object.freeze(
  Array.from({ length: 101 }, (_, i) => `rgba(5, 3, 12, ${(i / 100).toFixed(2)})`)
);
const GROOVE_COLOR_CACHE = Object.freeze(
  Array.from({ length: 29 }, (_, i) => `rgba(6, 3, 16, ${(i / 100).toFixed(2)})`)
);
const WET_SUN_GLARE_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(255, 108, 146, ${(i / 215).toFixed(3)})`)
);
const WET_SUN_CORE_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(255, 212, 134, ${(i / 225).toFixed(3)})`)
);
const WET_SKY_SHEEN_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(225, 76, 175, ${(i / 110).toFixed(3)})`)
);
const WET_NIGHT_SHEEN_CACHE = Object.freeze(
  Array.from({ length: 17 }, (_, i) => `rgba(38, 124, 198, ${(i / 145).toFixed(3)})`)
);
const OCEAN_FOAM_LUT = Object.freeze(
  Array.from({ length: 16 }, (_, i) => `rgba(176, 248, 255, ${(i * 0.044).toFixed(3)})`)
);

// Вложенные прямолинейные слои фар для мягкого режима (смягчают боковые кромки без округления формы)
const SOFT_HEADLIGHT_LAYERS_HIGH = Object.freeze([
  Object.freeze({ widthScale: 1.18, lengthScale: 1.00, alpha: 0.30 }),
  Object.freeze({ widthScale: 0.92, lengthScale: 0.92, alpha: 0.36 }),
  Object.freeze({ widthScale: 0.64, lengthScale: 0.78, alpha: 0.38 })
]);
const SOFT_HEADLIGHT_LAYERS_FAST = Object.freeze([
  Object.freeze({ widthScale: 1.12, lengthScale: 1.00, alpha: 0.46 }),
  Object.freeze({ widthScale: 0.72, lengthScale: 0.84, alpha: 0.52 })
]);

// Кэшированный градиент лучей фар
let cachedHeadlightGrad = null;
let cachedHeadlightNearKey = NaN;
let cachedHeadlightFarKey = NaN;

// Переиспользуемые scratch-буферы для расчёта света фар, отражений, берега и криволинейных батчей полотна (0 аллокаций в кадре)
const HEADLIGHT_STEPS = 16;
const _hlSliceDz = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceScale = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceY = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlLeftX = new Float64Array(HEADLIGHT_STEPS + 2);
const _hlRightX = new Float64Array(HEADLIGHT_STEPS + 2);
const _hlPtY = new Float64Array(HEADLIGHT_STEPS + 2);
const _hlRearSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _hlFrontSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _hlStepSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _carReflSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };

// Буфер линейного O(N) предрасчёта границы перекрытия мокрых отражений ближними перегибами рельефа
const _reflCrestLimitY = new Float32Array(DRAW_DISTANCE + 4);

const BATCH_VERTS_CAP = MAX_ROAD_BATCH_SEGS + 2;
const _rbX = new Float64Array(BATCH_VERTS_CAP);
const _rbY = new Float64Array(BATCH_VERTS_CAP);
const _rbW = new Float64Array(BATCH_VERTS_CAP);
const _rbSeaY = new Float64Array(BATCH_VERTS_CAP);
const _rbWetX = new Float64Array(BATCH_VERTS_CAP);
const _rbShoreX = new Float64Array(BATCH_VERTS_CAP);
const _rbBeachX = new Float64Array(BATCH_VERTS_CAP);
const _rbMidX = new Float64Array(BATCH_VERTS_CAP);
const _rbMidY = new Float64Array(BATCH_VERTS_CAP);
const _rbLeftX = new Float64Array(BATCH_VERTS_CAP);
const _rbRightX = new Float64Array(BATCH_VERTS_CAP);

const _coastSpan = {
  minWetX: Infinity,
  maxWetX: -Infinity
};

/**
 * Добавляет подпуть непрозрачного полигона с 0.55 px нижним перекрытием в текущий открытый path
 */
function tracePolygon(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1 + 0.55);
  ctx.lineTo(x2, y2 + 0.55);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

/**
 * Добавляет точный четырёхугольник без перекрытия в текущий открытый path (для полупрозрачных батчей)
 */
function traceQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

/**
 * Добавляет многосегментную (или односегментную при count = 1) ленту по массивам (_rbLeftX, _rbRightX, _rbY).
 * Автоматически выбирает нижнюю экранную грань для субпиксельного нахлёста padPx.
 */
function traceBatchVerts(ctx, count, padPx = 0, extendTop = false) {
  const padNear = padPx > 0 && _rbY[0] >= _rbY[count];
  const y0 = padNear ? _rbY[0] + padPx : _rbY[0];
  let topR = _rbRightX[count];
  let topL = _rbLeftX[count];
  let topY = (padPx > 0 && !padNear) ? _rbY[count] + padPx : _rbY[count];

  if (extendTop) {
    const dy = _rbY[count - 1] - topY;
    if (dy > 0.1) {
      const extPx = 1.0;
      const extFrac = Math.min(1.5, extPx / Math.max(0.5, dy));
      const candR = topR + (topR - _rbRightX[count - 1]) * extFrac;
      const candL = topL + (topL - _rbLeftX[count - 1]) * extFrac;
      topY -= extPx;
      if (candR - candL >= 0.4) {
        topR = candR;
        topL = candL;
      }
    }
  }

  ctx.moveTo(_rbLeftX[0], y0);
  ctx.lineTo(_rbRightX[0], y0);
  for (let i = 1; i < count; i++) {
    ctx.lineTo(_rbRightX[i], _rbY[i]);
  }
  ctx.lineTo(topR, topY);
  ctx.lineTo(topL, topY);
  for (let i = count - 1; i >= 1; i--) {
    ctx.lineTo(_rbLeftX[i], _rbY[i]);
  }
  ctx.closePath();
}

/**
 * Добавляет дорожную ленту [normL .. normR] в открытый path без промежуточных швов
 */
function traceNormRibbon(ctx, count, normL, normR, padL = 0, padR = 0, padPx = 0, extendTop = false) {
  for (let i = 0; i <= count; i++) {
    const x = _rbX[i];
    const w = _rbW[i];
    _rbLeftX[i] = x + w * normL + padL;
    _rbRightX[i] = x + w * normR + padR;
  }
  traceBatchVerts(ctx, count, padPx, extendTop);
}

/**
 * Добавляет наклонную береговую ленту с произвольными Y на левом и правом краях (для прямых и обратных склонов)
 */
function traceSlopedBatchRibbon(ctx, count, leftXArr, leftYArr, rightXArr, rightYArr, rightPadPx = 0, padPx = 0.6) {
  const padNear = padPx > 0 && (leftYArr[0] + rightYArr[0]) >= (leftYArr[count] + rightYArr[count]);
  const nearPad = padNear ? padPx : 0;
  const farPad = (padPx > 0 && !padNear) ? padPx : 0;

  ctx.moveTo(leftXArr[0], leftYArr[0] + nearPad);
  ctx.lineTo(rightXArr[0] + rightPadPx, rightYArr[0] + nearPad);
  for (let i = 1; i < count; i++) {
    ctx.lineTo(rightXArr[i] + rightPadPx, rightYArr[i]);
  }
  ctx.lineTo(rightXArr[count] + rightPadPx, rightYArr[count] + farPad);
  ctx.lineTo(leftXArr[count], leftYArr[count] + farPad);
  for (let i = count - 1; i >= 1; i--) {
    ctx.lineTo(leftXArr[i], leftYArr[i]);
  }
  ctx.closePath();
}

/**
 * Вычисляет итоговую плотность дымки горизонта с учётом активной дальности прорисовки profile.drawDistance
 */
function computeEffectiveFog(distIndex, fogAlpha, activeDrawDist) {
  const farFogStart = activeDrawDist * 0.68;
  const farBoost = distIndex > farFogStart
    ? Math.pow(MathUtil.clamp((distIndex - farFogStart) / Math.max(1, activeDrawDist - farFogStart), 0, 1), 1.6) * 0.78
    : 0;
  return Math.min(0.86, Math.max(fogAlpha, farBoost));
}

/**
 * Отрисовка следов торможения одного сегмента поверх дорожного полотна
 */
function renderSegmentSkidMarks(ctx, seg, x1, y1, w1, x2, y2, w2) {
  const marks = seg.skidMarks;
  for (let i = 0; i < marks.length; i++) {
    const sm = marks[i];
    const sx1 = MathUtil.lerp(x1, x2, sm.t1);
    const sy1 = MathUtil.lerp(y1, y2, sm.t1);
    const sw1 = MathUtil.lerp(w1, w2, sm.t1);

    const sx2 = MathUtil.lerp(x1, x2, sm.t2);
    const sy2 = MathUtil.lerp(y1, y2, sm.t2);
    const sw2 = MathUtil.lerp(w1, w2, sm.t2);

    const hw1 = sw1 * WHEEL_SKID_HALF_W;
    const hw2 = sw2 * WHEEL_SKID_HALF_W;
    const alphaIdx = MathUtil.clamp(Math.round(sm.alpha * 100), 0, 100);
    ctx.fillStyle = sm.color || SKID_COLOR_CACHE[alphaIdx];
    ctx.beginPath();

    for (let w = 0; w < 2; w++) {
      const wheelSide = WHEEL_SIDES[w];
      const cx1 = sx1 + sw1 * (sm.x1 + wheelSide);
      const cx2 = sx2 + sw2 * (sm.x2 + wheelSide);
      traceQuad(ctx, cx1 - hw1, sy1, cx1 + hw1, sy1, cx2 + hw2, sy2, cx2 - hw2, sy2);
    }
    ctx.fill();
  }
}

/**
 * Единая отрисовка левого прибрежного откоса к уровню моря, пены прибоя и сухого пляжа
 * для одиночных сегментов (count = 1), многосегментных лент и обратных склонов за перегибами рельефа.
 */
function renderCoastalLeftRibbon(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, midDist, profile, activeDrawDist) {
  const totalSegs = segments ? segments.length : 0;
  const isDark = Boolean(nearSeg.color.isDark);
  const isLowTier = profile.tier === 'low';
  const wNear = _rbW[0];

  const seaLevelY = getTrackSeaLevelY();
  const camWorldY = nearSeg.p1.world.y - nearSeg.p1.camera.y;
  const seaCamY = seaLevelY - camWorldY;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const halfH = LOGICAL_HEIGHT * 0.5;

  let maxWetX = -Infinity;
  let minWetX = Infinity;
  let maxBeachX = -Infinity;
  let maxShoulderLeftX = -Infinity;
  let maxShoreX = -Infinity;

  for (let i = 0; i <= count; i++) {
    const p = i === 0
      ? nearSeg.p1
      : (i === count ? farSeg.p2 : segments[(baseIdx + nearN + i - 1) % totalSegs].p2);
    const x = _rbX[i];
    const y = _rbY[i];
    const w = _rbW[i];
    const rawSeaY = horizonY - p.screen.scale * seaCamY * halfH;
    const seaY = MathUtil.clamp(Math.max(y, rawSeaY), -16000, 16000);
    const elev = Math.max(0, p.world.y - seaLevelY);
    const slopeOut = Math.min(2.1, Math.max(0, elev - 180) * 0.00055);

    const wetX = x - w * BEACH_WET_NORM;
    const shoreX = x - w * (OCEAN_SHORE_NORM + slopeOut);
    const beachX = x - w * BEACH_START_NORM;
    const shLeftX = x - w * SHOULDER_OUTER_NORM;

    _rbSeaY[i] = seaY;
    _rbWetX[i] = wetX;
    _rbShoreX[i] = shoreX;
    _rbBeachX[i] = beachX;

    if (wetX > maxWetX) maxWetX = wetX;
    if (wetX < minWetX) minWetX = wetX;
    if (shoreX > maxShoreX) maxShoreX = shoreX;
    if (beachX > maxBeachX) maxBeachX = beachX;
    if (shLeftX > maxShoulderLeftX) maxShoulderLeftX = shLeftX;
  }

  if (maxWetX > -48) {
    const elevNear = Math.max(0, nearSeg.p1.world.y - seaLevelY);
    const elevFar = Math.max(0, farSeg.p2.world.y - seaLevelY);
    const avgElev = (elevNear + elevFar) * 0.5;
    const cliffBlend = MathUtil.clamp((avgElev - 180) / 300, 0, 1);
    const lutIdx = Math.round(cliffBlend * COAST_BLEND_STEPS);
    const upperCol = isDark ? COAST_UPPER_DARK_LUT[lutIdx] : COAST_UPPER_LIGHT_LUT[lutIdx];
    const lowerCol = isDark ? COAST_LOWER_DARK_LUT[lutIdx] : COAST_LOWER_LIGHT_LUT[lutIdx];

    const splitCliff = !isLowTier && wNear >= 14 && cliffBlend > 0.06 && (_rbSeaY[0] > _rbY[0] + 1.0 || _rbSeaY[count] > _rbY[count] + 1.0);
    if (splitCliff) {
      for (let i = 0; i <= count; i++) {
        _rbMidX[i] = MathUtil.lerp(_rbWetX[i], _rbShoreX[i], 0.62);
        _rbMidY[i] = MathUtil.lerp(_rbY[i], _rbSeaY[i], 0.62);
      }
      ctx.fillStyle = lowerCol;
      ctx.beginPath();
      traceSlopedBatchRibbon(ctx, count, _rbShoreX, _rbSeaY, _rbMidX, _rbMidY, 0.8, 0.6);
      ctx.fill();

      ctx.fillStyle = upperCol;
      ctx.beginPath();
      traceSlopedBatchRibbon(ctx, count, _rbMidX, _rbMidY, _rbWetX, _rbY, 1.0, 0.6);
      ctx.fill();
    } else {
      ctx.fillStyle = cliffBlend > 0.35 ? lowerCol : upperCol;
      ctx.beginPath();
      traceSlopedBatchRibbon(ctx, count, _rbShoreX, _rbSeaY, _rbWetX, _rbY, 1.0, 0.6);
      ctx.fill();
    }

    const foamMaxDist = Math.min(150, Math.round(activeDrawDist * 0.55));
    if (profile.enableCoastalFoam && maxShoreX > -48 && nearN < foamMaxDist && wNear >= 5) {
      const waveTime = state.animClockMs * 0.0022;
      const swayFade = MathUtil.clamp(1 - midDist / Math.max(1, foamMaxDist), 0, 1);
      const foamFadeStart = foamMaxDist * 0.64;
      const foamFade = midDist > foamFadeStart
        ? MathUtil.clamp((foamMaxDist - midDist) / Math.max(1, foamMaxDist - foamFadeStart), 0, 1)
        : 1.0;
      const foamIdx = MathUtil.clamp(Math.round((isDark ? 9 : 12) * foamFade), 1, 15);

      for (let i = 0; i <= count; i++) {
        const segIdx = nearSeg.index + i;
        const pulse = 0.08 + 0.036 * Math.sin(segIdx * 0.55 - waveTime * 2.4) * swayFade;
        const fw = Math.max(i === 0 ? 1.2 : 0.8, _rbW[i] * pulse);
        _rbLeftX[i] = _rbShoreX[i] - fw;
        _rbRightX[i] = _rbShoreX[i] + fw * 0.25;
      }
      ctx.fillStyle = OCEAN_FOAM_LUT[foamIdx];
      ctx.beginPath();
      traceSlopedBatchRibbon(ctx, count, _rbLeftX, _rbSeaY, _rbRightX, _rbSeaY, 0, 0);
      ctx.fill();
    }
  }

  if (isLowTier && wNear < 18) {
    if (maxShoulderLeftX + 1 > -48) {
      ctx.fillStyle = isDark ? BEACH_DRY_DARK : BEACH_DRY_LIGHT;
      ctx.beginPath();
      traceNormRibbon(ctx, count, -BEACH_WET_NORM, -SHOULDER_OUTER_NORM, 0, 1.0, 0.6, false);
      ctx.fill();
    }
  } else {
    if (maxBeachX > -48) {
      ctx.fillStyle = isDark ? BEACH_DRY_DARK : BEACH_DRY_LIGHT;
      ctx.beginPath();
      traceNormRibbon(ctx, count, -BEACH_WET_NORM, -BEACH_START_NORM, 0, 1.0, 0.6, false);
      ctx.fill();
    }
    if (maxShoulderLeftX + 1 > -48) {
      ctx.fillStyle = nearSeg.color.grass;
      ctx.beginPath();
      traceNormRibbon(ctx, count, -BEACH_START_NORM, -SHOULDER_OUTER_NORM, 0, 1.0, 0.6, false);
      ctx.fill();
    }
  }

  _coastSpan.minWetX = minWetX;
  _coastSpan.maxWetX = maxWetX;
  return _coastSpan;
}

/**
 * Дорисовка видимого со стороны моря берегового откоса и прилегающего пляжа на спуске за гребнем холма
 */
export function renderCoastalBackface(ctx, seg, distIndex = 0, fogAlpha = 0) {
  if (state.gameMode === 'circuit') return;

  const w1 = seg.p1.screen.w;
  const w2 = seg.p2.screen.w;
  if (w1 < 1.0 || w2 < 0.4) return;

  _rbX[0] = seg.p1.screen.x;
  _rbY[0] = seg.p1.screen.y;
  _rbW[0] = w1;
  _rbX[1] = seg.p2.screen.x;
  _rbY[1] = seg.p2.screen.y;
  _rbW[1] = w2;

  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const span = renderCoastalLeftRibbon(ctx, seg, seg, null, 0, distIndex, 1, distIndex, profile, activeDrawDist);

  const effectiveFog = computeEffectiveFog(distIndex, fogAlpha, activeDrawDist);
  if (effectiveFog > 0.01 && span.maxWetX > -48) {
    ctx.fillStyle = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    ctx.beginPath();
    traceSlopedBatchRibbon(ctx, 1, _rbShoreX, _rbSeaY, _rbWetX, _rbY, 0, 0);
    traceNormRibbon(ctx, 1, -BEACH_WET_NORM, -SHOULDER_OUTER_NORM, 0, 1.0, 0, false);
    ctx.fill();
  }
}

/**
 * Единое ядро отрисовки дорожного полотна для одиночных сегментов (count = 1, включая старт/чекпоинты/Ultra)
 * и многосегментных одноцветных лент (count = 2..MAX_ROAD_BATCH_SEGS).
 */
function renderRoadRibbonCore(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, rawFog) {
  const totalSegs = segments.length;
  const farN = nearN + count - 1;
  const palette = nearSeg.color;
  const isDark = Boolean(palette.isDark);

  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const detailMaxDist = profile.roadDetailMaxDist || 120;
  const isLowTier = profile.tier === 'low';
  const isWet = isWetRoadActive();
  const isCircuit = state.gameMode === 'circuit';

  _rbX[0] = nearSeg.p1.screen.x;
  _rbY[0] = nearSeg.p1.screen.y;
  _rbW[0] = nearSeg.p1.screen.w;
  if (count === 1) {
    _rbX[1] = farSeg.p2.screen.x;
    _rbY[1] = farSeg.p2.screen.y;
    _rbW[1] = farSeg.p2.screen.w;
  } else {
    for (let i = 1; i <= count; i++) {
      const s = segments[(baseIdx + nearN + i - 1) % totalSegs];
      _rbX[i] = s.p2.screen.x;
      _rbY[i] = s.p2.screen.y;
      _rbW[i] = s.p2.screen.w;
    }
  }

  const wNear = _rbW[0];
  const totalSliceH = _rbY[0] - _rbY[count];
  const avgSliceH = totalSliceH / count;
  const midDist = (nearN + farN) * 0.5;
  const rightScreenEdge = LOGICAL_WIDTH + 48;

  let maxWetX = -Infinity;
  let minWetX = Infinity;

  if (isCircuit) {
    // 1. Городской проспект: левый и правый тротуары и прифасадные лоты (±2.18)
    let hasLeftWalk = false;
    let hasRightWalk = false;
    for (let i = 0; i <= count; i++) {
      if (_rbX[i] - _rbW[i] * SHOULDER_OUTER_NORM + 1 > -48) hasLeftWalk = true;
      if (_rbX[i] + _rbW[i] * SHOULDER_OUTER_NORM - 1 < rightScreenEdge) hasRightWalk = true;
    }

    if (hasLeftWalk || hasRightWalk) {
      ctx.fillStyle = palette.grass;
      ctx.beginPath();
      if (hasLeftWalk) {
        for (let i = 0; i <= count; i++) {
          _rbLeftX[i] = -48;
          _rbRightX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbX[i] - _rbW[i] * SHOULDER_OUTER_NORM + 1));
        }
        traceBatchVerts(ctx, count, 0.55, false);
      }
      if (hasRightWalk) {
        for (let i = 0; i <= count; i++) {
          _rbLeftX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbX[i] + _rbW[i] * SHOULDER_OUTER_NORM - 1));
          _rbRightX[i] = rightScreenEdge;
        }
        traceBatchVerts(ctx, count, 0.55, false);
      }
      ctx.fill();
    }

    if (wNear >= (isLowTier ? 14 : 6)) {
      let drawLeftLot = false;
      let drawRightLot = false;
      for (let i = 0; i <= count; i++) {
        if (_rbX[i] - _rbW[i] * 2.18 > -48) drawLeftLot = true;
        if (_rbX[i] + _rbW[i] * 2.18 < rightScreenEdge) drawRightLot = true;
      }
      if (drawLeftLot || drawRightLot) {
        ctx.fillStyle = isDark ? '#0d071c' : '#120a26';
        ctx.beginPath();
        if (drawLeftLot) {
          for (let i = 0; i <= count; i++) {
            _rbLeftX[i] = -48;
            _rbRightX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbX[i] - _rbW[i] * 2.18));
          }
          traceBatchVerts(ctx, count, 0.55, false);
        }
        if (drawRightLot) {
          for (let i = 0; i <= count; i++) {
            _rbLeftX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbX[i] + _rbW[i] * 2.18));
            _rbRightX[i] = rightScreenEdge;
          }
          traceBatchVerts(ctx, count, 0.55, false);
        }
        ctx.fill();
      }
    }
  } else {
    // 1. Прибрежное шоссе: левый береговой откос с пляжем и правая обочина суши
    const span = renderCoastalLeftRibbon(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, midDist, profile, activeDrawDist);
    minWetX = span.minWetX;
    maxWetX = span.maxWetX;

    let hasRightGrass = false;
    for (let i = 0; i <= count; i++) {
      if (_rbX[i] + _rbW[i] * SHOULDER_OUTER_NORM - 1 < rightScreenEdge) {
        hasRightGrass = true;
        break;
      }
    }
    if (hasRightGrass) {
      for (let i = 0; i <= count; i++) {
        _rbLeftX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbX[i] + _rbW[i] * SHOULDER_OUTER_NORM - 1));
        _rbRightX[i] = rightScreenEdge;
      }
      ctx.fillStyle = palette.grass;
      ctx.beginPath();
      traceBatchVerts(ctx, count, 0.55, false);
      ctx.fill();
    }
  }

  // 2. Асфальтовая обочина двумя узкими краевыми лентами и проезжая часть (0% полноширинного овердроу)
  const roadFill = isWet ? (palette.wetRoad || palette.road) : palette.road;
  const shoulderMinW = isLowTier ? 38 : 10;

  if (wNear < shoulderMinW) {
    ctx.fillStyle = roadFill;
    ctx.beginPath();
    traceNormRibbon(ctx, count, -SHOULDER_OUTER_NORM, SHOULDER_OUTER_NORM, 0, 0, 0.55, false);
    ctx.fill();
  } else {
    const shoulderFill = isWet
      ? (palette.wetShoulder || (isDark ? '#0c0e1d' : '#111428'))
      : (palette.shoulder || (isDark ? '#111324' : '#16192e'));
    ctx.fillStyle = shoulderFill;
    ctx.beginPath();
    traceNormRibbon(ctx, count, -SHOULDER_OUTER_NORM, -1.0, 0, 0.6, 0.55, false);
    traceNormRibbon(ctx, count, 1.0, SHOULDER_OUTER_NORM, -0.6, 0, 0.55, false);
    ctx.fill();

    ctx.fillStyle = roadFill;
    ctx.beginPath();
    traceNormRibbon(ctx, count, -1.0, 1.0, 0, 0, 0.55, false);
    ctx.fill();
  }

  // 3. Глянец неба и солнечная дорожка на мокром асфальте
  const minWetSliceH = isLowTier ? 1.15 : 0.45;
  if (isWet && avgSliceH >= minWetSliceH) {
    const sheenStart = Math.round(activeDrawDist * 0.12);
    const sheenPeak = Math.round(activeDrawDist * 0.29);
    const sheenEnd = Math.round(activeDrawDist * 0.58);
    if (midDist >= sheenStart && midDist < sheenEnd) {
      const sheenT = midDist < sheenPeak
        ? (midDist - sheenStart) / Math.max(1, sheenPeak - sheenStart)
        : MathUtil.clamp((sheenEnd - midDist) / Math.max(1, sheenEnd - sheenPeak), 0, 1);
      const sheenIdx = MathUtil.clamp(Math.round(sheenT * (isCircuit ? 8 : 10)), 0, 16);
      if (sheenIdx > 0) {
        ctx.fillStyle = isCircuit ? WET_NIGHT_SHEEN_CACHE[sheenIdx] : WET_SKY_SHEEN_CACHE[sheenIdx];
        ctx.beginPath();
        traceNormRibbon(ctx, count, -1.0, 1.0, 0, 0, 0, false);
        ctx.fill();
      }
    }
  }

  if (!isCircuit && isWet && avgSliceH >= (isLowTier ? 1.25 : 0.65)) {
    const glareStart = 8;
    const glareEnd = Math.round(activeDrawDist * 0.55);
    if (midDist >= glareStart && midDist < glareEnd) {
      const sunX = getSunX();
      const glareFadeStart = Math.round(activeDrawDist * 0.36);
      const nearFade = midDist < 28 ? (midDist - glareStart) / 20 : 1.0;
      const farFade = midDist > glareFadeStart
        ? MathUtil.clamp((glareEnd - midDist) / Math.max(1, glareEnd - glareFadeStart), 0, 1)
        : 1.0;
      const roadSunOffset = Math.abs(sunX - _rbX[0]) / Math.max(24, wNear * 1.45);
      const alignFade = MathUtil.clamp(1.15 - roadSunOffset * 0.55, 0, 1);
      const distFade = nearFade * farFade * alignFade;

      if (distFade > 0.05) {
        for (let i = 0; i <= count; i++) {
          const x = _rbX[i];
          const w = _rbW[i];
          const minR = x - w * 0.94;
          const maxR = x + w * 0.94;
          const outerHalf = w * 0.30;
          _rbLeftX[i] = MathUtil.clamp(sunX - outerHalf, minR, maxR);
          _rbRightX[i] = MathUtil.clamp(sunX + outerHalf, minR, maxR);
        }

        if (_rbRightX[0] - _rbLeftX[0] > 1.2 && _rbRightX[count] - _rbLeftX[count] > 0.8) {
          const outerIdx = MathUtil.clamp(Math.round(7.5 * distFade), 0, 16);
          if (outerIdx > 0) {
            ctx.fillStyle = WET_SUN_GLARE_CACHE[outerIdx];
            ctx.beginPath();
            traceBatchVerts(ctx, count, 0, false);
            ctx.fill();
          }

          if (!isLowTier) {
            for (let i = 0; i <= count; i++) {
              const x = _rbX[i];
              const w = _rbW[i];
              const minR = x - w * 0.94;
              const maxR = x + w * 0.94;
              const innerHalf = w * 0.12;
              _rbLeftX[i] = MathUtil.clamp(sunX - innerHalf, minR, maxR);
              _rbRightX[i] = MathUtil.clamp(sunX + innerHalf, minR, maxR);
            }
            if (_rbRightX[0] - _rbLeftX[0] > 1.0 && _rbRightX[count] - _rbLeftX[count] > 0.6) {
              const innerIdx = MathUtil.clamp(Math.round(8.5 * distFade), 0, 16);
              if (innerIdx > 0) {
                ctx.fillStyle = WET_SUN_CORE_CACHE[innerIdx];
                ctx.beginPath();
                traceBatchVerts(ctx, count, 0, false);
                ctx.fill();
              }
            }
          }
        }
      }
    }
  }

  // 4. Пакетная накатанная колея
  const grooveMaxDist = Math.min(95, detailMaxDist);
  if (profile.enableGrooves && nearN < grooveMaxDist && avgSliceH >= 0.6) {
    const grooveFadeStart = grooveMaxDist * 0.63;
    const grooveFade = midDist <= grooveFadeStart
      ? 1
      : MathUtil.clamp((grooveMaxDist - midDist) / Math.max(1, grooveMaxDist - grooveFadeStart), 0, 1);
    const maxGrooveIdx = isWet ? 22 : 16;
    const grooveAlphaIdx = Math.round(maxGrooveIdx * grooveFade);
    if (grooveAlphaIdx > 0) {
      const grooveCenters = state.gameMode === 'oncoming'
        ? GROOVES_ONCOMING
        : (isCircuit ? GROOVES_CIRCUIT : GROOVES_ONEWAY);
      ctx.fillStyle = GROOVE_COLOR_CACHE[grooveAlphaIdx];
      ctx.beginPath();
      for (let g = 0; g < grooveCenters.length; g++) {
        const gc = grooveCenters[g];
        traceNormRibbon(ctx, count, gc - 0.13, gc + 0.13, 0, 0, 0, false);
      }
      ctx.fill();
    }
  }

  // 5. Краевые сплошные линии, осевая разметка и пунктиры
  const nextSeg = totalSegs > 0 ? segments[(farSeg.index + 1) % totalSegs] : null;
  const canExtendSolidUp = Boolean(
    farN < activeDrawDist - 1 &&
    nextSeg &&
    nextSeg.projectedFrame === state.frameCounter &&
    nextSeg.p2.screen.y < nextSeg.p1.screen.y &&
    !nextSeg.isStartFinish &&
    !nextSeg.isCheckpoint
  );

  const edgeMinW = isLowTier ? 16 : 8;
  if (wNear >= edgeMinW) {
    ctx.fillStyle = palette.edge;
    ctx.beginPath();
    for (let i = 0; i <= count; i++) {
      const ew = Math.max(i === count ? 0.55 : 0.65, _rbW[i] * 0.028);
      _rbLeftX[i] = _rbX[i] - _rbW[i];
      _rbRightX[i] = _rbLeftX[i] + ew;
    }
    traceBatchVerts(ctx, count, 0.55, canExtendSolidUp);

    for (let i = 0; i <= count; i++) {
      const ew = Math.max(i === count ? 0.55 : 0.65, _rbW[i] * 0.028);
      _rbRightX[i] = _rbX[i] + _rbW[i];
      _rbLeftX[i] = _rbRightX[i] - ew;
    }
    traceBatchVerts(ctx, count, 0.55, canExtendSolidUp);
    ctx.fill();
  }

  const canExtendLaneUp = canExtendSolidUp && Boolean(nextSeg && nextSeg.color.lane);
  const laneMinW = isLowTier ? 24 : 14;

  if (state.gameMode === 'oncoming') {
    if (wNear >= (isLowTier ? 12 : 4)) {
      ctx.fillStyle = '#ffbe0b';
      ctx.beginPath();
      traceNormRibbon(ctx, count, -0.032 - 0.017, -0.032 + 0.017, 0, 0, 0.55, canExtendSolidUp);
      traceNormRibbon(ctx, count, 0.032 - 0.017, 0.032 + 0.017, 0, 0, 0.55, canExtendSolidUp);
      ctx.fill();
    }

    if (palette.lane && wNear >= laneMinW) {
      ctx.fillStyle = palette.lane;
      ctx.beginPath();
      for (let l = 0; l < LANES_ONCOMING.length; l++) {
        const ln = LANES_ONCOMING[l];
        traceNormRibbon(ctx, count, ln - 0.018, ln + 0.018, 0, 0, 0.55, canExtendLaneUp);
      }
      ctx.fill();
    }
  } else if (palette.lane && wNear >= laneMinW) {
    const lanesNorm = isCircuit ? LANES_CIRCUIT : LANES_ONEWAY;
    ctx.fillStyle = palette.lane;
    ctx.beginPath();
    for (let l = 0; l < lanesNorm.length; l++) {
      const ln = lanesNorm[l];
      traceNormRibbon(ctx, count, ln - 0.020, ln + 0.020, 0, 0, 0.55, canExtendLaneUp);
    }
    ctx.fill();
  }

  // 6. Специальная разметка линии старта/финиша и створов чекпоинтов (только на одиночных сегментах)
  if (count === 1) {
    const x1 = _rbX[0], y1 = _rbY[0], w1 = _rbW[0];
    const x2 = _rbX[1], y2 = _rbY[1], w2 = _rbW[1];

    if (nearSeg.isStartFinish) {
      if (w1 >= 48) {
        const cols = 12;
        const midY = (y1 + y2) * 0.5;
        const midX = (x1 + x2) * 0.5;
        const midW = (w1 + w2) * 0.5;

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const f1 = -1 + (2 * c) / cols;
          const f2 = -1 + (2 * (c + 1)) / cols;
          if (c % 2 === 0) {
            tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, midX + midW * f2, midY, midX + midW * f1, midY);
          } else {
            tracePolygon(ctx, midX + midW * f1, midY, midX + midW * f2, midY, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
          }
        }
        ctx.fill();

        ctx.fillStyle = '#090314';
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const f1 = -1 + (2 * c) / cols;
          const f2 = -1 + (2 * (c + 1)) / cols;
          if (c % 2 === 1) {
            tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, midX + midW * f2, midY, midX + midW * f1, midY);
          } else {
            tracePolygon(ctx, midX + midW * f1, midY, midX + midW * f2, midY, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
          }
        }
        ctx.fill();
      } else {
        const cols = 6;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        for (let c = 0; c < cols; c += 2) {
          const f1 = -1 + (2 * c) / cols;
          const f2 = -1 + (2 * (c + 1)) / cols;
          tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
        }
        ctx.fill();

        ctx.fillStyle = '#090314';
        ctx.beginPath();
        for (let c = 1; c < cols; c += 2) {
          const f1 = -1 + (2 * c) / cols;
          const f2 = -1 + (2 * (c + 1)) / cols;
          tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
        }
        ctx.fill();
      }
    }

    if (nearSeg.isCheckpoint) {
      const tA0 = 0.08, tA1 = 0.34;
      const tB0 = 0.54, tB1 = 0.78;
      const xa0 = MathUtil.lerp(x1, x2, tA0), ya0 = MathUtil.lerp(y1, y2, tA0), wa0 = MathUtil.lerp(w1, w2, tA0);
      const xa1 = MathUtil.lerp(x1, x2, tA1), ya1 = MathUtil.lerp(y1, y2, tA1), wa1 = MathUtil.lerp(w1, w2, tA1);
      renderPolygon(ctx, xa0 - wa0 * 0.98, ya0, xa0 + wa0 * 0.98, ya0, xa1 + wa1 * 0.98, ya1, xa1 - wa1 * 0.98, ya1, '#ffbe0b');

      if (totalSliceH >= 2.2) {
        const xb0 = MathUtil.lerp(x1, x2, tB0), yb0 = MathUtil.lerp(y1, y2, tB0), wb0 = MathUtil.lerp(w1, w2, tB0);
        const xb1 = MathUtil.lerp(x1, x2, tB1), yb1 = MathUtil.lerp(y1, y2, tB1), wb1 = MathUtil.lerp(w1, w2, tB1);
        renderPolygon(ctx, xb0 - wb0 * 0.98, yb0, xb0 + wb0 * 0.98, yb0, xb1 + wb1 * 0.98, yb1, xb1 - wb1 * 0.98, yb1, '#00f0ff');
      }
    }
  }

  // 7. Следы шин поверх полотна
  const skidMinW = isLowTier ? 38 : 22;
  if (nearN < detailMaxDist && wNear >= skidMinW) {
    if (count === 1) {
      if (nearSeg.skidMarks && nearSeg.skidMarks.length > 0) {
        renderSegmentSkidMarks(ctx, nearSeg, _rbX[0], _rbY[0], _rbW[0], _rbX[1], _rbY[1], _rbW[1]);
      }
    } else {
      for (let k = count - 1; k >= 0; k--) {
        const segN = nearN + k;
        if (segN >= detailMaxDist) continue;
        const s = segments[(baseIdx + segN) % totalSegs];
        if (s.skidMarks && s.skidMarks.length > 0 && _rbW[k] >= skidMinW) {
          renderSegmentSkidMarks(ctx, s, _rbX[k], _rbY[k], _rbW[k], _rbX[k + 1], _rbY[k + 1], _rbW[k + 1]);
        }
      }
    }
  }

  // 8. Атмосферная дымка горизонта
  const effectiveFog = computeEffectiveFog(midDist, rawFog, activeDrawDist);
  if (effectiveFog > 0.01 && totalSliceH > 0.05) {
    const fogColor = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    if (isCircuit) {
      ctx.fillStyle = fogColor;
      ctx.fillRect(-48, _rbY[count], LOGICAL_WIDTH + 96, totalSliceH);
    } else {
      ctx.fillStyle = fogColor;
      ctx.beginPath();
      if (maxWetX > -48) {
        traceSlopedBatchRibbon(ctx, count, _rbShoreX, _rbSeaY, _rbWetX, _rbY, 0, 0);
      }
      if (minWetX < rightScreenEdge) {
        for (let i = 0; i <= count; i++) {
          _rbLeftX[i] = Math.max(-48, Math.min(rightScreenEdge, _rbWetX[i]));
          _rbRightX[i] = rightScreenEdge;
        }
        traceBatchVerts(ctx, count, 0, false);
      }
      ctx.fill();
    }
  }
}

/**
 * Пакетная отрисовка непрерывного диапазона одноцветных сегментов полотна [nearN .. farN]
 */
export function renderRoadSpanBatch(ctx, segments, baseIdx, nearN, farN, fogAlphaBuf) {
  const totalSegs = segments.length;
  const count = farN - nearN + 1;
  if (count <= 1 || count > MAX_ROAD_BATCH_SEGS) {
    const singleSeg = segments[(baseIdx + nearN) % totalSegs];
    renderRoadRibbonCore(ctx, singleSeg, singleSeg, segments, baseIdx, nearN, 1, fogAlphaBuf ? fogAlphaBuf[nearN] : 0);
    return;
  }
  const nearSeg = segments[(baseIdx + nearN) % totalSegs];
  const farSeg = segments[(baseIdx + farN) % totalSegs];
  const rawFog = fogAlphaBuf ? fogAlphaBuf[(nearN + farN) >> 1] : 0;
  renderRoadRibbonCore(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, rawFog);
}

/**
 * Отрисовка одиночного сегмента дорожного полотна через общее ленточное ядро (0 дублирования кода)
 */
export function renderSegment(ctx, seg, distIndex = 0, fogAlpha = 0) {
  renderRoadRibbonCore(ctx, seg, seg, state.segments, 0, distIndex, 1, fogAlpha);
}

/**
 * Пакетная перспективная неоновая сетка на обочине (OutRun / Tron Grid).
 * Использует предрасчитанные цвета без аллокаций строк и отключается на профиле Low.
 */
export function renderNeonGroundGrid(ctx, baseSegment) {
  const profile = getActiveRenderProfile();
  if (!profile.enableNeonGrid) return;

  const segments = state.segments;
  const totalSegs = segments.length;
  if (!totalSegs || !baseSegment) return;

  const isCircuit = state.gameMode === 'circuit';
  const quality = state.fxQualityScale || 1.0;
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const maxSegs = Math.min(
    activeDrawDist,
    Math.max(20, Math.round(SYNTHWAVE_CONFIG.neonGridSegments * quality * (profile.tier === 'medium' ? 0.78 : 1.0)))
  );
  const rowStep = (quality < 0.75 || profile.tier === 'medium')
    ? SYNTHWAVE_CONFIG.neonGridRowStep + 2
    : SYNTHWAVE_CONFIG.neonGridRowStep;

  const LOGICAL_WIDTH = state.logicalWidth;
  const frameId = state.frameCounter;
  const activeDepth = state.activeCameraDepth;
  const isWet = isWetRoadActive();
  const bandColors = isCircuit
    ? (isWet ? GRID_CIRCUIT_WET_COLORS : GRID_CIRCUIT_DRY_COLORS)
    : (isWet ? GRID_HIGHWAY_WET_COLORS : GRID_HIGHWAY_DRY_COLORS);
  const longOffsets = isCircuit ? GRID_CITY_OFFSETS : GRID_LONG_OFFSETS;

  const band1End = Math.floor(maxSegs * 0.36);
  const band2End = Math.floor(maxSegs * 0.70);

  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  ctx.lineWidth = 1.1;

  for (let band = 0; band < 3; band++) {
    const startN = band === 0 ? 0 : (band === 1 ? band1End : band2End);
    const endN = band === 0 ? band1End : (band === 1 ? band2End : maxSegs);
    if (startN >= endN) continue;

    ctx.strokeStyle = bandColors[band];
    ctx.beginPath();

    for (let n = startN; n < endN; n++) {
      const seg = segments[(baseSegment.index + n) % totalSegs];
      if (
        seg.projectedFrame !== frameId ||
        seg.p1.camera.z <= activeDepth ||
        seg.p2.screen.y >= seg.p1.screen.y ||
        seg.p2.screen.y >= seg.clip
      ) {
        continue;
      }

      const x1 = seg.p1.screen.x;
      const y1 = seg.p1.screen.y;
      const w1 = seg.p1.screen.w;
      const x2 = seg.p2.screen.x;
      const y2 = seg.p2.screen.y;
      const w2 = seg.p2.screen.w;
      const clipY = seg.clip;

      if (seg.index % rowStep === 0 && y1 <= clipY + 0.5 && y1 <= LOGICAL_HEIGHT + 18) {
        if (isCircuit) {
          const leftOuter = Math.max(-48, x1 - w1 * 2.18);
          const leftInner = x1 - w1 * 1.15;
          if (leftInner > leftOuter + 1) {
            ctx.moveTo(leftOuter, y1);
            ctx.lineTo(leftInner, y1);
          }
          const rightInner = x1 + w1 * 1.15;
          const rightOuter = Math.min(LOGICAL_WIDTH + 48, x1 + w1 * 2.18);
          if (rightOuter > rightInner + 1) {
            ctx.moveTo(rightInner, y1);
            ctx.lineTo(rightOuter, y1);
          }
        } else {
          const rightEdge = x1 + w1 * 1.15;
          if (rightEdge < LOGICAL_WIDTH + 48) {
            ctx.moveTo(rightEdge, y1);
            ctx.lineTo(LOGICAL_WIDTH + 48, y1);
          }
        }
      }

      const needsClipY = y1 > clipY;
      const clipFrac = needsClipY ? (clipY - y2) / Math.max(0.001, y1 - y2) : 1;
      const drawY1 = needsClipY ? clipY : y1;

      for (let g = 0; g < longOffsets.length; g++) {
        const off = longOffsets[g];
        if (isCircuit) {
          for (let side = -1; side <= 1; side += 2) {
            const rawX1 = x1 + side * w1 * off;
            const lx2 = x2 + side * w2 * off;
            const lx1 = needsClipY ? MathUtil.lerp(lx2, rawX1, clipFrac) : rawX1;
            if ((lx1 < -64 && lx2 < -64) || (lx1 > LOGICAL_WIDTH + 64 && lx2 > LOGICAL_WIDTH + 64)) {
              continue;
            }
            ctx.moveTo(lx1, drawY1);
            ctx.lineTo(lx2, y2);
          }
        } else {
          const rawX1 = x1 + w1 * off;
          const lx2 = x2 + w2 * off;
          const lx1 = needsClipY ? MathUtil.lerp(lx2, rawX1, clipFrac) : rawX1;

          if ((lx1 < -64 && lx2 < -64) || (lx1 > LOGICAL_WIDTH + 64 && lx2 > LOGICAL_WIDTH + 64)) {
            continue;
          }
          ctx.moveTo(lx1, drawY1);
          ctx.lineTo(lx2, y2);
        }
      }
    }

    ctx.stroke();
  }

  ctx.lineWidth = prevLineWidth;
  ctx.strokeStyle = prevStrokeStyle;
}

/**
 * Однопроходный линейный O(N) предрасчёт таблицы границ перекрытия отражений ближними холмами.
 * Полностью устраняет квадратичный цикл O(N^2) внутри renderWetRoadReflections.
 */
function precomputeReflectionCrestLimits(segments, baseIdx, totalSegs, maxSegs, frameId, activeDepth) {
  const screenBottomLimit = LOGICAL_HEIGHT + 24;
  let runMaxY = screenBottomLimit;
  _reflCrestLimitY[0] = screenBottomLimit;

  const limit = Math.min(maxSegs, _reflCrestLimitY.length - 1);
  for (let n = 1; n <= limit; n++) {
    const prev = segments[(baseIdx + n - 1) % totalSegs];
    if (prev.projectedFrame === frameId) {
      if (prev.p1.camera.z <= activeDepth) {
        runMaxY = screenBottomLimit;
      } else if (prev.p2.screen.y < prev.p1.screen.y && prev.p2.screen.y < prev.clip) {
        const visBot = Math.min(prev.p1.screen.y, prev.clip);
        if (visBot > runMaxY) runMaxY = visBot;
      } else {
        // Спуск/обратный склон между ближним гребнем и дальним холмом: отражение обрезается на кромке
        runMaxY = -1e6;
      }
    }
    _reflCrestLimitY[n] = runMaxY;
  }
}

/**
 * O(1) чтение нижней границы отсечения отражения из предрасчитанной таблицы _reflCrestLimitY
 */
function resolveFastReflectionClipY(segOffsetN, maxSegs, sy, targetBottomY) {
  const maxScreenY = Math.min(LOGICAL_HEIGHT + 24, targetBottomY);
  if (segOffsetN <= 0 || segOffsetN > maxSegs || segOffsetN >= _reflCrestLimitY.length) {
    return maxScreenY;
  }
  const crestY = _reflCrestLimitY[segOffsetN];
  const lowestVisY = sy > crestY ? sy : crestY;
  return lowestVisY < maxScreenY ? lowestVisY : maxScreenY;
}

/**
 * Сбор и пакетная отрисовка вертикальных световых шлейфов от уличных фонарей, арок и оптики машин
 * на мокром асфальте с O(1) проверкой перекрытия рельефом.
 */
export function renderWetRoadReflections(ctx, baseSegment) {
  if (!isWetRoadActive() || !baseSegment) return;

  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  if (!totalSegs || trackLength <= 0) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const quality = state.fxQualityScale || 1.0;
  const tierDistMult = isLowTier ? 0.60 : (profile.tier === 'medium' ? 0.85 : 1.0);
  const maxSegs = Math.min(
    activeDrawDist,
    Math.max(16, Math.round(activeDrawDist * SYNTHWAVE_CONFIG.wetStreakMaxDistRatio * quality * tierDistMult))
  );
  const frameId = state.frameCounter;
  const isCircuit = state.gameMode === 'circuit';
  const lampEdgeOffset = isCircuit ? 1.11 : 1.06;
  const minCarW = isLowTier
    ? Math.max(26, SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14)
    : (SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14);
  const minLampRoadW = isLowTier ? 22 : 12;

  precomputeReflectionCrestLimits(segments, baseSegment.index, totalSegs, maxSegs, frameId, state.activeCameraDepth);

  for (let n = 0; n < maxSegs; n++) {
    const seg = segments[(baseSegment.index + n) % totalSegs];
    if (seg.projectedFrame !== frameId) continue;

    // 1. Отражения уличных фонарей и арок на влажном асфальте
    if (
      seg.lightSource > 0 &&
      seg.p1.camera.z > MIN_SPRITE_CAM_Z &&
      seg.p1.screen.y <= seg.clip + 2 &&
      seg.p1.screen.y < LOGICAL_HEIGHT + 12
    ) {
      const w1 = seg.p1.screen.w;
      const sx = seg.p1.screen.x;
      const sy = seg.p1.screen.y;
      const distFade = MathUtil.clamp(1 - n / maxSegs, 0, 1);

      if (seg.lightSource === 1 && w1 >= minLampRoadW) {
        const wFade = MathUtil.clamp((w1 - minLampRoadW) / 24, 0, 1);
        const streakW = Math.max(3.5, w1 * 0.17);
        const streakH = Math.max(12, w1 * 0.64);
        const alpha = 0.34 * distFade * wFade;
        const clipY = resolveFastReflectionClipY(n, maxSegs, sy, sy + streakH);

        queueWetStreak(WET_STREAK_TYPE.CYAN, sx - w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(WET_STREAK_TYPE.CYAN, sx + w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
      } else if (seg.lightSource >= 2 && w1 >= 10) {
        const isStart = seg.lightSource === 3;
        const streakType = isStart ? WET_STREAK_TYPE.AMBER : WET_STREAK_TYPE.PINK;
        const wFade = MathUtil.clamp((w1 - 10) / 20, 0, 1);
        const streakW = Math.max(5, w1 * 0.24);
        const streakH = Math.max(16, w1 * 0.72);
        const alpha = 0.36 * distFade * wFade;
        const clipY = resolveFastReflectionClipY(n, maxSegs, sy, sy + streakH);

        queueWetStreak(streakType, sx - w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(streakType, sx + w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        if (!isLowTier) {
          queueWetStreak(streakType, sx, sy, streakW * 1.4, streakH * 0.85, alpha * 0.52, clipY);
        }
      }
    }

    // 2. Отражения оптики трафика и соперников по точной координате car.z
    if (seg.cars.length > 0 && seg.p1.camera.z > MIN_CAR_CAM_Z * 0.6) {
      const distFade = MathUtil.clamp(1 - n / maxSegs, 0, 1);
      if (distFade > 0.04) {
        for (let i = 0; i < seg.cars.length; i++) {
          const car = seg.cars[i];
          const carNormX = car.x / ROAD_WIDTH;
          if (Math.abs(carNormX) > OFF_ROAD_THRESHOLD_X) continue;

          const halfLen = (car.lenZ || SEGMENT_LENGTH * 1.3) * 0.5;
          const nearEndZ = MathUtil.wrap(car.z - halfLen, trackLength);
          const sample = sampleRoadAtZ(nearEndZ, _carReflSample);
          if (!sample || sample.camZ <= MIN_CAR_CAM_Z * 0.7 || sample.roadY > sample.clipY + 2 || sample.roadY >= LOGICAL_HEIGHT + 16) {
            continue;
          }

          const roadW = sample.scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
          const carYaw = car.yaw || 0;
          const carScreenW = car.w * roadW * Math.cos(carYaw);
          if (carScreenW < minCarW) continue;

          const nearWorldX = car.x - halfLen * Math.tan(carYaw);
          const carCx = sample.roadCenterX + sample.scale * nearWorldX * PROJ_HALF_WIDTH;
          const carY = sample.roadY;
          const lampSpan = carScreenW * 0.34;
          const turnSpan = carScreenW * 0.42;
          const wFade = MathUtil.clamp((carScreenW - minCarW) / 26, 0, 1);
          const streakW = Math.max(3.2, carScreenW * 0.28);

          const nearSeg = findSegment(nearEndZ);
          const reflSegOffset = nearSeg
            ? ((nearSeg.index - baseSegment.index + totalSegs) % totalSegs)
            : n;

          if (car.dir === -1) {
            if (!car.damagedByPlayer) {
              const isHighBeam = car.highBeamFlashTimer > 0 && (Math.floor(state.animClockMs / 95) % 2 === 0);
              const streakH = Math.max(14, carScreenW * (isHighBeam ? 1.55 : 1.05));
              const alpha = (isHighBeam ? 0.42 : 0.28) * distFade * wFade;
              const clipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + streakH);
              const streakType = isHighBeam ? WET_STREAK_TYPE.WHITE : WET_STREAK_TYPE.CYAN;

              queueWetStreak(streakType, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
              queueWetStreak(streakType, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
            }
          } else {
            const isBraking = Boolean(car.braking || car.speed < 25 || car.damagedByPlayer);
            const streakH = Math.max(10, carScreenW * (isBraking ? 1.15 : 0.72));
            const alpha = (isBraking ? 0.36 : 0.17) * distFade * wFade;
            const clipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + streakH);

            queueWetStreak(WET_STREAK_TYPE.RED, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
            queueWetStreak(WET_STREAK_TYPE.RED, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
          }

          if (!car.isRival && !isLowTier) {
            const hazardOn = car.damagedByPlayer && (Math.floor(state.animClockMs / 260) % 2 === 0);
            const signalOn = !car.damagedByPlayer && car.turnSignal !== 0 && (Math.floor((car.signalElapsed || 0) / 0.18) % 2 === 0);
            if (hazardOn || signalOn) {
              const amberH = Math.max(9, carScreenW * 0.85);
              const amberW = Math.max(2.8, carScreenW * 0.22);
              const amberAlpha = 0.34 * distFade * wFade;
              const amberClipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + amberH);
              if (hazardOn || car.turnSignal === -1) {
                queueWetStreak(WET_STREAK_TYPE.AMBER, carCx - turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
              }
              if (hazardOn || car.turnSignal === 1) {
                queueWetStreak(WET_STREAK_TYPE.AMBER, carCx + turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
              }
            }
          }
        }
      }
    }
  }

  flushWetStreaks(ctx);
}

/**
 * Проецирует прямолинейный перспективный луч одной фары на плоскость асфальта:
 * линейные 3D-границы без скруглений дают строгую геометрическую трапецию в духе аркад 90-х,
 * которая расходится по полосе в мировых координатах и сходится к горизонту на экране.
 */
function traceHeadlightBeamSubpath(
  ctx,
  sliceCount,
  logicalWidth,
  bumperRelCamX,
  headingSlope,
  sideSign,
  carHalfWWorld,
  beamDistZ,
  widthScale,
  lengthScale
) {
  const halfW = logicalWidth * 0.5;
  const layerMaxDz = Math.max(40, beamDistZ * lengthScale);
  const innerStartW = carHalfWWorld * 0.44;
  const innerEndW = -carHalfWWorld * (0.32 * widthScale);
  const outerStartW = carHalfWWorld * (0.84 + 0.08 * widthScale);
  const outerEndW = carHalfWWorld * (0.94 + 1.18 * widthScale);

  let ptCount = 0;

  for (let i = 0; i < sliceCount; i++) {
    let dZ = _hlSliceDz[i];
    let scale = _hlSliceScale[i];
    let y = _hlSliceY[i];
    let reachedCutoff = false;

    if (dZ > layerMaxDz) {
      if (i === 0) break;
      const prevDz = _hlSliceDz[i - 1];
      const frac = MathUtil.clamp((layerMaxDz - prevDz) / Math.max(1e-4, dZ - prevDz), 0, 1);
      dZ = layerMaxDz;
      scale = MathUtil.lerp(_hlSliceScale[i - 1], scale, frac);
      y = MathUtil.lerp(_hlSliceY[i - 1], y, frac);
      reachedCutoff = true;
    }

    const u = MathUtil.clamp(dZ / layerMaxDz, 0, 1);
    const outerOff = outerStartW + (outerEndW - outerStartW) * u;
    const innerOff = innerStartW + (innerEndW - innerStartW) * u;

    const centerRelCamX = bumperRelCamX + dZ * headingSlope;
    const edgeA = centerRelCamX + sideSign * innerOff;
    const edgeB = centerRelCamX + sideSign * outerOff;
    const leftRel = edgeA < edgeB ? edgeA : edgeB;
    const rightRel = edgeA < edgeB ? edgeB : edgeA;

    _hlLeftX[ptCount] = halfW + scale * leftRel * PROJ_HALF_WIDTH;
    _hlRightX[ptCount] = halfW + scale * rightRel * PROJ_HALF_WIDTH;
    _hlPtY[ptCount] = y;
    ptCount++;

    if (reachedCutoff) break;
  }

  if (ptCount < 2) return;

  ctx.moveTo(_hlLeftX[0], _hlPtY[0]);
  for (let i = 1; i < ptCount; i++) {
    ctx.lineTo(_hlLeftX[i], _hlPtY[i]);
  }
  for (let i = ptCount - 1; i >= 0; i--) {
    ctx.lineTo(_hlRightX[i], _hlPtY[i]);
  }
  ctx.closePath();
}

/**
 * Возвращает кэшированный градиент ближнего света по глубине дороги (обновляется при сдвиге > 2px)
 */
function getSharedHeadlightGradient(ctx, nearY, farY) {
  const nearKey = Math.round(nearY * 0.5);
  const farKey = Math.round(farY * 0.5);
  if (!cachedHeadlightGrad || nearKey !== cachedHeadlightNearKey || farKey !== cachedHeadlightFarKey) {
    const grad = ctx.createLinearGradient(0, nearY, 0, farY);
    grad.addColorStop(0.00, 'rgba(232, 250, 255, 0.25)');
    grad.addColorStop(0.32, 'rgba(202, 242, 255, 0.17)');
    grad.addColorStop(0.68, 'rgba(158, 228, 255, 0.072)');
    grad.addColorStop(1.00, 'rgba(140, 220, 255, 0.0)');
    cachedHeadlightGrad = grad;
    cachedHeadlightNearKey = nearKey;
    cachedHeadlightFarKey = farKey;
  }
  return cachedHeadlightGrad;
}

/**
 * Отрисовка прямолинейных лучей ближнего света фар автомобиля игрока на дорожном полотне.
 * Выравнивается по реальному направлению кузова на поворотах и перспективно сходится по асфальту.
 */
export function renderRoadHeadlights(ctx) {
  const profile = getActiveRenderProfile();
  const isCircuit = state.gameMode === 'circuit';
  if (!profile.enableRoadHeadlights) {
    if (!isCircuit || (state.fxQualityScale || 1.0) < 0.55) return;
  }

  const LOGICAL_WIDTH = state.logicalWidth;
  const isTotalWreck = !isCircuit && state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  if (isTotalWreck || (state.gameState !== STATE.PLAYING && state.gameState !== STATE.TITLE)) return;

  const hasDamageSystem = !isCircuit;
  const flickerPhase = Math.floor(state.animClockMs / 95);
  const rightBroken = hasDamageSystem && (state.frontDamage >= 3 || state.rightDamage >= 3 || state.visualDamage >= 4);
  const leftBroken = hasDamageSystem && state.leftDamage >= 3;
  const leftFlicker = !leftBroken && hasDamageSystem && (state.frontDamage >= 2 || state.leftDamage >= 2 || state.visualDamage >= 4) && (flickerPhase % 4 === 0);
  const rightFlicker = !rightBroken && hasDamageSystem && (state.frontDamage >= 1 || state.rightDamage >= 2) && (flickerPhase % 5 === 2);
  const showLeft = !leftBroken && !leftFlicker;
  const showRight = !rightBroken && !rightFlicker;
  if (!showLeft && !showRight) return;

  const isLowTier = profile.tier === 'low';
  const isUltraFastNightBeam = !profile.enableRoadHeadlights;
  const beamSteps = isUltraFastNightBeam ? 5 : (isLowTier ? 6 : (profile.tier === 'medium' ? 11 : HEADLIGHT_STEPS));
  const beamDistZ = HEADLIGHT_BEAM_DIST_Z * (isUltraFastNightBeam ? 0.56 : 0.72);

  const halfLen = PLAYER_LEN_Z * 0.5;
  const frontBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z + halfLen;
  const rearBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z - halfLen;
  const playerYaw = MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
  const yawSlope = Math.tan(playerYaw);

  let frontSample = sampleRoadAtZ(state.position + frontBumperCamZ, _hlFrontSample);
  if (!frontSample) {
    const effectiveCamX = (state.playerX - state.cameraLagX) * ROAD_WIDTH;
    const scale = state.activeCameraDepth / frontBumperCamZ;
    _hlFrontSample.camZ = frontBumperCamZ;
    _hlFrontSample.scale = scale;
    _hlFrontSample.roadCenterX = (LOGICAL_WIDTH * 0.5) + scale * (-effectiveCamX) * PROJ_HALF_WIDTH;
    _hlFrontSample.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch - scale * (-CAMERA_HEIGHT) * (LOGICAL_HEIGHT * 0.5);
    _hlFrontSample.clipY = LOGICAL_HEIGHT;
    frontSample = _hlFrontSample;
  }
  if (frontSample.scale <= 0) return;

  const halfW = LOGICAL_WIDTH * 0.5;
  const frontWorldX = state.playerX * ROAD_WIDTH + halfLen * yawSlope;
  const frontCenterScreenX = frontSample.roadCenterX + frontSample.scale * frontWorldX * PROJ_HALF_WIDTH;
  const bumperRelCamX = (frontCenterScreenX - halfW) / (frontSample.scale * PROJ_HALF_WIDTH);

  // Реальный вектор направления носа машины в координатах камеры (учитывает кривизну поворота под кузовом + занос)
  let headingSlope = yawSlope;
  const rearSample = sampleRoadAtZ(state.position + rearBumperCamZ, _hlRearSample);
  if (rearSample && rearSample.scale > 0) {
    const rearWorldX = state.playerX * ROAD_WIDTH - halfLen * yawSlope;
    const rearCenterScreenX = rearSample.roadCenterX + rearSample.scale * rearWorldX * PROJ_HALF_WIDTH;
    const rearRelCamX = (rearCenterScreenX - halfW) / (rearSample.scale * PROJ_HALF_WIDTH);
    headingSlope = MathUtil.clamp((bumperRelCamX - rearRelCamX) / Math.max(1, PLAYER_LEN_Z), -0.55, 0.55);
  }

  let sliceCount = 0;
  let minYSoFar = Infinity;

  for (let i = 0; i <= beamSteps; i++) {
    const t = i / beamSteps;
    const dZ = t * (0.35 + 0.65 * t) * beamDistZ;
    const camZ = frontBumperCamZ + dZ;
    const s = i === 0 ? frontSample : sampleRoadAtZ(state.position + camZ, _hlStepSample);
    if (!s || s.scale <= 0) break;
    if (i > 0 && (s.roadY >= minYSoFar - 0.2 || s.roadY > s.clipY + 1)) break;
    minYSoFar = s.roadY;
    _hlSliceDz[sliceCount] = dZ;
    _hlSliceScale[sliceCount] = s.scale;
    _hlSliceY[sliceCount] = s.roadY;
    sliceCount++;
  }

  if (sliceCount < 2) return;
  const nearY = _hlSliceY[0];
  const farY = _hlSliceY[sliceCount - 1];
  if (nearY <= farY + 4) return;

  const carHalfWWorld = PLAYER_WIDTH_NORM * ROAD_WIDTH * 0.5;

  // Ультра-быстрый ночной режим для Low: единый плоский батч без градиента и смены compositeOperation
  if (isUltraFastNightBeam) {
    ctx.fillStyle = 'rgba(185, 244, 255, 0.13)';
    ctx.beginPath();
    if (showLeft) {
      traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, -1, carHalfWWorld, beamDistZ, 0.92, 0.84);
    }
    if (showRight) {
      traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, 1, carHalfWWorld, beamDistZ, 0.92, 0.84);
    }
    ctx.fill();
    return;
  }

  const isSoftLight = state.settings.lightStyle === 'soft' && !isLowTier;
  const beamGrad = getSharedHeadlightGradient(ctx, nearY, farY);
  const ambientMult = (isCircuit ? 1.15 : 0.85) * (isWetRoadActive() ? 1.10 : 1.0);

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  const useScreenComp = !isLowTier;
  if (useScreenComp && prevComp !== 'screen') {
    ctx.globalCompositeOperation = 'screen';
  }

  ctx.fillStyle = beamGrad;

  if (isSoftLight) {
    const softLayers = profile.enableSoftShadows ? SOFT_HEADLIGHT_LAYERS_HIGH : SOFT_HEADLIGHT_LAYERS_FAST;
    for (let l = 0; l < softLayers.length; l++) {
      const layer = softLayers[l];
      ctx.globalAlpha = prevAlpha * layer.alpha * ambientMult;
      ctx.beginPath();
      if (showLeft) {
        traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, -1, carHalfWWorld, beamDistZ, layer.widthScale, layer.lengthScale);
      }
      if (showRight) {
        traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, 1, carHalfWWorld, beamDistZ, layer.widthScale, layer.lengthScale);
      }
      ctx.fill();
    }
    ctx.globalAlpha = prevAlpha;
  } else {
    // Чёткий ретро-свет: единый проход строгих прямолинейных лучей с V-вырезом перед капотом
    ctx.globalAlpha = prevAlpha * Math.min(1.0, 0.92 * ambientMult);
    ctx.beginPath();
    if (showLeft) {
      traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, -1, carHalfWWorld, beamDistZ, 1.0, 1.0);
    }
    if (showRight) {
      traceHeadlightBeamSubpath(ctx, sliceCount, LOGICAL_WIDTH, bumperRelCamX, headingSlope, 1, carHalfWWorld, beamDistZ, 1.0, 1.0);
    }
    ctx.fill();
    ctx.globalAlpha = prevAlpha;
  }

  if (useScreenComp && prevComp !== 'screen') {
    ctx.globalCompositeOperation = prevComp;
  }
}