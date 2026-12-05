import {
  GAME_CONFIG,
  STATE,
  LOGICAL_HEIGHT,
  SEGMENT_LENGTH,
  PLAYER_Z,
  PLAYER_CENTER_OFFSET_Z,
  SYNTHWAVE_CONFIG
} from './config.js';
import { MathUtil, initCanvasPolyfills, formatRaceTime } from './utils.js';
import { audio } from './audio.js';
import {
  state,
  queryTouchDevice,
  getActiveAspectRatio,
  applyQualityPresetDefaults,
  syncRenderProfile,
  initStars,
  getBestScoreStorageKey,
  getBestLapStorageKey,
  loadSavedRecords,
  loadSettings,
  saveSettings,
  resetFxQualityScaler,
  showBanner,
  resetPlayerScreenAnchors,
  resetRunState
} from './state.js';
import { t, getNumberLocale, formatLapsCount, applyDomTranslations } from './i18n.js';
import { buildTrack, buildCircuitTrack, applySharpTurnGuardrails } from './track.js';
import { resetTraffic, getCircuitGridSlotPose, resetCircuitRivals } from './traffic.js';
import { updateSimulation, computeCircuitRank } from './physics.js';
import { invalidateHudCache } from './hud.js';
import { renderFrame } from './renderer.js';

// Соответствие клавиш клавиатуры (по физическому e.code, независимо от раскладки RU/EN)
const KEY_TO_INPUT = Object.freeze({
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right'
});

// Нормализация имён настроек и значений кнопок на экране параметров
const SETTING_KEY_ALIASES = Object.freeze({
  language: 'language',
  lang: 'language',
  graphicsQuality: 'graphicsQuality',
  quality: 'graphicsQuality',
  particlesEnabled: 'particlesEnabled',
  particles: 'particlesEnabled',
  lightStyle: 'lightStyle',
  light: 'lightStyle',
  roadSurface: 'roadSurface',
  surface: 'roadSurface',
  soundEnabled: 'soundEnabled',
  sound: 'soundEnabled',
  showFps: 'showFps',
  fps: 'showFps',
  autoScaleEnabled: 'autoScaleEnabled',
  autoScale: 'autoScaleEnabled',
  autoscale: 'autoScaleEnabled'
});

const I18N_VALUE_MAP = Object.freeze({
  optLow: 'low',
  optMed: 'medium',
  optHigh: 'high',
  optUltra: 'ultra',
  optOff: false,
  optOn: true,
  optHard: 'hard',
  optSoft: 'soft',
  optDry: 'dry',
  optWet: 'wet'
});

const BOOLEAN_SETTINGS = new Set([
  'particlesEnabled',
  'soundEnabled',
  'showFps',
  'autoScaleEnabled'
]);

const SETTING_ROWS_SPEC = Object.freeze([
  Object.freeze(['settingLanguage', 'language', ['ru', 'en']]),
  Object.freeze(['settingQuality', 'graphicsQuality', ['low', 'medium', 'high', 'ultra']]),
  Object.freeze(['settingParticles', 'particlesEnabled', [false, true]]),
  Object.freeze(['settingLight', 'lightStyle', ['hard', 'soft']]),
  Object.freeze(['settingSurface', 'roadSurface', ['dry', 'wet']]),
  Object.freeze(['settingSound', 'soundEnabled', [false, true]]),
  Object.freeze(['settingFps', 'showFps', [false, true]]),
  Object.freeze(['settingAutoScale', 'autoScaleEnabled', [false, true]])
]);

const nativeHiddenNodes = new WeakSet();
const activeTouchPointers = new Map();
const keyboardHeldCodes = new Set();
const settingBindings = [];

let canvas = null;
let ctx = null;
let startScreenEl = null;
let settingsScreenEl = null;
let pauseScreenEl = null;
let gameOverScreenEl = null;
let modeSubtitleEl = null;
let desktopMuteBtnEl = null;
let mobileMenuBtnEl = null;
let mobilePauseBtnEl = null;
let devToggleBtnEl = null;
let devSettingsPanelEl = null;
let touchControlsEl = null;

let gameOverTitleEl = null;
let gameOverModeTagEl = null;
let newRecordBannerEl = null;
let statCards = [];

let modeButtons = [];
let difficultyButtons = [];
let touchPedalEntries = [];

let isSettingsOpen = false;
let settingsReturnTarget = 'start';
let lastGameOverReason = '';
let lastGameOverRecordKey = '';

let lastFrameTimeMs = 0;
let fpsWindowElapsedSec = 0;
let fpsWindowFrames = 0;

function byI18nButton(i18nKey) {
  const el = document.querySelector(`[data-i18n="${i18nKey}"]`);
  return el ? (el.closest('button') || el) : null;
}

function findScreenByI18n(i18nKey) {
  const el = document.querySelector(`[data-i18n="${i18nKey}"]`);
  return el ? el.closest('.overlay, section, [id$="-screen"]') : null;
}

function setHidden(el, hidden) {
  if (!el) return;
  const flag = Boolean(hidden);
  if (el.hasAttribute('hidden') && !el.classList.contains('hidden')) {
    nativeHiddenNodes.add(el);
  }
  el.classList.toggle('hidden', flag);
  if (nativeHiddenNodes.has(el)) {
    el.hidden = flag;
  } else if (!flag && el.hasAttribute('hidden')) {
    el.removeAttribute('hidden');
  }
}

function setButtonActive(btn, active) {
  if (!btn) return;
  btn.classList.toggle('active', Boolean(active));
  btn.setAttribute('aria-pressed', active ? 'true' : 'false');
}

function parseSettingValue(settingKey, rawVal, btn) {
  if (BOOLEAN_SETTINGS.has(settingKey)) {
    if (typeof rawVal === 'boolean') return rawVal;
    if (typeof rawVal === 'string') {
      const low = rawVal.trim().toLowerCase();
      if (low === 'true' || low === 'on' || low === '1') return true;
      if (low === 'false' || low === 'off' || low === '0') return false;
    }
    const i18nKey = btn && btn.dataset ? btn.dataset.i18n : '';
    if (i18nKey in I18N_VALUE_MAP) return I18N_VALUE_MAP[i18nKey];
    return Boolean(rawVal);
  }

  if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
    const str = String(rawVal).trim().toLowerCase();
    return str === 'med' ? 'medium' : str;
  }
  const i18nKey = btn && btn.dataset ? btn.dataset.i18n : '';
  if (i18nKey in I18N_VALUE_MAP) return I18N_VALUE_MAP[i18nKey];
  const txt = btn ? btn.textContent.trim().toLowerCase() : '';
  if (txt === 'ru' || txt === 'en') return txt;
  return txt;
}

/**
 * Собирает единый реестр кнопок настроек по data-атрибутам и строкам локализации.
 */
function collectSettingBindings() {
  settingBindings.length = 0;
  const boundButtons = new WeakSet();

  const explicitBtns = settingsScreenEl
    ? settingsScreenEl.querySelectorAll('button[data-setting], [data-setting] button')
    : [];
  for (let i = 0; i < explicitBtns.length; i++) {
    const btn = explicitBtns[i];
    const host = btn.dataset.setting ? btn : btn.closest('[data-setting]');
    const rawKey = host ? host.dataset.setting : '';
    const key = SETTING_KEY_ALIASES[rawKey];
    if (!key) continue;
    const value = parseSettingValue(key, btn.dataset.value, btn);
    settingBindings.push({ btn, key, value });
    boundButtons.add(btn);
  }

  for (let r = 0; r < SETTING_ROWS_SPEC.length; r++) {
    const [labelI18n, key, fallbackVals] = SETTING_ROWS_SPEC[r];
    const labelEl = document.querySelector(`[data-i18n="${labelI18n}"]`);
    const rowEl = labelEl ? labelEl.parentElement : null;
    if (!rowEl) continue;

    const btns = rowEl.querySelectorAll('button');
    for (let b = 0; b < btns.length; b++) {
      const btn = btns[b];
      if (boundButtons.has(btn)) continue;
      const raw = btn.dataset.value !== undefined ? btn.dataset.value : fallbackVals[b];
      const value = parseSettingValue(key, raw, btn);
      settingBindings.push({ btn, key, value });
      boundButtons.add(btn);
    }
  }
}

/**
 * Находит 4 карточки статистики на экране завершения заезда через их базовые ключи локализации.
 */
function collectGameOverStatCards() {
  const labelKeys = ['statFinalScore', 'statBestRecord', 'statDistance', 'statExtra'];
  const fallbackValueIds = ['final-score', 'best-score', 'final-distance', 'final-extra'];
  statCards = labelKeys.map((key, idx) => {
    const labelEl = document.querySelector(`[data-i18n="${key}"]`);
    let valueEl = document.getElementById(fallbackValueIds[idx]);
    if (!valueEl && labelEl) {
      valueEl = labelEl.nextElementSibling || labelEl.previousElementSibling;
    }
    return { labelEl, valueEl };
  });
}

/**
 * Пересчитывает логические и физические размеры холста с учётом ориентации экрана и renderScale.
 */
function resizeCanvas() {
  if (!canvas) return;
  state.cachedIsTouch = state.cachedIsTouch || queryTouchDevice();

  const nextAspect = getActiveAspectRatio();
  state.aspectRatio = nextAspect;
  state.logicalWidth = Math.round(LOGICAL_HEIGHT * nextAspect);
  resetPlayerScreenAnchors();

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(240, Math.round(rect.width || state.logicalWidth));
  const cssH = Math.max(135, Math.round(rect.height || LOGICAL_HEIGHT));
  state.viewportCssW = cssW;
  state.viewportCssH = cssH;

  const rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const maxDpr = state.cachedIsTouch ? 1.75 : 2.0;
  const effDpr = Math.min(rawDpr, maxDpr);
  const maxPhysH = state.activeQualityTier === 'ultra' ? 1440 : (state.cachedIsTouch ? 900 : 1152);
  const rawScale = effDpr * (state.renderScale || 1.0);
  const capMult = Math.min(1, maxPhysH / Math.max(1, cssH * rawScale));

  const physW = Math.max(320, Math.round(cssW * rawScale * capMult));
  const physH = Math.max(180, Math.round(cssH * rawScale * capMult));

  if (canvas.width !== physW || canvas.height !== physH) {
    canvas.width = physW;
    canvas.height = physH;
  }

  invalidateHudCache();
  syncOverlaysUI();
}

function syncAudioUI() {
  const isMuted = audio.muted;
  if (desktopMuteBtnEl) {
    desktopMuteBtnEl.textContent = t(isMuted ? 'muteOff' : 'muteOn');
    desktopMuteBtnEl.classList.toggle('muted', isMuted);
    desktopMuteBtnEl.setAttribute('aria-pressed', isMuted ? 'true' : 'false');
  }
  syncSettingsUI();
}

function updateModeSubtitle() {
  if (!modeSubtitleEl) return;
  if (state.gameMode === 'circuit') {
    modeSubtitleEl.textContent = t('subtitleCircuit', {
      laps: formatLapsCount(GAME_CONFIG.circuit.totalLaps),
      rivals: GAME_CONFIG.circuit.rivalsCount
    });
  } else if (state.gameMode === 'oncoming') {
    modeSubtitleEl.textContent = t('subtitleOncoming');
  } else {
    modeSubtitleEl.textContent = t('subtitleOneway');
  }
}

function syncStartSelectorsUI() {
  for (let i = 0; i < modeButtons.length; i++) {
    const item = modeButtons[i];
    setButtonActive(item.btn, item.mode === state.gameMode);
  }
  for (let i = 0; i < difficultyButtons.length; i++) {
    const item = difficultyButtons[i];
    setButtonActive(item.btn, item.difficulty === state.difficulty);
  }
  updateModeSubtitle();
}

function syncSettingsUI() {
  for (let i = 0; i < settingBindings.length; i++) {
    const { btn, key, value } = settingBindings[i];
    const current = key === 'soundEnabled' ? !audio.muted : state.settings[key];
    setButtonActive(btn, current === value);
  }
}

function syncPauseUI() {
  if (mobilePauseBtnEl) {
    mobilePauseBtnEl.textContent = t(state.isPaused ? 'mobilePlayBtn' : 'mobilePauseBtn');
    mobilePauseBtnEl.setAttribute('aria-pressed', state.isPaused ? 'true' : 'false');
  }
}

function syncOverlaysUI() {
  const isTitle = state.gameState === STATE.TITLE;
  const isPlaying = state.gameState === STATE.PLAYING;
  const isGameOver = state.gameState === STATE.GAMEOVER;

  setHidden(startScreenEl, !isTitle || isSettingsOpen);
  setHidden(settingsScreenEl, !isSettingsOpen);
  setHidden(pauseScreenEl, !(isPlaying && state.isPaused && !isSettingsOpen));
  setHidden(gameOverScreenEl, !isGameOver || isSettingsOpen);

  const showTouchPedals = state.cachedIsTouch && isPlaying && !state.isPaused && !isSettingsOpen;
  setHidden(touchControlsEl, !showTouchPedals);

  const showMobileMenu = state.cachedIsTouch && !isSettingsOpen && (isPlaying || isGameOver);
  const showMobilePause = state.cachedIsTouch && !isSettingsOpen && isPlaying;
  setHidden(mobileMenuBtnEl, !showMobileMenu);
  setHidden(mobilePauseBtnEl, !showMobilePause);
  syncPauseUI();
}

function populateGameOverTexts() {
  if (state.gameState !== STATE.GAMEOVER) return;

  if (gameOverTitleEl && lastGameOverReason) {
    gameOverTitleEl.textContent = lastGameOverReason;
  }

  const diffLabel = t(state.difficulty === 'hardcore' ? 'diffTagHardcore' : 'diffTagArcade');
  if (gameOverModeTagEl) {
    if (state.gameMode === 'circuit') {
      gameOverModeTagEl.textContent = t('modeTagCircuit', {
        seed: state.circuitSeedId,
        diff: diffLabel
      });
    } else {
      const modeName = t(state.gameMode === 'oncoming' ? 'modeTagOncoming' : 'modeTagOneway');
      gameOverModeTagEl.textContent = `${modeName} • ${diffLabel}`;
    }
  }

  const setCard = (idx, labelKey, valText) => {
    const card = statCards[idx];
    if (!card) return;
    if (card.labelEl) card.labelEl.textContent = t(labelKey);
    if (card.valueEl) card.valueEl.textContent = valText;
  };

  if (state.gameMode === 'circuit') {
    setCard(0, 'statFinalPos', t('statRankOf', { rank: state.playerRank, total: state.rivals.length + 1 }));
    setCard(1, 'statRaceTime', formatRaceTime(state.raceElapsedTime));
    setCard(2, 'statBestLap', state.bestLapTime !== null ? formatRaceTime(state.bestLapTime) : '--:--.--');
    if (state.bestLapRecordKmh !== null) {
      setCard(
        3,
        'statLapRecordMax',
        `${Math.round(state.bestLapRecordKmh)} / ${state.maxKmhReached} ${t('unitKmhLower')}`
      );
    } else {
      setCard(3, 'statMaxSpeed', `${state.maxKmhReached} ${t('unitKmhLower')}`);
    }
  } else {
    const locale = getNumberLocale();
    const finalScore = Math.floor(state.score);
    setCard(0, 'statFinalScore', finalScore.toLocaleString(locale));
    setCard(1, 'statBestRecord', state.bestScore.toLocaleString(locale));
    setCard(2, 'statDistance', `${(state.distanceMeters / 1000).toFixed(2)} ${t('unitKmLower')}`);
    setCard(3, 'statExtra', `${state.checkpointsPassed} / ${state.maxKmhReached} ${t('unitKmhLower')}`);
  }

  if (newRecordBannerEl) {
    if (lastGameOverRecordKey) {
      newRecordBannerEl.textContent = t(lastGameOverRecordKey);
      setHidden(newRecordBannerEl, false);
    } else {
      setHidden(newRecordBannerEl, true);
    }
  }
}

function applyAllTranslations() {
  applyDomTranslations();
  syncStartSelectorsUI();
  syncAudioUI();
  syncPauseUI();
  populateGameOverTexts();
  invalidateHudCache();
}

/**
 * Строит фоновую демонстрационную сцену под выбранный на стартовом экране режим.
 */
function rebuildDemoScene() {
  resetRunState();
  loadSavedRecords();
  if (state.gameMode === 'circuit') {
    buildCircuitTrack();
    resetCircuitRivals();
  } else {
    buildTrack();
    state.playerX = state.gameMode === 'oncoming' ? 0.23 : 0;
    resetTraffic();
  }
}

function recomputeInputFlags() {
  const inp = state.input;
  inp.up = false;
  inp.down = false;
  inp.left = false;
  inp.right = false;

  keyboardHeldCodes.forEach((code) => {
    const dir = KEY_TO_INPUT[code];
    if (dir) inp[dir] = true;
  });

  activeTouchPointers.forEach((dir) => {
    if (dir) inp[dir] = true;
  });

  for (let i = 0; i < touchPedalEntries.length; i++) {
    const entry = touchPedalEntries[i];
    if (entry.btn) {
      const pressed = Boolean(inp[entry.dir]);
      entry.btn.classList.toggle('pressed', pressed);
      entry.btn.classList.toggle('active', pressed);
    }
  }
}

function clearAllInputs() {
  keyboardHeldCodes.clear();
  activeTouchPointers.clear();
  recomputeInputFlags();
}

/**
 * Запускает новый заезд в выбранном режиме и сложности.
 */
function startGame() {
  if (!audio.muted) audio.init();

  isSettingsOpen = false;
  clearAllInputs();
  resetRunState();
  loadSavedRecords();

  if (state.gameMode === 'circuit') {
    buildCircuitTrack();
    const playerSlot = GAME_CONFIG.circuit.rivalsCount;
    const { gridCol, backFromStartLine } = getCircuitGridSlotPose(playerSlot);
    resetCircuitRivals(playerSlot);

    state.playerX = gridCol;
    state.playerProgressZ = -backFromStartLine;
    state.netForwardZ = -backFromStartLine;
    state.maxNetForwardZ = -backFromStartLine;
    state.position = MathUtil.wrap(
      state.trackLength - backFromStartLine - (PLAYER_Z + PLAYER_CENTER_OFFSET_Z),
      state.trackLength
    );
    state.raceCountdownTimer = GAME_CONFIG.circuit.countdownSec;
    state.lastCountdownDigit = 0;
    computeCircuitRank();

    showBanner(
      t('bannerStartCircuit', {
        seed: state.circuitSeedId,
        laps: formatLapsCount(state.circuitTotalLaps)
      }),
      '#39ff14',
      2.4
    );
  } else {
    buildTrack();
    state.playerX = state.gameMode === 'oncoming' ? 0.23 : 0;
    resetTraffic();
    audio.playStartBeep();

    const modeName = t(state.gameMode === 'oncoming' ? 'modeTagOncoming' : 'modeTagOneway');
    showBanner(t('bannerStartHighway', { mode: modeName }), '#00f0ff', 1.8);
  }

  state.gameState = STATE.PLAYING;
  state.isPaused = false;
  invalidateHudCache();
  syncOverlaysUI();
}

function setPaused(paused) {
  if (state.gameState !== STATE.PLAYING) return;
  const next = Boolean(paused);
  if (state.isPaused === next) return;

  state.isPaused = next;
  if (next) clearAllInputs();
  invalidateHudCache();
  syncOverlaysUI();
}

function returnToTitleMenu() {
  isSettingsOpen = false;
  clearAllInputs();
  state.isPaused = false;
  state.gameState = STATE.TITLE;
  rebuildDemoScene();
  invalidateHudCache();
  syncOverlaysUI();
}

function openSettings(fromTarget = 'start') {
  settingsReturnTarget = fromTarget;
  isSettingsOpen = true;
  syncSettingsUI();
  syncOverlaysUI();
}

function closeSettings() {
  if (!isSettingsOpen) return;
  isSettingsOpen = false;
  syncOverlaysUI();
}

/**
 * Обработчик завершения гонки: фиксирует остановленную машину на трассе, сохраняет рекорды и открывает итоги.
 */
function handleGameOver(reasonTitle) {
  if (state.gameState === STATE.GAMEOVER) return;

  state.stoppedPlayerZ = MathUtil.wrap(
    state.position + PLAYER_Z + PLAYER_CENTER_OFFSET_Z,
    state.trackLength
  );
  state.stoppedPlayerX = state.playerX;
  state.stoppedPlayerYaw = MathUtil.clamp(state.steerVisual * 0.22 + state.playerVX * 0.14, -0.34, 0.34);
  state.playerCarPassedByCamera = false;

  state.gameState = STATE.GAMEOVER;
  state.isPaused = false;
  state.speed = 0;
  clearAllInputs();

  lastGameOverReason = reasonTitle || t('goTimeUp');
  lastGameOverRecordKey = '';
  loadSavedRecords();

  if (state.gameMode === 'circuit') {
    computeCircuitRank();
    let isNewLapRecord = false;
    if (
      state.bestLapAvgKmh !== null &&
      (state.bestLapRecordKmh === null || state.bestLapAvgKmh > state.bestLapRecordKmh + 0.05)
    ) {
      isNewLapRecord = true;
      state.bestLapRecordKmh = state.bestLapAvgKmh;
      try {
        localStorage.setItem(getBestLapStorageKey(), state.bestLapAvgKmh.toFixed(2));
      } catch (e) {}
    }

    const finishedAllLaps = state.circuitCurrentLap > state.circuitTotalLaps;
    if (finishedAllLaps && state.playerRank === 1 && isNewLapRecord) {
      lastGameOverRecordKey = 'recWinAndLap';
    } else if (isNewLapRecord) {
      lastGameOverRecordKey = 'recNewLap';
    } else if (finishedAllLaps && state.playerRank === 1) {
      lastGameOverRecordKey = 'recWin';
    } else if (finishedAllLaps && state.playerRank <= 3) {
      lastGameOverRecordKey = 'recPodium';
    }
  } else {
    const finalScore = Math.floor(state.score);
    if (finalScore > state.bestScore && finalScore > 0) {
      state.bestScore = finalScore;
      lastGameOverRecordKey = 'recNewHighScore';
      try {
        localStorage.setItem(getBestScoreStorageKey(), String(finalScore));
      } catch (e) {}
    }
  }

  populateGameOverTexts();
  invalidateHudCache();
  syncOverlaysUI();
}

function applySettingChange(key, value) {
  if (key === 'soundEnabled') {
    const wantMuted = !value;
    if (audio.muted !== wantMuted) audio.toggleMute();
    state.settings.soundEnabled = !audio.muted;
    saveSettings();
    syncAudioUI();
    return;
  }

  if (state.settings[key] === value) return;
  state.settings[key] = value;

  if (key === 'language') {
    saveSettings();
    applyAllTranslations();
    return;
  }

  if (key === 'graphicsQuality') {
    applyQualityPresetDefaults(value);
    resetFxQualityScaler();
    resizeCanvas();
  } else if (key === 'autoScaleEnabled') {
    resetFxQualityScaler();
    resizeCanvas();
  } else if (key === 'particlesEnabled' && !value) {
    syncRenderProfile();
  } else {
    syncRenderProfile();
  }

  saveSettings();
  invalidateHudCache();
  syncSettingsUI();
}

/**
 * Обновляет счётчик кадров и ступенчатый авто-скейлер качества эффектов.
 */
function updatePerformanceTelemetry(rawDt) {
  if (rawDt <= 0 || rawDt > 0.25) return;

  fpsWindowElapsedSec += rawDt;
  fpsWindowFrames++;
  if (fpsWindowElapsedSec < 0.5) return;

  const winSec = fpsWindowElapsedSec;
  const fps = fpsWindowFrames / winSec;
  state.fpsValue = Math.round(fps);
  fpsWindowElapsedSec = 0;
  fpsWindowFrames = 0;

  if (state.renderProfile.disableAutoScale || !state.settings.autoScaleEnabled || state.isPaused) {
    return;
  }

  if (fps < SYNTHWAVE_CONFIG.autoScaleLowFps) {
    state.lowFpsDuration += winSec;
    state.highFpsDuration = 0;
    if (
      state.lowFpsDuration >= SYNTHWAVE_CONFIG.autoScaleHoldSec &&
      state.fxQualityScale > SYNTHWAVE_CONFIG.autoScaleMinQuality
    ) {
      state.lowFpsDuration = 0;
      state.fxQualityScale = Math.max(
        SYNTHWAVE_CONFIG.autoScaleMinQuality,
        Math.round((state.fxQualityScale - 0.15) * 100) / 100
      );
      if (syncRenderProfile()) resizeCanvas();
    }
  } else if (fps > SYNTHWAVE_CONFIG.autoScaleHighFps) {
    state.highFpsDuration += winSec;
    state.lowFpsDuration = 0;
    if (
      state.highFpsDuration >= SYNTHWAVE_CONFIG.autoScaleHoldSec * 2.0 &&
      state.fxQualityScale < 1.0
    ) {
      state.highFpsDuration = 0;
      state.fxQualityScale = Math.min(1.0, Math.round((state.fxQualityScale + 0.10) * 100) / 100);
      if (syncRenderProfile()) resizeCanvas();
    }
  } else {
    state.lowFpsDuration = Math.max(0, state.lowFpsDuration - winSec * 0.5);
    state.highFpsDuration = Math.max(0, state.highFpsDuration - winSec * 0.5);
  }
}

function resolveTouchPedalAtPoint(clientX, clientY) {
  for (let i = 0; i < touchPedalEntries.length; i++) {
    const entry = touchPedalEntries[i];
    if (!entry.btn) continue;
    const r = entry.btn.getBoundingClientRect();
    if (clientX >= r.left - 8 && clientX <= r.right + 8 && clientY >= r.top - 8 && clientY <= r.bottom + 8) {
      return entry.dir;
    }
  }
  return null;
}

function bindEvents() {
  window.addEventListener('resize', resizeCanvas);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', resizeCanvas);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearAllInputs();
      audio.suspendImmediate();
      if (state.gameState === STATE.PLAYING && !state.isPaused) {
        setPaused(true);
      }
    }
  });

  window.addEventListener('blur', clearAllInputs);

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch' && !state.cachedIsTouch) {
        state.cachedIsTouch = true;
        syncOverlaysUI();
        invalidateHudCache();
      }
      if (!audio.muted) audio.init();
    },
    { passive: true }
  );

  window.addEventListener('keydown', (e) => {
    if (!audio.muted) audio.init();

    const code = e.code;
    const mappedDir = KEY_TO_INPUT[code];
    if (mappedDir) {
      e.preventDefault();
      if (state.gameState === STATE.PLAYING && !state.isPaused && !isSettingsOpen) {
        keyboardHeldCodes.add(code);
        recomputeInputFlags();
      }
      return;
    }

    if (e.repeat) return;

    if (code === 'KeyM') {
      audio.toggleMute();
      state.settings.soundEnabled = !audio.muted;
      saveSettings();
      syncAudioUI();
      return;
    }

    if (code === 'Escape' || code === 'KeyP') {
      if (isSettingsOpen) {
        e.preventDefault();
        closeSettings();
      } else if (state.gameState === STATE.PLAYING) {
        e.preventDefault();
        setPaused(!state.isPaused);
      } else if (code === 'Escape' && state.gameState === STATE.GAMEOVER) {
        e.preventDefault();
        returnToTitleMenu();
      }
      return;
    }

    if (code === 'Enter' || code === 'Space') {
      if (isSettingsOpen) {
        if (code === 'Enter' && document.activeElement !== devToggleBtnEl) {
          e.preventDefault();
          closeSettings();
        }
        return;
      }
      if (state.gameState === STATE.TITLE) {
        e.preventDefault();
        startGame();
      } else if (state.gameState === STATE.PLAYING && state.isPaused) {
        e.preventDefault();
        setPaused(false);
      } else if (state.gameState === STATE.GAMEOVER) {
        e.preventDefault();
        startGame();
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (keyboardHeldCodes.delete(e.code)) {
      recomputeInputFlags();
    }
  });

  if (touchControlsEl) {
    const onPointerDown = (e) => {
      const dir = resolveTouchPedalAtPoint(e.clientX, e.clientY);
      if (!dir) return;
      e.preventDefault();
      if (e.target && typeof e.target.setPointerCapture === 'function') {
        try {
          e.target.setPointerCapture(e.pointerId);
        } catch (err) {}
      }
      activeTouchPointers.set(e.pointerId, dir);
      recomputeInputFlags();
    };

    const onPointerMove = (e) => {
      if (!activeTouchPointers.has(e.pointerId)) return;
      const prevDir = activeTouchPointers.get(e.pointerId);
      const nextDir = resolveTouchPedalAtPoint(e.clientX, e.clientY);
      if (
        (prevDir === 'left' || prevDir === 'right') &&
        (nextDir === 'left' || nextDir === 'right') &&
        nextDir !== prevDir
      ) {
        activeTouchPointers.set(e.pointerId, nextDir);
        recomputeInputFlags();
      }
    };

    const onPointerRelease = (e) => {
      if (activeTouchPointers.delete(e.pointerId)) {
        recomputeInputFlags();
      }
    };

    touchControlsEl.addEventListener('pointerdown', onPointerDown);
    touchControlsEl.addEventListener('pointermove', onPointerMove);
    touchControlsEl.addEventListener('pointerup', onPointerRelease);
    touchControlsEl.addEventListener('pointercancel', onPointerRelease);
    touchControlsEl.addEventListener('lostpointercapture', onPointerRelease);
    touchControlsEl.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

function initDomBindings() {
  canvas = document.getElementById('gameCanvas') || document.querySelector('canvas');
  ctx = canvas ? canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d') : null;

  startScreenEl = document.getElementById('start-screen') || findScreenByI18n('btnStart');
  settingsScreenEl = document.getElementById('settings-screen') || findScreenByI18n('settingsTitle');
  pauseScreenEl = document.getElementById('pause-screen') || findScreenByI18n('pauseTitle');
  gameOverScreenEl =
    document.getElementById('gameover-screen') ||
    document.getElementById('game-over-screen') ||
    findScreenByI18n('btnRestart');

  modeSubtitleEl =
    document.getElementById('mode-subtitle') ||
    document.getElementById('start-subtitle') ||
    document.querySelector('[data-i18n^="subtitle"]');

  desktopMuteBtnEl =
    document.getElementById('desktop-mute-btn') ||
    document.querySelector('[data-i18n-aria="muteAria"]');
  mobileMenuBtnEl = document.getElementById('mobile-menu-btn') || byI18nButton('mobileMenuBtn');
  mobilePauseBtnEl = document.getElementById('mobile-pause-btn') || byI18nButton('mobilePauseBtn');

  const startBtn = document.getElementById('start-btn') || byI18nButton('btnStart');
  const openSettingsBtn =
    document.getElementById('settings-btn') ||
    document.getElementById('open-settings-btn') ||
    byI18nButton('btnSettings');
  const backSettingsBtn =
    document.getElementById('settings-back-btn') ||
    document.getElementById('back-btn') ||
    byI18nButton('btnBack');
  const resumeBtn = document.getElementById('resume-btn') || byI18nButton('btnResume');
  const restartBtn = document.getElementById('restart-btn') || byI18nButton('btnRestart');

  if (startBtn) startBtn.addEventListener('click', startGame);
  if (openSettingsBtn) openSettingsBtn.addEventListener('click', () => openSettings('start'));
  if (backSettingsBtn) backSettingsBtn.addEventListener('click', closeSettings);
  if (resumeBtn) resumeBtn.addEventListener('click', () => setPaused(false));
  if (restartBtn) restartBtn.addEventListener('click', startGame);

  const mainMenuBtnSet = new Set();
  const addMainMenuTarget = (node) => {
    if (!node) return;
    mainMenuBtnSet.add(node.closest('button, a, [role="button"]') || node);
  };

  const rawMainMenuNodes = document.querySelectorAll(
    '[data-i18n="btnMainMenu"], #pause-menu-btn, #gameover-menu-btn, #game-over-menu-btn, #gameover-menu, #main-menu-btn, #menu-btn, #go-menu-btn, #back-to-menu-btn'
  );
  for (let i = 0; i < rawMainMenuNodes.length; i++) {
    addMainMenuTarget(rawMainMenuNodes[i]);
  }

  if (gameOverScreenEl) {
    const goButtons = gameOverScreenEl.querySelectorAll('button, a[role="button"]');
    for (let i = 0; i < goButtons.length; i++) {
      const btn = goButtons[i];
      if (btn !== restartBtn && btn !== openSettingsBtn && btn !== desktopMuteBtnEl) {
        mainMenuBtnSet.add(btn);
      }
    }
  }

  if (pauseScreenEl) {
    const pauseButtons = pauseScreenEl.querySelectorAll('button, a[role="button"]');
    for (let i = 0; i < pauseButtons.length; i++) {
      const btn = pauseButtons[i];
      if (btn !== resumeBtn && btn !== openSettingsBtn && btn !== desktopMuteBtnEl) {
        mainMenuBtnSet.add(btn);
      }
    }
  }

  mainMenuBtnSet.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      returnToTitleMenu();
    });
  });

  if (desktopMuteBtnEl) {
    desktopMuteBtnEl.addEventListener('click', () => {
      audio.toggleMute();
      state.settings.soundEnabled = !audio.muted;
      saveSettings();
      syncAudioUI();
    });
  }
  if (mobileMenuBtnEl) mobileMenuBtnEl.addEventListener('click', returnToTitleMenu);
  if (mobilePauseBtnEl) {
    mobilePauseBtnEl.addEventListener('click', () => setPaused(!state.isPaused));
  }

  // Селекторы режима трассы
  const modeSpec = [
    ['modeOneway', 'oneway'],
    ['modeOncoming', 'oncoming'],
    ['modeCircuit', 'circuit']
  ];
  modeButtons = [];
  for (let i = 0; i < modeSpec.length; i++) {
    const [i18nKey, modeVal] = modeSpec[i];
    const btn = document.querySelector(`[data-mode="${modeVal}"]`) || byI18nButton(i18nKey);
    if (!btn) continue;
    modeButtons.push({ btn, mode: modeVal });
    btn.addEventListener('click', () => {
      if (state.gameMode === modeVal) return;
      state.gameMode = modeVal;
      syncStartSelectorsUI();
      if (state.gameState === STATE.TITLE) rebuildDemoScene();
    });
  }

  // Селекторы сложности
  const diffSpec = [
    ['diffArcade', 'arcade'],
    ['diffHardcore', 'hardcore']
  ];
  difficultyButtons = [];
  for (let i = 0; i < diffSpec.length; i++) {
    const [i18nKey, diffVal] = diffSpec[i];
    const btn =
      document.querySelector(`[data-difficulty="${diffVal}"], [data-diff="${diffVal}"]`) ||
      byI18nButton(i18nKey);
    if (!btn) continue;
    difficultyButtons.push({ btn, difficulty: diffVal });
    btn.addEventListener('click', () => {
      if (state.difficulty === diffVal) return;
      state.difficulty = diffVal;
      loadSavedRecords();
      syncStartSelectorsUI();
      if (state.gameState === STATE.TITLE && state.gameMode === 'circuit') {
        applySharpTurnGuardrails(GAME_CONFIG.circuit.guardrailCurveThreshold);
      }
    });
  }

  // Раскрывающийся блок тестовых настроек (если реализован кнопкой, а не нативным <details>)
  const devLabelEl =
    document.getElementById('dev-settings-toggle') ||
    document.querySelector('[data-i18n="devSettingsToggle"]');
  devToggleBtnEl = devLabelEl && devLabelEl.tagName === 'BUTTON' ? devLabelEl : (devLabelEl ? devLabelEl.closest('button') : null);
  if (devToggleBtnEl) {
    const ctrlId = devToggleBtnEl.getAttribute('aria-controls');
    devSettingsPanelEl =
      (ctrlId && document.getElementById(ctrlId)) ||
      document.getElementById('dev-settings-panel') ||
      document.getElementById('dev-settings-content') ||
      devToggleBtnEl.nextElementSibling;
    devToggleBtnEl.addEventListener('click', () => {
      if (!devSettingsPanelEl) return;
      const wasHidden =
        devSettingsPanelEl.classList.contains('hidden') || devSettingsPanelEl.hasAttribute('hidden');
      setHidden(devSettingsPanelEl, !wasHidden);
      devToggleBtnEl.classList.toggle('open', wasHidden);
      devToggleBtnEl.setAttribute('aria-expanded', wasHidden ? 'true' : 'false');
    });
  }

  collectSettingBindings();
  for (let i = 0; i < settingBindings.length; i++) {
    const { btn, key, value } = settingBindings[i];
    btn.addEventListener('click', () => applySettingChange(key, value));
  }

  // Узлы экрана завершения заезда
  gameOverTitleEl =
    document.getElementById('gameover-title') ||
    (gameOverScreenEl ? gameOverScreenEl.querySelector('h1, h2, .gameover-title') : null);
  gameOverModeTagEl =
    document.getElementById('gameover-mode-tag') ||
    document.getElementById('gameover-mode') ||
    (gameOverScreenEl ? gameOverScreenEl.querySelector('.mode-tag, .gameover-mode-tag, .subtitle') : null);
  newRecordBannerEl =
    document.getElementById('new-record-banner') ||
    document.getElementById('new-record') ||
    (gameOverScreenEl ? gameOverScreenEl.querySelector('.new-record, .record-banner, .record-badge') : null);
  collectGameOverStatCards();

  // Сенсорные педали и руль
  touchControlsEl = document.getElementById('touch-controls') || document.querySelector('.touch-controls');
  touchPedalEntries = [
    {
      dir: 'left',
      btn:
        document.getElementById('btn-left') ||
        document.getElementById('touch-left') ||
        document.querySelector('[data-i18n-aria="touchLeft"]')
    },
    {
      dir: 'right',
      btn:
        document.getElementById('btn-right') ||
        document.getElementById('touch-right') ||
        document.querySelector('[data-i18n-aria="touchRight"]')
    },
    {
      dir: 'down',
      btn:
        document.getElementById('btn-brake') ||
        document.getElementById('touch-brake') ||
        byI18nButton('touchBrake')
    },
    {
      dir: 'up',
      btn:
        document.getElementById('btn-gas') ||
        document.getElementById('touch-gas') ||
        byI18nButton('touchGas')
    }
  ];
}

function gameLoop(nowMs) {
  requestAnimationFrame(gameLoop);
  if (!ctx) return;

  if (lastFrameTimeMs === 0) {
    lastFrameTimeMs = nowMs;
  }
  const rawDt = Math.max(0, (nowMs - lastFrameTimeMs) * 0.001);
  lastFrameTimeMs = nowMs;
  const dt = Math.min(GAME_CONFIG.screen.maxFrameDeltaSec, rawDt);

  updatePerformanceTelemetry(rawDt);
  updateSimulation(dt);
  renderFrame(ctx);
}

function initGame() {
  initCanvasPolyfills();
  loadSettings();
  audio.muted = !state.settings.soundEnabled;

  initStars();
  state.onGameOver = handleGameOver;

  initDomBindings();
  rebuildDemoScene();
  applyAllTranslations();
  resizeCanvas();
  bindEvents();

  requestAnimationFrame(gameLoop);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGame, { once: true });
} else {
  initGame();
}