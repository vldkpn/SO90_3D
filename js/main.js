import {
  GAME_CONFIG,
  STATE,
  LOGICAL_HEIGHT,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  INITIAL_TRAFFIC_COUNT,
  SYNTHWAVE_CONFIG
} from './config.js';
import { initCanvasPolyfills, MathUtil, formatRaceTime } from './utils.js';
import { audio } from './audio.js';
import {
  state,
  initStars,
  loadSavedRecords,
  loadSettings,
  saveSettings,
  getBestScoreStorageKey,
  getBestLapStorageKey,
  getPlayerWorldZ,
  resetRunState,
  resetPlayerScreenAnchors,
  resetFxQualityScaler,
  applyQualityPresetDefaults,
  clearParticles,
  syncRenderProfile,
  getActiveRenderProfile,
  showBanner,
  clearSkidMarks,
  queryTouchDevice,
  getActiveAspectRatio
} from './state.js';
import { invalidateHudCache } from './hud.js';
import { buildTrack, buildCircuitTrack, applySharpTurnGuardrails } from './track.js';
import { resetTraffic, resetCircuitRivals, getCircuitGridSlotPose } from './traffic.js';
import { updateSimulation } from './physics.js';
import { renderFrame } from './renderer.js';
import {
  t,
  getLang,
  getNumberLocale,
  formatLapsCount,
  applyDomTranslations
} from './i18n.js';

initCanvasPolyfills();
initStars();
loadSavedRecords();
loadSettings();

const canvas = document.getElementById('gameCanvas');
// Отключение альфа-канала холста активирует быстрый непрозрачный композитинг на мобильных GPU (Adreno/Mali/Apple)
const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');

const wrapper = document.getElementById('game-wrapper');
const crtOverlay = wrapper ? wrapper.querySelector('.crt-overlay') : null;
const topBar = document.getElementById('top-bar');
const startScreen = document.getElementById('start-screen');
const settingsScreen = document.getElementById('settings-screen');
const pauseScreen = document.getElementById('pause-screen');
const gameoverScreen = document.getElementById('gameover-screen');
const touchControls = document.getElementById('touch-controls');
const mobileMenuBtn = document.getElementById('mobile-menu-btn');
const mobilePauseBtn = document.getElementById('mobile-pause-btn');
const mobileMuteBtn = document.getElementById('mobile-mute-btn');
const desktopMuteBtn = document.getElementById('desktop-mute-btn');
const mobilePauseLabel = mobilePauseBtn ? mobilePauseBtn.querySelector('.btn-label') : null;
const mobileMuteLabel = mobileMuteBtn ? mobileMuteBtn.querySelector('.btn-label') : null;
const desktopMuteLabel = desktopMuteBtn ? desktopMuteBtn.querySelector('.btn-label') : null;
const startSubtitle = document.getElementById('start-subtitle');
const devSettingsToggle = document.getElementById('dev-settings-toggle');
const devSettingsContent = document.getElementById('dev-settings-content');

// Однократный кэш групп переключателей меню и настроек (исключает повторные вызовы querySelectorAll)
const pillGroups = {
  trackMode: document.querySelectorAll('#track-mode-group .mode-pill'),
  difficulty: document.querySelectorAll('#difficulty-group .mode-pill'),
  lang: document.querySelectorAll('#settings-lang-group .mode-pill'),
  quality: document.querySelectorAll('#settings-quality-group .mode-pill'),
  particles: document.querySelectorAll('#settings-particles-group .mode-pill'),
  light: document.querySelectorAll('#settings-light-group .mode-pill'),
  surface: document.querySelectorAll('#settings-surface-group .mode-pill'),
  sound: document.querySelectorAll('#settings-sound-group .mode-pill'),
  fps: document.querySelectorAll('#settings-fps-group .mode-pill'),
  autoScale: document.querySelectorAll('#settings-autoscale-group .mode-pill')
};

// Кэшированные ссылки на узлы экрана завершения заезда (без повторного поиска в DOM)
const gameoverEls = {
  newRecordTag: document.getElementById('new-record-tag'),
  modeTag: document.getElementById('gameover-mode-tag'),
  title: document.getElementById('gameover-title'),
  label1: document.getElementById('stat-label-1'),
  finalScore: document.getElementById('final-score'),
  label2: document.getElementById('stat-label-2'),
  bestScore: document.getElementById('best-score'),
  label3: document.getElementById('stat-label-3'),
  finalDistance: document.getElementById('final-distance'),
  label4: document.getElementById('stat-label-4'),
  finalExtra: document.getElementById('final-extra')
};

// Таблица клавиш управления движением
const DIR_KEYS = Object.freeze({
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right'
});

const INPUT_DIRECTIONS = Object.freeze(['up', 'down', 'left', 'right']);

// Минимальный интервал кадра (~30 FPS) для фонового демо под оверлеями меню на мобильных и слабых девайсах
const DEMO_THROTTLE_INTERVAL_MS = 31.5;

// Раздельные буферы ввода исключают сброс зажатых клавиш клавиатуры при касании экрана, смене экрана или паузе
const kbInput = { up: false, down: false, left: false, right: false };
const pointerInput = { up: false, down: false, left: false, right: false };
const touchInput = { up: false, down: false, left: false, right: false };

// Кэш DOM-кнопок педалей/руля с отслеживанием состояния pressed (исключает лишние мутации classList)
const touchButtonMap = [
  { id: 'btn-left', key: 'left', el: document.getElementById('btn-left'), rect: null, pressed: false },
  { id: 'btn-right', key: 'right', el: document.getElementById('btn-right'), rect: null, pressed: false },
  { id: 'btn-gas', key: 'up', el: document.getElementById('btn-gas'), rect: null, pressed: false },
  { id: 'btn-brake', key: 'down', el: document.getElementById('btn-brake'), rect: null, pressed: false }
];

let lastTimestamp = performance.now();
let smoothedDt = 1 / 60;
let fpsFrameCount = 0;
let fpsSampleStart = lastTimestamp;
// Флаг однократной отрисовки сцены на паузе или под открытым окном настроек
let needsPausedRedraw = false;
let touchRectsDirty = true;
let resizeRafId = 0;

/**
 * Возвращает стартовое число машин трафика согласно активному профилю производительности
 */
function getInitialTrafficCount() {
  const profile = getActiveRenderProfile();
  return profile.initialTrafficCount || INITIAL_TRAFFIC_COUNT;
}

/**
 * Синхронизирует фактическое разрешение бэкбуфера канваса с state.renderScale,
 * переключает облегчённый CSS-композитинг body.low-quality и скрывает сканлайны на слабых/тач-устройствах.
 */
function applyCanvasBufferSize() {
  const profile = getActiveRenderProfile();
  const isLow = profile.tier === 'low';
  const scale = state.renderScale || 1.0;
  const targetW = Math.max(240, Math.round(state.logicalWidth * scale));
  const targetH = Math.max(135, Math.round(LOGICAL_HEIGHT * scale));

  if (document.body) {
    document.body.classList.toggle('low-quality', isLow);
  }

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
    invalidateHudCache();
    needsPausedRedraw = true;
  }

  if (crtOverlay) {
    const hideCrt = state.cachedIsTouch || isLow;
    crtOverlay.style.display = hideCrt ? 'none' : '';
  }
}

/**
 * Сбрасывает таймеры кадра, фильтр dt и счётчики гистерезиса авто-скейлера при выходе из паузы/настроек или старте заезда
 */
function resetLoopTiming(now = performance.now()) {
  lastTimestamp = now;
  smoothedDt = 1 / 60;
  fpsSampleStart = now;
  fpsFrameCount = 0;
  state.lowFpsDuration = 0;
  state.highFpsDuration = 0;
}

/**
 * Автоматический микро-скейлер детализации эффектов по фактическому FPS во время активного заезда.
 * Отключается на пресете Ultra и при выключенном тумблере autoScaleEnabled в «Тестовых настройках».
 */
function updateFxQualityScaler(sampleSec, measuredFps) {
  if (state.gameState !== STATE.PLAYING || state.isPaused) return;
  if (getActiveRenderProfile().disableAutoScale) return;
  if (sampleSec <= 0 || sampleSec > 1.2 || document.hidden) return;

  const lowThreshold = SYNTHWAVE_CONFIG.autoScaleLowFps;
  const highThreshold = SYNTHWAVE_CONFIG.autoScaleHighFps;
  const holdSec = SYNTHWAVE_CONFIG.autoScaleHoldSec;
  const minQuality = SYNTHWAVE_CONFIG.autoScaleMinQuality;
  let profileDirty = false;

  if (measuredFps < lowThreshold) {
    state.lowFpsDuration += sampleSec;
    state.highFpsDuration = 0;

    if (state.lowFpsDuration >= holdSec) {
      if (state.fxQualityScale > minQuality) {
        state.fxQualityScale = Math.max(minQuality, Math.round((state.fxQualityScale - 0.16) * 100) / 100);
        profileDirty = true;
      }
      state.lowFpsDuration = holdSec * 0.45;
    }
  } else if (measuredFps >= highThreshold) {
    state.lowFpsDuration = Math.max(0, state.lowFpsDuration - sampleSec * 1.5);

    if (state.fxQualityScale < 1.0) {
      state.highFpsDuration += sampleSec;
      if (state.highFpsDuration >= holdSec * 1.8) {
        state.fxQualityScale = Math.min(1.0, Math.round((state.fxQualityScale + 0.10) * 100) / 100);
        state.highFpsDuration = 0;
        profileDirty = true;
      }
    } else {
      state.highFpsDuration = 0;
    }
  } else {
    state.lowFpsDuration = Math.max(0, state.lowFpsDuration - sampleSec * 0.6);
    state.highFpsDuration = Math.max(0, state.highFpsDuration - sampleSec * 0.6);
  }

  if (profileDirty) {
    const scaleChanged = syncRenderProfile();
    if (scaleChanged) {
      applyCanvasBufferSize();
    }
  }
}

function markTouchRectsDirty() {
  touchRectsDirty = true;
}

function refreshTouchButtonRects() {
  for (let i = 0; i < touchButtonMap.length; i++) {
    const item = touchButtonMap[i];
    item.rect = item.el ? item.el.getBoundingClientRect() : null;
  }
  touchRectsDirty = false;
}

/**
 * Гарантирует актуальные экранные координаты сенсорных педалей/руля,
 * пересчитывая их, если панель только что стала видимой и имела нулевую ширину.
 */
function ensureTouchButtonRects() {
  if (touchRectsDirty) {
    refreshTouchButtonRects();
    return;
  }
  for (let i = 0; i < touchButtonMap.length; i++) {
    const item = touchButtonMap[i];
    if (item.el && (!item.rect || item.rect.width <= 0)) {
      refreshTouchButtonRects();
      return;
    }
  }
}

/**
 * Объединяет состояние клавиатуры, мыши и мультитача в единый state.input.
 */
function syncCombinedInput() {
  const allowActiveInput = state.gameState === STATE.PLAYING && !state.isPaused;
  for (let i = 0; i < touchButtonMap.length; i++) {
    const item = touchButtonMap[i];
    const k = item.key;
    const btnActive = allowActiveInput && (pointerInput[k] || touchInput[k]);
    state.input[k] = allowActiveInput && (kbInput[k] || btnActive);
    if (item.el && item.pressed !== btnActive) {
      item.pressed = btnActive;
      item.el.classList.toggle('pressed', btnActive);
    }
  }
}

function clearInputs(includeKeyboard = true) {
  for (let i = 0; i < INPUT_DIRECTIONS.length; i++) {
    const k = INPUT_DIRECTIONS[i];
    if (includeKeyboard) {
      kbInput[k] = false;
    }
    pointerInput[k] = false;
    touchInput[k] = false;
    state.input[k] = false;
  }
  for (let i = 0; i < touchButtonMap.length; i++) {
    const item = touchButtonMap[i];
    if (item.pressed) {
      item.pressed = false;
      if (item.el) item.el.classList.remove('pressed');
    }
  }
}

function blurActiveElement() {
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
}

function setPillActive(btn, isActive) {
  btn.classList.toggle('active', isActive);
  btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
}

function setGroupActiveByData(buttons, datasetKey, expectedVal) {
  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i];
    setPillActive(btn, btn.dataset[datasetKey] === expectedVal);
  }
}

function bindClick(el, handler) {
  if (!el) return;
  el.addEventListener('click', (e) => {
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.blur();
    }
    handler(e);
  });
}

function bindPillGroup(buttons, datasetKey, onSelect) {
  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i];
    bindClick(btn, () => {
      const value = btn.dataset[datasetKey];
      if (value !== undefined) {
        onSelect(value, buttons, btn);
      }
    });
  }
}

/**
 * Перестройка трассы и потока машин/соперников с учётом лимита трафика текущего профиля
 */
function initWorldForCurrentMode(playerGridSlot = null) {
  if (state.gameMode === 'circuit') {
    buildCircuitTrack();
    resetCircuitRivals(playerGridSlot);
  } else {
    buildTrack();
    resetTraffic(getInitialTrafficCount());
  }
}

function syncSetupButtonsWithConfig() {
  setGroupActiveByData(pillGroups.trackMode, 'mode', state.gameMode);
  setGroupActiveByData(pillGroups.difficulty, 'diff', state.difficulty);
}

function isSettingsOpen() {
  return Boolean(settingsScreen && !settingsScreen.classList.contains('hidden'));
}

function syncSettingsUI() {
  const langVal = getLang();
  const qualityVal = state.settings.graphicsQuality || GAME_CONFIG.settings.graphicsQuality;
  const particlesVal = state.settings.particlesEnabled ? 'on' : 'off';
  const surfaceVal = state.settings.roadSurface === 'dry' ? 'dry' : 'wet';
  const soundVal = audio.muted ? 'off' : 'on';
  const fpsVal = state.settings.showFps ? 'on' : 'off';
  const autoScaleVal = state.settings.autoScaleEnabled !== false ? 'on' : 'off';

  setGroupActiveByData(pillGroups.lang, 'lang', langVal);
  setGroupActiveByData(pillGroups.quality, 'quality', qualityVal);
  setGroupActiveByData(pillGroups.particles, 'particles', particlesVal);
  setGroupActiveByData(pillGroups.light, 'light', state.settings.lightStyle);
  setGroupActiveByData(pillGroups.surface, 'surface', surfaceVal);
  setGroupActiveByData(pillGroups.sound, 'sound', soundVal);
  setGroupActiveByData(pillGroups.fps, 'fps', fpsVal);
  setGroupActiveByData(pillGroups.autoScale, 'autoscale', autoScaleVal);

  const isMuted = Boolean(audio.muted);
  const label = isMuted ? t('muteOff') : t('muteOn');
  if (desktopMuteBtn) {
    desktopMuteBtn.classList.toggle('is-muted', isMuted);
    if (desktopMuteLabel) desktopMuteLabel.textContent = label;
    else desktopMuteBtn.textContent = label;
  }
  if (mobileMuteBtn) {
    mobileMuteBtn.classList.toggle('is-muted', isMuted);
    if (mobileMuteLabel) mobileMuteLabel.textContent = label;
    else mobileMuteBtn.textContent = label;
  }
  invalidateHudCache();
  needsPausedRedraw = true;
}

function setDevSettingsOpen(isOpen) {
  if (!devSettingsToggle || !devSettingsContent) return;
  devSettingsToggle.classList.toggle('open', isOpen);
  devSettingsToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  devSettingsContent.classList.toggle('hidden', !isOpen);
}

function setSoundEnabled(enabled) {
  state.settings.soundEnabled = Boolean(enabled);
  const shouldMute = !state.settings.soundEnabled;

  if (audio.muted !== shouldMute) {
    audio.toggleMute();
  } else if (!shouldMute) {
    audio.init();
  }

  saveSettings();
  syncSettingsUI();
}

function openSettings() {
  if (state.gameState !== STATE.TITLE || !settingsScreen) return;
  blurActiveElement();
  syncSettingsUI();
  setDevSettingsOpen(false);
  audio.update(0, false, false, false);
  startScreen.classList.add('hidden');
  settingsScreen.classList.remove('hidden');
  needsPausedRedraw = true;
}

function closeSettings() {
  if (!settingsScreen) return;
  blurActiveElement();
  setDevSettingsOpen(false);
  settingsScreen.classList.add('hidden');
  if (state.gameState === STATE.TITLE) {
    startScreen.classList.remove('hidden');
  }
  resetLoopTiming();
}

function updateMobileTopBarState() {
  const inRace = state.gameState === STATE.PLAYING;
  if (mobileMenuBtn) {
    mobileMenuBtn.classList.toggle('invisible', !inRace);
  }
  if (mobilePauseBtn) {
    mobilePauseBtn.classList.toggle('invisible', !inRace);
    mobilePauseBtn.classList.toggle('is-paused', Boolean(state.isPaused));
    const pauseText = state.isPaused ? t('mobilePlayBtn') : t('mobilePauseBtn');
    if (mobilePauseLabel) mobilePauseLabel.textContent = pauseText;
    else mobilePauseBtn.textContent = pauseText;
  }
}

function updateStartSubtitle() {
  if (!startSubtitle) return;
  if (state.gameMode === 'circuit') {
    const activeRivalsCount = Math.min(
      GAME_CONFIG.circuit.rivalsCount || GAME_CONFIG.circuit.rivals.length,
      GAME_CONFIG.circuit.rivals.length
    );
    const lapsText = formatLapsCount(GAME_CONFIG.circuit.totalLaps);
    startSubtitle.textContent = t('subtitleCircuit', {
      laps: lapsText,
      rivals: activeRivalsCount
    });
  } else if (state.gameMode === 'oncoming') {
    startSubtitle.textContent = t('subtitleOncoming');
  } else {
    startSubtitle.textContent = t('subtitleOneway');
  }
}

/**
 * Пересчёт размеров игрового окна, физического бэкбуфера канваса и кэша координат тач-панели
 */
function resizeCanvas() {
  if (resizeRafId !== 0) {
    cancelAnimationFrame(resizeRafId);
    resizeRafId = 0;
  }

  state.cachedIsTouch = queryTouchDevice();

  const aspect = getActiveAspectRatio();
  const targetLogicalWidth = Math.round(LOGICAL_HEIGHT * aspect);
  if (state.aspectRatio !== aspect || state.logicalWidth !== targetLogicalWidth) {
    state.aspectRatio = aspect;
    state.logicalWidth = targetLogicalWidth;
    resetPlayerScreenAnchors();
  }

  applyCanvasBufferSize();

  const pad = 12;
  const vv = window.visualViewport;
  const viewportW = vv ? vv.width : window.innerWidth;
  const viewportH = vv ? vv.height : window.innerHeight;

  const topBarVisible = topBar && window.getComputedStyle(topBar).display !== 'none';
  const topBarReserve = topBarVisible ? (topBar.offsetHeight + 8) : 0;

  const controlsVisible =
    touchControls &&
    touchControls.classList.contains('active') &&
    window.getComputedStyle(touchControls).display !== 'none';
  const controlsReserve = controlsVisible ? (touchControls.offsetHeight + 10) : 0;

  const availW = Math.max(240, viewportW - pad);
  const availH = Math.max(135, viewportH - pad - topBarReserve - controlsReserve);

  let targetW = availW;
  let targetH = availW / aspect;

  if (targetH > availH) {
    targetH = availH;
    targetW = availH * aspect;
  }

  const finalW = Math.floor(targetW);
  const finalH = Math.floor(targetH);

  state.viewportCssW = finalW;
  state.viewportCssH = finalH;

  wrapper.style.width = `${finalW}px`;
  wrapper.style.height = `${finalH}px`;

  if (topBarVisible) {
    topBar.style.width = `${finalW}px`;
  }

  if (controlsVisible) {
    const deckW = Math.min(availW, Math.max(finalW, 520));
    touchControls.style.width = `${Math.floor(deckW)}px`;
  }

  refreshTouchButtonRects();
  invalidateHudCache();
  needsPausedRedraw = true;
}

function scheduleResize() {
  touchRectsDirty = true;
  if (resizeRafId !== 0) return;
  resizeRafId = requestAnimationFrame(() => {
    resizeRafId = 0;
    resizeCanvas();
  });
}

function pauseGame() {
  if (state.gameState !== STATE.PLAYING || state.isPaused) return;
  blurActiveElement();
  state.isPaused = true;
  needsPausedRedraw = true;
  clearInputs(false);
  audio.update(0, false, false, false);
  updateMobileTopBarState();
  if (pauseScreen) pauseScreen.classList.remove('hidden');
}

function resumeGame() {
  if (state.gameState !== STATE.PLAYING || !state.isPaused) return;
  blurActiveElement();
  audio.init();
  state.isPaused = false;
  needsPausedRedraw = false;
  syncCombinedInput();
  resetLoopTiming();
  updateMobileTopBarState();
  if (pauseScreen) pauseScreen.classList.add('hidden');
}

/**
 * Старт нового заезда: сохраняет уже откалиброванный fxQualityScale между рестартами,
 * исключая просадки FPS в первые секунды гонки на слабых девайсах.
 */
function startGame() {
  blurActiveElement();
  audio.init();
  clearInputs(false);
  loadSavedRecords();
  resetRunState();
  syncRenderProfile();
  applyCanvasBufferSize();
  invalidateHudCache();

  state.gameState = STATE.PLAYING;
  needsPausedRedraw = false;
  syncCombinedInput();
  if (startScreen) startScreen.classList.add('hidden');
  if (settingsScreen) settingsScreen.classList.add('hidden');
  if (pauseScreen) pauseScreen.classList.add('hidden');
  if (gameoverScreen) gameoverScreen.classList.add('hidden');

  if (state.gameMode === 'circuit') {
    const activeRivalsCount = Math.min(
      GAME_CONFIG.circuit.rivalsCount || GAME_CONFIG.circuit.rivals.length,
      GAME_CONFIG.circuit.rivals.length
    );
    const playerGridSlot = Math.floor(Math.random() * (activeRivalsCount + 1));
    initWorldForCurrentMode(playerGridSlot);

    const { gridCol, backFromStartLine } = getCircuitGridSlotPose(playerGridSlot);
    state.playerX = gridCol;
    state.position = MathUtil.wrap(
      -backFromStartLine - (PLAYER_Z + PLAYER_CENTER_OFFSET_Z),
      state.trackLength
    );
    state.playerProgressZ = -backFromStartLine;
    state.playerRank = playerGridSlot + 1;
    state.raceCountdownTimer = GAME_CONFIG.circuit.countdownSec;
    state.lastCountdownDigit = 0;
  } else {
    if (!state.segments.length) {
      buildTrack();
    }
    state.position = 0;
    resetTraffic(getInitialTrafficCount());
  }

  if (touchControls) {
    touchControls.classList.toggle('active', state.cachedIsTouch);
  }
  updateMobileTopBarState();
  resizeCanvas();

  if (state.gameMode === 'circuit') {
    const lapsUpper = formatLapsCount(state.circuitTotalLaps).toUpperCase();
    showBanner(t('bannerStartCircuit', { seed: state.circuitSeedId, laps: lapsUpper }), '#39ff14', 1.6);
  } else {
    const modeLabel = state.gameMode === 'oncoming' ? t('modeTagOncoming') : t('modeTagOneway');
    showBanner(t('bannerStartHighway', { mode: modeLabel }), '#00f0ff', 1.8);
  }

  resetLoopTiming();
}

function triggerGameOver(reasonTitle = null) {
  const finalReason = reasonTitle || t('goTimeUp');
  state.stoppedPlayerZ = getPlayerWorldZ();
  state.stoppedPlayerX = state.playerX;
  state.stoppedPlayerYaw = MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
  state.playerCarPassedByCamera = false;
  state.speed = 0;
  state.playerVX = 0;
  state.steerVisual = 0;

  state.isPaused = false;
  state.isSlipstreaming = false;
  clearInputs(false);
  state.gameState = STATE.GAMEOVER;
  invalidateHudCache();
  if (pauseScreen) pauseScreen.classList.add('hidden');
  if (touchControls) touchControls.classList.remove('active');
  updateMobileTopBarState();
  resizeCanvas();
  audio.update(0, false, false, false);

  const diffText = state.difficulty === 'hardcore' ? t('diffTagHardcore') : t('diffTagArcade');
  const kmhUnit = t('unitKmhLower');
  const newRecordTag = gameoverEls.newRecordTag;

  if (state.gameMode === 'circuit') {
    loadSavedRecords();
    const roundedLapAvgKmh = state.bestLapAvgKmh !== null
      ? Math.round(state.bestLapAvgKmh * 10) / 10
      : null;
    let isNewLapRecord = false;
    if (
      roundedLapAvgKmh !== null &&
      roundedLapAvgKmh > 0 &&
      (state.bestLapRecordKmh === null || roundedLapAvgKmh > state.bestLapRecordKmh)
    ) {
      state.bestLapRecordKmh = roundedLapAvgKmh;
      isNewLapRecord = true;
      try {
        localStorage.setItem(getBestLapStorageKey(), state.bestLapRecordKmh.toFixed(1));
      } catch (e) {}
    }

    const totalRacers = state.rivals.length + 1;
    gameoverEls.modeTag.textContent = t('modeTagCircuit', { seed: state.circuitSeedId, diff: diffText });
    gameoverEls.title.textContent = finalReason;

    gameoverEls.label1.textContent = t('statFinalPos');
    gameoverEls.finalScore.textContent = t('statRankOf', { rank: state.playerRank, total: totalRacers });

    gameoverEls.label2.textContent = t('statRaceTime');
    gameoverEls.bestScore.textContent = formatRaceTime(state.raceElapsedTime);

    gameoverEls.label3.textContent = t('statBestLap');
    gameoverEls.finalDistance.textContent = state.bestLapTime !== null
      ? `${formatRaceTime(state.bestLapTime)} (${Math.round(state.bestLapAvgKmh || 0)} ${kmhUnit})`
      : '--:--.--';

    gameoverEls.label4.textContent = state.bestLapRecordKmh !== null ? t('statLapRecordMax') : t('statMaxSpeed');
    gameoverEls.finalExtra.textContent = state.bestLapRecordKmh !== null
      ? `${Math.round(state.bestLapRecordKmh)} / ${state.maxKmhReached} ${kmhUnit}`
      : `${state.maxKmhReached} ${kmhUnit}`;

    if (isNewLapRecord && state.playerRank === 1) {
      newRecordTag.textContent = t('recWinAndLap');
      newRecordTag.classList.remove('hidden');
    } else if (isNewLapRecord) {
      newRecordTag.textContent = t('recNewLap');
      newRecordTag.classList.remove('hidden');
    } else if (state.playerRank === 1) {
      newRecordTag.textContent = t('recWin');
      newRecordTag.classList.remove('hidden');
    } else if (state.playerRank <= 3) {
      newRecordTag.textContent = t('recPodium');
      newRecordTag.classList.remove('hidden');
    } else {
      newRecordTag.classList.add('hidden');
    }
  } else {
    loadSavedRecords();
    const finalScoreInt = Math.floor(state.score);
    let isNewRecord = false;
    if (finalScoreInt > state.bestScore) {
      state.bestScore = finalScoreInt;
      isNewRecord = true;
      try {
        localStorage.setItem(getBestScoreStorageKey(), String(state.bestScore));
      } catch (e) {}
    }

    const modeText = state.gameMode === 'oncoming' ? t('modeTagOncoming') : t('modeTagOneway');
    const numLocale = getNumberLocale();
    gameoverEls.modeTag.textContent = `${modeText} • ${diffText}`;
    gameoverEls.title.textContent = finalReason;

    gameoverEls.label1.textContent = t('statFinalScore');
    gameoverEls.finalScore.textContent = finalScoreInt.toLocaleString(numLocale);

    gameoverEls.label2.textContent = t('statBestRecord');
    gameoverEls.bestScore.textContent = state.bestScore.toLocaleString(numLocale);

    gameoverEls.label3.textContent = t('statDistance');
    gameoverEls.finalDistance.textContent = `${(state.distanceMeters / 1000).toFixed(2)} ${t('unitKmLower')}`;

    gameoverEls.label4.textContent = t('statExtra');
    gameoverEls.finalExtra.textContent = `${state.checkpointsPassed} / ${state.maxKmhReached} ${kmhUnit}`;

    if (isNewRecord && finalScoreInt > 0) {
      newRecordTag.textContent = t('recNewHighScore');
      newRecordTag.classList.remove('hidden');
    } else {
      newRecordTag.classList.add('hidden');
    }
  }

  gameoverScreen.classList.remove('hidden');
  resetLoopTiming();
}

function returnToMenu() {
  blurActiveElement();
  clearInputs(false);
  resetRunState();
  syncRenderProfile();
  applyCanvasBufferSize();
  invalidateHudCache();

  state.gameState = STATE.TITLE;
  needsPausedRedraw = false;
  if (touchControls) touchControls.classList.remove('active');
  updateMobileTopBarState();
  audio.update(0, false, false, false);

  if (pauseScreen) pauseScreen.classList.add('hidden');
  if (settingsScreen) settingsScreen.classList.add('hidden');
  gameoverScreen.classList.add('hidden');
  startScreen.classList.remove('hidden');

  initWorldForCurrentMode();
  updateStartSubtitle();
  resizeCanvas();
  resetLoopTiming();
}

function handleToggleMute() {
  setSoundEnabled(audio.muted);
}

// Подключаем обработчик завершения игры для physics.js
state.onGameOver = triggerGameOver;

window.addEventListener('resize', scheduleResize, { passive: true });
window.addEventListener('orientationchange', scheduleResize, { passive: true });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', scheduleResize, { passive: true });
  window.visualViewport.addEventListener('scroll', markTouchRectsDirty, { passive: true });
}

// Переключатели режима трассы, сложности и графических/звуковых настроек
bindPillGroup(pillGroups.trackMode, 'mode', (nextMode, buttons, activeBtn) => {
  if (nextMode === state.gameMode) return;
  for (let i = 0; i < buttons.length; i++) {
    setPillActive(buttons[i], buttons[i] === activeBtn);
  }
  state.gameMode = nextMode;
  loadSavedRecords();
  state.position = 0;
  clearSkidMarks();
  initWorldForCurrentMode();
  updateStartSubtitle();
  resetLoopTiming();
});

bindPillGroup(pillGroups.difficulty, 'diff', (nextDiff, buttons, activeBtn) => {
  if (nextDiff === state.difficulty) return;
  for (let i = 0; i < buttons.length; i++) {
    setPillActive(buttons[i], buttons[i] === activeBtn);
  }
  state.difficulty = nextDiff;
  loadSavedRecords();
  if (state.gameMode === 'circuit') {
    applySharpTurnGuardrails(GAME_CONFIG.circuit.guardrailCurveThreshold);
  }
});

bindPillGroup(pillGroups.lang, 'lang', (val) => {
  const nextLang = val === 'en' ? 'en' : 'ru';
  if (nextLang === state.settings.language) return;
  state.settings.language = nextLang;
  saveSettings();
  applyDomTranslations();
  syncSettingsUI();
  updateStartSubtitle();
  updateMobileTopBarState();
  resizeCanvas();
});

bindPillGroup(pillGroups.quality, 'quality', (val) => {
  const nextQuality =
    val === 'low' || val === 'medium' || val === 'high' || val === 'ultra' ? val : 'high';
  if (nextQuality === state.settings.graphicsQuality) return;
  state.settings.graphicsQuality = nextQuality;
  // Синхронизируем сопутствующие переключатели (отражения, мягкий свет, частицы) с выбранным пресетом
  applyQualityPresetDefaults(nextQuality);
  resetFxQualityScaler();
  applyCanvasBufferSize();
  if (state.gameState === STATE.TITLE && state.gameMode !== 'circuit') {
    resetTraffic(getInitialTrafficCount());
  }
  saveSettings();
  syncSettingsUI();
  resetLoopTiming();
});

bindPillGroup(pillGroups.particles, 'particles', (val) => {
  state.settings.particlesEnabled = val === 'on';
  if (!state.settings.particlesEnabled) {
    clearParticles();
  }
  saveSettings();
  syncSettingsUI();
});

bindPillGroup(pillGroups.light, 'light', (val) => {
  state.settings.lightStyle = val === 'soft' ? 'soft' : 'hard';
  resetFxQualityScaler();
  applyCanvasBufferSize();
  saveSettings();
  syncSettingsUI();
});

bindPillGroup(pillGroups.surface, 'surface', (val) => {
  state.settings.roadSurface = val === 'dry' ? 'dry' : 'wet';
  resetFxQualityScaler();
  applyCanvasBufferSize();
  saveSettings();
  syncSettingsUI();
});

bindPillGroup(pillGroups.sound, 'sound', (val) => {
  setSoundEnabled(val === 'on');
});

bindPillGroup(pillGroups.fps, 'fps', (val) => {
  state.settings.showFps = val === 'on';
  saveSettings();
  syncSettingsUI();
});

bindPillGroup(pillGroups.autoScale, 'autoscale', (val) => {
  const enabled = val === 'on';
  if (enabled === state.settings.autoScaleEnabled) return;
  state.settings.autoScaleEnabled = enabled;
  resetFxQualityScaler();
  applyCanvasBufferSize();
  saveSettings();
  syncSettingsUI();
  resetLoopTiming();
});

// Основные кнопки навигации по экранам
bindClick(document.getElementById('start-btn'), startGame);
bindClick(document.getElementById('settings-btn'), openSettings);
bindClick(document.getElementById('settings-back-btn'), closeSettings);
bindClick(document.getElementById('restart-btn'), startGame);
bindClick(document.getElementById('menu-btn'), returnToMenu);
bindClick(document.getElementById('resume-btn'), resumeGame);
bindClick(document.getElementById('pause-menu-btn'), returnToMenu);
bindClick(mobileMenuBtn, returnToMenu);
bindClick(mobilePauseBtn, () => {
  if (state.isPaused) resumeGame();
  else pauseGame();
});
bindClick(devSettingsToggle, () => {
  const currentlyOpen = devSettingsToggle.classList.contains('open');
  setDevSettingsOpen(!currentlyOpen);
});
bindClick(desktopMuteBtn, handleToggleMute);
bindClick(mobileMuteBtn, handleToggleMute);

// Клавиатура
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;

  const code = e.code;
  const dirKey = DIR_KEYS[code];
  if (dirKey) {
    e.preventDefault();
    if (!kbInput[dirKey]) {
      kbInput[dirKey] = true;
      syncCombinedInput();
    }
    return;
  }

  if (code === 'KeyM') {
    if (!e.repeat) handleToggleMute();
  } else if (code === 'KeyP') {
    if (state.gameState === STATE.PLAYING) {
      e.preventDefault();
      if (!e.repeat) {
        if (state.isPaused) resumeGame();
        else pauseGame();
      }
    }
  } else if (code === 'Enter' || code === 'Space') {
    if (isSettingsOpen()) {
      e.preventDefault();
      if (!e.repeat) closeSettings();
    } else if (state.gameState === STATE.PLAYING && state.isPaused) {
      e.preventDefault();
      if (!e.repeat) resumeGame();
    } else if (state.gameState === STATE.TITLE || state.gameState === STATE.GAMEOVER) {
      e.preventDefault();
      if (!e.repeat) startGame();
    }
  } else if (code === 'Escape') {
    if (isSettingsOpen()) {
      e.preventDefault();
      if (!e.repeat) closeSettings();
    } else if (state.gameState === STATE.PLAYING) {
      e.preventDefault();
      if (!e.repeat) {
        if (state.isPaused) resumeGame();
        else pauseGame();
      }
    } else if (state.gameState === STATE.GAMEOVER) {
      e.preventDefault();
      if (!e.repeat) returnToMenu();
    }
  }
});

window.addEventListener('keyup', (e) => {
  const dirKey = DIR_KEYS[e.code];
  if (dirKey && kbInput[dirKey]) {
    kbInput[dirKey] = false;
    syncCombinedInput();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInputs(true);
    pauseGame();
    if (typeof audio.suspendImmediate === 'function') {
      audio.suspendImmediate();
    }
  } else {
    resetLoopTiming();
  }
});

window.addEventListener('blur', () => {
  clearInputs(true);
  pauseGame();
});

function updateTouchesFromList(touchList) {
  if (state.isPaused || state.gameState !== STATE.PLAYING) {
    clearInputs(false);
    return;
  }

  ensureTouchButtonRects();

  touchInput.up = false;
  touchInput.down = false;
  touchInput.left = false;
  touchInput.right = false;

  const hitSlopPx = 5;

  for (let i = 0; i < touchList.length; i++) {
    const touch = touchList[i];
    const tx = touch.clientX;
    const ty = touch.clientY;

    let bestKey = null;
    let bestDistSq = Infinity;

    for (let b = 0; b < touchButtonMap.length; b++) {
      const rect = touchButtonMap[b].rect;
      if (!rect || rect.width <= 0) continue;
      if (
        tx >= rect.left - hitSlopPx &&
        tx <= rect.right + hitSlopPx &&
        ty >= rect.top - hitSlopPx &&
        ty <= rect.bottom + hitSlopPx
      ) {
        const cx = (rect.left + rect.right) * 0.5;
        const cy = (rect.top + rect.bottom) * 0.5;
        const distSq = (tx - cx) * (tx - cx) + (ty - cy) * (ty - cy);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestKey = touchButtonMap[b].key;
        }
      }
    }

    if (bestKey) {
      touchInput[bestKey] = true;
    }
  }

  syncCombinedInput();
}

if (touchControls) {
  touchControls.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (state.isPaused || state.gameState !== STATE.PLAYING) {
      clearInputs(false);
      return;
    }
    audio.init();
    ensureTouchButtonRects();
    updateTouchesFromList(e.touches);
  }, { passive: false });

  touchControls.addEventListener('touchmove', (e) => {
    e.preventDefault();
    updateTouchesFromList(e.touches);
  }, { passive: false });

  touchControls.addEventListener('touchend', (e) => {
    e.preventDefault();
    updateTouchesFromList(e.touches);
  }, { passive: false });

  touchControls.addEventListener('touchcancel', (e) => {
    e.preventDefault();
    updateTouchesFromList(e.touches);
  }, { passive: false });
}

for (let i = 0; i < touchButtonMap.length; i++) {
  const item = touchButtonMap[i];
  const el = item.el;
  if (!el) continue;

  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (state.isPaused || state.gameState !== STATE.PLAYING) return;
    audio.init();
    pointerInput[item.key] = true;
    syncCombinedInput();
  });

  const releaseMouse = () => {
    if (!pointerInput[item.key]) return;
    pointerInput[item.key] = false;
    syncCombinedInput();
  };
  el.addEventListener('mouseup', releaseMouse);
  el.addEventListener('mouseleave', releaseMouse);
}

window.addEventListener('mouseup', () => {
  let changed = false;
  for (let i = 0; i < INPUT_DIRECTIONS.length; i++) {
    const k = INPUT_DIRECTIONS[i];
    if (pointerInput[k]) {
      pointerInput[k] = false;
      changed = true;
    }
  }
  if (changed) syncCombinedInput();
});

/**
 * Главный игровой цикл с подавлением джиттера rAF, заморозкой 3D-рендера на паузе/в настройках
 * и троттлингом фонового демо до 30 FPS на слабых и мобильных устройствах.
 */
function gameLoop(now) {
  // На паузе или при открытом экране настроек не крутим холостую перерисовку 3D-сцены
  if ((state.gameState === STATE.PLAYING && state.isPaused) || isSettingsOpen()) {
    lastTimestamp = now;
    audio.update(0, false, false, false);
    if (needsPausedRedraw) {
      renderFrame(ctx);
      needsPausedRedraw = false;
    }
    requestAnimationFrame(gameLoop);
    return;
  }

  // На мобильных и на пресете Low ограничиваем фоновый демо-пролёт под меню и Game Over до ~30 FPS
  // (если разработчик включил showFps для замеров, лимит отключается)
  if (
    state.gameState !== STATE.PLAYING &&
    !state.settings.showFps &&
    (state.cachedIsTouch || getActiveRenderProfile().tier === 'low') &&
    now - lastTimestamp < DEMO_THROTTLE_INTERVAL_MS
  ) {
    requestAnimationFrame(gameLoop);
    return;
  }

  const maxDelta = GAME_CONFIG.screen.maxFrameDeltaSec;
  const rawDt = (now - lastTimestamp) * 0.001;
  lastTimestamp = now;

  const clampedDt = Math.min(maxDelta, Math.max(0.001, rawDt));
  if (Math.abs(clampedDt - smoothedDt) < smoothedDt * 0.40) {
    smoothedDt += (clampedDt - smoothedDt) * 0.25;
  } else {
    smoothedDt = clampedDt;
  }
  const dt = smoothedDt;

  fpsFrameCount++;
  const fpsElapsed = now - fpsSampleStart;
  if (fpsElapsed >= 250) {
    const measuredFps = Math.round((fpsFrameCount * 1000) / fpsElapsed);
    state.fpsValue = measuredFps;
    updateFxQualityScaler(fpsElapsed * 0.001, measuredFps);
    fpsFrameCount = 0;
    fpsSampleStart = now;
  }

  updateSimulation(dt);
  renderFrame(ctx);

  requestAnimationFrame(gameLoop);
}

// Инициализация при запуске
audio.muted = !state.settings.soundEnabled;
syncRenderProfile();
applyDomTranslations();
syncSetupButtonsWithConfig();
syncSettingsUI();
initWorldForCurrentMode();
updateStartSubtitle();
updateMobileTopBarState();
resizeCanvas();
resetLoopTiming();
requestAnimationFrame(gameLoop);