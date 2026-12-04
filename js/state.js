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

// Запас за краем экрана для плавного ухода/выхода светила и звёзд по единой угловой шкале
export const SUN_HORIZON_MARGIN_PX = 190;

// Допустимые значения пользовательской настройки профиля графики
const VALID_QUALITY_SETTINGS = Object.freeze({
  low: true,
  medium: true,
  high: true,
  ultra: true
});

// Фиксированный пул мономорфных объектов частиц (исключает аллокации и паузы GC во время заносов и аварий)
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
 * Определяет узкий/портретный экран по реальному соотношению сторон окна
 * (смартфоны в ландшафтной ориентации сохраняют широкий обзор 16:9)
 */
export function isNarrowScreen() {
  if (typeof window === 'undefined') return false;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  return aspect < 1.35;
}

export function getActiveAspectRatio() {
  return isNarrowScreen()
    ? GAME_CONFIG.screen.mobileAspectRatio
    : GAME_CONFIG.screen.aspectRatio;
}

/**
 * Эвристический подбор стартового профиля графики при первом запуске или миграции старой настройки 'auto'.
 * Корректно классифицирует бюджетные 8-ядерные смартфоны (Cortex-A53/A55 с <= 4 ГБ ОЗУ) и слабые ноутбуки в 'low'.
 */
export function detectDefaultQualityTier() {
  const isTouch = queryTouchDevice();
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const cores = nav && Number.isFinite(nav.hardwareConcurrency) ? nav.hardwareConcurrency : 4;
  const memGb = nav && Number.isFinite(nav.deviceMemory) ? nav.deviceMemory : 0;

  if (isTouch) {
    // Бюджетные Android-устройства часто имеют 8 малых ядер и 2–4 ГБ ОЗУ; на iOS deviceMemory === 0
    if (memGb > 0) {
      if (memGb <= 4 || cores <= 4) {
        return 'low';
      }
      return 'medium';
    }
    if (cores <= 4) {
      return 'low';
    }
    const scr = typeof window !== 'undefined' && window.screen ? window.screen : null;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const minSidePx = scr ? Math.min(scr.width || 360, scr.height || 360) * dpr : 720;
    if (minSidePx <= 828) {
      return 'low';
    }
    return 'medium';
  }

  if ((memGb > 0 && memGb <= 4) || cores <= 4) {
    return 'low';
  }
  if ((memGb > 0 && memGb <= 6) || cores <= 6) {
    return 'medium';
  }
  return 'high';
}

/**
 * Создаёт мономорфный объект активного профиля рендера (обновляется на месте, 0 аллокаций в кадре)
 */
function createRenderProfile(tier) {
  const preset = QUALITY_PRESETS[tier] || QUALITY_PRESETS.high;
  return {
    tier,
    renderScale: preset.renderScale,
    drawDistance: preset.drawDistance,
    roadMergeMinSlicePx: preset.roadMergeMinSlicePx,
    roadDetailMaxDist: preset.roadDetailMaxDist,
    enableGrooves: preset.enableGrooves,
    enableNeonGrid: preset.enableNeonGrid,
    enableCoastalFoam: preset.enableCoastalFoam,
    enableCameraRoll: preset.enableCameraRoll,
    enableAnamorphic: preset.enableAnamorphic,
    enableBodyLightSweep: preset.enableBodyLightSweep,
    enableSoftShadows: preset.enableSoftShadows,
    enableRoadHeadlights: Boolean(preset.enableRoadHeadlights),
    fastCarWheels: Boolean(preset.fastCarWheels),
    carSilhouetteLodW: preset.carSilhouetteLodW,
    carMidLodW: preset.carMidLodW,
    buildingDetailMinSpanPx: preset.buildingDetailMinSpanPx,
    oceanWaveMult: preset.oceanWaveMult,
    maxParticles: preset.maxParticles,
    initialTrafficCount: preset.initialTrafficCount || GAME_CONFIG.traffic.initialCount,
    maxTrafficCount: preset.maxTrafficCount || GAME_CONFIG.traffic.maxCount,
    maxSkidMarks: preset.maxSkidMarks || GAME_CONFIG.playerVisuals.maxSkidMarks,
    hudUpdateIntervalMs: preset.hudUpdateIntervalMs,
    disableAutoScale: Boolean(preset.disableAutoScale)
  };
}

/**
 * Создаёт мономорфный набор экранных якорей 3D-модели машины игрока (для привязки дыма, искр и выхлопа)
 */
function createPlayerScreenAnchors(logicalWidth) {
  const cx = logicalWidth * 0.5;
  const centerY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.carCenterBottomOffsetPx;
  const tireY = LOGICAL_HEIGHT - GAME_CONFIG.playerVisuals.rearTireBottomOffsetPx;
  return {
    rearCenterX: cx,
    rearCenterY: centerY + 8,
    rearGroundY: tireY + 2,
    centerX: cx,
    centerY: centerY,
    hoodX: cx,
    hoodY: centerY - 16,
    hoodW: 98,
    carW: 120,
    carH: 66,
    leftWheelX: cx - 45,
    leftWheelY: tireY,
    rightWheelX: cx + 45,
    rightWheelY: tireY,
    exhaustLeftX: cx - 30,
    exhaustRightX: cx + 30,
    exhaustY: tireY - 6
  };
}

/**
 * Начальные значения параметров заезда (без пересоздания коллекций particles и passedCheckpointUids)
 */
function createInitialRunFields() {
  const startFov = BASE_FOV - 4;
  return {
    isPaused: false,
    isSlipstreaming: false,

    // Позиция, физика и статистика игрока
    position: 0,
    playerX: 0,
    playerVX: 0,
    speed: 0,
    steerVisual: 0,
    // Мировые координаты машины игрока на момент завершения заезда (камера продолжает путь без неё)
    stoppedPlayerZ: 0,
    stoppedPlayerX: 0,
    stoppedPlayerYaw: 0,
    playerCarPassedByCamera: false,

    // Динамика 3D-камеры
    cameraPitch: 0,
    cameraLagX: 0,
    cameraRoll: 0,
    currentFov: startFov,
    activeCameraDepth: 1 / Math.tan((startFov * 0.5) * Math.PI / 180),

    // Таймеры и статистика
    timeLeft: GAME_CONFIG.gameplay.initialTimeSec,
    score: 0,
    distanceMeters: 0,
    checkpointsPassed: 0,
    maxKmhReached: 0,

    // Кольцевой заезд
    circuitCurrentLap: 1,
    circuitTotalLaps: GAME_CONFIG.circuit.totalLaps,
    playerProgressZ: 0,
    raceElapsedTime: 0,
    currentLapStartTime: 0,
    bestLapTime: null,
    bestLapAvgKmh: null,
    playerRank: 1,
    raceCountdownTimer: 0,
    lastCountdownDigit: 0,
    rivalsFinishedCount: 0,
    raceFinishCountdown: 0,

    // Прогресс вперёд и защита одометра от заднего хода
    netForwardZ: PLAYER_Z + PLAYER_CENTER_OFFSET_Z,
    maxNetForwardZ: PLAYER_Z + PLAYER_CENTER_OFFSET_Z,

    // Повреждения, перегрев и таймеры эффектов
    collisionCount: 0,
    collisionsLeft: MAX_HARDCORE_COLLISIONS,
    visualDamage: 0,
    frontDamage: 0,
    leftDamage: 0,
    rightDamage: 0,
    rearDamage: 0,
    // Зафиксированная сторона и стадия разрушения спойлера (0 — целый, 1 — погнут, 2 — 1 половина, 3 — оторван)
    spoilerDamageSide: 0,
    spoilerStage: 0,
    engineMisfireTimer: 0,
    engineMisfireCooldown: 0,
    engineHeat: 0,
    isOverheated: false,
    heatWarnCooldown: 0,
    spriteHitCooldown: 0,
    guardrailSoundCooldown: 0,
    offRoadWarnCooldown: 0,
    impactShake: 0,
    timePenaltyFlash: 0,

    // Параллакс фона
    skyOffset: 0,
    hillOffset: 0,
    cityOffset: 0,

    // Центральный баннер уведомлений
    bannerText: '',
    bannerColor: '#ffbe0b',
    bannerTimer: 0
  };
}

const initialAspect = getActiveAspectRatio();
const initialLogicalWidth = Math.round(LOGICAL_HEIGHT * initialAspect);
const initialTier = detectDefaultQualityTier();
const initialPreset = QUALITY_PRESETS[initialTier] || QUALITY_PRESETS.high;
const initialProfile = createRenderProfile(initialTier);

/**
 * Единое разделяемое состояние игры
 */
export const state = {
  // Экран и рендер
  aspectRatio: initialAspect,
  logicalWidth: initialLogicalWidth,
  viewportCssW: initialLogicalWidth,
  viewportCssH: LOGICAL_HEIGHT,
  renderScale: initialProfile.renderScale,
  activeDrawDistance: initialProfile.drawDistance,
  activeQualityTier: initialTier,
  renderProfile: initialProfile,
  cachedIsTouch: queryTouchDevice(),

  // Режимы и таймеры цикла
  gameState: STATE.TITLE,
  gameMode: GAME_CONFIG.gameplay.defaultTrackMode,
  difficulty: GAME_CONFIG.gameplay.defaultDifficulty,
  animClockMs: 0,
  frameCounter: 0,
  fpsValue: 60,

  // Автоматический микро-скейлер эффектов (управляется также опцией autoScaleEnabled в тестовых настройках)
  fxQualityScale: 1.0,
  lowFpsDuration: 0,
  highFpsDuration: 0,

  // Пользовательские настройки (на старте синхронизированы с выбранным профилем устройства)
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

  // Мир и сущности
  segments: [],
  trackLength: 0,
  cars: [],
  rivals: [],
  stars: [],
  skidMarksList: [],
  prevSkidSample: null,

  // Постоянные коллекции заезда (очищаются на месте без пересоздания объектов)
  passedCheckpointUids: new Set(),
  particles: [],

  // Постоянные рекорды и кэш миникарты
  bestScore: 0,
  bestLapRecordKmh: null,
  circuitSeedId: 1000,
  minimapCacheKey: '',

  // Экранные якоря 3D-модели машины игрока
  playerScreenAnchors: createPlayerScreenAnchors(initialLogicalWidth),

  // Поля текущего заезда
  ...createInitialRunFields(),

  // Состояние ввода
  input: {
    up: false,
    down: false,
    left: false,
    right: false
  },

  // Колбэк завершения игры (назначается в main.js во избежание циклических импортов)
  onGameOver: null
};

/**
 * Возвращает объект частицы обратно в пул за O(1)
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
 * Мгновенно очищает все активные частицы и возвращает их слоты в пул (0 аллокаций)
 */
export function clearParticles() {
  const active = state.particles;
  for (let i = 0; i < active.length; i++) {
    recycleParticle(active[i]);
  }
  active.length = 0;
}

/**
 * Резервный сбор завершившихся частиц из пула, если они были отброшены без вызова recycleParticle
 */
function reclaimDeadPoolParticles() {
  for (let i = 0; i < PARTICLE_POOL_CAPACITY; i++) {
    const slot = _particlePool[i];
    if (!slot._inPool && slot.life <= 0 && _freeParticleCount < PARTICLE_POOL_CAPACITY) {
      slot._inPool = true;
      _freeParticles[_freeParticleCount++] = slot;
    }
  }
}

/**
 * Выдаёт свободный мономорфный слот частицы из пула без выделения памяти в куче
 */
function acquireParticleSlot() {
  if (_freeParticleCount <= 0) {
    reclaimDeadPoolParticles();
    if (_freeParticleCount <= 0) return null;
  }
  const slot = _freeParticles[--_freeParticleCount];
  slot._inPool = false;
  return slot;
}

/**
 * Применяет рекомендуемые параметры сопутствующих эффектов (отражения, мягкий свет, частицы)
 * при ручном переключении пресета качества графики в меню настроек.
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
 * Пересчитывает активный профиль рендера на месте (0 аллокаций) на основе выбранного пресета
 * и коэффициента fxQualityScale. Если включён пресет 'ultra' ИЛИ авто-скейлер отключён в тестовых настройках
 * (autoScaleEnabled === false), все параметры фиксируются строго на паспортных значениях пресета.
 * Возвращает true, если изменился целевой масштаб буфера канваса renderScale.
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
    // Квантование шагом 0.05 исключает дробное дрожание масштаба при мелких колебаниях FPS
    quantizedScale = MathUtil.clamp(
      Math.round(rawScale * 20) / 20,
      SYNTHWAVE_CONFIG.autoScaleMinRenderScale,
      1.0
    );

    const rawDrawDist = Math.round(
      preset.drawDistance - deficit * (preset.drawDistance - SYNTHWAVE_CONFIG.autoScaleMinDrawDistance) * 0.55
    );
    activeDrawDist = MathUtil.clamp(
      rawDrawDist,
      SYNTHWAVE_CONFIG.autoScaleMinDrawDistance,
      DRAW_DISTANCE
    );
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
  p.carSilhouetteLodW = isAutoScaleDisabled
    ? preset.carSilhouetteLodW
    : (preset.carSilhouetteLodW + deficit * 6.0);
  p.carMidLodW = preset.carMidLodW <= 0
    ? 0
    : (isAutoScaleDisabled ? preset.carMidLodW : (preset.carMidLodW + deficit * 8.0));
  p.buildingDetailMinSpanPx = isAutoScaleDisabled
    ? preset.buildingDetailMinSpanPx
    : (preset.buildingDetailMinSpanPx + deficit * 5.0);
  p.oceanWaveMult = isAutoScaleDisabled
    ? preset.oceanWaveMult
    : MathUtil.clamp(preset.oceanWaveMult * (0.50 + 0.50 * fx), 0.20, 1.0);
  p.maxParticles = isAutoScaleDisabled
    ? preset.maxParticles
    : Math.max(24, Math.round(preset.maxParticles * (0.55 + 0.45 * fx)));

  const baseInitTraffic = preset.initialTrafficCount || GAME_CONFIG.traffic.initialCount;
  const baseMaxTraffic = preset.maxTrafficCount || GAME_CONFIG.traffic.maxCount;
  const baseMaxSkid = preset.maxSkidMarks || GAME_CONFIG.playerVisuals.maxSkidMarks;

  p.initialTrafficCount = baseInitTraffic;
  p.maxTrafficCount = isAutoScaleDisabled
    ? baseMaxTraffic
    : Math.max(22, Math.round(baseMaxTraffic * (1 - deficit * 0.25)));
  p.maxSkidMarks = isAutoScaleDisabled
    ? baseMaxSkid
    : Math.max(120, Math.round(baseMaxSkid * (0.60 + 0.40 * fx)));
  p.hudUpdateIntervalMs = preset.hudUpdateIntervalMs;
  p.disableAutoScale = isAutoScaleDisabled;

  if (state.particles.length > p.maxParticles) {
    for (let i = p.maxParticles; i < state.particles.length; i++) {
      recycleParticle(state.particles[i]);
    }
    state.particles.length = p.maxParticles;
  }

  return Math.abs(prevScale - quantizedScale) > 1e-4;
}

/**
 * Быстрый доступ к текущему бюджету рендера для горячих циклов отрисовки
 */
export function getActiveRenderProfile() {
  return state.renderProfile;
}

export function initStars() {
  state.stars = [];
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

/**
 * Раздельный ключ рекорда средней скорости круга по уровню сложности
 */
export function getBestLapStorageKey() {
  return `${GAME_CONFIG.storage.bestLapSpeedKey}_${state.difficulty}`;
}

export function loadSavedRecords() {
  try {
    const modeKey = getBestScoreStorageKey();
    const saved = localStorage.getItem(modeKey);
    state.bestScore = parseInt(saved || '0', 10) || 0;
  } catch (e) {
    state.bestScore = 0;
  }

  try {
    const lapKey = getBestLapStorageKey();
    const savedLapKmh = parseFloat(localStorage.getItem(lapKey) || '0');
    if (savedLapKmh > 0 && Number.isFinite(savedLapKmh)) {
      state.bestLapRecordKmh = savedLapKmh;
    } else {
      state.bestLapRecordKmh = null;
    }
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
      if (typeof parsed.particlesEnabled === 'boolean') {
        state.settings.particlesEnabled = parsed.particlesEnabled;
      }
      if (parsed.lightStyle === 'hard' || parsed.lightStyle === 'soft') {
        state.settings.lightStyle = parsed.lightStyle;
      }
      if (parsed.roadSurface === 'dry' || parsed.roadSurface === 'wet') {
        state.settings.roadSurface = parsed.roadSurface;
      }
      if (typeof parsed.soundEnabled === 'boolean') {
        state.settings.soundEnabled = parsed.soundEnabled;
      }
      if (typeof parsed.showFps === 'boolean') {
        state.settings.showFps = parsed.showFps;
      }
      if (typeof parsed.autoScaleEnabled === 'boolean') {
        state.settings.autoScaleEnabled = parsed.autoScaleEnabled;
      }
    }
  } catch (e) {}

  syncRenderProfile();
}

export function saveSettings() {
  try {
    localStorage.setItem(GAME_CONFIG.storage.settingsKey, JSON.stringify(state.settings));
  } catch (e) {}
}

/**
 * Быстрая проверка активности режима мокрого неонового покрытия трассы
 */
export function isWetRoadActive() {
  return state.settings.roadSurface === 'wet';
}

/**
 * Сбрасывает состояние и таймеры микро-скейлера к полному качеству выбранного профиля
 */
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

/**
 * Экранная X-координата закатного солнца, жёстко синхронизированная со звёздным небом (skyOffset * 0.5).
 */
export function getSunX() {
  const span = state.logicalWidth + SUN_HORIZON_MARGIN_PX * 2;
  const baseFrac = (state.logicalWidth * 0.42 + SUN_HORIZON_MARGIN_PX) / span;
  const frac = MathUtil.wrap(baseFrac - state.skyOffset * 0.5, 1);
  return -SUN_HORIZON_MARGIN_PX + frac * span;
}

export function getPlayerWorldZ() {
  if (state.trackLength <= 0) return 0;
  return MathUtil.wrap(state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z, state.trackLength);
}

export function getCurrentMaxAllowedKmh() {
  if (state.gameMode === 'circuit') return BASE_MAX_KMH;
  return Math.max(
    MIN_ALLOWED_MAX_KMH,
    BASE_MAX_KMH - state.collisionCount * SPEED_PENALTY_PER_COLLISION_KMH
  );
}

export function showBanner(text, color = '#ffbe0b', duration = 2.0) {
  state.bannerText = text;
  state.bannerColor = color;
  state.bannerTimer = duration;
}

export function findSegment(z) {
  const len = state.segments.length;
  if (!len || !Number.isFinite(z)) return null;
  const idx = ((Math.floor(z / SEGMENT_LENGTH) % len) + len) % len;
  return state.segments[idx];
}

export function resetPlayerScreenAnchors() {
  Object.assign(state.playerScreenAnchors, createPlayerScreenAnchors(state.logicalWidth));
}

/**
 * Очищает тормозные следы на месте без создания сотен пустых массивов на сегментах
 */
export function clearSkidMarks() {
  for (let i = 0; i < state.skidMarksList.length; i++) {
    const mark = state.skidMarksList[i];
    if (mark && mark.seg && mark.seg.skidMarks.length > 0) {
      mark.seg.skidMarks.length = 0;
    }
  }
  for (let i = 0; i < state.segments.length; i++) {
    if (state.segments[i].skidMarks.length > 0) {
      state.segments[i].skidMarks.length = 0;
    }
  }
  state.skidMarksList.length = 0;
  state.prevSkidSample = null;
  for (let i = 0; i < state.rivals.length; i++) {
    state.rivals[i].prevSkidSample = null;
  }
}

/**
 * Спавн частиц с использованием фиксированного Object Pool (0 аллокаций объектов в кадре)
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
  Object.assign(state, createInitialRunFields());
  state.passedCheckpointUids.clear();
  clearParticles();
  resetPlayerScreenAnchors();
  clearSkidMarks();
}