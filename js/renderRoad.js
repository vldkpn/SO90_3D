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
  queueWetStreak,
  flushWetStreaks,
  sampleRoadAtZ,
  traceQuad,
  renderPolygon
} from './renderCore.js';
import { OCEAN_SHORE_NORM, getTrackSeaLevelY } from './renderBackdrop.js';

export const MAX_ROAD_BATCH_SEGS = 10;

const SHOULDER_OUTER_NORM = OFF_ROAD_THRESHOLD_X;
const BEACH_START_NORM = 1.38;
const BEACH_WET_NORM = 2.45;
const BEACH_DRY_DARK = '#4b3242';
const BEACH_DRY_LIGHT = '#503646';
const FOG_TARGET_HEX = '#1a0934';
const FOG_LUT_STEPS = 24;

const GROOVES_ONCOMING = Object.freeze([-0.66, -0.23, 0.23, 0.66]);
const GROOVES_CIRCUIT = Object.freeze([-0.45, 0.45]);
const GROOVES_ONEWAY = Object.freeze([-0.64, 0, 0.64]);
const LANES_ONCOMING = Object.freeze([-0.45, 0.45]);
const LANES_CIRCUIT = Object.freeze([0]);
const LANES_ONEWAY = Object.freeze([-0.33, 0.33]);
const WHEEL_SIDES = Object.freeze([-WHEEL_TRACK_OFFSET, WHEEL_TRACK_OFFSET]);
const GRID_LONG_OFFSETS = Object.freeze([1.62, 2.48, 3.75, 5.4]);
const GRID_CITY_OFFSETS = Object.freeze([1.56, 2.15]);

const GRID_CIRCUIT_WET_COLORS = Object.freeze(['rgba(0, 240, 255, 0.164)', 'rgba(0, 240, 255, 0.101)', 'rgba(0, 240, 255, 0.047)']);
const GRID_CIRCUIT_DRY_COLORS = Object.freeze(['rgba(0, 240, 255, 0.128)', 'rgba(0, 240, 255, 0.079)', 'rgba(0, 240, 255, 0.036)']);
const GRID_HIGHWAY_WET_COLORS = Object.freeze(['rgba(255, 42, 133, 0.210)', 'rgba(255, 42, 133, 0.130)', 'rgba(255, 42, 133, 0.060)']);
const GRID_HIGHWAY_DRY_COLORS = Object.freeze(['rgba(255, 42, 133, 0.164)', 'rgba(255, 42, 133, 0.101)', 'rgba(255, 42, 133, 0.047)']);

const CHECKPOINT_STRIPES = Object.freeze([
  Object.freeze([0.08, 0.34, '#ffbe0b', 0.0]),
  Object.freeze([0.54, 0.78, '#00f0ff', 2.2])
]);

function buildHexLerpLut(hexA, hexB, steps) {
  const nA = parseInt(hexA.slice(1), 16);
  const nB = parseInt(hexB.slice(1), 16);
  return Object.freeze(Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const r = Math.round(MathUtil.lerp((nA >> 16) & 255, (nB >> 16) & 255, t));
    const g = Math.round(MathUtil.lerp((nA >> 8) & 255, (nB >> 8) & 255, t));
    const b = Math.round(MathUtil.lerp(nA & 255, nB & 255, t));
    return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
  }));
}

const COAST_BLEND_STEPS = 16;
const COAST_UPPER_DARK_LUT = buildHexLerpLut('#2a1932', '#2b1838', COAST_BLEND_STEPS);
const COAST_UPPER_LIGHT_LUT = buildHexLerpLut('#2e1c36', '#301b3d', COAST_BLEND_STEPS);
const COAST_LOWER_DARK_LUT = buildHexLerpLut('#2a1932', '#190d2a', COAST_BLEND_STEPS);
const COAST_LOWER_LIGHT_LUT = buildHexLerpLut('#2e1c36', '#1c0f2f', COAST_BLEND_STEPS);

// Предрасчитанные цветовые LUT-таблицы следов шин (шаг 5%), колей, бликов воды и пены прибоя
const SKID_ALPHA_STEPS = 20;
const SKID_COLOR_CACHE = Object.freeze(Array.from({ length: SKID_ALPHA_STEPS + 1 }, (_, i) => `rgba(5, 3, 12, ${(i / SKID_ALPHA_STEPS).toFixed(2)})`));
const GROOVE_COLOR_CACHE = Object.freeze(Array.from({ length: 29 }, (_, i) => `rgba(6, 3, 16, ${(i / 100).toFixed(2)})`));
const WET_SUN_GLARE_CACHE = Object.freeze(Array.from({ length: 17 }, (_, i) => `rgba(255, 108, 146, ${(i / 215).toFixed(3)})`));
const WET_SUN_CORE_CACHE = Object.freeze(Array.from({ length: 17 }, (_, i) => `rgba(255, 212, 134, ${(i / 225).toFixed(3)})`));
const WET_SKY_SHEEN_CACHE = Object.freeze(Array.from({ length: 17 }, (_, i) => `rgba(225, 76, 175, ${(i / 110).toFixed(3)})`));
const WET_NIGHT_SHEEN_CACHE = Object.freeze(Array.from({ length: 17 }, (_, i) => `rgba(38, 124, 198, ${(i / 145).toFixed(3)})`));
const OCEAN_FOAM_LUT = Object.freeze(Array.from({ length: 16 }, (_, i) => `rgba(176, 248, 255, ${(i * 0.044).toFixed(3)})`));

const HARD_HEADLIGHT_LAYER = Object.freeze([Object.freeze({ widthScale: 1.00, lengthScale: 1.00, alpha: 0.92 })]);
const SOFT_HEADLIGHT_LAYERS_HIGH = Object.freeze([
  Object.freeze({ widthScale: 1.18, lengthScale: 1.00, alpha: 0.30 }),
  Object.freeze({ widthScale: 0.92, lengthScale: 0.92, alpha: 0.36 }),
  Object.freeze({ widthScale: 0.64, lengthScale: 0.78, alpha: 0.38 })
]);
const SOFT_HEADLIGHT_LAYERS_FAST = Object.freeze([
  Object.freeze({ widthScale: 1.12, lengthScale: 1.00, alpha: 0.46 }),
  Object.freeze({ widthScale: 0.72, lengthScale: 0.84, alpha: 0.52 })
]);

// Кэш предсмешанных с дымкой горизонта непрозрачных цветов (полностью устраняет альфа-овердроу тумана)
const _fogPaletteCache = new Map();

function foggedColor(hex, fogStep) {
  if (fogStep <= 0) return hex;
  let table = _fogPaletteCache.get(hex);
  if (!table) {
    table = new Array(FOG_LUT_STEPS + 1);
    table[0] = hex;
    for (let i = 1; i <= FOG_LUT_STEPS; i++) {
      table[i] = MathUtil.blendHex(hex, FOG_TARGET_HEX, (i / FOG_LUT_STEPS) * 0.86);
    }
    _fogPaletteCache.set(hex, table);
  }
  return table[fogStep];
}

let cachedHeadlightGrad = null;
let cachedHeadlightNearKey = NaN;
let cachedHeadlightFarKey = NaN;

// Scratch-буферы света фар, отражений и криволинейных дорожных батчей (0 аллокаций в кадре)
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
const _reflCrestLimitY = new Float32Array(DRAW_DISTANCE + 4);

const BATCH_VERTS_CAP = MAX_ROAD_BATCH_SEGS + 2;
const _rbX = new Float64Array(BATCH_VERTS_CAP);
const _rbY = new Float64Array(BATCH_VERTS_CAP);
const _rbW = new Float64Array(BATCH_VERTS_CAP);
const _rbSeaY = new Float64Array(BATCH_VERTS_CAP);
const _rbWetX = new Float64Array(BATCH_VERTS_CAP);
const _rbShoreX = new Float64Array(BATCH_VERTS_CAP);
const _rbMidX = new Float64Array(BATCH_VERTS_CAP);
const _rbMidY = new Float64Array(BATCH_VERTS_CAP);
const _rbLeftX = new Float64Array(BATCH_VERTS_CAP);
const _rbRightX = new Float64Array(BATCH_VERTS_CAP);

function tracePolygon(ctx, x1, y1, x2, y2, x3, y3, x4, y4) {
  ctx.moveTo(x1, y1 + 0.55);
  ctx.lineTo(x2, y2 + 0.55);
  ctx.lineTo(x3, y3);
  ctx.lineTo(x4, y4);
  ctx.closePath();
}

// Трассирует многосегментную ленту по (_rbLeftX, _rbRightX, _rbY) с нижним нахлёстом padPx
function traceBatchVerts(ctx, count, padPx = 0, extendTop = false) {
  const padNear = padPx > 0 && _rbY[0] >= _rbY[count];
  const y0 = padNear ? _rbY[0] + padPx : _rbY[0];
  let topR = _rbRightX[count];
  let topL = _rbLeftX[count];
  let topY = (padPx > 0 && !padNear) ? _rbY[count] + padPx : _rbY[count];

  if (extendTop) {
    const dy = _rbY[count - 1] - topY;
    if (dy > 0.1) {
      const extFrac = Math.min(1.5, 1.0 / Math.max(0.5, dy));
      const candR = topR + (topR - _rbRightX[count - 1]) * extFrac;
      const candL = topL + (topL - _rbLeftX[count - 1]) * extFrac;
      topY -= 1.0;
      if (candR - candL >= 0.4) { topR = candR; topL = candL; }
    }
  }

  ctx.moveTo(_rbLeftX[0], y0);
  ctx.lineTo(_rbRightX[0], y0);
  for (let i = 1; i < count; i++) ctx.lineTo(_rbRightX[i], _rbY[i]);
  ctx.lineTo(topR, topY);
  ctx.lineTo(topL, topY);
  for (let i = count - 1; i >= 1; i--) ctx.lineTo(_rbLeftX[i], _rbY[i]);
  ctx.closePath();
}

function traceNormRibbon(ctx, count, normL, normR, padL = 0, padR = 0, padPx = 0, extendTop = false) {
  for (let i = 0; i <= count; i++) {
    const x = _rbX[i], w = _rbW[i];
    _rbLeftX[i] = x + w * normL + padL;
    _rbRightX[i] = x + w * normR + padR;
  }
  traceBatchVerts(ctx, count, padPx, extendTop);
}

function fillNormRibbon(ctx, count, normL, normR, padR, padPx, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceNormRibbon(ctx, count, normL, normR, 0, padR, padPx, false);
  ctx.fill();
}

// Заливает внешние боковые полосы (тротуары, прифасадные лоты или правую обочину) до краёв экрана
function fillOuterBands(ctx, count, innerNorm, innerPadPx, rightEdge, includeLeft, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  let hasAny = false;
  if (includeLeft) {
    let visL = false;
    for (let i = 0; i <= count; i++) {
      const edge = _rbX[i] - _rbW[i] * innerNorm + innerPadPx;
      if (edge > -48) visL = true;
      _rbLeftX[i] = -48;
      _rbRightX[i] = Math.max(-48, Math.min(rightEdge, edge));
    }
    if (visL) { traceBatchVerts(ctx, count, 0.55, false); hasAny = true; }
  }
  let visR = false;
  for (let i = 0; i <= count; i++) {
    const edge = _rbX[i] + _rbW[i] * innerNorm - innerPadPx;
    if (edge < rightEdge) visR = true;
    _rbLeftX[i] = Math.max(-48, Math.min(rightEdge, edge));
    _rbRightX[i] = rightEdge;
  }
  if (visR) { traceBatchVerts(ctx, count, 0.55, false); hasAny = true; }
  if (hasAny) ctx.fill();
}

function fillSlopedRibbon(ctx, count, leftXArr, leftYArr, rightXArr, rightYArr, rightPadPx, padPx, color) {
  const padNear = padPx > 0 && (leftYArr[0] + rightYArr[0]) >= (leftYArr[count] + rightYArr[count]);
  const nearPad = padNear ? padPx : 0;
  const farPad = (padPx > 0 && !padNear) ? padPx : 0;

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(leftXArr[0], leftYArr[0] + nearPad);
  ctx.lineTo(rightXArr[0] + rightPadPx, rightYArr[0] + nearPad);
  for (let i = 1; i < count; i++) ctx.lineTo(rightXArr[i] + rightPadPx, rightYArr[i]);
  ctx.lineTo(rightXArr[count] + rightPadPx, rightYArr[count] + farPad);
  ctx.lineTo(leftXArr[count], leftYArr[count] + farPad);
  for (let i = count - 1; i >= 1; i--) ctx.lineTo(leftXArr[i], leftYArr[i]);
  ctx.closePath();
  ctx.fill();
}

function computeFogStep(distIndex, fogAlpha, activeDrawDist) {
  const farFogStart = activeDrawDist * 0.68;
  const farBoost = distIndex > farFogStart
    ? Math.pow(MathUtil.clamp((distIndex - farFogStart) / Math.max(1, activeDrawDist - farFogStart), 0, 1), 1.6) * 0.78
    : 0;
  const eff = Math.min(0.86, Math.max(fogAlpha, farBoost));
  return eff <= 0.01 ? 0 : MathUtil.clamp(Math.round((eff / 0.86) * FOG_LUT_STEPS), 1, FOG_LUT_STEPS);
}

// Пакетно группирует следы торможения с одинаковым квантованным цветом в общий beginPath() + fill()
function renderSpanSkidMarks(ctx, nearSeg, segments, baseIdx, nearN, count, detailMaxDist, skidMinW) {
  const totalSegs = segments.length;
  let openColor = null;

  for (let k = count - 1; k >= 0; k--) {
    const segN = nearN + k;
    if (segN >= detailMaxDist || _rbW[k] < skidMinW) continue;
    const seg = count === 1 ? nearSeg : segments[(baseIdx + segN) % totalSegs];
    const marks = seg.skidMarks;
    if (!marks || marks.length === 0) continue;

    const x1 = _rbX[k], y1 = _rbY[k], w1 = _rbW[k];
    const x2 = _rbX[k + 1], y2 = _rbY[k + 1], w2 = _rbW[k + 1];

    for (let i = 0; i < marks.length; i++) {
      const sm = marks[i];
      const color = sm.color || SKID_COLOR_CACHE[MathUtil.clamp(Math.round(sm.alpha * SKID_ALPHA_STEPS), 1, SKID_ALPHA_STEPS)];
      if (color !== openColor) {
        if (openColor !== null) ctx.fill();
        ctx.fillStyle = color;
        ctx.beginPath();
        openColor = color;
      }
      const sx1 = MathUtil.lerp(x1, x2, sm.t1), sy1 = MathUtil.lerp(y1, y2, sm.t1), sw1 = MathUtil.lerp(w1, w2, sm.t1);
      const sx2 = MathUtil.lerp(x1, x2, sm.t2), sy2 = MathUtil.lerp(y1, y2, sm.t2), sw2 = MathUtil.lerp(w1, w2, sm.t2);
      const hw1 = sw1 * WHEEL_SKID_HALF_W, hw2 = sw2 * WHEEL_SKID_HALF_W;
      for (let w = 0; w < 2; w++) {
        const cx1 = sx1 + sw1 * (sm.x1 + WHEEL_SIDES[w]);
        const cx2 = sx2 + sw2 * (sm.x2 + WHEEL_SIDES[w]);
        traceQuad(ctx, cx1 - hw1, sy1, cx1 + hw1, sy1, cx2 + hw2, sy2, cx2 - hw2, sy2);
      }
    }
  }
  if (openColor !== null) ctx.fill();
}

// Левый прибрежный склон, пена прибоя и пляж с предсмешиванием дымки горизонта
function renderCoastalLeftRibbon(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, midDist, profile, activeDrawDist, fogStep) {
  const totalSegs = segments ? segments.length : 0;
  const isDark = Boolean(nearSeg.color.isDark);
  const isLowTier = profile.tier === 'low';
  const wNear = _rbW[0];

  const seaLevelY = getTrackSeaLevelY();
  const seaCamY = seaLevelY - (nearSeg.p1.world.y - nearSeg.p1.camera.y);
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  const halfH = LOGICAL_HEIGHT * 0.5;

  let maxWetX = -Infinity, maxBeachX = -Infinity, maxShLeftX = -Infinity, maxShoreX = -Infinity;

  for (let i = 0; i <= count; i++) {
    const p = i === 0 ? nearSeg.p1 : (i === count ? farSeg.p2 : segments[(baseIdx + nearN + i - 1) % totalSegs].p2);
    const x = _rbX[i], y = _rbY[i], w = _rbW[i];
    const seaY = MathUtil.clamp(Math.max(y, horizonY - p.screen.scale * seaCamY * halfH), -16000, 16000);
    const slopeOut = Math.min(2.1, Math.max(0, Math.max(0, p.world.y - seaLevelY) - 180) * 0.00055);
    const wetX = x - w * BEACH_WET_NORM;
    const shoreX = x - w * (OCEAN_SHORE_NORM + slopeOut);
    const beachX = x - w * BEACH_START_NORM;
    const shLeftX = x - w * SHOULDER_OUTER_NORM;

    _rbSeaY[i] = seaY;
    _rbWetX[i] = wetX;
    _rbShoreX[i] = shoreX;

    if (wetX > maxWetX) maxWetX = wetX;
    if (shoreX > maxShoreX) maxShoreX = shoreX;
    if (beachX > maxBeachX) maxBeachX = beachX;
    if (shLeftX > maxShLeftX) maxShLeftX = shLeftX;
  }

  if (maxWetX > -48) {
    const avgElev = (Math.max(0, nearSeg.p1.world.y - seaLevelY) + Math.max(0, farSeg.p2.world.y - seaLevelY)) * 0.5;
    const cliffBlend = MathUtil.clamp((avgElev - 180) / 300, 0, 1);
    const lutIdx = Math.round(cliffBlend * COAST_BLEND_STEPS);
    const upperCol = foggedColor(isDark ? COAST_UPPER_DARK_LUT[lutIdx] : COAST_UPPER_LIGHT_LUT[lutIdx], fogStep);
    const lowerCol = foggedColor(isDark ? COAST_LOWER_DARK_LUT[lutIdx] : COAST_LOWER_LIGHT_LUT[lutIdx], fogStep);

    if (!isLowTier && wNear >= 14 && cliffBlend > 0.06 && (_rbSeaY[0] > _rbY[0] + 1.0 || _rbSeaY[count] > _rbY[count] + 1.0)) {
      for (let i = 0; i <= count; i++) {
        _rbMidX[i] = MathUtil.lerp(_rbWetX[i], _rbShoreX[i], 0.62);
        _rbMidY[i] = MathUtil.lerp(_rbY[i], _rbSeaY[i], 0.62);
      }
      fillSlopedRibbon(ctx, count, _rbShoreX, _rbSeaY, _rbMidX, _rbMidY, 0.8, 0.6, lowerCol);
      fillSlopedRibbon(ctx, count, _rbMidX, _rbMidY, _rbWetX, _rbY, 1.0, 0.6, upperCol);
    } else {
      fillSlopedRibbon(ctx, count, _rbShoreX, _rbSeaY, _rbWetX, _rbY, 1.0, 0.6, cliffBlend > 0.35 ? lowerCol : upperCol);
    }

    const foamMaxDist = Math.min(150, Math.round(activeDrawDist * 0.55));
    if (profile.enableCoastalFoam && maxShoreX > -48 && nearN < foamMaxDist && wNear >= 5) {
      const waveTime = state.animClockMs * 0.0022;
      const swayFade = MathUtil.clamp(1 - midDist / Math.max(1, foamMaxDist), 0, 1);
      const foamFadeStart = foamMaxDist * 0.64;
      const foamFade = midDist > foamFadeStart
        ? MathUtil.clamp((foamMaxDist - midDist) / Math.max(1, foamMaxDist - foamFadeStart), 0, 1)
        : 1.0;

      for (let i = 0; i <= count; i++) {
        const fw = Math.max(i === 0 ? 1.2 : 0.8, _rbW[i] * (0.08 + 0.036 * Math.sin((nearSeg.index + i) * 0.55 - waveTime * 2.4) * swayFade));
        _rbLeftX[i] = _rbShoreX[i] - fw;
        _rbRightX[i] = _rbShoreX[i] + fw * 0.25;
      }
      fillSlopedRibbon(ctx, count, _rbLeftX, _rbSeaY, _rbRightX, _rbSeaY, 0, 0, OCEAN_FOAM_LUT[MathUtil.clamp(Math.round((isDark ? 9 : 12) * foamFade), 1, 15)]);
    }
  }

  const dryBeachCol = foggedColor(isDark ? BEACH_DRY_DARK : BEACH_DRY_LIGHT, fogStep);
  if (isLowTier && wNear < 18) {
    if (maxShLeftX + 1 > -48) fillNormRibbon(ctx, count, -BEACH_WET_NORM, -SHOULDER_OUTER_NORM, 1.0, 0.6, dryBeachCol);
  } else {
    if (maxBeachX > -48) fillNormRibbon(ctx, count, -BEACH_WET_NORM, -BEACH_START_NORM, 1.0, 0.6, dryBeachCol);
    if (maxShLeftX + 1 > -48) fillNormRibbon(ctx, count, -BEACH_START_NORM, -SHOULDER_OUTER_NORM, 1.0, 0.6, foggedColor(nearSeg.color.grass, fogStep));
  }
}

export function renderCoastalBackface(ctx, seg, distIndex = 0, fogAlpha = 0) {
  if (state.gameMode === 'circuit' || seg.p1.screen.w < 1.0 || seg.p2.screen.w < 0.4) return;
  _rbX[0] = seg.p1.screen.x; _rbY[0] = seg.p1.screen.y; _rbW[0] = seg.p1.screen.w;
  _rbX[1] = seg.p2.screen.x; _rbY[1] = seg.p2.screen.y; _rbW[1] = seg.p2.screen.w;
  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  renderCoastalLeftRibbon(ctx, seg, seg, null, 0, distIndex, 1, distIndex, profile, activeDrawDist, computeFogStep(distIndex, fogAlpha, activeDrawDist));
}

function fillSunGlareRibbon(ctx, count, sunX, halfFrac, minSpanNear, minSpanFar, color) {
  for (let i = 0; i <= count; i++) {
    const x = _rbX[i], w = _rbW[i];
    const minR = x - w * 0.94, maxR = x + w * 0.94, half = w * halfFrac;
    _rbLeftX[i] = MathUtil.clamp(sunX - half, minR, maxR);
    _rbRightX[i] = MathUtil.clamp(sunX + half, minR, maxR);
  }
  if (_rbRightX[0] - _rbLeftX[0] <= minSpanNear || _rbRightX[count] - _rbLeftX[count] <= minSpanFar) return false;
  ctx.fillStyle = color;
  ctx.beginPath();
  traceBatchVerts(ctx, count, 0, false);
  ctx.fill();
  return true;
}

// Единое ядро отрисовки дорожного полотна (одиночные сегменты и многосегментные батчи)
function renderRoadRibbonCore(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, rawFog) {
  const totalSegs = segments.length;
  const farN = nearN + count - 1;
  const palette = nearSeg.color;
  const isDark = Boolean(palette.isDark);
  const profile = getActiveRenderProfile();
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const detailMaxDist = profile.roadDetailMaxDist || 120;
  const isLowTier = profile.tier === 'low';
  const isWet = isWetRoadActive();
  const isCircuit = state.gameMode === 'circuit';

  _rbX[0] = nearSeg.p1.screen.x; _rbY[0] = nearSeg.p1.screen.y; _rbW[0] = nearSeg.p1.screen.w;
  if (count === 1) {
    _rbX[1] = farSeg.p2.screen.x; _rbY[1] = farSeg.p2.screen.y; _rbW[1] = farSeg.p2.screen.w;
  } else {
    for (let i = 1; i <= count; i++) {
      const s = segments[(baseIdx + nearN + i - 1) % totalSegs];
      _rbX[i] = s.p2.screen.x; _rbY[i] = s.p2.screen.y; _rbW[i] = s.p2.screen.w;
    }
  }

  const wNear = _rbW[0];
  const totalSliceH = _rbY[0] - _rbY[count];
  const avgSliceH = totalSliceH / count;
  const midDist = (nearN + farN) * 0.5;
  const rightScreenEdge = state.logicalWidth + 48;
  const fogStep = computeFogStep(midDist, rawFog, activeDrawDist);

  // 1. Окружение за пределами асфальтовой обочины
  if (isCircuit) {
    fillOuterBands(ctx, count, SHOULDER_OUTER_NORM, 1, rightScreenEdge, true, foggedColor(palette.grass, fogStep));
    if (wNear >= (isLowTier ? 14 : 6)) {
      fillOuterBands(ctx, count, 2.18, 0, rightScreenEdge, true, foggedColor(isDark ? '#0d071c' : '#120a26', fogStep));
    }
  } else {
    renderCoastalLeftRibbon(ctx, nearSeg, farSeg, segments, baseIdx, nearN, count, midDist, profile, activeDrawDist, fogStep);
    fillOuterBands(ctx, count, SHOULDER_OUTER_NORM, 1, rightScreenEdge, false, foggedColor(palette.grass, fogStep));
  }

  // 2. Асфальтовая обочина и проезжая часть
  const roadFill = foggedColor(isWet ? (palette.wetRoad || palette.road) : palette.road, fogStep);
  if (wNear < (isLowTier ? 38 : 10)) {
    fillNormRibbon(ctx, count, -SHOULDER_OUTER_NORM, SHOULDER_OUTER_NORM, 0, 0.55, roadFill);
  } else {
    const rawShoulder = isWet
      ? (palette.wetShoulder || (isDark ? '#0c0e1d' : '#111428'))
      : (palette.shoulder || (isDark ? '#111324' : '#16192e'));
    ctx.fillStyle = foggedColor(rawShoulder, fogStep);
    ctx.beginPath();
    traceNormRibbon(ctx, count, -SHOULDER_OUTER_NORM, -1.0, 0, 0.6, 0.55, false);
    traceNormRibbon(ctx, count, 1.0, SHOULDER_OUTER_NORM, -0.6, 0, 0.55, false);
    ctx.fill();
    fillNormRibbon(ctx, count, -1.0, 1.0, 0, 0.55, roadFill);
  }

  // 3. Глянец неба и солнечная дорожка на мокром асфальте
  if (isWet && avgSliceH >= (isLowTier ? 1.15 : 0.45)) {
    const sStart = Math.round(activeDrawDist * 0.12);
    const sPeak = Math.round(activeDrawDist * 0.29);
    const sEnd = Math.round(activeDrawDist * 0.58);
    if (midDist >= sStart && midDist < sEnd) {
      const sheenT = midDist < sPeak
        ? (midDist - sStart) / Math.max(1, sPeak - sStart)
        : MathUtil.clamp((sEnd - midDist) / Math.max(1, sEnd - sPeak), 0, 1);
      const sheenIdx = MathUtil.clamp(Math.round(sheenT * (isCircuit ? 8 : 10)), 0, 16);
      if (sheenIdx > 0) fillNormRibbon(ctx, count, -1.0, 1.0, 0, 0, isCircuit ? WET_NIGHT_SHEEN_CACHE[sheenIdx] : WET_SKY_SHEEN_CACHE[sheenIdx]);
    }
  }

  if (!isCircuit && isWet && avgSliceH >= (isLowTier ? 1.25 : 0.65)) {
    const glareEnd = Math.round(activeDrawDist * 0.55);
    if (midDist >= 8 && midDist < glareEnd) {
      const sunX = getSunX();
      const glareFadeStart = Math.round(activeDrawDist * 0.36);
      const nearFade = midDist < 28 ? (midDist - 8) / 20 : 1.0;
      const farFade = midDist > glareFadeStart ? MathUtil.clamp((glareEnd - midDist) / Math.max(1, glareEnd - glareFadeStart), 0, 1) : 1.0;
      const alignFade = MathUtil.clamp(1.15 - (Math.abs(sunX - _rbX[0]) / Math.max(24, wNear * 1.45)) * 0.55, 0, 1);
      const distFade = nearFade * farFade * alignFade;

      if (distFade > 0.05) {
        const outerIdx = MathUtil.clamp(Math.round(7.5 * distFade), 0, 16);
        if (outerIdx > 0 && fillSunGlareRibbon(ctx, count, sunX, 0.30, 1.2, 0.8, WET_SUN_GLARE_CACHE[outerIdx]) && !isLowTier) {
          const innerIdx = MathUtil.clamp(Math.round(8.5 * distFade), 0, 16);
          if (innerIdx > 0) fillSunGlareRibbon(ctx, count, sunX, 0.12, 1.0, 0.6, WET_SUN_CORE_CACHE[innerIdx]);
        }
      }
    }
  }

  // 4. Накатанная колея
  const grooveMaxDist = Math.min(95, detailMaxDist);
  if (profile.enableGrooves && nearN < grooveMaxDist && avgSliceH >= 0.6) {
    const gStart = grooveMaxDist * 0.63;
    const gFade = midDist <= gStart ? 1 : MathUtil.clamp((grooveMaxDist - midDist) / Math.max(1, grooveMaxDist - gStart), 0, 1);
    const gIdx = Math.round((isWet ? 22 : 16) * gFade);
    if (gIdx > 0) {
      const centers = state.gameMode === 'oncoming' ? GROOVES_ONCOMING : (isCircuit ? GROOVES_CIRCUIT : GROOVES_ONEWAY);
      ctx.fillStyle = GROOVE_COLOR_CACHE[gIdx];
      ctx.beginPath();
      for (let g = 0; g < centers.length; g++) traceNormRibbon(ctx, count, centers[g] - 0.13, centers[g] + 0.13, 0, 0, 0, false);
      ctx.fill();
    }
  }

  // 5. Краевые и осевые линии разметки
  const nextSeg = totalSegs > 0 ? segments[(farSeg.index + 1) % totalSegs] : null;
  const canExtendSolidUp = Boolean(
    farN < activeDrawDist - 1 &&
    nextSeg &&
    nextSeg.projectedFrame === state.frameCounter &&
    nextSeg.p2.screen.y < nextSeg.p1.screen.y &&
    !nextSeg.isStartFinish &&
    !nextSeg.isCheckpoint
  );

  if (wNear >= (isLowTier ? 16 : 8)) {
    ctx.fillStyle = foggedColor(palette.edge, fogStep);
    ctx.beginPath();
    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i <= count; i++) {
        const ew = Math.max(i === count ? 0.55 : 0.65, _rbW[i] * 0.028);
        const outer = _rbX[i] + side * _rbW[i];
        _rbLeftX[i] = side < 0 ? outer : outer - ew;
        _rbRightX[i] = side < 0 ? outer + ew : outer;
      }
      traceBatchVerts(ctx, count, 0.55, canExtendSolidUp);
    }
    ctx.fill();
  }

  const isOncoming = state.gameMode === 'oncoming';
  if (isOncoming && wNear >= (isLowTier ? 12 : 4)) {
    ctx.fillStyle = foggedColor('#ffbe0b', fogStep);
    ctx.beginPath();
    traceNormRibbon(ctx, count, -0.049, -0.015, 0, 0, 0.55, canExtendSolidUp);
    traceNormRibbon(ctx, count,  0.015,  0.049, 0, 0, 0.55, canExtendSolidUp);
    ctx.fill();
  }

  if (palette.lane && wNear >= (isLowTier ? 24 : 14)) {
    const lanesNorm = isOncoming ? LANES_ONCOMING : (isCircuit ? LANES_CIRCUIT : LANES_ONEWAY);
    const halfLaneW = isOncoming ? 0.018 : 0.020;
    const canExtendLaneUp = canExtendSolidUp && Boolean(nextSeg && nextSeg.color.lane);
    ctx.fillStyle = foggedColor(palette.lane, fogStep);
    ctx.beginPath();
    for (let l = 0; l < lanesNorm.length; l++) {
      traceNormRibbon(ctx, count, lanesNorm[l] - halfLaneW, lanesNorm[l] + halfLaneW, 0, 0, 0.55, canExtendLaneUp);
    }
    ctx.fill();
  }

  // 6. Шахматная линия старта/финиша и полосы чекпоинтов
  if (count === 1) {
    const x1 = _rbX[0], y1 = _rbY[0], w1 = _rbW[0];
    const x2 = _rbX[1], y2 = _rbY[1], w2 = _rbW[1];

    if (nearSeg.isStartFinish) {
      const twoRows = w1 >= 48;
      const cols = twoRows ? 12 : 6;
      const midX = (x1 + x2) * 0.5, midY = (y1 + y2) * 0.5, midW = (w1 + w2) * 0.5;
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = foggedColor(pass === 0 ? '#ffffff' : '#090314', fogStep);
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const f1 = -1 + (2 * c) / cols, f2 = -1 + (2 * (c + 1)) / cols;
          if (twoRows) {
            if ((c & 1) === pass) tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, midX + midW * f2, midY, midX + midW * f1, midY);
            else tracePolygon(ctx, midX + midW * f1, midY, midX + midW * f2, midY, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
          } else if ((c & 1) === pass) {
            tracePolygon(ctx, x1 + w1 * f1, y1, x1 + w1 * f2, y1, x2 + w2 * f2, y2, x2 + w2 * f1, y2);
          }
        }
        ctx.fill();
      }
    }

    if (nearSeg.isCheckpoint) {
      for (let s = 0; s < CHECKPOINT_STRIPES.length; s++) {
        const st = CHECKPOINT_STRIPES[s];
        if (totalSliceH < st[3]) break;
        const xa0 = MathUtil.lerp(x1, x2, st[0]), ya0 = MathUtil.lerp(y1, y2, st[0]), wa0 = MathUtil.lerp(w1, w2, st[0]) * 0.98;
        const xa1 = MathUtil.lerp(x1, x2, st[1]), ya1 = MathUtil.lerp(y1, y2, st[1]), wa1 = MathUtil.lerp(w1, w2, st[1]) * 0.98;
        renderPolygon(ctx, xa0 - wa0, ya0, xa0 + wa0, ya0, xa1 + wa1, ya1, xa1 - wa1, ya1, foggedColor(st[2], fogStep));
      }
    }
  }

  // 7. Пакетные следы торможения поверх полотна
  const skidMinW = isLowTier ? 38 : 22;
  if (nearN < detailMaxDist && wNear >= skidMinW) {
    renderSpanSkidMarks(ctx, nearSeg, segments, baseIdx, nearN, count, detailMaxDist, skidMinW);
  }
}

export function renderRoadSpanBatch(ctx, segments, baseIdx, nearN, farN, fogAlphaBuf) {
  const totalSegs = segments.length;
  const count = farN - nearN + 1;
  if (count <= 1 || count > MAX_ROAD_BATCH_SEGS) {
    const singleSeg = segments[(baseIdx + nearN) % totalSegs];
    renderRoadRibbonCore(ctx, singleSeg, singleSeg, segments, baseIdx, nearN, 1, fogAlphaBuf ? fogAlphaBuf[nearN] : 0);
    return;
  }
  renderRoadRibbonCore(ctx, segments[(baseIdx + nearN) % totalSegs], segments[(baseIdx + farN) % totalSegs], segments, baseIdx, nearN, count, fogAlphaBuf ? fogAlphaBuf[(nearN + farN) >> 1] : 0);
}

export function renderSegment(ctx, seg, distIndex = 0, fogAlpha = 0) {
  renderRoadRibbonCore(ctx, seg, seg, state.segments, 0, distIndex, 1, fogAlpha);
}

// Пакетная перспективная неоновая сетка на обочине / городских тротуарах (3 вызова stroke() на весь экран)
export function renderNeonGroundGrid(ctx, baseSegment) {
  const profile = getActiveRenderProfile();
  const segments = state.segments;
  const totalSegs = segments.length;
  if (!profile.enableNeonGrid || !totalSegs || !baseSegment) return;

  const isCircuit = state.gameMode === 'circuit';
  const quality = state.fxQualityScale || 1.0;
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const maxSegs = Math.min(activeDrawDist, Math.max(20, Math.round(SYNTHWAVE_CONFIG.neonGridSegments * quality * (profile.tier === 'medium' ? 0.78 : 1.0))));
  const rowStep = (quality < 0.75 || profile.tier === 'medium') ? SYNTHWAVE_CONFIG.neonGridRowStep + 2 : SYNTHWAVE_CONFIG.neonGridRowStep;

  const LOGICAL_WIDTH = state.logicalWidth;
  const frameId = state.frameCounter;
  const activeDepth = state.activeCameraDepth;
  const isWet = isWetRoadActive();
  const bandColors = isCircuit
    ? (isWet ? GRID_CIRCUIT_WET_COLORS : GRID_CIRCUIT_DRY_COLORS)
    : (isWet ? GRID_HIGHWAY_WET_COLORS : GRID_HIGHWAY_DRY_COLORS);
  const longOffsets = isCircuit ? GRID_CITY_OFFSETS : GRID_LONG_OFFSETS;
  const bandEnds = [0, Math.floor(maxSegs * 0.36), Math.floor(maxSegs * 0.70), maxSegs];

  const prevLineWidth = ctx.lineWidth;
  const prevStrokeStyle = ctx.strokeStyle;
  ctx.lineWidth = 1.1;

  for (let band = 0; band < 3; band++) {
    const startN = bandEnds[band], endN = bandEnds[band + 1];
    if (startN >= endN) continue;
    ctx.strokeStyle = bandColors[band];
    ctx.beginPath();

    for (let n = startN; n < endN; n++) {
      const seg = segments[(baseSegment.index + n) % totalSegs];
      if (seg.projectedFrame !== frameId || seg.p1.camera.z <= activeDepth || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= seg.clip) continue;

      const x1 = seg.p1.screen.x, y1 = seg.p1.screen.y, w1 = seg.p1.screen.w;
      const x2 = seg.p2.screen.x, y2 = seg.p2.screen.y, w2 = seg.p2.screen.w;
      const clipY = seg.clip;

      if (seg.index % rowStep === 0 && y1 <= clipY + 0.5 && y1 <= LOGICAL_HEIGHT + 18) {
        if (isCircuit) {
          const lOut = Math.max(-48, x1 - w1 * 2.18), lIn = x1 - w1 * 1.15;
          if (lIn > lOut + 1) { ctx.moveTo(lOut, y1); ctx.lineTo(lIn, y1); }
          const rIn = x1 + w1 * 1.15, rOut = Math.min(LOGICAL_WIDTH + 48, x1 + w1 * 2.18);
          if (rOut > rIn + 1) { ctx.moveTo(rIn, y1); ctx.lineTo(rOut, y1); }
        } else if (x1 + w1 * 1.15 < LOGICAL_WIDTH + 48) {
          ctx.moveTo(x1 + w1 * 1.15, y1);
          ctx.lineTo(LOGICAL_WIDTH + 48, y1);
        }
      }

      const needsClipY = y1 > clipY;
      const clipFrac = needsClipY ? (clipY - y2) / Math.max(0.001, y1 - y2) : 1;
      const drawY1 = needsClipY ? clipY : y1;
      const firstSide = isCircuit ? -1 : 1;

      for (let g = 0; g < longOffsets.length; g++) {
        const off = longOffsets[g];
        for (let side = firstSide; side <= 1; side += 2) {
          const rawX1 = x1 + side * w1 * off, lx2 = x2 + side * w2 * off;
          const lx1 = needsClipY ? MathUtil.lerp(lx2, rawX1, clipFrac) : rawX1;
          if ((lx1 >= -64 || lx2 >= -64) && (lx1 <= LOGICAL_WIDTH + 64 || lx2 <= LOGICAL_WIDTH + 64)) {
            ctx.moveTo(lx1, drawY1);
            ctx.lineTo(lx2, y2);
          }
        }
      }
    }
    ctx.stroke();
  }
  ctx.lineWidth = prevLineWidth;
  ctx.strokeStyle = prevStrokeStyle;
}

function precomputeReflectionCrestLimits(segments, baseIdx, totalSegs, maxSegs, frameId, activeDepth) {
  const screenBottomLimit = LOGICAL_HEIGHT + 24;
  let runMaxY = screenBottomLimit;
  _reflCrestLimitY[0] = screenBottomLimit;
  const limit = Math.min(maxSegs, _reflCrestLimitY.length - 1);

  for (let n = 1; n <= limit; n++) {
    const prev = segments[(baseIdx + n - 1) % totalSegs];
    if (prev.projectedFrame === frameId) {
      if (prev.p1.camera.z <= activeDepth) runMaxY = screenBottomLimit;
      else if (prev.p2.screen.y < prev.p1.screen.y && prev.p2.screen.y < prev.clip) runMaxY = Math.max(runMaxY, Math.min(prev.p1.screen.y, prev.clip));
      else runMaxY = -1e6;
    }
    _reflCrestLimitY[n] = runMaxY;
  }
}

function resolveFastReflectionClipY(segOffsetN, maxSegs, sy, targetBottomY) {
  const maxScreenY = Math.min(LOGICAL_HEIGHT + 24, targetBottomY);
  if (segOffsetN <= 0 || segOffsetN > maxSegs || segOffsetN >= _reflCrestLimitY.length) return maxScreenY;
  return Math.min(Math.max(sy, _reflCrestLimitY[segOffsetN]), maxScreenY);
}

function queueStreakPair(type, cx, span, y, w, h, alpha, clipY) {
  queueWetStreak(type, cx - span, y, w, h, alpha, clipY);
  queueWetStreak(type, cx + span, y, w, h, alpha, clipY);
}

// Пакетные отражения фонарей, арок и оптики машин на мокром асфальте с линейной O(N) отсечкой по холмам
export function renderWetRoadReflections(ctx, baseSegment) {
  if (!isWetRoadActive() || !baseSegment) return;
  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  if (!totalSegs || trackLength <= 0) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low';
  const activeDrawDist = profile.drawDistance || DRAW_DISTANCE;
  const tierDistMult = isLowTier ? 0.60 : (profile.tier === 'medium' ? 0.85 : 1.0);
  const maxSegs = Math.min(activeDrawDist, Math.max(16, Math.round(activeDrawDist * SYNTHWAVE_CONFIG.wetStreakMaxDistRatio * (state.fxQualityScale || 1.0) * tierDistMult)));
  const frameId = state.frameCounter;
  const lampEdgeOffset = state.gameMode === 'circuit' ? 1.11 : 1.06;
  const baseMinCarW = SYNTHWAVE_CONFIG.wetStreakMinCarWidthPx || 14;
  const minCarW = isLowTier ? Math.max(26, baseMinCarW) : baseMinCarW;
  const minLampRoadW = isLowTier ? 22 : 12;

  precomputeReflectionCrestLimits(segments, baseSegment.index, totalSegs, maxSegs, frameId, state.activeCameraDepth);

  for (let n = 0; n < maxSegs; n++) {
    const seg = segments[(baseSegment.index + n) % totalSegs];
    if (seg.projectedFrame !== frameId) continue;
    const distFade = MathUtil.clamp(1 - n / maxSegs, 0, 1);

    if (seg.lightSource > 0 && seg.p1.camera.z > MIN_SPRITE_CAM_Z && seg.p1.screen.y <= seg.clip + 2 && seg.p1.screen.y < LOGICAL_HEIGHT + 12) {
      const w1 = seg.p1.screen.w, sx = seg.p1.screen.x, sy = seg.p1.screen.y;
      if (seg.lightSource === 1 && w1 >= minLampRoadW) {
        const sW = Math.max(3.5, w1 * 0.17), sH = Math.max(12, w1 * 0.64);
        const alpha = 0.34 * distFade * MathUtil.clamp((w1 - minLampRoadW) / 24, 0, 1);
        queueStreakPair(WET_STREAK_TYPE.CYAN, sx, w1 * lampEdgeOffset, sy, sW, sH, alpha, resolveFastReflectionClipY(n, maxSegs, sy, sy + sH));
      } else if (seg.lightSource >= 2 && w1 >= 10) {
        const sType = seg.lightSource === 3 ? WET_STREAK_TYPE.AMBER : WET_STREAK_TYPE.PINK;
        const sW = Math.max(5, w1 * 0.24), sH = Math.max(16, w1 * 0.72);
        const alpha = 0.36 * distFade * MathUtil.clamp((w1 - 10) / 20, 0, 1);
        const clipY = resolveFastReflectionClipY(n, maxSegs, sy, sy + sH);
        queueStreakPair(sType, sx, w1 * 0.72, sy, sW, sH, alpha, clipY);
        if (!isLowTier) queueWetStreak(sType, sx, sy, sW * 1.4, sH * 0.85, alpha * 0.52, clipY);
      }
    }

    if (seg.cars.length > 0 && seg.p1.camera.z > MIN_CAR_CAM_Z * 0.6 && distFade > 0.04) {
      for (let i = 0; i < seg.cars.length; i++) {
        const car = seg.cars[i];
        if (Math.abs(car.x / ROAD_WIDTH) > OFF_ROAD_THRESHOLD_X) continue;

        const halfLen = (car.lenZ || SEGMENT_LENGTH * 1.3) * 0.5;
        const nearEndZ = MathUtil.wrap(car.z - halfLen, trackLength);
        const sample = sampleRoadAtZ(nearEndZ, _carReflSample);
        if (!sample || sample.camZ <= MIN_CAR_CAM_Z * 0.7 || sample.roadY > sample.clipY + 2 || sample.roadY >= LOGICAL_HEIGHT + 16) continue;

        const carYaw = car.yaw || 0;
        const hasYaw = Math.abs(carYaw) > 1e-4;
        const carScreenW = car.w * sample.scale * ROAD_WIDTH * PROJ_HALF_WIDTH * (hasYaw ? Math.cos(carYaw) : 1);
        if (carScreenW < minCarW) continue;

        const nearWorldX = hasYaw ? (car.x - halfLen * Math.tan(carYaw)) : car.x;
        const carCx = sample.roadCenterX + sample.scale * nearWorldX * PROJ_HALF_WIDTH;
        const carY = sample.roadY;
        const wFade = MathUtil.clamp((carScreenW - minCarW) / 26, 0, 1);
        const streakW = Math.max(3.2, carScreenW * 0.28);
        const nearSeg = findSegment(nearEndZ);
        const reflSegOffset = nearSeg ? ((nearSeg.index - baseSegment.index + totalSegs) % totalSegs) : n;

        if (car.dir === -1) {
          if (!car.damagedByPlayer) {
            const isHighBeam = car.highBeamFlashTimer > 0 && (Math.floor(state.animClockMs / 95) % 2 === 0);
            const streakH = Math.max(14, carScreenW * (isHighBeam ? 1.55 : 1.05));
            const clipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + streakH);
            queueStreakPair(isHighBeam ? WET_STREAK_TYPE.WHITE : WET_STREAK_TYPE.CYAN, carCx, carScreenW * 0.34, carY, streakW, streakH, (isHighBeam ? 0.42 : 0.28) * distFade * wFade, clipY);
          }
        } else {
          const isBraking = Boolean(car.braking || car.speed < 25 || car.damagedByPlayer);
          const streakH = Math.max(10, carScreenW * (isBraking ? 1.15 : 0.72));
          const clipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + streakH);
          queueStreakPair(WET_STREAK_TYPE.RED, carCx, carScreenW * 0.34, carY, streakW, streakH, (isBraking ? 0.36 : 0.17) * distFade * wFade, clipY);
        }

        if (!car.isRival && !isLowTier) {
          const hazardOn = car.damagedByPlayer && (Math.floor(state.animClockMs / 260) % 2 === 0);
          const signalOn = !car.damagedByPlayer && car.turnSignal !== 0 && (Math.floor((car.signalElapsed || 0) / 0.18) % 2 === 0);
          if (hazardOn || signalOn) {
            const turnSpan = carScreenW * 0.42, amberH = Math.max(9, carScreenW * 0.85), amberW = Math.max(2.8, carScreenW * 0.22);
            const amberAlpha = 0.34 * distFade * wFade;
            const amberClipY = resolveFastReflectionClipY(reflSegOffset, maxSegs, carY, carY + amberH);
            if (hazardOn || car.turnSignal === -1) queueWetStreak(WET_STREAK_TYPE.AMBER, carCx - turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
            if (hazardOn || car.turnSignal === 1) queueWetStreak(WET_STREAK_TYPE.AMBER, carCx + turnSpan, carY, amberW, amberH, amberAlpha, amberClipY);
          }
        }
      }
    }
  }
  flushWetStreaks(ctx);
}

function traceHeadlightBeamSubpath(ctx, sliceCount, halfW, bumperRelCamX, headingSlope, sideSign, carHalfWWorld, beamDistZ, widthScale, lengthScale) {
  const layerMaxDz = Math.max(40, beamDistZ * lengthScale);
  const innerStartW = carHalfWWorld * 0.44, innerEndW = -carHalfWWorld * (0.32 * widthScale);
  const outerStartW = carHalfWWorld * (0.84 + 0.08 * widthScale), outerEndW = carHalfWWorld * (0.94 + 1.18 * widthScale);

  let ptCount = 0;
  for (let i = 0; i < sliceCount; i++) {
    let dZ = _hlSliceDz[i], scale = _hlSliceScale[i], y = _hlSliceY[i], reachedCutoff = false;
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
    const centerRelCamX = bumperRelCamX + dZ * headingSlope;
    const edgeA = centerRelCamX + sideSign * (innerStartW + (innerEndW - innerStartW) * u);
    const edgeB = centerRelCamX + sideSign * (outerStartW + (outerEndW - outerStartW) * u);
    _hlLeftX[ptCount] = halfW + scale * Math.min(edgeA, edgeB) * PROJ_HALF_WIDTH;
    _hlRightX[ptCount] = halfW + scale * Math.max(edgeA, edgeB) * PROJ_HALF_WIDTH;
    _hlPtY[ptCount++] = y;
    if (reachedCutoff) break;
  }

  if (ptCount < 2) return;
  ctx.moveTo(_hlLeftX[0], _hlPtY[0]);
  for (let i = 1; i < ptCount; i++) ctx.lineTo(_hlLeftX[i], _hlPtY[i]);
  for (let i = ptCount - 1; i >= 0; i--) ctx.lineTo(_hlRightX[i], _hlPtY[i]);
  ctx.closePath();
}

function getSharedHeadlightGradient(ctx, nearY, farY) {
  const nearKey = Math.round(nearY * 0.5), farKey = Math.round(farY * 0.5);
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

// Перспективные лучи ближнего света фар автомобиля игрока с отсечением за гребнями рельефа
export function renderRoadHeadlights(ctx) {
  const profile = getActiveRenderProfile();
  const isCircuit = state.gameMode === 'circuit';
  if (!profile.enableRoadHeadlights && (!isCircuit || (state.fxQualityScale || 1.0) < 0.55)) return;

  const hasDamage = !isCircuit;
  if ((hasDamage && state.visualDamage >= MAX_HARDCORE_COLLISIONS) || (state.gameState !== STATE.PLAYING && state.gameState !== STATE.TITLE)) return;

  const flickerPhase = Math.floor(state.animClockMs / 95);
  const rightBroken = hasDamage && (state.frontDamage >= 3 || state.rightDamage >= 3 || state.visualDamage >= 4);
  const leftBroken = hasDamage && state.leftDamage >= 3;
  const showLeft = !leftBroken && !(hasDamage && (state.frontDamage >= 2 || state.leftDamage >= 2 || state.visualDamage >= 4) && flickerPhase % 4 === 0);
  const showRight = !rightBroken && !(hasDamage && (state.frontDamage >= 1 || state.rightDamage >= 2) && flickerPhase % 5 === 2);
  if (!showLeft && !showRight) return;

  const halfW = state.logicalWidth * 0.5;
  const isLowTier = profile.tier === 'low';
  const isUltraFastNightBeam = !profile.enableRoadHeadlights;
  const beamSteps = isUltraFastNightBeam ? 5 : (isLowTier ? 6 : (profile.tier === 'medium' ? 11 : HEADLIGHT_STEPS));
  const beamDistZ = HEADLIGHT_BEAM_DIST_Z * (isUltraFastNightBeam ? 0.56 : 0.72);

  const halfLen = PLAYER_LEN_Z * 0.5;
  const frontBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z + halfLen;
  const rearBumperCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z - halfLen;
  const yawSlope = Math.tan(MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34));

  let frontSample = sampleRoadAtZ(state.position + frontBumperCamZ, _hlFrontSample);
  if (!frontSample) {
    const scale = state.activeCameraDepth / frontBumperCamZ;
    _hlFrontSample.camZ = frontBumperCamZ;
    _hlFrontSample.scale = scale;
    _hlFrontSample.roadCenterX = halfW - scale * (state.playerX - state.cameraLagX) * ROAD_WIDTH * PROJ_HALF_WIDTH;
    _hlFrontSample.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch + scale * CAMERA_HEIGHT * (LOGICAL_HEIGHT * 0.5);
    _hlFrontSample.clipY = LOGICAL_HEIGHT;
    frontSample = _hlFrontSample;
  }
  if (frontSample.scale <= 0) return;

  const frontCenterScreenX = frontSample.roadCenterX + frontSample.scale * (state.playerX * ROAD_WIDTH + halfLen * yawSlope) * PROJ_HALF_WIDTH;
  const bumperRelCamX = (frontCenterScreenX - halfW) / (frontSample.scale * PROJ_HALF_WIDTH);

  let headingSlope = yawSlope;
  const rearSample = sampleRoadAtZ(state.position + rearBumperCamZ, _hlRearSample);
  if (rearSample && rearSample.scale > 0) {
    const rearCenterScreenX = rearSample.roadCenterX + rearSample.scale * (state.playerX * ROAD_WIDTH - halfLen * yawSlope) * PROJ_HALF_WIDTH;
    const rearRelCamX = (rearCenterScreenX - halfW) / (rearSample.scale * PROJ_HALF_WIDTH);
    headingSlope = MathUtil.clamp((bumperRelCamX - rearRelCamX) / Math.max(1, PLAYER_LEN_Z), -0.55, 0.55);
  }

  let sliceCount = 0, minYSoFar = Infinity;
  for (let i = 0; i <= beamSteps; i++) {
    const t = i / beamSteps;
    const dZ = t * (0.35 + 0.65 * t) * beamDistZ;
    const s = i === 0 ? frontSample : sampleRoadAtZ(state.position + frontBumperCamZ + dZ, _hlStepSample);
    if (!s || s.scale <= 0 || (i > 0 && (s.roadY >= minYSoFar - 0.2 || s.roadY > s.clipY + 1))) break;
    minYSoFar = s.roadY;
    _hlSliceDz[sliceCount] = dZ;
    _hlSliceScale[sliceCount] = s.scale;
    _hlSliceY[sliceCount++] = s.roadY;
  }

  if (sliceCount < 2 || _hlSliceY[0] <= _hlSliceY[sliceCount - 1] + 4) return;
  const carHalfWWorld = PLAYER_WIDTH_NORM * ROAD_WIDTH * 0.5;
  const traceActiveBeams = (wScale, lScale) => {
    ctx.beginPath();
    if (showLeft) traceHeadlightBeamSubpath(ctx, sliceCount, halfW, bumperRelCamX, headingSlope, -1, carHalfWWorld, beamDistZ, wScale, lScale);
    if (showRight) traceHeadlightBeamSubpath(ctx, sliceCount, halfW, bumperRelCamX, headingSlope, 1, carHalfWWorld, beamDistZ, wScale, lScale);
    ctx.fill();
  };

  if (isUltraFastNightBeam) {
    ctx.fillStyle = 'rgba(185, 244, 255, 0.13)';
    traceActiveBeams(0.92, 0.84);
    return;
  }

  const prevComp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;
  const useScreenComp = !isLowTier;
  if (useScreenComp && prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';

  ctx.fillStyle = getSharedHeadlightGradient(ctx, _hlSliceY[0], _hlSliceY[sliceCount - 1]);
  const ambientMult = (isCircuit ? 1.15 : 0.85) * (isWetRoadActive() ? 1.10 : 1.0);
  const layers = (state.settings.lightStyle === 'soft' && !isLowTier)
    ? (profile.enableSoftShadows ? SOFT_HEADLIGHT_LAYERS_HIGH : SOFT_HEADLIGHT_LAYERS_FAST)
    : HARD_HEADLIGHT_LAYER;

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    ctx.globalAlpha = prevAlpha * Math.min(1.0, layer.alpha * ambientMult);
    traceActiveBeams(layer.widthScale, layer.lengthScale);
  }

  ctx.globalAlpha = prevAlpha;
  if (useScreenComp && prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
}