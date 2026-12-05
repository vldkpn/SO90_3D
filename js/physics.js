import {
  GAME_CONFIG,
  STATE,
  ROAD_WIDTH,
  SEGMENT_LENGTH,
  BASE_FOV,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  PLAYER_LEN_Z,
  PLAYER_WIDTH_NORM,
  BASE_MAX_KMH,
  MIN_ALLOWED_MAX_KMH,
  WORLD_UNITS_PER_METER,
  MAX_SPEED,
  MAX_REVERSE_SPEED,
  ACCEL,
  REVERSE_ACCEL,
  BRAKE_HIGH_SPEED,
  BRAKE_LOW_SPEED,
  DECEL,
  OFF_ROAD_DECEL,
  OFF_ROAD_LIMIT,
  CENTRIFUGAL_FORCE,
  STEER_SENSITIVITY,
  REVERSE_STEER_SENSITIVITY,
  PLAYER_MAX_LATERAL_X,
  OFF_ROAD_THRESHOLD_X,
  COLLISION_TIME_PENALTY,
  SCORE_PER_METER,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil, formatRaceTime, getShortestTrackDz } from './utils.js';
import { audio } from './audio.js';
import {
  state,
  findSegment,
  getPlayerWorldZ,
  getCurrentMaxAllowedKmh,
  getActiveRenderProfile,
  isOncomingBonusActive,
  showBanner,
  spawnParticles,
  recycleParticle
} from './state.js';
import { recordSkidMarks } from './track.js';
import { maintainTrafficDensity, updateTrafficOnly, moveCarToSegment } from './traffic.js';
import { t, formatPlaceText } from './i18n.js';

// Геометрические границы опор арок, отбойников и городских фасадов
const ARCH_PILLAR_HITBOX_OFFSET = 1.28;
const CITY_MAX_LATERAL_X = 2.02;
const RAIL_INNER_EDGE = 1.15;
const RAIL_OUTER_EDGE = 1.21;
const PLAYER_HALF_W = PLAYER_WIDTH_NORM * 0.5;
const RAIL_INNER_LIMIT = RAIL_INNER_EDGE - PLAYER_HALF_W;
const RAIL_OUTER_LIMIT = RAIL_OUTER_EDGE + PLAYER_HALF_W * 0.7;
const RAIL_RAMP_CAPTURE_LIMIT = RAIL_OUTER_EDGE + PLAYER_HALF_W * 0.45;

// Интеграл curveScroll за полный оборот трассы на 360° (для бесшовного азимутального параллакса)
const CIRCUIT_FULL_TURN_SCROLL = (Math.PI * 2 * SEGMENT_LENGTH) / 65;

const reducedMotionQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

const SPRITE_HITBOX_WIDTHS = Object.freeze({
  billboard: 0.24,
  chevron_left: 0.12,
  chevron_right: 0.12,
  palm: 0.08,
  lamp: 0.06
});

const ARCH_HIT_TARGETS = Object.freeze([
  Object.freeze({ offset: -ARCH_PILLAR_HITBOX_OFFSET, width: 0.11 }),
  Object.freeze({ offset:  ARCH_PILLAR_HITBOX_OFFSET, width: 0.11 })
]);

// Предрасчитанные таблицы вероятности дыма повреждений и оттенков дыма шин (0 аллокаций в кадре)
const DAMAGE_SMOKE_CHANCE = Object.freeze([0, 0.14, 0.26, 0.44, 0.66, 0.85]);
const SMOKE_ALPHA_STEPS = 32;
const TIRE_SMOKE_LIGHT_COLORS = Object.freeze(
  Array.from({ length: SMOKE_ALPHA_STEPS + 1 }, (_, i) =>
    `rgba(238, 240, 248, ${(0.24 + (i / SMOKE_ALPHA_STEPS) * 0.34).toFixed(2)})`
  )
);
const TIRE_SMOKE_MID_COLORS = Object.freeze(
  Array.from({ length: SMOKE_ALPHA_STEPS + 1 }, (_, i) =>
    `rgba(212, 216, 230, ${(0.20 + (i / SMOKE_ALPHA_STEPS) * 0.28).toFixed(2)})`
  )
);

// Диапазоны параметров частиц (переиспользуемые замороженные кортежи)
const RANGE_WRECK_SMOKE_SIZE = Object.freeze([7, 16]);
const RANGE_WRECK_SMOKE_LIFE = Object.freeze([0.6, 1.3]);
const RANGE_WRECK_SPARK_SIZE = Object.freeze([2, 4]);
const RANGE_WRECK_SPARK_LIFE = Object.freeze([0.2, 0.45]);
const RANGE_DAMAGE_SMOKE_LIFE = Object.freeze([0.45, 0.95]);
const RANGE_BACKFIRE_SIZE = Object.freeze([3, 6]);
const RANGE_BACKFIRE_LIFE = Object.freeze([0.14, 0.28]);
const RANGE_OFFROAD_DUST_SIZE = Object.freeze([3, 7]);
const RANGE_OFFROAD_DUST_LIFE = Object.freeze([0.25, 0.5]);
const RANGE_RAIL_SPARK_SIZE = Object.freeze([2, 4]);
const RANGE_RAIL_SPARK_LIFE = Object.freeze([0.15, 0.32]);
const RANGE_RIVAL_SPARK_SIZE = Object.freeze([2, 4.5]);
const RANGE_RIVAL_SPARK_LIFE = Object.freeze([0.2, 0.45]);
const RANGE_CRASH_SPARK_SIZE = Object.freeze([2, 5]);
const RANGE_CRASH_SPARK_LIFE = Object.freeze([0.25, 0.55]);
const RANGE_SPOILER_DEBRIS_SIZE = Object.freeze([2.5, 5.5]);
const RANGE_SPOILER_DEBRIS_LIFE = Object.freeze([0.28, 0.52]);

const _dynSizeRange = [0, 0];
const _dynLifeRange = [0, 0];
const _hitContext = { side: 'center', zone: 'front' };

const PLAYER_VX_DECAY_RATE = -Math.log(0.035);
const GUARDRAIL_SPEED_DECAY_RATE = -6 * Math.log(0.84);

const _checkedCars = [];
const _segIndicesToCheck = [];
let _lastComputedFov = -1;

function getMotionShakeScale() {
  return reducedMotionQuery && reducedMotionQuery.matches ? 0.25 : 1.0;
}

/**
 * Обновляет угловой параллакс неба, гор и городского скайлайна пропорционально пройденной дуге.
 */
function advanceParallaxOffsets(curveScroll) {
  if (state.gameMode === 'circuit') {
    state.skyOffset = MathUtil.wrap(state.skyOffset + curveScroll * (2 / CIRCUIT_FULL_TURN_SCROLL), 2);
    state.hillOffset = MathUtil.wrap(state.hillOffset + curveScroll * (1 / CIRCUIT_FULL_TURN_SCROLL), 1);
    state.cityOffset = MathUtil.wrap(state.cityOffset + curveScroll * (2 / CIRCUIT_FULL_TURN_SCROLL), 1);
  } else {
    state.skyOffset = MathUtil.wrap(state.skyOffset + curveScroll * 0.065, 2);
    state.hillOffset = MathUtil.wrap(state.hillOffset + curveScroll * 0.15, 1);
    state.cityOffset = MathUtil.wrap(state.cityOffset + curveScroll * 0.19, 1);
  }
}

/**
 * Непрерывная линейная интерполяция кривизны полотна по мировой координате Z.
 */
function sampleTrackCurve(worldZ) {
  const segments = state.segments;
  const len = segments.length;
  if (!len || !Number.isFinite(worldZ)) return 0;

  const exactIdx = MathUtil.wrap(worldZ, state.trackLength) / SEGMENT_LENGTH;
  const idx0 = Math.floor(exactIdx) % len;
  const idx1 = (idx0 + 1) % len;
  return MathUtil.lerp(segments[idx0].curve, segments[idx1].curve, exactIdx - Math.floor(exactIdx));
}

/**
 * Непрерывная линейная интерполяция продольного уклона (slope) по мировой координате Z.
 */
function sampleTrackSlope(worldZ) {
  const segments = state.segments;
  const len = segments.length;
  if (!len || !Number.isFinite(worldZ)) return 0;

  const exactIdx = MathUtil.wrap(worldZ, state.trackLength) / SEGMENT_LENGTH;
  const idx0 = Math.floor(exactIdx) % len;
  const idx1 = (idx0 + 1) % len;
  const s0 = segments[idx0];
  const s1 = segments[idx1];
  const slope0 = s0.slope !== undefined ? s0.slope : (s0.p2.world.y - s0.p1.world.y) / SEGMENT_LENGTH;
  const slope1 = s1.slope !== undefined ? s1.slope : (s1.p2.world.y - s1.p1.world.y) / SEGMENT_LENGTH;
  return MathUtil.lerp(slope0, slope1, exactIdx - Math.floor(exactIdx));
}

function addCandidateSpriteSeg(idx, totalSegs) {
  let wrapped = idx % totalSegs;
  if (wrapped < 0) wrapped += totalSegs;
  for (let i = 0; i < _segIndicesToCheck.length; i++) {
    if (_segIndicesToCheck[i] === wrapped) return;
  }
  _segIndicesToCheck.push(wrapped);
}

/**
 * Спавнит частицы моторного отсека в слой капота (между плоскостью капота и лобовым стеклом).
 */
function spawnHoodParticles(
  x,
  y,
  count,
  color,
  vxSpread,
  vyBase,
  sizeRange,
  lifeRange,
  gravity = -20,
  expandRate = 0,
  vxBias = 0
) {
  if (!state.settings.particlesEnabled) return;
  const particles = state.particles;
  const prevLen = particles.length;
  spawnParticles(x, y, count, color, vxSpread, vyBase, sizeRange, lifeRange, gravity, expandRate);
  for (let i = prevLen; i < particles.length; i++) {
    particles[i].isHood = true;
    if (vxBias !== 0) particles[i].vx += vxBias;
  }
}

/**
 * Однопроходное обновление активных частиц с возвратом завершившихся слотов в пул за O(1).
 */
function updateParticles(dt) {
  const particles = state.particles;
  const len = particles.length;
  if (len === 0) return;

  let writeIdx = 0;
  for (let i = 0; i < len; i++) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      recycleParticle(p);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += p.gravity * dt;
    if (p.expandRate !== 0) {
      p.size = Math.max(1, p.size + p.expandRate * dt);
    }
    particles[writeIdx++] = p;
  }
  particles.length = writeIdx;
}

function triggerGameOver(reasonTitle) {
  if (typeof state.onGameOver === 'function') {
    state.onGameOver(reasonTitle);
  }
}

function applyCollisionTimePenalty(seconds = COLLISION_TIME_PENALTY) {
  state.timeLeft = Math.max(0, state.timeLeft - seconds);
  state.timePenaltyFlash = 0.95;
  if (state.timeLeft <= 0) {
    state.timeLeft = 0;
    triggerGameOver(t('goTimeUp'));
    return true;
  }
  return false;
}

function shiftPlayerZ(delta, trackLength) {
  state.position = MathUtil.wrap(state.position + delta, trackLength);
  state.netForwardZ += delta;
  if (state.gameMode === 'circuit') {
    state.playerProgressZ += delta;
  }
}

/**
 * Генерирует искры, тряску и звук скользящего трения борта об отбойник или стену здания.
 */
function emitWallScrapeFeedback(sideSign, shakeBase, minSpeed, step60, shakeScale, particlesEnabled) {
  const absSpeed = Math.abs(state.speed);
  const scrapeIntensity = MathUtil.clamp(absSpeed / (MAX_SPEED * 0.52), 0, 1);
  state.impactShake = Math.max(state.impactShake, shakeBase * scrapeIntensity * shakeScale);
  if (absSpeed <= minSpeed) return;

  const anchors = state.playerScreenAnchors;
  if (particlesEnabled && Math.random() < Math.min(1, 0.85 * step60)) {
    spawnParticles(
      anchors.rearCenterX + sideSign * anchors.carW * 0.49,
      anchors.rearCenterY,
      2,
      '#ffbe0b',
      105,
      68,
      RANGE_RAIL_SPARK_SIZE,
      RANGE_RAIL_SPARK_LIFE
    );
  }
  if (state.guardrailSoundCooldown <= 0) {
    state.guardrailSoundCooldown = 0.15;
    audio.playGuardrailScrape();
  }
}

/**
 * Ограничивает поперечное положение игрока отбойниками и внешними границами трассы
 * после коллизий с машинами и пропами, исключая выталкивание сквозь рельс наружу.
 * Возвращает величину скорректированного смещения по X (в норм. единицах).
 */
function clampPlayerAgainstBarriers(refInsideX, maxLateralX) {
  const beforeClamp = state.playerX;
  const seg = findSegment(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z);

  if (state.gameMode === 'circuit' && state.difficulty === 'arcade' && seg) {
    for (let side = -1; side <= 1; side += 2) {
      const hasRail = side < 0 ? seg.guardrailLeft : seg.guardrailRight;
      if (!hasRail) continue;

      const wasInside = side * refInsideX <= RAIL_RAMP_CAPTURE_LIMIT;
      const currSideX = side * state.playerX;
      if (wasInside && currSideX > RAIL_INNER_LIMIT) {
        state.playerX = side * RAIL_INNER_LIMIT;
        if (side * state.playerVX > 0) {
          state.playerVX = -side * Math.abs(state.playerVX) * 0.30;
        }
      } else if (!wasInside && currSideX < RAIL_OUTER_LIMIT) {
        state.playerX = side * RAIL_OUTER_LIMIT;
        if (side * state.playerVX < 0) {
          state.playerVX = side * Math.abs(state.playerVX) * 0.30;
        }
      }
    }
  }

  state.playerX = MathUtil.clamp(state.playerX, -maxLateralX, maxLateralX);
  return state.playerX - beforeClamp;
}

/**
 * Регистрирует столкновение в шоссейных режимах: обновляет зональные вмятины, стадии спойлера,
 * штраф максимальной скорости, прочность и таймер. Возвращает true, если наступил Game Over.
 */
function registerCollision(damagePoints = 1, fatalReason = null, hitContext = _hitContext) {
  if (state.gameMode === 'circuit') return false;

  const isHardcore = state.difficulty === 'hardcore';
  const rawDmg = Math.max(1, damagePoints);
  const dmg = isHardcore ? rawDmg : Math.min(2, rawDmg);
  const penaltySec = Math.round(COLLISION_TIME_PENALTY);

  state.collisionCount += dmg;
  const cappedKmh = getCurrentMaxAllowedKmh();
  const cappedSpeed = MAX_SPEED * (cappedKmh / BASE_MAX_KMH);
  if (state.speed > cappedSpeed) state.speed = cappedSpeed;

  const speedPenaltySpan = Math.max(1, BASE_MAX_KMH - MIN_ALLOWED_MAX_KMH);
  const arcadeProgress = isHardcore
    ? 1
    : MathUtil.clamp((BASE_MAX_KMH - cappedKmh) / speedPenaltySpan, 0, 1);
  const isArcadeMaxPenalty = !isHardcore && cappedKmh <= MIN_ALLOWED_MAX_KMH;

  const zoneCap = (isHardcore || isArcadeMaxPenalty) ? 3 : (arcadeProgress >= 0.40 ? 2 : 1);
  const side = hitContext.side || 'center';
  const zone = hitContext.zone || 'front';
  const sideDelta = isHardcore ? Math.max(1, Math.min(2, dmg)) : 1;

  if (side === 'left') {
    state.leftDamage = Math.min(zoneCap, state.leftDamage + sideDelta);
  } else if (side === 'right') {
    state.rightDamage = Math.min(zoneCap, state.rightDamage + sideDelta);
  } else {
    if (state.leftDamage <= state.rightDamage) state.leftDamage = Math.min(zoneCap, state.leftDamage + 1);
    else state.rightDamage = Math.min(zoneCap, state.rightDamage + 1);
    if (dmg >= 2) {
      state.leftDamage = Math.min(zoneCap, state.leftDamage + 1);
      state.rightDamage = Math.min(zoneCap, state.rightDamage + 1);
    }
  }

  if (zone === 'rear') {
    state.rearDamage = Math.min(zoneCap, state.rearDamage + sideDelta);
  } else {
    if (zone === 'front') state.frontDamage = Math.min(zoneCap, state.frontDamage + sideDelta);
    if ((zone !== 'front' || dmg >= 2) && (isHardcore || arcadeProgress >= 0.30)) {
      state.rearDamage = Math.min(zoneCap, state.rearDamage + 1);
    }
  }

  const prevSpoilerStage = state.visualDamage === 0 ? 0 : (state.spoilerStage || 0);
  let nextVisDmg = isHardcore
    ? MAX_HARDCORE_COLLISIONS - Math.max(0, state.collisionsLeft - dmg)
    : Math.max(
        state.visualDamage,
        isArcadeMaxPenalty ? 4 : (arcadeProgress >= 0.60 ? 3 : (arcadeProgress >= 0.30 ? 2 : (arcadeProgress > 0 ? 1 : 0)))
      );

  if (state.spoilerDamageSide === 0 && nextVisDmg >= 2) {
    state.spoilerDamageSide = side === 'left'
      ? -1
      : (side === 'right'
          ? 1
          : (state.leftDamage !== state.rightDamage
              ? (state.leftDamage > state.rightDamage ? -1 : 1)
              : (Math.random() < 0.5 ? -1 : 1)));
  }

  const isFatalHardcore = isHardcore && (state.collisionsLeft - dmg) <= 0;
  let nextSpoilerStage = prevSpoilerStage;
  if (isHardcore) {
    if (isFatalHardcore || prevSpoilerStage >= 2) nextSpoilerStage = 3;
    else if (nextVisDmg >= 4) nextSpoilerStage = 2;
    else if (nextVisDmg >= 2) nextSpoilerStage = 1;
  } else if (isArcadeMaxPenalty) {
    nextSpoilerStage = 3;
  } else if (arcadeProgress >= 0.75) {
    nextSpoilerStage = Math.max(prevSpoilerStage, 2);
  } else if (arcadeProgress >= 0.30) {
    nextSpoilerStage = Math.max(prevSpoilerStage, 1);
  }
  state.spoilerStage = nextSpoilerStage;

  if (state.settings.particlesEnabled && nextSpoilerStage > prevSpoilerStage && nextSpoilerStage >= 2) {
    const anchors = state.playerScreenAnchors;
    const baseSide = state.spoilerDamageSide || -1;
    const snapSide = nextSpoilerStage === 2 ? baseSide : -baseSide;
    const debrisX = anchors.rearCenterX + snapSide * anchors.carW * 0.24;
    const debrisY = anchors.rearCenterY - anchors.carH * 0.28;
    spawnParticles(debrisX, debrisY, 5, '#f1f5f9', 185, 135, RANGE_SPOILER_DEBRIS_SIZE, RANGE_SPOILER_DEBRIS_LIFE);
    spawnParticles(debrisX, debrisY, 3, '#1c1630', 155, 115, RANGE_SPOILER_DEBRIS_SIZE, RANGE_SPOILER_DEBRIS_LIFE);
  }

  if (!isHardcore) {
    state.visualDamage = nextVisDmg;
    if (applyCollisionTimePenalty(COLLISION_TIME_PENALTY)) return true;
    const engineWarn = state.visualDamage >= 3 ? t('bannerEngineDamagedSuffix') : '';
    showBanner(t('bannerHitArcade', { sec: penaltySec, kmh: cappedKmh, engineWarn }), '#ff2a85', 1.9);
    return false;
  }

  state.collisionsLeft = Math.max(0, state.collisionsLeft - dmg);
  state.visualDamage = MAX_HARDCORE_COLLISIONS - state.collisionsLeft;
  if (state.collisionsLeft <= 0) {
    state.leftDamage = 3;
    state.rightDamage = 3;
    state.rearDamage = 3;
    state.frontDamage = 3;
    state.timeLeft = Math.max(0, state.timeLeft - COLLISION_TIME_PENALTY);
    triggerGameOver(fatalReason || t('goCarWrecked'));
    return true;
  }

  if (applyCollisionTimePenalty(COLLISION_TIME_PENALTY)) return true;
  showBanner(
    t('bannerHitHardcore', {
      sec: penaltySec,
      kmh: cappedKmh,
      left: state.collisionsLeft,
      max: MAX_HARDCORE_COLLISIONS
    }),
    '#ff2a85',
    1.9
  );
  return false;
}

/**
 * Пересчитывает текущую позицию игрока в пелотоне кольцевой гонки.
 */
export function computeCircuitRank() {
  let rank = 1;
  for (let i = 0; i < state.rivals.length; i++) {
    const r = state.rivals[i];
    if (r.finished || r.progressZ > state.playerProgressZ) rank++;
  }
  state.playerRank = rank;
}

/**
 * Плавная кинематика 3D-камеры (динамический FOV, наклон по рельефу pitch, инерция по X и крен roll).
 */
function updateCameraDynamics(dt) {
  const forwardRatio = MathUtil.clamp(state.speed / MAX_SPEED, 0, 1.05);

  const targetFov = (BASE_FOV - 4) + forwardRatio * 16;
  state.currentFov = Math.abs(targetFov - state.currentFov) < 1e-4
    ? targetFov
    : MathUtil.lerp(state.currentFov, targetFov, MathUtil.expSmoothing(5.5, dt));

  if (state.currentFov !== _lastComputedFov) {
    _lastComputedFov = state.currentFov;
    state.activeCameraDepth = 1 / Math.tan((state.currentFov * 0.5) * Math.PI / 180);
  }

  const camZ = state.position;
  const lookZ = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const blendedSlope = state.segments.length > 0
    ? sampleTrackSlope(camZ) * 0.45 + sampleTrackSlope(lookZ) * 0.55
    : 0;
  state.cameraPitch = MathUtil.lerp(
    state.cameraPitch,
    MathUtil.clamp(blendedSlope * 185, -42, 24),
    MathUtil.expSmoothing(6.5, dt)
  );

  const targetLagX = state.gameState === STATE.PLAYING ? state.steerVisual * 0.085 : 0;
  state.cameraLagX = MathUtil.lerp(state.cameraLagX, targetLagX, MathUtil.expSmoothing(8.0, dt));

  if (getActiveRenderProfile().enableCameraRoll) {
    const smoothCurve = (state.gameState === STATE.PLAYING && state.segments.length > 0)
      ? sampleTrackCurve(lookZ)
      : 0;
    const rollScale = reducedMotionQuery && reducedMotionQuery.matches ? 0.35 : 1.0;
    const targetRoll = MathUtil.clamp(-smoothCurve * forwardRatio * 0.0042 * rollScale, -0.022, 0.022);
    state.cameraRoll = MathUtil.lerp(state.cameraRoll, targetRoll, MathUtil.expSmoothing(6.0, dt));
    if (Math.abs(state.cameraRoll) < 1e-6 && Math.abs(targetRoll) < 1e-6) {
      state.cameraRoll = 0;
    }
  } else {
    state.cameraRoll = 0;
  }
}

/**
 * Симметрично передаёт продольный импульс между догоняющей и впереди идущей машиной в кольцевой гонке
 * (устраняет катапультирование ботов вперёд на +130 км/ч и нулевой импульс при ударе в корму игрока).
 */
function computeSymmetricRearBumpSpeeds(leaderSpeed, trailerSpeed) {
  const safeLeader = Math.max(0, leaderSpeed);
  const closing = Math.max(0, trailerSpeed - safeLeader);
  const newLeader = Math.min(MAX_SPEED * 0.995, safeLeader + closing * 0.34);
  const severity = MathUtil.clamp(closing / (MAX_SPEED * 0.25), 0.25, 1.0);
  const loss = Math.max(
    closing * 0.72,
    Math.max(0, trailerSpeed) * (1 - GAME_CONFIG.circuit.rearBumpSlowdownRatio) * severity
  );
  const newTrailer = Math.max(0, Math.min(trailerSpeed - loss, newLeader * 0.95));
  return { newLeader, newTrailer };
}

/**
 * Разрешает непрерывные (swept) коллизии автомобиля игрока с гражданским трафиком и ИИ-соперниками.
 * Возвращает true, если столкновение завершило заезд (Game Over).
 */
function resolveTrafficAndRivalCollisions(
  dt,
  prevPlayerX,
  playerLatVelNorm,
  maxLateralX,
  shakeScale,
  particlesEnabled
) {
  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  let playerWorldZ = getPlayerWorldZ();
  const centerSeg = findSegment(playerWorldZ);
  if (!centerSeg || totalSegs === 0) return false;

  const anchors = state.playerScreenAnchors;
  const scanSpan = Math.max(3, Math.ceil((Math.abs(state.speed) * dt + MAX_SPEED * dt) / SEGMENT_LENGTH) + 2);
  _checkedCars.length = 0;

  let segIdx = (centerSeg.index - scanSpan) % totalSegs;
  if (segIdx < 0) segIdx += totalSegs;

  for (let offset = -scanSpan; offset <= scanSpan; offset++) {
    const segCars = segments[segIdx].cars;
    if (++segIdx >= totalSegs) segIdx = 0;
    if (segCars.length === 0) continue;

    for (let i = 0; i < segCars.length; i++) {
      const car = segCars[i];
      if (_checkedCars.length > 0 && _checkedCars.indexOf(car) !== -1) continue;
      _checkedCars.push(car);

      const carNormX = car.x / ROAD_WIDTH;
      // Порог 0.95 соответствует реальной ширине 3D-кузовов (2 * BODY_W_MID = 0.94), исключая визуальное врезание бортов
      if (!MathUtil.overlap(state.playerX, PLAYER_WIDTH_NORM, carNormX, car.w, 0.95)) continue;

      const baseBlockDistZ = ((PLAYER_LEN_Z + (car.lenZ || SEGMENT_LENGTH * 1.3)) * 0.5) * 0.88;
      const dz = getShortestTrackDz(playerWorldZ, car.z, trackLength);
      const carVelZ = car.speed * car.dir;
      const relVelZ = state.speed - carVelZ;
      const prevDz = dz + relVelZ * dt;
      if (Math.max(prevDz, dz) <= -baseBlockDistZ || Math.min(prevDz, dz) >= baseBlockDistZ) continue;

      const preCollisionPlayerX = state.playerX;
      const preImpactPlayerSpeed = state.speed;
      const preImpactCarSpeed = car.speed;

      const dx = state.playerX - carNormX;
      const absDx = Math.abs(dx);
      const combinedHalfW = (PLAYER_WIDTH_NORM + car.w) * 0.5;
      const halfSpanX = combinedHalfW * 0.95;
      const minSepX = combinedHalfW * 0.965;
      const overlapRatio = absDx / Math.max(0.01, combinedHalfW);
      const penXNorm = Math.max(0, (halfSpanX - absDx) / Math.max(0.01, halfSpanX));
      const penZNorm = Math.max(0, (baseBlockDistZ - Math.abs(dz)) / baseBlockDistZ);
      const pushSign = dx >= 0 ? 1 : -1;
      const wasAhead = prevDz > 12;

      const carLatVelNorm = (car.latVel || 0) / ROAD_WIDTH + (car.vx || 0);
      const prevCarNormX = carNormX - carLatVelNorm * dt;
      const prevAbsDx = Math.abs(prevPlayerX - prevCarNormX);

      // Фронтальный и задний бамперные входы срабатывают только при реальном продольном сближении
      // и предварительном перекрытии по X (не путают притирание бортом при езде задним ходом с ударом в торец)
      const isFrontFaceEntry =
        relVelZ > 0 &&
        ((prevDz >= baseBlockDistZ * 0.86 && prevAbsDx < halfSpanX * 0.94) ||
          (dz > baseBlockDistZ * 0.62 && penZNorm < penXNorm * 0.85 && overlapRatio < 0.72));
      const isRearFaceEntry =
        relVelZ < 0 &&
        ((prevDz <= -baseBlockDistZ * 0.86 && prevAbsDx < halfSpanX * 0.94) ||
          (dz < -baseBlockDistZ * 0.62 && penZNorm < penXNorm * 0.85 && overlapRatio < 0.72));
      const isRearContact = (dz < 0 || prevDz < -12) && !wasAhead && isRearFaceEntry;

      const absRelVelZ = Math.abs(relVelZ);
      const relLatVelNorm = Math.abs(playerLatVelNorm - carLatVelNorm);
      const longBounceScale = MathUtil.clamp(absRelVelZ / (MAX_SPEED * 0.55), 0, 1.25);
      const sideBounceScale = preImpactPlayerSpeed <= 0
        ? MathUtil.clamp(relLatVelNorm / 2.4, 0.04, 0.22)
        : MathUtil.clamp(
            (Math.abs(preImpactPlayerSpeed) / (MAX_SPEED * 0.60)) * (0.35 + 0.65 * Math.min(1, relLatVelNorm / 1.4)),
            0.08,
            1.15
          );

      if (car.isRival) {
        const isRivalFrontBump =
          !isRearContact &&
          isFrontFaceEntry &&
          (prevDz >= baseBlockDistZ * 0.78 || (dz > baseBlockDistZ * 0.55 && preImpactPlayerSpeed > preImpactCarSpeed));

        if (isRivalFrontBump) {
          const penetration = Math.min(baseBlockDistZ * 2.2, Math.max(0, baseBlockDistZ - dz));
          shiftPlayerZ(-penetration, trackLength);
          playerWorldZ = getPlayerWorldZ();
          if (car.hitCooldown > 0 && state.speed > car.speed) {
            state.speed = car.speed;
          }
        } else if (isRearContact) {
          const penetration = Math.min(baseBlockDistZ * 2.2, Math.max(0, baseBlockDistZ + dz));
          if (preImpactCarSpeed > Math.max(0, preImpactPlayerSpeed) + 10) {
            const playerPushZ = penetration * 0.40;
            const rivalBackZ = penetration - playerPushZ + 4;
            shiftPlayerZ(playerPushZ, trackLength);
            playerWorldZ = getPlayerWorldZ();
            car.z = MathUtil.wrap(car.z - rivalBackZ, trackLength);
            car.progressZ -= rivalBackZ;
            moveCarToSegment(car);
            if (car.hitCooldown > 0 && car.speed > Math.max(0, state.speed)) {
              car.speed = Math.max(0, state.speed);
            }
          } else {
            shiftPlayerZ(penetration, trackLength);
            playerWorldZ = getPlayerWorldZ();
            if (state.speed < 0) state.speed = 0;
          }
        } else {
          state.playerX = carNormX + pushSign * minSepX;
          const clampedDelta = clampPlayerAgainstBarriers(preCollisionPlayerX, maxLateralX);
          // Если игрок прижат к отбойнику или стене, остаток раздвижения переносим на соперника внутрь трассы
          if (Math.abs(clampedDelta) > 1e-4) {
            car.x = MathUtil.clamp(car.x + clampedDelta * ROAD_WIDTH, -ROAD_WIDTH * 1.12, ROAD_WIDTH * 1.12);
          }
          if (state.speed < 0) {
            state.playerVX = 0;
            state.speed *= Math.exp(-1.8 * dt);
          }
        }

        const isLongitudinal = isRivalFrontBump || isRearContact;
        const hasRivalImpact = isLongitudinal
          ? absRelVelZ > MAX_SPEED * 0.025
          : (preImpactPlayerSpeed > 0 && relLatVelNorm > 0.28);
        if (car.hitCooldown <= 0 && hasRivalImpact) {
          const activeScale = isLongitudinal ? longBounceScale : sideBounceScale;
          car.hitCooldown = 0.35;
          state.impactShake = Math.max(state.impactShake, 0.65 * MathUtil.clamp(activeScale, 0.12, 1.0) * shakeScale);
          audio.playCrash(MathUtil.clamp(0.65 * Math.max(0.25, activeScale), 0.18, 0.85));

          if (isRivalFrontBump) {
            const { newLeader, newTrailer } = computeSymmetricRearBumpSpeeds(preImpactCarSpeed, preImpactPlayerSpeed);
            car.speed = newLeader;
            state.speed = newTrailer;
            state.playerVX += dx * 1.15 * longBounceScale;
          } else if (isRearContact && preImpactCarSpeed > Math.max(0, preImpactPlayerSpeed) + 10) {
            const { newLeader, newTrailer } = computeSymmetricRearBumpSpeeds(preImpactPlayerSpeed, preImpactCarSpeed);
            state.speed = Math.max(state.speed, newLeader);
            car.speed = newTrailer;
            car.braking = true;
          } else if (!isRearContact && preImpactPlayerSpeed > 0) {
            state.speed *= GAME_CONFIG.circuit.impactSlowdownRatio;
            state.playerVX += pushSign * 0.95 * sideBounceScale;
            car.vx -= pushSign * 0.80 * sideBounceScale;
          }

          if (particlesEnabled) {
            const sparkCount = Math.round(10 * MathUtil.clamp(activeScale, 0, 1));
            if (sparkCount > 0) {
              const sparkX = isRearContact
                ? anchors.rearCenterX - MathUtil.clamp(dx, -0.35, 0.35) * anchors.carW
                : anchors.centerX - dx * anchors.carW * 1.3;
              const sparkY = isRearContact ? anchors.rearCenterY : anchors.centerY;
              spawnParticles(sparkX, sparkY, sparkCount, '#ffbe0b', 190, 120, RANGE_RIVAL_SPARK_SIZE, RANGE_RIVAL_SPARK_LIFE);
            }
          }
        }
        continue;
      }

      // Гражданский автомобиль трафика (режимы 'oneway' и 'oncoming')
      const impactSpeedKmh = Math.round((Math.abs(preImpactPlayerSpeed) / MAX_SPEED) * BASE_MAX_KMH);
      const isHeadOn = !isRearContact && car.dir === -1 && (dz > 12 || wasAhead) && isFrontFaceEntry;
      const isRearEnd =
        !isRearContact &&
        car.dir === 1 &&
        isFrontFaceEntry &&
        (prevDz >= baseBlockDistZ * 0.78 || (dz > baseBlockDistZ * 0.55 && preImpactPlayerSpeed > preImpactCarSpeed));

      const hitSide = dx > 0.03 ? 'left' : (dx < -0.03 ? 'right' : 'center');
      const hitZone = isRearContact ? 'rear' : ((isHeadOn || isRearEnd) ? 'front' : 'side');
      let aiRearEndedForwardPlayer = false;

      if (isHeadOn || isRearEnd) {
        const penetration = Math.min(baseBlockDistZ * 2.2, Math.max(0, baseBlockDistZ - dz));
        shiftPlayerZ(-penetration, trackLength);
        playerWorldZ = getPlayerWorldZ();
        const carForwardVel = Math.max(0, carVelZ);
        if (state.speed > carForwardVel) {
          state.speed = isHeadOn ? 0 : carForwardVel;
        }
      } else if (isRearContact) {
        const penetration = Math.min(baseBlockDistZ * 2.2, Math.max(0, baseBlockDistZ + dz));
        if (car.dir === 1 && preImpactCarSpeed > Math.max(0, preImpactPlayerSpeed) + 10) {
          aiRearEndedForwardPlayer = preImpactPlayerSpeed >= -MAX_SPEED * 0.015;
          const playerPushZ = penetration * 0.40;
          const carBackZ = penetration - playerPushZ + 4;
          shiftPlayerZ(playerPushZ, trackLength);
          playerWorldZ = getPlayerWorldZ();
          car.z = MathUtil.wrap(car.z - carBackZ, trackLength);
          moveCarToSegment(car);

          const closing = preImpactCarSpeed - Math.max(0, preImpactPlayerSpeed);
          state.speed = Math.max(0, state.speed + closing * 0.28);
          car.speed = Math.min(preImpactCarSpeed * 0.45, Math.max(0, state.speed * 0.85));
          car.braking = true;
          car.damagedByPlayer = true;
          car.brakeForce = MAX_SPEED * 0.85;
          car.targetX = car.x;
        } else {
          shiftPlayerZ(penetration, trackLength);
          playerWorldZ = getPlayerWorldZ();
          if (state.speed < 0) state.speed = 0;
        }
      } else {
        state.playerX = MathUtil.clamp(carNormX + pushSign * minSepX, -maxLateralX, maxLateralX);
        if (state.speed < 0) {
          state.playerVX = 0;
          state.speed *= Math.exp(-1.8 * dt);
        } else if (car.dir === -1 && state.speed > 0) {
          state.speed *= 0.72;
        }
      }

      const isLongitudinal = isHeadOn || isRearEnd || isRearContact;
      const hasTrafficImpact = isLongitudinal
        ? absRelVelZ > MAX_SPEED * 0.032
        : (preImpactPlayerSpeed > 0 &&
            (relLatVelNorm > 0.34 || (car.dir === -1 && car.speed > MAX_SPEED * 0.05)));
      if (car.hitCooldown <= 0 && hasTrafficImpact) {
        const activeScale = isLongitudinal ? longBounceScale : sideBounceScale;
        car.hitCooldown = 1.5;
        state.impactShake = Math.max(state.impactShake, MathUtil.clamp(activeScale, 0.14, 1.0) * shakeScale);

        if (isHeadOn) {
          audio.playCrash(MathUtil.clamp(1.35 * Math.max(0.3, longBounceScale), 0.35, 1.35));
          car.speed = 0;
          car.braking = true;
          car.damagedByPlayer = true;
          car.targetX = car.x;
          state.speed = 0;
          state.playerVX += pushSign * (0.85 + overlapRatio * 0.95) * longBounceScale;
        } else if (isRearEnd) {
          audio.playCrash(MathUtil.clamp(1.0 * Math.max(0.25, longBounceScale), 0.25, 1.05));
          car.braking = true;
          car.damagedByPlayer = true;
          car.brakeForce = MAX_SPEED * 0.65;
          car.targetX = car.x;
          if (car.dir === 1) {
            state.speed = Math.min(state.speed, Math.max(0, preImpactCarSpeed * 0.75));
          }
          state.playerVX += pushSign * Math.max(0.95, absDx * 1.9) * longBounceScale;
        } else if (isRearContact) {
          audio.playCrash(MathUtil.clamp(0.60 * Math.max(0.22, longBounceScale), 0.18, 0.75));
          car.braking = true;
          car.damagedByPlayer = true;
          car.brakeForce = MAX_SPEED * 0.85;
          car.targetX = car.x;
          if (car.dir === -1) car.speed = 0;
        } else {
          audio.playCrash(MathUtil.clamp(0.75 * Math.max(0.22, sideBounceScale), 0.18, 0.85));
          car.braking = true;
          car.damagedByPlayer = true;
          car.brakeForce = MAX_SPEED * 0.65;
          if (preImpactPlayerSpeed > 0) {
            state.speed *= 0.80;
            state.playerVX += pushSign * 1.25 * sideBounceScale;
            car.x = MathUtil.clamp(car.x - pushSign * 110 * sideBounceScale, -ROAD_WIDTH * 0.82, ROAD_WIDTH * 0.82);
          }
          car.targetX = car.x;
        }

        if (particlesEnabled) {
          const sparkCount = Math.round(14 * MathUtil.clamp(activeScale, 0, 1));
          if (sparkCount > 0) {
            const sparkX = isRearContact
              ? anchors.rearCenterX - MathUtil.clamp(dx, -0.35, 0.35) * anchors.carW
              : anchors.centerX - dx * anchors.carW * 1.3;
            const sparkY = isRearContact ? anchors.rearCenterY : anchors.centerY;
            spawnParticles(sparkX, sparkY, sparkCount, '#ffbe0b', 220, 140, RANGE_CRASH_SPARK_SIZE, RANGE_CRASH_SPARK_LIFE);
          }
        }

        // Не штрафуем игрока потерей времени/прочности, если попутный бот сам догнал и толкнул его в задний бампер
        if (aiRearEndedForwardPlayer) continue;

        _hitContext.side = hitSide;
        _hitContext.zone = hitZone;
        if (car.dir === -1 && isHeadOn) {
          const instantWreckKmh = GAME_CONFIG.gameplay.headOnInstantWreckKmh;
          const oncomingDmg = impactSpeedKmh >= instantWreckKmh
            ? MAX_HARDCORE_COLLISIONS
            : Math.max(1, Math.floor(impactSpeedKmh / 20));
          const fatalMsg = impactSpeedKmh >= instantWreckKmh
            ? t('goHeadOnWreck', { kmh: impactSpeedKmh })
            : t('goCarWrecked');
          if (registerCollision(oncomingDmg, fatalMsg, _hitContext)) return true;
        } else if (registerCollision(1, t('goCarWrecked'), _hitContext)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Разрешает столкновения с придорожными объектами (опорами арок, пальмами, фонарями, щитами, шевронами).
 * Точечно отслеживает state.lastHitSprite, исключая сквозной пролёт через следующие столбы и опоры арок.
 */
function resolveSpriteObstacleCollisions(
  oldPlayerSeg,
  newPlayerSeg,
  prevPlayerX,
  netFrameDz,
  maxLateralX,
  shakeScale,
  particlesEnabled
) {
  if (!newPlayerSeg || Math.abs(state.playerX) <= 1.05) return false;

  const segments = state.segments;
  const totalSegs = segments.length;
  const trackLength = state.trackLength;
  const anchors = state.playerScreenAnchors;
  const isReverseMove = state.speed < 0 || netFrameDz < 0;

  _segIndicesToCheck.length = 0;
  if (oldPlayerSeg && netFrameDz !== 0) {
    const dirStep = netFrameDz > 0 ? 1 : -1;
    let idx = oldPlayerSeg.index;
    let safety = 0;
    while (safety < 15) {
      addCandidateSpriteSeg(idx, totalSegs);
      if (idx === newPlayerSeg.index) break;
      idx = (idx + dirStep + totalSegs) % totalSegs;
      safety++;
    }
  } else {
    addCandidateSpriteSeg(newPlayerSeg.index, totalSegs);
  }
  addCandidateSpriteSeg(newPlayerSeg.index - 1, totalSegs);
  addCandidateSpriteSeg(newPlayerSeg.index + 1, totalSegs);

  const spriteHalfZ = PLAYER_LEN_Z * 0.46;
  let playerWorldZ = getPlayerWorldZ();

  for (let s = 0; s < _segIndicesToCheck.length; s++) {
    const seg = segments[_segIndicesToCheck[s]];
    if (!seg.sprites.length) continue;

    const dzCurr = getShortestTrackDz(playerWorldZ, seg.p1.world.z, trackLength);
    const dzPrev = dzCurr + netFrameDz;
    if (Math.max(dzCurr, dzPrev) <= -spriteHalfZ || Math.min(dzCurr, dzPrev) >= spriteHalfZ) continue;

    for (let i = 0; i < seg.sprites.length; i++) {
      const sp = seg.sprites[i];
      if (sp.type === 'city_building_3d' || sp.type === 'city_building_bg') continue;

      let collidedOffset = null;
      let collidedWidth = 0;
      if (sp.type === 'start_arch' || sp.type === 'checkpoint_arch') {
        for (let k = 0; k < ARCH_HIT_TARGETS.length; k++) {
          const target = ARCH_HIT_TARGETS[k];
          if (MathUtil.overlap(state.playerX, PLAYER_WIDTH_NORM, target.offset, target.width, 0.90)) {
            collidedOffset = target.offset;
            collidedWidth = target.width;
            break;
          }
        }
      } else {
        const hitW = SPRITE_HITBOX_WIDTHS[sp.type] || 0.08;
        if (MathUtil.overlap(state.playerX, PLAYER_WIDTH_NORM, sp.offset, hitW, 0.90)) {
          collidedOffset = sp.offset;
          collidedWidth = hitW;
        }
      }

      if (collidedOffset === null) continue;

      const preHitPlayerX = state.playerX;
      const dxSprite = state.playerX - collidedOffset;
      const absSpriteDx = Math.abs(dxSprite);
      const pushSign = dxSprite >= 0 ? 1 : -1;
      const halfSpanX = (PLAYER_WIDTH_NORM + collidedWidth) * 0.45;
      const sameSpriteOnCooldown = sp === state.lastHitSprite && state.spriteHitCooldown > 0;

      if (isReverseMove) {
        const penXNorm = Math.max(0, (halfSpanX - absSpriteDx) / Math.max(0.01, halfSpanX));
        const penZNorm = Math.max(0, (spriteHalfZ - Math.abs(dzCurr)) / spriteHalfZ);
        const wasOverlappingX = MathUtil.overlap(prevPlayerX, PLAYER_WIDTH_NORM, collidedOffset, collidedWidth, 0.88);
        const isRearBumperHit =
          dzPrev <= -spriteHalfZ * 0.72 ||
          (dzCurr < 0 && (wasOverlappingX || penZNorm <= penXNorm + 0.12));

        const impactAbsSpeed = Math.abs(state.speed);
        const latStep = Math.abs(state.playerX - prevPlayerX);

        if (isRearBumperHit) {
          const pushForwardZ = Math.min(spriteHalfZ * 2.2, Math.max(0, (spriteHalfZ + 2) + dzCurr));
          shiftPlayerZ(pushForwardZ, trackLength);
          if (state.speed < 0) state.speed = 0;
          state.playerVX *= 0.5;
        } else {
          state.playerX = collidedOffset + pushSign * (halfSpanX + 0.003);
          clampPlayerAgainstBarriers(preHitPlayerX, maxLateralX);
          state.playerVX = 0;
          state.speed *= Math.exp(-2.2 * dt);
        }

        const hasReverseImpact = isRearBumperHit
          ? impactAbsSpeed > MAX_SPEED * 0.012
          : (impactAbsSpeed > MAX_SPEED * 0.02 || latStep > 0.003);

        if (!sameSpriteOnCooldown && hasReverseImpact) {
          const revBounce = MathUtil.clamp(impactAbsSpeed / (MAX_SPEED * 0.25), 0.14, 0.45);
          const canApplyDamage = state.spriteHitCooldown <= 0;
          state.lastHitSprite = sp;
          state.spriteHitCooldown = 0.38;
          state.impactShake = Math.max(state.impactShake, 0.38 * revBounce * shakeScale);
          audio.playCrash(MathUtil.clamp(0.45 * revBounce + 0.12, 0.18, 0.48));

          if (particlesEnabled) {
            const sparkX = isRearBumperHit
              ? anchors.rearCenterX - MathUtil.clamp(dxSprite, -0.35, 0.35) * anchors.carW
              : anchors.rearCenterX - pushSign * anchors.carW * 0.42;
            spawnParticles(
              sparkX,
              anchors.rearCenterY,
              Math.max(3, Math.round(7 * revBounce)),
              '#ffbe0b',
              140,
              90,
              RANGE_CRASH_SPARK_SIZE,
              RANGE_CRASH_SPARK_LIFE
            );
          }

          if (canApplyDamage && state.gameMode !== 'circuit') {
            _hitContext.side = absSpriteDx < 0.03 ? 'center' : (pushSign > 0 ? 'left' : 'right');
            _hitContext.zone = isRearBumperHit ? 'rear' : 'side';
            if (registerCollision(1, t('goCarWrecked'), _hitContext)) return true;
          }
        }
        return false;
      }

      // Прямой наезд на препятствие: физическое выталкивание выполняется всегда (без пролёта сквозь опоры)
      state.playerX = collidedOffset + pushSign * (halfSpanX + 0.012);
      clampPlayerAgainstBarriers(preHitPlayerX, maxLateralX);
      if (sameSpriteOnCooldown) return false;

      const obsBounce = MathUtil.clamp(Math.abs(state.speed) / (MAX_SPEED * 0.55), 0, 1.15);
      const canApplyDamage = state.spriteHitCooldown <= 0;
      state.lastHitSprite = sp;
      state.spriteHitCooldown = 0.38;
      state.impactShake = Math.max(state.impactShake, 0.95 * MathUtil.clamp(obsBounce, 0.14, 1.0) * shakeScale);
      state.playerVX = pushSign * 1.1 * obsBounce;
      audio.playCrash(MathUtil.clamp(1.0 * Math.max(0.25, obsBounce), 0.20, 1.05));

      if (particlesEnabled) {
        const sparkCount = Math.round(14 * MathUtil.clamp(obsBounce, 0, 1));
        if (sparkCount > 0) {
          spawnParticles(anchors.centerX, anchors.centerY, sparkCount, '#ffbe0b', 220, 140, RANGE_CRASH_SPARK_SIZE, RANGE_CRASH_SPARK_LIFE);
        }
      }

      if (state.gameMode === 'circuit') {
        state.speed *= GAME_CONFIG.circuit.obstacleSlowdownRatio;
      } else {
        const impactKmh = Math.round((Math.abs(state.speed) / MAX_SPEED) * BASE_MAX_KMH);
        const instantObstacleKmh = GAME_CONFIG.gameplay.obstacleInstantWreckKmh;
        state.speed *= 0.28;
        if (canApplyDamage || impactKmh >= instantObstacleKmh) {
          const obstacleDmg = impactKmh >= instantObstacleKmh
            ? MAX_HARDCORE_COLLISIONS
            : Math.max(
                1,
                Math.min(
                  MAX_HARDCORE_COLLISIONS - 1,
                  Math.round((impactKmh / instantObstacleKmh) * (MAX_HARDCORE_COLLISIONS - 1))
                )
              );
          const fatalReason = impactKmh >= instantObstacleKmh
            ? t('goObstacleWreck', { kmh: impactKmh })
            : t('goCarWrecked');
          _hitContext.side = pushSign > 0 ? 'left' : 'right';
          _hitContext.zone = netFrameDz < 0 ? 'rear' : 'front';
          if (registerCollision(obstacleDmg, fatalReason, _hitContext)) return true;
        }
      }
      return false;
    }
  }

  return false;
}

/**
 * Главный шаг физической симуляции кадра.
 */
export function updateSimulation(dt) {
  if (state.gameState === STATE.PLAYING && state.isPaused) {
    audio.update(0, false, false, false);
    return;
  }

  const step60 = dt * 60;
  const shakeScale = getMotionShakeScale();
  const particlesEnabled = Boolean(state.settings.particlesEnabled);
  state.animClockMs += dt * 1000;

  state.bannerTimer = Math.max(0, state.bannerTimer - dt);
  if (state.spriteHitCooldown > 0) {
    state.spriteHitCooldown = Math.max(0, state.spriteHitCooldown - dt);
    if (state.spriteHitCooldown === 0) state.lastHitSprite = null;
  }
  state.guardrailSoundCooldown = Math.max(0, state.guardrailSoundCooldown - dt);
  state.offRoadWarnCooldown = Math.max(0, state.offRoadWarnCooldown - dt);
  state.heatWarnCooldown = Math.max(0, state.heatWarnCooldown - dt);
  state.impactShake = Math.max(0, state.impactShake - dt * 3.8);
  state.timePenaltyFlash = Math.max(0, state.timePenaltyFlash - dt * 1.4);

  updateParticles(dt);

  const anchors = state.playerScreenAnchors;
  const input = state.input;
  const segments = state.segments;
  const trackLength = state.trackLength;
  const maxLateralX = state.gameMode === 'circuit' ? CITY_MAX_LATERAL_X : PLAYER_MAX_LATERAL_X;

  // Демонстрационный пролёт в меню или сцена дымящегося болида при тотале
  if (state.gameState !== STATE.PLAYING) {
    if (state.gameState === STATE.GAMEOVER && state.gameMode !== 'circuit' && state.visualDamage >= MAX_HARDCORE_COLLISIONS) {
      if (particlesEnabled) {
        const hoodX = anchors.hoodX !== undefined ? anchors.hoodX : anchors.centerX;
        const hoodW = anchors.hoodW || anchors.carW * 0.82;
        if (Math.random() < 0.78 * step60) {
          const offsetFrac = (Math.random() - 0.5) * 0.68;
          spawnHoodParticles(
            hoodX + offsetFrac * hoodW,
            anchors.hoodY,
            2,
            Math.random() < 0.7 ? 'rgba(32, 30, 40, 0.85)' : 'rgba(95, 90, 108, 0.75)',
            82,
            125,
            RANGE_WRECK_SMOKE_SIZE,
            RANGE_WRECK_SMOKE_LIFE,
            -28,
            13,
            offsetFrac * 24
          );
        }
        if (Math.random() < 0.28 * step60) {
          spawnHoodParticles(
            hoodX + (Math.random() - 0.5) * hoodW * 0.58,
            anchors.hoodY,
            2,
            '#ffbe0b',
            145,
            110,
            RANGE_WRECK_SPARK_SIZE,
            RANGE_WRECK_SPARK_LIFE,
            260,
            0
          );
        }
      }
      updateTrafficOnly(dt, true);
      updateCameraDynamics(dt);
      audio.update(0, false, false, false);
      return;
    }

    const demoSpeedRatio = 0.26;
    state.position = trackLength > 0 ? MathUtil.wrap(state.position + MAX_SPEED * demoSpeedRatio * dt, trackLength) : 0;
    if (state.gameState === STATE.GAMEOVER) {
      state.playerX = MathUtil.lerp(state.playerX, 0, MathUtil.expSmoothing(1.4, dt));
    }
    if (segments.length > 0) {
      const demoCurve = sampleTrackCurve(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z);
      advanceParallaxOffsets(demoCurve * demoSpeedRatio * dt);
    }
    maintainTrafficDensity();
    updateTrafficOnly(dt, false);
    updateCameraDynamics(dt);
    audio.update(0, false, false, false);
    return;
  }

  // Предстартовый отсчёт 3-2-1 на стартовой решётке кольцевой гонки
  if (state.gameMode === 'circuit' && state.raceCountdownTimer > 0) {
    state.raceCountdownTimer = Math.max(0, state.raceCountdownTimer - dt);
    const digit = Math.ceil((state.raceCountdownTimer / GAME_CONFIG.circuit.countdownSec) * 3);
    if (digit > 0 && digit !== state.lastCountdownDigit) {
      state.lastCountdownDigit = digit;
      audio.playTone(440, 0.10, 'square', 0.12);
    }
    if (state.raceCountdownTimer === 0) {
      audio.playStartBeep();
      showBanner(t('bannerRaceStart'), '#39ff14', 1.4);
    }
    updateCameraDynamics(dt);
    audio.update(input.up ? 0.55 : 0.08, false, false, true, true);
    return;
  }

  // 1. Секундомер гонки / таймер обратного отсчёта
  const frameStartRaceTime = state.raceElapsedTime;
  if (state.gameMode === 'circuit') {
    state.raceElapsedTime += dt;
    if (state.raceFinishCountdown > 0) {
      state.raceFinishCountdown = Math.max(0, state.raceFinishCountdown - dt);
      if (state.raceFinishCountdown === 0) {
        computeCircuitRank();
        triggerGameOver(t('goRaceOverPlace', { place: formatPlaceText(state.playerRank) }));
        return;
      }
    }
  } else {
    state.timeLeft -= dt;
    if (state.timeLeft <= 0) {
      state.timeLeft = 0;
      triggerGameOver(t('goTimeUp'));
      return;
    }
  }

  const playerFocusZBeforeMove = state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  const currentSeg = findSegment(playerFocusZBeforeMove);
  const smoothCurrentCurve = sampleTrackCurve(playerFocusZBeforeMove);
  const forwardSpeedRatio = Math.max(0, state.speed) / MAX_SPEED;
  const absSpeedRatio = Math.abs(state.speed) / MAX_SPEED;
  const isOffRoad = Math.abs(state.playerX) > OFF_ROAD_THRESHOLD_X;
  const playerWorldZBeforeMove = getPlayerWorldZ();

  // Воздушный мешок (слипстрим) за соперником в кольцевом режиме
  state.isSlipstreaming = false;
  if (state.gameMode === 'circuit' && !isOffRoad && state.speed > MAX_SPEED * 0.55) {
    for (let i = 0; i < state.rivals.length; i++) {
      const r = state.rivals[i];
      if (Math.abs(state.playerX - r.x / ROAD_WIDTH) >= 0.25) continue;
      const dz = getShortestTrackDz(playerWorldZBeforeMove, r.z, trackLength);
      if (dz > SEGMENT_LENGTH * 0.85 && dz < SEGMENT_LENGTH * 4.75) {
        state.isSlipstreaming = true;
        break;
      }
    }
  }

  const damageMaxKmh = getCurrentMaxAllowedKmh();
  const slipstreamMult = state.isSlipstreaming ? GAME_CONFIG.circuit.slipstreamBoostRatio : 1.0;
  const damageMaxSpeed = MAX_SPEED * (damageMaxKmh / BASE_MAX_KMH) * slipstreamMult;
  const damageRatio = state.gameMode !== 'circuit'
    ? MathUtil.clamp(state.visualDamage / MAX_HARDCORE_COLLISIONS, 0, 1)
    : 0;

  if (particlesEnabled && state.gameMode !== 'circuit' && state.visualDamage > 0) {
    if (state.difficulty === 'hardcore' || state.visualDamage >= 3) {
      const smokeChance = DAMAGE_SMOKE_CHANCE[Math.min(5, state.visualDamage)];
      if (Math.random() < smokeChance * step60) {
        const isHeavy = state.visualDamage >= 3;
        const smokeColor = isHeavy
          ? (Math.random() < 0.68 ? 'rgba(34, 31, 44, 0.80)' : 'rgba(92, 88, 106, 0.70)')
          : 'rgba(180, 180, 196, 0.52)';
        const hoodX = anchors.hoodX !== undefined ? anchors.hoodX : anchors.centerX;
        const hoodW = anchors.hoodW || anchors.carW * 0.82;
        const offsetFrac = (Math.random() - 0.5) * 0.72;
        _dynSizeRange[0] = 4 + state.visualDamage;
        _dynSizeRange[1] = 9 + state.visualDamage * 1.5;
        spawnHoodParticles(
          hoodX + offsetFrac * hoodW,
          anchors.hoodY,
          state.visualDamage >= 4 ? 2 : 1,
          smokeColor,
          58 + absSpeedRatio * 42,
          95 + (1 - absSpeedRatio) * 35,
          _dynSizeRange,
          RANGE_DAMAGE_SMOKE_LIFE,
          -26,
          9,
          offsetFrac * (22 + absSpeedRatio * 38)
        );
      }
    }
  }

  // Троение и прострелы сильно повреждённого двигателя
  if (state.gameMode !== 'circuit' && state.visualDamage >= 3 && state.speed > MAX_SPEED * 0.14) {
    const heavyEngineDmg = MathUtil.clamp((state.visualDamage - 2) / 3, 0, 1);
    if (state.engineMisfireTimer > 0) {
      state.engineMisfireTimer = Math.max(0, state.engineMisfireTimer - dt);
    } else {
      state.engineMisfireCooldown -= dt;
      if (state.engineMisfireCooldown <= 0) {
        state.engineMisfireTimer = 0.09 + Math.random() * 0.09;
        state.engineMisfireCooldown = MathUtil.lerp(1.45, 0.32, heavyEngineDmg) * (0.65 + Math.random() * 0.7);
        if (state.visualDamage >= 4 && input.up && !input.down && Math.random() < 0.55) {
          audio.playBackfire();
          if (particlesEnabled) {
            const pipeX = Math.random() < 0.5 ? anchors.exhaustLeftX : anchors.exhaustRightX;
            spawnParticles(pipeX, anchors.exhaustY, 3, '#ff7b00', 65, 45, RANGE_BACKFIRE_SIZE, RANGE_BACKFIRE_LIFE, 20);
          }
        }
      }
    }
  } else {
    state.engineMisfireTimer = 0;
  }
  const isEngineMisfiring = state.engineMisfireTimer > 0;

  // 2. Перегрев двигателя в режиме «Нормально»
  if (state.difficulty === 'hardcore') {
    const throttleLoadRatio = damageMaxSpeed > 0 ? Math.max(0, state.speed) / damageMaxSpeed : 0;
    const heatThreshold = state.gameMode === 'circuit' ? 0.93 : 0.90;
    const heatRate = state.gameMode === 'circuit'
      ? GAME_CONFIG.gameplay.engineHeatRate * 0.60
      : GAME_CONFIG.gameplay.engineHeatRate;

    if (input.up && !input.down && throttleLoadRatio > heatThreshold && !state.isOverheated) {
      state.engineHeat = Math.min(100, state.engineHeat + dt * heatRate);
      if (state.engineHeat >= 92 && state.heatWarnCooldown <= 0) {
        state.heatWarnCooldown = 2.0;
        showBanner(t('bannerHeatWarn'), '#ffbe0b', 1.3);
      }
      if (state.engineHeat >= 100) {
        state.isOverheated = true;
        audio.playOverheat();
        showBanner(t('bannerOverheated'), '#ff2a85', 2.4);
      }
    } else {
      const coolRate = state.isOverheated
        ? GAME_CONFIG.gameplay.engineOverheatCoolRate
        : GAME_CONFIG.gameplay.engineCoolRate;
      state.engineHeat = Math.max(0, state.engineHeat - dt * coolRate);
      if (state.isOverheated && state.engineHeat <= GAME_CONFIG.gameplay.engineOverheatRecoverPct) {
        state.isOverheated = false;
        showBanner(t('bannerEngineCooled'), '#00f0ff', 1.6);
      }
    }
  }

  const effectiveMaxSpeed = state.isOverheated
    ? Math.min(damageMaxSpeed, MAX_SPEED * GAME_CONFIG.gameplay.overheatSpeedCapRatio)
    : damageMaxSpeed;

  // 3. Разгон, торможение, задний ход и накат
  if (input.up && input.down) {
    if (state.speed > 0) {
      state.speed = Math.max(0, state.speed + MathUtil.lerp(BRAKE_LOW_SPEED, BRAKE_HIGH_SPEED, forwardSpeedRatio) * dt);
    } else if (state.speed < 0) {
      state.speed = Math.min(0, state.speed + MAX_SPEED * 0.45 * dt);
    }
  } else if (input.up) {
    if (state.speed < 0) {
      state.speed = Math.min(0, state.speed + MAX_SPEED * 0.45 * dt);
    } else if (state.speed <= effectiveMaxSpeed) {
      const misfireMult = isEngineMisfiring ? 0.22 : 1.0;
      const accelMult = (state.isOverheated ? 0.55 : (state.isSlipstreaming ? 1.06 : 1.0)) * misfireMult;
      state.speed = Math.min(effectiveMaxSpeed, state.speed + ACCEL * accelMult * dt);
      if (isEngineMisfiring && state.speed > MAX_SPEED * 0.35) {
        state.speed -= ACCEL * 0.34 * dt;
      }
    }
  } else if (input.down) {
    if (state.speed > 0) {
      state.speed = Math.max(0, state.speed + MathUtil.lerp(BRAKE_LOW_SPEED, BRAKE_HIGH_SPEED, forwardSpeedRatio) * dt);
    } else {
      state.speed -= REVERSE_ACCEL * dt;
    }
  } else if (state.speed > 0) {
    state.speed = Math.max(0, state.speed + DECEL * dt);
  } else if (state.speed < 0) {
    state.speed = Math.min(0, state.speed - DECEL * 1.15 * dt);
  }

  if (state.speed > effectiveMaxSpeed) {
    const excessDecel = state.isOverheated ? MAX_SPEED * 0.42 : MAX_SPEED * 0.18;
    state.speed = Math.max(effectiveMaxSpeed, state.speed - excessDecel * dt);
  }

  if (isOffRoad) {
    const isCornerCut =
      state.gameMode === 'circuit' &&
      Math.abs(smoothCurrentCurve) > 3.5 &&
      Math.abs(state.playerX) > 1.48 &&
      Math.sign(state.playerX) === Math.sign(smoothCurrentCurve);
    const isDeepCornerCut = state.gameMode === 'circuit' && Math.abs(state.playerX) > 1.38;
    const activeOffRoadLimit = isCornerCut
      ? OFF_ROAD_LIMIT * 0.36
      : (isDeepCornerCut ? OFF_ROAD_LIMIT * 0.62 : OFF_ROAD_LIMIT);

    if ((isCornerCut || isDeepCornerCut) && state.speed > activeOffRoadLimit * 1.1 && state.offRoadWarnCooldown <= 0) {
      state.offRoadWarnCooldown = 1.6;
      showBanner(isCornerCut ? t('bannerCornerCut') : t('bannerReturnToTrack'), '#ffbe0b', 1.2);
    }
    if (state.speed > activeOffRoadLimit) {
      state.speed = Math.max(
        activeOffRoadLimit,
        state.speed + OFF_ROAD_DECEL * (isCornerCut ? 1.85 : (isDeepCornerCut ? 1.35 : 1.0)) * dt
      );
    }
    if (particlesEnabled && Math.abs(state.speed) > 40 && Math.random() < 0.65 * step60) {
      spawnParticles(
        anchors.rearCenterX + (Math.random() - 0.5) * anchors.carW * 0.75,
        anchors.rearGroundY - 4,
        2,
        state.gameMode === 'circuit' ? '#8f87a6' : '#c98a5b',
        130,
        75,
        RANGE_OFFROAD_DUST_SIZE,
        RANGE_OFFROAD_DUST_LIFE
      );
    }
  }

  state.speed = MathUtil.clamp(
    state.speed,
    -MAX_REVERSE_SPEED,
    MAX_SPEED * GAME_CONFIG.circuit.slipstreamBoostRatio
  );

  // Руление и центробежный снос
  const prevPlayerX = state.playerX;
  const steerDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

  if (state.speed > 0) {
    state.playerX += steerDir * STEER_SENSITIVITY * Math.min(1, forwardSpeedRatio * 1.45) * dt;
  } else if (state.speed < 0) {
    state.playerX += steerDir * REVERSE_STEER_SENSITIVITY * Math.min(1, Math.abs(state.speed) / MAX_REVERSE_SPEED) * dt;
  }

  if (state.gameMode !== 'circuit' && state.visualDamage >= 2 && state.speed > MAX_SPEED * 0.16) {
    const alignmentPull = (state.rightDamage - state.leftDamage) * 0.052;
    if (Math.abs(alignmentPull) > 0.01) {
      state.playerX += alignmentPull * forwardSpeedRatio * dt;
    }
  }

  const deltaZ = state.speed * dt;
  const midStepCurve = segments.length > 0 ? sampleTrackCurve(playerFocusZBeforeMove + deltaZ * 0.5) : 0;

  if (state.speed > 0 && segments.length > 0) {
    const effectiveCentrifugal = state.gameMode === 'circuit'
      ? (state.difficulty === 'hardcore' ? 0.64 : 0.54)
      : CENTRIFUGAL_FORCE;
    const steerGripResistance = steerDir === 0 ? 1.0 : 0.92;
    state.playerX -= steerGripResistance * forwardSpeedRatio * forwardSpeedRatio * midStepCurve * effectiveCentrifugal * dt;
  }

  if (Math.abs(state.playerVX) > 0.001) {
    state.playerX += state.playerVX * dt;
    state.playerVX *= Math.exp(-PLAYER_VX_DECAY_RATE * dt);
    if (Math.abs(state.playerVX) < 0.01) state.playerVX = 0;
  }

  // 4. Продольное перемещение и базовая отработка отбойников/фасадов
  const prevNetForwardZ = state.netForwardZ;
  const prevProgressZ = state.playerProgressZ;
  const oldPlayerSeg = currentSeg;

  shiftPlayerZ(deltaZ, trackLength);

  // Защита от эксплойта сдачи далеко назад за стартовую решётку для «разгона с хода» на 1-м круге
  if (state.gameMode === 'circuit' && !state.firstLapStarted) {
    const minAllowedStartZ = -15 * SEGMENT_LENGTH;
    if (state.playerProgressZ < minAllowedStartZ) {
      const clampBackDelta = minAllowedStartZ - state.playerProgressZ;
      shiftPlayerZ(clampBackDelta, trackLength);
      if (state.speed < 0) state.speed = 0;
    }
  }

  const activeRailSeg = findSegment(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z) || currentSeg;

  if (state.gameMode === 'circuit' && state.difficulty === 'arcade' && activeRailSeg) {
    for (let side = -1; side <= 1; side += 2) {
      const hasRail = side < 0 ? activeRailSeg.guardrailLeft : activeRailSeg.guardrailRight;
      if (!hasRail) continue;

      const prevSideX = side * prevPlayerX;
      const currSideX = side * state.playerX;
      let hitRail = false;

      if (prevSideX <= RAIL_INNER_LIMIT + 0.02) {
        if (currSideX > RAIL_INNER_LIMIT) {
          state.playerX = side * RAIL_INNER_LIMIT;
          hitRail = true;
        }
      } else if (prevSideX <= RAIL_RAMP_CAPTURE_LIMIT) {
        const targetSideX = Math.max(RAIL_INNER_LIMIT, prevSideX - 2.4 * dt);
        if (currSideX > targetSideX) {
          state.playerX = side * targetSideX;
          hitRail = true;
        }
      } else if (currSideX < RAIL_OUTER_LIMIT) {
        state.playerX = side * RAIL_OUTER_LIMIT;
        if (side * state.playerVX < 0) state.playerVX = side * Math.abs(state.playerVX) * 0.30;
        hitRail = true;
      }

      if (hitRail) {
        if (prevSideX <= RAIL_RAMP_CAPTURE_LIMIT && side * state.playerVX > 0) {
          state.playerVX = -side * Math.abs(state.playerVX) * 0.35;
        }
        state.speed *= Math.exp(-GUARDRAIL_SPEED_DECAY_RATE * dt);
        emitWallScrapeFeedback(side, 0.16, 35, step60, shakeScale, particlesEnabled);
      }
    }
  }

  if (state.gameMode === 'circuit' && Math.abs(state.playerX) > maxLateralX) {
    const wallSide = state.playerX > 0 ? 1 : -1;
    state.playerX = wallSide * maxLateralX;
    if (wallSide * state.playerVX > 0) state.playerVX = -wallSide * Math.abs(state.playerVX) * 0.30;
    state.speed *= Math.exp(-GUARDRAIL_SPEED_DECAY_RATE * 0.75 * dt);
    emitWallScrapeFeedback(wallSide, 0.14, 40, step60, shakeScale, particlesEnabled);
  } else {
    state.playerX = MathUtil.clamp(state.playerX, -maxLateralX, maxLateralX);
  }

  const targetSteerVisual = Math.abs(state.speed) > 15 ? steerDir * (state.speed < 0 ? 0.4 : 1.0) : 0;
  state.steerVisual = MathUtil.lerp(state.steerVisual, targetSteerVisual, MathUtil.expSmoothing(11.0, dt));

  // Следы торможения и дым из-под задних шин
  const rearAxleCamZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z - PLAYER_LEN_Z * 0.38;
  const rearTireWorldZ = MathUtil.wrap(state.position + rearAxleCamZ, trackLength);
  const isHardBrakingOnRoad = !isOffRoad && input.down && state.speed > MAX_SPEED * 0.035;
  const isLateralSkiddingOnRoad = !isOffRoad && Math.abs(state.playerVX) > 0.35 && state.speed > MAX_SPEED * 0.12;

  if (isHardBrakingOnRoad || isLateralSkiddingOnRoad) {
    recordSkidMarks(
      rearTireWorldZ,
      state.playerX,
      MathUtil.clamp(0.46 + forwardSpeedRatio * 0.42, 0.46, 0.88),
      Math.max(24, deltaZ)
    );

    if (particlesEnabled) {
      const currentForwardKmh = (Math.max(0, state.speed) / MAX_SPEED) * BASE_MAX_KMH;
      const minSmokeKmh = GAME_CONFIG.playerVisuals.tireSmokeMinKmh;
      if (currentForwardKmh >= minSmokeKmh) {
        const smokeRatio = MathUtil.clamp(
          (currentForwardKmh - minSmokeKmh) / Math.max(1, BASE_MAX_KMH - minSmokeKmh),
          0,
          1
        );
        const exactPuffs = (0.35 + smokeRatio * 3.15) * step60;
        const basePuffs = Math.floor(exactPuffs);
        const extraPuffChance = exactPuffs - basePuffs;
        const paletteIdx = Math.round(smokeRatio * SMOKE_ALPHA_STEPS);

        _dynSizeRange[0] = 4 + smokeRatio * 4;
        _dynSizeRange[1] = 7 + smokeRatio * 12;
        _dynLifeRange[0] = 0.24 + smokeRatio * 0.14;
        _dynLifeRange[1] = 0.42 + smokeRatio * 0.34;
        const vxSpread = 45 + smokeRatio * 85;
        const vyBase = 32 + smokeRatio * 60;
        const expandRate = 8 + smokeRatio * 10;

        for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
          const puffsForWheel = basePuffs + (Math.random() < extraPuffChance ? 1 : 0);
          if (puffsForWheel <= 0) continue;

          const wx = sideIdx === 0 ? anchors.leftWheelX : anchors.rightWheelX;
          const wy = sideIdx === 0 ? anchors.leftWheelY : anchors.rightWheelY;
          const outwardBias = sideIdx === 0 ? -18 : 18;
          const chosenColor = ((sideIdx + (Math.random() < 0.5 ? 0 : 1)) & 1) === 0
            ? TIRE_SMOKE_LIGHT_COLORS[paletteIdx]
            : TIRE_SMOKE_MID_COLORS[paletteIdx];

          spawnParticles(
            wx + outwardBias * (0.25 + smokeRatio * 0.25),
            wy,
            puffsForWheel,
            chosenColor,
            vxSpread,
            vyBase,
            _dynSizeRange,
            _dynLifeRange,
            -28,
            expandRate
          );
        }
      }
    }
  } else {
    state.prevSkidSample = null;
  }

  if (segments.length > 0 && state.speed !== 0) {
    advanceParallaxOffsets(midStepCurve * (state.speed / MAX_SPEED) * dt);
  }

  const currentKmh = Math.round((Math.abs(state.speed) / MAX_SPEED) * BASE_MAX_KMH);
  if (state.speed > 0 && currentKmh > state.maxKmhReached) {
    state.maxKmhReached = currentKmh;
  }

  // 5. Обновление трафика и ИИ-соперников
  maintainTrafficDensity();
  updateTrafficOnly(dt, true);

  // 6. Коллизии с машинами (с защитой от выталкивания за отбойник)
  const playerLatVelNorm = dt > 0 ? (state.playerX - prevPlayerX) / dt : 0;
  if (resolveTrafficAndRivalCollisions(dt, prevPlayerX, playerLatVelNorm, maxLateralX, shakeScale, particlesEnabled)) {
    return;
  }

  // 7. Фиксация дистанции, очков, кругов и чекпоинтов с субкадровой точностью времени пересечения
  const playerWorldZ = getPlayerWorldZ();
  const newPlayerSeg = findSegment(playerWorldZ);
  const netFrameDz = state.netForwardZ - prevNetForwardZ;

  if (state.gameMode === 'circuit') {
    if (state.netForwardZ > state.maxNetForwardZ) {
      const newForwardDelta = state.netForwardZ - state.maxNetForwardZ;
      state.maxNetForwardZ = state.netForwardZ;
      state.distanceMeters += newForwardDelta / WORLD_UNITS_PER_METER;
    }

    const progressStep = state.playerProgressZ - prevProgressZ;

    // Однократная субкадровая фиксация пересечения линии старта на 1-м круге
    if (!state.firstLapStarted && state.playerProgressZ >= 0) {
      state.firstLapStarted = true;
      const frac0 = progressStep > 1e-4 ? MathUtil.clamp(-prevProgressZ / progressStep, 0, 1) : 1;
      state.currentLapStartTime = frameStartRaceTime + dt * frac0;
    }

    const lapTargetZ = state.circuitCurrentLap * trackLength;
    if (state.playerProgressZ >= lapTargetZ) {
      const fracLap = progressStep > 1e-4
        ? MathUtil.clamp((lapTargetZ - prevProgressZ) / progressStep, 0, 1)
        : 1;
      const exactCrossTime = frameStartRaceTime + dt * fracLap;
      const lapDuration = Math.max(0.01, exactCrossTime - state.currentLapStartTime);
      const lapDistKm = trackLength / (WORLD_UNITS_PER_METER * 1000);
      const lapAvgKmh = lapDistKm / (lapDuration / 3600);

      if (state.bestLapTime === null || lapDuration < state.bestLapTime) {
        state.bestLapTime = lapDuration;
        state.bestLapAvgKmh = lapAvgKmh;
      }
      state.currentLapStartTime = exactCrossTime;
      state.circuitCurrentLap++;

      if (state.circuitCurrentLap > state.circuitTotalLaps) {
        state.raceElapsedTime = exactCrossTime;
        computeCircuitRank();
        if (state.playerRank <= 3) audio.playVictory();
        else audio.playCheckpoint();
        triggerGameOver(t('goFinishPlace', { place: formatPlaceText(state.playerRank) }));
        return;
      }

      audio.playCheckpoint();
      if (state.circuitCurrentLap === state.circuitTotalLaps) {
        showBanner(
          t('bannerFinalLap', { lap: state.circuitCurrentLap, total: state.circuitTotalLaps }),
          '#ffbe0b',
          2.2
        );
      } else {
        showBanner(
          t('bannerLapTime', {
            lap: state.circuitCurrentLap,
            total: state.circuitTotalLaps,
            time: formatRaceTime(lapDuration)
          }),
          '#39ff14',
          2.0
        );
      }
    }

    computeCircuitRank();
  } else {
    if (state.netForwardZ > state.maxNetForwardZ) {
      const newForwardDelta = state.netForwardZ - state.maxNetForwardZ;
      state.maxNetForwardZ = state.netForwardZ;
      const metersDelta = newForwardDelta / WORLD_UNITS_PER_METER;
      state.distanceMeters += metersDelta;

      const scoreMultiplier = isOncomingBonusActive() ? GAME_CONFIG.gameplay.oncomingScoreMultiplier : 1.0;
      state.score += metersDelta * SCORE_PER_METER * (1 + forwardSpeedRatio * 2.5) * scoreMultiplier;
    }

    if (netFrameDz > 0 && oldPlayerSeg && newPlayerSeg && oldPlayerSeg !== newPlayerSeg) {
      const totalSegs = segments.length;
      let stepIdx = (oldPlayerSeg.index + 1) % totalSegs;
      let safety = 0;
      let traversedZ = prevNetForwardZ;
      while (safety < 15) {
        traversedZ += SEGMENT_LENGTH;
        if (segments[stepIdx].isCheckpoint) {
          const lapIdx = Math.max(0, Math.round((traversedZ - stepIdx * SEGMENT_LENGTH) / trackLength));
          const isStartLineReverseExploit = stepIdx === 0 && lapIdx < 1;
          const checkpointUid = lapIdx * totalSegs + stepIdx;
          if (!isStartLineReverseExploit && !state.passedCheckpointUids.has(checkpointUid)) {
            state.passedCheckpointUids.add(checkpointUid);
            state.checkpointsPassed++;
            const bonusTime = Math.max(
              GAME_CONFIG.gameplay.checkpointMinBonusSec,
              GAME_CONFIG.gameplay.checkpointBaseBonusSec - Math.floor(state.checkpointsPassed * 0.8)
            );
            state.timeLeft = Math.min(GAME_CONFIG.gameplay.maxTimeSec, state.timeLeft + bonusTime);
            state.score += GAME_CONFIG.gameplay.checkpointScoreBonus * state.checkpointsPassed;
            audio.playCheckpoint();
            showBanner(t('bannerCheckpoint', { sec: bonusTime }), '#00f0ff', 2.1);
          }
        }
        if (stepIdx === newPlayerSeg.index) break;
        stepIdx = (stepIdx + 1) % totalSegs;
        safety++;
      }
    }
  }

  // 8. Коллизии с придорожными объектами
  if (
    resolveSpriteObstacleCollisions(
      oldPlayerSeg,
      newPlayerSeg,
      prevPlayerX,
      netFrameDz,
      maxLateralX,
      shakeScale,
      particlesEnabled
    )
  ) {
    return;
  }

  // 9. Камера и звук
  updateCameraDynamics(dt);
  audio.update(
    Math.abs(state.speed) / MAX_SPEED,
    input.down && state.speed > MAX_SPEED * 0.035,
    isOffRoad,
    true,
    false,
    damageRatio,
    isEngineMisfiring
  );
}