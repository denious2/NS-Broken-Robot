export const LFO_SHAPES = {
  SINE: 'sine',
  SQUARE: 'square',
  SAWTOOTH: 'sawtooth',
  RANDOM: 'random'
};

export const DEFAULT_GHOST = {
  formant: 0,
  layering: 0,
  jitter: 0,
  whisper: 0,
  bitcrush: 0,
  metallicRes: 0
};

export const DEFAULT_LFO = {
  enabled: false,
  shape: LFO_SHAPES.SINE,
  rate: 1.0,
  depth: 0.5,
  targets: {
    pitch: false,
    lowPass: false,
    stutter: false,
    formant: false,
    metallic: false,
    bitcrush: false,
    wetDry: false
  }
};

export const DEFAULT_AUDIO_SETTINGS = {
  wetDry: 1.0,
  distortion: 0,
  pitch: 0,
  reverb: 0,
  lowPass: 0,
  speed: 1.0,
  ringMod: false,
  ringModFreq: 75,
  monotone: 0,        // 0..1: сила «монотонного робота» (Zero-Phase Robotization)
  monotoneFreq: 120,  // 65..240 Hz: нота/высота монотонного робота
  shortCircuit: 0,
  stutter: 0,
  spatialPan: 0,
  ghost: { ...DEFAULT_GHOST },
  lfo: {
    ...DEFAULT_LFO,
    targets: { ...DEFAULT_LFO.targets }
  }
};

export const DEFAULT_ATMOSPHERE_SETTINGS = {
  static: 0,
  radio: 0,
  wind: 0,
  radiation: 0,
  rumble: 0,
  wastelandEcho: 0,
  squelch: false,
  voiceGate: false    // шум/ветер/гул/Гейгер только во время речи
};

export const DEFAULT_VOICE_TRANSFORM = {
  pitch: 0,       // полутоны (-12 .. +12), без изменения скорости
  formant: 0,     // полутоны (-12 .. +12), независимый сдвиг тембра/пола
  tempo: 1.0,     // скорость (0.6 .. 1.6), без изменения высоты
  chest: 0,       // 0 .. 1: грудной резонанс (120-230Hz) + суб-баритон
  weight: 0,      // -1 .. +1: плотность (+ мужской/мальчишеский, - воздушный)
  grit: 0,        // 0 .. 1: деликатная фактура/шершавость связок
  podcastClean: false
};

export const VOICE_TRANSFORM_PRESETS = [
  { id: 'vt_reset', name: 'Сброс (0)', pitch: 0, formant: 0, tempo: 1.0, chest: 0, weight: 0, grit: 0 },
  { id: 'vt_boy', name: 'Мальчик (8–11)', pitch: -2.0, formant: -3.0, tempo: 1.0, chest: 0.35, weight: 0.55, grit: 0.18 },
  { id: 'vt_teen', name: 'Парень / Подросток', pitch: -5.5, formant: -3.8, tempo: 1.0, chest: 0.65, weight: 0.68, grit: 0.25 },
  { id: 'vt_baritone', name: 'Мужчина (Баритон)', pitch: -7.5, formant: -4.5, tempo: 1.0, chest: 0.85, weight: 0.75, grit: 0.30 },
  { id: 'vt_b2g', name: 'Мальчик → Девочка', pitch: 3.5, formant: 3.0, tempo: 1.0, chest: 0, weight: -0.55, grit: 0 },
  { id: 'vt_m2f', name: 'Муж → Жен', pitch: 5.5, formant: 3.8, tempo: 1.0, chest: 0, weight: -0.65, grit: 0 },
  { id: 'vt_giant', name: 'Гигант', pitch: -8.0, formant: -5.0, tempo: 0.95, chest: 0.95, weight: 0.80, grit: 0.35 },
  { id: 'vt_droid', name: 'Мелкий дроид', pitch: 4.5, formant: 3.8, tempo: 1.05, chest: 0, weight: -0.40, grit: 0.15 }
];

export const VOCODER_WAVEFORMS = {
  SAWTOOTH: 'sawtooth',
  SQUARE: 'square',
  CHORD: 'chord',
  NOISE: 'noise'
};

export const DEFAULT_VOCODER = {
  waveform: VOCODER_WAVEFORMS.CHORD,
  freq: 110,      // 55..260 Hz (основная нота несущей)
  formant: 0,     // -1..+1 (сдвиг полос несущей)
  unvoiced: 0.35, // 0..1 (чёткость шипящих с/ш/т)
  mix: 0.9        // 0..1 (баланс вокодера)
};

export const DEFAULT_SWITCHES = {
  transform: true,
  vocoder: false,
  dsp: true,
  atmosphere: true,
  character: true
};

export function cloneSettings(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export const MODULE_DESCRIPTIONS = [
  'СОВЕТ: Используйте Formant Shift вниз (-0.6) и Pitch Shift вниз (-400) для голоса гигантского робота.',
  'СОВЕТ: Комбинируйте Stutter (0.3) и Distortion (0.4) для эффекта «повреждённого файла».',
  'ИНФО: Ring Modulator умножает голос на несущую частоту (40–150 Гц) — основа классического голоса робота.',
  'ИНФО: LFO (Low Frequency Oscillator) автоматически модулирует выбранные параметры в цикле.',
  'ИНФО: Ghost Layering добавляет стерео-линии задержки, создавая эффект «хора теней».',
  'СОВЕТ: Форма волны RANDOM в LFO создаёт эффект хаотично ломающегося или сбоящего оборудования.',
  'ИНФО: Whisper Overlay подмешивает розовый шум по огибающей речи — эффект синтетического придыхания.',
  'СОВЕТ: Radiation генерирует случайные щелчки, имитируя счётчик Гейгера в эфире.',
  'ИНФО: Radio Band + Static Noise + Squelch мгновенно превращают чистую запись в передачу по рации.',
  'ИНФО: Bitcrush превращает современную речь в примитивный речевой синтезатор 80-х.',
  'СОВЕТ: Spectral Jitter вносит микро-дрожание фазы — полезно для нестабильных голограмм и ИИ.',
  'ИНФО: Wasteland Echo создаёт длинный затухающий хвост, характерный для пустых бункеров.',
  'СОВЕТ: Можно перетащить любой WAV, MP3, OGG или M4A файл прямо в зону загрузки слева.',
  'ИНФО: Speed меняет playbackRate — одновременно ускоряет/замедляет темп и сдвигает высоту.'
];

export const BUILTIN_PRESETS = [
  {
    id: 'clean',
    name: 'Чистый / Reset',
    audio: cloneSettings(DEFAULT_AUDIO_SETTINGS),
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: cloneSettings(DEFAULT_VOICE_TRANSFORM),
    vocoder: cloneSettings(DEFAULT_VOCODER),
    switches: { transform: false, vocoder: false, dsp: false, atmosphere: false, character: false }
  },
  {
    id: 'girl_to_boy',
    name: 'Девочка → Мальчик',
    audio: cloneSettings(DEFAULT_AUDIO_SETTINGS),
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: -2.0, formant: -3.0, tempo: 1.0, chest: 0.35, weight: 0.55, grit: 0.18, podcastClean: true },
    switches: { transform: true, dsp: false, atmosphere: false, character: false }
  },
  {
    id: 'teen_baritone',
    name: 'Парень / Баритон',
    audio: cloneSettings(DEFAULT_AUDIO_SETTINGS),
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: -6.0, formant: -4.0, tempo: 1.0, chest: 0.75, weight: 0.72, grit: 0.28, podcastClean: true },
    switches: { transform: true, dsp: false, atmosphere: false, character: false }
  },
  {
    id: 'broken_bot',
    name: 'Broken Bot',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      distortion: 0.35,
      pitch: -200,
      speed: 0.92,
      ringMod: true,
      ringModFreq: 68,
      shortCircuit: 0.25,
      stutter: 0.35,
      spatialPan: 0.1,
      ghost: {
        ...DEFAULT_GHOST,
        metallicRes: 0.35,
        bitcrush: 0.25
      },
      lfo: {
        ...cloneSettings(DEFAULT_LFO),
        enabled: true,
        shape: LFO_SHAPES.RANDOM,
        rate: 7.5,
        depth: 0.65,
        targets: { ...DEFAULT_LFO.targets, pitch: true, bitcrush: true }
      }
    },
    atmosphere: {
      ...cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
      static: 0.12,
      rumble: 0.2,
      squelch: true
    },
    switches: { dsp: true, atmosphere: true, character: true }
  },
  {
    id: 'child_ghost',
    name: 'Child Ghost',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 1.0,
      pitch: 0,
      reverb: 0.55,
      speed: 1.0,
      lowPass: 0.28,
      spatialPan: 0,
      stutter: 0.06,
      ghost: {
        ...DEFAULT_GHOST,
        formant: 0.45,
        layering: 0.62,
        jitter: 0.35,
        whisper: 0.5
      },
      lfo: {
        ...cloneSettings(DEFAULT_LFO),
        enabled: true,
        shape: LFO_SHAPES.SINE,
        rate: 0.4,
        depth: 0.35,
        targets: { ...DEFAULT_LFO.targets, formant: true, lowPass: true }
      }
    },
    atmosphere: {
      ...cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
      wind: 0.32,
      wastelandEcho: 0.55
    },
    voiceTransform: { pitch: 5.0, formant: 4.5, tempo: 0.92, chest: 0, weight: -0.65, grit: 0, podcastClean: true },
    switches: { transform: true, dsp: true, atmosphere: true, character: true }
  },
  {
    id: 'heavy_industrial',
    name: 'Heavy Industrial',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      distortion: 0.55,
      pitch: -450,
      speed: 0.9,
      ringMod: true,
      ringModFreq: 42,
      shortCircuit: 0.15,
      reverb: 0.25,
      ghost: {
        ...DEFAULT_GHOST,
        formant: -0.65,
        metallicRes: 0.5
      },
      lfo: {
        ...cloneSettings(DEFAULT_LFO),
        enabled: true,
        shape: LFO_SHAPES.SAWTOOTH,
        rate: 2.0,
        depth: 0.65,
        targets: { ...DEFAULT_LFO.targets, metallic: true, lowPass: true }
      }
    },
    atmosphere: {
      ...cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
      rumble: 0.45,
      radiation: 0.28,
      wastelandEcho: 0.3
    },
    switches: { dsp: true, atmosphere: true, character: true }
  },
  {
    id: 'radio_comms',
    name: 'Radio Comms',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      distortion: 0.22,
      lowPass: 0.38,
      ghost: {
        ...DEFAULT_GHOST,
        bitcrush: 0.18
      }
    },
    atmosphere: {
      ...cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
      radio: 0.85,
      static: 0.22,
      squelch: true,
      voiceGate: true
    },
    switches: { dsp: true, atmosphere: true, character: true }
  },
  {
    id: 'clean_droid',
    name: 'Clean Droid',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      pitch: -100,
      ringMod: true,
      ringModFreq: 95,
      reverb: 0.15,
      ghost: {
        ...DEFAULT_GHOST,
        formant: -0.25,
        metallicRes: 0.42,
        layering: 0.2
      }
    },
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    switches: { transform: false, dsp: true, atmosphere: false, character: true }
  },
  {
    id: 'servo_mech',
    name: 'Servo Mech',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 0.9,
      ringMod: true,
      ringModFreq: 58,
      distortion: 0.12,
      reverb: 0.14,
      ghost: {
        ...DEFAULT_GHOST,
        formant: -0.3,
        metallicRes: 0.62,
        bitcrush: 0.12,
        layering: 0.18
      }
    },
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: -1.5, formant: -3.0, tempo: 1.0, chest: 0.3, weight: 0.5, grit: 0.15, podcastClean: true },
    switches: { transform: true, dsp: true, atmosphere: false, character: true }
  },
  {
    id: 'cyber_core',
    name: 'Cyber Core',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 0.85,
      ringMod: true,
      ringModFreq: 118,
      monotone: 0.65,
      monotoneFreq: 135,
      reverb: 0.24,
      ghost: {
        ...DEFAULT_GHOST,
        formant: 0.2,
        metallicRes: 0.48,
        layering: 0.45,
        jitter: 0.22,
        bitcrush: 0.2
      }
    },
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: 1.0, formant: -2.0, tempo: 1.0, chest: 0.15, weight: 0.35, grit: 0.1, podcastClean: true },
    switches: { transform: true, dsp: true, atmosphere: false, character: true }
  },
  {
    id: 'titan_exosuit',
    name: 'Titan Exosuit',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 0.92,
      ringMod: true,
      ringModFreq: 38,
      distortion: 0.26,
      lowPass: 0.2,
      reverb: 0.3,
      ghost: {
        ...DEFAULT_GHOST,
        formant: -0.45,
        metallicRes: 0.55,
        layering: 0.22
      }
    },
    atmosphere: {
      ...cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
      radio: 0.35,
      rumble: 0.22,
      squelch: true
    },
    voiceTransform: { pitch: -6.5, formant: -4.5, tempo: 0.98, chest: 0.85, weight: 0.75, grit: 0.3, podcastClean: true },
    switches: { transform: true, vocoder: false, dsp: true, atmosphere: true, character: true }
  },
  {
    id: 'monotone_unit',
    name: 'Monotone Unit',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 0.95,
      ringMod: false,
      monotone: 0.95,
      monotoneFreq: 108,
      reverb: 0.18,
      ghost: {
        ...DEFAULT_GHOST,
        formant: -0.2,
        metallicRes: 0.32,
        layering: 0.15
      }
    },
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: -1.0, formant: -2.5, tempo: 1.0, chest: 0.25, weight: 0.45, grit: 0.12, podcastClean: true },
    switches: { transform: true, vocoder: false, dsp: true, atmosphere: false, character: true }
  },
  {
    id: 'synth_vocoder',
    name: 'Synth Vocoder',
    audio: {
      ...cloneSettings(DEFAULT_AUDIO_SETTINGS),
      wetDry: 0.92,
      reverb: 0.22
    },
    atmosphere: cloneSettings(DEFAULT_ATMOSPHERE_SETTINGS),
    voiceTransform: { pitch: 0, formant: 0, tempo: 1.0, chest: 0.2, weight: 0.2, grit: 0, podcastClean: true },
    vocoder: { waveform: VOCODER_WAVEFORMS.CHORD, freq: 110, formant: -0.1, unvoiced: 0.42, mix: 0.92 },
    switches: { transform: true, vocoder: true, dsp: true, atmosphere: false, character: false }
  }
];
