import { MathUtil } from './utils.js';

/**
 * Автоматически отключает одноразовые аудио-узлы после завершения проигрывания, предотвращая утечки графа.
 */
function attachAutoDisconnect(sourceNode, ...nodes) {
  sourceNode.onended = () => {
    for (let i = 0; i < nodes.length; i++) {
      if (!nodes[i]) continue;
      try {
        nodes[i].disconnect();
      } catch (e) {}
    }
  };
}

/**
 * Процедурный аудио-синтезатор Web Audio API (двигатель, урон, визг шин, гравий и аркадные эффекты).
 */
export class RetroAudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.initialized = false;

    this.engineOsc = null;
    this.engineSubOsc = null;
    this.engineFilter = null;
    this.engineGain = null;

    this.damageRattleOsc = null;
    this.damageKnockOsc = null;
    this.damageBandpass = null;
    this.damageRattleGain = null;

    this.brakeOsc1 = null;
    this.brakeOsc2 = null;
    this.brakeLfo = null;
    this.brakeLfoGain = null;
    this.brakeFilter = null;
    this.brakeGain = null;

    this.noiseBuffer = null;
    this.noiseNode = null;
    this.noiseFilter = null;
    this.noiseGain = null;

    this.silenceSinceMs = 0;
    this._resuming = false;
    this._suspending = false;
    this._rattleActive = false;
    this._noiseActive = false;
    this._brakeActive = false;
  }

  /**
   * Создаёт и запускает непрерывный осциллятор с подключением к указанному узлу.
   */
  _createContinuousOsc(type, freq, destination) {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    osc.connect(destination);
    osc.start();
    return osc;
  }

  /**
   * Создаёт пару «биквадратный фильтр -> узел громкости (0) -> выход контекста».
   */
  _createFilterGainStage(filterType, freq, q) {
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;

    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    return { filter, gain };
  }

  /**
   * Пробуждает контекст только при включённом звуке (не перехватывает системный аудиофокус в режиме Mute).
   */
  _resumeIfNeeded() {
    if (this.muted) return;
    this.silenceSinceMs = 0;
    if (
      this.ctx &&
      !this._resuming &&
      (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')
    ) {
      this._resuming = true;
      this.ctx.resume().catch(() => {}).finally(() => {
        this._resuming = false;
      });
    }
  }

  /**
   * Переводит активный AudioContext в спящий режим без дублирования промисов.
   */
  _suspendIfRunning() {
    if (this.ctx && !this._suspending && this.ctx.state === 'running') {
      this._suspending = true;
      this.ctx.suspend().catch(() => {}).finally(() => {
        this._suspending = false;
      });
    }
  }

  /**
   * Плавно гасит все непрерывные звуковые каналы.
   */
  _silenceContinuousChannels(now, timeConstant = 0.05, resetFilterQ = false) {
    if (this.engineGain) this.engineGain.gain.setTargetAtTime(0, now, timeConstant);
    if (resetFilterQ && this.engineFilter) this.engineFilter.Q.setTargetAtTime(1.0, now, timeConstant);
    if (this.damageRattleGain) this.damageRattleGain.gain.setTargetAtTime(0, now, timeConstant);
    if (this.brakeGain) this.brakeGain.gain.setTargetAtTime(0, now, timeConstant);
    if (this.noiseGain) this.noiseGain.gain.setTargetAtTime(0, now, timeConstant);
    this._rattleActive = false;
    this._noiseActive = false;
    this._brakeActive = false;
  }

  /**
   * Мгновенно гасит каналы и усыпляет Web Audio при сворачивании вкладки.
   */
  suspendImmediate() {
    if (!this.initialized || !this.ctx) return;
    if (this.ctx.state === 'running') {
      this._silenceContinuousChannels(this.ctx.currentTime, 0.015, true);
    }
    this.silenceSinceMs = typeof performance !== 'undefined' ? (performance.now() || 1) : 1;
    this._suspendIfRunning();
  }

  /**
   * Ленивая инициализация аудиографа (строго блокируется при выключенном звуке).
   */
  init() {
    if (this.muted) return;
    if (this.initialized) {
      this._resumeIfNeeded();
      return;
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this._resumeIfNeeded();

      // 1. Основной двигатель
      const eng = this._createFilterGainStage('lowpass', 280, 1.0);
      this.engineFilter = eng.filter;
      this.engineGain = eng.gain;
      this.engineOsc = this._createContinuousOsc('sawtooth', 55, this.engineFilter);
      this.engineSubOsc = this._createContinuousOsc('triangle', 27.5, this.engineFilter);

      // 2. Металлический стук повреждённого мотора
      const dmg = this._createFilterGainStage('bandpass', 640, 3.2);
      this.damageBandpass = dmg.filter;
      this.damageRattleGain = dmg.gain;
      this.damageRattleOsc = this._createContinuousOsc('sawtooth', 28, this.damageBandpass);
      this.damageKnockOsc = this._createContinuousOsc('square', 82, this.damageBandpass);

      // 3. Аркадный визг шин с частотным вибрато LFO
      const brk = this._createFilterGainStage('lowpass', 880, 2.4);
      this.brakeFilter = brk.filter;
      this.brakeGain = brk.gain;
      this.brakeOsc1 = this._createContinuousOsc('square', 380, this.brakeFilter);
      this.brakeOsc2 = this._createContinuousOsc('sawtooth', 406, this.brakeFilter);

      this.brakeLfoGain = this.ctx.createGain();
      this.brakeLfoGain.gain.value = 16;
      this.brakeLfoGain.connect(this.brakeOsc1.frequency);
      this.brakeLfoGain.connect(this.brakeOsc2.frequency);
      this.brakeLfo = this._createContinuousOsc('triangle', 34, this.brakeLfoGain);

      // 4. Белый шум для гравия обочины и прострелов выхлопа
      const bufferSize = this.ctx.sampleRate * 2;
      const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = noiseBuffer;

      const nse = this._createFilterGainStage('bandpass', 460, 1.1);
      this.noiseFilter = nse.filter;
      this.noiseGain = nse.gain;

      this.noiseNode = this.ctx.createBufferSource();
      this.noiseNode.buffer = noiseBuffer;
      this.noiseNode.loop = true;
      this.noiseNode.connect(this.noiseFilter);
      this.noiseNode.start();

      this.initialized = true;
    } catch (e) {
      this.initialized = false;
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    if (!this.muted) {
      this.init();
    } else if (this.initialized && this.ctx && this.ctx.state === 'running') {
      this._silenceContinuousChannels(this.ctx.currentTime, 0.03, true);
      this.silenceSinceMs = typeof performance !== 'undefined' ? (performance.now() || 1) : 1;
    }
    return this.muted;
  }

  /**
   * Проигрывает одиночный синтезированный тон с линейной атакой и экспоненциальным затуханием.
   */
  playTone(freq, duration, type = 'sine', volume = 0.14, slideTo = null, delay = 0) {
    if (this.muted) return;
    this.init();
    if (!this.initialized || !this.ctx) return;

    try {
      const safeDuration = Math.max(0.01, Number.isFinite(duration) ? duration : 0.1);
      const attack = Math.min(0.015, safeDuration * 0.25);
      const safeFreq = Math.max(20, Number.isFinite(freq) ? freq : 440);
      const safeVolume = Math.max(0.001, Number.isFinite(volume) ? volume : 0.14);
      const safeDelay = Math.max(0, Number.isFinite(delay) ? delay : 0);

      const startTime = this.ctx.currentTime + safeDelay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(safeFreq, startTime);
      if (slideTo !== null && Number.isFinite(slideTo)) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), startTime + safeDuration);
      }

      gain.gain.setValueAtTime(0.001, startTime);
      gain.gain.linearRampToValueAtTime(safeVolume, startTime + attack);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + safeDuration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      attachAutoDisconnect(osc, osc, gain);

      osc.start(startTime);
      osc.stop(startTime + safeDuration + 0.02);
    } catch (e) {}
  }

  /**
   * Проигрывает компактную последовательность нот [freq, duration, type, volume, slideTo, delay].
   */
  _playSequence(notes) {
    if (this.muted) return;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      this.playTone(n[0], n[1], n[2], n[3], n[4], n[5]);
    }
  }

  playBackfire() {
    if (this.muted) return;
    this.init();
    if (!this.initialized || !this.ctx) return;

    this.playTone(125, 0.13, 'sawtooth', 0.11, 36, 0);
    this.playTone(72, 0.16, 'triangle', 0.12, 28, 0.01);

    try {
      if (this.noiseBuffer) {
        const now = this.ctx.currentTime;
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(620, now);
        filter.frequency.exponentialRampToValueAtTime(140, now + 0.14);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

        src.connect(filter);
        filter.connect(gain);
        gain.connect(this.ctx.destination);
        attachAutoDisconnect(src, src, filter, gain);

        src.start(now, Math.random() * 1.2, 0.15);
      }
    } catch (e) {}
  }

  playOncomingHorn(carType = 'sedan') {
    if (this.muted) return;
    const f1 = carType === 'van' ? 275 : (carType === 'sport' ? 395 : 340);
    const f2 = f1 * 1.25;
    this._playSequence([
      [f1,        0.11, 'sawtooth', 0.065, f1 * 0.94, 0.00],
      [f2,        0.11, 'triangle', 0.065, f2 * 0.94, 0.00],
      [f1 * 0.96, 0.24, 'sawtooth', 0.085, f1 * 0.84, 0.14],
      [f2 * 0.96, 0.24, 'triangle', 0.085, f2 * 0.84, 0.14]
    ]);
  }

  playCrash(intensity = 1) {
    const safeIntensity = Number.isFinite(intensity) ? intensity : 1;
    const vol = MathUtil.clamp(0.14 * safeIntensity, 0.08, 0.28);
    this.playTone(135, 0.24, 'sawtooth', vol, 32, 0);
    this.playTone(75, 0.32, 'square', vol * 0.9, 24, 0.02);
  }

  playGuardrailScrape() {
    this.playTone(260, 0.11, 'sawtooth', 0.075, 165, 0);
  }

  playCheckpoint() {
    this._playSequence([
      [523.25, 0.12, 'triangle', 0.16, null, 0.00],
      [659.25, 0.12, 'triangle', 0.16, null, 0.09],
      [783.99, 0.14, 'triangle', 0.18, null, 0.18],
      [1046.5, 0.28, 'triangle', 0.20, null, 0.27]
    ]);
  }

  playVictory() {
    this._playSequence([
      [523.25, 0.12, 'square', 0.15, null, 0.00],
      [659.25, 0.12, 'square', 0.15, null, 0.10],
      [783.99, 0.12, 'square', 0.16, null, 0.20],
      [1046.5, 0.22, 'square', 0.18, null, 0.30],
      [783.99, 0.12, 'square', 0.15, null, 0.52],
      [1046.5, 0.42, 'square', 0.20, null, 0.65]
    ]);
  }

  playStartBeep() {
    this._playSequence([
      [440,    0.11, 'square', 0.12, null, 0.00],
      [587.33, 0.11, 'square', 0.12, null, 0.09],
      [880,    0.22, 'square', 0.15, null, 0.18]
    ]);
  }

  playOverheat() {
    this.playTone(660, 0.16, 'sawtooth', 0.16, 280, 0.00);
    this.playTone(520, 0.22, 'sawtooth', 0.16, 190, 0.14);
  }

  /**
   * Покадровое обновление непрерывных каналов без накопления событий AudioParam в спящем состоянии.
   */
  update(speedRatio, isBraking, isOffRoad, isPlaying, revOnly = false, damageRatio = 0, isMisfiring = false) {
    if (!this.initialized || !this.ctx) return;

    if (this.muted || !isPlaying) {
      // Не спамим setTargetAtTime в уже усыплённый AudioContext (исключает утечку очереди автоматизации)
      if (this.ctx.state !== 'running') return;
      const wallMs = typeof performance !== 'undefined' ? (performance.now() || 1) : 1;
      if (this.silenceSinceMs === 0) {
        this._silenceContinuousChannels(this.ctx.currentTime, 0.05, true);
        this.silenceSinceMs = wallMs;
      } else if (wallMs - this.silenceSinceMs > 260) {
        this._suspendIfRunning();
      }
      return;
    }

    this._resumeIfNeeded();
    const now = this.ctx.currentTime;
    const safeSpeed = Number.isFinite(speedRatio) ? speedRatio : 0;
    const safeDamage = Number.isFinite(damageRatio) ? damageRatio : 0;

    if (revOnly) {
      const revClamped = MathUtil.clamp(safeSpeed, 0, 1);
      const baseFreq = 58 + revClamped * 145;
      this.engineOsc.frequency.setTargetAtTime(baseFreq, now, 0.05);
      this.engineSubOsc.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);
      this.engineFilter.frequency.setTargetAtTime(240 + revClamped * 360, now, 0.05);
      this.engineFilter.Q.setTargetAtTime(1.0, now, 0.05);
      this.engineGain.gain.setTargetAtTime(0.045 + revClamped * 0.04, now, 0.05);

      if (this._rattleActive) {
        this.damageRattleGain.gain.setTargetAtTime(0, now, 0.05);
        this._rattleActive = false;
      }
      if (this._brakeActive) {
        this.brakeGain.gain.setTargetAtTime(0, now, 0.04);
        this._brakeActive = false;
      }
      if (this._noiseActive) {
        this.noiseGain.gain.setTargetAtTime(0, now, 0.04);
        this._noiseActive = false;
      }
      return;
    }

    const absRatio = MathUtil.clamp(Math.abs(safeSpeed), 0, 1);
    const scaled = absRatio * 5;
    const gearFraction = scaled - Math.floor(scaled);
    const rpm = absRatio >= 0.96 ? 0.92 : (0.28 + gearFraction * 0.68);

    const dmgSeverity = MathUtil.clamp((safeDamage - 0.35) / 0.65, 0, 1);
    let roughPitchMult = 1.0;
    let roughGainMult = 1.0;

    if (dmgSeverity > 0) {
      const stutterWave = Math.sin(now * 31.0) * Math.sin(now * 13.7);
      const sputterPulse = isMisfiring || stutterWave < -0.52;
      const flutter = Math.sin(now * 44.0) * 0.045 * dmgSeverity;
      roughPitchMult = (sputterPulse ? (1.0 - 0.24 * dmgSeverity) : 1.0) + flutter;
      roughGainMult = sputterPulse ? (1.0 - 0.38 * dmgSeverity) : 1.0;
    }

    const baseFreq = Math.max(20, (48 + rpm * 125 + absRatio * 35) * roughPitchMult);
    this.engineOsc.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.engineSubOsc.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);

    const filterFreq = Math.max(60, (220 + rpm * 340) * (1.0 - dmgSeverity * 0.26));
    this.engineFilter.frequency.setTargetAtTime(filterFreq, now, 0.04);
    this.engineFilter.Q.setTargetAtTime(1.0 + dmgSeverity * 2.8, now, 0.05);
    this.engineGain.gain.setTargetAtTime((0.042 + absRatio * 0.052) * roughGainMult, now, 0.03);

    // Канал детонации и дребезга повреждённого двигателя
    if (dmgSeverity > 0.02) {
      const rattlePulse = 0.65 + 0.35 * Math.sin(now * 58.0);
      this.damageRattleOsc.frequency.setTargetAtTime(baseFreq * 0.51, now, 0.03);
      this.damageKnockOsc.frequency.setTargetAtTime(baseFreq * 1.49, now, 0.03);
      this.damageBandpass.frequency.setTargetAtTime(480 + rpm * 620, now, 0.04);
      this.damageRattleGain.gain.setTargetAtTime(dmgSeverity * (0.020 + absRatio * 0.034) * rattlePulse, now, 0.03);
      this._rattleActive = true;
    } else if (this._rattleActive) {
      this.damageRattleGain.gain.setTargetAtTime(0, now, 0.05);
      this._rattleActive = false;
    }

    // Шум гравия при выезде на обочину
    if (isOffRoad && absRatio > 0.03) {
      const gravelBrakeBoost = isBraking && absRatio > 0.05 ? 1.28 : 1.0;
      const targetNoise = Math.min(0.082, 0.06 * Math.min(1, absRatio * 2.2) * gravelBrakeBoost);
      this.noiseFilter.frequency.setTargetAtTime(isBraking && absRatio > 0.05 ? 520 : 460, now, 0.05);
      this.noiseGain.gain.setTargetAtTime(targetNoise, now, 0.05);
      this._noiseActive = true;
    } else if (this._noiseActive) {
      this.noiseFilter.frequency.setTargetAtTime(460, now, 0.05);
      this.noiseGain.gain.setTargetAtTime(0, now, 0.05);
      this._noiseActive = false;
    }

    // Визг шин при торможении на асфальте
    if (!isOffRoad && isBraking && absRatio > 0.05) {
      const skidFreq = 320 + absRatio * 230;
      this.brakeOsc1.frequency.setTargetAtTime(skidFreq, now, 0.04);
      this.brakeOsc2.frequency.setTargetAtTime(skidFreq * 1.07, now, 0.04);
      this.brakeFilter.frequency.setTargetAtTime(680 + absRatio * 520, now, 0.04);
      this.brakeGain.gain.setTargetAtTime(0.036 * Math.min(1, absRatio * 1.35), now, 0.04);
      this._brakeActive = true;
    } else if (this._brakeActive) {
      this.brakeGain.gain.setTargetAtTime(0, now, 0.04);
      this._brakeActive = false;
    }
  }
}

export const audio = new RetroAudioEngine();