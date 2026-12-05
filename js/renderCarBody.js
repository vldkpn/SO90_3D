import { SEGMENT_LENGTH, OFF_ROAD_THRESHOLD_X, SYNTHWAVE_CONFIG } from './config.js';
import { MathUtil, getShortestTrackDz } from './utils.js';
import { state, findSegment, isWetRoadActive, getActiveRenderProfile } from './state.js';
import { traceQuad, fillQuad, fillRoundedQuad } from './renderCore.js';

const bodyProfile = (tCR, tRR, tRF, tCF, roofHalfFrac, tAxleNear, tAxleFar, dtWheel, wheelRFrac) =>
  Object.freeze({ tCR, tRR, tRF, tCF, roofHalfFrac, tAxleNear, tAxleFar, dtWheel, wheelRFrac });

// Продольные и колёсные пропорции 3D-кузовов по архетипам автомобилей
export const CAR_BODY_PROFILES = Object.freeze({
  coupe: bodyProfile(0.18, 0.30, 0.64, 0.76, 0.315, 0.22, 0.82, 0.086, 0.215),
  sport: bodyProfile(0.16, 0.28, 0.62, 0.75, 0.300, 0.22, 0.82, 0.088, 0.215),
  sedan: bodyProfile(0.16, 0.26, 0.67, 0.78, 0.330, 0.21, 0.82, 0.084, 0.210),
  van:   bodyProfile(0.07, 0.13, 0.82, 0.91, 0.360, 0.21, 0.81, 0.078, 0.175)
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
export const CAR_SILHOUETTE_LOD_W = 8.5;

const PILLARS_VAN = Object.freeze([0.36, 0.68]);
const PILLARS_SEDAN = Object.freeze([0.50]);
const REAR_GLASS_CRACK_RAYS = Object.freeze([
  [-0.14, -0.22], [0.16, -0.18], [-0.18, 0.14], [0.14, 0.16], [0.02, -0.25], [-0.05, 0.18]
]);

// Слои полутени под днищем [wPad, rExt, fExt, round, color] для High / Ultra
const SOFT_SHADOW_LAYERS = Object.freeze([
  [ 0.095,  0.085,  0.090, 0.17, 'rgba(7, 2, 18, 0.05)'],
  [ 0.058,  0.055,  0.058, 0.15, 'rgba(7, 2, 18, 0.07)'],
  [ 0.028,  0.028,  0.030, 0.13, 'rgba(7, 2, 18, 0.10)'],
  [ 0.004,  0.008,  0.008, 0.11, 'rgba(7, 2, 18, 0.14)'],
  [-0.022, -0.018, -0.018, 0.09, 'rgba(7, 2, 18, 0.20)']
]);
const SOFT_SHADOW_FAR_LAYERS = Object.freeze([
  [ 0.055, 0.045, 0.050, 0.14, 'rgba(7, 2, 18, 0.14)'],
  [-0.005, 0.000, 0.000, 0.10, 'rgba(7, 2, 18, 0.28)']
]);

// Предрасчитанные LUT-пары [core, halo] бегущего светового блика по кузову игрока
const SWEEP_COLOR_STEPS = 20;
const makeAlphaLut = (rgb, step) =>
  Object.freeze(Array.from({ length: SWEEP_COLOR_STEPS + 1 }, (_, i) => `rgba(${rgb}, ${(i * step).toFixed(3)})`));
const SWEEP_PALETTES = Object.freeze([
  null,
  [makeAlphaLut('148, 248, 255', 0.018), makeAlphaLut('80, 232, 255', 0.009)],
  [makeAlphaLut('255, 118, 206', 0.020), makeAlphaLut('255, 68, 172', 0.010)],
  [makeAlphaLut('255, 232, 132', 0.020), makeAlphaLut('255, 198, 72', 0.010)]
]);

const ARCH_RADIUS_LOCAL = 1.18;

function buildUnitPolyLut(sides) {
  const x = new Float32Array(sides), y = new Float32Array(sides), step = (Math.PI * 2) / sides;
  for (let i = 0; i < sides; i++) { x[i] = Math.cos(i * step); y[i] = Math.sin(i * step); }
  return Object.freeze({ count: sides, x, y });
}

function buildWheelArchLut(bodyClearance, wheelRFrac) {
  const startAng = Math.asin(MathUtil.clamp(((bodyClearance / wheelRFrac) - 1) / ARCH_RADIUS_LOCAL, -0.35, 0.72));
  const span = Math.PI - startAng * 2, count = 10;
  const x = new Float32Array(count), y = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = startAng + (span * i) / 9;
    x[i] = ARCH_RADIUS_LOCAL * Math.cos(a);
    y[i] = ARCH_RADIUS_LOCAL * Math.sin(a);
  }
  return Object.freeze({ count, x, y });
}

const WHEEL_HEX_LUT = buildUnitPolyLut(6);
const WHEEL_OCT_LUT = buildUnitPolyLut(8);
const WHEEL_DODEC_LUT = buildUnitPolyLut(12);
const ARCH_LUT_SPORT = buildWheelArchLut(0.22, 0.215);
const ARCH_LUT_SEDAN = buildWheelArchLut(0.22, 0.210);
const ARCH_LUT_VAN   = buildWheelArchLut(0.20, 0.175);

const GRAD_LUT_W = 4;
const GRAD_LUT_H = 64;
const GRAD_PRESETS = Object.freeze({
  sideOncoming: [[0.0, '#48cae4'], [0.45, '#1b4965'], [1.0, '#0b132b']],
  sideSameDir:  [[0.0, '#2c7da0'], [0.45, '#162647'], [1.0, '#091124']],
  nearOncoming: [[0.0, '#90e0ef'], [0.55, '#0096c7'], [1.0, '#14213d']],
  nearSameDir:  [[0.0, '#4cc9f0'], [0.45, '#1d4e89'], [1.0, '#102542']],
  hoodSoot:     [[0.0, 'rgba(12, 8, 20, 0.58)'], [1.0, 'rgba(12, 8, 20, 0.16)']],
  oncomingCone: [[0.0, 'rgba(215, 252, 255, 0.26)'], [0.6, 'rgba(170, 242, 255, 0.10)'], [1.0, 'rgba(140, 230, 255, 0.0)']]
});

let cachedGradCtx = null;
let cachedGradPatterns = null;
const _gradMatrix = typeof DOMMatrix !== 'undefined' ? new DOMMatrix() : null;

export function createSectionSlot() {
  return { t: 0, cx: 0, cy: 0, w: 0, h: 0 };
}

const createWheelSlot = () => ({
  saW: 0, wheelR: 0, ox: 0, oy: 0, ix: 0, iy: 0, uxOut: 0, uxIn: 0, uy: 0, effUx: 0, effUxMag: 0, valid: false
});

// Переиспользуемые scratch-слоты сечений, колёс, точек кабины и бегущего света (0 аллокаций в кадре)
const _bodyLightSweep = { active: false, phase: 0, sourceType: 1, intensity: 0 };
const _secW0 = createSectionSlot(), _secW1 = createSectionSlot(), _secW2 = createSectionSlot();
const _secTmpA = createSectionSlot(), _secTmpB = createSectionSlot();
const _wheelTreadSlot = createWheelSlot();
const _axleSlots = [createWheelSlot(), createWheelSlot()];
const _pt1 = { x: 0, y: 0, t: 0 }, _pt2 = { x: 0, y: 0, t: 0 };
const _pt3 = { x: 0, y: 0, t: 0 }, _pt4 = { x: 0, y: 0, t: 0 };

// Универсальная проекция многоугольника колеса или колёсной арки без ctx.transform() и ctx.arc()
function traceProjectedLut(ctx, ox, oy, ux, uy, wheelR, scale, lut) {
  const ex = ux * scale, ey = uy * scale, er = wheelR * scale, xs = lut.x, ys = lut.y;
  ctx.moveTo(ox + ex * xs[0], oy + ey * xs[0] - er * ys[0]);
  for (let i = 1; i < lut.count; i++) ctx.lineTo(ox + ex * xs[i], oy + ey * xs[i] - er * ys[i]);
  ctx.closePath();
}

function fillAxleBatch(ctx, color, scale, lut) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let a = 0; a < 2; a++) {
    const m = _axleSlots[a];
    if (m.valid) traceProjectedLut(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, scale, lut);
  }
  ctx.fill();
}

function strokeLine(ctx, x1, y1, x2, y2, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function fillSectionQuad(ctx, sA, hwA, yA, sB, hwB, yB, color) {
  fillQuad(ctx, sA.cx - hwA, yA, sA.cx + hwA, yA, sB.cx + hwB, yB, sB.cx - hwB, yB, color);
}

function traceFlankQuad(ctx, sA, sB, sideSign, wBot, hBot, wTop, hTop) {
  traceQuad(
    ctx,
    sA.cx + sideSign * sA.w * wBot, sA.cy - sA.h * hBot,
    sB.cx + sideSign * sB.w * wBot, sB.cy - sB.h * hBot,
    sB.cx + sideSign * sB.w * wTop, sB.cy - sB.h * hTop,
    sA.cx + sideSign * sA.w * wTop, sA.cy - sA.h * hTop
  );
}

function fillFlankStripe(ctx, sA, sB, sideSign, wBot, hBot, wTop, hTop, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceFlankQuad(ctx, sA, sB, sideSign, wBot, hBot, wTop, hTop);
  ctx.fill();
}

// Однократно запекает градиенты остекления, копоти и конусов фар в CanvasPattern
function ensureCarGradientPatterns(ctx) {
  if (cachedGradPatterns && cachedGradCtx === ctx) return cachedGradPatterns;
  if (!_gradMatrix) return null;
  try {
    const patterns = {};
    const keys = Object.keys(GRAD_PRESETS);
    for (let k = 0; k < keys.length; k++) {
      const stops = GRAD_PRESETS[keys[k]];
      const off = document.createElement('canvas');
      off.width = GRAD_LUT_W;
      off.height = GRAD_LUT_H;
      const g = off.getContext('2d');
      if (g) {
        const grad = g.createLinearGradient(0, 1, 0, GRAD_LUT_H - 1);
        for (let s = 0; s < stops.length; s++) grad.addColorStop(stops[s][0], stops[s][1]);
        g.fillStyle = grad;
        g.fillRect(0, 0, GRAD_LUT_W, GRAD_LUT_H);
      }
      const pat = ctx.createPattern(off, 'repeat');
      if (!pat || typeof pat.setTransform !== 'function') return (cachedGradPatterns = null);
      patterns[keys[k]] = pat;
    }
    cachedGradCtx = ctx;
    return (cachedGradPatterns = patterns);
  } catch (e) {
    return (cachedGradPatterns = null);
  }
}

export function getMappedGradientFill(ctx, presetKey, topY, botY, fallbackColor) {
  const span = botY - topY;
  const profile = getActiveRenderProfile();
  if (span < (profile.tier === 'medium' ? 3.5 : 1.2) || profile.tier === 'low' || (state.fxQualityScale || 1.0) < 0.70) {
    return fallbackColor;
  }
  const pats = ensureCarGradientPatterns(ctx);
  const pat = pats && pats[presetKey];
  if (!pat) return fallbackColor;
  const scaleY = span / (GRAD_LUT_H - 2);
  _gradMatrix.a = 1; _gradMatrix.b = 0; _gradMatrix.c = 0;
  _gradMatrix.d = scaleY; _gradMatrix.e = 0; _gradMatrix.f = topY - scaleY;
  pat.setTransform(_gradMatrix);
  return pat;
}

// Перспективно-корректная интерполяция (1/z) поперечного сечения кузова по продольной доле t [0..1]
export function evalCarSection(C, t, out) {
  const u = MathUtil.clamp((t - C.nearFrac) / C.visibleSpanFrac, 0, 1);
  const uProj = (u * C.nearScale) / Math.max(1e-6, (1 - u) * C.farScale + u * C.nearScale);
  out.t = t;
  out.cx = MathUtil.lerp(C.cxNear, C.cxFar, uProj);
  out.cy = MathUtil.lerp(C.cyNear, C.cyFar, uProj);
  out.w = MathUtil.lerp(C.wNear, C.wFar, uProj);
  out.h = MathUtil.lerp(C.hNear, C.hFar, uProj);
  return out;
}

function evalCabinPoint(C, sideSign, u, v, outPt) {
  const tRearU = MathUtil.lerp(C.tCR, C.tRR, u), tFrontU = MathUtil.lerp(C.tCF, C.tRF, u);
  const vClamped = Math.max(v, (C.nearFrac - tRearU) / Math.max(0.001, tFrontU - tRearU));
  const t = MathUtil.lerp(tRearU, tFrontU, MathUtil.clamp(vClamped, 0, 1));
  const s = evalCarSection(C, t, _secTmpA);
  outPt.x = s.cx + sideSign * s.w * MathUtil.lerp(BODY_W_TOP, C.roofHalfFrac, u);
  outPt.y = s.cy - s.h * MathUtil.lerp(BODY_SHOULDER, ROOF_TOP, u);
  outPt.t = t;
  return outPt;
}

function evalCabinQuad(C, sideSign, u0, u1, v0R, v0F, v1F, v1R, minDt) {
  evalCabinPoint(C, sideSign, u0, v0R, _pt1);
  evalCabinPoint(C, sideSign, u0, v0F, _pt2);
  evalCabinPoint(C, sideSign, u1, v1F, _pt3);
  evalCabinPoint(C, sideSign, u1, v1R, _pt4);
  return _pt2.t > _pt1.t + minDt && _pt3.t > _pt4.t + minDt;
}

export function computeLowerFlankSpanPx(C, sideSign) {
  return sideSign * ((C.s1.cx + sideSign * C.s1.w * BODY_W_TOP) - (C.s0.cx + sideSign * C.s0.w * BODY_W_TOP));
}

function computeWheelMetrics(C, sideSign, tAxle, out) {
  if (tAxle < C.nearFrac) return ((out.valid = false), null);
  const sa = evalCarSection(C, tAxle, _secW0);
  const wheelR = Math.min(sa.h * 0.28, Math.max(0.5, sa.h * C.wheelRFrac));
  const t1 = Math.max(C.nearFrac, tAxle - C.dtWheel), t2 = Math.min(1.0, tAxle + C.dtWheel);
  const halfScale = C.dtWheel / Math.max(0.01, t2 - t1);
  const sBack = evalCarSection(C, t1, _secW1), sFront = evalCarSection(C, t2, _secW2);
  const oy = sa.cy - wheelR;

  out.saW = sa.w; out.wheelR = wheelR;
  out.ox = sa.cx + sideSign * sa.w * TIRE_OUTER_FRAC; out.oy = oy;
  out.ix = sa.cx + sideSign * sa.w * C.tireInnerFrac; out.iy = oy;
  out.uxOut = ((sFront.cx + sideSign * sFront.w * TIRE_OUTER_FRAC) - (sBack.cx + sideSign * sBack.w * TIRE_OUTER_FRAC)) * halfScale;
  out.uxIn = ((sFront.cx + sideSign * sFront.w * C.tireInnerFrac) - (sBack.cx + sideSign * sBack.w * C.tireInnerFrac)) * halfScale;
  out.uy = (sFront.cy - sBack.cy) * halfScale;
  out.valid = true;
  return out;
}

export function resetPlayerBodyLightSweep() {
  _bodyLightSweep.active = false;
}

export function computePlayerBodyLightSweep(playerWorldZ) {
  _bodyLightSweep.active = false;
  if (!getActiveRenderProfile().enableBodyLightSweep) return _bodyLightSweep;
  const absPlayerX = Math.abs(state.playerX), segments = state.segments;
  const totalSegs = segments.length, trackLength = state.trackLength;
  const centerSeg = (absPlayerX < OFF_ROAD_THRESHOLD_X && totalSegs && trackLength > 0) ? findSegment(playerWorldZ) : null;
  if (!centerSeg) return _bodyLightSweep;

  const rangeZ = SYNTHWAVE_CONFIG.bodyLightSweepRangeZ, behindPadZ = 140;
  const segSpanAhead = Math.ceil(rangeZ / SEGMENT_LENGTH) + 1;
  let bestDist = Infinity, bestSourceType = 0;
  let scanIdx = centerSeg.index === 0 ? totalSegs - 1 : centerSeg.index - 1;

  for (let offset = -1; offset <= segSpanAhead; offset++) {
    const seg = segments[scanIdx];
    if (++scanIdx >= totalSegs) scanIdx = 0;
    if (!seg || seg.lightSource === 0) continue;
    const dz = getShortestTrackDz(playerWorldZ, seg.p1.world.z, trackLength);
    if (dz >= -behindPadZ && dz <= rangeZ && (seg.lightSource > bestSourceType || (seg.lightSource === bestSourceType && dz < bestDist))) {
      bestDist = dz;
      bestSourceType = seg.lightSource;
    }
  }
  if (bestSourceType === 0) return _bodyLightSweep;

  const roadEdgeFade = absPlayerX <= 1.0 ? 1.0 : MathUtil.clamp((OFF_ROAD_THRESHOLD_X - absPlayerX) / (OFF_ROAD_THRESHOLD_X - 1.0), 0, 1);
  const phase = MathUtil.clamp((rangeZ - bestDist) / (rangeZ + behindPadZ), 0, 1);
  const intensity = MathUtil.clamp(Math.sin(phase * Math.PI) * (isWetRoadActive() ? 1.0 : 0.52) * (bestSourceType >= 2 ? 1.2 : 0.88) * roadEdgeFade, 0, 1);
  _bodyLightSweep.active = intensity > 0.04;
  _bodyLightSweep.phase = phase;
  _bodyLightSweep.sourceType = bestSourceType;
  _bodyLightSweep.intensity = intensity;
  return _bodyLightSweep;
}

function fillPanelSlice(ctx, sStart, yStart, hwStart, sEnd, yEnd, hwEnd, t0, t1, color) {
  const cx0 = MathUtil.lerp(sStart.cx, sEnd.cx, t0), cy0 = MathUtil.lerp(yStart, yEnd, t0), hw0 = MathUtil.lerp(hwStart, hwEnd, t0);
  const cx1 = MathUtil.lerp(sStart.cx, sEnd.cx, t1), cy1 = MathUtil.lerp(yStart, yEnd, t1), hw1 = MathUtil.lerp(hwStart, hwEnd, t1);
  fillQuad(ctx, cx0 - hw0, cy0, cx0 + hw0, cy0, cx1 + hw1, cy1, cx1 - hw1, cy1, color);
}

function drawSweepPanel(ctx, p, pStart, pEnd, sStart, hStart, wStartFrac, sEnd, hEnd, wEndFrac, halfW) {
  if (p < pStart || p > pEnd) return;
  const localT = MathUtil.clamp((p - pStart) / (pEnd - pStart), 0, 1);
  const effInt = _bodyLightSweep.intensity * (0.38 + 0.62 * Math.sin(localT * Math.PI));
  if (effInt <= 0.03) return;
  const pal = SWEEP_PALETTES[_bodyLightSweep.sourceType] || SWEEP_PALETTES[1];
  const idx = MathUtil.clamp(Math.round(effInt * SWEEP_COLOR_STEPS), 1, SWEEP_COLOR_STEPS);
  const yStart = sStart.cy - sStart.h * hStart, yEnd = sEnd.cy - sEnd.h * hEnd;
  const hwStart = sStart.w * wStartFrac, hwEnd = sEnd.w * wEndFrac;
  const h0 = MathUtil.clamp(localT - halfW * 1.65, 0, 1), h1 = MathUtil.clamp(localT + halfW * 1.65, 0, 1);
  if (h1 - h0 >= 0.02) fillPanelSlice(ctx, sStart, yStart, hwStart, sEnd, yEnd, hwEnd, h0, h1, pal[1][idx]);
  const a0 = MathUtil.clamp(localT - halfW * 0.72, 0, 1), a1 = MathUtil.clamp(localT + halfW * 0.72, 0, 1);
  if (a1 - a0 >= 0.015) fillPanelSlice(ctx, sStart, yStart, hwStart, sEnd, yEnd, hwEnd, a0, a1, pal[0][idx]);
}

export function renderPlayerBodyLightSweep(ctx, C, opts) {
  if (!opts.isPlayer || opts.isParkedDetach || !_bodyLightSweep.active || C.wNear < 26 || !getActiveRenderProfile().enableBodyLightSweep) return;
  const p = _bodyLightSweep.phase, prevComp = ctx.globalCompositeOperation;
  if (prevComp !== 'screen') ctx.globalCompositeOperation = 'screen';
  drawSweepPanel(ctx, p, 0.00, 0.28, C.s1, BODY_SHOULDER, 0.42, C.sCabinFront, BODY_SHOULDER, 0.42, 0.18);
  drawSweepPanel(ctx, p, 0.22, 0.44, C.sCabinFront, GLASS_BOT, 0.35, C.sRoofFront, GLASS_TOP, C.innerGlassRoofFrac, 0.20);
  drawSweepPanel(ctx, p, 0.38, 0.68, C.sRoofFront, ROOF_TOP, C.roofHalfFrac * 0.94, C.sRoofRear, ROOF_TOP, C.roofHalfFrac * 0.94, 0.19);
  drawSweepPanel(ctx, p, 0.62, 0.86, C.sRoofRear, GLASS_TOP, C.innerGlassRoofFrac, C.sCabinRear, GLASS_BOT, 0.35, 0.20);
  drawSweepPanel(ctx, p, 0.80, 1.00, C.sCabinRear, BODY_SHOULDER, 0.42, C.s0, BODY_SHOULDER, 0.42, 0.22);
  if (prevComp !== 'screen') ctx.globalCompositeOperation = prevComp;
}

export function renderCarShadow(ctx, C, isSilhouetteLod) {
  const s0 = C.s0, s1 = C.s1, shadowHalfW = 0.505;
  const invSpan = 1 / Math.max(0.25, C.visibleSpanFrac);
  const axisDx = (s1.cx - s0.cx) * invSpan;
  const axisDy = Math.min(-Math.max(1.2, s1.h * 0.18), (s1.cy - s0.cy) * invSpan);
  const rearFactor = C.showRearPanel ? 1 : 0, baseRearExt = rearFactor * 0.10, baseFrontExt = 0.12;
  const rearBaseW = s0.w * (C.showRearPanel ? 1.02 : 1.0), frontBaseW = s1.w * 1.01;
  const profile = getActiveRenderProfile();

  if (!isSilhouetteLod && state.settings.lightStyle === 'soft' && profile.enableSoftShadows) {
    const layers = C.wNear >= (profile.tier === 'ultra' ? 0 : 24) ? SOFT_SHADOW_LAYERS : SOFT_SHADOW_FAR_LAYERS;
    for (let l = 0; l < layers.length; l++) {
      const [wPad, rPad, fPad, round, color] = layers[l];
      const hwN = rearBaseW * (shadowHalfW + wPad), hwF = frontBaseW * (shadowHalfW + wPad);
      const rExt = rearFactor * (baseRearExt + rPad), fExt = baseFrontExt + fPad;
      const rCx = s0.cx - axisDx * rExt, rY = s0.cy - axisDy * rExt;
      const fCx = s1.cx + axisDx * fExt, fY = s1.cy + axisDy * fExt;
      fillRoundedQuad(ctx, rCx - hwN, rY, rCx + hwN, rY, fCx + hwF, fY, fCx - hwF, fY, round, color);
    }
    return;
  }
  const rCx = s0.cx - axisDx * baseRearExt, rY = s0.cy - axisDy * baseRearExt;
  const fCx = s1.cx + axisDx * baseFrontExt, fY = s1.cy + axisDy * baseFrontExt;
  fillSectionQuad(ctx, { cx: rCx }, rearBaseW * shadowHalfW, rY, { cx: fCx }, frontBaseW * shadowHalfW, fY, 'rgba(7, 2, 18, 0.44)');
}

export function renderWheelTread(ctx, C, sideSign, tAxle) {
  const m = computeWheelMetrics(C, sideSign, tAxle, _wheelTreadSlot);
  if (!m) return;
  const profile = getActiveRenderProfile(), isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const drawCaps = !profile.fastCarWheels && C.wNear >= (isUltra ? 0 : (midLodW > 0 ? midLodW : 14));
  const H = Math.hypot(m.uy, m.wheelR), cosExt = m.uy / Math.max(1e-4, H);
  let topOutX = m.ox - m.uxOut * cosExt, botOutX = m.ox + m.uxOut * cosExt;
  let topInX = m.ix - m.uxIn * cosExt, botInX = m.ix + m.uxIn * cosExt;
  const treadW = Math.abs(botOutX - botInX), minTreadW = Math.min(0.9, m.saW * 0.16);
  if (treadW < minTreadW) {
    const pad = (minTreadW - treadW) * 0.5 * sideSign;
    botOutX += pad; botInX -= pad; topOutX += pad; topInX -= pad;
  }
  if (drawCaps && (profile.tier === 'high' || isUltra) && Math.abs(m.uxIn) > (isUltra ? 0.65 : 0.85)) {
    ctx.fillStyle = '#07050e';
    ctx.beginPath();
    traceProjectedLut(ctx, m.ix, m.iy, m.uxIn, m.uy, m.wheelR, 1.0, WHEEL_OCT_LUT);
    ctx.fill();
  }
  fillQuad(ctx, topInX, m.iy - H, topOutX, m.oy - H, botOutX, m.oy + H, botInX, m.iy + H, C.wNear < 26 ? '#171326' : '#0b0816');
  if (drawCaps && Math.abs(m.uxOut) > (isUltra ? 0.65 : 0.95)) {
    ctx.fillStyle = '#100c1c';
    ctx.beginPath();
    traceProjectedLut(ctx, m.ox, m.oy, m.uxOut, m.uy, m.wheelR, 1.0, WHEEL_OCT_LUT);
    ctx.fill();
  }
}

export function renderSideWheelsAndArches(ctx, C, opts, sideSign, flankSpanPx) {
  const profile = getActiveRenderProfile(), isUltra = profile.tier === 'ultra', fastWheels = Boolean(profile.fastCarWheels);
  if ((!isUltra && C.wNear < profile.carSilhouetteLodW) || flankSpanPx <= (fastWheels ? 0.75 : 0.35)) return;
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const fullDetail = opts.isPlayer || isUltra || midLodW <= 0 || C.wNear >= midLodW;
  const minEffUx = isUltra ? 0.35 : 0.45, maxFlankRx = flankSpanPx * 0.24;

  let validCount = 0;
  for (let a = 0; a < 2; a++) {
    const slot = _axleSlots[a];
    if (!computeWheelMetrics(C, sideSign, a === 0 ? C.tAxleFar : C.tAxleNear, slot)) continue;
    const uxSign = slot.uxOut < 0 ? -1 : (slot.uxOut > 0 ? 1 : (C.lateralDeltaX >= 0 ? 1 : -1));
    const effUxMag = Math.max(Math.abs(slot.uxOut), Math.min(maxFlankRx, slot.wheelR * 0.38));
    if (effUxMag < minEffUx) { slot.valid = false; continue; }
    slot.effUxMag = effUxMag; slot.effUx = uxSign * effUxMag; validCount++;
  }
  if (validCount === 0) return;

  if (!fullDetail) {
    fillAxleBatch(ctx, '#100c1c', 1.0, C.wNear < 32 ? WHEEL_HEX_LUT : WHEEL_OCT_LUT);
    return;
  }

  const archLut = C.isVan ? ARCH_LUT_VAN : (C.wheelRFrac < 0.213 ? ARCH_LUT_SEDAN : ARCH_LUT_SPORT);
  fillAxleBatch(ctx, '#05030a', 1.0, archLut);
  const prevAlpha = ctx.globalAlpha;

  if (!fastWheels && C.wNear > 14) {
    const wFade = MathUtil.clamp((C.wNear - 14) / 14, 0, 1);
    const xs = archLut.x, ys = archLut.y, rimScale = (ARCH_RADIUS_LOCAL + 0.03) / ARCH_RADIUS_LOCAL;
    ctx.strokeStyle = MathUtil.shadeHex(opts.primary, 1.12);
    for (let a = 0; a < 2; a++) {
      const m = _axleSlots[a];
      const alpha = m.valid ? wFade * MathUtil.clamp((m.effUxMag - 0.9) / 1.2, 0, 1) : 0;
      if (alpha <= 0.01) continue;
      ctx.globalAlpha = prevAlpha * alpha;
      ctx.lineWidth = MathUtil.clamp(m.wheelR * 0.068, 0.65, 1.5);
      const rUx = m.effUx * rimScale, rUy = m.uy * rimScale, rWr = m.wheelR * rimScale;
      ctx.beginPath();
      ctx.moveTo(m.ox + rUx * xs[1], m.oy + rUy * xs[1] - rWr * ys[1]);
      for (let i = 2; i <= archLut.count - 2; i++) ctx.lineTo(m.ox + rUx * xs[i], m.oy + rUy * xs[i] - rWr * ys[i]);
      ctx.stroke();
    }
    ctx.globalAlpha = prevAlpha;
  }

  fillAxleBatch(ctx, '#141022', 1.0, fastWheels ? WHEEL_OCT_LUT : WHEEL_DODEC_LUT);
  const rimLut = fastWheels ? WHEEL_HEX_LUT : WHEEL_OCT_LUT;
  for (let a = 0; a < 2; a++) {
    const m = _axleSlots[a];
    if (!m.valid) continue;
    const rimAlpha = MathUtil.clamp((m.effUxMag - 0.35) / 0.85, 0, 1) * MathUtil.clamp((m.wheelR - 0.85) / 1.35, 0, 1);
    if (rimAlpha <= 0.02) continue;
    ctx.globalAlpha = prevAlpha * rimAlpha;
    ctx.fillStyle = '#9aa5b1';
    ctx.beginPath();
    traceProjectedLut(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 0.56, rimLut);
    ctx.fill();
    const hubAlpha = !fastWheels ? rimAlpha * MathUtil.clamp((m.effUxMag - 1.1) / 1.4, 0, 1) * MathUtil.clamp((m.wheelR - 2.2) / 2.2, 0, 1) : 0;
    if (hubAlpha > 0.02) {
      ctx.globalAlpha = prevAlpha * hubAlpha;
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      traceProjectedLut(ctx, m.ox, m.oy, m.effUx, m.uy, m.wheelR, 0.22, WHEEL_HEX_LUT);
      ctx.fill();
    }
  }
  ctx.globalAlpha = prevAlpha;
}

export function renderLowerFlank(ctx, C, opts, sideSign, flankSpanPx, isSilhouetteLod) {
  if (flankSpanPx <= 0.35) return;
  const s0 = C.s0, s1 = C.s1, profile = getActiveRenderProfile(), isLowTier = profile.tier === 'low';
  if (isSilhouetteLod) {
    fillFlankStripe(ctx, s0, s1, sideSign, BODY_W_BOT, C.bodyClearance, BODY_W_TOP, BODY_SHOULDER, C.flankUpperColor);
    return;
  }

  fillFlankStripe(ctx, s0, s1, sideSign, BODY_W_BOT, C.bodyClearance, BODY_W_MID, BODY_MID, C.flankLowerColor);
  fillFlankStripe(ctx, s0, s1, sideSign, BODY_W_MID, BODY_MID, BODY_W_TOP, BODY_SHOULDER, C.flankUpperColor);

  if (flankSpanPx > 0.75) {
    const sRearBumper = evalCarSection(C, Math.max(MathUtil.clamp(C.tAxleNear - C.dtWheel * 1.04, 0.04, 0.11), C.nearFrac), _secTmpA);
    const sFrontBumper = evalCarSection(C, Math.max(MathUtil.clamp(C.tAxleFar + C.dtWheel * 1.04, 0.89, 0.96), C.nearFrac), _secTmpB);
    const drawRear = sRearBumper.t > s0.t + 0.004, drawFront = s1.t > sFrontBumper.t + 0.004;
    if (drawRear || drawFront) {
      ctx.fillStyle = '#151124';
      ctx.beginPath();
      if (drawRear) traceFlankQuad(ctx, s0, sRearBumper, sideSign, BODY_W_BOT, C.bodyClearance, BODY_W_BUMPER_TOP, C.bumperTop);
      if (drawFront) traceFlankQuad(ctx, sFrontBumper, s1, sideSign, BODY_W_BOT, C.bodyClearance, BODY_W_BUMPER_TOP, C.bodyClearance + (opts.dir === -1 ? 0.13 : 0.12));
      ctx.fill();
    }
  }

  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  if (!opts.isPlayer && midLodW > 0 && C.wNear < midLodW) return;

  if (!isLowTier && C.wNear >= 14) {
    strokeLine(ctx, s0.cx + sideSign * s0.w * BODY_W_BOT, s0.cy - s0.h * C.bodyClearance, s1.cx + sideSign * s1.w * BODY_W_BOT, s1.cy - s1.h * C.bodyClearance, MathUtil.shadeHex(opts.secondary, 1.18), MathUtil.clamp(C.wNear * 0.009, 0.9, 3.5));
  }

  const sideDmg = opts.isPlayer && C.wNear >= 24 && C.flankVisibility > 0.14 ? (sideSign < 0 ? opts.leftDamageLevel : opts.rightDamageLevel) : 0;
  if (sideDmg >= 1) {
    const sA = evalCarSection(C, Math.max(C.nearFrac, 0.30), _secTmpA);
    const sB = evalCarSection(C, Math.max(C.nearFrac, sideDmg >= 2 ? 0.72 : 0.56), _secTmpB);
    if (sB.t > sA.t + 0.03) {
      strokeLine(ctx, sA.cx + sideSign * sA.w * BODY_W_MID, sA.cy - sA.h * 0.44, sB.cx + sideSign * sB.w * BODY_W_MID, sB.cy - sB.h * 0.46, 'rgba(220, 228, 242, 0.42)', MathUtil.clamp(C.wNear * 0.012, 1.0, 4.0));
      if (sideDmg >= 2) {
        strokeLine(ctx, sA.cx + sideSign * sA.w * BODY_W_BUMPER_TOP, sA.cy - sA.h * 0.40, sB.cx + sideSign * sB.w * BODY_W_BUMPER_TOP, sB.cy - sB.h * 0.42, 'rgba(28, 4, 16, 0.55)', MathUtil.clamp(C.wNear * 0.010, 1.0, 3.5));
      }
    }
  }

  if (!isLowTier || opts.isPlayer) {
    strokeLine(ctx, s0.cx + sideSign * s0.w * BODY_W_TOP, s0.cy - s0.h * BODY_SHOULDER, s1.cx + sideSign * s1.w * BODY_W_TOP, s1.cy - s1.h * BODY_SHOULDER, MathUtil.shadeHex(opts.primary, 1.15), MathUtil.clamp(C.wNear * 0.011, 1.0, 4.0));
  }
}

export function renderCabinFlankAndWindow(ctx, C, opts, sideSign, isSilhouetteLod) {
  if (C.nearFrac >= C.tCF) return;
  const sCR = C.sCabinRear, sCF = C.sCabinFront, sRF = C.sRoofFront, sRR = C.sRoofRear;
  const cAx = sCR.cx + sideSign * sCR.w * BODY_W_TOP, cAy = sCR.cy - sCR.h * BODY_SHOULDER;
  const cBx = sCF.cx + sideSign * sCF.w * BODY_W_TOP, cBy = sCF.cy - sCF.h * BODY_SHOULDER;
  const cCx = sRF.cx + sideSign * sRF.w * C.roofHalfFrac, cCy = sRF.cy - sRF.h * ROOF_TOP;
  const cDx = sRR.cx + sideSign * sRR.w * C.roofHalfFrac, cDy = sRR.cy - sRR.h * ROOF_TOP;

  if (sideSign * ((cBx - cAx) * (cDy - cAy) - (cBy - cAy) * (cDx - cAx)) >= -0.5) return;
  fillQuad(ctx, cAx, cAy, cBx, cBy, cCx, cCy, cDx, cDy, C.flankUpperColor);
  if (isSilhouetteLod) return;

  const uBot = 0.16, uTop = 0.84, vRear = C.isVan ? 0.09 : 0.16, vFront = C.isVan ? 0.91 : 0.83;
  if (!evalCabinQuad(C, sideSign, uBot, uTop, vRear, vFront, vFront, vRear, 0.025)) return;

  const profile = getActiveRenderProfile(), isLowTier = profile.tier === 'low', isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const sideDetailMinW = isUltra ? 4 : (midLodW > 0 ? midLodW : 14);
  const useGrad = !isLowTier && (opts.isPlayer || isUltra || C.wNear >= (isUltra ? 0 : (midLodW > 0 ? midLodW : 22)));
  const fallbackCol = opts.dir === -1 ? '#1b4965' : '#162647';
  const glassFill = useGrad
    ? getMappedGradientFill(ctx, opts.dir === -1 ? 'sideOncoming' : 'sideSameDir', Math.min(_pt4.y, _pt3.y), Math.max(_pt1.y, _pt2.y), fallbackCol)
    : fallbackCol;
  fillQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y, glassFill);
  if (!opts.isPlayer && C.wNear < sideDetailMinW) return;

  if (!isLowTier || opts.isPlayer) {
    const glareFade = opts.isPlayer ? 1 : MathUtil.clamp((C.wNear - sideDetailMinW) / (isUltra ? 5 : 9), 0, 1);
    if (glareFade > 0.02 && evalCabinQuad(C, sideSign, uBot, uTop, MathUtil.lerp(vRear, vFront, 0.24), MathUtil.lerp(vRear, vFront, 0.44), MathUtil.lerp(vRear, vFront, 0.55), MathUtil.lerp(vRear, vFront, 0.35), 0.008)) {
      const prevAlpha = ctx.globalAlpha;
      if (glareFade < 0.999) ctx.globalAlpha = prevAlpha * glareFade;
      fillQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y, 'rgba(210, 244, 255, 0.36)');
      ctx.globalAlpha = prevAlpha;
    }
  }

  if (opts.type !== 'coupe') {
    const pillarFracs = C.isVan ? PILLARS_VAN : PILLARS_SEDAN, halfPV = C.isVan ? 0.028 : 0.034;
    ctx.fillStyle = C.flankUpperColor;
    ctx.beginPath();
    let hasPillar = false;
    for (let p = 0; p < pillarFracs.length; p++) {
      const vc = MathUtil.lerp(vRear, vFront, pillarFracs[p]);
      if (evalCabinQuad(C, sideSign, uBot - 0.015, uTop + 0.015, vc - halfPV, vc + halfPV, vc + halfPV, vc - halfPV, 0.004)) {
        traceQuad(ctx, _pt1.x, _pt1.y, _pt2.x, _pt2.y, _pt3.x, _pt3.y, _pt4.x, _pt4.y);
        hasPillar = true;
      }
    }
    if (hasPillar) ctx.fill();
  }
}

// Аналитическое отсечение луча трещины заднего стекла по трапеции окна без ctx.clip()
function traceClippedGlassCrackRay(ctx, ix, iy, ex, ey, botL, botR, botY, topL, topR, topY) {
  const minY = Math.min(topY, botY) + 0.8, maxY = Math.max(topY, botY) - 0.8;
  if (maxY <= minY) return;
  let tx = ex, ty = ey;
  if (ty < minY && ty < iy - 1e-3) { tx = ix + (tx - ix) * ((minY - iy) / (ty - iy)); ty = minY; }
  else if (ty > maxY && ty > iy + 1e-3) { tx = ix + (tx - ix) * ((maxY - iy) / (ty - iy)); ty = maxY; }

  const spanY = topY - botY;
  const vImp = Math.abs(spanY) > 1e-3 ? (iy - botY) / spanY : 0.42;
  const vEnd = Math.abs(spanY) > 1e-3 ? (ty - botY) / spanY : 0.42;
  const lImp = MathUtil.lerp(botL, topL, vImp) + 0.8, rImp = MathUtil.lerp(botR, topR, vImp) - 0.8;
  const lEnd = MathUtil.lerp(botL, topL, vEnd) + 0.8, rEnd = MathUtil.lerp(botR, topR, vEnd) - 0.8;

  if (tx < lEnd && ix > lImp) {
    const sX = (ix - lImp) / Math.max(1e-4, (ix - lImp) + (lEnd - tx));
    tx = ix + (tx - ix) * sX; ty = iy + (ty - iy) * sX;
  } else if (tx > rEnd && ix < rImp) {
    const sX = (rImp - ix) / Math.max(1e-4, (rImp - ix) + (tx - rEnd));
    tx = ix + (tx - ix) * sX; ty = iy + (ty - iy) * sX;
  }
  ctx.moveTo(ix, iy);
  ctx.lineTo(tx, ty);
}

export function renderNearGlassAndDeck(ctx, C, opts, isSilhouetteLod) {
  const s0 = C.s0, sCR = C.sCabinRear, sRR = C.sRoofRear;
  const profile = getActiveRenderProfile(), isLowTier = profile.tier === 'low', isUltra = profile.tier === 'ultra';
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const nearGlareMinW = isUltra ? 4.5 : (midLodW > 0 ? midLodW : 18);

  if (C.nearFrac < C.tRR) {
    fillSectionQuad(ctx, sCR, sCR.w * BODY_W_TOP, sCR.cy - sCR.h * BODY_SHOULDER, sRR, sRR.w * C.roofHalfFrac, sRR.cy - sRR.h * ROOF_TOP, C.pillarFrameColor);

    const glassBotY = sCR.cy - sCR.h * GLASS_BOT, glassTopY = sRR.cy - sRR.h * GLASS_TOP;
    const hwBot = sCR.w * 0.375, hwTop = sRR.w * C.innerGlassRoofFrac;
    const fallbackCol = opts.dir === -1 ? '#0077b6' : '#1d4e89';
    const useGrad = !isLowTier && (isUltra || !isSilhouetteLod) && (opts.isPlayer || isUltra || C.wNear >= (isUltra ? 0 : (midLodW > 0 ? midLodW : 22)));
    const glassFill = useGrad
      ? getMappedGradientFill(ctx, opts.dir === -1 ? 'nearOncoming' : 'nearSameDir', glassTopY, glassBotY, fallbackCol)
      : fallbackCol;
    fillSectionQuad(ctx, sCR, hwBot, glassBotY, sRR, hwTop, glassTopY, glassFill);

    if ((isUltra || !isSilhouetteLod) && (opts.isPlayer || (!isLowTier && C.wNear >= nearGlareMinW))) {
      const glareFade = opts.isPlayer ? 1 : MathUtil.clamp((C.wNear - nearGlareMinW) / (isUltra ? 5.5 : 10), 0, 1);
      if (glareFade > 0.02) {
        const gl = MathUtil.clamp(opts.yaw * 0.35, -0.14, 0.14);
        const yBot = sCR.cy - sCR.h * (GLASS_BOT + 0.015), yTop = sRR.cy - sRR.h * (GLASS_TOP - 0.015);
        const prevAlpha = ctx.globalAlpha;
        if (glareFade < 0.999) ctx.globalAlpha = prevAlpha * glareFade;
        fillQuad(ctx, sCR.cx + sCR.w * (-0.11 + gl), yBot, sCR.cx + sCR.w * (0.07 + gl), yBot, sRR.cx + sRR.w * (0.03 + gl), yTop, sRR.cx + sRR.w * (-0.09 + gl), yTop, opts.dir === -1 ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 224, 178, 0.34)');
        ctx.globalAlpha = prevAlpha;
      }
    }

    if (opts.isPlayer && opts.visualDamageLevel >= 1 && C.wNear > 22) {
      const crackLeft = opts.spoilerDamageSide !== 0 ? opts.spoilerDamageSide < 0 : (opts.leftDamageLevel >= opts.rightDamageLevel);
      const ix = sCR.cx + (crackLeft ? -0.18 : 0.18) * sCR.w, iy = MathUtil.lerp(glassBotY, glassTopY, 0.42);
      ctx.strokeStyle = 'rgba(220, 245, 255, 0.78)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      const rayCount = Math.min(REAR_GLASS_CRACK_RAYS.length, 2 + opts.visualDamageLevel);
      for (let r = 0; r < rayCount; r++) {
        const ray = REAR_GLASS_CRACK_RAYS[r];
        traceClippedGlassCrackRay(ctx, ix, iy, ix + ray[0] * sCR.w, iy + ray[1] * sCR.h, sCR.cx - hwBot, sCR.cx + hwBot, glassBotY, sRR.cx - hwTop, sRR.cx + hwTop, glassTopY);
      }
      ctx.stroke();
    }
  }

  if (C.nearFrac < C.tCR) {
    const deckY0 = s0.cy - s0.h * BODY_SHOULDER, deckY1 = sCR.cy - sCR.h * BODY_SHOULDER;
    fillSectionQuad(ctx, s0, s0.w * BODY_W_TOP, deckY0, sCR, sCR.w * BODY_W_TOP, deckY1, C.deckColor);

    if (opts.isPlayer && opts.visualDamageLevel >= 1 && C.wNear > 24) {
      if (opts.rearDamageLevel >= 1) {
        const dentSide = opts.spoilerDamageSide !== 0 ? opts.spoilerDamageSide : (opts.leftDamageLevel >= opts.rightDamageLevel ? -1 : 1);
        const dInX0 = s0.cx + dentSide * s0.w * 0.04, dOutX0 = s0.cx + dentSide * s0.w * 0.24;
        const dMidX = MathUtil.lerp(s0.cx, sCR.cx, 0.55) + dentSide * sCR.w * 0.16, deckMidY = MathUtil.lerp(deckY0, deckY1, 0.52);
        fillQuad(ctx, dInX0, deckY0, dOutX0, deckY0, dMidX, deckMidY, dInX0 + dentSide * s0.w * 0.04, deckMidY, 'rgba(34, 4, 18, 0.36)');
        strokeLine(ctx, dOutX0, deckY0, dMidX, deckMidY, 'rgba(255, 195, 220, 0.34)', 1.0);
      }
      const scrY = MathUtil.lerp(deckY0, deckY1, 0.65);
      if (opts.leftDamageLevel >= 1 || opts.visualDamageLevel >= 1) strokeLine(ctx, s0.cx - s0.w * 0.36, deckY0, sCR.cx - sCR.w * 0.28, scrY, 'rgba(225, 232, 244, 0.36)', 1.1);
      if (opts.rightDamageLevel >= 1 || opts.visualDamageLevel >= 2) strokeLine(ctx, s0.cx + s0.w * 0.36, deckY0, sCR.cx + sCR.w * 0.28, scrY, 'rgba(225, 232, 244, 0.36)', 1.1);
    }
  }
}