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
  MAX_SPEED,
  OFF_ROAD_THRESHOLD_X,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil, getShortestTrackDz } from './utils.js';
import { state, isWetRoadActive, getActiveRenderProfile } from './state.js';
import {
  MIN_CAR_CAM_Z,
  WET_STREAK_TYPE,
  sampleRoadAtZ,
  beginHorizonClip,
  fillQuad,
  queueWetStreak,
  flushWetStreaks
} from './renderCore.js';
import {
  CAR_BODY_PROFILES,
  BODY_SHOULDER,
  GLASS_BOT,
  GLASS_TOP,
  ROOF_TOP,
  BODY_W_TOP,
  TIRE_OUTER_FRAC,
  CAR_SILHOUETTE_LOD_W,
  createSectionSlot,
  evalCarSection,
  computeLowerFlankSpanPx,
  getMappedGradientFill,
  resetPlayerBodyLightSweep,
  computePlayerBodyLightSweep,
  renderPlayerBodyLightSweep,
  renderCarShadow,
  renderWheelTread,
  renderSideWheelsAndArches,
  renderLowerFlank,
  renderCabinFlankAndWindow,
  renderNearGlassAndDeck
} from './renderCarBody.js';
import { renderCarNearPanel } from './renderCarPanel.js';

// Кэши производных оттенков кузова по базовым цветам (0 вызовов shadeHex и 0 аллокаций строк в кадре)
const primaryShadesCache = new Map();
const secondaryShadeCache = new Map();

function getPrimaryShades(hex) {
  let entry = primaryShadesCache.get(hex);
  if (!entry) {
    entry = {
      upper: MathUtil.shadeHex(hex, 0.88),
      roof: MathUtil.shadeHex(hex, 1.18),
      deck: MathUtil.shadeHex(hex, 1.04),
      pillar: MathUtil.shadeHex(hex, 0.94)
    };
    primaryShadesCache.set(hex, entry);
  }
  return entry;
}

function getSecondaryShade(hex) {
  let shade = secondaryShadeCache.get(hex);
  if (shade === undefined) {
    shade = MathUtil.shadeHex(hex, 0.88);
    secondaryShadeCache.set(hex, shade);
  }
  return shade;
}

function fillCenteredQuad(ctx, sA, hwA, yA, sB, hwB, yB, color) {
  fillQuad(ctx, sA.cx - hwA, yA, sA.cx + hwA, yA, sB.cx + hwB, yB, sB.cx - hwB, yB, color);
}

// Переиспользуемые мономорфные буферы проекции, сечений кузова и параметров рендера (0 аллокаций в кадре)
const _nearSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };
const _farSample = { camZ: 0, scale: 0, roadCenterX: 0, roadY: 0, clipY: LOGICAL_HEIGHT };

const _carCtx = {
  nearFrac: 0, visibleSpanFrac: 1, nearScale: 1, farScale: 1,
  cxNear: 0, cyNear: 0, wNear: 0, hNear: 0,
  cxFar: 0, cyFar: 0, wFar: 0, hFar: 0,
  isVan: false, bodyClearance: 0.22, bumperTop: 0.35,
  tCR: 0, tRR: 0, tRF: 0, tCF: 0,
  roofHalfFrac: 0.3, innerGlassRoofFrac: 0.24,
  tAxleNear: 0.22, tAxleFar: 0.82, dtWheel: 0.086, wheelRFrac: 0.215, tireInnerFrac: 0.32,
  showRearPanel: true, lateralDeltaX: 0, hiddenFlankSign: -1, visibleFlankSign: 1,
  flankVisibility: 0, visibleFlankSpanPx: 0, showVisibleFlank: false,
  flankLowerColor: '', flankUpperColor: '', roofColor: '', deckColor: '', pillarFrameColor: '',
  s0: createSectionSlot(),
  saNearAxle: createSectionSlot(),
  sCabinRear: createSectionSlot(),
  sRoofRear: createSectionSlot(),
  sRoofFront: createSectionSlot(),
  sCabinFront: createSectionSlot(),
  s1: createSectionSlot()
};

const _trafficCarOpts = {
  isPlayer: false, isParkedDetach: false, isRival: false,
  type: 'sport', dir: 1, w: 0.185, h: 0.96, lenZ: PLAYER_LEN_Z,
  primary: '#00e5ff', secondary: '#0077b6',
  worldX: 0, centerZ: 0, camZ: 0, distRatio: 0, yaw: 0,
  screenShiftX: 0, verticalOffset: 0, useFallback: false,
  braking: false, reversing: false, damagedByPlayer: false, highBeamFlashing: false,
  turnSignal: 0, signalElapsed: 0, name: '', num: '',
  isTotalWreck: false,
  leftLightBroken: false, rightLightBroken: false, leftLightFlicker: false, rightLightFlicker: false,
  brokenStopSide: -1,
  leftRevBroken: false, rightRevBroken: false, leftRevCracked: false, rightRevCracked: false,
  visualDamageLevel: 0, leftDamageLevel: 0, rightDamageLevel: 0, rearDamageLevel: 0, frontDamageLevel: 0,
  spoilerDamageSide: 0, spoilerStage: 0, onAfterHood: null,
  showExhaustFlame: false, isSlipstreamingFlame: false, showBackfireFlame: false
};

const _playerCarOpts = { ..._trafficCarOpts, isPlayer: true };

function fillFallbackRoadSample(targetCamZ, out) {
  const safeZ = Math.max(MIN_CAR_CAM_Z, targetCamZ);
  const scale = state.activeCameraDepth / safeZ;
  out.camZ = safeZ;
  out.scale = scale;
  out.roadCenterX = (state.logicalWidth * 0.5) - scale * (state.playerX - state.cameraLagX) * ROAD_WIDTH * PROJ_HALF_WIDTH;
  out.roadY = (LOGICAL_HEIGHT * 0.5) + state.cameraPitch + scale * CAMERA_HEIGHT * (LOGICAL_HEIGHT * 0.5);
  out.clipY = LOGICAL_HEIGHT;
  return out;
}

/**
 * Перспективная 3D-отрисовка кузова автомобиля (трафик, соперники и машина игрока).
 */
export function render3DCar(ctx, opts) {
  const LOGICAL_WIDTH = state.logicalWidth;
  const trackLength = state.trackLength;
  const lenZ = opts.lenZ || PLAYER_LEN_Z;
  const halfLen = lenZ * 0.5;
  if (opts.camZ + halfLen <= MIN_CAR_CAM_Z) return;

  const profile = getActiveRenderProfile();
  const isLowTier = profile.tier === 'low', isUltra = profile.tier === 'ultra';
  const isActivePlayer = opts.isPlayer && !opts.isParkedDetach;
  const distRatio = opts.distRatio || 0;
  const horizonFade = (!isActivePlayer && distRatio > 0.86) ? MathUtil.clamp((1 - distRatio) / 0.14, 0, 1) : 1;
  if (horizonFade <= 0.01) return;

  const effectiveNearOffset = Math.min(halfLen, Math.max(-halfLen, opts.camZ - MIN_CAR_CAM_Z));
  const nearFrac = (halfLen - effectiveNearOffset) / lenZ;
  const visibleSpanFrac = Math.max(0.02, 1 - nearFrac);

  const zNear = MathUtil.wrap(opts.centerZ - effectiveNearOffset, trackLength);
  const zFar = MathUtil.wrap(opts.centerZ + halfLen, trackLength);
  const near = sampleRoadAtZ(zNear, _nearSample) || (opts.useFallback ? fillFallbackRoadSample(opts.camZ - effectiveNearOffset, _nearSample) : null);
  const far = sampleRoadAtZ(zFar, _farSample) || (opts.useFallback ? fillFallbackRoadSample(opts.camZ + halfLen, _farSample) : null);
  if (!near || !far || near.scale <= 0 || far.scale <= 0) return;

  const carYaw = opts.yaw || 0;
  const hasYaw = Math.abs(carYaw) > 1e-4;
  const yawCos = hasYaw ? Math.cos(carYaw) : 1;
  const yawSlope = hasYaw ? Math.tan(carYaw) : 0;
  const nearWorldX = hasYaw ? (opts.worldX - effectiveNearOffset * yawSlope) : opts.worldX;
  const farWorldX = hasYaw ? (opts.worldX + halfLen * yawSlope) : opts.worldX;

  const baseWNear = opts.w * near.scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const baseWFar = opts.w * far.scale * ROAD_WIDTH * PROJ_HALF_WIDTH;
  const shiftX = opts.screenShiftX || 0, shiftY = opts.verticalOffset || 0;

  const cxNear = near.roadCenterX + near.scale * nearWorldX * PROJ_HALF_WIDTH + shiftX;
  const cyNear = near.roadY + shiftY;
  const wNear = baseWNear * yawCos, hNear = baseWNear * 0.58 * opts.h;

  const cxFar = far.roadCenterX + far.scale * farWorldX * PROJ_HALF_WIDTH + shiftX;
  const cyFar = far.roadY + shiftY;
  const wFar = baseWFar * yawCos, hFar = baseWFar * 0.58 * opts.h;

  if (wNear < 2.2 || Math.max(cxNear + wNear, cxFar + wFar) < -48 || Math.min(cxNear - wNear, cxFar - wFar) > LOGICAL_WIDTH + 48) {
    return;
  }

  const silLodW = profile.carSilhouetteLodW || CAR_SILHOUETTE_LOD_W;
  const midLodW = profile.carMidLodW !== undefined ? profile.carMidLodW : 22;
  const isSilhouetteLod = !opts.isPlayer && !isUltra && wNear < silLodW;
  const isMidLod = !opts.isPlayer && !isUltra && midLodW > 0 && wNear < midLodW;

  const labelPadTop = (!opts.isPlayer && opts.isRival && !isSilhouetteLod && wNear > 26) ? 18 : 0;
  const approxTopY = Math.min(cyNear - hNear * 1.18, cyFar - hFar * 1.18) - labelPadTop;
  const approxBotY = Math.max(cyNear + hNear * 0.38, cyFar + hFar * 0.25);
  if (approxTopY > LOGICAL_HEIGHT + 48) return;

  const clipY = near.clipY;
  const hasClip = !isActivePlayer && clipY !== null && clipY !== undefined;
  if (hasClip && approxTopY >= clipY - 0.3) return;

  const baseAlpha = ctx.globalAlpha;
  const needsClip = hasClip && approxBotY > clipY + 0.5;
  if (needsClip) beginHorizonClip(ctx, clipY);
  if (horizonFade < 0.999) ctx.globalAlpha = baseAlpha * horizonFade;

  const C = _carCtx;
  const type = opts.type || 'sport', isVan = type === 'van';
  const pb = CAR_BODY_PROFILES[type] || CAR_BODY_PROFILES.coupe;

  C.nearFrac = nearFrac; C.visibleSpanFrac = visibleSpanFrac;
  C.nearScale = near.scale; C.farScale = far.scale;
  C.cxNear = cxNear; C.cyNear = cyNear; C.wNear = wNear; C.hNear = hNear;
  C.cxFar = cxFar; C.cyFar = cyFar; C.wFar = wFar; C.hFar = hFar;
  C.isVan = isVan;
  C.bodyClearance = isVan ? 0.20 : 0.22;
  C.bumperTop = C.bodyClearance + (opts.dir === -1 ? 0.12 : 0.13);

  if (opts.dir === -1) {
    C.tCR = 1 - pb.tCF; C.tRR = 1 - pb.tRF; C.tRF = 1 - pb.tRR; C.tCF = 1 - pb.tCR;
    C.tAxleNear = 1 - pb.tAxleFar; C.tAxleFar = 1 - pb.tAxleNear;
  } else {
    C.tCR = pb.tCR; C.tRR = pb.tRR; C.tRF = pb.tRF; C.tCF = pb.tCF;
    C.tAxleNear = pb.tAxleNear; C.tAxleFar = pb.tAxleFar;
  }

  C.roofHalfFrac = pb.roofHalfFrac;
  C.innerGlassRoofFrac = pb.roofHalfFrac * 0.80;
  C.dtWheel = pb.dtWheel;
  C.wheelRFrac = pb.wheelRFrac;
  const tireWidthFrac = (opts.isPlayer || opts.isRival) ? 0.148 : (isVan ? 0.128 : (type === 'sport' ? 0.140 : 0.130));
  C.tireInnerFrac = TIRE_OUTER_FRAC - tireWidthFrac;
  C.showRearPanel = nearFrac < 0.03;

  evalCarSection(C, Math.max(0.0, nearFrac), C.s0);
  evalCarSection(C, 1.0, C.s1);
  evalCarSection(C, Math.max(C.tCR, nearFrac), C.sCabinRear);
  evalCarSection(C, Math.max(C.tRR, nearFrac), C.sRoofRear);
  evalCarSection(C, Math.max(C.tRF, nearFrac), C.sRoofFront);
  evalCarSection(C, Math.max(C.tCF, nearFrac), C.sCabinFront);

  if (isActivePlayer) {
    evalCarSection(C, Math.max(C.tAxleNear, nearFrac), C.saNearAxle);
    const a = state.playerScreenAnchors;
    const cowlY = C.sCabinFront.cy - C.sCabinFront.h * BODY_SHOULDER;
    const noseY = C.s1.cy - C.s1.h * BODY_SHOULDER;
    a.rearCenterX = C.s0.cx;
    a.rearCenterY = C.s0.cy - C.s0.h * 0.36;
    a.rearGroundY = C.s0.cy;
    a.centerX = (C.s0.cx + C.s1.cx) * 0.5;
    a.centerY = (C.s0.cy + C.s1.cy) * 0.5 - C.s0.h * 0.36;
    a.hoodX = MathUtil.lerp(C.sCabinFront.cx, C.s1.cx, 0.58);
    a.hoodY = MathUtil.lerp(cowlY, noseY, 0.58);
    a.hoodW = MathUtil.lerp(C.sCabinFront.w, C.s1.w, 0.58);
    a.carW = C.s0.w;
    a.carH = C.s0.h;
    a.leftWheelX = C.saNearAxle.cx - C.saNearAxle.w * 0.38;
    a.leftWheelY = C.saNearAxle.cy - 2;
    a.rightWheelX = C.saNearAxle.cx + C.saNearAxle.w * 0.38;
    a.rightWheelY = C.saNearAxle.cy - 2;
    a.exhaustLeftX = C.s0.cx - C.s0.w * 0.26;
    a.exhaustRightX = C.s0.cx + C.s0.w * 0.26;
    a.exhaustY = C.s0.cy - C.s0.h * (C.bodyClearance + 0.03);
  }

  C.lateralDeltaX = C.s1.cx - C.s0.cx;
  C.hiddenFlankSign = C.lateralDeltaX >= 0 ? -1 : 1;
  C.visibleFlankSign = -C.hiddenFlankSign;
  C.flankVisibility = MathUtil.clamp(Math.abs(C.lateralDeltaX) / Math.max(1, wNear * 0.42), 0, 1);

  const leftFlankSpanPx = computeLowerFlankSpanPx(C, -1);
  const rightFlankSpanPx = computeLowerFlankSpanPx(C, 1);
  C.visibleFlankSpanPx = Math.max(leftFlankSpanPx, rightFlankSpanPx);
  C.showVisibleFlank = C.visibleFlankSpanPx > 0.35;

  const pShades = getPrimaryShades(opts.primary);
  C.flankLowerColor = getSecondaryShade(opts.secondary);
  C.flankUpperColor = pShades.upper;
  C.roofColor = pShades.roof;
  C.deckColor = pShades.deck;
  C.pillarFrameColor = pShades.pillar;

  if (isActivePlayer && isWetRoadActive() && !opts.isTotalWreck && C.showRearPanel && Math.abs(state.playerX) <= OFF_ROAD_THRESHOLD_X) {
    const reflY = C.s0.cy - 2, lampSpan = C.s0.w * 0.32, streakW = Math.max(14, C.s0.w * 0.28);
    const streakH = opts.braking ? 38 : 24, redAlpha = opts.braking ? 0.34 : 0.16;
    if (!opts.leftLightBroken && !opts.leftLightFlicker) queueWetStreak(WET_STREAK_TYPE.RED, C.s0.cx - lampSpan, reflY, streakW, streakH, redAlpha);
    if (!opts.rightLightBroken && !opts.rightLightFlicker) queueWetStreak(WET_STREAK_TYPE.RED, C.s0.cx + lampSpan, reflY, streakW, streakH, redAlpha);
    if (opts.reversing) {
      if (!opts.leftRevBroken) queueWetStreak(WET_STREAK_TYPE.WHITE, C.s0.cx - C.s0.w * 0.18, reflY, streakW * 0.72, 34, 0.30);
      if (!opts.rightRevBroken) queueWetStreak(WET_STREAK_TYPE.WHITE, C.s0.cx + C.s0.w * 0.18, reflY, streakW * 0.72, 34, 0.30);
    }
    flushWetStreaks(ctx);
  }

  renderCarShadow(ctx, C, isSilhouetteLod);

  if (!isSilhouetteLod) {
    if (opts.isPlayer || isUltra || profile.tier === 'high' || (!isMidLod && !isLowTier && C.flankVisibility >= 0.06)) {
      renderWheelTread(ctx, C, C.hiddenFlankSign, C.tAxleFar);
      renderWheelTread(ctx, C, C.visibleFlankSign, C.tAxleFar);
    }
    renderWheelTread(ctx, C, C.hiddenFlankSign, C.tAxleNear);
    renderWheelTread(ctx, C, C.visibleFlankSign, C.tAxleNear);
  }

  const sCF = C.sCabinFront, sRF = C.sRoofFront, sRR = C.sRoofRear, s1 = C.s1;
  const hoodRearY = sCF.cy - sCF.h * BODY_SHOULDER, hoodFrontY = s1.cy - s1.h * BODY_SHOULDER;

  if (!isSilhouetteLod || opts.dir === -1) {
    fillCenteredQuad(ctx, sCF, sCF.w * BODY_W_TOP, hoodRearY, s1, s1.w * BODY_W_TOP, hoodFrontY, C.deckColor);
  }

  if (opts.isPlayer && (opts.visualDamageLevel >= 2 || opts.frontDamageLevel >= 1) && C.wNear > 22) {
    const hoodGap = Math.max(1.2, s1.h * (0.022 + Math.min(3, opts.visualDamageLevel) * 0.008));
    fillCenteredQuad(ctx, s1, s1.w * 0.36, hoodFrontY, s1, s1.w * 0.35, hoodFrontY + hoodGap, 'rgba(10, 2, 16, 0.74)');
    if (opts.visualDamageLevel >= 3) {
      fillCenteredQuad(ctx, sCF, sCF.w * 0.28, hoodRearY, s1, s1.w * 0.30, hoodFrontY, getMappedGradientFill(ctx, 'hoodSoot', hoodFrontY, hoodRearY, 'rgba(12, 8, 20, 0.42)'));
    }
  }

  const minFlankDrawPx = isSilhouetteLod ? 1.2 : 0.35;
  if (leftFlankSpanPx > minFlankDrawPx) {
    renderLowerFlank(ctx, C, opts, -1, leftFlankSpanPx, isSilhouetteLod);
    if (!isSilhouetteLod) renderSideWheelsAndArches(ctx, C, opts, -1, leftFlankSpanPx);
  }
  if (rightFlankSpanPx > minFlankDrawPx) {
    renderLowerFlank(ctx, C, opts, 1, rightFlankSpanPx, isSilhouetteLod);
    if (!isSilhouetteLod) renderSideWheelsAndArches(ctx, C, opts, 1, rightFlankSpanPx);
  }

  if (opts.onAfterHood) opts.onAfterHood(ctx);

  if (!isSilhouetteLod && nearFrac < C.tCF) {
    fillCenteredQuad(ctx, sRF, sRF.w * C.roofHalfFrac, sRF.cy - sRF.h * ROOF_TOP, sCF, sCF.w * BODY_W_TOP, hoodRearY, C.pillarFrameColor);
    if (!isMidLod || opts.dir === -1) {
      fillCenteredQuad(ctx, sRF, sRF.w * C.innerGlassRoofFrac, sRF.cy - sRF.h * GLASS_TOP, sCF, sCF.w * 0.375, sCF.cy - sCF.h * GLASS_BOT, opts.dir === -1 ? '#1d3557' : '#48cae4');
    }
  }

  if (nearFrac < C.tRF) {
    fillCenteredQuad(ctx, sRR, sRR.w * C.roofHalfFrac, sRR.cy - sRR.h * ROOF_TOP, sRF, sRF.w * C.roofHalfFrac, sRF.cy - sRF.h * ROOF_TOP, C.roofColor);
  }

  if (!isSilhouetteLod) {
    renderCabinFlankAndWindow(ctx, C, opts, C.hiddenFlankSign, false);
    renderCabinFlankAndWindow(ctx, C, opts, C.visibleFlankSign, false);
  } else if (C.visibleFlankSpanPx > 1.2) {
    renderCabinFlankAndWindow(ctx, C, opts, C.visibleFlankSign, true);
  }

  renderNearGlassAndDeck(ctx, C, opts, isSilhouetteLod);
  if (isActivePlayer && profile.enableBodyLightSweep) renderPlayerBodyLightSweep(ctx, C, opts);
  if (C.showRearPanel) renderCarNearPanel(ctx, C, opts, isSilhouetteLod);

  if (needsClip) ctx.restore();
  ctx.globalAlpha = baseAlpha;
}

/**
 * Отрисовка автомобиля гражданского потока или ИИ-соперника с отсечкой по активной дальности.
 */
export function renderTrafficCar(ctx, car, precomputedCamZ = null) {
  const carCamZ = precomputedCamZ !== null ? precomputedCamZ : getShortestTrackDz(state.position, car.z, state.trackLength);
  const lenZ = car.lenZ || Math.round(SEGMENT_LENGTH * 1.3);
  if (carCamZ + lenZ * 0.5 <= MIN_CAR_CAM_Z) return;

  const distRatio = carCamZ / ((getActiveRenderProfile().drawDistance || DRAW_DISTANCE) * SEGMENT_LENGTH);
  if (distRatio >= 1.0) return;

  const o = _trafficCarOpts;
  o.isRival = Boolean(car.isRival);
  o.type = car.type || 'sport';
  o.dir = car.dir;
  o.w = car.w;
  o.h = car.h;
  o.lenZ = lenZ;
  o.primary = car.primary;
  o.secondary = car.secondary;
  o.worldX = car.x;
  o.centerZ = car.z;
  o.camZ = carCamZ;
  o.distRatio = distRatio;
  o.yaw = car.yaw || 0;
  o.braking = Boolean(car.braking || car.speed < 25);
  o.damagedByPlayer = Boolean(car.damagedByPlayer);
  o.highBeamFlashing = car.dir === -1 && car.highBeamFlashTimer > 0 && !car.damagedByPlayer && (Math.floor(state.animClockMs / 95) % 2 === 0);
  o.turnSignal = car.turnSignal || 0;
  o.signalElapsed = car.signalElapsed || 0;
  o.name = car.name || '';
  o.num = car.num || '';
  o.onAfterHood = null;

  render3DCar(ctx, o);
}

function isRevLampBroken(hasDamage, isTotalWreck, ownDmg, otherDmg) {
  return isTotalWreck || (hasDamage && (
    state.visualDamage >= 4 ||
    state.rearDamage >= 3 ||
    (state.rearDamage >= 2 && ownDmg >= otherDmg) ||
    (state.visualDamage >= 3 && ownDmg >= 2)
  ));
}

/**
 * Отрисовка автомобиля игрока (активного на трассе или остановленного при завершении заезда).
 */
export function renderPlayerCar(ctx, parkedCamZ = null, onAfterHood = null) {
  const isParkedDetach = parkedCamZ !== null;
  const isTitleDemo = state.gameState === STATE.TITLE;
  const absSpeed = Math.abs(state.speed);
  const absSpeedRatio = absSpeed / MAX_SPEED;
  const hasDamageSystem = state.gameMode !== 'circuit';
  const activeVisualDamage = hasDamageSystem ? state.visualDamage : 0;
  const canAnimate = !isParkedDetach && !state.isPaused;

  const baseBounce = canAnimate && (absSpeed > 15 || isTitleDemo)
    ? Math.sin(state.animClockMs * 0.045) * (0.5 + (isTitleDemo ? 0.26 : absSpeedRatio) * 1.4)
    : 0;
  const offRoadBounce = canAnimate && Math.abs(state.playerX) > OFF_ROAD_THRESHOLD_X && absSpeed > 15
    ? Math.sin(state.animClockMs * 0.16) * 2.0 * Math.min(1, absSpeedRatio * 2.5)
    : 0;
  const damageWobble = canAnimate && activeVisualDamage >= 3 && absSpeed > 25
    ? Math.sin(state.animClockMs * 0.11) * (0.55 + (activeVisualDamage - 2) * 0.45) * Math.min(1, absSpeedRatio * 1.8)
    : 0;
  const shakeActive = canAnimate && state.impactShake > 0;

  const isTotalWreck = hasDamageSystem && state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  const flickerPhase = Math.floor(state.animClockMs / 95);
  const input = state.input;

  const isReversing = !isParkedDetach && !isTotalWreck && state.gameState === STATE.PLAYING && state.raceCountdownTimer <= 0 &&
    (state.speed < -2 || (input.down && !input.up && state.speed <= 2));
  const isBraking = isParkedDetach
    ? true
    : (!isTitleDemo && !isReversing && ((input.down && state.speed > 2) || (input.up && input.down) || (!input.up && absSpeed < 15)));

  const leftLightBroken = isTotalWreck || (hasDamageSystem && (state.leftDamage >= 3 || state.visualDamage >= 4));
  const rightLightBroken = isTotalWreck || (hasDamageSystem && (state.rightDamage >= 3 || state.visualDamage >= 4));
  const leftRevBroken = isRevLampBroken(hasDamageSystem, isTotalWreck, state.leftDamage, state.rightDamage);
  const rightRevBroken = isRevLampBroken(hasDamageSystem, isTotalWreck, state.rightDamage, state.leftDamage);

  const fallbackSpoilerStage = isTotalWreck ? 3 : (activeVisualDamage >= 4 ? 2 : (activeVisualDamage >= 2 ? 1 : 0));
  const playerCenterZ = isParkedDetach ? state.stoppedPlayerZ : (state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z);

  if (!isParkedDetach && getActiveRenderProfile().enableBodyLightSweep) {
    computePlayerBodyLightSweep(playerCenterZ);
  } else {
    resetPlayerBodyLightSweep();
  }

  const o = _playerCarOpts;
  o.isParkedDetach = isParkedDetach;
  o.w = PLAYER_WIDTH_NORM;
  o.h = 0.96;
  o.lenZ = PLAYER_LEN_Z;
  o.primary = '#ff2a6d';
  o.secondary = '#6b052c';
  o.worldX = (isParkedDetach ? state.stoppedPlayerX : state.playerX) * ROAD_WIDTH;
  o.centerZ = playerCenterZ;
  o.camZ = isParkedDetach ? parkedCamZ : (PLAYER_Z + PLAYER_CENTER_OFFSET_Z);
  o.distRatio = 0;
  o.yaw = isParkedDetach ? state.stoppedPlayerYaw : MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
  o.screenShiftX = shakeActive ? Math.sin(state.animClockMs * 0.19) * 6.5 * state.impactShake : 0;
  o.verticalOffset = baseBounce + offRoadBounce + damageWobble + (shakeActive ? Math.cos(state.animClockMs * 0.23) * 4.5 * state.impactShake : 0);
  o.useFallback = !isParkedDetach;
  o.braking = isBraking;
  o.reversing = isReversing;
  o.isTotalWreck = isTotalWreck;
  o.leftLightBroken = leftLightBroken;
  o.rightLightBroken = rightLightBroken;
  o.leftLightFlicker = !leftLightBroken && hasDamageSystem && state.leftDamage >= 2 && (flickerPhase % 3 === 0);
  o.rightLightFlicker = !rightLightBroken && hasDamageSystem && state.rightDamage >= 2 && (flickerPhase % 4 === 1);
  o.brokenStopSide = state.spoilerDamageSide !== 0 ? -state.spoilerDamageSide : (state.leftDamage <= state.rightDamage ? -1 : 1);
  o.leftRevBroken = leftRevBroken;
  o.rightRevBroken = rightRevBroken;
  o.leftRevCracked = !leftRevBroken && hasDamageSystem && (state.rearDamage >= 1 || state.leftDamage >= 2 || state.visualDamage >= 2);
  o.rightRevCracked = !rightRevBroken && hasDamageSystem && (state.rearDamage >= 1 || state.rightDamage >= 2 || state.visualDamage >= 2);
  o.visualDamageLevel = activeVisualDamage;
  o.leftDamageLevel = hasDamageSystem ? state.leftDamage : 0;
  o.rightDamageLevel = hasDamageSystem ? state.rightDamage : 0;
  o.rearDamageLevel = hasDamageSystem ? state.rearDamage : 0;
  o.frontDamageLevel = hasDamageSystem ? state.frontDamage : 0;
  o.spoilerDamageSide = hasDamageSystem ? state.spoilerDamageSide : 0;
  o.spoilerStage = (hasDamageSystem && activeVisualDamage > 0) ? Math.max(state.spoilerStage || 0, fallbackSpoilerStage) : 0;
  o.onAfterHood = onAfterHood;
  o.showExhaustFlame = canAnimate && !isTotalWreck && input.up && !input.down && state.speed / MAX_SPEED > 0.72 && !state.isOverheated && state.engineMisfireTimer <= 0;
  o.isSlipstreamingFlame = state.isSlipstreaming;
  o.showBackfireFlame = canAnimate && !isTotalWreck && activeVisualDamage >= 4 && state.engineMisfireTimer > 0 && input.up;

  render3DCar(ctx, o);
}