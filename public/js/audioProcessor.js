import { LFO_SHAPES, VOCODER_WAVEFORMS } from './constants.js';

export const VOCODER_BANDS = [
  160, 210, 275, 360, 470, 615, 800, 1050, 1370, 1800, 2350, 3080, 4020, 5200
];

export function makeVocoderRectifierCurve() {
  const n = 512;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.min(1.8, Math.abs(x) * 4.5);
  }
  return curve;
}

/**
 * Декодирует загруженный аудиофайл (WAV, MP3, OGG, M4A, FLAC, WEBM) в AudioBuffer.
 */
export async function decodeAudioArrayBuffer(arrayBuffer) {
  const ctx = new AudioContext();
  try {
    const copy = arrayBuffer.slice(0);
    return await ctx.decodeAudioData(copy);
  } finally {
    await ctx.close();
  }
}

export function createNoiseBuffer(ctx, duration, type = 'white') {
  const bufferSize = Math.max(1, Math.ceil(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  if (type === 'white') {
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
  } else {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168981;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
  }
  return buffer;
}

export function createRandomLfoBuffer(ctx, duration, rate) {
  const length = Math.max(1, Math.ceil(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const samplesPerStep = Math.max(1, Math.floor(ctx.sampleRate / Math.max(0.1, rate)));
  let currentValue = Math.random() * 2 - 1;

  for (let i = 0; i < length; i++) {
    if (i % samplesPerStep === 0) {
      currentValue = Math.random() * 2 - 1;
    }
    data[i] = currentValue;
  }
  return buffer;
}

export function createRadiationBuffer(ctx, duration, intensity) {
  const length = Math.max(1, Math.ceil(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const clicksPerSec = 4 + intensity * 45;
  const prob = clicksPerSec / ctx.sampleRate;

  for (let i = 0; i < length; i++) {
    if (Math.random() < prob) {
      const amp = 0.35 + Math.random() * 0.65;
      const pulseLen = Math.min(length - i, Math.floor(ctx.sampleRate * 0.0018));
      for (let j = 0; j < pulseLen; j++) {
        const decay = Math.exp(-j / (pulseLen * 0.25));
        data[i + j] = (Math.random() * 2 - 1) * amp * decay;
      }
      i += pulseLen;
    }
  }
  return buffer;
}

/**
 * Строит гладкую огибающую шумоподавителя (0 в паузах, 1 во время речи)
 * для режима Voice-Gated Atmosphere.
 */
export function createVoiceGateEnvelopeBuffer(ctx, voiceBuffer, speed = 1.0) {
  const outRate = ctx.sampleRate;
  const outLength = Math.max(1, Math.ceil((voiceBuffer.duration / speed) * outRate));
  const buffer = ctx.createBuffer(1, outLength, outRate);
  const out = buffer.getChannelData(0);

  const srcData = voiceBuffer.getChannelData(0);
  const srcRate = voiceBuffer.sampleRate;

  const threshOpen = 0.018;
  const threshClose = 0.010;
  const holdSamples = Math.floor(outRate * 0.14);
  const attackCoeff = 1 - Math.exp(-1 / (outRate * 0.012));
  const releaseCoeff = 1 - Math.exp(-1 / (outRate * 0.16));
  const envSmooth = 1 - Math.exp(-1 / (outRate * 0.008));

  let rmsEnv = 0;
  let gateOpen = false;
  let holdCounter = 0;
  let gain = 0;

  for (let i = 0; i < outLength; i++) {
    const srcIdx = Math.floor((i / outRate) * speed * srcRate);
    const sample = srcIdx < srcData.length ? Math.abs(srcData[srcIdx]) : 0;
    rmsEnv += (sample - rmsEnv) * envSmooth;

    if (rmsEnv >= threshOpen) {
      gateOpen = true;
      holdCounter = holdSamples;
    } else if (rmsEnv < threshClose) {
      if (holdCounter > 0) holdCounter--;
      else gateOpen = false;
    }

    const target = gateOpen ? 1.0 : 0.0;
    const coeff = target > gain ? attackCoeff : releaseCoeff;
    gain += (target - gain) * coeff;
    out[i] = gain;
  }

  return buffer;
}

function radix2Fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * «Монотонный робот» (DAFX Zero-Phase STFT Robotization).
 * Стирает живую интонацию речи и жёстко фиксирует основной тон на targetFreq,
 * сохраняя разборчивость слов и точную длительность.
 */
export function createMonotoneRobotBuffer(ctx, inputBuffer, targetFreq = 120) {
  const sampleRate = inputBuffer.sampleRate;
  const numChannels = inputBuffer.numberOfChannels;
  const length = inputBuffer.length;
  const freq = Math.max(60, Math.min(260, targetFreq || 120));

  const N = 1024;
  const halfN = N >> 1;
  const hop = Math.max(128, Math.min(N - 64, Math.round(sampleRate / freq)));

  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
  }

  const outBuffer = ctx.createBuffer(numChannels, length, sampleRate);
  const re = new Float32Array(N);
  const im = new Float32Array(N);

  for (let ch = 0; ch < numChannels; ch++) {
    const inData = inputBuffer.getChannelData(ch);
    const outData = outBuffer.getChannelData(ch);
    const winNorm = new Float32Array(length);

    let inSumSq = 0;
    for (let i = 0; i < length; i++) inSumSq += inData[i] * inData[i];
    const inRms = Math.sqrt(inSumSq / Math.max(1, length));

    for (let pos = 0; pos < length; pos += hop) {
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < N; i++) {
        const idx = pos + i - halfN;
        if (idx >= 0 && idx < length) {
          re[i] = inData[idx] * win[i];
        }
      }

      radix2Fft(re, im, false);
      for (let k = 0; k < N; k++) {
        re[k] = Math.hypot(re[k], im[k]);
        im[k] = 0;
      }
      radix2Fft(re, im, true);

      // Циклический сдвиг N/2 переносит zero-phase импульс в центр окна Ханна
      for (let i = 0; i < N; i++) {
        const idx = pos + i - halfN;
        if (idx >= 0 && idx < length) {
          const sample = re[(i + halfN) & (N - 1)] * win[i];
          outData[idx] += sample;
          winNorm[idx] += win[i] * win[i];
        }
      }
    }

    let outSumSq = 0;
    for (let i = 0; i < length; i++) {
      if (winNorm[i] > 1e-4) outData[i] /= winNorm[i];
      outSumSq += outData[i] * outData[i];
    }
    const outRms = Math.sqrt(outSumSq / Math.max(1, length));
    const gainMatch = outRms > 1e-5 ? Math.min(3.0, inRms / outRms) : 1.0;

    for (let i = 0; i < length; i++) {
      outData[i] = Math.max(-1, Math.min(1, outData[i] * gainMatch));
    }
  }

  return outBuffer;
}

export function createWhisperBuffer(ctx, voiceBuffer, speed) {
  const outRate = ctx.sampleRate;
  const outLength = Math.max(1, Math.ceil((voiceBuffer.duration / speed) * outRate));
  const buffer = ctx.createBuffer(1, outLength, outRate);
  const out = buffer.getChannelData(0);

  const srcData = voiceBuffer.getChannelData(0);
  const srcRate = voiceBuffer.sampleRate;

  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let env = 0;
  const attack = 0.008;
  const release = 0.0015;

  for (let i = 0; i < outLength; i++) {
    const srcIdx = Math.floor((i / outRate) * speed * srcRate);
    const sample = srcIdx < srcData.length ? Math.abs(srcData[srcIdx]) : 0;
    env += sample > env ? (sample - env) * attack : (sample - env) * release;

    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168981;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    out[i] = pink * Math.min(1, env * 4.2);
  }
  return buffer;
}

export function createReverbImpulse(ctx, seconds = 2.0, decay = 2.5) {
  const length = Math.max(1, Math.ceil(ctx.sampleRate * seconds));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      data[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

export function makeDistortionCurve(amount) {
  const k = Math.max(1, amount);
  const nSamples = 44100;
  const curve = new Float32Array(nSamples);
  const deg = Math.PI / 180;
  for (let i = 0; i < nSamples; ++i) {
    const x = (i * 2) / nSamples - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

export function makeBitcrushCurve(intensity) {
  const nSamples = 44100;
  const curve = new Float32Array(nSamples);
  const steps = Math.max(2, Math.floor(24 - intensity * 21));
  for (let i = 0; i < nSamples; i++) {
    const x = (i * 2) / nSamples - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}

/**
 * Нелинейная кривая для синтеза грудных суб-гармоник (Chest / Baritone body).
 * Асимметричная квадратичная компонента генерирует разностную частоту (грудной фундамент).
 */
export function makeChestSubCurve() {
  const nSamples = 16384;
  const curve = new Float32Array(nSamples);
  for (let i = 0; i < nSamples; i++) {
    const x = (i * 2) / nSamples - 1;
    curve[i] = Math.tanh((x + 0.75 * x * x - 0.15) * 2.2);
  }
  return curve;
}

/**
 * Тёплая асимметричная микро-сатурация для фактуры/шершавости связок (Throat Grit).
 */
export function makeThroatGritCurve(amount) {
  const nSamples = 16384;
  const curve = new Float32Array(nSamples);
  const drive = 1.4 + Math.max(0, Math.min(1, amount)) * 5.0;
  for (let i = 0; i < nSamples; i++) {
    const x = (i * 2) / nSamples - 1;
    curve[i] = Math.tanh(drive * (x + 0.22 * x * x)) / Math.tanh(drive);
  }
  return curve;
}

export function applyStutter(inputBuffer, intensity) {
  if (intensity <= 0) return inputBuffer;

  const numChannels = inputBuffer.numberOfChannels;
  const sampleRate = inputBuffer.sampleRate;
  const totalInLength = inputBuffer.length;
  const windowSize = Math.max(128, Math.floor(sampleRate * 0.14));

  // Сначала строим единый план сегментов для всех каналов (чтобы не рассинхронизировать стерео)
  const segments = [];
  let cursor = 0;
  while (cursor < totalInLength) {
    const remaining = totalInLength - cursor;
    const currentWindow = Math.min(windowSize, remaining);

    if (Math.random() < intensity * 0.35 && currentWindow > sampleRate * 0.05) {
      const chunkLen = Math.min(currentWindow, Math.floor(sampleRate * (0.035 + Math.random() * 0.055)));
      const repeats = 1 + Math.floor(Math.random() * (intensity * 4));
      for (let r = 0; r < repeats; r++) {
        segments.push({ start: cursor, len: chunkLen });
      }
    }
    segments.push({ start: cursor, len: currentWindow });
    cursor += currentWindow;
  }

  const totalOutLength = segments.reduce((acc, seg) => acc + seg.len, 0);
  const outBuffer = new AudioBuffer({
    numberOfChannels: numChannels,
    length: totalOutLength,
    sampleRate
  });

  const fadeSamples = Math.min(64, Math.floor(sampleRate * 0.002));

  for (let ch = 0; ch < numChannels; ch++) {
    const inData = inputBuffer.getChannelData(ch);
    const outData = outBuffer.getChannelData(ch);
    let writeOffset = 0;

    for (const seg of segments) {
      for (let i = 0; i < seg.len; i++) {
        let sample = inData[seg.start + i];
        if (i < fadeSamples) {
          sample *= i / fadeSamples;
        } else if (i >= seg.len - fadeSamples) {
          sample *= (seg.len - i) / fadeSamples;
        }
        outData[writeOffset + i] = sample;
      }
      writeOffset += seg.len;
    }
  }

  return outBuffer;
}

/**
 * Основной конвейер обработки загруженного AudioBuffer.
 * Возвращает { blob, duration, sampleRate, channels }.
 */
export async function processAudioBuffer(
  sourceAudioBuffer,
  audioSettings,
  atmosSettings,
  switches,
  originalDryBuffer = null,
  voiceTransform = null,
  vocoderSettings = null
) {
  const sampleRate = 44100;
  const dspOn = Boolean(switches.dsp);
  const charOn = Boolean(switches.character);
  const atmosOn = Boolean(switches.atmosphere);

  const effectiveSpeed = dspOn ? Math.max(0.5, Math.min(2.0, audioSettings.speed || 1.0)) : 1.0;
  const effectivePitch = dspOn ? (audioSettings.pitch || 0) : 0;

  let workingBuffer = sourceAudioBuffer;
  if (dspOn && audioSettings.stutter > 0) {
    workingBuffer = applyStutter(sourceAudioBuffer, audioSettings.stutter);
  }

  const processedVoiceDuration = workingBuffer.duration / effectiveSpeed;
  const tailSeconds =
    0.25 +
    (dspOn ? audioSettings.reverb * 2.2 : 0) +
    (atmosOn ? atmosSettings.wastelandEcho * 2.6 : 0) +
    (atmosOn && atmosSettings.squelch ? 0.25 : 0);

  const totalDuration = processedVoiceDuration + tailSeconds;
  const offlineCtx = new OfflineAudioContext(2, Math.ceil(totalDuration * sampleRate), sampleRate);

  const source = offlineCtx.createBufferSource();
  source.buffer = workingBuffer;
  source.playbackRate.value = effectiveSpeed;
  source.detune.value = effectivePitch;

  // Монотонный робот (Zero-Phase STFT Robotization, подмешивается синхронно к source)
  let monotoneSource = null;
  let voiceEntryNode = source;
  const monotoneAmt = dspOn ? Math.max(0, Math.min(1, audioSettings.monotone || 0)) : 0;
  if (monotoneAmt > 0.01) {
    const monoBuf = createMonotoneRobotBuffer(offlineCtx, workingBuffer, audioSettings.monotoneFreq || 120);
    monotoneSource = offlineCtx.createBufferSource();
    monotoneSource.buffer = monoBuf;
    monotoneSource.playbackRate.value = effectiveSpeed;
    monotoneSource.detune.value = effectivePitch;

    const monoDry = offlineCtx.createGain();
    monoDry.gain.value = 1 - monotoneAmt;
    const monoWet = offlineCtx.createGain();
    monoWet.gain.value = monotoneAmt;
    const monoMix = offlineCtx.createGain();

    source.connect(monoDry);
    monoDry.connect(monoMix);
    monotoneSource.connect(monoWet);
    monoWet.connect(monoMix);
    voiceEntryNode = monoMix;
  }

  // --- LFO ENGINE ---
  let lfoModNode = null;
  const lfo = audioSettings.lfo;
  if (lfo && lfo.enabled && lfo.depth > 0) {
    const lfoGain = offlineCtx.createGain();
    lfoGain.gain.value = lfo.depth;

    if (lfo.shape === LFO_SHAPES.RANDOM) {
      const noiseSrc = offlineCtx.createBufferSource();
      noiseSrc.buffer = createRandomLfoBuffer(offlineCtx, totalDuration, lfo.rate);
      noiseSrc.loop = true;
      noiseSrc.connect(lfoGain);
      noiseSrc.start(0);
    } else {
      const osc = offlineCtx.createOscillator();
      osc.type = lfo.shape || 'sine';
      osc.frequency.value = Math.max(0.1, lfo.rate || 1);
      osc.connect(lfoGain);
      osc.start(0);
    }
    lfoModNode = lfoGain;
  }

  // LFO -> Pitch
  if (dspOn && lfoModNode && lfo.targets.pitch) {
    const pitchMod = offlineCtx.createGain();
    pitchMod.gain.value = 600;
    lfoModNode.connect(pitchMod);
    pitchMod.connect(source.detune);
    if (monotoneSource) pitchMod.connect(monotoneSource.detune);
  }

  // Параллельный чистый путь (для LFO Wet/Dry и мастер-микса Dry/Wet)
  const dryReference = offlineCtx.createGain();
  const canUseOriginalDry = Boolean(
    originalDryBuffer &&
    originalDryBuffer !== sourceAudioBuffer &&
    Math.abs(originalDryBuffer.duration - workingBuffer.duration) < 0.15 &&
    Math.abs(effectiveSpeed - 1.0) < 0.01 &&
    Math.abs(effectivePitch) < 1
  );

  let dryOriginalSource = null;
  if (canUseOriginalDry) {
    dryOriginalSource = offlineCtx.createBufferSource();
    dryOriginalSource.buffer = originalDryBuffer;
    dryOriginalSource.connect(dryReference);
  } else {
    source.connect(dryReference);
  }

  let chain = voiceEntryNode;

  // =====================================================
  // 0. VOICE BODY SHAPING (Chest/Baritone, Weight, Throat Grit)
  // =====================================================
  if (switches.transform && voiceTransform) {
    const chest = Math.max(0, Math.min(1, voiceTransform.chest || 0));
    const weight = Math.max(-1, Math.min(1, voiceTransform.weight || 0));
    const grit = Math.max(0, Math.min(1, voiceTransform.grit || 0));

    // 0.1 Chest / Baritone (грудной резонанс + синтез суб-тела 80-210Hz)
    if (chest > 0.01) {
      const chestEq1 = offlineCtx.createBiquadFilter();
      chestEq1.type = 'peaking';
      chestEq1.frequency.value = 165;
      chestEq1.Q.value = 1.1;
      chestEq1.gain.value = chest * 11;

      const chestEq2 = offlineCtx.createBiquadFilter();
      chestEq2.type = 'peaking';
      chestEq2.frequency.value = 310;
      chestEq2.Q.value = 1.4;
      chestEq2.gain.value = chest * 4.5;

      // Субгармонический грудной слой
      const subDetect = offlineCtx.createBiquadFilter();
      subDetect.type = 'bandpass';
      subDetect.frequency.value = 280;
      subDetect.Q.value = 0.9;

      const subShaper = offlineCtx.createWaveShaper();
      subShaper.curve = makeChestSubCurve();

      const subHp = offlineCtx.createBiquadFilter();
      subHp.type = 'highpass';
      subHp.frequency.value = 75;

      const subLp = offlineCtx.createBiquadFilter();
      subLp.type = 'lowpass';
      subLp.frequency.value = 210;
      subLp.Q.value = 0.9;

      const subGain = offlineCtx.createGain();
      subGain.gain.value = chest * 0.55;

      const chestMerger = offlineCtx.createGain();
      chain.connect(chestEq1);
      chestEq1.connect(chestEq2);
      chestEq2.connect(chestMerger);

      chain.connect(subDetect);
      subDetect.connect(subShaper);
      subShaper.connect(subHp);
      subHp.connect(subLp);
      subLp.connect(subGain);
      subGain.connect(chestMerger);

      chain = chestMerger;
    }

    // 0.2 Voice Weight / Spectral Tilt (плотность vs женский воздух)
    if (Math.abs(weight) > 0.01) {
      const airShelf = offlineCtx.createBiquadFilter();
      airShelf.type = 'highshelf';
      airShelf.frequency.value = 3200;
      airShelf.gain.value = -weight * 9.0;

      const presenceCut = offlineCtx.createBiquadFilter();
      presenceCut.type = 'peaking';
      presenceCut.frequency.value = 2400;
      presenceCut.Q.value = 1.5;
      presenceCut.gain.value = -weight * 4.5;

      const midWeight = offlineCtx.createBiquadFilter();
      midWeight.type = 'peaking';
      midWeight.frequency.value = 650;
      midWeight.Q.value = 1.1;
      midWeight.gain.value = weight * 5.0;

      chain.connect(airShelf);
      airShelf.connect(presenceCut);
      presenceCut.connect(midWeight);
      chain = midWeight;
    }

    // 0.3 Throat Grit (деликатная фактура связок)
    if (grit > 0.01) {
      const gritBp = offlineCtx.createBiquadFilter();
      gritBp.type = 'bandpass';
      gritBp.frequency.value = 650;
      gritBp.Q.value = 0.7;

      const gritShaper = offlineCtx.createWaveShaper();
      gritShaper.curve = makeThroatGritCurve(grit);
      gritShaper.oversample = '2x';

      const gritLp = offlineCtx.createBiquadFilter();
      gritLp.type = 'lowpass';
      gritLp.frequency.value = 2400;

      const gritGain = offlineCtx.createGain();
      gritGain.gain.value = grit * 0.42;

      const gritDry = offlineCtx.createGain();
      gritDry.gain.value = 1.0 - grit * 0.15;

      const gritMerger = offlineCtx.createGain();
      chain.connect(gritDry);
      gritDry.connect(gritMerger);
      chain.connect(gritBp);
      gritBp.connect(gritShaper);
      gritShaper.connect(gritLp);
      gritLp.connect(gritGain);
      gritGain.connect(gritMerger);
      chain = gritMerger;
    }
  }

  // =====================================================
  // 0.5 VOCODER MODULE (14-band Analog-Style Vocoder)
  // =====================================================
  if (switches.vocoder && vocoderSettings) {
    const vocFreq = Math.max(45, Math.min(320, vocoderSettings.freq || 110));
    const vocFormant = Math.max(-1, Math.min(1, vocoderSettings.formant || 0));
    const vocUnvoiced = Math.max(0, Math.min(1, vocoderSettings.unvoiced ?? 0.35));
    const vocMix = Math.max(0, Math.min(1, vocoderSettings.mix ?? 0.9));
    const vocWave = vocoderSettings.waveform || VOCODER_WAVEFORMS.CHORD;

    const carrierBus = offlineCtx.createGain();
    if (vocWave === VOCODER_WAVEFORMS.NOISE) {
      const nSrc = offlineCtx.createBufferSource();
      nSrc.buffer = createNoiseBuffer(offlineCtx, totalDuration, 'white');
      const nGain = offlineCtx.createGain();
      nGain.gain.value = 0.65;
      nSrc.connect(nGain);
      nGain.connect(carrierBus);
      nSrc.start(0);
    } else if (vocWave === VOCODER_WAVEFORMS.CHORD) {
      const ratios = [
        { mul: 1.0, gain: 0.45 },
        { mul: 1.498, gain: 0.35 },
        { mul: 2.0, gain: 0.25 }
      ];
      for (const r of ratios) {
        const osc = offlineCtx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = vocFreq * r.mul;
        const g = offlineCtx.createGain();
        g.gain.value = r.gain;
        osc.connect(g);
        g.connect(carrierBus);
        osc.start(0);
      }
    } else {
      const osc = offlineCtx.createOscillator();
      osc.type = vocWave === VOCODER_WAVEFORMS.SQUARE ? 'square' : 'sawtooth';
      osc.frequency.value = vocFreq;
      const g = offlineCtx.createGain();
      g.gain.value = vocWave === VOCODER_WAVEFORMS.SQUARE ? 0.55 : 0.7;
      osc.connect(g);
      g.connect(carrierBus);
      osc.start(0);
    }

    const rectCurve = makeVocoderRectifierCurve();
    const formantMul = Math.pow(2, vocFormant * 0.8);
    const vocSum = offlineCtx.createGain();

    for (const freq of VOCODER_BANDS) {
      // Modulator band (голос -> огибающая)
      const modBp = offlineCtx.createBiquadFilter();
      modBp.type = 'bandpass';
      modBp.frequency.value = freq;
      modBp.Q.value = 5.5;

      const rect = offlineCtx.createWaveShaper();
      rect.curve = rectCurve;

      const envLp = offlineCtx.createBiquadFilter();
      envLp.type = 'lowpass';
      envLp.frequency.value = 32;

      // Carrier band (синтезатор -> умножение на огибающую)
      const carBp = offlineCtx.createBiquadFilter();
      carBp.type = 'bandpass';
      carBp.frequency.value = Math.max(80, Math.min(12000, freq * formantMul));
      carBp.Q.value = 5.5;

      const bandVca = offlineCtx.createGain();
      bandVca.gain.value = 0;

      chain.connect(modBp);
      modBp.connect(rect);
      rect.connect(envLp);
      envLp.connect(bandVca.gain);

      carrierBus.connect(carBp);
      carBp.connect(bandVca);
      bandVca.connect(vocSum);
    }

    // Unvoiced (чёткость согласных с/ш/т)
    if (vocUnvoiced > 0.01) {
      const unvHp = offlineCtx.createBiquadFilter();
      unvHp.type = 'highpass';
      unvHp.frequency.value = 4400;
      const unvGain = offlineCtx.createGain();
      unvGain.gain.value = vocUnvoiced * 0.65;
      chain.connect(unvHp);
      unvHp.connect(unvGain);
      unvGain.connect(vocSum);
    }

    const vocOutGain = offlineCtx.createGain();
    vocOutGain.gain.value = 1.9;
    const vocWet = offlineCtx.createGain();
    vocWet.gain.value = vocMix;
    const vocDry = offlineCtx.createGain();
    vocDry.gain.value = 1 - vocMix;
    const vocMerger = offlineCtx.createGain();

    chain.connect(vocDry);
    vocDry.connect(vocMerger);
    vocSum.connect(vocOutGain);
    vocOutGain.connect(vocWet);
    vocWet.connect(vocMerger);
    chain = vocMerger;
  }

  // =====================================================
  // 1. CHARACTER MODULE (Ghost Mods)
  // =====================================================
  if (charOn) {
    const ghost = audioSettings.ghost;

    // 1.1 Formant Shift (двойной формантный резонатор)
    if (Math.abs(ghost.formant) > 0.01 || (lfoModNode && lfo.targets.formant)) {
      const f1 = offlineCtx.createBiquadFilter();
      f1.type = 'peaking';
      const baseFreq1 = 550 * Math.pow(2.1, ghost.formant);
      f1.frequency.value = Math.max(120, Math.min(3500, baseFreq1));
      f1.Q.value = 3.2;
      f1.gain.value = 11;

      const f2 = offlineCtx.createBiquadFilter();
      f2.type = 'peaking';
      const baseFreq2 = 1650 * Math.pow(1.9, ghost.formant);
      f2.frequency.value = Math.max(350, Math.min(7500, baseFreq2));
      f2.Q.value = 4.0;
      f2.gain.value = 10;

      const shelf = offlineCtx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 2600;
      shelf.gain.value = ghost.formant * 6;

      if (lfoModNode && lfo.targets.formant) {
        const mod1 = offlineCtx.createGain();
        mod1.gain.value = Math.min(f1.frequency.value * 0.45, 700);
        lfoModNode.connect(mod1);
        mod1.connect(f1.frequency);

        const mod2 = offlineCtx.createGain();
        mod2.gain.value = Math.min(f2.frequency.value * 0.45, 1100);
        lfoModNode.connect(mod2);
        mod2.connect(f2.frequency);
      }

      chain.connect(f1);
      f1.connect(f2);
      f2.connect(shelf);
      chain = shelf;
    }

    // 1.2 Bitcrush
    if (ghost.bitcrush > 0 || (lfoModNode && lfo.targets.bitcrush)) {
      const crushNode = offlineCtx.createWaveShaper();
      crushNode.curve = makeBitcrushCurve(ghost.bitcrush > 0 ? ghost.bitcrush : 0.65);

      const wetGain = offlineCtx.createGain();
      const dryGain = offlineCtx.createGain();
      const mixer = offlineCtx.createGain();

      if (lfoModNode && lfo.targets.bitcrush) {
        wetGain.gain.value = 0.5;
        dryGain.gain.value = 0.5;

        const mod = offlineCtx.createGain();
        mod.gain.value = 0.5;
        lfoModNode.connect(mod);
        mod.connect(wetGain.gain);

        const invMod = offlineCtx.createGain();
        invMod.gain.value = -0.5;
        lfoModNode.connect(invMod);
        invMod.connect(dryGain.gain);
      } else {
        wetGain.gain.value = 1.0;
        dryGain.gain.value = 0.0;
      }

      chain.connect(crushNode);
      crushNode.connect(wetGain);
      chain.connect(dryGain);
      wetGain.connect(mixer);
      dryGain.connect(mixer);
      chain = mixer;
    }

    // 1.3 Metallic Resonance (Comb filter)
    if (ghost.metallicRes > 0 || (lfoModNode && lfo.targets.metallic)) {
      const baseDelay = 0.004 + ghost.metallicRes * 0.014;
      const delay = offlineCtx.createDelay(0.1);
      delay.delayTime.value = baseDelay;

      const feedback = offlineCtx.createGain();
      feedback.gain.value = Math.min(0.86, 0.45 + ghost.metallicRes * 0.38);

      if (lfoModNode && lfo.targets.metallic) {
        const mod = offlineCtx.createGain();
        mod.gain.value = Math.min(baseDelay * 0.65, 0.006);
        lfoModNode.connect(mod);
        mod.connect(delay.delayTime);
      }

      const wetGain = offlineCtx.createGain();
      wetGain.gain.value = 0.55;
      const dryGain = offlineCtx.createGain();
      dryGain.gain.value = 0.7;
      const merger = offlineCtx.createGain();

      chain.connect(dryGain);
      dryGain.connect(merger);
      chain.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(wetGain);
      wetGain.connect(merger);
      chain = merger;
    }

    // 1.4 Spectral Jitter (быстрая микро-модуляция задержки)
    if (ghost.jitter > 0) {
      const jitterDelay = offlineCtx.createDelay(0.05);
      jitterDelay.delayTime.value = 0.006;

      const jitterSrc = offlineCtx.createBufferSource();
      jitterSrc.buffer = createRandomLfoBuffer(offlineCtx, totalDuration, 28 + ghost.jitter * 32);
      jitterSrc.loop = true;

      const jitterDepth = offlineCtx.createGain();
      jitterDepth.gain.value = ghost.jitter * 0.0032;

      jitterSrc.connect(jitterDepth);
      jitterDepth.connect(jitterDelay.delayTime);
      jitterSrc.start(0);

      chain.connect(jitterDelay);
      chain = jitterDelay;
    }

    // 1.5 Ghost Layering (стерео «хор теней»)
    if (ghost.layering > 0) {
      const merger = offlineCtx.createGain();
      const del1 = offlineCtx.createDelay(0.1);
      del1.delayTime.value = 0.024;
      const pan1 = offlineCtx.createStereoPanner();
      pan1.pan.value = -0.65;

      const del2 = offlineCtx.createDelay(0.1);
      del2.delayTime.value = 0.047;
      const pan2 = offlineCtx.createStereoPanner();
      pan2.pan.value = 0.65;

      const layerGain = offlineCtx.createGain();
      layerGain.gain.value = ghost.layering * 0.48;

      chain.connect(merger);
      chain.connect(del1);
      del1.connect(pan1);
      pan1.connect(layerGain);

      chain.connect(del2);
      del2.connect(pan2);
      pan2.connect(layerGain);

      layerGain.connect(merger);
      chain = merger;
    }

    // 1.6 Whisper Overlay (розовый шум по огибающей голоса)
    if (ghost.whisper > 0) {
      const whisperSrc = offlineCtx.createBufferSource();
      whisperSrc.buffer = createWhisperBuffer(offlineCtx, workingBuffer, effectiveSpeed);

      const whisperFilter = offlineCtx.createBiquadFilter();
      whisperFilter.type = 'bandpass';
      whisperFilter.frequency.value = 2600;
      whisperFilter.Q.value = 1.2;

      const whisperGain = offlineCtx.createGain();
      whisperGain.gain.value = ghost.whisper * 0.85;

      const mixer = offlineCtx.createGain();
      chain.connect(mixer);
      whisperSrc.connect(whisperFilter);
      whisperFilter.connect(whisperGain);
      whisperGain.connect(mixer);
      whisperSrc.start(0);
      chain = mixer;
    }
  }

  // =====================================================
  // 2. DSP MODULE (Обработка)
  // =====================================================
  if (dspOn) {
    // 2.1 Ring Modulator (классический голос робота)
    if (audioSettings.ringMod && (audioSettings.ringModFreq || 0) > 0) {
      const carrier = offlineCtx.createOscillator();
      carrier.type = 'sine';
      carrier.frequency.value = Math.max(5, Math.min(400, audioSettings.ringModFreq || 75));

      const ringGain = offlineCtx.createGain();
      ringGain.gain.value = 0; // Умножение на осциллятор [-1..1]
      carrier.connect(ringGain.gain);
      carrier.start(0);

      const dryMix = offlineCtx.createGain();
      dryMix.gain.value = 0.28; // Немного оригинала для разборчивости речи
      const wetMix = offlineCtx.createGain();
      wetMix.gain.value = 0.85;
      const merger = offlineCtx.createGain();

      chain.connect(dryMix);
      dryMix.connect(merger);
      chain.connect(ringGain);
      ringGain.connect(wetMix);
      wetMix.connect(merger);
      chain = merger;
    }

    // 2.2 LFO Stutter Chopper
    if (lfoModNode && lfo.targets.stutter) {
      const chopper = offlineCtx.createGain();
      chopper.gain.value = 0.5;
      const mod = offlineCtx.createGain();
      mod.gain.value = 0.5;
      lfoModNode.connect(mod);
      mod.connect(chopper.gain);
      chain.connect(chopper);
      chain = chopper;
    }

    // 2.3 Short Circuit (обрывы сигнала)
    if (audioSettings.shortCircuit > 0) {
      const glitchGain = offlineCtx.createGain();
      glitchGain.gain.setValueAtTime(1.0, 0);

      const intensity = audioSettings.shortCircuit;
      const glitchCount = Math.floor(intensity * 26 * processedVoiceDuration);
      const times = [];
      for (let i = 0; i < glitchCount; i++) {
        times.push(Math.random() * Math.max(0.1, processedVoiceDuration - 0.12) + 0.05);
      }
      times.sort((a, b) => a - b);

      let lastEnd = 0;
      for (const t of times) {
        if (t < lastEnd + 0.02) continue;
        const dur = 0.012 + Math.random() * 0.055;
        glitchGain.gain.setValueAtTime(1.0, t);
        glitchGain.gain.linearRampToValueAtTime(0.0, t + 0.003);
        glitchGain.gain.setValueAtTime(0.0, t + dur);
        glitchGain.gain.linearRampToValueAtTime(1.0, t + dur + 0.003);
        lastEnd = t + dur + 0.005;
      }

      chain.connect(glitchGain);
      chain = glitchGain;
    }

    // 2.4 Distortion
    if (audioSettings.distortion > 0) {
      const dist = offlineCtx.createWaveShaper();
      dist.curve = makeDistortionCurve(audioSettings.distortion * 320);
      dist.oversample = '4x';

      const trim = offlineCtx.createGain();
      trim.gain.value = 1 / (1 + audioSettings.distortion * 0.8);

      chain.connect(dist);
      dist.connect(trim);
      chain = trim;
    }

    // 2.5 Low-Pass Filter (логарифмическая шкала)
    if (audioSettings.lowPass > 0 || (lfoModNode && lfo.targets.lowPass)) {
      const lpf = offlineCtx.createBiquadFilter();
      lpf.type = 'lowpass';
      const baseCut = 20000 * Math.pow(160 / 20000, audioSettings.lowPass);
      lpf.frequency.value = Math.max(120, Math.min(20000, baseCut));
      lpf.Q.value = 1.1;

      if (lfoModNode && lfo.targets.lowPass) {
        const mod = offlineCtx.createGain();
        mod.gain.value = Math.min(lpf.frequency.value * 0.75, 3800);
        lfoModNode.connect(mod);
        mod.connect(lpf.frequency);
      }

      chain.connect(lpf);
      chain = lpf;
    }

    // 2.6 Reverb (процедурный стерео Convolver)
    if (audioSettings.reverb > 0) {
      const convolver = offlineCtx.createConvolver();
      convolver.buffer = createReverbImpulse(offlineCtx, 1.2 + audioSettings.reverb * 1.8, 2.4);

      const wetGain = offlineCtx.createGain();
      wetGain.gain.value = audioSettings.reverb * 0.75;
      const dryGain = offlineCtx.createGain();
      dryGain.gain.value = 1.0 - audioSettings.reverb * 0.25;
      const merger = offlineCtx.createGain();

      chain.connect(dryGain);
      dryGain.connect(merger);
      chain.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(merger);
      chain = merger;
    }

    // 2.7 Spatial Pan
    if (Math.abs(audioSettings.spatialPan || 0) > 0.01) {
      const panner = offlineCtx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, audioSettings.spatialPan));
      chain.connect(panner);
      chain = panner;
    }
  }

  // --- LFO: Wet/Dry (плавное перетекание между чистым и обработанным голосом) ---
  let voiceOut = chain;
  if (lfoModNode && lfo.targets.wetDry) {
    const wetGain = offlineCtx.createGain();
    wetGain.gain.value = 0.5;
    const dryGain = offlineCtx.createGain();
    dryGain.gain.value = 0.5;

    const modWet = offlineCtx.createGain();
    modWet.gain.value = 0.5;
    lfoModNode.connect(modWet);
    modWet.connect(wetGain.gain);

    const modDry = offlineCtx.createGain();
    modDry.gain.value = -0.5;
    lfoModNode.connect(modDry);
    modDry.connect(dryGain.gain);

    const mix = offlineCtx.createGain();
    chain.connect(wetGain);
    wetGain.connect(mix);
    dryReference.connect(dryGain);
    dryGain.connect(mix);
    voiceOut = mix;
  }

  // =====================================================
  // 3. ATMOSPHERE MODULE (Окружение)
  // =====================================================
  const masterBus = offlineCtx.createGain();

  if (atmosOn) {
    let atmosVoice = voiceOut;

    // 3.1 Radio Band (полосовой фильтр рации 350..2900 Hz)
    if (atmosSettings.radio > 0) {
      const hp = offlineCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 360;
      hp.Q.value = 0.9;

      const lp = offlineCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2850;
      lp.Q.value = 1.4;

      const sat = offlineCtx.createWaveShaper();
      sat.curve = makeDistortionCurve(35);

      const wet = offlineCtx.createGain();
      wet.gain.value = atmosSettings.radio;
      const dry = offlineCtx.createGain();
      dry.gain.value = 1 - atmosSettings.radio;
      const mix = offlineCtx.createGain();

      atmosVoice.connect(dry);
      dry.connect(mix);
      atmosVoice.connect(hp);
      hp.connect(lp);
      lp.connect(sat);
      sat.connect(wet);
      wet.connect(mix);
      atmosVoice = mix;
    }

    // 3.2 Wasteland Echo (длинное бункерное эхо)
    if (atmosSettings.wastelandEcho > 0) {
      const echoDelay = offlineCtx.createDelay(1.0);
      echoDelay.delayTime.value = 0.34;

      const echoTone = offlineCtx.createBiquadFilter();
      echoTone.type = 'lowpass';
      echoTone.frequency.value = 1800;

      const echoFeedback = offlineCtx.createGain();
      echoFeedback.gain.value = Math.min(0.75, 0.25 + atmosSettings.wastelandEcho * 0.48);

      const echoWet = offlineCtx.createGain();
      echoWet.gain.value = atmosSettings.wastelandEcho * 0.65;

      const echoMix = offlineCtx.createGain();
      atmosVoice.connect(echoMix);
      atmosVoice.connect(echoDelay);
      echoDelay.connect(echoTone);
      echoTone.connect(echoFeedback);
      echoFeedback.connect(echoDelay);
      echoTone.connect(echoWet);
      echoWet.connect(echoMix);
      atmosVoice = echoMix;
    }

    atmosVoice.connect(masterBus);

    // Общая шина фоновых шумов (для Voice-Gated Atmosphere)
    const ambienceBus = offlineCtx.createGain();
    const ambienceGate = offlineCtx.createGain();
    if (atmosSettings.voiceGate) {
      ambienceGate.gain.value = 0;
      const gateSrc = offlineCtx.createBufferSource();
      gateSrc.buffer = createVoiceGateEnvelopeBuffer(offlineCtx, workingBuffer, effectiveSpeed);
      gateSrc.connect(ambienceGate.gain);
      gateSrc.start(0);
    } else {
      ambienceGate.gain.value = 1;
    }
    ambienceBus.connect(ambienceGate);
    ambienceGate.connect(masterBus);

    // 3.3 Static Noise (радиопомехи)
    if (atmosSettings.static > 0) {
      const staticSrc = offlineCtx.createBufferSource();
      staticSrc.buffer = createNoiseBuffer(offlineCtx, totalDuration, 'white');

      const staticFilter = offlineCtx.createBiquadFilter();
      staticFilter.type = 'bandpass';
      staticFilter.frequency.value = 2400;
      staticFilter.Q.value = 0.8;

      const staticGain = offlineCtx.createGain();
      staticGain.gain.value = atmosSettings.static * 0.14;

      staticSrc.connect(staticFilter);
      staticFilter.connect(staticGain);
      staticGain.connect(ambienceBus);
      staticSrc.start(0);
    }

    // 3.4 Wind Force (плавающий ветер пустоши)
    if (atmosSettings.wind > 0) {
      const windSrc = offlineCtx.createBufferSource();
      windSrc.buffer = createNoiseBuffer(offlineCtx, totalDuration, 'pink');

      const windFilter = offlineCtx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 460;
      windFilter.Q.value = 3.2;

      const windLfo = offlineCtx.createOscillator();
      windLfo.type = 'sine';
      windLfo.frequency.value = 0.24;
      const windLfoDepth = offlineCtx.createGain();
      windLfoDepth.gain.value = 220;
      windLfo.connect(windLfoDepth);
      windLfoDepth.connect(windFilter.frequency);
      windLfo.start(0);

      const windGain = offlineCtx.createGain();
      windGain.gain.value = atmosSettings.wind * 0.32;

      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(ambienceBus);
      windSrc.start(0);
    }

    // 3.5 Sub Rumble (низкочастотный гул)
    if (atmosSettings.rumble > 0) {
      const rumbleSrc = offlineCtx.createBufferSource();
      rumbleSrc.buffer = createNoiseBuffer(offlineCtx, totalDuration, 'pink');

      const rumbleFilter = offlineCtx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.value = 95;

      const rumbleGain = offlineCtx.createGain();
      rumbleGain.gain.value = atmosSettings.rumble * 0.42;

      rumbleSrc.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      rumbleGain.connect(ambienceBus);
      rumbleSrc.start(0);

      const humOsc = offlineCtx.createOscillator();
      humOsc.type = 'sine';
      humOsc.frequency.value = 54;
      const humGain = offlineCtx.createGain();
      humGain.gain.value = atmosSettings.rumble * 0.08;
      humOsc.connect(humGain);
      humGain.connect(ambienceBus);
      humOsc.start(0);
    }

    // 3.6 Radiation (счётчик Гейгера)
    if (atmosSettings.radiation > 0) {
      const radSrc = offlineCtx.createBufferSource();
      radSrc.buffer = createRadiationBuffer(offlineCtx, totalDuration, atmosSettings.radiation);

      const radFilter = offlineCtx.createBiquadFilter();
      radFilter.type = 'highpass';
      radFilter.frequency.value = 1800;

      const radGain = offlineCtx.createGain();
      radGain.gain.value = atmosSettings.radiation * 0.55;

      radSrc.connect(radFilter);
      radFilter.connect(radGain);
      radGain.connect(ambienceBus);
      radSrc.start(0);
    }

    // 3.7 Squelch (радио-щелчок в начале и в конце фразы)
    if (atmosSettings.squelch) {
      const addSquelchBurst = (startTime) => {
        const burstLen = 0.085;
        const burstSrc = offlineCtx.createBufferSource();
        burstSrc.buffer = createNoiseBuffer(offlineCtx, burstLen, 'white');

        const bp = offlineCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1900;
        bp.Q.value = 2.0;

        const env = offlineCtx.createGain();
        env.gain.setValueAtTime(0.001, startTime);
        env.gain.linearRampToValueAtTime(0.24, startTime + 0.01);
        env.gain.exponentialRampToValueAtTime(0.001, startTime + burstLen);

        burstSrc.connect(bp);
        bp.connect(env);
        env.connect(masterBus);
        burstSrc.start(startTime);

        const beep = offlineCtx.createOscillator();
        beep.type = 'sine';
        beep.frequency.value = 1280;
        const beepEnv = offlineCtx.createGain();
        beepEnv.gain.setValueAtTime(0.001, startTime);
        beepEnv.gain.linearRampToValueAtTime(0.09, startTime + 0.005);
        beepEnv.gain.exponentialRampToValueAtTime(0.001, startTime + 0.045);
        beep.connect(beepEnv);
        beepEnv.connect(masterBus);
        beep.start(startTime);
        beep.stop(startTime + 0.05);
      };

      addSquelchBurst(0.01);
      addSquelchBurst(Math.min(totalDuration - 0.12, processedVoiceDuration + 0.04));
    }
  } else {
    voiceOut.connect(masterBus);
  }

  // --- MASTER WET/DRY MIX (Equal-Power как в Ableton) ---
  const wetDryMix = Math.max(0, Math.min(1, audioSettings.wetDry ?? 1.0));
  const masterMixBus = offlineCtx.createGain();
  const masterWetGain = offlineCtx.createGain();
  const masterDryGain = offlineCtx.createGain();
  masterWetGain.gain.value = Math.sin(wetDryMix * Math.PI * 0.5);
  masterDryGain.gain.value = Math.cos(wetDryMix * Math.PI * 0.5);

  masterBus.connect(masterWetGain);
  masterWetGain.connect(masterMixBus);
  dryReference.connect(masterDryGain);
  masterDryGain.connect(masterMixBus);

  // --- MASTER COMPRESSION & LIMITING ---
  const masterComp = offlineCtx.createDynamicsCompressor();
  masterComp.threshold.value = -10;
  masterComp.knee.value = 12;
  masterComp.ratio.value = 8;
  masterComp.attack.value = 0.005;
  masterComp.release.value = 0.15;

  masterMixBus.connect(masterComp);
  masterComp.connect(offlineCtx.destination);

  source.start(0);
  if (monotoneSource) monotoneSource.start(0);
  if (dryOriginalSource) dryOriginalSource.start(0);
  const renderedBuffer = await offlineCtx.startRendering();
  const wavBlob = bufferToWav(renderedBuffer);

  return {
    blob: wavBlob,
    duration: renderedBuffer.duration,
    sampleRate: renderedBuffer.sampleRate,
    channels: renderedBuffer.numberOfChannels
  };
}

export function bufferToWav(abuffer) {
  const numOfChan = abuffer.numberOfChannels;
  const len = abuffer.length;
  const length = len * numOfChan * 2 + 44;
  const buffer = new ArrayBuffer(length);
  const view = new DataView(buffer);
  const channels = [];
  let pos = 0;

  function setUint16(data) {
    view.setUint16(pos, data, true);
    pos += 2;
  }
  function setUint32(data) {
    view.setUint32(pos, data, true);
    pos += 4;
  }

  // RIFF / WAVE header
  setUint32(0x46464952); // "RIFF"
  setUint32(length - 8);
  setUint32(0x45564157); // "WAVE"
  setUint32(0x20746d66); // "fmt "
  setUint32(16);         // PCM chunk size
  setUint16(1);          // PCM format
  setUint16(numOfChan);
  setUint32(abuffer.sampleRate);
  setUint32(abuffer.sampleRate * 2 * numOfChan);
  setUint16(numOfChan * 2);
  setUint16(16);         // 16-bit
  setUint32(0x61746164); // "data"
  setUint32(length - pos - 4);

  for (let ch = 0; ch < numOfChan; ch++) {
    channels.push(abuffer.getChannelData(ch));
  }

  let offset = 0;
  while (pos < length) {
    for (let ch = 0; ch < numOfChan; ch++) {
      const clamped = Math.max(-1, Math.min(1, channels[ch][offset]));
      const int16 = clamped < 0 ? clamped * 32768 : clamped * 32767;
      view.setInt16(pos, int16 | 0, true);
      pos += 2;
    }
    offset++;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}
