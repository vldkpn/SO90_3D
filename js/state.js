import {
  GAME_CONFIG,
  QUALITY_PRESETS,
  STATE,
  LOGICAL_HEIGHT,
  BASE_FOV,
  SEGMENT_LENGTH,
  DRAW_DISTANCE,
  SYNTHWAVE_CONFIG,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  BASE_MAX_KMH,
  MAX_SPEED,
  OFF_ROAD_THRESHOLD_X,
  SPEED_PENALTY_PER_COLLISION_KMH,
  MIN_ALLOWED_MAX_KMH,
  MAX_HARDCORE_COLLISIONS
} from './config.js';
import { MathUtil } from './utils.js';

// Запас за краем экрана для плавного ухода и выхода светила и звёзд по единой угловой шкале
export const SUN_HORIZON_MARGIN_PX = 190;

const VALID_QUALITY_SETTINGS = Object.freeze({
  low: true,
  medium: true,
  high: true,
  ultra: true
});

const START_FOV = BASE_FOV - 4;
const START_CAMERA_DEPTH = 1 / Math.tan((START_FOV * 0.5) * Math.PI / 180);

// Фиксированный пул мономорфных объектов частиц (0 аллокаций в кадре)
const PARTICLE_POOL_CAPACITY = 260;
const _particlePool = new Array(PARTICLE_POOL_CAPACITY);
const _freeParticles = new Array(PARTICLE_POOL_CAPACITY);
let _freeParticleCount = PARTICLE_POOL_CAPACITY;

for (let i = 0; i < PARTICLE_POOL_CAPACITY; i++) {
  const slot = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    size: 1,
    life: 0,
    maxLife: 1,
    color: '#ffffff',
    gravity: 260,
    expandRate: 0,
    isHood: false,
    _inPool: true
  };
  _particlePool[i] = slot;
  _freeParticles[i] = slot;
}

export function queryTouchDevice() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse), (hover: none)').matches;
}

/**
 * Определяет узкий/портретный экран по соотношению сторон окна (в ландшафте сохраняется 16:9).
 */
export function isNarrowScreen() {
  if (typeof window === 'undefined') return false;
  return (window.innerWidth / Math.max(1, window.innerHeight)) < 1.35;
}

export function getActiveAspectRatio() {
  return isNarrowScreen()
    ? GAME_CONFIG.screen.mobileAspectRatio
    : GAME_CONFIG.screen.aspectRatio;
}

/**
 * Эвристический выбор стартового профиля графики для смартфонов, планшетов и ПК.
 */
export function detectDefaultQualityTier() {
  const isTouch = queryTouchDevice();
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const cores = nav && Number.isFinite(nav.hardwareConcurrency) ? nav.hardwareConcurrency : 4;
  const memGb = nav && Number.isFinite(nav.deviceMemory) ? nav.deviceMemory : 0;

  if (isTouch) {
    if (memGb > 0) {
      return (memGb <= 4 || cores <= 4) ? 'low' : 'medium';
    }
    if (cores <= 4) return 'low';
    const scr = typeof window !== 'undefined' && window.screen ? window.screen : null;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const minSidePx = scr ? Math.min(scr.width || 360, scr.height || 360) * dpr : 720;
    return minSidePx <= 828 ? 'low' : 'medium';
  }

  if ((memGb > 0 && memGb <= 4) || cores <= 4) return 'low';
  if ((memGb > 0 && memGb <= 6) || cores <= 6) return 'medium';
  return 'high';
}

/**
 * Создаёт мономорфный объект активного профиля рендера (обновляется на месте в syncRenderProfile).
 */
function createRenderProfile(tier) {
  const p = QUALITY_PRESETS[tier] || QUALITY_PRESETS.high;
  return {
    tier,
    renderScale: p.renderScale,
    drawDistance: p.drawDistance,
    roadMergeMinSlicePx: p.roadMergeMinSlicePx,
    roadDetailMaxDist: p.roadDetailMaxDist,
    enableGrooves: p.enableGrooves,
    enableNeonGrid: p.enableNeonGrid,
    enableCoastalFoam: p.enableCoastalFoam,
    enableCameraRoll: p.enableCameraRoll,
    enableAnamorphic: p.enableAnamorphic,
    enableBodyLightSweep: p.enableBodyLightSweep,
    enableSoftShadows: p.enableSoftShadows,
    enableRoadHeadlights: Boolean(p.enableRoadHeadlights),
    fastCarWheels: Boolean(p.fastCarWheels),
    carSilhouetteLodW: p.carSilhouetteLodW,
    carMidLodW: p.carMidLodW,
    buildingDetailMinSpanPx: p.buildingDetailMinSpanPx,
    oceanWaveMult: p.oceanWaveMult,
    maxParticles: p.maxParticles,
    initialTrafficCount: p.initialTrafficCount,
    maxTrafficCount: p.maxTrafficCount,
    maxSkidMarks: p.maxSkidMarks,
    hudUpdateIntervalMs: p.hudUpdateIntervalMs,
    disableAutoScale: Boolean(p.disableAutoScale)
  };
}

/**
 * Заполняет экранные якоря машины игрока на месте без создания нового объекта.
 */
function applyPlayerScreenAnchors(target, logicalWidth) {
  const cx = logicalWidth * 0.5;
  const centerY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.carCenterBottomOffsetPx;
  const tireY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.rearTireBottomOffsetPx;
  target.rearCenterX = cx;
  target.rearCenterY = centerY + 8;
  target.rearGroundY = tireY + 2;
  target.centerX = cx;
  target.centerY = centerY;
  target.hoodX = cx;
  target.hoodY = centerY - 16;
  target.hoodW = 98;
  target.carW = 120;
  target.carH = 66;
  target.leftWheelX = cx - 45;
  target.leftWheelY = tireY;
  target.rightWheelX = cx + 45;
  target.rightWheelY = tireY;
  target.exhaustLeftX = cx - 30;
  target.exhaustRightX = cx + 30;
  target.exhaustY = tireY - 6;
  return target;
}

/**
 * Сбрасывает все динамические поля заезда на месте (0 аллокаций объектов при рестарте).
 */
function applyInitialRunFields(s) {
  s.isPaused = false;
  s.isSlipstreaming = false;

  s.position = 0;
  s.playerX = 0;
  s.playerVX = 0;
  s.speed = 0;
  s.steerVisual = 0;
  s.stoppedPlayerZ = 0;
  s.stoppedPlayerX = 0;
  s.stoppedPlayerYaw = 0;
  s.playerCarPassedByCamera = false;

  s.cameraPitch = 0;
  s.cameraLagX = 0;
  s.cameraRoll = 0;
  s.currentFov = START_FOV;
  s.activeCameraDepth = START_CAMERA_DEPTH;

  s.timeLeft = GAME_CONFIG.gameplay.initialTimeSec;
  s.score = 0;
  s.distanceMeters = 0;
  s.checkpointsPassed = 0;
  s.maxKmhReached = 0;

  s.circuitCurrentLap = 1;
  s.circuitTotalLaps = GAME_CONFIG.circuit.totalLaps;
  s.playerProgressZ = 0;
  s.raceElapsedTime = 0;
  s.currentLapStartTime = 0;
  s.firstLapStarted = false;
  s.bestLapTime = null;
  s.bestLapAvgKmh = null;
  s.playerRank = 1;
  s.raceCountdownTimer = 0;
  s.lastCountdownDigit = 0;
  s.rivalsFinishedCount = 0;
  s.raceFinishCountdown = 0;

  s.netForwardZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z;
  s.maxNetForwardZ = PLAYER_Z + PLAYER_CENTER_OFFSET_Z;

  s.collisionCount = 0;
  s.collisionsLeft = MAX_HARDCORE_COLLISIONS;
  s.visualDamage = 0;
  s.frontDamage = 0;
  s.leftDamage = 0;
  s.rightDamage = 0;
  s.rearDamage = 0;
  s.spoilerDamageSide = 0;
  s.spoilerStage = 0;
  s.engineMisfireTimer = 0;
  s.engineMisfireCooldown = 0;
  s.engineHeat = 0;
  s.isOverheated = false;
  s.heatWarnCooldown = 0;
  s.spriteHitCooldown = 0;
  s.lastHitSprite = null;
  s.guardrailSoundCooldown = 0;
  s.offRoadWarnCooldown = 0;
  s.impactShake = 0;
  s.timePenaltyFlash = 0;

  s.skyOffset = 0;
  s.hillOffset = 0;
  s.cityOffset = 0;

  s.bannerText = '';
  s.bannerColor = '#ffbe0b';
  s.bannerTimer = 0;
}

const initialAspect = getActiveAspectRatio();
const initialLogicalWidth = Math.round(LOGICAL_HEIGHT * initialAspect);
const initialTier = detectDefaultQualityTier();
const initialPreset = QUALITY_PRESETS[initialTier] || QUALITY_PRESETS.high;
const initialProfile = createRenderProfile(initialTier);

/**
 * Единое разделяемое состояние игры со стабильной формой объекта V8.
 */
export const state = {
  aspectRatio: initialAspect,
  logicalWidth: initialLogicalWidth,
  viewportCssW: initialLogicalWidth,
  viewportCssH: LOGICAL_HEIGHT,
  renderScale: initialProfile.renderScale,
  activeDrawDistance: initialProfile.drawDistance,
  activeQualityTier: initialTier,
  renderProfile: initialProfile,
  cachedIsTouch: queryTouchDevice(),

  gameState: STATE.TITLE,
  gameMode: GAME_CONFIG.gameplay.defaultTrackMode,
  difficulty: GAME_CONFIG.gameplay.defaultDifficulty,
  animClockMs: 0,
  frameCounter: 0,
  fpsValue: 60,

  fxQualityScale: 1.0,
  lowFpsDuration: 0,
  highFpsDuration: 0,

  settings: {
    language: GAME_CONFIG.settings.language,
    graphicsQuality: initialTier,
    particlesEnabled: initialPreset.defaultParticles !== undefined
      ? initialPreset.defaultParticles
      : GAME_CONFIG.settings.particlesEnabled,
    lightStyle: initialPreset.defaultLightStyle || GAME_CONFIG.settings.lightStyle,
    roadSurface: initialPreset.defaultRoadSurface || GAME_CONFIG.settings.roadSurface,
    soundEnabled: GAME_CONFIG.settings.soundEnabled,
    showFps: GAME_CONFIG.settings.showFps,
    autoScaleEnabled: GAME_CONFIG.settings.autoScaleEnabled
  },

  segments: [],
  trackLength: 0,
  cars: [],
  rivals: [],
  stars: [],
  skidMarksList: [],
  skidWriteIdx: 0,
  prevSkidSample: null,

  passedCheckpointUids: new Set(),
  particles: [],

  bestScore: 0,
  bestLapRecordKmh: null,
  circuitSeedId: 1000,
  minimapCacheKey: '',

  playerScreenAnchors: applyPlayerScreenAnchors({}, initialLogicalWidth),

  input: {
    up: false,
    down: false,
    left: false,
    right: false
  },

  onGameOver: null
};

applyInitialRunFields(state);

/**
 * Возвращает завершившуюся частицу в пул за O(1).
 */
export function recycleParticle(p) {
  if (!p || p._inPool) return;
  p.life = 0;
  p._inPool = true;
  if (_freeParticleCount < PARTICLE_POOL_CAPACITY) {
    _freeParticles[_freeParticleCount++] = p;
  }
}

/**
 * Очищает активные частицы и возвращает слоты в пул без аллокаций.
 */
export function clearParticles() {
  const active = state.particles;
  for (let i = 0; i < active.length; i++) {
    recycleParticle(active[i]);
  }
  active.length = 0;
}

function acquireParticleSlot() {
  if (_freeParticleCount <= 0) {
    for (let i = 0; i < PARTICLE_POOL_CAPACITY; i++) {
      const s = _particlePool[i];
      if (!s._inPool && s.life <= 0 && _freeParticleCount < PARTICLE_POOL_CAPACITY) {
        s._inPool = true;
        _freeParticles[_freeParticleCount++] = s;
      }
    }
    if (_freeParticleCount <= 0) return null;
  }
  const slot = _freeParticles[--_freeParticleCount];
  slot._inPool = false;
  return slot;
}

function reverseArrayRange(arr, l, r) {
  while (l < r) {
    const tmp = arr[l];
    arr[l++] = arr[r];
    arr[r--] = tmp;
  }
}

function detachSkidMark(mark) {
  if (!mark || !mark.seg) return;
  const segList = mark.seg.skidMarks;
  const idx = segList.indexOf(mark);
  if (idx !== -1) {
    const last = segList.length - 1;
    if (idx !== last) segList[idx] = segList[last];
    segList.pop();
  }
  mark.seg = null;
}

/**
 * Синхронизирует кольцевой буфер следов шин с актуальным лимитом renderProfile.maxSkidMarks (0 аллокаций).
 * Корректно сохраняет новейшие следы при уменьшении лимита и линеаризует очередь при его росте.
 */
export function trimSkidMarks(maxMarks) {
  const list = state.skidMarksList;
  const len = list.length;
  const limit = Math.max(0, maxMarks | 0);
  if (len === 0) {
    state.skidWriteIdx = 0;
    return;
  }

  const w = state.skidWriteIdx;
  if (len <= limit) {
    if (len < limit && w > 0 && w < len) {
      reverseArrayRange(list, 0, w - 1);
      reverseArrayRange(list, w, len - 1);
      reverseArrayRange(list, 0, len - 1);
      state.skidWriteIdx = 0;
    } else if (limit > 0 && w >= limit) {
      state.skidWriteIdx = w % limit;
    }
    return;
  }

  if (w > 0 && w < len) {
    reverseArrayRange(list, 0, w - 1);
    reverseArrayRange(list, w, len - 1);
    reverseArrayRange(list, 0, len - 1);
  }

  const removeCount = len - limit;
  for (let i = 0; i < removeCount; i++) {
    detachSkidMark(list[i]);
  }
  for (let i = 0; i < limit; i++) {
    list[i] = list[i + removeCount];
  }
  list.length = limit;
  state.skidWriteIdx = 0;
}

/**
 * Применяет сопутствующие дефолты (покрытие, свет, частицы) при ручной смене пресета графики.
 */
export function applyQualityPresetDefaults(tier) {
  const preset = QUALITY_PRESETS[tier];
  if (!preset) return;

  if (preset.defaultRoadSurface === 'dry' || preset.defaultRoadSurface === 'wet') {
    state.settings.roadSurface = preset.defaultRoadSurface;
  }
  if (preset.defaultLightStyle === 'hard' || preset.defaultLightStyle === 'soft') {
    state.settings.lightStyle = preset.defaultLightStyle;
  }
  if (typeof preset.defaultParticles === 'boolean') {
    state.settings.particlesEnabled = preset.defaultParticles;
    if (!state.settings.particlesEnabled) {
      clearParticles();
    }
  }
}

/**
 * Пересчитывает бюджет активного профиля рендера на месте и подрезает буферы частиц и следов шин.
 * Возвращает true при изменении масштаба физического буфера канваса renderScale.
 */
export function syncRenderProfile() {
  const setting = state.settings.graphicsQuality;
  const tier = QUALITY_PRESETS[setting] ? setting : GAME_CONFIG.settings.graphicsQuality;
  const preset = QUALITY_PRESETS[tier] || QUALITY_PRESETS.high;
  const p = state.renderProfile;
  const prevScale = state.renderScale;

  const isAutoScaleDisabled = Boolean(preset.disableAutoScale) || !state.settings.autoScaleEnabled;
  if (isAutoScaleDisabled) {
    state.fxQualityScale = 1.0;
    state.lowFpsDuration = 0;
    state.highFpsDuration = 0;
  }

  const fx = isAutoScaleDisabled
    ? 1.0
    : MathUtil.clamp(state.fxQualityScale || 1.0, SYNTHWAVE_CONFIG.autoScaleMinQuality, 1.0);
  const deficit = isAutoScaleDisabled
    ? 0
    : Math.max(0, 1.0 - fx) / Math.max(0.05, 1.0 - SYNTHWAVE_CONFIG.autoScaleMinQuality);

  let quantizedScale = preset.renderScale;
  let activeDrawDist = preset.drawDistance;

  if (!isAutoScaleDisabled && deficit > 0) {
    const rawScale = preset.renderScale - deficit * (preset.renderScale - SYNTHWAVE_CONFIG.autoScaleMinRenderScale) * 0.65;
    quantizedScale = MathUtil.clamp(Math.round(rawScale * 20) / 20, SYNTHWAVE_CONFIG.autoScaleMinRenderScale, 1.0);

    const rawDrawDist = Math.round(
      preset.drawDistance - deficit * (preset.drawDistance - SYNTHWAVE_CONFIG.autoScaleMinDrawDistance) * 0.55
    );
    activeDrawDist = MathUtil.clamp(rawDrawDist, SYNTHWAVE_CONFIG.autoScaleMinDrawDistance, DRAW_DISTANCE);
  }

  state.activeQualityTier = tier;
  state.renderScale = quantizedScale;
  state.activeDrawDistance = activeDrawDist;

  p.tier = tier;
  p.renderScale = quantizedScale;
  p.drawDistance = activeDrawDist;
  p.roadMergeMinSlicePx = isAutoScaleDisabled
    ? preset.roadMergeMinSlicePx
    : (preset.roadMergeMinSlicePx > 0 ? preset.roadMergeMinSlicePx + deficit * 0.55 : 0);
  p.roadDetailMaxDist = isAutoScaleDisabled
    ? preset.roadDetailMaxDist
    : Math.max(28, Math.round(preset.roadDetailMaxDist * (0.68 + 0.32 * fx)));
  p.enableGrooves = preset.enableGrooves && (isAutoScaleDisabled || fx >= 0.65);
  p.enableNeonGrid = preset.enableNeonGrid && (isAutoScaleDisabled || fx >= 0.55);
  p.enableCoastalFoam = preset.enableCoastalFoam && (isAutoScaleDisabled || fx >= 0.60);
  p.enableCameraRoll = preset.enableCameraRoll && (isAutoScaleDisabled || fx >= 0.85);
  p.enableAnamorphic = preset.enableAnamorphic && (isAutoScaleDisabled || fx >= 0.65);
  p.enableBodyLightSweep = preset.enableBodyLightSweep && (isAutoScaleDisabled || fx >= 0.65);
  p.enableSoftShadows = preset.enableSoftShadows && (isAutoScaleDisabled || fx >= 0.80);
  p.enableRoadHeadlights = Boolean(preset.enableRoadHeadlights) && (isAutoScaleDisabled || fx >= 0.55);
  p.fastCarWheels = Boolean(preset.fastCarWheels) || (!isAutoScaleDisabled && fx < 0.75);
  p.carSilhouetteLodW = isAutoScaleDisabled ? preset.carSilhouetteLodW : (preset.carSilhouetteLodW + deficit * 6.0);
  p.carMidLodW = preset.carMidLodW <= 0 ? 0 : (isAutoScaleDisabled ? preset.carMidLodW : (preset.carMidLodW + deficit * 8.0));
  p.buildingDetailMinSpanPx = isAutoScaleDisabled ? preset.buildingDetailMinSpanPx : (preset.buildingDetailMinSpanPx + deficit * 5.0);
  p.oceanWaveMult = isAutoScaleDisabled ? preset.oceanWaveMult : MathUtil.clamp(preset.oceanWaveMult * (0.50 + 0.50 * fx), 0.20, 1.0);
  p.maxParticles = isAutoScaleDisabled ? preset.maxParticles : Math.max(24, Math.round(preset.maxParticles * (0.55 + 0.45 * fx)));

  p.initialTrafficCount = preset.initialTrafficCount;
  p.maxTrafficCount = isAutoScaleDisabled
    ? preset.maxTrafficCount
    : Math.max(22, Math.round(preset.maxTrafficCount * (1 - deficit * 0.25)));
  p.maxSkidMarks = isAutoScaleDisabled
    ? preset.maxSkidMarks
    : Math.max(120, Math.round(preset.maxSkidMarks * (0.60 + 0.40 * fx)));
  p.hudUpdateIntervalMs = preset.hudUpdateIntervalMs;
  p.disableAutoScale = isAutoScaleDisabled;

  if (state.particles.length > p.maxParticles) {
    for (let i = p.maxParticles; i < state.particles.length; i++) {
      recycleParticle(state.particles[i]);
    }
    state.particles.length = p.maxParticles;
  }
  trimSkidMarks(p.maxSkidMarks);

  return Math.abs(prevScale - quantizedScale) > 1e-4;
}

export function getActiveRenderProfile() {
  return state.renderProfile;
}

export function initStars() {
  state.stars.length = 0;
  for (let i = 0; i < GAME_CONFIG.screen.starCount; i++) {
    state.stars.push({
      x: Math.random(),
      y: Math.random() * 0.45,
      r: 0.7 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2
    });
  }
}

export function getBestScoreStorageKey() {
  return `${GAME_CONFIG.storage.bestScoreKey}_${state.gameMode}_${state.difficulty}`;
}

export function getBestLapStorageKey() {
  return `${GAME_CONFIG.storage.bestLapSpeedKey}_${state.difficulty}`;
}

export function loadSavedRecords() {
  try {
    state.bestScore = parseInt(localStorage.getItem(getBestScoreStorageKey()) || '0', 10) || 0;
  } catch (e) {
    state.bestScore = 0;
  }

  try {
    const savedLapKmh = parseFloat(localStorage.getItem(getBestLapStorageKey()) || '0');
    state.bestLapRecordKmh = (savedLapKmh > 0 && Number.isFinite(savedLapKmh)) ? savedLapKmh : null;
  } catch (e) {
    state.bestLapRecordKmh = null;
  }
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(GAME_CONFIG.storage.settingsKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.language === 'ru' || parsed.language === 'en') {
        state.settings.language = parsed.language;
      }
      if (typeof parsed.graphicsQuality === 'string') {
        if (VALID_QUALITY_SETTINGS[parsed.graphicsQuality]) {
          state.settings.graphicsQuality = parsed.graphicsQuality;
        } else if (parsed.graphicsQuality === 'auto') {
          state.settings.graphicsQuality = detectDefaultQualityTier();
        }
        applyQualityPresetDefaults(state.settings.graphicsQuality);
      }
      if (typeof parsed.particlesEnabled === 'boolean') state.settings.particlesEnabled = parsed.particlesEnabled;
      if (parsed.lightStyle === 'hard' || parsed.lightStyle === 'soft') state.settings.lightStyle = parsed.lightStyle;
      if (parsed.roadSurface === 'dry' || parsed.roadSurface === 'wet') state.settings.roadSurface = parsed.roadSurface;
      if (typeof parsed.soundEnabled === 'boolean') state.settings.soundEnabled = parsed.soundEnabled;
      if (typeof parsed.showFps === 'boolean') state.settings.showFps = parsed.showFps;
      if (typeof parsed.autoScaleEnabled === 'boolean') state.settings.autoScaleEnabled = parsed.autoScaleEnabled;
    }
  } catch (e) {}

  syncRenderProfile();
}

export function saveSettings() {
  try {
    localStorage.setItem(GAME_CONFIG.storage.settingsKey, JSON.stringify(state.settings));
  } catch (e) {}
}

export function isWetRoadActive() {
  return state.settings.roadSurface === 'wet';
}

export function resetFxQualityScaler() {
  state.fxQualityScale = 1.0;
  state.lowFpsDuration = 0;
  state.highFpsDuration = 0;
  syncRenderProfile();
}

export function isOncomingBonusActive() {
  if (state.gameMode !== 'oncoming') return false;
  if (state.playerX >= -0.06 || Math.abs(state.playerX) > OFF_ROAD_THRESHOLD_X) return false;
  const currentMaxSpeed = MAX_SPEED * (getCurrentMaxAllowedKmh() / BASE_MAX_KMH);
  return currentMaxSpeed > 0 && state.speed > currentMaxSpeed * 0.45;
}

export function getSunX() {
  const span = state.logicalWidth + SUN_HORIZON_MARGIN_PX * 2;
  const baseFrac = (state.logicalWidth * 0.42 + SUN_HORIZON_MARGIN_PX) / span;
  return -SUN_HORIZON_MARGIN_PX + MathUtil.wrap(baseFrac - state.skyOffset * 0.5, 1) * span;
}

export function getPlayerWorldZ() {
  return state.trackLength > 0
    ? MathUtil.wrap(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z, state.trackLength)
    : 0;
}

export function getCurrentMaxAllowedKmh() {
  if (state.gameMode === 'circuit') return BASE_MAX_KMH;
  return Math.max(MIN_ALLOWED_MAX_KMH, BASE_MAX_KMH - state.collisionCount * SPEED_PENALTY_PER_COLLISION_KMH);
}

export function showBanner(text, color = '#ffbe0b', duration = 2.0) {
  state.bannerText = text;
  state.bannerColor = color;
  state.bannerTimer = duration;
}

/**
 * Быстрый поиск сегмента по координате Z за 1 операцию деления по модулю вместо 2.
 */
export function findSegment(z) {
  const len = state.segments.length;
  if (!len || !Number.isFinite(z)) return null;
  let idx = Math.floor(z / SEGMENT_LENGTH) % len;
  if (idx < 0) idx += len;
  return state.segments[idx];
}

export function resetPlayerScreenAnchors() {
  applyPlayerScreenAnchors(state.playerScreenAnchors, state.logicalWidth);
}

/**
 * Очищает тормозные следы за O(активных следов) без холостого обхода всех сегментов трассы.
 */
export function clearSkidMarks() {
  const list = state.skidMarksList;
  for (let i = 0; i < list.length; i++) {
    const mark = list[i];
    if (mark && mark.seg) {
      mark.seg.skidMarks.length = 0;
      mark.seg = null;
    }
  }
  list.length = 0;
  state.skidWriteIdx = 0;
  state.prevSkidSample = null;
  for (let i = 0; i < state.rivals.length; i++) {
    state.rivals[i].prevSkidSample = null;
  }
}

/**
 * Спавн частиц из фиксированного пула без аллокаций в куче.
 */
export function spawnParticles(
  x,
  y,
  count,
  color,
  vxSpread,
  vyBase,
  sizeRange,
  lifeRange,
  gravity = 260,
  expandRate = 0
) {
  if (!state.settings.particlesEnabled) return;
  const maxParticles = state.renderProfile ? state.renderProfile.maxParticles : PARTICLE_POOL_CAPACITY;
  const available = maxParticles - state.particles.length;
  if (available <= 0) return;

  const spawnCount = Math.min(count, available);
  const sMin = sizeRange[0];
  const sSpan = sizeRange[1] - sMin;
  const lMin = lifeRange[0];
  const lSpan = lifeRange[1] - lMin;

  for (let i = 0; i < spawnCount; i++) {
    const slot = acquireParticleSlot();
    if (!slot) break;

    const life = lMin + Math.random() * lSpan;
    slot.x = x + (Math.random() - 0.5) * 18;
    slot.y = y + (Math.random() - 0.5) * 8;
    slot.vx = (Math.random() - 0.5) * vxSpread;
    slot.vy = -vyBase * (0.45 + Math.random() * 0.75);
    slot.size = sMin + Math.random() * sSpan;
    slot.life = life;
    slot.maxLife = life;
    slot.color = color;
    slot.gravity = gravity;
    slot.expandRate = expandRate;
    slot.isHood = false;

    state.particles.push(slot);
  }
}

export function resetRunState() {
  applyInitialRunFields(state);
  state.passedCheckpointUids.clear();
  clearParticles();
  resetPlayerScreenAnchors();
  clearSkidMarks();
}