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
  HALO_STOPS,
  FOG_COLOR_CACHE,
  getLightHaloSprite,
  queueWetStreak,
  flushWetStreaks,
  sampleRoadAtZ,
  renderPolygon,
  fillQuad
} from './renderCore.js';
import { OCEAN_SHORE_NORM, getTrackSeaLevelY } from './renderBackdrop.js';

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

// Слои мягкого конуса фар игрока (полный 4-слойный для High и облегчённый 2-слойный для Medium/Low)
const SOFT_HEADLIGHT_LAYERS_HIGH = Object.freeze([
  Object.freeze({ startMult: 1.55, spreadMult: 1.65, alpha: 0.22 }),
  Object.freeze({ startMult: 1.25, spreadMult: 1.28, alpha: 0.27 }),
  Object.freeze({ startMult: 0.96, spreadMult: 0.94, alpha: 0.32 }),
  Object.freeze({ startMult: 0.65, spreadMult: 0.56, alpha: 0.34 })
]);
const SOFT_HEADLIGHT_LAYERS_FAST = Object.freeze([
  Object.freeze({ startMult: 1.48, spreadMult: 1.54, alpha: 0.44 }),
  Object.freeze({ startMult: 0.84, spreadMult: 0.80, alpha: 0.56 })
]);

// Кэшированный градиент лучей фар
let cachedHeadlightGrad = null;
let cachedHeadlightNearKey = NaN;
let cachedHeadlightFarKey = NaN;

// Переиспользуемые scratch-буферы для расчёта света фар, отражений и берега (0 аллокаций в кадре)
const HEADLIGHT_STEPS = 20;
const _hlSliceDz = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceScale = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlSliceY = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlLeftX = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlRightX = new Float64Array(HEADLIGHT_STEPS + 1);
const _hlFrontSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _hlStepSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _carReflSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _coastBounds = {
  minX: -48,
  maxY: 0,
  wetX1: 0,
  wetX2: 0,
  shoreX1: 0,
  shoreX2: 0,
  seaY1: 0,
  seaY2: 0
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
 * Добавляет трапецию дорожной разметки в текущий открытый path с перспективным нахлёстом вверх (1 px)
 * на непрерывных стыках сегментов для устранения антиалиасинговых швов.
 */
function traceRoadMarking(ctx, x1, y1, x2, y2, x3, y3, x4, y4, extendTop) {
  const by1 = y1 + 0.55;
  const by2 = y2 + 0.55;
  let tx3 = x3;
  let ty3 = y3;
  let tx4 = x4;
  let ty4 = y4;

  if (extendTop) {
    const dy = y1 - y4;
    if (dy > 0.1) {
      const extPx = 1.0;
      const extFrac = Math.min(1.5, extPx / Math.max(0.5, dy));
      const candX3 = x3 + (x3 - x2) * extFrac;
      const candX4 = x4 + (x4 - x1) * extFrac;
      ty3 = y3 - extPx;
      ty4 = y4 - extPx;
      if (candX3 - candX4 >= 0.4) {
        tx3 = candX3;
        tx4 = candX4;
      }
    }
  }

  ctx.moveTo(x1, by1);
  ctx.lineTo(x2, by2);
  ctx.lineTo(tx3, ty3);
  ctx.lineTo(tx4, ty4);
  ctx.closePath();
}

/**
 * Заливка берегового полигона с автоматическим направлением 0.6px-нахлёста вдоль нижней кромки.
 * Устраняет субпиксельные просветы и на прямых склонах (y1 >= y2), и на обратных склонах за холмом (y2 > y1).
 */
function renderSlopedQuad(ctx, x1, y1, x2, y2, x3, y3, x4, y4, color) {
  const padNear = (y1 + y2) >= (y3 + y4);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, padNear ? y1 + 0.6 : y1);
  ctx.lineTo(x2, padNear ? y2 + 0.6 : y2);
  ctx.lineTo(x3, padNear ? y3 : y3 + 0.6);
  ctx.lineTo(x4, padNear ? y4 : y4 + 0.6);
  ctx.closePath();
  ctx.fill();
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
 * Отрисовка прибрежного откоса (спускающегося с высоты холма до ровного уровня моря) и пены прибоя.
 * Заполняет переиспользуемый _coastBounds точными вершинами берега для наложения дымки без выхода на океан.
 */
function renderCoastalSlopeAndFoam(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, profile) {
  const seaLevelY = getTrackSeaLevelY();
  const camWorldY = seg.p1.world.y - seg.p1.camera.y;
  const seaCamY = seaLevelY - camWorldY;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const halfH = LOGICAL_HEIGHT * 0.5;

  const rawSeaY1 = horizonY - seg.p1.screen.scale * seaCamY * halfH;
  const rawSeaY2 = horizonY - seg.p2.screen.scale * seaCamY * halfH;
  const seaY1 = MathUtil.clamp(Math.max(y1, rawSeaY1), -16000, 16000);
  const seaY2 = MathUtil.clamp(Math.max(y2, rawSeaY2), -16000, 16000);

  const elev1 = Math.max(0, seg.p1.world.y - seaLevelY);
  const elev2 = Math.max(0, seg.p2.world.y - seaLevelY);

  // При подъёме дороги на холм подножие откоса плавно выносится левее в море под естественным углом
  const slopeOut1 = Math.min(2.1, Math.max(0, elev1 - 180) * 0.00055);
  const slopeOut2 = Math.min(2.1, Math.max(0, elev2 - 180) * 0.00055);

  // Кромка сухого пляжа и подножие тёмного берегового откоса — неподвижная суша (без волновой деформации)
  const wetEdgeX1 = x1 - w1 * BEACH_WET_NORM;
  const wetEdgeX2 = x2 - w2 * BEACH_WET_NORM;
  const shoreX1 = x1 - w1 * (OCEAN_SHORE_NORM + slopeOut1);
  const shoreX2 = x2 - w2 * (OCEAN_SHORE_NORM + slopeOut2);

  const isDark = Boolean(seg.color.isDark);
  const maxWetX = Math.max(wetEdgeX1, wetEdgeX2);

  if (maxWetX > -48) {
    // Плавный переход «влажный пляж -> двухтоновый скальный откос» без резкого порога по высоте
    const avgElev = (elev1 + elev2) * 0.5;
    const cliffBlend = MathUtil.clamp((avgElev - 180) / 300, 0, 1);
    const lutIdx = Math.round(cliffBlend * COAST_BLEND_STEPS);
    const upperCol = isDark ? COAST_UPPER_DARK_LUT[lutIdx] : COAST_UPPER_LIGHT_LUT[lutIdx];
    const lowerCol = isDark ? COAST_LOWER_DARK_LUT[lutIdx] : COAST_LOWER_LIGHT_LUT[lutIdx];

    // На профиле Low и вдали объединяем двухтоновый утёс в один быстрый полигон (в 2× меньше draw calls)
    const splitCliff = profile.tier !== 'low' && w1 >= 14 && cliffBlend > 0.06 && (seaY1 > y1 + 1.0 || seaY2 > y2 + 1.0);
    if (splitCliff) {
      const midX1 = MathUtil.lerp(wetEdgeX1, shoreX1, 0.62);
      const midY1 = MathUtil.lerp(y1, seaY1, 0.62);
      const midX2 = MathUtil.lerp(wetEdgeX2, shoreX2, 0.62);
      const midY2 = MathUtil.lerp(y2, seaY2, 0.62);

      renderSlopedQuad(ctx, shoreX1, seaY1, midX1 + 0.8, midY1, midX2 + 0.8, midY2, shoreX2, seaY2, lowerCol);
      renderSlopedQuad(ctx, midX1, midY1, wetEdgeX1 + 1, y1, wetEdgeX2 + 1, y2, midX2, midY2, upperCol);
    } else {
      renderSlopedQuad(ctx, shoreX1, seaY1, wetEdgeX1 + 1, y1, wetEdgeX2 + 1, y2, shoreX2, seaY2, cliffBlend > 0.35 ? lowerCol : upperCol);
    }

    // Анимированная пена прибоя (отключается на профиле Low для экономии draw calls)
    const maxShoreX = Math.max(shoreX1, shoreX2);
    const foamMaxDist = Math.min(150, Math.round((profile.drawDistance || DRAW_DISTANCE) * 0.55));
    if (profile.enableCoastalFoam && maxShoreX > -48 && distIndex < foamMaxDist && w1 >= 5) {
      const waveTime = state.animClockMs * 0.0022;
      const swayFade = MathUtil.clamp(1 - distIndex / Math.max(1, foamMaxDist), 0, 1);
      const foamFadeStart = foamMaxDist * 0.64;
      const foamFade = distIndex > foamFadeStart
        ? MathUtil.clamp((foamMaxDist - distIndex) / Math.max(1, foamMaxDist - foamFadeStart), 0, 1)
        : 1.0;
      const foamPulse1 = 0.08 + 0.036 * Math.sin(seg.index * 0.55 - waveTime * 2.4) * swayFade;
      const foamPulse2 = 0.08 + 0.036 * Math.sin((seg.index + 1) * 0.55 - waveTime * 2.4) * swayFade;
      const foamW1 = Math.max(1.2, w1 * foamPulse1);
      const foamW2 = Math.max(0.8, w2 * foamPulse2);
      const foamIdx = MathUtil.clamp(Math.round((isDark ? 9 : 12) * foamFade), 1, 15);
      fillQuad(
        ctx,
        shoreX1 - foamW1, seaY1,
        shoreX1 + foamW1 * 0.25, seaY1,
        shoreX2 + foamW2 * 0.25, seaY2,
        shoreX2 - foamW2, seaY2,
        OCEAN_FOAM_LUT[foamIdx]
      );
    }
  }

  _coastBounds.minX = Math.min(wetEdgeX1, wetEdgeX2, shoreX1, shoreX2);
  _coastBounds.maxY = Math.max(y1, y2, seaY1, seaY2);
  _coastBounds.wetX1 = wetEdgeX1;
  _coastBounds.wetX2 = wetEdgeX2;
  _coastBounds.shoreX1 = shoreX1;
  _coastBounds.shoreX2 = shoreX2;
  _coastBounds.seaY1 = seaY1;
  _coastBounds.seaY2 = seaY2;
  return _coastBounds;
}

/**
 * Отрисовка левой береговой зоны суши сегмента (откос к уровню моря, сухой пляж и узкая обочина).
 * Сам океан рисуется отдельно как ровная плоскость в renderBackdrop.js и не деформируется на холмах.
 */
function renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner, profile) {
  const beachStartX1 = x1 - w1 * BEACH_START_NORM;
  const beachStartX2 = x2 - w2 * BEACH_START_NORM;
  const wetEdgeX1 = x1 - w1 * BEACH_WET_NORM;
  const wetEdgeX2 = x2 - w2 * BEACH_WET_NORM;

  const isDark = Boolean(seg.color.isDark);

  // 1. Прибрежный откос к ровному уровню моря и пена прибоя
  const bounds = renderCoastalSlopeAndFoam(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, profile);

  // 2. Зона сухого пляжного песка между обочиной трассы и бровкой берега
  if (Math.max(beachStartX1, beachStartX2) > -48) {
    renderSlopedQuad(
      ctx,
      wetEdgeX1, y1,
      beachStartX1 + 1, y1,
      beachStartX2 + 1, y2,
      wetEdgeX2, y2,
      isDark ? BEACH_DRY_DARK : BEACH_DRY_LIGHT
    );
  }

  // 3. Узкая придорожная полоса земли между асфальтовой обочиной (1.14 * w) и началом пляжа (1.38 * w)
  if (leftShoulderInner + 1 > -48) {
    renderSlopedQuad(
      ctx,
      beachStartX1, y1,
      x1 - w1 * SHOULDER_OUTER_NORM + 1, y1,
      x2 - w2 * SHOULDER_OUTER_NORM + 1, y2,
      beachStartX2, y2,
      seg.color.grass
    );
  }

  return bounds;
}

/**
 * Дорисовка видимого со стороны моря берегового откоса и прилегающего пляжа на спуске за гребнем холма.
 * Рисуется в обратном проходе художника без обрезки по clipY (ближний холм перекрывает всё, что реально за ним),
 * полностью устраняя провалы с просвечивающим океаном за перегибами рельефа.
 */
export function renderCoastalBackface(ctx, seg, distIndex = 0, fogAlpha = 0) {
  if (state.gameMode === 'circuit') return;

  const x1 = seg.p1.screen.x;
  const y1 = seg.p1.screen.y;
  const w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x;
  const y2 = seg.p2.screen.y;
  const w2 = seg.p2.screen.w;
  if (w1 < 1.0 || w2 < 0.4) return;

  const profile = getActiveRenderProfile();
  const shW1 = w1 * SHOULDER_OUTER_NORM;
  const shW2 = w2 * SHOULDER_OUTER_NORM;
  const leftShoulderInner = Math.max(x1 - shW1, x2 - shW2);

  const b = renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner, profile);

  // Точный полигональный туман строго по граням берега и пляжа (оба полигона в одном draw call)
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const effectiveFog = computeEffectiveFog(distIndex, fogAlpha, activeDrawDist);
  if (effectiveFog > 0.01) {
    ctx.fillStyle = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    ctx.beginPath();
    traceQuad(ctx, b.shoreX1, b.seaY1, b.wetX1, y1, b.wetX2, y2, b.shoreX2, b.seaY2);
    traceQuad(ctx, b.wetX1, y1, x1 - shW1 + 1, y1, x2 - shW2 + 1, y2, b.wetX2, y2);
    ctx.fill();
  }
}

/**
 * Отрисовка одного сегмента дорожного полотна (с батчингом одноцветных элементов и адаптивным LOD)
 */
export function renderSegment(ctx, seg, distIndex = 0, fogAlpha = 0) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const detailMaxDist = profile.roadDetailMaxDist || 120;
  const isLowTier = profile.tier === 'low';

  const x1 = seg.p1.screen.x;
  const y1 = seg.p1.screen.y;
  const w1 = seg.p1.screen.w;
  const x2 = seg.p2.screen.x;
  const y2 = seg.p2.screen.y;
  const w2 = seg.p2.screen.w;
  const sliceH = y1 - y2;
  const isWet = isWetRoadActive();
  const isCircuit = state.gameMode === 'circuit';

  const shW1 = w1 * SHOULDER_OUTER_NORM;
  const shW2 = w2 * SHOULDER_OUTER_NORM;
  const leftShoulderInner = Math.max(x1 - shW1, x2 - shW2);
  const rightShoulderInner = Math.min(x1 + shW1, x2 + shW2);
  let coastBounds = null;

  if (isCircuit) {
    // Городской проспект: симметричные тротуары и тёмная зона застройки за линией зданий
    ctx.fillStyle = seg.color.grass;
    if (leftShoulderInner < rightShoulderInner) {
      if (leftShoulderInner + 1 > -48) {
        ctx.fillRect(-48, y2 - 0.5, leftShoulderInner + 49, sliceH + 0.55);
      }
      if (rightShoulderInner - 1 < LOGICAL_WIDTH + 48) {
        ctx.fillRect(rightShoulderInner - 1, y2 - 0.5, (LOGICAL_WIDTH + 49) - rightShoulderInner, sliceH + 0.55);
      }
    } else {
      ctx.fillRect(-48, y2 - 0.5, LOGICAL_WIDTH + 96, sliceH + 0.55);
    }

    // Затемнённая прифасадная полоса за краем тротуара (±2.18) — обе стороны одним draw call
    if (w1 >= (isLowTier ? 12 : 6)) {
      const leftLotX1 = x1 - w1 * 2.18;
      const leftLotX2 = x2 - w2 * 2.18;
      const rightLotX1 = x1 + w1 * 2.18;
      const rightLotX2 = x2 + w2 * 2.18;
      const drawLeftLot = Math.max(leftLotX1, leftLotX2) > -48;
      const drawRightLot = Math.min(rightLotX1, rightLotX2) < LOGICAL_WIDTH + 48;
      if (drawLeftLot || drawRightLot) {
        ctx.fillStyle = seg.color.isDark ? '#0d071c' : '#120a26';
        ctx.beginPath();
        if (drawLeftLot) {
          tracePolygon(ctx, -48, y1, leftLotX1, y1, leftLotX2, y2, -48, y2);
        }
        if (drawRightLot) {
          tracePolygon(ctx, rightLotX1, y1, LOGICAL_WIDTH + 48, y1, LOGICAL_WIDTH + 48, y2, rightLotX2, y2);
        }
        ctx.fill();
      }
    }
  } else {
    // Шоссе: слева — пляж и береговой склон к ровному уровню моря, справа — суша с неоновой сеткой
    coastBounds = renderCoastalLeftSlice(ctx, seg, distIndex, x1, y1, w1, x2, y2, w2, leftShoulderInner, profile);

    ctx.fillStyle = seg.color.grass;
    if (rightShoulderInner - 1 < LOGICAL_WIDTH + 48) {
      const rightStart = Math.max(-48, rightShoulderInner - 1);
      ctx.fillRect(rightStart, y2 - 0.5, (LOGICAL_WIDTH + 48) - rightStart, sliceH + 0.55);
    }
  }

  // Асфальтовая обочина за краевой разметкой (±1.00 .. ±1.14 * w)
  const shoulderFill = isWet
    ? (seg.color.wetShoulder || (seg.color.isDark ? '#0c0e1d' : '#111428'))
    : (seg.color.shoulder || (seg.color.isDark ? '#111324' : '#16192e'));
  if (!isLowTier || w1 >= 10) {
    renderPolygon(ctx, x1 - shW1, y1, x1 + shW1, y1, x2 + shW2, y2, x2 - shW2, y2, shoulderFill);
  }

  // Основная проезжая часть (±1.00 * w; на Low вдали расширяем на ширину обочины за 1 draw call)
  const roadFill = isWet ? (seg.color.wetRoad || seg.color.road) : seg.color.road;
  if (isLowTier && w1 < 10) {
    renderPolygon(ctx, x1 - shW1, y1, x1 + shW1, y1, x2 + shW2, y2, x2 - shW2, y2, roadFill);
  } else {
    renderPolygon(ctx, x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, roadFill);
  }

  // Глянец неба на дальних участках мокрого асфальта (окно масштабируется под activeDrawDist)
  const minWetSliceH = isLowTier ? 1.15 : 0.45;
  if (isWet && sliceH >= minWetSliceH) {
    const sheenStart = Math.round(activeDrawDist * 0.12);
    const sheenPeak = Math.round(activeDrawDist * 0.29);
    const sheenEnd = Math.round(activeDrawDist * 0.58);
    if (distIndex >= sheenStart && distIndex < sheenEnd) {
      const sheenT = distIndex < sheenPeak
        ? (distIndex - sheenStart) / Math.max(1, sheenPeak - sheenStart)
        : MathUtil.clamp((sheenEnd - distIndex) / Math.max(1, sheenEnd - sheenPeak), 0, 1);
      const sheenIdx = MathUtil.clamp(Math.round(sheenT * (isCircuit ? 8 : 10)), 0, 16);
      if (sheenIdx > 0) {
        const sheenColor = isCircuit ? WET_NIGHT_SHEEN_CACHE[sheenIdx] : WET_SKY_SHEEN_CACHE[sheenIdx];
        fillQuad(ctx, x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, sheenColor);
      }
    }
  }

  // Гладкий мягкий отсвет закатного солнца на мокром асфальте (только на закатном шоссе)
  if (!isCircuit && isWet && sliceH >= (isLowTier ? 1.25 : 0.65)) {
    const glareStart = 8;
    const glareEnd = Math.round(activeDrawDist * 0.55);
    if (distIndex >= glareStart && distIndex < glareEnd) {
      const sunX = getSunX();
      const glareFadeStart = Math.round(activeDrawDist * 0.36);
      const nearFade = distIndex < 28 ? (distIndex - glareStart) / 20 : 1.0;
      const farFade = distIndex > glareFadeStart
        ? MathUtil.clamp((glareEnd - distIndex) / Math.max(1, glareEnd - glareFadeStart), 0, 1)
        : 1.0;
      const roadSunOffset = Math.abs(sunX - x1) / Math.max(24, w1 * 1.45);
      const alignFade = MathUtil.clamp(1.15 - roadSunOffset * 0.55, 0, 1);
      const distFade = nearFade * farFade * alignFade;

      if (distFade > 0.05) {
        const minRoad1 = x1 - w1 * 0.94;
        const maxRoad1 = x1 + w1 * 0.94;
        const minRoad2 = x2 - w2 * 0.94;
        const maxRoad2 = x2 + w2 * 0.94;

        // Широкий мягкий розовый отсвет
        const outerHalf1 = w1 * 0.30;
        const outerHalf2 = w2 * 0.30;
        const ol1 = MathUtil.clamp(sunX - outerHalf1, minRoad1, maxRoad1);
        const or1 = MathUtil.clamp(sunX + outerHalf1, minRoad1, maxRoad1);
        const ol2 = MathUtil.clamp(sunX - outerHalf2, minRoad2, maxRoad2);
        const or2 = MathUtil.clamp(sunX + outerHalf2, minRoad2, maxRoad2);

        if (or1 - ol1 > 1.2 && or2 - ol2 > 0.8) {
          const outerIdx = MathUtil.clamp(Math.round(7.5 * distFade), 0, 16);
          if (outerIdx > 0) {
            fillQuad(ctx, ol1, y1, or1, y1, or2, y2, ol2, y2, WET_SUN_GLARE_CACHE[outerIdx]);
          }

          // Тёплое золотистое ядро дорожки солнца (пропускается на Low для снижения овердроу)
          if (!isLowTier) {
            const innerHalf1 = w1 * 0.12;
            const innerHalf2 = w2 * 0.12;
            const il1 = MathUtil.clamp(sunX - innerHalf1, minRoad1, maxRoad1);
            const ir1 = MathUtil.clamp(sunX + innerHalf1, minRoad1, maxRoad1);
            const il2 = MathUtil.clamp(sunX - innerHalf2, minRoad2, maxRoad2);
            const ir2 = MathUtil.clamp(sunX + innerHalf2, minRoad2, maxRoad2);
            if (ir1 - il1 > 1.0 && ir2 - il2 > 0.6) {
              const innerIdx = MathUtil.clamp(Math.round(8.5 * distFade), 0, 16);
              if (innerIdx > 0) {
                fillQuad(ctx, il1, y1, ir1, y1, ir2, y2, il2, y2, WET_SUN_CORE_CACHE[innerIdx]);
              }
            }
          }
        }
      }
    }
  }

  // Пакетный LOD накатанной колеи (все 2..4 полосы за один draw call; отключается на Low)
  const grooveMaxDist = Math.min(95, detailMaxDist);
  if (profile.enableGrooves && distIndex < grooveMaxDist && sliceH >= 0.6) {
    const grooveFadeStart = grooveMaxDist * 0.63;
    const grooveFade = distIndex <= grooveFadeStart
      ? 1
      : (grooveMaxDist - distIndex) / Math.max(1, grooveMaxDist - grooveFadeStart);
    const maxGrooveIdx = isWet ? 22 : 16;
    const grooveAlphaIdx = Math.round(maxGrooveIdx * grooveFade);
    if (grooveAlphaIdx > 0) {
      const grooveCenters = state.gameMode === 'oncoming'
        ? GROOVES_ONCOMING
        : (isCircuit ? GROOVES_CIRCUIT : GROOVES_ONEWAY);
      const gw1 = w1 * 0.13;
      const gw2 = w2 * 0.13;
      ctx.fillStyle = GROOVE_COLOR_CACHE[grooveAlphaIdx];
      ctx.beginPath();
      for (let g = 0; g < grooveCenters.length; g++) {
        const gc = grooveCenters[g];
        traceQuad(
          ctx,
          x1 + w1 * gc - gw1, y1,
          x1 + w1 * gc + gw1, y1,
          x2 + w2 * gc + gw2, y2,
          x2 + w2 * gc - gw2, y2
        );
      }
      ctx.fill();
    }
  }

  // Чёткие сплошные краевые линии разметки (левая и правая в одном draw call)
  const segments = state.segments;
  const nextSeg = segments.length > 0 ? segments[(seg.index + 1) % segments.length] : null;
  const canExtendSolidUp = Boolean(
    distIndex < activeDrawDist - 1 &&
    nextSeg &&
    nextSeg.projectedFrame === state.frameCounter &&
    nextSeg.p2.screen.y < nextSeg.p1.screen.y &&
    !nextSeg.isStartFinish &&
    !nextSeg.isCheckpoint
  );

  const edgeMinW = isLowTier ? 14 : 8;
  if (w1 >= edgeMinW) {
    const edgeW1 = Math.max(0.65, w1 * 0.028);
    const edgeW2 = Math.max(0.55, w2 * 0.028);
    ctx.fillStyle = seg.color.edge;
    ctx.beginPath();
    traceRoadMarking(ctx, x1 - w1, y1, x1 - w1 + edgeW1, y1, x2 - w2 + edgeW2, y2, x2 - w2, y2, canExtendSolidUp);
    traceRoadMarking(ctx, x1 + w1 - edgeW1, y1, x1 + w1, y1, x2 + w2, y2, x2 + w2 - edgeW2, y2, canExtendSolidUp);
    ctx.fill();
  }

  const canExtendLaneUp = canExtendSolidUp && Boolean(nextSeg && nextSeg.color.lane);
  const laneMinW = isLowTier ? 22 : 14;

  if (state.gameMode === 'oncoming') {
    if (w1 >= (isLowTier ? 10 : 4)) {
      const divW1 = w1 * 0.017;
      const divW2 = w2 * 0.017;
      const divGap1 = w1 * 0.032;
      const divGap2 = w2 * 0.032;
      ctx.fillStyle = '#ffbe0b';
      ctx.beginPath();
      traceRoadMarking(ctx, x1 - divGap1 - divW1, y1, x1 - divGap1 + divW1, y1, x2 - divGap2 + divW2, y2, x2 - divGap2 - divW2, y2, canExtendSolidUp);
      traceRoadMarking(ctx, x1 + divGap1 - divW1, y1, x1 + divGap1 + divW1, y1, x2 + divGap2 + divW2, y2, x2 + divGap2 - divW2, y2, canExtendSolidUp);
      ctx.fill();
    }

    if (seg.color.lane && w1 >= laneMinW) {
      const lw1 = w1 * 0.018;
      const lw2 = w2 * 0.018;
      ctx.fillStyle = seg.color.lane;
      ctx.beginPath();
      for (let i = 0; i < LANES_ONCOMING.length; i++) {
        const laneNorm = LANES_ONCOMING[i];
        const lx1 = x1 + w1 * laneNorm;
        const lx2 = x2 + w2 * laneNorm;
        traceRoadMarking(ctx, lx1 - lw1, y1, lx1 + lw1, y1, lx2 + lw2, y2, lx2 - lw2, y2, canExtendLaneUp);
      }
      ctx.fill();
    }
  } else if (seg.color.lane && w1 >= laneMinW) {
    const lw1 = w1 * 0.020;
    const lw2 = w2 * 0.020;
    const lanesNorm = isCircuit ? LANES_CIRCUIT : LANES_ONEWAY;
    ctx.fillStyle = seg.color.lane;
    ctx.beginPath();
    for (let i = 0; i < lanesNorm.length; i++) {
      const laneNorm = lanesNorm[i];
      const lx1 = x1 + w1 * laneNorm;
      const lx2 = x2 + w2 * laneNorm;
      traceRoadMarking(ctx, lx1 - lw1, y1, lx1 + lw1, y1, lx2 + lw2, y2, lx2 - lw2, y2, canExtendLaneUp);
    }
    ctx.fill();
  }

  // Линия старта/финиша: вся шахматная сетка (24 клетки) рисуется ровно за 2 пакетных draw call
  if (seg.isStartFinish) {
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

  // Аккуратная двойная линия створа чекпоинта вместо глухой жёлтой заливки всего сегмента
  if (seg.isCheckpoint) {
    const tA0 = 0.08, tA1 = 0.34;
    const tB0 = 0.54, tB1 = 0.78;
    const xa0 = MathUtil.lerp(x1, x2, tA0), ya0 = MathUtil.lerp(y1, y2, tA0), wa0 = MathUtil.lerp(w1, w2, tA0);
    const xa1 = MathUtil.lerp(x1, x2, tA1), ya1 = MathUtil.lerp(y1, y2, tA1), wa1 = MathUtil.lerp(w1, w2, tA1);
    renderPolygon(ctx, xa0 - wa0 * 0.98, ya0, xa0 + wa0 * 0.98, ya0, xa1 + wa1 * 0.98, ya1, xa1 - wa1 * 0.98, ya1, '#ffbe0b');

    if (sliceH >= 2.2) {
      const xb0 = MathUtil.lerp(x1, x2, tB0), yb0 = MathUtil.lerp(y1, y2, tB0), wb0 = MathUtil.lerp(w1, w2, tB0);
      const xb1 = MathUtil.lerp(x1, x2, tB1), yb1 = MathUtil.lerp(y1, y2, tB1), wb1 = MathUtil.lerp(w1, w2, tB1);
      renderPolygon(ctx, xb0 - wb0 * 0.98, yb0, xb0 + wb0 * 0.98, yb0, xb1 + wb1 * 0.98, yb1, xb1 - wb1 * 0.98, yb1, '#00f0ff');
    }
  }

  // Следы шин: обе колеи каждой записи рисуются за один пакетный draw call
  const skidMinW = isLowTier ? 34 : 22;
  if (distIndex < detailMaxDist && w1 >= skidMinW && seg.skidMarks && seg.skidMarks.length > 0) {
    for (let i = 0; i < seg.skidMarks.length; i++) {
      const sm = seg.skidMarks[i];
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

  // Атмосферная дымка горизонта: динамически привязана к activeDrawDist, на шоссе оба полигона рисуются за 1 draw call
  const effectiveFog = computeEffectiveFog(distIndex, fogAlpha, activeDrawDist);
  if (effectiveFog > 0.01) {
    const fogColor = FOG_COLOR_CACHE[MathUtil.clamp(Math.round(effectiveFog * 100), 1, 100)];
    if (isCircuit) {
      if (sliceH > 0.05) {
        ctx.fillStyle = fogColor;
        ctx.fillRect(-48, y2, LOGICAL_WIDTH + 96, sliceH);
      }
    } else if (coastBounds) {
      const rightEdge = LOGICAL_WIDTH + 48;
      ctx.fillStyle = fogColor;
      ctx.beginPath();
      traceQuad(
        ctx,
        coastBounds.shoreX1, coastBounds.seaY1,
        coastBounds.wetX1, y1,
        coastBounds.wetX2, y2,
        coastBounds.shoreX2, coastBounds.seaY2
      );
      if (sliceH > 0.05 && Math.min(coastBounds.wetX1, coastBounds.wetX2) < rightEdge) {
        traceQuad(
          ctx,
          coastBounds.wetX1, y1,
          rightEdge, y1,
          rightEdge, y2,
          coastBounds.wetX2, y2
        );
      }
      ctx.fill();
    }
  }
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

      // Поперечные линии разметки: в городе на обоих тротуарах до линии фасадов, на шоссе — справа от асфальтовой обочины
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

      // Продольные перспективные линии по фиксированным отступам от оси дороги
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
 * Вычисляет нижнюю границу отсечения (clipY) для вертикального отражения на мокром асфальте:
 * позволяет блику естественно расти в перспективе до низа экрана, но аккуратно обрезает его по гребню ближнего холма.
 */
export function findRoadReflectionClipY(baseIdx, segOffsetN, sy, targetBottomY) {
  const segments = state.segments;
  const totalSegs = segments.length;
  const maxScreenY = Math.min(LOGICAL_HEIGHT + 24, targetBottomY);
  const frameId = state.frameCounter;
  const activeDepth = state.activeCameraDepth;

  let lowestVisibleY = sy;
  for (let k = segOffsetN - 1; k >= 0; k--) {
    const s = segments[(baseIdx + k) % totalSegs];
    if (s.projectedFrame !== frameId) continue;
    if (s.p1.camera.z <= activeDepth) {
      return maxScreenY;
    }

    const isFrontFacing = s.p2.screen.y < s.p1.screen.y && s.p2.screen.y < s.clip;
    if (!isFrontFacing) {
      return lowestVisibleY;
    }

    const visibleBottom = Math.min(s.p1.screen.y, s.clip);
    if (visibleBottom > lowestVisibleY) {
      lowestVisibleY = visibleBottom;
    }
    if (lowestVisibleY >= maxScreenY) {
      return maxScreenY;
    }
  }
  return maxScreenY;
}

/**
 * Сбор и пакетная отрисовка вертикальных световых шлейфов от уличных фонарей, арок и оптики машин
 * на мокром асфальте строго ПОД тенями и кузовами автомобилей.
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
  const tierDistMult = isLowTier ? 0.65 : (profile.tier === 'medium' ? 0.85 : 1.0);
  const maxSegs = Math.min(
    activeDrawDist,
    Math.max(18, Math.round(activeDrawDist * SYNTHWAVE_CONFIG.wetStreakMaxDistRatio * quality * tierDistMult))
  );
  const frameId = state.frameCounter;
  const isCircuit = state.gameMode === 'circuit';
  // Позиция шлейфа фонаря выровнена под реальный вылет плафона
  const lampEdgeOffset = isCircuit ? 1.11 : 1.06;
  const minCarW = isLowTier
    ? Math.max(24, SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14)
    : (SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14);
  const minLampRoadW = isLowTier ? 20 : 12;

  for (let n = 0; n < maxSegs; n++) {
    const seg = segments[(baseSegment.index + n) % totalSegs];
    if (seg.projectedFrame !== frameId) continue;

    // 1. Отражения уличных фонарей и арок на влажном асфальте с полноценным перспективным масштабированием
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
        const clipY = findRoadReflectionClipY(baseSegment.index, n, sy, sy + streakH);

        queueWetStreak(WET_STREAK_TYPE.CYAN, sx - w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(WET_STREAK_TYPE.CYAN, sx + w1 * lampEdgeOffset, sy, streakW, streakH, alpha, clipY);
      } else if (seg.lightSource >= 2 && w1 >= 10) {
        const isStart = seg.lightSource === 3;
        const streakType = isStart ? WET_STREAK_TYPE.AMBER : WET_STREAK_TYPE.PINK;
        const wFade = MathUtil.clamp((w1 - 10) / 20, 0, 1);
        const streakW = Math.max(5, w1 * 0.24);
        const streakH = Math.max(16, w1 * 0.72);
        const alpha = 0.36 * distFade * wFade;
        const clipY = findRoadReflectionClipY(baseSegment.index, n, sy, sy + streakH);

        queueWetStreak(streakType, sx - w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        queueWetStreak(streakType, sx + w1 * 0.72, sy, streakW, streakH, alpha, clipY);
        if (!isLowTier) {
          queueWetStreak(streakType, sx, sy, streakW * 1.4, streakH * 0.85, alpha * 0.52, clipY);
        }
      }
    }

    // 2. Отражения оптики трафика и соперников на мокром асфальте по точной координате car.z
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
              const clipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + streakH);
              const streakType = isHighBeam ? WET_STREAK_TYPE.WHITE : WET_STREAK_TYPE.CYAN;

              queueWetStreak(streakType, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
              queueWetStreak(streakType, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
            }
          } else {
            const isBraking = Boolean(car.braking || car.speed < 25 || car.damagedByPlayer);
            const streakH = Math.max(10, carScreenW * (isBraking ? 1.15 : 0.72));
            const alpha = (isBraking ? 0.36 : 0.17) * distFade * wFade;
            const clipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + streakH);

            queueWetStreak(WET_STREAK_TYPE.RED, carCx - lampSpan, carY, streakW, streakH, alpha, clipY);
            queueWetStreak(WET_STREAK_TYPE.RED, carCx + lampSpan, carY, streakW, streakH, alpha, clipY);
          }

          // Янтарные отражения поворотников при перестроении и аварийной сигнализации у повреждённых машин трафика
          if (!car.isRival && !isLowTier) {
            const hazardOn = car.damagedByPlayer && (Math.floor(state.animClockMs / 260) % 2 === 0);
            const signalOn = !car.damagedByPlayer && car.turnSignal !== 0 && (Math.floor((car.signalElapsed || 0) / 0.18) % 2 === 0);
            if (hazardOn || signalOn) {
              const amberH = Math.max(9, carScreenW * 0.85);
              const amberW = Math.max(2.8, carScreenW * 0.22);
              const amberAlpha = 0.34 * distFade * wFade;
              const amberClipY = findRoadReflectionClipY(baseSegment.index, reflSegOffset, carY, carY + amberH);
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
 * Статическая функция отрисовки одного полигона луча фары (0 замыканий на кадр)
 */
function drawHeadlightBeamPoly(
  ctx,
  grad,
  sliceCount,
  logicalWidth,
  bumperRelCamX,
  yawSlope,
  sideSign,
  lampLateralWorld,
  lampStartHalfW,
  startWidthMult,
  spreadMult,
  alphaScale
) {
  const halfW = logicalWidth * 0.5;
  for (let i = 0; i < sliceCount; i++) {
    const dZ = _hlSliceDz[i];
    const scale = _hlSliceScale[i];
    const rayCenterRelCamX = bumperRelCamX + dZ * yawSlope + sideSign * lampLateralWorld;
    const halfWWorld = lampStartHalfW * startWidthMult + dZ * 0.082 * spreadMult;

    _hlLeftX[i] = halfW + scale * (rayCenterRelCamX - halfWWorld) * PROJ_HALF_WIDTH;
    _hlRightX[i] = halfW + scale * (rayCenterRelCamX + halfWWorld) * PROJ_HALF_WIDTH;
  }

  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alphaScale;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(_hlLeftX[0], _hlSliceY[0]);
  for (let i = 1; i < sliceCount; i++) {
    ctx.lineTo(_hlLeftX[i], _hlSliceY[i]);
  }
  for (let i = sliceCount - 1; i >= 0; i--) {
    ctx.lineTo(_hlRightX[i], _hlSliceY[i]);
  }
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = prevAlpha;
}

/**
 * Возвращает кэшированный базовый вертикальный градиент фар (обновляется только при сдвиге > 2px)
 */
function getSharedHeadlightGradient(ctx, nearY, farY) {
  const nearKey = Math.round(nearY * 0.5);
  const farKey = Math.round(farY * 0.5);
  if (!cachedHeadlightGrad || nearKey !== cachedHeadlightNearKey || farKey !== cachedHeadlightFarKey) {
    const grad = ctx.createLinearGradient(0, nearY, 0, farY);
    grad.addColorStop(0.0, 'rgba(210, 248, 255, 0.25)');
    grad.addColorStop(0.32, 'rgba(175, 240, 255, 0.125)');
    grad.addColorStop(0.72, 'rgba(140, 225, 255, 0.036)');
    grad.addColorStop(1.0, 'rgba(140, 225, 255, 0.0)');
    cachedHeadlightGrad = grad;
    cachedHeadlightNearKey = nearKey;
    cachedHeadlightFarKey = farKey;
  }
  return cachedHeadlightGrad;
}

/**
 * Отрисовка световых конусов фар автомобиля игрока на дорожном полотне
 * с адаптивным числом шагов и слоёв под текущий профиль производительности.
 */
export function renderRoadHeadlights(ctx) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const isTotalWreck = state.gameMode !== 'circuit' && state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  if (isTotalWreck || (state.gameState !== STATE.PLAYING && state.gameState !== STATE.TITLE)) return;

  const hasDamageSystem = state.gameMode !== 'circuit';
  const flickerPhase = Math.floor(state.animClockMs / 95);
  const rightBroken = hasDamageSystem && (state.frontDamage >= 3 || state.rightDamage >= 3 || state.visualDamage >= 4);
  const leftBroken = hasDamageSystem && state.leftDamage >= 3;
  const leftFlicker = !leftBroken && hasDamageSystem && (state.frontDamage >= 2 || state.leftDamage >= 2 || state.visualDamage >= 4) && (flickerPhase % 4 === 0);
  const rightFlicker = !rightBroken && hasDamageSystem && (state.frontDamage >= 1 || state.rightDamage >= 2) && (flickerPhase % 5 === 2);
  if ((leftBroken || leftFlicker) && (rightBroken || rightFlicker)) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const beamSteps = isLowTier ? 8 : (profile.tier === 'medium' ? 14 : HEADLIGHT_STEPS);

  const halfLen = PLAYER_LEN_Z * 0.5;
  const frontBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z + halfLen;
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

  const frontWorldX = state.playerX * ROAD_WIDTH + halfLen * yawSlope;
  const frontCenterScreenX = frontSample.roadCenterX + frontSample.scale * frontWorldX * PROJ_HALF_WIDTH;
  const bumperRelCamX = (frontCenterScreenX - LOGICAL_WIDTH * 0.5) / (frontSample.scale * PROJ_HALF_WIDTH);

  let sliceCount = 0;
  let minYSoFar = Infinity;

  for (let i = 0; i <= beamSteps; i++) {
    const dZ = (i / beamSteps) * HEADLIGHT_BEAM_DIST_Z;
    const camZ = frontBumperCamZ + dZ;
    const s = i === 0 ? frontSample : sampleRoadAtZ(state.position + camZ, _hlStepSample);
    if (!s || s.scale <= 0) break;
    // Прерываем луч за гребнем холма, чтобы свет фар не просвечивал сквозь рельеф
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
  const lampLateralWorld = carHalfWWorld * 0.68;
  const lampStartHalfW = carHalfWWorld * 0.17;
  const isSoftLight = state.settings.lightStyle === 'soft';
  const beamGrad = getSharedHeadlightGradient(ctx, nearY, farY);
  const wetBoost = isWetRoadActive() ? 1.15 : 1.0;

  // На профиле Low избегаем режима наложения 'screen' для крупных конусов фар ради экономии fill-rate
  const prevComp = ctx.globalCompositeOperation;
  const useScreenComp = !isLowTier;
  if (useScreenComp && prevComp !== 'screen') {
    ctx.globalCompositeOperation = 'screen';
  }

  const softLayers = profile.enableSoftShadows ? SOFT_HEADLIGHT_LAYERS_HIGH : SOFT_HEADLIGHT_LAYERS_FAST;

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const sideSign = sideIdx === 0 ? -1 : 1;
    if (sideSign < 0 && (leftBroken || leftFlicker)) continue;
    if (sideSign > 0 && (rightBroken || rightFlicker)) continue;

    if (isSoftLight && !isLowTier) {
      for (let l = 0; l < softLayers.length; l++) {
        const layer = softLayers[l];
        drawHeadlightBeamPoly(
          ctx,
          beamGrad,
          sliceCount,
          LOGICAL_WIDTH,
          bumperRelCamX,
          yawSlope,
          sideSign,
          lampLateralWorld,
          lampStartHalfW,
          layer.startMult,
          layer.spreadMult,
          layer.alpha * wetBoost
        );
      }

      const scale0 = _hlSliceScale[0];
      const poolX = (LOGICAL_WIDTH * 0.5) + scale0 * (bumperRelCamX + sideSign * lampLateralWorld) * PROJ_HALF_WIDTH;
      const poolR = Math.max(12, scale0 * carHalfWWorld * 1.05 * PROJ_HALF_WIDTH);
      const poolSprite = getLightHaloSprite(HALO_STOPS.headlightPool);
      if (poolSprite) {
        ctx.drawImage(poolSprite, poolX - poolR, (_hlSliceY[0] - poolR * 0.18) - poolR * 0.42, poolR * 2, poolR * 0.84);
      }
    } else {
      drawHeadlightBeamPoly(
        ctx,
        beamGrad,
        sliceCount,
        LOGICAL_WIDTH,
        bumperRelCamX,
        yawSlope,
        sideSign,
        lampLateralWorld,
        lampStartHalfW,
        1.0,
        1.0,
        wetBoost
      );
    }
  }

  if (useScreenComp && prevComp !== 'screen') {
    ctx.globalCompositeOperation = prevComp;
  }
}