import {
  STATE,
  LOGICAL_HEIGHT,
  PROJ_HALF_WIDTH,
  ROAD_WIDTH,
  SEGMENT_LENGTH,
  CAMERA_HEIGHT,
  DRAW_DISTANCE,
  FOG_DENSITY,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  PLAYER_LEN_Z,
  PLAYER_WIDTH_NORM,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil, getShortestTrackDz } from './utils.js';
import { state, findSegment, getActiveRenderProfile } from './state.js';
import { renderHUD } from './hud.js';
import {
  MIN_SAMPLE_CAM_Z,
  MIN_GUARDRAIL_CAM_Z,
  MIN_SPRITE_CAM_Z,
  MIN_CAR_CAM_Z,
  project,
  resetSynthwaveFxBatches,
  renderSpeedLines
} from './renderCore.js';
import {
  OCEAN_SHORE_NORM,
  getTrackSeaLevelY,
  renderBackground,
  renderHorizonCoastClosure
} from './renderBackdrop.js';
import {
  MAX_ROAD_BATCH_SEGS,
  renderSegment,
  renderRoadSpanBatch,
  renderCoastalBackface,
  renderNeonGroundGrid,
  renderRoadHeadlights,
  renderWetRoadReflections
} from './renderRoad.js';
import {
  renderGuardrail,
  renderOverheadArchPillarsClipped,
  renderOverheadArchBeam,
  renderSpriteGroundShadow,
  render3DBuilding,
  renderSprite
} from './renderProps.js';
import { renderTrafficCar, renderPlayerCar } from './renderCars.js';

const particleColorCache = new Map();
const softParticleSpriteCache = new Map();
const SOFT_PARTICLE_TEX_SIZE = 48;
const COAST_SOLID_LAND_NORM = 2.45;

// Типы 3D-объектов в очереди сортировки переднего плана (от дальних к ближним)
const FG_KIND_PLAYER_CAR = 0;
const FG_KIND_TRAFFIC_CAR = 1;
const FG_KIND_GUARDRAIL = 2;
const FG_KIND_SPRITE = 3;
const FG_KIND_ARCH_FULL = 4;
const FG_KIND_ARCH_BEAM = 5;
const FG_KIND_BUILDING_3D = 6;

const _fgItemPool = [];
const _foregroundItems = [];
const _segCarsScratch = [];
const _segDrawKind = new Uint8Array(DRAW_DISTANCE);
const _segFogAlpha = new Float32Array(DRAW_DISTANCE);
let _hoodParticlesRendered = false;
let _sortCamWorldX = 0;

const _playerCamSpan = { minX: 0, maxX: 0, rearZ: 0, frontZ: 0 };
const _carCamSpan = { minX: 0, maxX: 0, rearZ: 0, frontZ: 0 };

const EMPTY_SKID_MARKS = Object.freeze([]);
const _mergedRoadSeg = {
  index: 0,
  p1: null,
  p2: null,
  color: null,
  isStartFinish: false,
  isCheckpoint: false,
  skidMarks: EMPTY_SKID_MARKS,
  clip: LOGICAL_HEIGHT,
  projectedFrame: -1
};

function pushForegroundItem(kind, sortZ, tieOrder) {
  const idx = _foregroundItems.length;
  let slot = _fgItemPool[idx];
  if (!slot) {
    slot = {
      kind: 0, sortZ: 0, tieOrder: 0,
      car: null, carCamZ: 0, isParkedPlayer: false,
      seg: null, sprite: null, scale: 0, x: 0, y: 0,
      clip: LOGICAL_HEIGHT, distRatio: 0, isStartFinish: false, drawShadow: false
    };
    _fgItemPool.push(slot);
  }
  slot.kind = kind;
  slot.sortZ = sortZ;
  slot.tieOrder = tieOrder;
  _foregroundItems.push(slot);
  return slot;
}

/**
 * Сортирует автомобили на одном сегменте с учётом поперечной разделяющей плоскости от оси камеры:
 * если машины перекрываются по Z (идут бок о бок), дальняя от камеры по X рисуется первой.
 */
function compareSegCarsFarToNear(a, b) {
  const dz = b._frameCamZ - a._frameCamZ;
  const bodySpan = ((a.lenZ || SEGMENT_LENGTH * 1.3) + (b.lenZ || SEGMENT_LENGTH * 1.3)) * 0.42;
  if (Math.abs(dz) < bodySpan && Math.abs(a.x - b.x) > (a.w + b.w) * 0.40 * ROAD_WIDTH) {
    const da = Math.abs(a.x - _sortCamWorldX);
    const db = Math.abs(b.x - _sortCamWorldX);
    if (Math.abs(db - da) > 8) return db - da;
  }
  return dz;
}

function compareForegroundItemsFarToNear(a, b) {
  const dz = b.sortZ - a.sortZ;
  return Math.abs(dz) > 1e-3 ? dz : (a.tieOrder - b.tieOrder);
}

function sampleRoadCamX(worldZ, fallbackCamX) {
  const seg = findSegment(worldZ);
  if (!seg || seg.projectedFrame !== state.frameCounter) return fallbackCamX;
  return MathUtil.lerp(seg.p1.camera.x, seg.p2.camera.x, MathUtil.percentRemaining(worldZ, SEGMENT_LENGTH));
}

/**
 * Вычисляет реальный поперечный интервал [minX, maxX] и продольный интервал [rearZ, frontZ] 3D-кузова
 * в координатах камеры с учётом кривизны полотна, угла рыскания yaw и ближнего среза MIN_CAR_CAM_Z.
 */
function computeCarCamXSpan(centerZ, camZ, worldX, wNorm, lenZ, yaw, fallbackCamX, trackLength, out) {
  const halfLen = lenZ * 0.5;
  const nearOffset = Math.min(halfLen, Math.max(-halfLen, camZ - MIN_CAR_CAM_Z));
  const zNear = MathUtil.wrap(centerZ - nearOffset, trackLength);
  const zFar = MathUtil.wrap(centerZ + halfLen, trackLength);

  const hasYaw = Math.abs(yaw) > 1e-4;
  const yawCos = hasYaw ? Math.cos(yaw) : 1;
  const yawSlope = hasYaw ? Math.tan(yaw) : 0;

  const nearCamX = sampleRoadCamX(zNear, fallbackCamX) + (hasYaw ? worldX - nearOffset * yawSlope : worldX);
  const farCamX = sampleRoadCamX(zFar, fallbackCamX) + (hasYaw ? worldX + halfLen * yawSlope : worldX);
  const halfBodyW = wNorm * ROAD_WIDTH * 0.462 * yawCos;

  out.minX = Math.min(nearCamX, farCamX) - halfBodyW;
  out.maxX = Math.max(nearCamX, farCamX) + halfBodyW;
  out.rearZ = camZ - nearOffset;
  out.frontZ = camZ + halfLen;
  return out;
}

/**
 * Проверяет наличие строгой вертикальной разделяющей плоскости X в пространстве камеры (камера в X = 0):
 * - если кузова реально разделены по X (идут борт о борт в соседних рядах), порядок задаёт сторона камеры;
 * - если кузова перекрываются по X (машина сзади/спереди в той же полосе), действует честная глубина carCamZ.
 */
function resolveForegroundCarSortZ(car, carCamZ, hasPlayerRef, playerSortZ, fallbackCamX, trackLength) {
  if (!hasPlayerRef) return carCamZ;

  const c = computeCarCamXSpan(
    car.z,
    carCamZ,
    car.x,
    car.w,
    car.lenZ || SEGMENT_LENGTH * 1.3,
    car.yaw || 0,
    fallbackCamX,
    trackLength,
    _carCamSpan
  );
  const p = _playerCamSpan;

  if (c.frontZ <= p.rearZ + 4 || c.rearZ >= p.frontZ - 4) {
    return carCamZ;
  }

  if (c.maxX <= p.minX) {
    if (0 >= c.maxX) return Math.max(carCamZ, playerSortZ + 1 + (-c.maxX) * 0.001);
    if (0 <= p.minX) return Math.min(carCamZ, playerSortZ - 1 - c.maxX * 0.001);
  } else if (c.minX >= p.maxX) {
    if (0 <= c.minX) return Math.max(carCamZ, playerSortZ + 1 + c.minX * 0.001);
    if (0 >= p.maxX) return Math.min(carCamZ, playerSortZ - 1 + p.maxX * 0.001);
  }

  return carCamZ;
}

function parseParticleColor(color) {
  const cached = particleColorCache.get(color);
  if (cached) return cached;

  let r = 220, g = 220, b = 230, a = 0.7, isLuminous = false;
  if (typeof color === 'string') {
    if (color.charCodeAt(0) === 35 && color.length === 7) {
      const num = parseInt(color.slice(1), 16);
      if (!Number.isNaN(num)) {
        r = (num >> 16) & 255;
        g = (num >> 8) & 255;
        b = num & 255;
        const lower = color.toLowerCase();
        a = 1.0;
        isLuminous = lower === '#ffbe0b' || lower === '#ff7b00';
      }
    } else if (color.startsWith('rgb')) {
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
      if (m) {
        r = Math.round(Number(m[1]));
        g = Math.round(Number(m[2]));
        b = Math.round(Number(m[3]));
        a = m[4] !== undefined ? Number(m[4]) : 1.0;
      }
    }
  }

  const parsed = { r, g, b, a, isLuminous, spriteKey: `${r},${g},${b},${isLuminous ? 1 : 0}` };
  if (particleColorCache.size >= 256) particleColorCache.delete(particleColorCache.keys().next().value);
  particleColorCache.set(color, parsed);
  return parsed;
}

function getSoftParticleSprite(c) {
  let sprite = softParticleSpriteCache.get(c.spriteKey);
  if (sprite) return sprite;

  const size = SOFT_PARTICLE_TEX_SIZE, half = size * 0.5;
  sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const octx = sprite.getContext('2d');
  if (octx) {
    const grad = octx.createRadialGradient(half, half, half * 0.07, half, half, half);
    if (c.isLuminous) {
      grad.addColorStop(0.00, 'rgba(255, 253, 232, 0.96)');
      grad.addColorStop(0.32, `rgba(${c.r}, ${c.g}, ${c.b}, 0.72)`);
      grad.addColorStop(0.70, `rgba(${c.r}, ${Math.round(c.g * 0.55)}, 0, 0.22)`);
      grad.addColorStop(1.00, `rgba(${c.r}, ${Math.round(c.g * 0.40)}, 0, 0.0)`);
    } else {
      grad.addColorStop(0.00, `rgba(${c.r}, ${c.g}, ${c.b}, 0.92)`);
      grad.addColorStop(0.45, `rgba(${c.r}, ${c.g}, ${c.b}, 0.46)`);
      grad.addColorStop(1.00, `rgba(${c.r}, ${c.g}, ${c.b}, 0.0)`);
    }
    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(half, half, half, 0, Math.PI * 2);
    octx.fill();
  }

  if (softParticleSpriteCache.size >= 64) softParticleSpriteCache.delete(softParticleSpriteCache.keys().next().value);
  softParticleSpriteCache.set(c.spriteKey, sprite);
  return sprite;
}

function renderParticles(ctx, layerMode = 'all') {
  if (!state.settings.particlesEnabled) return;
  const particles = state.particles;
  const count = particles.length;
  if (!count) return;

  const onlyHood = layerMode === 'hood';
  const skipHood = layerMode === 'foreground';
  const LOGICAL_WIDTH = state.logicalWidth;
  const isLowTier = getActiveRenderProfile().tier === 'low';
  const prevAlpha = ctx.globalAlpha;
  const prevComp = ctx.globalCompositeOperation;
  let activeComp = prevComp;

  if (state.settings.lightStyle === 'soft') {
    for (let i = 0; i < count; i++) {
      const p = particles[i];
      const isHood = Boolean(p.isHood);
      if ((onlyHood && !isHood) || (skipHood && isHood)) continue;

      const alpha = MathUtil.clamp(p.life / p.maxLife, 0, 1);
      if (alpha <= 0.01) continue;

      const c = parseParticleColor(p.color);
      const r = Math.max(2.5, p.size * (c.isLuminous ? 2.1 : (p.expandRate > 0 ? 1.5 : 1.3)));
      if (p.x + r < -16 || p.x - r > LOGICAL_WIDTH + 16 || p.y + r < -16 || p.y - r > LOGICAL_HEIGHT + 16) continue;

      const targetComp = (!isLowTier && c.isLuminous) ? 'screen' : 'source-over';
      if (targetComp !== activeComp) {
        ctx.globalCompositeOperation = targetComp;
        activeComp = targetComp;
      }
      ctx.globalAlpha = prevAlpha * (c.isLuminous ? alpha : c.a * alpha);
      ctx.drawImage(getSoftParticleSprite(c), p.x - r, p.y - r, r * 2, r * 2);
    }
  } else {
    let lastColor = '', lastAlpha = -1, batchOpen = false;
    for (let i = 0; i < count; i++) {
      const p = particles[i];
      const isHood = Boolean(p.isHood);
      if ((onlyHood && !isHood) || (skipHood && isHood)) continue;

      const rawAlpha = MathUtil.clamp(p.life / p.maxLife, 0, 1);
      if (rawAlpha <= 0.02) continue;

      const r = p.size;
      if (p.x + r < -16 || p.x - r > LOGICAL_WIDTH + 16 || p.y + r < -16 || p.y - r > LOGICAL_HEIGHT + 16) continue;

      const qAlpha = Math.round(rawAlpha * 20) * 0.05;
      if (qAlpha !== lastAlpha || p.color !== lastColor) {
        if (batchOpen) ctx.fill();
        ctx.beginPath();
        batchOpen = true;
        if (qAlpha !== lastAlpha) { ctx.globalAlpha = prevAlpha * qAlpha; lastAlpha = qAlpha; }
        if (p.color !== lastColor) { ctx.fillStyle = p.color; lastColor = p.color; }
      }
      if (r <= 2.2) ctx.rect(p.x - r, p.y - r, r * 2, r * 2);
      else { ctx.moveTo(p.x + r, p.y); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); }
    }
    if (batchOpen) ctx.fill();
  }

  ctx.globalAlpha = prevAlpha;
  if (activeComp !== prevComp) ctx.globalCompositeOperation = prevComp;
}

function renderHoodParticlesLayer(ctx) {
  _hoodParticlesRendered = true;
  renderParticles(ctx, 'hood');
}

/**
 * Главный конвейер отрисовки кадра 3D-сцены, световых спецэффектов и слоя HUD.
 */
export function renderFrame(ctx) {
  const frameId = ++state.frameCounter;
  resetSynthwaveFxBatches();

  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const segments = state.segments;
  const trackLength = state.trackLength;

  const canvasEl = ctx.canvas;
  const scaleX = canvasEl && LOGICAL_WIDTH > 0 ? canvasEl.width / LOGICAL_WIDTH : 1;
  const scaleY = canvasEl && LOGICAL_HEIGHT > 0 ? canvasEl.height / LOGICAL_HEIGHT : 1;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const absRoll = Math.abs(state.cameraRoll);
  const hasRollTransform = profile.enableCameraRoll && absRoll > 0.0012;
  if (hasRollTransform) {
    const rollZoom = 1 + absRoll * 0.55;
    ctx.save();
    ctx.translate(LOGICAL_WIDTH * 0.5, LOGICAL_HEIGHT * 0.5);
    ctx.rotate(state.cameraRoll);
    ctx.scale(rollZoom, rollZoom);
    ctx.translate(-LOGICAL_WIDTH * 0.5, -LOGICAL_HEIGHT * 0.5);
  }

  if (!segments.length) {
    renderBackground(ctx);
    if (hasRollTransform) ctx.restore();
    if (scaleX !== 1 || scaleY !== 1) ctx.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }

  const totalSegs = segments.length;
  const drawDist = Math.min(DRAW_DISTANCE, Math.max(60, profile.drawDistance || DRAW_DISTANCE));
  const invDrawDist = 1 / drawDist;
  const isLowTier = profile.tier === 'low';
  const isUltra = profile.tier === 'ultra';
  const isCircuit = state.gameMode === 'circuit';

  const baseSegment = findSegment(state.position);
  const baseIdx = baseSegment.index;
  const basePercent = MathUtil.percentRemaining(state.position, SEGMENT_LENGTH);
  const playerFocusZ = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const playerSegment = findSegment(playerFocusZ);
  const playerY = playerSegment
    ? MathUtil.lerp(playerSegment.p1.world.y, playerSegment.p2.world.y, MathUtil.percentRemaining(playerFocusZ, SEGMENT_LENGTH))
    : 0;

  const effectiveCamXNorm = state.playerX - state.cameraLagX;
  const effectiveCamWorldX = effectiveCamXNorm * ROAD_WIDTH;
  _sortCamWorldX = effectiveCamWorldX;
  const cameraWorldY = playerY + CAMERA_HEIGHT;

  let maxY = LOGICAL_HEIGHT + 18 + Math.max(0, state.cameraPitch);
  let x = 0.5 * baseSegment.curve * basePercent * basePercent;
  let dx = -(baseSegment.curve * basePercent);
  let farthestProjectedSeg = null;

  const rollMarginX = hasRollTransform ? 48 : 0;
  const rollBottomPad = hasRollTransform ? 84 : 24;
  const rightScreenEdge = LOGICAL_WIDTH + rollMarginX;
  const horizonY = LOGICAL_HEIGHT * 0.50 + state.cameraPitch;
  let oceanMaxX = isCircuit ? -rollMarginX : -Infinity;
  let fullLandCoverTopY = LOGICAL_HEIGHT + rollBottomPad;
  let trackingBottomCover = !isCircuit;
  let hasBottomAnchor = false;

  // 1а. Прямой проход проекции вершин, расчёта линии отсечения холмов и видимого окна океана
  for (let n = 0; n < drawDist; n++) {
    const seg = segments[(baseIdx + n) % totalSegs];
    const camZ = state.position - (seg.index < baseIdx ? trackLength : 0);
    const stepX = dx + 0.5 * seg.curve;

    project(seg.p1, effectiveCamWorldX - x, cameraWorldY, camZ, state.activeCameraDepth, LOGICAL_WIDTH, LOGICAL_HEIGHT, ROAD_WIDTH, state.cameraPitch);
    project(seg.p2, effectiveCamWorldX - x - stepX, cameraWorldY, camZ, state.activeCameraDepth, LOGICAL_WIDTH, LOGICAL_HEIGHT, ROAD_WIDTH, state.cameraPitch);

    x += stepX;
    dx += seg.curve;
    seg.clip = maxY;
    _segDrawKind[n] = 0;

    const distRatio = Math.max(0, n - basePercent) * invDrawDist;
    const fogNorm = distRatio > 0.72 ? (distRatio - 0.72) / 0.28 : 0;
    _segFogAlpha[n] = fogNorm > 0 ? MathUtil.exponentialFog(fogNorm, FOG_DENSITY) * 0.28 : 0;

    if (seg.p2.camera.z > MIN_SAMPLE_CAM_Z) {
      seg.projectedFrame = frameId;
      farthestProjectedSeg = seg;
    }
    if (seg.p1.camera.z <= state.activeCameraDepth) continue;

    let drawKind = 0;
    const p1 = seg.p1.screen, p2 = seg.p2.screen;
    if (p2.y >= p1.y) {
      if (
        !isCircuit &&
        seg.p2.camera.z > state.activeCameraDepth &&
        p1.y < LOGICAL_HEIGHT + 24 &&
        (!isLowTier || p1.w >= 3.0) &&
        Math.max(p1.x - p1.w * 1.14, p2.x - p2.w * 1.14) > -48
      ) {
        drawKind = 2;
      }
    } else if (p2.y >= maxY) {
      if (
        !isCircuit &&
        p2.y < LOGICAL_HEIGHT + 24 &&
        (!isLowTier || p1.w >= 3.0) &&
        Math.max(p1.x - p1.w * 1.14, p2.x - p2.w * 1.14) > -48
      ) {
        drawKind = 2;
      }
    } else {
      drawKind = 1;
      maxY = p2.y;
    }
    _segDrawKind[n] = drawKind;

    if (!isCircuit) {
      const wetX1 = p1.x - p1.w * COAST_SOLID_LAND_NORM;
      const wetX2 = p2.x - p2.w * COAST_SOLID_LAND_NORM;

      if (trackingBottomCover) {
        if (drawKind === 1 && (!hasBottomAnchor ? p1.y >= LOGICAL_HEIGHT + (hasRollTransform ? 48 : 8) : true) && wetX1 <= -46 && wetX2 <= -46) {
          hasBottomAnchor = true;
          fullLandCoverTopY = p2.y;
        } else {
          trackingBottomCover = false;
        }
      }
      if (!trackingBottomCover) {
        if (drawKind !== 0) {
          oceanMaxX = Math.max(oceanMaxX, wetX1, wetX2);
        } else if (isLowTier && seg.p2.camera.z > state.activeCameraDepth && p1.w < 3.0 && p1.y > horizonY) {
          oceanMaxX = Math.max(oceanMaxX, p1.x, p2.x);
        }
      }
    }
  }

  let oceanMaxY = LOGICAL_HEIGHT + rollBottomPad;
  if (!isCircuit) {
    if (!farthestProjectedSeg || farthestProjectedSeg.p2.camera.z <= state.activeCameraDepth) {
      oceanMaxX = rightScreenEdge;
    } else {
      const fp2 = farthestProjectedSeg.p2;
      const elev2 = Math.max(0, fp2.world.y - getTrackSeaLevelY());
      const shoreX2 = fp2.screen.x - fp2.screen.w * (OCEAN_SHORE_NORM + Math.min(2.1, Math.max(0, elev2 - 180) * 0.00055));
      const horizonShoreX = MathUtil.clamp(shoreX2 + MathUtil.clamp((fp2.screen.x - farthestProjectedSeg.p1.screen.x) * 6, -90, 90), -48, LOGICAL_WIDTH + 48);
      oceanMaxX = Math.min(rightScreenEdge, Math.max(oceanMaxX, shoreX2, horizonShoreX) + 6);
      if (hasBottomAnchor) oceanMaxY = Math.min(oceanMaxY, fullLandCoverTopY + 6);
    }
  }

  renderBackground(ctx, cameraWorldY, oceanMaxX, oceanMaxY);
  if (!isCircuit && farthestProjectedSeg) renderHorizonCoastClosure(ctx, farthestProjectedSeg);

  // 1б. Обратный проход дорожного полотна (слияние субпиксельных срезов у горизонта + батчинг полос)
  const mergeMinSlicePx = profile.roadMergeMinSlicePx || 0;
  const mergeMaxSpan = isLowTier ? 4 : (profile.tier === 'medium' ? 3 : 2);
  const colorFreeMergeN = Math.max(24, Math.floor(drawDist * 0.58));
  const fogZoneStartN = Math.floor(drawDist * 0.68);

  for (let n = drawDist - 1; n >= 0; n--) {
    const kind = _segDrawKind[n];
    if (kind === 0) continue;
    const farSeg = segments[(baseIdx + n) % totalSegs];

    if (kind === 2) {
      renderCoastalBackface(ctx, farSeg, n, _segFogAlpha[n]);
      continue;
    }
    if (farSeg.isStartFinish || farSeg.isCheckpoint) {
      renderSegment(ctx, farSeg, n, _segFogAlpha[n]);
      continue;
    }

    if (mergeMinSlicePx > 0 && n >= colorFreeMergeN && farSeg.skidMarks.length === 0 && (farSeg.p1.screen.y - farSeg.p2.screen.y) < mergeMinSlicePx) {
      let nearN = n, nearSeg = farSeg;
      const farTopY = farSeg.p2.screen.y, maxMergedH = mergeMinSlicePx * 2.4;
      for (let span = 1; span < mergeMaxSpan; span++) {
        const candN = n - span;
        if (candN < colorFreeMergeN || _segDrawKind[candN] !== 1) break;
        const candSeg = segments[(baseIdx + candN) % totalSegs];
        if (candSeg.isStartFinish || candSeg.isCheckpoint || candSeg.skidMarks.length > 0 || Math.abs(candSeg.curve - farSeg.curve) > 1.8) break;
        const mergedH = candSeg.p1.screen.y - farTopY;
        if (mergedH <= 0 || mergedH > maxMergedH) break;
        nearN = candN;
        nearSeg = candSeg;
      }
      if (nearN !== n) {
        _mergedRoadSeg.index = nearSeg.index;
        _mergedRoadSeg.p1 = nearSeg.p1;
        _mergedRoadSeg.p2 = farSeg.p2;
        _mergedRoadSeg.color = nearSeg.color;
        _mergedRoadSeg.clip = nearSeg.clip;
        _mergedRoadSeg.projectedFrame = nearSeg.projectedFrame;
        renderSegment(ctx, _mergedRoadSeg, nearN, _segFogAlpha[nearN]);
        n = nearN;
        continue;
      }
    }

    const maxBatchSpan = isUltra ? 1 : (n > fogZoneStartN ? 3 : MAX_ROAD_BATCH_SEGS);
    let nearN = n;
    for (let span = 1; span < maxBatchSpan; span++) {
      const candN = n - span;
      if (candN < 0 || _segDrawKind[candN] !== 1) break;
      const candSeg = segments[(baseIdx + candN) % totalSegs];
      if (candSeg.isStartFinish || candSeg.isCheckpoint || candSeg.color !== farSeg.color) break;
      nearN = candN;
    }
    if (nearN < n) {
      renderRoadSpanBatch(ctx, segments, baseIdx, nearN, n, _segFogAlpha);
      n = nearN;
    } else {
      renderSegment(ctx, farSeg, n, _segFogAlpha[n]);
    }
  }

  // 1в. Сетка на обочине, свет фар игрока, отражения на мокром асфальте и 2-й план высоток города
  if (profile.enableNeonGrid) renderNeonGroundGrid(ctx, baseSegment);
  renderRoadHeadlights(ctx);
  renderWetRoadReflections(ctx, baseSegment);

  if (isCircuit) {
    const bgMaxN = isLowTier ? Math.min(drawDist - 1, Math.round(drawDist * 0.58)) : (drawDist - 1);
    const bgMinRoadW = isLowTier ? 5.8 : 1.5;
    for (let n = bgMaxN; n >= 0; n--) {
      const seg = segments[(baseIdx + n) % totalSegs];
      if (seg.sprites.length === 0 || seg.p1.camera.z <= MIN_SPRITE_CAM_Z || seg.p1.screen.w < bgMinRoadW) continue;
      const scale = seg.p1.screen.scale, baseX = seg.p1.screen.x, sy = seg.p1.screen.y;
      const distRatio = Math.max(0, n - basePercent) * invDrawDist;
      for (let i = 0; i < seg.sprites.length; i++) {
        const sp = seg.sprites[i];
        if (sp.type === 'city_building_bg') {
          renderSprite(ctx, sp, scale, baseX + scale * sp.offset * ROAD_WIDTH * PROJ_HALF_WIDTH, sy, seg.clip, distRatio, false);
        }
      }
    }
  }

  const isTotalWreckGameOver = state.gameState === STATE.GAMEOVER && !isCircuit && state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  const isDetachedGameOverCar = state.gameState === STATE.GAMEOVER && !isTotalWreckGameOver;
  const activePlayerCenterZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const playerRearCamZ = activePlayerCenterZ - PLAYER_LEN_Z * 0.5;

  let parkedPlayerCamZ = 0, hasParkedPlayerInScene = false;
  if (isDetachedGameOverCar && !state.playerCarPassedByCamera) {
    parkedPlayerCamZ = getShortestTrackDz(state.position, state.stoppedPlayerZ, trackLength);
    if (parkedPlayerCamZ + PLAYER_LEN_Z * 0.5 <= MIN_CAR_CAM_Z) state.playerCarPassedByCamera = true;
    else hasParkedPlayerInScene = true;
  }

  const foregroundThresholdZ = hasParkedPlayerInScene
    ? Math.max(activePlayerCenterZ, parkedPlayerCamZ + PLAYER_LEN_Z)
    : activePlayerCenterZ;

  const hasPlayerRef = !isDetachedGameOverCar || hasParkedPlayerInScene;
  const playerRefSortZ = isDetachedGameOverCar ? parkedPlayerCamZ : activePlayerCenterZ;
  if (!isDetachedGameOverCar) {
    const playerYaw = MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
    computeCarCamXSpan(
      playerFocusZ,
      activePlayerCenterZ,
      state.playerX * ROAD_WIDTH,
      PLAYER_WIDTH_NORM,
      PLAYER_LEN_Z,
      playerYaw,
      -effectiveCamWorldX,
      trackLength,
      _playerCamSpan
    );
  } else if (hasParkedPlayerInScene) {
    computeCarCamXSpan(
      state.stoppedPlayerZ,
      parkedPlayerCamZ,
      state.stoppedPlayerX * ROAD_WIDTH,
      PLAYER_WIDTH_NORM,
      PLAYER_LEN_Z,
      state.stoppedPlayerYaw,
      -effectiveCamWorldX,
      trackLength,
      _playerCamSpan
    );
  }

  _foregroundItems.length = 0;

  // 2. Обратный проход 3D-объектов (от горизонта к ближней зоне игрока)
  for (let n = drawDist - 1; n >= 0; n--) {
    const seg = segments[(baseIdx + n) % totalSegs];
    const hasSprites = seg.sprites.length > 0;
    const hasCars = seg.cars.length > 0;
    const hasRails = isCircuit && (seg.guardrailLeft || seg.guardrailRight);
    if (!hasSprites && !hasCars && !hasRails) continue;

    const segCamZ = seg.p1.camera.z;
    const distRatio = Math.max(0, n - basePercent) * invDrawDist;

    if (isCircuit && hasSprites && segCamZ > MIN_SAMPLE_CAM_Z) {
      for (let i = 0; i < seg.sprites.length; i++) {
        const sp = seg.sprites[i];
        if (sp.type !== 'city_building_3d') continue;
        if (segCamZ < foregroundThresholdZ) {
          const item = pushForegroundItem(FG_KIND_BUILDING_3D, segCamZ, -1);
          item.sprite = sp;
          item.seg = seg;
          item.distRatio = distRatio;
        } else {
          render3DBuilding(ctx, sp, seg, distRatio);
        }
      }
    }

    if (hasRails && segCamZ > MIN_GUARDRAIL_CAM_Z) {
      const isEntirelyInFrontOfPlayer = !isDetachedGameOverCar && seg.p2.camera.z <= playerRearCamZ - 40;
      const isCrossingCameraToPlayer =
        !isDetachedGameOverCar &&
        segCamZ < foregroundThresholdZ &&
        ((seg.guardrailLeft && state.playerX < -1.19 && effectiveCamXNorm > -1.17) ||
          (seg.guardrailRight && state.playerX > 1.19 && effectiveCamXNorm < 1.17));

      if (isEntirelyInFrontOfPlayer || isCrossingCameraToPlayer) {
        const item = pushForegroundItem(FG_KIND_GUARDRAIL, (segCamZ + seg.p2.camera.z) * 0.5, 1);
        item.seg = seg;
        item.distRatio = distRatio;
        item.drawShadow = isEntirelyInFrontOfPlayer;
      } else {
        renderGuardrail(ctx, seg, distRatio, true);
      }
    }

    if (hasCars) {
      let segCars = seg.cars;
      const carCount = segCars.length;
      for (let i = 0; i < carCount; i++) {
        segCars[i]._frameCamZ = getShortestTrackDz(state.position, segCars[i].z, trackLength);
      }
      if (carCount > 1) {
        _segCarsScratch.length = 0;
        for (let i = 0; i < carCount; i++) _segCarsScratch.push(segCars[i]);
        if (carCount === 2) {
          if (compareSegCarsFarToNear(_segCarsScratch[0], _segCarsScratch[1]) > 0) {
            const tmp = _segCarsScratch[0];
            _segCarsScratch[0] = _segCarsScratch[1];
            _segCarsScratch[1] = tmp;
          }
        } else {
          _segCarsScratch.sort(compareSegCarsFarToNear);
        }
        segCars = _segCarsScratch;
      }

      for (let i = 0; i < carCount; i++) {
        const car = segCars[i];
        if (car._renderedFrame === frameId) continue;
        car._renderedFrame = frameId;

        const carCamZ = car._frameCamZ;
        const halfCarLen = (car.lenZ || SEGMENT_LENGTH * 1.3) * 0.5;
        if (carCamZ + halfCarLen <= MIN_CAR_CAM_Z) continue;

        if (carCamZ < foregroundThresholdZ) {
          const sortZ = resolveForegroundCarSortZ(
            car,
            carCamZ,
            hasPlayerRef,
            playerRefSortZ,
            -effectiveCamWorldX,
            trackLength
          );
          const item = pushForegroundItem(FG_KIND_TRAFFIC_CAR, sortZ, 0);
          item.car = car;
          item.carCamZ = carCamZ;
        } else {
          renderTrafficCar(ctx, car, carCamZ);
        }
      }
    }

    if (hasSprites && segCamZ > MIN_SPRITE_CAM_Z) {
      const spriteScale = seg.p1.screen.scale, spriteBaseX = seg.p1.screen.x, spriteY = seg.p1.screen.y;
      const inForeground = segCamZ < foregroundThresholdZ;

      for (let i = 0; i < seg.sprites.length; i++) {
        const sp = seg.sprites[i];
        if (sp.type === 'city_building_3d' || sp.type === 'city_building_bg') continue;
        const spriteX = spriteBaseX + spriteScale * sp.offset * ROAD_WIDTH * PROJ_HALF_WIDTH;
        const isArch = sp.type === 'start_arch' || sp.type === 'checkpoint_arch';
        const isStartFinish = sp.type === 'start_arch';

        if (inForeground) {
          if (!isLowTier) renderSpriteGroundShadow(ctx, sp, spriteScale, spriteX, spriteY, seg.clip);
          const item = pushForegroundItem(isArch ? FG_KIND_ARCH_FULL : FG_KIND_SPRITE, segCamZ, isArch ? 3 : 2);
          item.sprite = sp;
          item.scale = spriteScale;
          item.x = spriteX;
          item.y = spriteY;
          item.clip = seg.clip;
          item.distRatio = distRatio;
          item.isStartFinish = isStartFinish;
        } else {
          renderSprite(ctx, sp, spriteScale, spriteX, spriteY, seg.clip, distRatio, !isLowTier);
          if (isArch) {
            if (segCamZ < foregroundThresholdZ + 220) {
              const item = pushForegroundItem(FG_KIND_ARCH_BEAM, Math.min(segCamZ, activePlayerCenterZ - 0.5), 3);
              item.scale = spriteScale;
              item.x = spriteX;
              item.y = spriteY;
              item.clip = seg.clip;
              item.distRatio = distRatio;
              item.isStartFinish = isStartFinish;
            } else {
              renderOverheadArchBeam(ctx, spriteScale, spriteX, spriteY, seg.clip, isStartFinish, distRatio);
            }
          }
        }
      }
    }
  }

  // 3. Отрисовка отсортированной очереди переднего плана от дальних к ближним
  if (!isDetachedGameOverCar) {
    const item = pushForegroundItem(FG_KIND_PLAYER_CAR, activePlayerCenterZ, 0);
    item.isParkedPlayer = false;
    item.carCamZ = activePlayerCenterZ;
  } else if (hasParkedPlayerInScene) {
    const item = pushForegroundItem(FG_KIND_PLAYER_CAR, parkedPlayerCamZ, 0);
    item.isParkedPlayer = true;
    item.carCamZ = parkedPlayerCamZ;
  }

  if (_foregroundItems.length > 1) _foregroundItems.sort(compareForegroundItemsFarToNear);
  _hoodParticlesRendered = false;

  for (let i = 0; i < _foregroundItems.length; i++) {
    const item = _foregroundItems[i];
    switch (item.kind) {
      case FG_KIND_PLAYER_CAR:
        renderPlayerCar(ctx, item.isParkedPlayer ? item.carCamZ : null, item.isParkedPlayer ? null : renderHoodParticlesLayer);
        break;
      case FG_KIND_TRAFFIC_CAR:
        renderTrafficCar(ctx, item.car, item.carCamZ);
        break;
      case FG_KIND_GUARDRAIL:
        renderGuardrail(ctx, item.seg, item.distRatio, item.drawShadow);
        break;
      case FG_KIND_SPRITE:
        renderSprite(ctx, item.sprite, item.scale, item.x, item.y, item.clip, item.distRatio, false);
        break;
      case FG_KIND_ARCH_FULL:
        renderOverheadArchPillarsClipped(ctx, item.scale, item.x, item.y, item.clip, item.isStartFinish, false, item.distRatio);
        renderOverheadArchBeam(ctx, item.scale, item.x, item.y, item.clip, item.isStartFinish, item.distRatio);
        break;
      case FG_KIND_ARCH_BEAM:
        renderOverheadArchBeam(ctx, item.scale, item.x, item.y, item.clip, item.isStartFinish, item.distRatio);
        break;
      case FG_KIND_BUILDING_3D:
        render3DBuilding(ctx, item.sprite, item.seg, item.distRatio);
        break;
    }
  }

  // 4. Внешние частицы, периферийные штрихи скорости и HUD
  renderParticles(ctx, _hoodParticlesRendered ? 'foreground' : 'all');
  renderSpeedLines(ctx);
  if (hasRollTransform) ctx.restore();
  renderHUD(ctx);
  if (scaleX !== 1 || scaleY !== 1) ctx.setTransform(1, 0, 0, 1, 0, 0);
}