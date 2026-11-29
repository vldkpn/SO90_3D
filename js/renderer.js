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
  flushAnamorphicFlares,
  renderSpeedLines
} from './renderCore.js';
import {
  renderBackground,
  renderHorizonCoastClosure
} from './renderBackdrop.js';
import {
  renderSegment,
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

// Кэши разобранных цветов и запечённых offscreen-спрайтов мягких частиц
const particleColorCache = new Map();
const softParticleSpriteCache = new Map();
const SOFT_PARTICLE_TEX_SIZE = 48;

// Типы 3D-объектов в единой очереди сортировки переднего плана (от дальних к ближним по camera.z)
const FG_KIND_PLAYER_CAR = 0;
const FG_KIND_TRAFFIC_CAR = 1;
const FG_KIND_GUARDRAIL = 2;
const FG_KIND_SPRITE = 3;
const FG_KIND_ARCH_FULL = 4;
const FG_KIND_ARCH_BEAM = 5;
const FG_KIND_BUILDING_3D = 6;

// Постоянный пул слотов переднего плана (0 аллокаций в куче при обгонах и проезде мимо столбов/арок)
const _fgItemPool = [];
const _foregroundItems = [];
const _segCarsScratch = [];
// Типизированные буферы обратного прохода полотна (0 аллокаций: 0 — пропуск, 1 — полотно, 2 — откос за перегибом холма)
const _segDrawKind = new Uint8Array(DRAW_DISTANCE);
const _segFogAlpha = new Float32Array(DRAW_DISTANCE);
let _hoodParticlesRendered = false;

// Переиспользуемый дескриптор для слияния дальних субпиксельных сегментов дороги без аллокаций в куче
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

/**
 * Выдаёт переиспользуемый слот очереди переднего плана без создания новых объектов
 */
function pushForegroundItem(kind, sortZ, tieOrder) {
  const idx = _foregroundItems.length;
  let slot = _fgItemPool[idx];
  if (!slot) {
    slot = {
      kind: 0,
      sortZ: 0,
      tieOrder: 0,
      car: null,
      carCamZ: 0,
      isParkedPlayer: false,
      seg: null,
      sprite: null,
      scale: 0,
      x: 0,
      y: 0,
      clip: LOGICAL_HEIGHT,
      distRatio: 0,
      isStartFinish: false,
      drawShadow: false
    };
    _fgItemPool.push(slot);
  }
  slot.kind = kind;
  slot.sortZ = sortZ;
  slot.tieOrder = tieOrder;
  _foregroundItems.push(slot);
  return slot;
}

// Статичные функции-компараторы (исключают создание стрелочных замыканий на каждом вызове Array.sort)
function compareSegCarsFarToNear(a, b) {
  return b._frameCamZ - a._frameCamZ;
}

function compareForegroundItemsFarToNear(a, b) {
  const dz = b.sortZ - a.sortZ;
  if (Math.abs(dz) > 1e-3) return dz;
  return a.tieOrder - b.tieOrder;
}

/**
 * Разбор цвета частицы (#hex или rgba) с кэшированием результата для мягких радиальных спрайтов
 */
function parseParticleColor(color) {
  const cached = particleColorCache.get(color);
  if (cached) return cached;

  let parsed = { r: 220, g: 220, b: 230, a: 0.7, isLuminous: false, spriteKey: '220,220,230,0' };
  if (typeof color === 'string') {
    if (color.charCodeAt(0) === 35 && color.length === 7) {
      const num = parseInt(color.slice(1), 16);
      if (!Number.isNaN(num)) {
        const lower = color.toLowerCase();
        const r = (num >> 16) & 255;
        const g = (num >> 8) & 255;
        const b = num & 255;
        const isLuminous = lower === '#ffbe0b' || lower === '#ff7b00';
        parsed = { r, g, b, a: 1.0, isLuminous, spriteKey: `${r},${g},${b},${isLuminous ? 1 : 0}` };
      }
    } else if (color.startsWith('rgba(') || color.startsWith('rgb(')) {
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
      if (m) {
        const r = Math.round(Number(m[1]));
        const g = Math.round(Number(m[2]));
        const b = Math.round(Number(m[3]));
        const a = m[4] !== undefined ? Number(m[4]) : 1.0;
        parsed = { r, g, b, a, isLuminous: false, spriteKey: `${r},${g},${b},0` };
      }
    }
  }

  // Плавное FIFO-вытеснение старейшей записи без полного сброса кэша
  if (particleColorCache.size >= 256) {
    particleColorCache.delete(particleColorCache.keys().next().value);
  }
  particleColorCache.set(color, parsed);
  return parsed;
}

/**
 * Кэшированный offscreen-спрайт мягкой частицы (заменяет сотни вызовов createRadialGradient за кадр)
 */
function getSoftParticleSprite(c) {
  let sprite = softParticleSpriteCache.get(c.spriteKey);
  if (sprite) return sprite;

  const size = SOFT_PARTICLE_TEX_SIZE;
  const half = size * 0.5;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (octx) {
    const grad = octx.createRadialGradient(half, half, half * 0.07, half, half, half);
    if (c.isLuminous) {
      grad.addColorStop(0.0, 'rgba(255, 253, 232, 0.96)');
      grad.addColorStop(0.32, `rgba(${c.r}, ${c.g}, ${c.b}, 0.72)`);
      grad.addColorStop(0.70, `rgba(${c.r}, ${Math.round(c.g * 0.55)}, 0, 0.22)`);
      grad.addColorStop(1.0, `rgba(${c.r}, ${Math.round(c.g * 0.4)}, 0, 0.0)`);
    } else {
      grad.addColorStop(0.0, `rgba(${c.r}, ${c.g}, ${c.b}, 0.92)`);
      grad.addColorStop(0.45, `rgba(${c.r}, ${c.g}, ${c.b}, 0.46)`);
      grad.addColorStop(1.0, `rgba(${c.r}, ${c.g}, ${c.b}, 0.0)`);
    }
    octx.fillStyle = grad;
    octx.beginPath();
    octx.arc(half, half, half, 0, Math.PI * 2);
    octx.fill();
  }

  // Плавное FIFO-вытеснение исключает пересоздание десятков offscreen-канвасов посреди кадра
  if (softParticleSpriteCache.size >= 64) {
    softParticleSpriteCache.delete(softParticleSpriteCache.keys().next().value);
  }
  softParticleSpriteCache.set(c.spriteKey, off);
  return off;
}

/**
 * Отрисовка системы частиц с фильтрацией по 3D-слою ('hood' — из-под переднего капота за кабиной,
 * 'foreground' — шины, пыль, выхлоп и внешние искры поверх машины, 'all' — все частицы).
 */
function renderParticles(ctx, layerMode = 'all') {
  if (!state.settings.particlesEnabled) return;
  const particles = state.particles;
  if (!particles.length) return;

  const onlyHood = layerMode === 'hood';
  const skipHood = layerMode === 'foreground';
  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const isSoftLight = state.settings.lightStyle === 'soft';
  const fastRectParticles = profile.tier === 'low';

  ctx.save();
  if (isSoftLight) {
    let activeComposite = 'source-over';
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const isHood = Boolean(p.isHood);
      if ((onlyHood && !isHood) || (skipHood && isHood)) continue;

      const alpha = MathUtil.clamp(p.life / p.maxLife, 0, 1);
      if (alpha <= 0.01) continue;

      const c = parseParticleColor(p.color);
      const r = c.isLuminous
        ? Math.max(2.5, p.size * 2.1)
        : Math.max(2.5, p.size * (p.expandRate > 0 ? 1.5 : 1.3));

      if (p.x + r < -16 || p.x - r > LOGICAL_WIDTH + 16 || p.y + r < -16 || p.y - r > LOGICAL_HEIGHT + 16) {
        continue;
      }

      const targetComposite = c.isLuminous ? 'screen' : 'source-over';
      if (targetComposite !== activeComposite) {
        ctx.globalCompositeOperation = targetComposite;
        activeComposite = targetComposite;
      }

      ctx.globalAlpha = c.isLuminous ? alpha : c.a * alpha;
      ctx.drawImage(getSoftParticleSprite(c), p.x - r, p.y - r, r * 2, r * 2);
    }
  } else {
    let lastColor = '';
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const isHood = Boolean(p.isHood);
      if ((onlyHood && !isHood) || (skipHood && isHood)) continue;

      const alpha = MathUtil.clamp(p.life / p.maxLife, 0, 1);
      if (alpha <= 0.01) continue;

      const r = p.size;
      if (p.x + r < -16 || p.x - r > LOGICAL_WIDTH + 16 || p.y + r < -16 || p.y - r > LOGICAL_HEIGHT + 16) {
        continue;
      }

      ctx.globalAlpha = alpha;
      if (p.color !== lastColor) {
        ctx.fillStyle = p.color;
        lastColor = p.color;
      }
      if (fastRectParticles || r <= 2.4) {
        // На профиле Low и для мелких искр избегаем тесселяции окружности arc()
        ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

/**
 * Статичный колбэк отрисовки слоя дыма и искр капота внутри 3D-прохода машины игрока (0 замыканий в кадре)
 */
function renderHoodParticlesLayer(ctx) {
  _hoodParticlesRendered = true;
  renderParticles(ctx, 'hood');
}

/**
 * Главный конвейер отрисовки кадра 3D-сцены, эффектов Synthwave и HUD
 */
export function renderFrame(ctx) {
  const frameId = ++state.frameCounter;
  resetSynthwaveFxBatches();

  const LOGICAL_WIDTH = state.logicalWidth;
  const profile = getActiveRenderProfile();
  const segments = state.segments;
  const trackLength = state.trackLength;

  // Синхронизируем единый масштабный трансформ логического пространства (logicalWidth × 540) с фактическим буфером канваса.
  // При renderScale < 1.0 буфер физически меньше в ~1.5..2.4× по пикселям, но вся геометрия остаётся в логических координатах.
  const canvasEl = ctx.canvas;
  const scaleX = canvasEl && LOGICAL_WIDTH > 0 ? canvasEl.width / LOGICAL_WIDTH : 1;
  const scaleY = canvasEl && LOGICAL_HEIGHT > 0 ? canvasEl.height / LOGICAL_HEIGHT : 1;
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  // На профилях Low/Medium отключаем вращение всей матрицы контекста (ctx.rotate), чтобы Skia/GPU
  // использовали аппаратный быстрый путь fillRect/drawImage без повёрнутой полигональной растеризации.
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

  const baseSegment = findSegment(state.position);
  const baseIdx = baseSegment.index;
  const basePercent = MathUtil.percentRemaining(state.position, SEGMENT_LENGTH);
  const playerFocusZ = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const playerSegment = findSegment(playerFocusZ);
  const playerPercent = MathUtil.percentRemaining(playerFocusZ, SEGMENT_LENGTH);
  const playerY = playerSegment
    ? MathUtil.lerp(playerSegment.p1.world.y, playerSegment.p2.world.y, playerPercent)
    : 0;

  const effectiveCamXNorm = state.playerX - state.cameraLagX;
  const effectiveCamWorldX = effectiveCamXNorm * ROAD_WIDTH;
  const cameraWorldY = playerY + CAMERA_HEIGHT;

  // Передаём точную мировую высоту камеры, чтобы плоский океан сохранял строгую горизонталь на холмах
  renderBackground(ctx, cameraWorldY);

  // Запас +18px снизу гарантирует закрытие нижних углов экрана при максимальном угле крена камеры
  let maxY = LOGICAL_HEIGHT + 18 + Math.max(0, state.cameraPitch);

  // C1-непрерывный квадратичный интеграл кривизны от точной позиции камеры внутри baseSegment:
  // полностью устраняет пилообразный скачок дороги и машин при смене сегмента (basePercent: 0.999 -> 0.000)
  let x = 0.5 * baseSegment.curve * basePercent * basePercent;
  let dx = -(baseSegment.curve * basePercent);

  const isCircuit = state.gameMode === 'circuit';
  let farthestProjectedSeg = null;

  // 1а. Прямой проход (от камеры к горизонту): проекция вершин, расчёт линии отсечения холмов (seg.clip) и видимости
  for (let n = 0; n < drawDist; n++) {
    const segIndex = (baseIdx + n) % totalSegs;
    const seg = segments[segIndex];
    const looped = seg.index < baseIdx;
    const camZ = state.position - (looped ? trackLength : 0);
    const stepX = dx + 0.5 * seg.curve;

    project(
      seg.p1,
      effectiveCamWorldX - x,
      cameraWorldY,
      camZ,
      state.activeCameraDepth,
      LOGICAL_WIDTH,
      LOGICAL_HEIGHT,
      ROAD_WIDTH,
      state.cameraPitch
    );
    project(
      seg.p2,
      effectiveCamWorldX - x - stepX,
      cameraWorldY,
      camZ,
      state.activeCameraDepth,
      LOGICAL_WIDTH,
      LOGICAL_HEIGHT,
      ROAD_WIDTH,
      state.cameraPitch
    );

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

    if (seg.p1.camera.z <= state.activeCameraDepth) {
      continue;
    }

    if (seg.p2.screen.y >= seg.p1.screen.y) {
      // Обратный склон холма за перегибом на шоссе: рисуем только если левая береговая кромка реально попадает в экран
      if (
        !isCircuit &&
        seg.p2.camera.z > state.activeCameraDepth &&
        seg.p1.screen.y < LOGICAL_HEIGHT + 24 &&
        (!isLowTier || seg.p1.screen.w >= 3.0) &&
        Math.max(seg.p1.screen.x - seg.p1.screen.w * 1.14, seg.p2.screen.x - seg.p2.screen.w * 1.14) > -48
      ) {
        _segDrawKind[n] = 2;
      }
      continue;
    }

    if (seg.p2.screen.y >= maxY) {
      // Низина за гребнем холма: полотно и правая обочина полностью перекрыты ближним холмом,
      // поэтому на прибрежном шоссе вместо полного сегмента дороги (kind=1) рисуем только лёгкий береговой срез (kind=2),
      // если он попадает в левую часть экрана (экономит до ~80% draw calls на холмах без дыр в береговой линии).
      if (
        !isCircuit &&
        seg.p2.screen.y < LOGICAL_HEIGHT + 24 &&
        (!isLowTier || seg.p1.screen.w >= 3.0) &&
        Math.max(seg.p1.screen.x - seg.p1.screen.w * 1.14, seg.p2.screen.x - seg.p2.screen.w * 1.14) > -48
      ) {
        _segDrawKind[n] = 2;
      }
      continue;
    }

    _segDrawKind[n] = 1;
    maxY = seg.p2.screen.y;
  }

  // 1а-бис. Смыкание дальней береговой линии от границы drawDist до линии горизонта (устраняет обрыв в воду)
  if (!isCircuit && farthestProjectedSeg) {
    renderHorizonCoastClosure(ctx, farthestProjectedSeg);
  }

  // 1б. Обратный проход художника (от горизонта к камере) с динамическим слиянием дальних субпиксельных сегментов
  const mergeMinSlicePx = profile.roadMergeMinSlicePx || 0;
  const mergeStartN = Math.max(22, Math.floor((profile.roadDetailMaxDist || 60) * 0.55));
  const mergeMaxSpan = isLowTier ? 4 : (profile.tier === 'medium' ? 3 : 2);
  const colorFreeMergeN = Math.max(mergeStartN + 12, Math.floor(drawDist * 0.58));

  for (let n = drawDist - 1; n >= 0; n--) {
    const kind = _segDrawKind[n];
    if (kind === 0) continue;
    const farSeg = segments[(baseIdx + n) % totalSegs];

    if (kind === 1) {
      if (
        mergeMinSlicePx > 0 &&
        n >= mergeStartN &&
        !farSeg.isStartFinish &&
        !farSeg.isCheckpoint &&
        farSeg.skidMarks.length === 0 &&
        (farSeg.p1.screen.y - farSeg.p2.screen.y) < mergeMinSlicePx
      ) {
        let nearN = n;
        let nearSeg = farSeg;
        const farTopY = farSeg.p2.screen.y;
        const maxMergedH = mergeMinSlicePx * 2.2;

        for (let span = 1; span < mergeMaxSpan; span++) {
          const candN = n - span;
          if (candN < mergeStartN || _segDrawKind[candN] !== 1) break;
          const candSeg = segments[(baseIdx + candN) % totalSegs];
          if (candSeg.isStartFinish || candSeg.isCheckpoint || candSeg.skidMarks.length > 0) break;
          if (candN < colorFreeMergeN && candSeg.color.isDark !== farSeg.color.isDark) break;
          if (Math.abs(candSeg.curve - farSeg.curve) > 1.8) break;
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

      renderSegment(ctx, farSeg, n, _segFogAlpha[n]);
    } else {
      renderCoastalBackface(ctx, farSeg, n, _segFogAlpha[n]);
    }
  }

  // 1в. Слой поверхности мира: перспективная неоновая сетка на обочине, свет фар и отражения на мокром асфальте
  if (profile.enableNeonGrid) {
    renderNeonGroundGrid(ctx, baseSegment);
  }
  renderRoadHeadlights(ctx);
  renderWetRoadReflections(ctx, baseSegment);

  // 1г. Второй слой городской застройки в кольцевом режиме (спрайтовые небоскрёбы строго позади 3D-домов и улицы)
  if (isCircuit) {
    const bgMaxN = isLowTier ? Math.min(drawDist - 1, Math.round(drawDist * 0.72)) : (drawDist - 1);
    const bgMinRoadW = isLowTier ? 3.8 : 1.5;

    for (let n = bgMaxN; n >= 0; n--) {
      const seg = segments[(baseIdx + n) % totalSegs];
      if (seg.sprites.length === 0) continue;
      if (seg.p1.camera.z <= MIN_SPRITE_CAM_Z || seg.p1.screen.w < bgMinRoadW) continue;

      const spriteScale = seg.p1.screen.scale;
      const spriteBaseX = seg.p1.screen.x;
      const spriteY = seg.p1.screen.y;
      const distRatio = Math.max(0, n - basePercent) * invDrawDist;

      for (let i = 0; i < seg.sprites.length; i++) {
        const sp = seg.sprites[i];
        if (sp.type !== 'city_building_bg') continue;
        const spriteX = spriteBaseX + (spriteScale * sp.offset * ROAD_WIDTH * PROJ_HALF_WIDTH);
        renderSprite(ctx, sp, spriteScale, spriteX, spriteY, seg.clip, distRatio, false);
      }
    }
  }

  const isTotalWreckGameOver =
    state.gameState === STATE.GAMEOVER &&
    state.gameMode !== 'circuit' &&
    state.visualDamage >= MAX_HARDCORE_COLLISIONS;
  const isDetachedGameOverCar = state.gameState === STATE.GAMEOVER && !isTotalWreckGameOver;

  const activePlayerCenterZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const playerRearCamZ = activePlayerCenterZ - PLAYER_LEN_Z * 0.5;

  let parkedPlayerCamZ = 0;
  let hasParkedPlayerInScene = false;
  if (isDetachedGameOverCar && !state.playerCarPassedByCamera) {
    parkedPlayerCamZ = getShortestTrackDz(state.position, state.stoppedPlayerZ, trackLength);
    if (parkedPlayerCamZ + PLAYER_LEN_Z * 0.5 <= MIN_CAR_CAM_Z) {
      state.playerCarPassedByCamera = true;
    } else {
      hasParkedPlayerInScene = true;
    }
  }

  const foregroundThresholdZ = hasParkedPlayerInScene
    ? Math.max(activePlayerCenterZ, parkedPlayerCamZ)
    : activePlayerCenterZ;

  _foregroundItems.length = 0;

  // 2. Обратный проход (от горизонта к камере): дальние объекты рисуются сразу,
  // а всё, что ближе центра машины игрока, собирается в Z-сортируемую очередь переднего плана
  for (let n = drawDist - 1; n >= 0; n--) {
    const segIndex = (baseIdx + n) % totalSegs;
    const seg = segments[segIndex];
    const segCamZ = seg.p1.camera.z;
    const distRatio = Math.max(0, n - basePercent) * invDrawDist;

    // 2.0 Первый слой городской застройки: объёмные 3D-дома (привязаны к дальнему торцу seg для чистого перекрытия)
    if (isCircuit && segCamZ > MIN_SAMPLE_CAM_Z && seg.sprites.length > 0) {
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

    // 2а. Отбойники сегмента
    if (isCircuit && segCamZ > MIN_GUARDRAIL_CAM_Z && (seg.guardrailLeft || seg.guardrailRight)) {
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

    // 2б. Машины сегмента (carCamZ внутри [p1.z, p2.z), т.е. дальше точки p1.z со статическими спрайтами)
    if (seg.cars.length > 0) {
      let segCars = seg.cars;
      const carCount = segCars.length;

      for (let i = 0; i < carCount; i++) {
        const c = segCars[i];
        c._frameCamZ = getShortestTrackDz(state.position, c.z, trackLength);
      }

      if (carCount === 2) {
        const c0 = segCars[0];
        const c1 = segCars[1];
        _segCarsScratch.length = 2;
        if (c0._frameCamZ >= c1._frameCamZ) {
          _segCarsScratch[0] = c0;
          _segCarsScratch[1] = c1;
        } else {
          _segCarsScratch[0] = c1;
          _segCarsScratch[1] = c0;
        }
        segCars = _segCarsScratch;
      } else if (carCount > 2) {
        _segCarsScratch.length = 0;
        for (let i = 0; i < carCount; i++) _segCarsScratch.push(segCars[i]);
        _segCarsScratch.sort(compareSegCarsFarToNear);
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
          const item = pushForegroundItem(FG_KIND_TRAFFIC_CAR, carCamZ, 0);
          item.car = car;
          item.carCamZ = carCamZ;
        } else {
          renderTrafficCar(ctx, car, carCamZ);
        }
      }
    }

    // 2в. Придорожные статические объекты и арки (расположены на ближней границе сегмента p1.z)
    if (segCamZ > MIN_SPRITE_CAM_Z && seg.sprites.length > 0) {
      const spriteScale = seg.p1.screen.scale;
      const spriteBaseX = seg.p1.screen.x;
      const spriteY = seg.p1.screen.y;
      const spriteCount = seg.sprites.length;

      if (segCamZ < foregroundThresholdZ) {
        for (let i = 0; i < spriteCount; i++) {
          const sp = seg.sprites[i];
          if (sp.type === 'city_building_3d' || sp.type === 'city_building_bg') continue;
          const spriteX = spriteBaseX + (spriteScale * sp.offset * ROAD_WIDTH * PROJ_HALF_WIDTH);
          const isArch = sp.type === 'start_arch' || sp.type === 'checkpoint_arch';

          // Тень кладём на землю сразу (под шины машин), а сам объект — в Z-очередь переднего плана
          renderSpriteGroundShadow(ctx, sp, spriteScale, spriteX, spriteY, seg.clip);

          const item = pushForegroundItem(
            isArch ? FG_KIND_ARCH_FULL : FG_KIND_SPRITE,
            segCamZ,
            isArch ? 3 : 2
          );
          item.sprite = sp;
          item.scale = spriteScale;
          item.x = spriteX;
          item.y = spriteY;
          item.clip = seg.clip;
          item.distRatio = distRatio;
          item.isStartFinish = sp.type === 'start_arch';
        }
      } else {
        for (let i = 0; i < spriteCount; i++) {
          const sp = seg.sprites[i];
          if (sp.type === 'city_building_3d' || sp.type === 'city_building_bg') continue;

          const spriteX = spriteBaseX + (spriteScale * sp.offset * ROAD_WIDTH * PROJ_HALF_WIDTH);
          const isArch = sp.type === 'start_arch' || sp.type === 'checkpoint_arch';

          renderSprite(ctx, sp, spriteScale, spriteX, spriteY, seg.clip, distRatio, true);

          if (isArch) {
            if (segCamZ < foregroundThresholdZ + 220) {
              // При заезде капота под арку её опоры уже позади центра машины, но верхняя балка остаётся над крышей
              const item = pushForegroundItem(
                FG_KIND_ARCH_BEAM,
                Math.min(segCamZ, activePlayerCenterZ - 0.5),
                3
              );
              item.scale = spriteScale;
              item.x = spriteX;
              item.y = spriteY;
              item.clip = seg.clip;
              item.distRatio = distRatio;
              item.isStartFinish = sp.type === 'start_arch';
            } else {
              renderOverheadArchBeam(ctx, spriteScale, spriteX, spriteY, seg.clip, sp.type === 'start_arch', distRatio);
            }
          }
        }
      }
    }
  }

  // 3. Добавляем автомобиль игрока в общую Z-очередь переднего плана и рисуем все ближние объекты строго от дальних к ближним
  if (!isDetachedGameOverCar) {
    const item = pushForegroundItem(FG_KIND_PLAYER_CAR, activePlayerCenterZ, 0);
    item.isParkedPlayer = false;
    item.carCamZ = activePlayerCenterZ;
  } else if (hasParkedPlayerInScene) {
    const item = pushForegroundItem(FG_KIND_PLAYER_CAR, parkedPlayerCamZ, 0);
    item.isParkedPlayer = true;
    item.carCamZ = parkedPlayerCamZ;
  }

  if (_foregroundItems.length > 1) {
    _foregroundItems.sort(compareForegroundItemsFarToNear);
  }

  _hoodParticlesRendered = false;

  for (let i = 0; i < _foregroundItems.length; i++) {
    const item = _foregroundItems[i];
    switch (item.kind) {
      case FG_KIND_PLAYER_CAR:
        renderPlayerCar(
          ctx,
          item.isParkedPlayer ? item.carCamZ : null,
          item.isParkedPlayer ? null : renderHoodParticlesLayer
        );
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

  // 4. Экранный слой внешних частиц, остаточные блики и линии скорости
  renderParticles(ctx, _hoodParticlesRendered ? 'foreground' : 'all');
  if (profile.enableAnamorphic) {
    flushAnamorphicFlares(ctx);
  }
  renderSpeedLines(ctx);

  if (hasRollTransform) {
    ctx.restore();
  }

  // 5. Приборная панель и интерфейс поверх 3D-сцены
  renderHUD(ctx);

  if (scaleX !== 1 || scaleY !== 1) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}