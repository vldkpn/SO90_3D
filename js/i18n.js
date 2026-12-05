import { state } from './state.js';

/**
 * Полный двуязычный словарь интерфейса, приборной панели, баннеров и экрана итогов (RU / EN).
 */
const TRANSLATIONS = Object.freeze({
  ru: Object.freeze({
    // Мета и верхняя панель
    pageTitle: "SUNSET OVERDRIVE '90 — 3D Аркадная Гонка",
    mobileMenuBtn: 'МЕНЮ',
    mobilePauseBtn: 'ПАУЗА',
    mobilePlayBtn: 'ИГРАТЬ',
    muteOn: 'ЗВУК: ВКЛ',
    muteOff: 'ЗВУК: ВЫКЛ',
    muteAria: 'Включить или выключить звук',
    muteTitle: 'Включить/выключить звук (M)',
    versionAria: 'Версия игры',

    // Стартовый экран
    startBadge: '★ ARCADE RETRO 3D SERIES 1990 ★',
    subtitleOneway:
      'Мчитесь навстречу неоновому закату, обгоняйте трафик и пересекайте чекпоинты до истечения таймера!',
    subtitleOncoming:
      'Выезжайте на встречную полосу для двойного множителя очков 2X, уворачивайтесь от встречных фар и успевайте к чекпоинтам!',
    subtitleCircuit:
      'Кольцевая гонка на {laps} с {rivals} соперниками, миникартой и случайной генерацией трассы. Машина не ломается!',
    labelMode: 'Режим',
    modeOneway: 'ПОПУТНЫЙ',
    modeOncoming: 'ВСТРЕЧКА',
    modeCircuit: 'КОЛЬЦЕВОЙ',
    labelDifficulty: 'Сложность',
    diffArcade: 'ЛЕГКО',
    diffHardcore: 'НОРМАЛЬНО',
    btnStart: 'СТАРТ',
    btnSettings: 'НАСТРОЙКИ',
    hintStart: 'НАЖМИТЕ ENTER ИЛИ ПРОБЕЛ',
    ctrlGas: 'Газ',
    ctrlBrake: 'Тормоз / Задний ход',
    ctrlSteer: 'Руль',
    ctrlPause: 'Пауза',
    ctrlSound: 'Звук',

    // Экран настроек
    settingsBadge: 'ПАРАМЕТРЫ ГРАФИКИ, ЗВУКА И ЯЗЫКА',
    settingsTitle: 'НАСТРОЙКИ',
    settingLanguage: 'Язык',
    settingQuality: 'Качество графики',
    settingParticles: 'Дым и частицы',
    settingLight: 'Свет и тени',
    settingSurface: 'Отражения',
    settingSound: 'Звук',
    optLow: 'НИЗК.',
    optMed: 'СРЕД.',
    optHigh: 'ВЫС.',
    optUltra: 'УЛЬТРА',
    optOff: 'ВЫКЛ',
    optOn: 'ВКЛ',
    optHard: 'ЖЁСТКИЕ',
    optSoft: 'МЯГКИЕ',
    optDry: 'ВЫКЛ',
    optWet: 'ВКЛ',
    devSettingsToggle: 'Тестовые настройки',
    settingFps: 'Счётчик кадров',
    settingAutoScale: 'Авто-скейлер FPS',
    btnBack: 'НАЗАД',
    hintSettings: 'ESC / ENTER — НАЗАД В МЕНЮ',

    // Экран паузы
    pauseBadge: 'ЗАЕЗД ПРИОСТАНОВЛЕН',
    pauseTitle: 'ПАУЗА',
    btnResume: 'ПРОДОЛЖИТЬ',
    btnMainMenu: 'В ГЛАВНОЕ МЕНЮ',
    hintPause: 'ESC / P / ENTER — ПРОДОЛЖИТЬ',

    // Сенсорные педали
    touchLeft: 'Влево',
    touchRight: 'Вправо',
    touchBrake: 'СТОП / R',
    touchGas: 'ГАЗ',

    // HUD и миникарта на канвасе
    hudPosition: 'ПОЗИЦИЯ',
    hudLap: 'КРУГ {cur}/{total}',
    hudDistance: 'ДИСТАНЦИЯ: {km} км',
    hudSlipstream: '⚡ СЛИПСТРИМ +5% ⚡',
    hudOverheat: 'ПЕРЕГРЕВ ДВИГАТЕЛЯ!',
    hudEngineTemp: 'ТЕМП. МОТОРА: {pct}%',
    hudFinishIn: 'ДО ФИНИША: {sec}с',
    hudRaceTime: 'ВРЕМЯ ЗАЕЗДА',
    hudBestLap: 'ЛУЧШИЙ: {time}',
    hudTrackNum: 'ТРЕК #{seed}',
    hudScore: 'СЧЁТ',
    hudOncoming2x: '★ 2X ВСТРЕЧКА ★',
    hudDurability: 'ПРОЧНОСТЬ: {cur}/{max}',
    hudTime: 'ВРЕМЯ',
    hudPenaltySec: '-{sec} СЕК',
    hudKmh: 'КМ/Ч',

    // Игровые баннеры
    bannerStartCircuit: 'ТРЕК #{seed} • {laps}',
    bannerStartHighway: 'СТАРТ! {mode}',
    bannerRaceStart: 'СТАРТ! ВПЕРЁД!',
    bannerRivalFinishedFirst: '{name} ФИНИШИРОВАЛ ПЕРВЫМ! У ВАС {sec} СЕК!',
    bannerEngineDamagedSuffix: ' • ДВИГАТЕЛЬ ПОВРЕЖДЁН!',
    bannerHitArcade: 'УДАР! -{sec} СЕК • МАКС: {kmh} КМ/Ч{engineWarn}',
    bannerHitHardcore: 'УДАР! -{sec} СЕК • МАКС: {kmh} • ПРОЧН.: {left}/{max}',
    bannerHeatWarn: 'ВНИМАНИЕ! ПЕРЕГРЕВ МОТОРА!',
    bannerOverheated: 'ПЕРЕГРЕВ! МОЩНОСТЬ СНИЖЕНА!',
    bannerEngineCooled: 'МОТОР ОСТЫЛ — ПОЛНАЯ МОЩНОСТЬ!',
    bannerCornerCut: 'СРЕЗКА ПОВОРОТА! СБРОС СКОРОСТИ!',
    bannerReturnToTrack: 'ВОЗВРАТ НА ТРАССУ!',
    bannerFinalLap: 'ФИНАЛЬНЫЙ КРУГ! ({lap}/{total})',
    bannerLapTime: 'КРУГ {lap} / {total} • {time}',
    bannerCheckpoint: 'ЧЕКПОИНТ! +{sec} СЕК',

    // Экран завершения заезда (Game Over)
    goTimeUp: 'ВРЕМЯ ВЫШЛО!',
    goCarWrecked: 'МАШИНА РАЗБИТА!',
    goHeadOnWreck: 'ЛОБОВОЙ УДАР НА {kmh} КМ/Ч!',
    goObstacleWreck: 'РАЗБИЛСЯ О ПРЕПЯТСТВИЕ НА {kmh} КМ/Ч!',
    goRaceOverPlace: 'ГОНКА ЗАВЕРШЕНА • {place}',
    goFinishPlace: 'ФИНИШ • {place}!',

    modeTagOneway: 'ПОПУТНЫЙ ПОТОК',
    modeTagOncoming: 'ВСТРЕЧНАЯ ПОЛОСА',
    modeTagCircuit: 'КОЛЬЦЕВОЙ ЗАЕЗД • ТРЕК #{seed} • {diff}',
    diffTagArcade: 'ЛЕГКО',
    diffTagHardcore: 'НОРМАЛЬНО',

    statFinalScore: 'Итоговый счёт',
    statBestRecord: 'Лучший рекорд',
    statDistance: 'Дистанция',
    statExtra: 'Чекпоинты / Макс. км/ч',
    statFinalPos: 'Итоговое место',
    statRankOf: '{rank} из {total}',
    statRaceTime: 'Время гонки',
    statBestLap: 'Лучший круг',
    statLapRecordMax: 'Рекорд круга / Макс.',
    statMaxSpeed: 'Макс. скорость',
    unitKmLower: 'км',
    unitKmhLower: 'км/ч',

    recWinAndLap: '★ ПОБЕДА И РЕКОРД ТЕМПА КРУГА! ★',
    recNewLap: '★ НОВЫЙ РЕКОРД ТЕМПА КРУГА! ★',
    recWin: '★ ПОБЕДА В ГОНКЕ! ★',
    recPodium: '★ ПОДИУМ! ПРИЗОВОЕ МЕСТО! ★',
    recNewHighScore: '★ НОВЫЙ РЕКОРД! ★',

    btnRestart: 'ИГРАТЬ СНОВА',
    hintGameover: 'ENTER / ПРОБЕЛ — РЕСТАРТ • ESC — МЕНЮ'
  }),

  en: Object.freeze({
    // Meta & top bar
    pageTitle: "SUNSET OVERDRIVE '90 — 3D Arcade Racer",
    mobileMenuBtn: 'MENU',
    mobilePauseBtn: 'PAUSE',
    mobilePlayBtn: 'PLAY',
    muteOn: 'SOUND: ON',
    muteOff: 'SOUND: OFF',
    muteAria: 'Toggle sound on or off',
    muteTitle: 'Toggle sound (M)',
    versionAria: 'Game version',

    // Start screen
    startBadge: '★ ARCADE RETRO 3D SERIES 1990 ★',
    subtitleOneway:
      'Race into the neon sunset, weave through traffic, and cross checkpoints before the timer runs out!',
    subtitleOncoming:
      'Drive in the oncoming lane for a 2X score multiplier, dodge oncoming headlights, and reach checkpoints in time!',
    subtitleCircuit:
      'Circuit race ({laps}) against {rivals} rivals with a minimap and procedural track generation. No car damage!',
    labelMode: 'Mode',
    modeOneway: 'ONE-WAY',
    modeOncoming: 'ONCOMING',
    modeCircuit: 'CIRCUIT',
    labelDifficulty: 'Difficulty',
    diffArcade: 'EASY',
    diffHardcore: 'NORMAL',
    btnStart: 'START',
    btnSettings: 'SETTINGS',
    hintStart: 'PRESS ENTER OR SPACE',
    ctrlGas: 'Gas',
    ctrlBrake: 'Brake / Reverse',
    ctrlSteer: 'Steer',
    ctrlPause: 'Pause',
    ctrlSound: 'Sound',

    // Settings screen
    settingsBadge: 'GRAPHICS, AUDIO & LANGUAGE OPTIONS',
    settingsTitle: 'SETTINGS',
    settingLanguage: 'Language',
    settingQuality: 'Graphics Quality',
    settingParticles: 'Smoke & Particles',
    settingLight: 'Light & Shadows',
    settingSurface: 'Reflections',
    settingSound: 'Sound',
    optLow: 'LOW',
    optMed: 'MED',
    optHigh: 'HIGH',
    optUltra: 'ULTRA',
    optOff: 'OFF',
    optOn: 'ON',
    optHard: 'HARD',
    optSoft: 'SOFT',
    optDry: 'OFF',
    optWet: 'ON',
    devSettingsToggle: 'Developer Options',
    settingFps: 'FPS Counter',
    settingAutoScale: 'FPS Auto-Scaler',
    btnBack: 'BACK',
    hintSettings: 'ESC / ENTER — BACK TO MENU',

    // Pause screen
    pauseBadge: 'RACE PAUSED',
    pauseTitle: 'PAUSE',
    btnResume: 'RESUME',
    btnMainMenu: 'MAIN MENU',
    hintPause: 'ESC / P / ENTER — RESUME',

    // Touch pedals
    touchLeft: 'Steer left',
    touchRight: 'Steer right',
    touchBrake: 'STOP / R',
    touchGas: 'GAS',

    // Canvas HUD & minimap
    hudPosition: 'POSITION',
    hudLap: 'LAP {cur}/{total}',
    hudDistance: 'DISTANCE: {km} km',
    hudSlipstream: '⚡ SLIPSTREAM +5% ⚡',
    hudOverheat: 'ENGINE OVERHEAT!',
    hudEngineTemp: 'ENGINE TEMP: {pct}%',
    hudFinishIn: 'FINISH IN: {sec}s',
    hudRaceTime: 'RACE TIME',
    hudBestLap: 'BEST: {time}',
    hudTrackNum: 'TRACK #{seed}',
    hudScore: 'SCORE',
    hudOncoming2x: '★ 2X ONCOMING ★',
    hudDurability: 'DURABILITY: {cur}/{max}',
    hudTime: 'TIME',
    hudPenaltySec: '-{sec} SEC',
    hudKmh: 'KM/H',

    // Race banners
    bannerStartCircuit: 'TRACK #{seed} • {laps}',
    bannerStartHighway: 'START! {mode}',
    bannerRaceStart: 'GO! RACE!',
    bannerRivalFinishedFirst: '{name} FINISHED 1ST! {sec} SEC LEFT!',
    bannerEngineDamagedSuffix: ' • ENGINE DAMAGED!',
    bannerHitArcade: 'CRASH! -{sec} SEC • MAX: {kmh} KM/H{engineWarn}',
    bannerHitHardcore: 'CRASH! -{sec} SEC • MAX: {kmh} • DUR.: {left}/{max}',
    bannerHeatWarn: 'WARNING! ENGINE OVERHEATING!',
    bannerOverheated: 'OVERHEAT! POWER REDUCED!',
    bannerEngineCooled: 'ENGINE COOLED — FULL POWER!',
    bannerCornerCut: 'CORNER CUT! SLOWING DOWN!',
    bannerReturnToTrack: 'RETURN TO TRACK!',
    bannerFinalLap: 'FINAL LAP! ({lap}/{total})',
    bannerLapTime: 'LAP {lap} / {total} • {time}',
    bannerCheckpoint: 'CHECKPOINT! +{sec} SEC',

    // Game Over screen
    goTimeUp: 'TIME IS UP!',
    goCarWrecked: 'CAR WRECKED!',
    goHeadOnWreck: 'HEAD-ON CRASH AT {kmh} KM/H!',
    goObstacleWreck: 'CRASHED INTO OBSTACLE AT {kmh} KM/H!',
    goRaceOverPlace: 'RACE OVER • {place}',
    goFinishPlace: 'FINISH • {place}!',

    modeTagOneway: 'ONE-WAY TRAFFIC',
    modeTagOncoming: 'ONCOMING TRAFFIC',
    modeTagCircuit: 'CIRCUIT RACE • TRACK #{seed} • {diff}',
    diffTagArcade: 'EASY',
    diffTagHardcore: 'NORMAL',

    statFinalScore: 'Final Score',
    statBestRecord: 'Best Score',
    statDistance: 'Distance',
    statExtra: 'Checkpoints / Max km/h',
    statFinalPos: 'Final Position',
    statRankOf: '{rank} of {total}',
    statRaceTime: 'Race Time',
    statBestLap: 'Best Lap',
    statLapRecordMax: 'Lap Record / Max',
    statMaxSpeed: 'Max Speed',
    unitKmLower: 'km',
    unitKmhLower: 'km/h',

    recWinAndLap: '★ VICTORY & NEW LAP PACE RECORD! ★',
    recNewLap: '★ NEW LAP PACE RECORD! ★',
    recWin: '★ RACE VICTORY! ★',
    recPodium: '★ PODIUM FINISH! ★',
    recNewHighScore: '★ NEW HIGH SCORE! ★',

    btnRestart: 'PLAY AGAIN',
    hintGameover: 'ENTER / SPACE — RESTART • ESC — MENU'
  })
});

/**
 * Предкомпилирует строковые шаблоны с параметрами {token} в плоские массивы чередующихся сегментов,
 * полностью исключая регулярные выражения и замыкания при форматировании строк HUD в кадре.
 */
function buildCompiledTemplates(dict) {
  const compiled = Object.create(null);
  const keys = Object.keys(dict);
  const tokenRegex = /\{(\w+)\}/;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const str = dict[k];
    if (str.indexOf('{') !== -1) {
      compiled[k] = Object.freeze(str.split(tokenRegex));
    }
  }
  return Object.freeze(compiled);
}

const COMPILED_TEMPLATES = Object.freeze({
  ru: buildCompiledTemplates(TRANSLATIONS.ru),
  en: buildCompiledTemplates(TRANSLATIONS.en)
});

// Единый мономорфный кэш привязок DOM-узлов (1 проход querySelectorAll вместо 3)
let cachedDomBindings = null;

function ensureDomTranslationCache() {
  if (cachedDomBindings && cachedDomBindings.length > 0) return;
  if (typeof document === 'undefined') return;

  const nodes = document.querySelectorAll('[data-i18n], [data-i18n-aria], [data-i18n-title]');
  const bindings = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const ds = el.dataset;
    if (ds.i18n) bindings.push({ el, key: ds.i18n, attr: null });
    if (ds.i18nAria) bindings.push({ el, key: ds.i18nAria, attr: 'aria-label' });
    if (ds.i18nTitle) bindings.push({ el, key: ds.i18nTitle, attr: 'title' });
  }
  cachedDomBindings = bindings;
}

/**
 * Возвращает код активного языка ('ru' | 'en').
 */
export function getLang() {
  return state.settings.language === 'en' ? 'en' : 'ru';
}

/**
 * Возвращает идентификатор локали для форматирования чисел на экране итогов.
 */
export function getNumberLocale() {
  return getLang() === 'en' ? 'en-US' : 'ru-RU';
}

/**
 * Возвращает локализованную строку по ключу с быстрой подстановкой параметров {token}.
 */
export function t(key, params = null) {
  const lang = getLang();
  const dict = TRANSLATIONS[lang] || TRANSLATIONS.ru;
  const hasKey = dict[key] !== undefined;
  const template = hasKey ? dict[key] : (TRANSLATIONS.ru[key] || key);
  if (!params) return template;

  const partsMap = hasKey ? COMPILED_TEMPLATES[lang] : COMPILED_TEMPLATES.ru;
  const parts = partsMap ? partsMap[key] : null;
  if (!parts) return template;

  let out = parts[0];
  for (let i = 1; i < parts.length; i += 2) {
    const val = params[parts[i]];
    out += (val !== undefined ? String(val) : '') + parts[i + 1];
  }
  return out;
}

/**
 * Склоняет количество кругов в соответствии с правилами активного языка («3 круга» / «3 laps»).
 */
export function formatLapsCount(count) {
  if (getLang() === 'en') {
    return count === 1 ? '1 lap' : `${count} laps`;
  }
  const n = Math.abs(count) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} кругов`;
  if (n1 > 1 && n1 < 5) return `${count} круга`;
  if (n1 === 1) return `${count} круг`;
  return `${count} кругов`;
}

/**
 * Форматирует занятое место в гонке («1-Е МЕСТО» / «1ST PLACE»).
 */
export function formatPlaceText(rank) {
  if (getLang() === 'en') {
    const n = Math.abs(rank) % 100;
    const n1 = n % 10;
    let suffix = 'TH';
    if (n < 11 || n > 13) {
      if (n1 === 1) suffix = 'ST';
      else if (n1 === 2) suffix = 'ND';
      else if (n1 === 3) suffix = 'RD';
    }
    return `${rank}${suffix} PLACE`;
  }
  return `${rank}-Е МЕСТО`;
}

/**
 * Обновляет текст и доступные атрибуты всех закэшированных DOM-узлов, мутируя только изменившиеся значения.
 */
export function applyDomTranslations() {
  if (typeof document === 'undefined') return;

  ensureDomTranslationCache();

  const lang = getLang();
  if (document.documentElement.lang !== lang) {
    document.documentElement.lang = lang;
  }

  const nextTitle = t('pageTitle');
  if (document.title !== nextTitle) {
    document.title = nextTitle;
  }

  if (!cachedDomBindings) return;
  for (let i = 0; i < cachedDomBindings.length; i++) {
    const { el, key, attr } = cachedDomBindings[i];
    const val = t(key);
    if (attr === null) {
      if (el.textContent !== val) el.textContent = val;
    } else if (el.getAttribute(attr) !== val) {
      el.setAttribute(attr, val);
    }
  }
}