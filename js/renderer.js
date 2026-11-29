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
import { state, findSegment } from './state.js';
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
  const isSoftLight = state.settings.lightStyle === 'soft';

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
      ctx.fillStyle = p.color;
      if (r <= 2.2) {
        // Мелкие искры в жёстком режиме рисуются быстрым квадратом без тесселяции окружности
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
  const segments = state.segments;
  const trackLength = state.trackLength;

  // Плавный непрерывный зум крена камеры вместо порогового скачка ctx.scale(1.03, 1.03) на скорости ~100 км/ч.
  // На прямых участках (absRoll <= 1e-5) матрица контекста остаётся единичной для аппаратного ускорения fillRect/clip.
  const absRoll = Math.abs(state.cameraRoll);
  const hasRollTransform = absRoll > 1e-5;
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
    return;
  }

  const baseSegment = findSegment(state.position);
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
  const invDrawDist = 1 / DRAW_DISTANCE;
  let farthestProjectedSeg = null;

  // 1а. Прямой проход (от камеры к горизонту): проекция вершин, расчёт линии отсечения холмов (seg.clip) и видимости
  for (let n = 0; n < DRAW_DISTANCE; n++) {
    const segIndex = (baseSegment.index + n) % segments.length;
    const seg = segments[segIndex];
    const looped = seg.index < baseSegment.index;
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
      // Обратный склон холма за перегибом на шоссе: рисуем без отсечения по maxY,
      // так как в обратном проходе художника ближний холм сам перекроет скрытую часть суши, а берег слева останется целым
      if (!isCircuit && seg.p2.camera.z > state.activeCameraDepth && seg.p1.screen.y < LOGICAL_HEIGHT + 24) {
        _segDrawKind[n] = 2;
      }
      continue;
    }

    if (seg.p2.screen.y >= maxY) {
      // На прибрежном шоссе низину за гребнем холма тоже рисуем в обратном проходе (без изменения maxY),
      // чтобы при левом изгибе трассы не возникали дыры с просвечивающим океаном в береговой линии
      if (!isCircuit && seg.p2.screen.y < LOGICAL_HEIGHT + 24) {
        _segDrawKind[n] = 1;
      }
      continue;
    }

    _segDrawKind[n] = 1;
    maxY = seg.p2.screen.y;
  }

  // 1а-бис. Смыкание дальней береговой линии от границы DRAW_DISTANCE до линии горизонта (устраняет обрыв в воду)
  if (!isCircuit && farthestProjectedSeg) {
    renderHorizonCoastClosure(ctx, farthestProjectedSeg);
  }

  // 1б. Обратный проход художника (от горизонта к камере): ближние холмы и береговые откосы чисто перекрывают дальние
  for (let n = DRAW_DISTANCE - 1; n >= 0; n--) {
    const kind = _segDrawKind[n];
    if (kind === 0) continue;
    const seg = segments[(baseSegment.index + n) % segments.length];
    if (kind === 1) {
      renderSegment(ctx, seg, n, _segFogAlpha[n]);
    } else {
      renderCoastalBackface(ctx, seg, n, _segFogAlpha[n]);
    }
  }

  // 1в. Слой поверхности мира: перспективная неоновая сетка на обочине, свет фар и отражения на мокром асфальте
  renderNeonGroundGrid(ctx, baseSegment);
  renderRoadHeadlights(ctx);
  renderWetRoadReflections(ctx, baseSegment);

  // 1г. Второй слой городской застройки в кольцевом режиме (спрайтовые небоскрёбы строго позади 3D-домов и улицы)
  if (isCircuit) {
    for (let n = DRAW_DISTANCE - 1; n >= 0; n--) {
      const seg = segments[(baseSegment.index + n) % segments.length];
      if (seg.sprites.length === 0) continue;
      const segCamZ = seg.p1.camera.z;
      if (segCamZ <= MIN_SPRITE_CAM_Z) continue;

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
  for (let n = DRAW_DISTANCE - 1; n >= 0; n--) {
    const segIndex = (baseSegment.index + n) % segments.length;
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
    if (state.gameMode === 'circuit' && segCamZ > MIN_GUARDRAIL_CAM_Z && (seg.guardrailLeft || seg.guardrailRight)) {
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
  flushAnamorphicFlares(ctx);
  renderSpeedLines(ctx);

  if (hasRollTransform) {
    ctx.restore();
  }

  // 5. Приборная панель и интерфейс поверх 3D-сцены
  renderHUD(ctx);
}