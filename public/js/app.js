import {
  LFO_SHAPES,
  VOCODER_WAVEFORMS,
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_ATMOSPHERE_SETTINGS,
  DEFAULT_VOICE_TRANSFORM,
  DEFAULT_VOCODER,
  DEFAULT_SWITCHES,
  BUILTIN_PRESETS,
  VOICE_TRANSFORM_PRESETS,
  MODULE_DESCRIPTIONS,
  cloneSettings
} from './constants.js';
import { decodeAudioArrayBuffer, processAudioBuffer } from './audioProcessor.js';
import { LiveAudioEngine } from './liveEngine.js';

// =====================================================
// APPLICATION STATE
// =====================================================
const state = {
  sourceBlob: null,
  sourceBuffer: null,       // оригинальный чистый AudioBuffer
  transformedBuffer: null,  // AudioBuffer после FFmpeg Rubberband (или null)
  transformedKey: null,     // кэш-ключ текущей трансформации
  sourceName: '',
  audio: cloneSettings(DEFAULT_AUDIO_SETTINGS),
  atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
  voiceTransform: cloneSettings(DEFAULT_VOICE_TRANSFORM),
  vocoder: cloneSettings(DEFAULT_VOCODER),
  switches: { ...DEFAULT_SWITCHES },
  activePresetId: 'clean_droid',
  userPresets: [],
  history: [],
  ffmpegReady: false,
  isTransforming: false,
  isProcessing: false,
  playingSource: null, // null | 'LIVE' | historyItem.id
  monitorMode: 'WET',  // 'WET' | 'DRY'
  loopEnabled: true,
  isRecording: false
};

// Live engine (для мгновенного прослушивания при кручении ползунков)
const liveEngine = new LiveAudioEngine();

// Отдельный плеер для сохранённых WAV-файлов из архива
let archiveCtx = null;
let archiveAnalyser = null;
let archiveSourceNode = null;

// FFmpeg transform request control
let transformAbort = null;
let pendingTransformPromise = null;

// Microphone recording
let mediaRecorder = null;
let recordedChunks = [];

// Slider registry
const sliderControls = new Map();

// DOM references
const el = {
  serverStatusText: document.getElementById('serverStatusText'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  sourceInfo: document.getElementById('sourceInfo'),
  sourceFileName: document.getElementById('sourceFileName'),
  sourceFileDetails: document.getElementById('sourceFileDetails'),
  btnRecordMic: document.getElementById('btnRecordMic'),
  livePanel: document.getElementById('livePanel'),
  btnLivePlay: document.getElementById('btnLivePlay'),
  liveProgressBar: document.getElementById('liveProgressBar'),
  liveProgressFill: document.getElementById('liveProgressFill'),
  liveTimeLabel: document.getElementById('liveTimeLabel'),
  btnModeWet: document.getElementById('btnModeWet'),
  btnModeDry: document.getElementById('btnModeDry'),
  chkLoop: document.getElementById('chkLoop'),
  sliderWetDry: document.getElementById('sliderWetDry'),
  wetDryValue: document.getElementById('wetDryValue'),
  btnProcess: document.getElementById('btnProcess'),
  errorBox: document.getElementById('errorBox'),
  historyList: document.getElementById('historyList'),
  btnClearHistory: document.getElementById('btnClearHistory'),
  intelText: document.getElementById('intelText'),
  visualizerCanvas: document.getElementById('visualizerCanvas'),
  visualizerLabel: document.getElementById('visualizerLabel'),
  meterRmsFill: document.getElementById('meterRmsFill'),
  meterPeakFill: document.getElementById('meterPeakFill'),
  meterPeakHold: document.getElementById('meterPeakHold'),
  meterPeakDb: document.getElementById('meterPeakDb'),
  meterRmsDb: document.getElementById('meterRmsDb'),
  meterClipLed: document.getElementById('meterClipLed'),
  presetsContainer: document.getElementById('presetsContainer'),
  btnSavePreset: document.getElementById('btnSavePreset'),
  btnExportPreset: document.getElementById('btnExportPreset'),
  btnImportPreset: document.getElementById('btnImportPreset'),
  presetFileInput: document.getElementById('presetFileInput'),
  cardTransform: document.getElementById('cardTransform'),
  toggleTransform: document.getElementById('toggleTransform'),
  vtAutoNote: document.getElementById('vtAutoNote'),
  vtPresetsRow: document.getElementById('vtPresetsRow'),
  slidersTransform: document.getElementById('slidersTransform'),
  chkPodcastClean: document.getElementById('chkPodcastClean'),
  cardVocoder: document.getElementById('cardVocoder'),
  toggleVocoder: document.getElementById('toggleVocoder'),
  vocoderWaves: document.getElementById('vocoderWaves'),
  slidersVocoder: document.getElementById('slidersVocoder'),
  cardCharacter: document.getElementById('cardCharacter'),
  toggleCharacter: document.getElementById('toggleCharacter'),
  slidersCharacter: document.getElementById('slidersCharacter'),
  cardDsp: document.getElementById('cardDsp'),
  toggleDsp: document.getElementById('toggleDsp'),
  slidersDsp: document.getElementById('slidersDsp'),
  cardLfo: document.getElementById('cardLfo'),
  toggleLfo: document.getElementById('toggleLfo'),
  lfoBody: document.getElementById('lfoBody'),
  lfoShapes: document.getElementById('lfoShapes'),
  slidersLfo: document.getElementById('slidersLfo'),
  lfoTargets: document.getElementById('lfoTargets'),
  lfoMonitorFill: document.getElementById('lfoMonitorFill'),
  cardAtmosphere: document.getElementById('cardAtmosphere'),
  toggleAtmosphere: document.getElementById('toggleAtmosphere'),
  slidersAtmosphere: document.getElementById('slidersAtmosphere'),
  chkSquelch: document.getElementById('chkSquelch'),
  chkVoiceGate: document.getElementById('chkVoiceGate')
};

// =====================================================
// SLIDER DEFINITIONS
// =====================================================
const TRANSFORM_SLIDERS = [
  { id: 'vt.pitch', label: 'Pitch (Высота, без замедления)', min: -12, max: 12, step: 0.5, unit: ' st', defaultValue: 0, commitOnly: true },
  { id: 'vt.formant', label: 'Formant (Тембр / Пол)', min: -12, max: 12, step: 0.5, unit: ' st', defaultValue: 0, commitOnly: true },
  { id: 'vt.tempo', label: 'Tempo (Скорость, без тона)', min: 0.6, max: 1.6, step: 0.05, unit: 'x', defaultValue: 1.0, commitOnly: true },
  { id: 'vt.chest', label: 'Chest / Baritone (Грудная глубина)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'vt.weight', label: 'Voice Weight (+ Плотность / - Воздух)', min: -1, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'vt.grit', label: 'Throat Grit (Фактура связок)', min: 0, max: 1, step: 0.01, defaultValue: 0 }
];

const VOCODER_SLIDERS = [
  { id: 'voc.freq', label: 'Carrier Pitch (Нота синтезатора)', min: 55, max: 260, step: 1, unit: ' Hz', defaultValue: 110 },
  { id: 'voc.formant', label: 'Band Shift (Сдвиг полос)', min: -1, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'voc.unvoiced', label: 'Unvoiced (Чёткость шипящих)', min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
  { id: 'voc.mix', label: 'Vocoder Mix (Баланс вокодера)', min: 0, max: 1, step: 0.01, defaultValue: 0.9 }
];

const VOCODER_WAVE_LABELS = {
  chord: 'Chord',
  sawtooth: 'Saw',
  square: 'Square',
  noise: 'Noise'
};

const CHARACTER_SLIDERS = [
  { id: 'ghost.formant', label: 'Formant EQ (Резонанс формант)', min: -1, max: 1, step: 0.01, defaultValue: 0, lfoTarget: 'formant', lfoScale: 0.6 },
  { id: 'ghost.bitcrush', label: 'Bitcrush (Пикселизация)', min: 0, max: 1, step: 0.01, defaultValue: 0, lfoTarget: 'bitcrush', lfoScale: 0.5 },
  { id: 'ghost.metallicRes', label: 'Metallic Res (Металл. резонанс)', min: 0, max: 1, step: 0.01, defaultValue: 0, lfoTarget: 'metallic', lfoScale: 0.5 },
  { id: 'ghost.layering', label: 'Ghost Layering (Хор теней)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'ghost.jitter', label: 'Spectral Jitter (Дрожание спектра)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'ghost.whisper', label: 'Whisper Overlay (Шёпот / Придыхание)', min: 0, max: 1, step: 0.01, defaultValue: 0 }
];

const DSP_SLIDERS = [
  { id: 'audio.ringModFreq', label: 'Robot Carrier Freq (Модуляция робота)', min: 0, max: 260, step: 1, unit: ' Hz', defaultValue: 0, zeroLabel: 'OFF' },
  { id: 'audio.monotone', label: 'Monotone Robot (Монотонный робот)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'audio.monotoneFreq', label: 'Monotone Pitch (Нота робота)', min: 65, max: 240, step: 1, unit: ' Hz', defaultValue: 120, onReleaseOnly: true },
  { id: 'audio.speed', label: 'Tape Speed (Темп + Тон)', min: 0.5, max: 2.0, step: 0.05, unit: 'x', defaultValue: 1.0 },
  { id: 'audio.pitch', label: 'Tape Pitch (Сдвиг высоты)', min: -2400, max: 1200, step: 50, unit: ' ct', defaultValue: 0, lfoTarget: 'pitch', lfoScale: 600 },
  { id: 'audio.distortion', label: 'Distortion (Перегруз)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'audio.lowPass', label: 'Low-Pass Filter (Срез верхов)', min: 0, max: 1, step: 0.01, defaultValue: 0, lfoTarget: 'lowPass', lfoScale: 0.5 },
  { id: 'audio.stutter', label: 'Stutter (Заикание)', min: 0, max: 1, step: 0.01, defaultValue: 0, lfoTarget: 'stutter', lfoScale: 0.5 },
  { id: 'audio.shortCircuit', label: 'Short Circuit (Обрывы сигнала)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'audio.reverb', label: 'Reverb (Реверберация)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'audio.spatialPan', label: 'Spatial Pan (Панорама Л/П)', min: -1, max: 1, step: 0.05, defaultValue: 0 }
];

const LFO_SLIDERS = [
  { id: 'lfo.rate', label: 'Rate (Скорость)', min: 0.1, max: 15, step: 0.1, unit: ' Hz', defaultValue: 1.0 },
  { id: 'lfo.depth', label: 'Master Depth (Глубина)', min: 0, max: 1, step: 0.01, defaultValue: 0.5 }
];

const ATMOSPHERE_SLIDERS = [
  { id: 'atmos.wastelandEcho', label: 'Wasteland Echo (Эхо бункера)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'atmos.radio', label: 'Radio Band (Рация)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'atmos.static', label: 'Static Noise (Радиошум)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'atmos.wind', label: 'Wind Force (Ветер)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'atmos.rumble', label: 'Sub Rumble (Низкий гул)', min: 0, max: 1, step: 0.01, defaultValue: 0 },
  { id: 'atmos.radiation', label: 'Radiation (Счётчик Гейгера)', min: 0, max: 1, step: 0.01, defaultValue: 0 }
];

const LFO_TARGET_LABELS = {
  pitch: 'Pitch',
  lowPass: 'Low-Pass',
  stutter: 'Stutter',
  formant: 'Formant',
  metallic: 'Metallic',
  bitcrush: 'Bitcrush',
  wetDry: 'Wet/Dry'
};

// =====================================================
// HELPERS
// =====================================================
function getValueByPath(id) {
  if (id === 'audio.ringModFreq') {
    return state.audio.ringMod ? (state.audio.ringModFreq || 75) : 0;
  }
  const [group, key] = id.split('.');
  if (group === 'audio') return state.audio[key];
  if (group === 'ghost') return state.audio.ghost[key];
  if (group === 'lfo') return state.audio.lfo[key];
  if (group === 'atmos') return state.atmosphere[key];
  if (group === 'vt') return state.voiceTransform[key];
  if (group === 'voc') return state.vocoder[key];
  return 0;
}

function setValueByPath(id, value) {
  if (id === 'audio.ringModFreq') {
    state.audio.ringMod = value > 0;
    state.audio.ringModFreq = value > 0 ? value : 0;
    return;
  }
  const [group, key] = id.split('.');
  if (group === 'audio') state.audio[key] = value;
  else if (group === 'ghost') state.audio.ghost[key] = value;
  else if (group === 'lfo') state.audio.lfo[key] = value;
  else if (group === 'atmos') state.atmosphere[key] = value;
  else if (group === 'vt') state.voiceTransform[key] = value;
  else if (group === 'voc') state.vocoder[key] = value;
}

function formatNumber(val, step, unit = '', zeroLabel = null) {
  const num = Number(val);
  if (zeroLabel && num === 0) return zeroLabel;
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const prefix = unit === ' st' && num > 0 ? '+' : '';
  return `${prefix}${num.toFixed(decimals)}${unit}`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec)) return '0.0s';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return m > 0 ? `${m}:${s}` : `${sec.toFixed(1)}s`;
}

function showError(msg) {
  if (!msg) {
    el.errorBox.textContent = '';
    el.errorBox.classList.add('hidden');
  } else {
    el.errorBox.textContent = msg;
    el.errorBox.classList.remove('hidden');
  }
}

function needsServerTransform() {
  if (!state.switches.transform) return false;
  const vt = state.voiceTransform;
  return (
    Math.abs(vt.pitch) > 0.01 ||
    Math.abs(vt.formant) > 0.01 ||
    Math.abs(vt.tempo - 1.0) > 0.005 ||
    Boolean(vt.podcastClean)
  );
}

function getTransformCacheKey() {
  const vt = state.voiceTransform;
  return `${state.sourceName}|${vt.pitch}|${vt.formant}|${vt.tempo}|${vt.podcastClean ? 1 : 0}`;
}

function getEffectiveFxBuffer() {
  if (needsServerTransform() && state.transformedBuffer) {
    return state.transformedBuffer;
  }
  return state.sourceBuffer;
}

function pushSettingsToLiveEngine() {
  if (liveEngine.isPlaying) {
    liveEngine.applySettings(state.audio, state.atmosphere, state.switches, false, state.voiceTransform, state.vocoder);
  }
}

function updateTransformBadge() {
  if (!el.vtAutoNote) return;
  if (!state.ffmpegReady) {
    el.vtAutoNote.textContent = 'FFmpeg с фильтром rubberband не найден на сервере';
  } else if (state.isTransforming) {
    el.vtAutoNote.textContent = 'FFmpeg обрабатывает звук...';
  } else {
    el.vtAutoNote.textContent = 'Обновляется автоматически после отпускания ползунка';
  }
}

function updateActionButtons() {
  const hasFile = Boolean(state.sourceBuffer);
  const isLive = state.playingSource === 'LIVE';

  el.livePanel.classList.toggle('disabled', !hasFile);
  el.livePanel.classList.toggle('playing', isLive);
  el.btnLivePlay.disabled = !hasFile;
  el.btnLivePlay.classList.toggle('playing', isLive);
  el.btnLivePlay.textContent = isLive
    ? '■ ОСТАНОВИТЬ LIVE'
    : '▶ СЛУШАТЬ LIVE (В РЕАЛЬНОМ ВРЕМЕНИ)';

  el.btnModeWet.classList.toggle('active', state.monitorMode === 'WET');
  el.btnModeDry.classList.toggle('active', state.monitorMode === 'DRY');
  el.btnModeDry.classList.toggle('dry-active', state.monitorMode === 'DRY');

  const wetPct = Math.round((state.audio.wetDry ?? 1.0) * 100);
  el.sliderWetDry.value = String(wetPct);
  el.wetDryValue.textContent = state.monitorMode === 'DRY'
    ? 'SOLO DRY (0%)'
    : `${wetPct}% WET`;
  el.sliderWetDry.closest('.wetdry-box')?.classList.toggle('dry-bypass', state.monitorMode === 'DRY');

  el.btnProcess.disabled = !hasFile || state.isProcessing;
  el.btnProcess.textContent = state.isProcessing
    ? 'РЕНДЕРИНГ WAV...'
    : '↓ СОХРАНИТЬ В АРХИВ (RENDER WAV)';

  updateTransformBadge();

  if (!state.playingSource) {
    el.visualizerLabel.textContent = hasFile
      ? 'READY // НАЖМИТЕ «СЛУШАТЬ LIVE» ИЛИ SPACE'
      : 'IDLE // ЗАГРУЗИТЕ АУДИОФАЙЛ';
  } else if (state.playingSource === 'LIVE') {
    const modeTag = state.monitorMode === 'DRY' ? 'ORIGINAL (DRY)' : `LIVE FX (${wetPct}% WET)`;
    el.visualizerLabel.textContent = `${modeTag} // ${state.sourceName}`;
  } else {
    const item = state.history.find((h) => h.id === state.playingSource);
    el.visualizerLabel.textContent = item
      ? `ARCHIVE WAV // ${item.presetTag.toUpperCase()}`
      : 'PLAYING ARCHIVE';
  }
}

// =====================================================
// AUTOMATIC FFMPEG VOICE TRANSFORM SYNC
// =====================================================
async function syncVoiceTransform() {
  if (!state.sourceBlob || !state.sourceBuffer) return;

  // Если модуль выключен или все значения в нуле — мгновенно возвращаемся к исходнику
  if (!needsServerTransform()) {
    if (transformAbort) {
      transformAbort.abort();
      transformAbort = null;
    }
    state.isTransforming = false;
    updateTransformBadge();
    if (liveEngine.isPlaying && liveEngine.baseBuffer !== state.sourceBuffer) {
      liveEngine.swapSourceBuffer(state.sourceBuffer, state.sourceBuffer);
    }
    return;
  }

  if (!state.ffmpegReady) {
    showError('FFmpeg с фильтром rubberband недоступен на сервере.');
    return;
  }

  const key = getTransformCacheKey();
  if (state.transformedKey === key && state.transformedBuffer) {
    updateTransformBadge();
    if (liveEngine.isPlaying && liveEngine.baseBuffer !== state.transformedBuffer) {
      liveEngine.swapSourceBuffer(state.transformedBuffer, state.sourceBuffer);
    }
    return;
  }

  if (transformAbort) {
    transformAbort.abort();
  }
  const controller = new AbortController();
  transformAbort = controller;

  state.isTransforming = true;
  showError(null);
  updateTransformBadge();

  const vt = state.voiceTransform;
  const params = new URLSearchParams({
    pitch: String(vt.pitch),
    formant: String(vt.formant),
    tempo: String(vt.tempo),
    clean: vt.podcastClean ? '1' : '0'
  });

  const promise = (async () => {
    try {
      const res = await fetch(`/api/transform?${params.toString()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(state.sourceName || 'input.wav')
        },
        body: state.sourceBlob,
        signal: controller.signal
      });

      if (!res.ok) {
        let errText = `HTTP ${res.status}`;
        try {
          const data = await res.json();
          if (data.error) errText = data.error;
        } catch { /* ignore */ }
        throw new Error(errText);
      }

      const wavArrayBuffer = await res.arrayBuffer();
      if (controller.signal.aborted) return;

      const decoded = await decodeAudioArrayBuffer(wavArrayBuffer);
      if (controller.signal.aborted) return;

      state.transformedBuffer = decoded;
      state.transformedKey = key;

      if (liveEngine.isPlaying) {
        liveEngine.swapSourceBuffer(getEffectiveFxBuffer(), state.sourceBuffer);
      }
    } catch (err) {
      if (err.name === 'AbortError') return;
      showError(`Ошибка Voice Transform (FFmpeg): ${err.message}`);
    } finally {
      if (transformAbort === controller) {
        transformAbort = null;
        state.isTransforming = false;
        updateTransformBadge();
      }
    }
  })();

  pendingTransformPromise = promise;
  return promise;
}

// =====================================================
// BUILD SLIDER CONTROLS
// =====================================================
function createSliderElement(def) {
  const row = document.createElement('div');
  row.className = 'slider-row';

  const top = document.createElement('div');
  top.className = 'slider-top';

  const label = document.createElement('label');
  label.className = 'slider-label';
  label.htmlFor = `sl_${def.id}`;
  label.textContent = def.label;

  const modTag = document.createElement('span');
  modTag.className = 'mod-tag hidden';
  modTag.textContent = '[MOD]';
  label.appendChild(modTag);

  const valSpan = document.createElement('span');
  valSpan.className = 'slider-val';

  top.appendChild(label);
  top.appendChild(valSpan);

  const trackWrap = document.createElement('div');
  trackWrap.className = 'slider-track-wrap';

  const marker = document.createElement('div');
  marker.className = 'slider-lfo-marker';

  const input = document.createElement('input');
  input.id = `sl_${def.id}`;
  input.type = 'range';
  input.min = String(def.min);
  input.max = String(def.max);
  input.step = String(def.step);
  input.value = String(getValueByPath(def.id));
  const defaultVal = def.defaultValue !== undefined ? def.defaultValue : 0;
  input.title = `Двойной клик — сброс в ${formatNumber(defaultVal, def.step, def.unit || '', def.zeroLabel)}`;

  const resetToDefault = () => {
    setValueByPath(def.id, defaultVal);
    input.value = String(defaultVal);
    valSpan.textContent = formatNumber(defaultVal, def.step, def.unit || '', def.zeroLabel);
    state.activePresetId = null;
    renderPresets();
    renderVtPresets();
    if (def.commitOnly) {
      syncVoiceTransform();
    } else {
      pushSettingsToLiveEngine();
    }
  };

  input.addEventListener('dblclick', resetToDefault);
  label.addEventListener('dblclick', resetToDefault);
  label.title = input.title;

  input.addEventListener('input', () => {
    const num = parseFloat(input.value);
    setValueByPath(def.id, num);
    valSpan.textContent = formatNumber(num, def.step, def.unit || '', def.zeroLabel);
    state.activePresetId = null;
    renderPresets();
    renderVtPresets();

    if (def.id.startsWith('vt.') && !def.commitOnly && !state.switches.transform) {
      state.switches.transform = true;
      updateModuleCard(el.cardTransform, el.toggleTransform, true);
      updateTransformBadge();
    }
    if (def.id.startsWith('voc.') && !state.switches.vocoder) {
      state.switches.vocoder = true;
      updateModuleCard(el.cardVocoder, el.toggleVocoder, true);
    }

    if (!def.commitOnly && !def.onReleaseOnly && def.id !== 'audio.stutter') {
      pushSettingsToLiveEngine();
    }
  });

  if (def.commitOnly) {
    input.addEventListener('change', () => {
      if (!state.switches.transform) {
        state.switches.transform = true;
        syncUI();
      }
      syncVoiceTransform();
    });
  } else if (def.onReleaseOnly || def.id === 'audio.stutter') {
    input.addEventListener('change', () => {
      pushSettingsToLiveEngine();
    });
  }

  trackWrap.appendChild(marker);
  trackWrap.appendChild(input);

  row.appendChild(top);
  row.appendChild(trackWrap);

  sliderControls.set(def.id, { def, input, valSpan, marker, modTag });
  valSpan.textContent = formatNumber(getValueByPath(def.id), def.step, def.unit || '', def.zeroLabel);
  return row;
}

function renderVtPresets() {
  el.vtPresetsRow.innerHTML = '';
  const vt = state.voiceTransform;

  for (const p of VOICE_TRANSFORM_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isMatch =
      Math.abs(vt.pitch - p.pitch) < 0.01 &&
      Math.abs(vt.formant - p.formant) < 0.01 &&
      Math.abs(vt.tempo - p.tempo) < 0.01 &&
      Math.abs((vt.chest || 0) - (p.chest || 0)) < 0.02 &&
      Math.abs((vt.weight || 0) - (p.weight || 0)) < 0.02 &&
      Math.abs((vt.grit || 0) - (p.grit || 0)) < 0.02;
    btn.className = `vt-preset-btn ${isMatch ? 'active' : ''}`;
    btn.textContent = p.name;
    btn.addEventListener('click', () => {
      state.voiceTransform.pitch = p.pitch;
      state.voiceTransform.formant = p.formant;
      state.voiceTransform.tempo = p.tempo;
      state.voiceTransform.chest = p.chest || 0;
      state.voiceTransform.weight = p.weight || 0;
      state.voiceTransform.grit = p.grit || 0;
      if (p.id !== 'vt_reset') {
        state.switches.transform = true;
      }
      syncUI();
      renderVtPresets();
      pushSettingsToLiveEngine();
      syncVoiceTransform();
    });
    el.vtPresetsRow.appendChild(btn);
  }
}

function mountAllControls() {
  TRANSFORM_SLIDERS.forEach((d) => el.slidersTransform.appendChild(createSliderElement(d)));
  VOCODER_SLIDERS.forEach((d) => el.slidersVocoder.appendChild(createSliderElement(d)));
  CHARACTER_SLIDERS.forEach((d) => el.slidersCharacter.appendChild(createSliderElement(d)));
  DSP_SLIDERS.forEach((d) => el.slidersDsp.appendChild(createSliderElement(d)));
  LFO_SLIDERS.forEach((d) => el.slidersLfo.appendChild(createSliderElement(d)));
  ATMOSPHERE_SLIDERS.forEach((d) => el.slidersAtmosphere.appendChild(createSliderElement(d)));

  renderVtPresets();

  Object.entries(VOCODER_WAVE_LABELS).forEach(([wave, label]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'shape-btn';
    btn.dataset.wave = wave;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      state.vocoder.waveform = wave;
      if (!state.switches.vocoder) state.switches.vocoder = true;
      syncUI();
      pushSettingsToLiveEngine();
    });
    el.vocoderWaves.appendChild(btn);
  });

  Object.values(LFO_SHAPES).forEach((shape) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'shape-btn';
    btn.dataset.shape = shape;
    btn.textContent = shape;
    btn.addEventListener('click', () => {
      state.audio.lfo.shape = shape;
      syncUI();
      pushSettingsToLiveEngine();
    });
    el.lfoShapes.appendChild(btn);
  });

  Object.entries(LFO_TARGET_LABELS).forEach(([target, title]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'target-chip';
    btn.dataset.target = target;
    btn.textContent = title;
    btn.addEventListener('click', () => {
      state.audio.lfo.targets[target] = !state.audio.lfo.targets[target];
      syncUI();
      pushSettingsToLiveEngine();
    });
    el.lfoTargets.appendChild(btn);
  });
}

function syncUI() {
  for (const [id, ctrl] of sliderControls.entries()) {
    const val = getValueByPath(id);
    ctrl.input.value = String(val);
    ctrl.valSpan.textContent = formatNumber(val, ctrl.def.step, ctrl.def.unit || '', ctrl.def.zeroLabel);

    const lfoActive = Boolean(
      state.audio.lfo.enabled &&
      ctrl.def.lfoTarget &&
      state.audio.lfo.targets[ctrl.def.lfoTarget]
    );
    ctrl.modTag.classList.toggle('hidden', !lfoActive);
    if (!lfoActive) {
      ctrl.marker.style.display = 'none';
    }
  }

  el.chkPodcastClean.checked = Boolean(state.voiceTransform.podcastClean);
  el.chkSquelch.checked = Boolean(state.atmosphere.squelch);
  el.chkVoiceGate.checked = Boolean(state.atmosphere.voiceGate);

  updateModuleCard(el.cardTransform, el.toggleTransform, state.switches.transform);
  updateModuleCard(el.cardVocoder, el.toggleVocoder, state.switches.vocoder);
  updateModuleCard(el.cardCharacter, el.toggleCharacter, state.switches.character);
  updateModuleCard(el.cardDsp, el.toggleDsp, state.switches.dsp);
  updateModuleCard(el.cardAtmosphere, el.toggleAtmosphere, state.switches.atmosphere);

  el.vocoderWaves.querySelectorAll('.shape-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.wave === state.vocoder.waveform);
  });

  const lfoOn = Boolean(state.audio.lfo.enabled);
  el.cardLfo.classList.toggle('active', lfoOn);
  el.toggleLfo.classList.toggle('active', lfoOn);
  el.toggleLfo.textContent = lfoOn ? 'ACTIVE' : 'BYPASS';
  el.lfoBody.classList.toggle('disabled', !lfoOn);

  el.lfoShapes.querySelectorAll('.shape-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.shape === state.audio.lfo.shape);
  });

  el.lfoTargets.querySelectorAll('.target-chip').forEach((btn) => {
    const t = btn.dataset.target;
    btn.classList.toggle('active', Boolean(state.audio.lfo.targets[t]));
  });

  renderVtPresets();
  updateActionButtons();
}

function updateModuleCard(card, btn, isActive) {
  card.classList.toggle('active', isActive);
  btn.classList.toggle('active', isActive);
  btn.textContent = isActive ? 'ACTIVE' : 'BYPASS';
}

// =====================================================
// PRESETS
// =====================================================
function getAllPresets() {
  return [...BUILTIN_PRESETS, ...state.userPresets];
}

function applyPreset(preset) {
  state.audio = cloneSettings({
    ...DEFAULT_AUDIO_SETTINGS,
    ...preset.audio,
    ghost: { ...DEFAULT_AUDIO_SETTINGS.ghost, ...(preset.audio.ghost || {}) },
    lfo: {
      ...DEFAULT_AUDIO_SETTINGS.lfo,
      ...(preset.audio.lfo || {}),
      targets: { ...DEFAULT_AUDIO_SETTINGS.lfo.targets, ...(preset.audio.lfo?.targets || {}) }
    }
  });
  state.atmosphere = cloneSettings({
    ...DEFAULT_ATMOSPHERE_SETTINGS,
    ...preset.atmosphere
  });
  state.voiceTransform = cloneSettings({
    ...DEFAULT_VOICE_TRANSFORM,
    ...(preset.voiceTransform || {})
  });
  state.vocoder = cloneSettings({
    ...DEFAULT_VOCODER,
    ...(preset.vocoder || {})
  });
  state.switches = preset.switches
    ? { ...DEFAULT_SWITCHES, ...preset.switches }
    : { ...DEFAULT_SWITCHES };
  state.activePresetId = preset.id;

  if (state.monitorMode === 'DRY' && preset.id !== 'clean') {
    state.monitorMode = 'WET';
    liveEngine.setMonitorMode('WET');
  }

  syncUI();
  renderPresets();
  pushSettingsToLiveEngine();
  syncVoiceTransform();
}

function renderPresets() {
  el.presetsContainer.innerHTML = '';
  for (const preset of getAllPresets()) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `preset-btn ${state.activePresetId === preset.id ? 'selected' : ''}`;

    const nameSpan = document.createElement('span');
    nameSpan.textContent = preset.name;
    btn.appendChild(nameSpan);

    btn.addEventListener('click', () => applyPreset(preset));

    if (preset.isCustom) {
      const del = document.createElement('span');
      del.className = 'preset-del';
      del.textContent = '×';
      del.title = 'Удалить пресет';
      del.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await deleteUserPreset(preset.id);
      });
      btn.appendChild(del);
    }

    el.presetsContainer.appendChild(btn);
  }
}

async function fetchUserPresets() {
  try {
    const res = await fetch('/api/presets');
    if (!res.ok) return;
    const data = await res.json();
    state.userPresets = Array.isArray(data.presets) ? data.presets : [];
    renderPresets();
  } catch { /* ignore */ }
}

async function saveCurrentPreset() {
  const name = window.prompt('Название пресета (сохранится отдельным .json файлом в папке presets/):', 'Мой Голос');
  if (!name || !name.trim()) return;

  try {
    const res = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name.trim(),
        audio: state.audio,
        atmosphere: state.atmosphere,
        voiceTransform: state.voiceTransform,
        vocoder: state.vocoder,
        switches: state.switches
      })
    });
    if (!res.ok) throw new Error('Не удалось сохранить пресет');
    const data = await res.json();
    state.userPresets = data.presets || [];
    state.activePresetId = data.preset?.id || null;
    renderPresets();
  } catch (err) {
    showError(`Ошибка сохранения пресета: ${err.message}`);
  }
}

function exportCurrentPresetJson() {
  const active = getAllPresets().find((p) => p.id === state.activePresetId);
  const defaultName = active ? active.name : 'Custom Preset';
  const name = window.prompt('Имя экспортируемого пресета (.json):', defaultName);
  if (!name || !name.trim()) return;

  const slug = name.trim().toLowerCase().replace(/[^a-z0-9а-яё_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'preset';
  const payload = {
    id: slug,
    name: name.trim(),
    audio: state.audio,
    atmosphere: state.atmosphere,
    voiceTransform: state.voiceTransform,
    vocoder: state.vocoder,
    switches: state.switches
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importPresetJsonFile(file) {
  showError(null);
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !parsed.audio || !parsed.atmosphere) {
      throw new Error('Файл не похож на пресет Broken Robot Studio (нет полей audio/atmosphere)');
    }

    const name = String(parsed.name || file.name.replace(/\.json$/i, '')).trim();
    const res = await fetch('/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: parsed.id,
        name,
        audio: parsed.audio,
        atmosphere: parsed.atmosphere,
        voiceTransform: parsed.voiceTransform || DEFAULT_VOICE_TRANSFORM,
        vocoder: parsed.vocoder || DEFAULT_VOCODER,
        switches: parsed.switches || DEFAULT_SWITCHES
      })
    });

    if (res.ok) {
      const data = await res.json();
      state.userPresets = data.presets || [];
      renderPresets();
      if (data.preset) {
        applyPreset(data.preset);
        return;
      }
    }

    // Фоллбэк: просто применить без сохранения на сервер
    applyPreset({
      id: parsed.id || `imported_${Date.now()}`,
      name,
      audio: parsed.audio,
      atmosphere: parsed.atmosphere,
      voiceTransform: parsed.voiceTransform || DEFAULT_VOICE_TRANSFORM,
      vocoder: parsed.vocoder || DEFAULT_VOCODER,
      switches: parsed.switches || DEFAULT_SWITCHES
    });
  } catch (err) {
    showError(`Ошибка импорта пресета: ${err.message}`);
  }
}

async function deleteUserPreset(id) {
  try {
    const res = await fetch(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    state.userPresets = data.presets || [];
    if (state.activePresetId === id) state.activePresetId = null;
    renderPresets();
  } catch (err) {
    showError(`Ошибка удаления пресета: ${err.message}`);
  }
}

// =====================================================
// AUDIO FILE LOADING & MICROPHONE
// =====================================================
async function loadAudioFromBlob(blob, displayName) {
  showError(null);
  stopAllPlayback();

  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await decodeAudioArrayBuffer(arrayBuffer);

    state.sourceBlob = blob;
    state.sourceBuffer = audioBuffer;
    state.transformedBuffer = null;
    state.transformedKey = null;
    state.sourceName = displayName;

    el.sourceFileName.textContent = displayName;
    const chLabel = audioBuffer.numberOfChannels === 1 ? 'Mono' : `${audioBuffer.numberOfChannels}ch`;
    el.sourceFileDetails.textContent = `${formatDuration(audioBuffer.duration)} • ${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz • ${chLabel}`;
    el.sourceInfo.classList.remove('hidden');

    el.liveProgressFill.style.width = '0%';
    el.liveTimeLabel.textContent = `0.0s / ${formatDuration(audioBuffer.duration)}`;

    updateActionButtons();

    // Если Voice Transform уже активен (например выбран пресет «Девочка → Мальчик»), сразу подготовим трансформированный буфер
    if (needsServerTransform()) {
      syncVoiceTransform();
    }
  } catch (err) {
    showError(`Не удалось декодировать аудиофайл: ${err.message || 'неподдерживаемый формат'}`);
  }
}

async function toggleMicRecording() {
  if (state.isRecording && mediaRecorder) {
    mediaRecorder.stop();
    return;
  }

  showError(null);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError('Запись с микрофона недоступна в этом браузере.');
    return;
  }

  try {
    stopAllPlayback();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);

    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) recordedChunks.push(ev.data);
    };

    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      state.isRecording = false;
      el.btnRecordMic.classList.remove('recording');
      el.btnRecordMic.textContent = '● REC MIC [R]';

      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
      await loadAudioFromBlob(blob, `mic_${stamp}.webm`);
    };

    mediaRecorder.start();
    state.isRecording = true;
    el.btnRecordMic.classList.add('recording');
    el.btnRecordMic.textContent = '■ STOP REC [R]';
  } catch (err) {
    showError(`Доступ к микрофону отклонён: ${err.message}`);
  }
}

// =====================================================
// PLAYBACK: LIVE PREVIEW & ARCHIVE
// =====================================================
function stopArchivePlayback() {
  if (archiveSourceNode) {
    try {
      archiveSourceNode.onended = null;
      archiveSourceNode.stop();
    } catch { /* ignore */ }
    archiveSourceNode = null;
  }
}

function stopAllPlayback() {
  liveEngine.stop();
  stopArchivePlayback();
  state.playingSource = null;
  updateActionButtons();
  renderHistory();
}

function startLivePlayback(offset = 0) {
  if (!state.sourceBuffer) return;
  stopArchivePlayback();
  liveEngine.setLoop(state.loopEnabled);
  liveEngine.setMonitorMode(state.monitorMode);
  liveEngine.start(getEffectiveFxBuffer(), state.audio, state.atmosphere, state.switches, {
    offset,
    originalBuffer: state.sourceBuffer,
    voiceTransform: state.voiceTransform,
    vocoderSettings: state.vocoder,
    onEnded: () => {
      if (state.playingSource === 'LIVE') {
        state.playingSource = null;
        el.liveProgressFill.style.width = '0%';
        updateActionButtons();
      }
    }
  });
  state.playingSource = 'LIVE';
  updateActionButtons();
  renderHistory();
}

function toggleLivePlayback() {
  if (!state.sourceBuffer) return;
  if (state.playingSource === 'LIVE') {
    stopAllPlayback();
  } else {
    startLivePlayback(0);
  }
}

async function playHistoryItem(item) {
  if (state.playingSource === item.id) {
    stopAllPlayback();
    return;
  }

  stopAllPlayback();
  if (!archiveCtx) {
    archiveCtx = new AudioContext();
    archiveAnalyser = archiveCtx.createAnalyser();
    archiveAnalyser.fftSize = 2048;
    archiveAnalyser.connect(archiveCtx.destination);
  }
  if (archiveCtx.state === 'suspended') {
    await archiveCtx.resume();
  }

  const arrayBuffer = await item.blob.arrayBuffer();
  const audioBuffer = await archiveCtx.decodeAudioData(arrayBuffer);

  const src = archiveCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(archiveAnalyser);
  src.onended = () => {
    if (state.playingSource === item.id) {
      archiveSourceNode = null;
      state.playingSource = null;
      updateActionButtons();
      renderHistory();
    }
  };
  src.start();
  archiveSourceNode = src;
  state.playingSource = item.id;
  updateActionButtons();
  renderHistory();
}

// =====================================================
// OFFLINE RENDER TO ARCHIVE (WAV)
// =====================================================
async function handleRenderToArchive() {
  if (!state.sourceBuffer || state.isProcessing) return;

  showError(null);
  state.isProcessing = true;
  updateActionButtons();

  try {
    // Если FFmpeg прямо сейчас считает — дожидаемся окончания
    if (pendingTransformPromise && state.isTransforming) {
      await pendingTransformPromise;
    } else if (needsServerTransform() && state.transformedKey !== getTransformCacheKey()) {
      await syncVoiceTransform();
    }

    const result = await processAudioBuffer(
      getEffectiveFxBuffer(),
      state.audio,
      state.atmosphere,
      state.switches,
      state.sourceBuffer,
      state.voiceTransform,
      state.vocoder
    );

    const presetObj = getAllPresets().find((p) => p.id === state.activePresetId);
    const presetTag = presetObj ? presetObj.name : 'Custom';
    const baseName = state.sourceName.replace(/\.[^/.]+$/, '');

    const item = {
      id: `take_${Date.now()}`,
      label: baseName,
      presetTag,
      duration: result.duration,
      blob: result.blob,
      downloadName: `${baseName}_${presetTag.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '_')}.wav`,
      createdAt: new Date().toTimeString().slice(0, 8)
    };

    state.history.unshift(item);
    renderHistory();
  } catch (err) {
    showError(`Ошибка рендеринга WAV: ${err.message || 'неизвестная ошибка'}`);
  } finally {
    state.isProcessing = false;
    updateActionButtons();
  }
}

function renderHistory() {
  el.btnClearHistory.classList.toggle('hidden', state.history.length === 0);

  if (state.history.length === 0) {
    el.historyList.innerHTML = '<div class="history-empty">Подберите звук в режиме Live, затем нажмите «Сохранить в архив (WAV)».</div>';
    return;
  }

  el.historyList.innerHTML = '';
  for (const item of state.history) {
    const row = document.createElement('div');
    row.className = 'history-item';

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    const isPlaying = state.playingSource === item.id;
    playBtn.className = `btn-icon ${isPlaying ? 'playing' : ''}`;
    playBtn.textContent = isPlaying ? '■' : '▶';
    playBtn.title = isPlaying ? 'Остановить' : 'Воспроизвести сохранённый WAV';
    playBtn.addEventListener('click', () => playHistoryItem(item));

    const meta = document.createElement('div');
    meta.className = 'history-meta';

    const title = document.createElement('div');
    title.className = 'history-title';
    title.textContent = item.label;

    const sub = document.createElement('div');
    sub.className = 'history-sub';
    sub.textContent = `${item.presetTag} • ${formatDuration(item.duration)} • ${item.createdAt}`;

    meta.appendChild(title);
    meta.appendChild(sub);

    const actions = document.createElement('div');
    actions.className = 'history-actions';

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn-icon';
    dlBtn.textContent = '↓';
    dlBtn.title = `Скачать ${item.downloadName}`;
    dlBtn.addEventListener('click', () => {
      const url = URL.createObjectURL(item.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.downloadName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-icon';
    delBtn.textContent = '×';
    delBtn.title = 'Удалить из архива';
    delBtn.addEventListener('click', () => {
      if (state.playingSource === item.id) stopAllPlayback();
      state.history = state.history.filter((h) => h.id !== item.id);
      renderHistory();
    });

    actions.appendChild(dlBtn);
    actions.appendChild(delBtn);

    row.appendChild(playBtn);
    row.appendChild(meta);
    row.appendChild(actions);
    el.historyList.appendChild(row);
  }
}

// =====================================================
// REALTIME ANIMATION LOOP (OSCILLOSCOPE + PROGRESS + LFO)
// =====================================================
function startAnimationLoop() {
  const canvas = el.visualizerCanvas;
  const ctx = canvas.getContext('2d');
  const startTime = performance.now();
  let lastRandomStep = -1;
  let randomVal = 0;
  let peakHoldPct = 0;
  let peakHoldTime = 0;
  let clipUntil = 0;
  let floatBuf = null;

  const dbToPct = (db) => {
    const clamped = Math.max(-54, Math.min(0, db));
    return ((clamped + 54) / 54) * 100;
  };

  const frame = (now) => {
    if (state.playingSource === 'LIVE' && liveEngine.isPlaying) {
      const prog = liveEngine.getProgress();
      el.liveProgressFill.style.width = `${prog.ratio * 100}%`;
      el.liveTimeLabel.textContent = `${formatDuration(prog.current)} / ${formatDuration(prog.duration)}`;
    }

    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Вспомогательная сетка (±25%)
    ctx.strokeStyle = '#18181b';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height * 0.25);
    ctx.lineTo(canvas.width, canvas.height * 0.25);
    ctx.moveTo(0, canvas.height * 0.75);
    ctx.lineTo(canvas.width, canvas.height * 0.75);
    ctx.stroke();

    // Центральная серая осевая линия
    ctx.strokeStyle = '#3f3f46';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height / 2);
    ctx.lineTo(canvas.width, canvas.height / 2);
    ctx.stroke();

    const activeAnalyser = state.playingSource === 'LIVE'
      ? liveEngine.getAnalyser()
      : state.playingSource
        ? archiveAnalyser
        : null;

    if (state.playingSource && activeAnalyser) {
      const len = activeAnalyser.frequencyBinCount;
      const data = new Uint8Array(len);
      activeAnalyser.getByteTimeDomainData(data);

      // Peak / RMS Meter (dBFS)
      if (!floatBuf || floatBuf.length !== activeAnalyser.fftSize) {
        floatBuf = new Float32Array(activeAnalyser.fftSize);
      }
      activeAnalyser.getFloatTimeDomainData(floatBuf);
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < floatBuf.length; i++) {
        const a = Math.abs(floatBuf[i]);
        if (a > peak) peak = a;
        sumSq += a * a;
      }
      const rms = Math.sqrt(sumSq / floatBuf.length);
      const peakDb = peak > 1e-5 ? 20 * Math.log10(peak) : -Infinity;
      const rmsDb = rms > 1e-5 ? 20 * Math.log10(rms) : -Infinity;

      const peakPct = dbToPct(peakDb);
      const rmsPct = dbToPct(rmsDb);
      el.meterPeakFill.style.height = `${peakPct.toFixed(1)}%`;
      el.meterRmsFill.style.height = `${rmsPct.toFixed(1)}%`;

      if (peakPct >= peakHoldPct || now - peakHoldTime > 1200) {
        peakHoldPct = peakPct;
        peakHoldTime = now;
      } else {
        peakHoldPct = Math.max(peakPct, peakHoldPct - 0.35);
      }
      el.meterPeakHold.style.opacity = peakHoldPct > 1 ? '1' : '0';
      el.meterPeakHold.style.bottom = `${Math.min(98, peakHoldPct).toFixed(1)}%`;

      if (peakDb >= -0.3) clipUntil = now + 1500;
      const isClipping = now < clipUntil;
      el.meterClipLed.classList.toggle('active', isClipping);

      el.meterPeakDb.textContent = Number.isFinite(peakDb) ? `${peakDb.toFixed(1)} dB` : '-∞ dB';
      el.meterRmsDb.textContent = Number.isFinite(rmsDb) ? `RMS ${rmsDb.toFixed(0)}` : 'RMS -∞';
      el.meterPeakDb.classList.toggle('clip', isClipping || peakDb >= -1.0);
      el.meterPeakDb.classList.toggle('warn', !isClipping && peakDb < -1.0 && peakDb >= -6.0);

      const isDry = state.playingSource === 'LIVE' && state.monitorMode === 'DRY';
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isDry ? '#94a3b8' : '#22c55e';
      ctx.shadowColor = isDry ? 'rgba(148, 163, 184, 0.35)' : 'rgba(34, 197, 94, 0.55)';
      ctx.shadowBlur = 8;
      ctx.beginPath();

      const sliceWidth = canvas.width / len;
      let x = 0;
      for (let i = 0; i < len; i++) {
        const v = data[i] / 128.0;
        const y = (v * canvas.height) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
      ctx.restore();
    } else {
      // Сброс индикатора уровня в покое
      peakHoldPct = Math.max(0, peakHoldPct - 1.5);
      el.meterPeakFill.style.height = '0%';
      el.meterRmsFill.style.height = '0%';
      el.meterPeakHold.style.opacity = peakHoldPct > 1 ? '0.6' : '0';
      el.meterPeakHold.style.bottom = `${peakHoldPct.toFixed(1)}%`;
      el.meterClipLed.classList.remove('active');
      el.meterPeakDb.classList.remove('clip', 'warn');
      el.meterPeakDb.textContent = '-∞ dB';
      el.meterRmsDb.textContent = 'RMS -∞';

      // В покое — спокойная приглушённая зелёная линия поверх серой оси
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.35)';
      ctx.beginPath();
      ctx.moveTo(0, canvas.height / 2);
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
    }

    const lfo = state.audio.lfo;
    if (lfo.enabled && lfo.depth > 0) {
      const elapsed = (now - startTime) / 1000;
      const rate = Math.max(0.1, lfo.rate);
      let rawWave = 0;

      if (lfo.shape === LFO_SHAPES.SINE) {
        rawWave = Math.sin(elapsed * rate * Math.PI * 2);
      } else if (lfo.shape === LFO_SHAPES.SQUARE) {
        rawWave = Math.sin(elapsed * rate * Math.PI * 2) >= 0 ? 1 : -1;
      } else if (lfo.shape === LFO_SHAPES.SAWTOOTH) {
        rawWave = ((elapsed * rate) % 1) * 2 - 1;
      } else if (lfo.shape === LFO_SHAPES.RANDOM) {
        const step = Math.floor(elapsed * rate);
        if (step !== lastRandomStep) {
          lastRandomStep = step;
          randomVal = Math.random() * 2 - 1;
        }
        rawWave = randomVal;
      }

      const lfoOut = rawWave * lfo.depth;
      const pct = ((lfoOut + 1) / 2) * 100;
      el.lfoMonitorFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;

      for (const ctrl of sliderControls.values()) {
        const { def, marker } = ctrl;
        if (def.lfoTarget && lfo.targets[def.lfoTarget]) {
          const base = getValueByPath(def.id);
          const modVal = Math.max(def.min, Math.min(def.max, base + lfoOut * (def.lfoScale || 0.5)));
          const norm = (modVal - def.min) / (def.max - def.min);
          marker.style.display = 'block';
          marker.style.left = `${norm * 100}%`;
        }
      }
    } else {
      el.lfoMonitorFill.style.width = '50%';
    }

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

// =====================================================
// SYSTEM INTELLIGENCE HINTS
// =====================================================
function startIntelRotation() {
  let idx = 0;
  el.intelText.textContent = MODULE_DESCRIPTIONS[0];

  setInterval(() => {
    el.intelText.classList.add('fade-out');
    setTimeout(() => {
      idx = (idx + 1) % MODULE_DESCRIPTIONS.length;
      el.intelText.textContent = MODULE_DESCRIPTIONS[idx];
      el.intelText.classList.remove('fade-out');
    }, 350);
  }, 8000);
}

// =====================================================
// EVENT WIRING & INIT
// =====================================================
function wireEvents() {
  el.dropZone.addEventListener('click', () => el.fileInput.click());
  el.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });

  el.fileInput.addEventListener('change', async () => {
    const file = el.fileInput.files?.[0];
    if (file) {
      await loadAudioFromBlob(file, file.name);
      el.fileInput.value = '';
    }
  });

  el.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.dropZone.classList.add('dragover');
  });
  el.dropZone.addEventListener('dragleave', () => {
    el.dropZone.classList.remove('dragover');
  });
  el.dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await loadAudioFromBlob(file, file.name);
    }
  });

  // Live Preview Controls
  el.btnLivePlay.addEventListener('click', toggleLivePlayback);
  el.btnModeWet.addEventListener('click', () => {
    state.monitorMode = 'WET';
    liveEngine.setMonitorMode('WET');
    updateActionButtons();
  });
  el.btnModeDry.addEventListener('click', () => {
    state.monitorMode = 'DRY';
    liveEngine.setMonitorMode('DRY');
    updateActionButtons();
  });
  el.chkLoop.addEventListener('change', () => {
    state.loopEnabled = el.chkLoop.checked;
    liveEngine.setLoop(state.loopEnabled);
  });
  el.sliderWetDry.addEventListener('input', () => {
    const pct = parseInt(el.sliderWetDry.value, 10);
    state.audio.wetDry = Math.max(0, Math.min(1, pct / 100));
    if (state.monitorMode === 'DRY') {
      state.monitorMode = 'WET';
      liveEngine.setMonitorMode('WET');
    }
    updateActionButtons();
    pushSettingsToLiveEngine();
  });
  el.sliderWetDry.addEventListener('dblclick', () => {
    state.audio.wetDry = 1.0;
    if (state.monitorMode === 'DRY') {
      state.monitorMode = 'WET';
      liveEngine.setMonitorMode('WET');
    }
    updateActionButtons();
    pushSettingsToLiveEngine();
  });

  el.liveProgressBar.addEventListener('click', (e) => {
    if (!state.sourceBuffer) return;
    const rect = el.liveProgressBar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const fxBuf = getEffectiveFxBuffer();
    startLivePlayback(ratio * fxBuf.duration);
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const active = document.activeElement;
    const tag = active?.tagName;
    const isTextInput =
      tag === 'TEXTAREA' ||
      (tag === 'INPUT' && !['range', 'checkbox', 'radio', 'file'].includes(active.type));

    if (isTextInput) return;

    // R (EN/RU) или F9 (как в Ableton) — Старт / Стоп записи с микрофона
    if ((e.code === 'KeyR' && !e.ctrlKey && !e.metaKey && !e.altKey) || e.code === 'F9') {
      e.preventDefault();
      toggleMicRecording();
      return;
    }

    // Space — Старт / Стоп Live Preview
    if (e.code === 'Space' && state.sourceBuffer) {
      if (tag === 'BUTTON') return;
      e.preventDefault();
      toggleLivePlayback();
    }
  });

  el.btnRecordMic.addEventListener('click', toggleMicRecording);
  el.btnProcess.addEventListener('click', handleRenderToArchive);
  el.btnClearHistory.addEventListener('click', () => {
    if (state.playingSource && state.playingSource !== 'LIVE') stopAllPlayback();
    state.history = [];
    renderHistory();
  });

  el.btnSavePreset.addEventListener('click', saveCurrentPreset);
  el.btnExportPreset.addEventListener('click', exportCurrentPresetJson);
  el.btnImportPreset.addEventListener('click', () => el.presetFileInput.click());
  el.presetFileInput.addEventListener('change', async () => {
    const file = el.presetFileInput.files?.[0];
    if (file) {
      await importPresetJsonFile(file);
      el.presetFileInput.value = '';
    }
  });

  // Collapsible wide panels (Voice Transform, Vocoder, LFO, Atmosphere)
  document.querySelectorAll('.collapsible-title').forEach((titleEl) => {
    titleEl.addEventListener('click', () => {
      const targetId = titleEl.dataset.collapseTarget;
      const card = document.getElementById(targetId);
      if (!card) return;
      card.classList.toggle('collapsed');
    });
  });

  // Module Switches
  el.toggleTransform.addEventListener('click', () => {
    state.switches.transform = !state.switches.transform;
    syncUI();
    pushSettingsToLiveEngine();
    syncVoiceTransform();
  });
  el.toggleVocoder.addEventListener('click', () => {
    state.switches.vocoder = !state.switches.vocoder;
    syncUI();
    pushSettingsToLiveEngine();
  });
  el.toggleCharacter.addEventListener('click', () => {
    state.switches.character = !state.switches.character;
    syncUI();
    pushSettingsToLiveEngine();
  });
  el.toggleDsp.addEventListener('click', () => {
    state.switches.dsp = !state.switches.dsp;
    syncUI();
    pushSettingsToLiveEngine();
  });
  el.toggleAtmosphere.addEventListener('click', () => {
    state.switches.atmosphere = !state.switches.atmosphere;
    syncUI();
    pushSettingsToLiveEngine();
  });
  el.toggleLfo.addEventListener('click', () => {
    state.audio.lfo.enabled = !state.audio.lfo.enabled;
    syncUI();
    pushSettingsToLiveEngine();
  });

  // Sub-toggles
  el.chkPodcastClean.addEventListener('change', () => {
    state.voiceTransform.podcastClean = el.chkPodcastClean.checked;
    if (state.voiceTransform.podcastClean && !state.switches.transform) {
      state.switches.transform = true;
    }
    syncUI();
    syncVoiceTransform();
  });
  el.chkSquelch.addEventListener('change', () => {
    state.atmosphere.squelch = el.chkSquelch.checked;
    syncUI();
    pushSettingsToLiveEngine();
  });
  el.chkVoiceGate.addEventListener('change', () => {
    state.atmosphere.voiceGate = el.chkVoiceGate.checked;
    syncUI();
    pushSettingsToLiveEngine();
  });
}

async function checkServerHealth() {
  try {
    const res = await fetch('/api/health');
    if (res.ok) {
      const data = await res.json();
      state.ffmpegReady = Boolean(data.ffmpeg?.available && data.ffmpeg?.hasRubberband);
      const ffTag = state.ffmpegReady ? ' + FFMPEG RUBBERBAND' : '';
      el.serverStatusText.textContent = `SYSTEM: OPERATIONAL // NODE ${data.node}${ffTag}`;
      updateTransformBadge();
    }
  } catch {
    state.ffmpegReady = false;
    el.serverStatusText.textContent = 'SYSTEM: STANDALONE MODE';
    updateTransformBadge();
  }
}

function init() {
  mountAllControls();
  wireEvents();
  const defaultPreset = BUILTIN_PRESETS.find((p) => p.id === 'clean_droid') || BUILTIN_PRESETS[0];
  applyPreset(defaultPreset);
  renderHistory();
  fetchUserPresets();
  checkServerHealth();
  startIntelRotation();
  startAnimationLoop();
}

init();
