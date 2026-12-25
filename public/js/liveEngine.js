import { LFO_SHAPES, VOCODER_WAVEFORMS } from './constants.js';
import {
  applyStutter,
  createNoiseBuffer,
  createRandomLfoBuffer,
  createRadiationBuffer,
  createWhisperBuffer,
  createVoiceGateEnvelopeBuffer,
  createMonotoneRobotBuffer,
  createReverbImpulse,
  makeDistortionCurve,
  makeBitcrushCurve,
  makeChestSubCurve,
  makeThroatGritCurve,
  VOCODER_BANDS,
  makeVocoderRectifierCurve
} from './audioProcessor.js';

/**
 * Движок реального времени (Live Preview) на Web Audio API.
 * Все модули подключены в граф постоянно, поэтому кручение ползунков,
 * переключение пресетов, BYPASS и A/B (WET/DRY) срабатывают мгновенно на лету.
 */
export class LiveAudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.reverbImpulse = null;
    this.whiteNoiseBuf = null;
    this.pinkNoiseBuf = null;
    this.radBuf = null;
    this.jitterBuf = null;

    this.isPlaying = false;
    this.loop = true;
    this.monitorMode = 'WET'; // 'WET' | 'DRY'

    this.baseBuffer = null;
    this.originalBuffer = null;
    this.cachedWhisperFor = null;
    this.cachedWhisperBuf = null;
    this.cachedGateFor = null;
    this.cachedGateBuf = null;
    this.cachedMonotoneKey = null;
    this.cachedMonotoneBuf = null;
    this.cachedStutterValue = 0;
    this.cachedStutterBuffer = null;

    this.nodes = null;
    this.glitchTimer = null;
    this.startedAtCtxTime = 0;
    this.startOffset = 0;
    this.currentSpeed = 1.0;
    this.currentDuration = 0;
    this.onEndedCallback = null;

    this.lastAudioSettings = null;
    this.lastAtmosSettings = null;
    this.lastSwitches = null;
    this.lastVoiceTransform = null;
    this.lastVocoderSettings = null;
    this.lastLfoRate = 1.0;
    this.chestSubCurve = makeChestSubCurve();
    this.vocoderRectCurve = makeVocoderRectifierCurve();
  }

  ensureContext() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.connect(this.ctx.destination);

      this.reverbImpulse = createReverbImpulse(this.ctx, 2.2, 2.4);
      this.whiteNoiseBuf = createNoiseBuffer(this.ctx, 4.0, 'white');
      this.pinkNoiseBuf = createNoiseBuffer(this.ctx, 5.0, 'pink');
      this.radBuf = createRadiationBuffer(this.ctx, 6.0, 0.7);
      this.jitterBuf = createRandomLfoBuffer(this.ctx, 4.0, 42);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    return this.ctx;
  }

  getAnalyser() {
    return this.analyser;
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
    if (this.nodes?.source) {
      this.nodes.source.loop = this.loop;
    }
    if (this.nodes?.dryOriginalSrc) {
      this.nodes.dryOriginalSrc.loop = this.loop;
    }
    if (this.nodes?.monotoneSrc) {
      this.nodes.monotoneSrc.loop = this.loop;
    }
    if (this.nodes?.gateSrc) {
      this.nodes.gateSrc.loop = this.loop;
    }
    if (this.nodes?.whisperSrc) {
      this.nodes.whisperSrc.loop = this.loop;
    }
  }

  setMonitorMode(mode) {
    this.monitorMode = mode === 'DRY' ? 'DRY' : 'WET';
    this._updateMasterMix(false);
  }

  _updateMasterMix(immediate = false) {
    if (!this.nodes || !this.ctx) return;
    const now = this.ctx.currentTime;
    const tc = immediate ? 0.001 : 0.015;
    const isDrySolo = this.monitorMode === 'DRY';
    const mix = Math.max(0, Math.min(1, this.lastAudioSettings?.wetDry ?? 1.0));
    const wetVal = isDrySolo ? 0 : Math.sin(mix * Math.PI * 0.5);
    const dryVal = isDrySolo ? 1 : Math.cos(mix * Math.PI * 0.5);

    if (immediate) {
      this.nodes.monitorWetGain.gain.setValueAtTime(wetVal, now);
      this.nodes.monitorDryGain.gain.setValueAtTime(dryVal, now);
    } else {
      this.nodes.monitorWetGain.gain.setTargetAtTime(wetVal, now, tc);
      this.nodes.monitorDryGain.gain.setTargetAtTime(dryVal, now, tc);
    }
  }

  getProgress() {
    if (!this.isPlaying || !this.ctx || !this.currentDuration) {
      return { current: 0, duration: this.currentDuration || 0, ratio: 0 };
    }
    const elapsed = (this.ctx.currentTime - this.startedAtCtxTime) * this.currentSpeed;
    let pos = this.startOffset + elapsed;
    if (this.loop && this.currentDuration > 0) {
      pos = pos % this.currentDuration;
    } else {
      pos = Math.min(pos, this.currentDuration);
    }
    return {
      current: Math.max(0, pos),
      duration: this.currentDuration,
      ratio: this.currentDuration > 0 ? Math.max(0, Math.min(1, pos / this.currentDuration)) : 0
    };
  }

  stop() {
    this.isPlaying = false;
    if (this.glitchTimer) {
      clearInterval(this.glitchTimer);
      this.glitchTimer = null;
    }
    if (this.nodes) {
      const stopSafe = (n) => {
        if (!n) return;
        try { n.onended = null; n.stop(); } catch { /* ignore */ }
        try { n.disconnect(); } catch { /* ignore */ }
      };
      stopSafe(this.nodes.source);
      stopSafe(this.nodes.dryOriginalSrc);
      stopSafe(this.nodes.monotoneSrc);
      stopSafe(this.nodes.gateSrc);
      stopSafe(this.nodes.whisperSrc);
      stopSafe(this.nodes.vocOsc1);
      stopSafe(this.nodes.vocOsc2);
      stopSafe(this.nodes.vocOsc3);
      stopSafe(this.nodes.vocNoiseSrc);
      stopSafe(this.nodes.lfoOsc);
      stopSafe(this.nodes.lfoRandSrc);
      stopSafe(this.nodes.jitterSrc);
      stopSafe(this.nodes.ringCarrier);
      stopSafe(this.nodes.staticSrc);
      stopSafe(this.nodes.windSrc);
      stopSafe(this.nodes.windLfo);
      stopSafe(this.nodes.rumbleSrc);
      stopSafe(this.nodes.humOsc);
      stopSafe(this.nodes.radSrc);
      try { this.nodes.masterComp.disconnect(); } catch { /* ignore */ }
      this.nodes = null;
    }
  }

  swapSourceBuffer(newFxBuffer, originalBuffer = null) {
    if (!this.isPlaying || !newFxBuffer) return;
    const prog = this.getProgress();
    const targetOffset = prog.ratio * newFxBuffer.duration;
    this.start(newFxBuffer, this.lastAudioSettings, this.lastAtmosSettings, this.lastSwitches, {
      offset: targetOffset,
      onEnded: this.onEndedCallback,
      originalBuffer: originalBuffer || this.originalBuffer,
      voiceTransform: this.lastVoiceTransform,
      vocoderSettings: this.lastVocoderSettings
    });
  }

  start(sourceBuffer, audioSettings, atmosSettings, switches, { offset = 0, onEnded = null, originalBuffer = null, voiceTransform = null, vocoderSettings = null } = {}) {
    this.stop();
    const ctx = this.ensureContext();

    this.baseBuffer = sourceBuffer;
    this.originalBuffer = originalBuffer || sourceBuffer;
    this.lastAudioSettings = audioSettings;
    this.lastAtmosSettings = atmosSettings;
    this.lastSwitches = switches;
    this.lastVoiceTransform = voiceTransform;
    this.lastVocoderSettings = vocoderSettings;
    this.onEndedCallback = onEnded;

    // Кэшируем whisper-буфер 1 раз на файл (для 0ms кручения в реальном времени)
    if (this.cachedWhisperFor !== sourceBuffer) {
      this.cachedWhisperBuf = createWhisperBuffer(ctx, sourceBuffer, 1.0);
      this.cachedWhisperFor = sourceBuffer;
      this.cachedStutterValue = 0;
      this.cachedStutterBuffer = null;
      this.cachedGateFor = null;
      this.cachedGateBuf = null;
      this.cachedMonotoneKey = null;
      this.cachedMonotoneBuf = null;
    }

    const useStutter = switches.dsp && audioSettings.stutter > 0;
    let activeBuf = sourceBuffer;
    if (useStutter) {
      if (Math.abs(this.cachedStutterValue - audioSettings.stutter) > 0.02 || !this.cachedStutterBuffer) {
        this.cachedStutterBuffer = applyStutter(sourceBuffer, audioSettings.stutter);
        this.cachedStutterValue = audioSettings.stutter;
      }
      activeBuf = this.cachedStutterBuffer;
    }

    // Кэшируем огибающую Voice-Gated Atmosphere для activeBuf
    if (this.cachedGateFor !== activeBuf) {
      this.cachedGateBuf = createVoiceGateEnvelopeBuffer(ctx, activeBuf, 1.0);
      this.cachedGateFor = activeBuf;
    }

    // Кэшируем Monotone Robot буфер по запросу (когда monotone > 0)
    const wantMonotone = switches.dsp && (audioSettings.monotone || 0) > 0.01;
    const monoFreq = Math.round(audioSettings.monotoneFreq || 120);
    const monoKey = `${activeBuf.length}_${monoFreq}`;
    if (wantMonotone && (this.cachedMonotoneKey !== monoKey || !this.cachedMonotoneBuf)) {
      this.cachedMonotoneBuf = createMonotoneRobotBuffer(ctx, activeBuf, monoFreq);
      this.cachedMonotoneKey = monoKey;
    }

    this.currentDuration = activeBuf.duration;
    const safeOffset = Math.max(0, Math.min(offset, Math.max(0, activeBuf.duration - 0.05)));
    this.startOffset = safeOffset;
    this.startedAtCtxTime = ctx.currentTime;

    // 1. Источник FX, Монотонный робот и синхронный чистый оригинал
    const source = ctx.createBufferSource();
    source.buffer = activeBuf;
    source.loop = this.loop;

    const monotoneDryGain = ctx.createGain();
    const monotoneWetGain = ctx.createGain();
    const voiceEntry = ctx.createGain();
    source.connect(monotoneDryGain);
    monotoneDryGain.connect(voiceEntry);

    let monotoneSrc = null;
    if (this.cachedMonotoneBuf && this.cachedMonotoneKey === monoKey) {
      monotoneSrc = ctx.createBufferSource();
      monotoneSrc.buffer = this.cachedMonotoneBuf;
      monotoneSrc.loop = this.loop;
      monotoneSrc.connect(monotoneWetGain);
      monotoneWetGain.connect(voiceEntry);
    }

    const dryTap = ctx.createGain();
    const sameLengthAsOriginal = Boolean(
      this.originalBuffer &&
      this.originalBuffer !== activeBuf &&
      Math.abs(this.originalBuffer.duration - activeBuf.duration) < 0.15
    );

    let dryOriginalSrc = null;
    if (sameLengthAsOriginal) {
      dryOriginalSrc = ctx.createBufferSource();
      dryOriginalSrc.buffer = this.originalBuffer;
      dryOriginalSrc.loop = this.loop;
      dryOriginalSrc.connect(dryTap);
    } else {
      source.connect(dryTap);
    }

    // 2. LFO Engine
    const lfoOsc = ctx.createOscillator();
    const lfoOscGain = ctx.createGain();
    const lfoRandSrc = ctx.createBufferSource();
    lfoRandSrc.buffer = createRandomLfoBuffer(ctx, 8.0, audioSettings.lfo.rate || 1);
    lfoRandSrc.loop = true;
    const lfoRandGain = ctx.createGain();
    const lfoMasterGain = ctx.createGain();

    lfoOsc.connect(lfoOscGain);
    lfoOscGain.connect(lfoMasterGain);
    lfoRandSrc.connect(lfoRandGain);
    lfoRandGain.connect(lfoMasterGain);

    const lfoPitchMod = ctx.createGain();
    const lfoFormant1Mod = ctx.createGain();
    const lfoFormant2Mod = ctx.createGain();
    const lfoBitcrushWetMod = ctx.createGain();
    const lfoBitcrushDryMod = ctx.createGain();
    const lfoMetallicMod = ctx.createGain();
    const lfoStutterMod = ctx.createGain();
    const lfoLpfMod = ctx.createGain();
    const lfoWetMod = ctx.createGain();
    const lfoDryMod = ctx.createGain();

    lfoMasterGain.connect(lfoPitchMod);
    lfoPitchMod.connect(source.detune);
    if (monotoneSrc) lfoPitchMod.connect(monotoneSrc.detune);

    // 2.5 VOICE BODY SHAPING (Chest/Baritone, Voice Weight, Throat Grit — 0ms Live!)
    const chestEq1 = ctx.createBiquadFilter();
    chestEq1.type = 'peaking';
    chestEq1.frequency.value = 165;
    chestEq1.Q.value = 1.1;

    const chestEq2 = ctx.createBiquadFilter();
    chestEq2.type = 'peaking';
    chestEq2.frequency.value = 310;
    chestEq2.Q.value = 1.4;

    const subDetect = ctx.createBiquadFilter();
    subDetect.type = 'bandpass';
    subDetect.frequency.value = 280;
    subDetect.Q.value = 0.9;
    const subShaper = ctx.createWaveShaper();
    subShaper.curve = this.chestSubCurve;
    const subHp = ctx.createBiquadFilter();
    subHp.type = 'highpass';
    subHp.frequency.value = 75;
    const subLp = ctx.createBiquadFilter();
    subLp.type = 'lowpass';
    subLp.frequency.value = 210;
    subLp.Q.value = 0.9;
    const subGain = ctx.createGain();

    const chestOut = ctx.createGain();
    voiceEntry.connect(chestEq1);
    chestEq1.connect(chestEq2);
    chestEq2.connect(chestOut);
    voiceEntry.connect(subDetect);
    subDetect.connect(subShaper);
    subShaper.connect(subHp);
    subHp.connect(subLp);
    subLp.connect(subGain);
    subGain.connect(chestOut);

    // Voice Weight / Spectral Tilt
    const airShelf = ctx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.value = 3200;
    const presenceCut = ctx.createBiquadFilter();
    presenceCut.type = 'peaking';
    presenceCut.frequency.value = 2400;
    presenceCut.Q.value = 1.5;
    const midWeight = ctx.createBiquadFilter();
    midWeight.type = 'peaking';
    midWeight.frequency.value = 650;
    midWeight.Q.value = 1.1;

    chestOut.connect(airShelf);
    airShelf.connect(presenceCut);
    presenceCut.connect(midWeight);

    // Throat Grit
    const gritBp = ctx.createBiquadFilter();
    gritBp.type = 'bandpass';
    gritBp.frequency.value = 650;
    gritBp.Q.value = 0.7;
    const gritShaper = ctx.createWaveShaper();
    gritShaper.oversample = '2x';
    const gritLp = ctx.createBiquadFilter();
    gritLp.type = 'lowpass';
    gritLp.frequency.value = 2400;
    const gritWet = ctx.createGain();
    const gritDry = ctx.createGain();
    const bodyOut = ctx.createGain();

    midWeight.connect(gritDry);
    gritDry.connect(bodyOut);
    midWeight.connect(gritBp);
    gritBp.connect(gritShaper);
    gritShaper.connect(gritLp);
    gritLp.connect(gritWet);
    gritWet.connect(bodyOut);

    // 2.8 VOCODER BLOCK (14-band Analog-Style Vocoder — 0ms Live!)
    const vocCarrierBus = ctx.createGain();
    const vocOsc1 = ctx.createOscillator();
    const vocOsc2 = ctx.createOscillator();
    const vocOsc3 = ctx.createOscillator();
    vocOsc1.type = 'sawtooth';
    vocOsc2.type = 'sawtooth';
    vocOsc3.type = 'sawtooth';
    const vocOsc1Gain = ctx.createGain();
    const vocOsc2Gain = ctx.createGain();
    const vocOsc3Gain = ctx.createGain();

    vocOsc1.connect(vocOsc1Gain); vocOsc1Gain.connect(vocCarrierBus);
    vocOsc2.connect(vocOsc2Gain); vocOsc2Gain.connect(vocCarrierBus);
    vocOsc3.connect(vocOsc3Gain); vocOsc3Gain.connect(vocCarrierBus);

    const vocNoiseSrc = ctx.createBufferSource();
    vocNoiseSrc.buffer = this.whiteNoiseBuf;
    vocNoiseSrc.loop = true;
    const vocNoiseGain = ctx.createGain();
    vocNoiseSrc.connect(vocNoiseGain);
    vocNoiseGain.connect(vocCarrierBus);

    const vocSum = ctx.createGain();
    const vocCarFilters = [];
    for (const freq of VOCODER_BANDS) {
      const modBp = ctx.createBiquadFilter();
      modBp.type = 'bandpass';
      modBp.frequency.value = freq;
      modBp.Q.value = 5.5;

      const rect = ctx.createWaveShaper();
      rect.curve = this.vocoderRectCurve;

      const envLp = ctx.createBiquadFilter();
      envLp.type = 'lowpass';
      envLp.frequency.value = 32;

      const carBp = ctx.createBiquadFilter();
      carBp.type = 'bandpass';
      carBp.frequency.value = freq;
      carBp.Q.value = 5.5;
      vocCarFilters.push({ baseFreq: freq, node: carBp });

      const bandVca = ctx.createGain();
      bandVca.gain.value = 0;

      bodyOut.connect(modBp);
      modBp.connect(rect);
      rect.connect(envLp);
      envLp.connect(bandVca.gain);

      vocCarrierBus.connect(carBp);
      carBp.connect(bandVca);
      bandVca.connect(vocSum);
    }

    const vocUnvHp = ctx.createBiquadFilter();
    vocUnvHp.type = 'highpass';
    vocUnvHp.frequency.value = 4400;
    const vocUnvGain = ctx.createGain();
    bodyOut.connect(vocUnvHp);
    vocUnvHp.connect(vocUnvGain);
    vocUnvGain.connect(vocSum);

    const vocOutGain = ctx.createGain();
    vocOutGain.gain.value = 1.9;
    const vocWet = ctx.createGain();
    const vocDry = ctx.createGain();
    const vocOut = ctx.createGain();

    bodyOut.connect(vocDry);
    vocDry.connect(vocOut);
    vocSum.connect(vocOutGain);
    vocOutGain.connect(vocWet);
    vocWet.connect(vocOut);

    // 3. CHARACTER BLOCK
    const charIn = ctx.createGain();
    const charDry = ctx.createGain();
    const charWet = ctx.createGain();
    const charOut = ctx.createGain();
    vocOut.connect(charIn);
    charIn.connect(charDry);
    charDry.connect(charOut);

    // 3.1 Formant
    const f1 = ctx.createBiquadFilter();
    f1.type = 'peaking';
    f1.Q.value = 3.2;
    const f2 = ctx.createBiquadFilter();
    f2.type = 'peaking';
    f2.Q.value = 4.0;
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 2600;

    lfoMasterGain.connect(lfoFormant1Mod);
    lfoFormant1Mod.connect(f1.frequency);
    lfoMasterGain.connect(lfoFormant2Mod);
    lfoFormant2Mod.connect(f2.frequency);

    charIn.connect(f1);
    f1.connect(f2);
    f2.connect(shelf);

    // 3.2 Bitcrush
    const crushShaper = ctx.createWaveShaper();
    const crushWet = ctx.createGain();
    const crushDry = ctx.createGain();
    const crushOut = ctx.createGain();

    shelf.connect(crushShaper);
    crushShaper.connect(crushWet);
    shelf.connect(crushDry);
    crushWet.connect(crushOut);
    crushDry.connect(crushOut);

    lfoMasterGain.connect(lfoBitcrushWetMod);
    lfoBitcrushWetMod.connect(crushWet.gain);
    lfoMasterGain.connect(lfoBitcrushDryMod);
    lfoBitcrushDryMod.connect(crushDry.gain);

    // 3.3 Metallic Resonance
    const metalDelay = ctx.createDelay(0.1);
    const metalFb = ctx.createGain();
    const metalWet = ctx.createGain();
    const metalDry = ctx.createGain();
    const metalOut = ctx.createGain();

    crushOut.connect(metalDry);
    metalDry.connect(metalOut);
    crushOut.connect(metalDelay);
    metalDelay.connect(metalFb);
    metalFb.connect(metalDelay);
    metalDelay.connect(metalWet);
    metalWet.connect(metalOut);

    lfoMasterGain.connect(lfoMetallicMod);
    lfoMetallicMod.connect(metalDelay.delayTime);

    // 3.4 Spectral Jitter
    const jitterDelay = ctx.createDelay(0.05);
    jitterDelay.delayTime.value = 0.006;
    const jitterSrc = ctx.createBufferSource();
    jitterSrc.buffer = this.jitterBuf;
    jitterSrc.loop = true;
    const jitterDepth = ctx.createGain();
    jitterSrc.connect(jitterDepth);
    jitterDepth.connect(jitterDelay.delayTime);
    metalOut.connect(jitterDelay);

    // 3.5 Ghost Layering
    const layerOut = ctx.createGain();
    const del1 = ctx.createDelay(0.1);
    del1.delayTime.value = 0.024;
    const pan1 = ctx.createStereoPanner();
    pan1.pan.value = -0.65;
    const del2 = ctx.createDelay(0.1);
    del2.delayTime.value = 0.047;
    const pan2 = ctx.createStereoPanner();
    pan2.pan.value = 0.65;
    const layerGain = ctx.createGain();

    jitterDelay.connect(layerOut);
    jitterDelay.connect(del1); del1.connect(pan1); pan1.connect(layerGain);
    jitterDelay.connect(del2); del2.connect(pan2); pan2.connect(layerGain);
    layerGain.connect(layerOut);

    // 3.6 Whisper Overlay
    const whisperSrc = ctx.createBufferSource();
    whisperSrc.buffer = this.cachedWhisperBuf;
    whisperSrc.loop = this.loop;
    const whisperFilter = ctx.createBiquadFilter();
    whisperFilter.type = 'bandpass';
    whisperFilter.frequency.value = 2600;
    whisperFilter.Q.value = 1.2;
    const whisperGain = ctx.createGain();

    whisperSrc.connect(whisperFilter);
    whisperFilter.connect(whisperGain);
    whisperGain.connect(layerOut);

    layerOut.connect(charWet);
    charWet.connect(charOut);

    // 4. DSP BLOCK
    const dspDry = ctx.createGain();
    const dspWet = ctx.createGain();
    const dspOut = ctx.createGain();
    charOut.connect(dspDry);
    dspDry.connect(dspOut);

    // 4.1 Ring Modulator
    const ringCarrier = ctx.createOscillator();
    ringCarrier.type = 'sine';
    const ringNode = ctx.createGain();
    ringNode.gain.value = 0;
    ringCarrier.connect(ringNode.gain);

    const ringDry = ctx.createGain();
    const ringWet = ctx.createGain();
    const ringOut = ctx.createGain();
    charOut.connect(ringDry);
    ringDry.connect(ringOut);
    charOut.connect(ringNode);
    ringNode.connect(ringWet);
    ringWet.connect(ringOut);

    // 4.2 Stutter Chopper (LFO)
    const chopperGain = ctx.createGain();
    lfoMasterGain.connect(lfoStutterMod);
    lfoStutterMod.connect(chopperGain.gain);
    ringOut.connect(chopperGain);

    // 4.3 Short Circuit
    const glitchGain = ctx.createGain();
    glitchGain.gain.value = 1.0;
    chopperGain.connect(glitchGain);

    // 4.4 Distortion
    const distShaper = ctx.createWaveShaper();
    distShaper.oversample = '4x';
    const distWet = ctx.createGain();
    const distDry = ctx.createGain();
    const distOut = ctx.createGain();

    glitchGain.connect(distDry);
    distDry.connect(distOut);
    glitchGain.connect(distShaper);
    distShaper.connect(distWet);
    distWet.connect(distOut);

    // 4.5 Low-Pass Filter
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.Q.value = 1.1;
    lfoMasterGain.connect(lfoLpfMod);
    lfoLpfMod.connect(lpf.frequency);
    distOut.connect(lpf);

    // 4.6 Reverb
    const convolver = ctx.createConvolver();
    convolver.buffer = this.reverbImpulse;
    const revWet = ctx.createGain();
    const revDry = ctx.createGain();
    const revOut = ctx.createGain();

    lpf.connect(revDry);
    revDry.connect(revOut);
    lpf.connect(convolver);
    convolver.connect(revWet);
    revWet.connect(revOut);

    // 4.7 Spatial Pan
    const panner = ctx.createStereoPanner();
    revOut.connect(panner);
    panner.connect(dspWet);
    dspWet.connect(dspOut);

    // 5. LFO Wet/Dry mix
    const fxMixWet = ctx.createGain();
    const fxMixDry = ctx.createGain();
    const voicePostFx = ctx.createGain();
    dspOut.connect(fxMixWet);
    fxMixWet.connect(voicePostFx);
    dryTap.connect(fxMixDry);
    fxMixDry.connect(voicePostFx);

    lfoMasterGain.connect(lfoWetMod);
    lfoWetMod.connect(fxMixWet.gain);
    lfoMasterGain.connect(lfoDryMod);
    lfoDryMod.connect(fxMixDry.gain);

    // 6. ATMOSPHERE BLOCK
    const radioHp = ctx.createBiquadFilter();
    radioHp.type = 'highpass';
    radioHp.frequency.value = 360;
    const radioLp = ctx.createBiquadFilter();
    radioLp.type = 'lowpass';
    radioLp.frequency.value = 2850;
    radioLp.Q.value = 1.4;
    const radioSat = ctx.createWaveShaper();
    radioSat.curve = makeDistortionCurve(35);

    const radioWet = ctx.createGain();
    const radioDry = ctx.createGain();
    const radioOut = ctx.createGain();
    voicePostFx.connect(radioDry);
    radioDry.connect(radioOut);
    voicePostFx.connect(radioHp);
    radioHp.connect(radioLp);
    radioLp.connect(radioSat);
    radioSat.connect(radioWet);
    radioWet.connect(radioOut);

    // Wasteland Echo
    const echoDelay = ctx.createDelay(1.0);
    echoDelay.delayTime.value = 0.34;
    const echoTone = ctx.createBiquadFilter();
    echoTone.type = 'lowpass';
    echoTone.frequency.value = 1800;
    const echoFb = ctx.createGain();
    const echoWet = ctx.createGain();
    const atmosBus = ctx.createGain();

    radioOut.connect(atmosBus);
    radioOut.connect(echoDelay);
    echoDelay.connect(echoTone);
    echoTone.connect(echoFb);
    echoFb.connect(echoDelay);
    echoTone.connect(echoWet);
    echoWet.connect(atmosBus);

    // Общая шина фоновых шумов + Voice-Gated Atmosphere (0ms переключение!)
    const ambienceBus = ctx.createGain();
    const ambienceGate = ctx.createGain();
    const gateSrc = ctx.createBufferSource();
    gateSrc.buffer = this.cachedGateBuf;
    gateSrc.loop = this.loop;
    const gateModGain = ctx.createGain();
    gateSrc.connect(gateModGain);
    gateModGain.connect(ambienceGate.gain);
    ambienceBus.connect(ambienceGate);
    ambienceGate.connect(atmosBus);

    // Background ambience generators
    const staticSrc = ctx.createBufferSource();
    staticSrc.buffer = this.whiteNoiseBuf;
    staticSrc.loop = true;
    const staticFilter = ctx.createBiquadFilter();
    staticFilter.type = 'bandpass';
    staticFilter.frequency.value = 2400;
    staticFilter.Q.value = 0.8;
    const staticGain = ctx.createGain();
    staticSrc.connect(staticFilter);
    staticFilter.connect(staticGain);
    staticGain.connect(ambienceBus);

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.pinkNoiseBuf;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 460;
    windFilter.Q.value = 3.2;
    const windLfo = ctx.createOscillator();
    windLfo.frequency.value = 0.24;
    const windLfoDepth = ctx.createGain();
    windLfoDepth.gain.value = 220;
    windLfo.connect(windLfoDepth);
    windLfoDepth.connect(windFilter.frequency);
    const windGain = ctx.createGain();
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(ambienceBus);

    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = this.pinkNoiseBuf;
    rumbleSrc.loop = true;
    const rumbleFilter = ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.value = 95;
    const rumbleGain = ctx.createGain();
    rumbleSrc.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(ambienceBus);

    const humOsc = ctx.createOscillator();
    humOsc.type = 'sine';
    humOsc.frequency.value = 54;
    const humGain = ctx.createGain();
    humOsc.connect(humGain);
    humGain.connect(ambienceBus);

    const radSrc = ctx.createBufferSource();
    radSrc.buffer = this.radBuf;
    radSrc.loop = true;
    const radFilter = ctx.createBiquadFilter();
    radFilter.type = 'highpass';
    radFilter.frequency.value = 1800;
    const radGain = ctx.createGain();
    radSrc.connect(radFilter);
    radFilter.connect(radGain);
    radGain.connect(ambienceBus);

    // 7. A/B MONITOR (WET vs DRY) & MASTER COMPRESSOR
    const monitorWetGain = ctx.createGain();
    const monitorDryGain = ctx.createGain();
    const masterComp = ctx.createDynamicsCompressor();
    masterComp.threshold.value = -10;
    masterComp.knee.value = 12;
    masterComp.ratio.value = 8;
    masterComp.attack.value = 0.005;
    masterComp.release.value = 0.15;

    atmosBus.connect(monitorWetGain);
    dryTap.connect(monitorDryGain);
    monitorWetGain.connect(masterComp);
    monitorDryGain.connect(masterComp);
    masterComp.connect(this.analyser);

    this.nodes = {
      source, dryOriginalSrc, monotoneSrc, monotoneDryGain, monotoneWetGain, gateSrc, gateModGain, ambienceGate, whisperSrc,
      chestEq1, chestEq2, subGain, airShelf, presenceCut, midWeight, gritShaper, gritWet, gritDry,
      vocOsc1, vocOsc2, vocOsc3, vocOsc1Gain, vocOsc2Gain, vocOsc3Gain, vocNoiseSrc, vocNoiseGain, vocCarFilters, vocUnvGain, vocWet, vocDry,
      lfoOsc, lfoOscGain, lfoRandSrc, lfoRandGain, lfoMasterGain,
      lfoPitchMod, lfoFormant1Mod, lfoFormant2Mod,
      lfoBitcrushWetMod, lfoBitcrushDryMod, lfoMetallicMod,
      lfoStutterMod, lfoLpfMod, lfoWetMod, lfoDryMod,
      charDry, charWet, f1, f2, shelf,
      crushShaper, crushWet, crushDry,
      metalDelay, metalFb, metalWet, metalDry,
      jitterSrc, jitterDepth, layerGain, whisperGain,
      dspDry, dspWet, ringCarrier, ringDry, ringWet,
      chopperGain, glitchGain, distShaper, distWet, distDry,
      lpf, revWet, revDry, panner,
      fxMixWet, fxMixDry,
      radioWet, radioDry, echoFb, echoWet,
      staticSrc, staticGain, windSrc, windLfo, windGain,
      rumbleSrc, rumbleGain, humOsc, humGain, radSrc, radGain,
      monitorWetGain, monitorDryGain, masterComp
    };

    // Применяем текущие настройки до запуска
    this.applySettings(audioSettings, atmosSettings, switches, true, voiceTransform, vocoderSettings);
    this._updateMasterMix(true);

    // Запускаем все источники
    const now = ctx.currentTime;
    source.start(now, safeOffset);
    if (monotoneSrc) monotoneSrc.start(now, safeOffset);
    gateSrc.start(now, safeOffset % Math.max(0.05, this.cachedGateBuf.duration));
    if (dryOriginalSrc) {
      const dryOff = safeOffset % Math.max(0.05, this.originalBuffer.duration);
      dryOriginalSrc.start(now, dryOff);
    }
    const whisperOffset = safeOffset % Math.max(0.05, this.cachedWhisperBuf.duration);
    whisperSrc.start(now, whisperOffset);
    vocOsc1.start(now);
    vocOsc2.start(now);
    vocOsc3.start(now);
    vocNoiseSrc.start(now);
    lfoOsc.start(now);
    lfoRandSrc.start(now);
    jitterSrc.start(now);
    ringCarrier.start(now);
    staticSrc.start(now);
    windSrc.start(now);
    windLfo.start(now);
    rumbleSrc.start(now);
    humOsc.start(now);
    radSrc.start(now);

    this.isPlaying = true;

    // Живой Short Circuit планировщик
    this.glitchTimer = setInterval(() => {
      if (!this.isPlaying || !this.nodes || !this.lastSwitches?.dsp) return;
      const sc = this.lastAudioSettings?.shortCircuit || 0;
      if (sc <= 0) return;
      if (Math.random() < sc * 0.65) {
        const t = this.ctx.currentTime + 0.005;
        const dur = 0.014 + Math.random() * 0.05;
        const g = this.nodes.glitchGain.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(1.0, t);
        g.linearRampToValueAtTime(0.0, t + 0.003);
        g.setValueAtTime(0.0, t + dur);
        g.linearRampToValueAtTime(1.0, t + dur + 0.003);
      }
    }, 95);

    source.onended = () => {
      if (!this.loop && this.isPlaying) {
        this.stop();
        if (this.onEndedCallback) this.onEndedCallback();
      }
    };
  }

  /**
   * Мгновенно обновляет все параметры прямо во время воспроизведения.
   */
  applySettings(audioSettings, atmosSettings, switches, immediate = false, voiceTransform = undefined, vocoderSettings = undefined) {
    this.lastAudioSettings = audioSettings;
    this.lastAtmosSettings = atmosSettings;
    this.lastSwitches = switches;
    if (voiceTransform !== undefined) {
      this.lastVoiceTransform = voiceTransform;
    }
    if (vocoderSettings !== undefined) {
      this.lastVocoderSettings = vocoderSettings;
    }

    if (!this.nodes || !this.ctx) return;

    const n = this.nodes;
    const now = this.ctx.currentTime;
    const tc = immediate ? 0.001 : 0.02;
    const setParam = (param, val) => {
      if (immediate) param.setValueAtTime(val, now);
      else param.setTargetAtTime(val, now, tc);
    };

    const dspOn = Boolean(switches.dsp);
    const charOn = Boolean(switches.character);
    const atmosOn = Boolean(switches.atmosphere);
    const ghost = audioSettings.ghost;
    const lfo = audioSettings.lfo;
    const lfoOn = Boolean(lfo && lfo.enabled && lfo.depth > 0);

    // Если изменился Stutter (буферный эффект), мягко пересобираем буфер и продолжаем с той же позиции
    const wantStutter = dspOn && audioSettings.stutter > 0;
    const stutterChanged = wantStutter
      ? Math.abs(this.cachedStutterValue - audioSettings.stutter) > 0.04
      : this.cachedStutterValue > 0;

    const wantMonotone = dspOn && (audioSettings.monotone || 0) > 0.01;
    const activeBufLen = this.nodes.source.buffer.length;
    const desiredMonoKey = `${activeBufLen}_${Math.round(audioSettings.monotoneFreq || 120)}`;
    const needMonotoneRebuild = wantMonotone && (!n.monotoneSrc || this.cachedMonotoneKey !== desiredMonoKey);

    if (!immediate && (stutterChanged || needMonotoneRebuild) && this.baseBuffer) {
      const prog = this.getProgress();
      const ratio = prog.ratio;
      if (!wantStutter) {
        this.cachedStutterValue = 0;
        this.cachedStutterBuffer = null;
      }
      this.start(this.baseBuffer, audioSettings, atmosSettings, switches, {
        offset: ratio * this.baseBuffer.duration,
        onEnded: this.onEndedCallback,
        originalBuffer: this.originalBuffer,
        voiceTransform: this.lastVoiceTransform,
        vocoderSettings: this.lastVocoderSettings
      });
      return;
    }

    // Монотонный робот (0ms микс, если буфер уже в графе)
    const monoAmt = wantMonotone && n.monotoneSrc ? Math.max(0, Math.min(1, audioSettings.monotone || 0)) : 0;
    setParam(n.monotoneDryGain.gain, 1 - monoAmt);
    setParam(n.monotoneWetGain.gain, monoAmt);

    // VOICE BODY SHAPING (Chest / Baritone, Voice Weight, Throat Grit — 0ms Live!)
    const vtOn = Boolean(switches.transform && this.lastVoiceTransform);
    const chest = vtOn ? Math.max(0, Math.min(1, this.lastVoiceTransform.chest || 0)) : 0;
    const weight = vtOn ? Math.max(-1, Math.min(1, this.lastVoiceTransform.weight || 0)) : 0;
    const grit = vtOn ? Math.max(0, Math.min(1, this.lastVoiceTransform.grit || 0)) : 0;

    setParam(n.chestEq1.gain, chest * 11);
    setParam(n.chestEq2.gain, chest * 4.5);
    setParam(n.subGain.gain, chest * 0.55);

    setParam(n.airShelf.gain, -weight * 9.0);
    setParam(n.presenceCut.gain, -weight * 4.5);
    setParam(n.midWeight.gain, weight * 5.0);

    if (grit > 0.01) {
      n.gritShaper.curve = makeThroatGritCurve(grit);
      setParam(n.gritWet.gain, grit * 0.42);
      setParam(n.gritDry.gain, 1.0 - grit * 0.15);
    } else {
      setParam(n.gritWet.gain, 0);
      setParam(n.gritDry.gain, 1.0);
    }

    // VOCODER (14-band Live 0ms!)
    const vocOn = Boolean(switches.vocoder && this.lastVocoderSettings);
    const voc = this.lastVocoderSettings || {};
    const vocFreq = Math.max(45, Math.min(320, voc.freq || 110));
    const vocFormant = Math.max(-1, Math.min(1, voc.formant || 0));
    const vocUnv = Math.max(0, Math.min(1, voc.unvoiced ?? 0.35));
    const vocMix = vocOn ? Math.max(0, Math.min(1, voc.mix ?? 0.9)) : 0;
    const vocWave = voc.waveform || VOCODER_WAVEFORMS.CHORD;

    setParam(n.vocOsc1.frequency, vocFreq);
    setParam(n.vocOsc2.frequency, vocFreq * 1.498);
    setParam(n.vocOsc3.frequency, vocFreq * 2.0);

    if (!vocOn) {
      setParam(n.vocOsc1Gain.gain, 0);
      setParam(n.vocOsc2Gain.gain, 0);
      setParam(n.vocOsc3Gain.gain, 0);
      setParam(n.vocNoiseGain.gain, 0);
    } else if (vocWave === VOCODER_WAVEFORMS.NOISE) {
      setParam(n.vocOsc1Gain.gain, 0);
      setParam(n.vocOsc2Gain.gain, 0);
      setParam(n.vocOsc3Gain.gain, 0);
      setParam(n.vocNoiseGain.gain, 0.65);
    } else if (vocWave === VOCODER_WAVEFORMS.CHORD) {
      n.vocOsc1.type = 'sawtooth';
      setParam(n.vocOsc1Gain.gain, 0.45);
      setParam(n.vocOsc2Gain.gain, 0.35);
      setParam(n.vocOsc3Gain.gain, 0.25);
      setParam(n.vocNoiseGain.gain, 0);
    } else {
      n.vocOsc1.type = vocWave === VOCODER_WAVEFORMS.SQUARE ? 'square' : 'sawtooth';
      setParam(n.vocOsc1Gain.gain, vocWave === VOCODER_WAVEFORMS.SQUARE ? 0.55 : 0.7);
      setParam(n.vocOsc2Gain.gain, 0);
      setParam(n.vocOsc3Gain.gain, 0);
      setParam(n.vocNoiseGain.gain, 0);
    }

    const formantMul = Math.pow(2, vocFormant * 0.8);
    for (const f of n.vocCarFilters) {
      setParam(f.node.frequency, Math.max(80, Math.min(12000, f.baseFreq * formantMul)));
    }
    setParam(n.vocUnvGain.gain, vocOn ? vocUnv * 0.65 : 0);
    setParam(n.vocWet.gain, vocMix);
    setParam(n.vocDry.gain, 1 - vocMix);

    // Speed & Pitch
    const prevProgress = !immediate ? this.getProgress() : null;
    const speed = dspOn ? Math.max(0.5, Math.min(2.0, audioSettings.speed || 1.0)) : 1.0;
    if (prevProgress && Math.abs(speed - this.currentSpeed) > 0.001) {
      this.startOffset = prevProgress.current;
      this.startedAtCtxTime = now;
    }
    this.currentSpeed = speed;
    setParam(n.source.playbackRate, speed);
    if (n.monotoneSrc) setParam(n.monotoneSrc.playbackRate, speed);
    if (n.gateSrc) setParam(n.gateSrc.playbackRate, speed);
    if (n.dryOriginalSrc) setParam(n.dryOriginalSrc.playbackRate, speed);
    setParam(n.whisperSrc.playbackRate, speed);
    const detuneVal = dspOn ? (audioSettings.pitch || 0) : 0;
    setParam(n.source.detune, detuneVal);
    if (n.monotoneSrc) setParam(n.monotoneSrc.detune, detuneVal);

    // LFO
    setParam(n.lfoMasterGain.gain, lfoOn ? lfo.depth : 0);
    const isRandomLfo = lfo.shape === LFO_SHAPES.RANDOM;
    if (!isRandomLfo) {
      n.lfoOsc.type = lfo.shape || 'sine';
      setParam(n.lfoOsc.frequency, Math.max(0.1, lfo.rate || 1));
      setParam(n.lfoOscGain.gain, 1);
      setParam(n.lfoRandGain.gain, 0);
    } else {
      setParam(n.lfoOscGain.gain, 0);
      setParam(n.lfoRandGain.gain, 1);
      const rateRatio = Math.max(0.1, (lfo.rate || 1) / Math.max(0.1, this.lastLfoRate || 1));
      setParam(n.lfoRandSrc.playbackRate, Math.max(0.05, Math.min(20, rateRatio)));
    }
    if (immediate) this.lastLfoRate = lfo.rate || 1;

    setParam(n.lfoPitchMod.gain, dspOn && lfoOn && lfo.targets.pitch ? 600 : 0);

    // CHARACTER
    setParam(n.charWet.gain, charOn ? 1 : 0);
    setParam(n.charDry.gain, charOn ? 0 : 1);

    const formantActive = Math.abs(ghost.formant) > 0.01 || (lfoOn && lfo.targets.formant);
    const f1Freq = Math.max(120, Math.min(3500, 550 * Math.pow(2.1, ghost.formant)));
    const f2Freq = Math.max(350, Math.min(7500, 1650 * Math.pow(1.9, ghost.formant)));
    setParam(n.f1.frequency, f1Freq);
    setParam(n.f2.frequency, f2Freq);
    setParam(n.f1.gain, formantActive ? 11 : 0);
    setParam(n.f2.gain, formantActive ? 10 : 0);
    setParam(n.shelf.gain, formantActive ? ghost.formant * 6 : 0);
    setParam(n.lfoFormant1Mod.gain, charOn && lfoOn && lfo.targets.formant ? Math.min(f1Freq * 0.45, 700) : 0);
    setParam(n.lfoFormant2Mod.gain, charOn && lfoOn && lfo.targets.formant ? Math.min(f2Freq * 0.45, 1100) : 0);

    // Bitcrush
    const crushActive = ghost.bitcrush > 0 || (lfoOn && lfo.targets.bitcrush);
    if (crushActive) {
      n.crushShaper.curve = makeBitcrushCurve(ghost.bitcrush > 0 ? ghost.bitcrush : 0.65);
    }
    if (charOn && lfoOn && lfo.targets.bitcrush) {
      setParam(n.crushWet.gain, 0.5);
      setParam(n.crushDry.gain, 0.5);
      setParam(n.lfoBitcrushWetMod.gain, 0.5);
      setParam(n.lfoBitcrushDryMod.gain, -0.5);
    } else if (crushActive) {
      setParam(n.crushWet.gain, 1);
      setParam(n.crushDry.gain, 0);
      setParam(n.lfoBitcrushWetMod.gain, 0);
      setParam(n.lfoBitcrushDryMod.gain, 0);
    } else {
      setParam(n.crushWet.gain, 0);
      setParam(n.crushDry.gain, 1);
      setParam(n.lfoBitcrushWetMod.gain, 0);
      setParam(n.lfoBitcrushDryMod.gain, 0);
    }

    // Metallic Res
    const metalActive = ghost.metallicRes > 0 || (lfoOn && lfo.targets.metallic);
    const baseDelay = 0.004 + ghost.metallicRes * 0.014;
    setParam(n.metalDelay.delayTime, baseDelay);
    setParam(n.metalFb.gain, metalActive ? Math.min(0.86, 0.45 + ghost.metallicRes * 0.38) : 0);
    setParam(n.metalWet.gain, metalActive ? 0.55 : 0);
    setParam(n.metalDry.gain, metalActive ? 0.7 : 1);
    setParam(n.lfoMetallicMod.gain, charOn && lfoOn && lfo.targets.metallic ? Math.min(baseDelay * 0.65, 0.006) : 0);

    // Jitter, Layering, Whisper
    setParam(n.jitterDepth.gain, ghost.jitter * 0.0032);
    setParam(n.layerGain.gain, ghost.layering * 0.48);
    setParam(n.whisperGain.gain, ghost.whisper * 0.85);

    // DSP
    setParam(n.dspWet.gain, dspOn ? 1 : 0);
    setParam(n.dspDry.gain, dspOn ? 0 : 1);

    const ringActive = Boolean(audioSettings.ringMod && (audioSettings.ringModFreq || 0) > 0);
    setParam(n.ringCarrier.frequency, Math.max(5, Math.min(400, audioSettings.ringModFreq || 75)));
    setParam(n.ringWet.gain, ringActive ? 0.85 : 0);
    setParam(n.ringDry.gain, ringActive ? 0.28 : 1);

    if (dspOn && lfoOn && lfo.targets.stutter) {
      setParam(n.chopperGain.gain, 0.5);
      setParam(n.lfoStutterMod.gain, 0.5);
    } else {
      setParam(n.chopperGain.gain, 1.0);
      setParam(n.lfoStutterMod.gain, 0);
    }

    if (audioSettings.distortion > 0) {
      n.distShaper.curve = makeDistortionCurve(audioSettings.distortion * 320);
      setParam(n.distWet.gain, 1 / (1 + audioSettings.distortion * 0.8));
      setParam(n.distDry.gain, 0);
    } else {
      setParam(n.distWet.gain, 0);
      setParam(n.distDry.gain, 1);
    }

    const baseCut = 20000 * Math.pow(160 / 20000, audioSettings.lowPass || 0);
    const cutFreq = Math.max(120, Math.min(20000, baseCut));
    setParam(n.lpf.frequency, cutFreq);
    setParam(n.lfoLpfMod.gain, dspOn && lfoOn && lfo.targets.lowPass ? Math.min(cutFreq * 0.75, 3800) : 0);

    setParam(n.revWet.gain, (audioSettings.reverb || 0) * 0.75);
    setParam(n.revDry.gain, 1 - (audioSettings.reverb || 0) * 0.25);
    setParam(n.panner.pan, Math.max(-1, Math.min(1, audioSettings.spatialPan || 0)));

    // LFO Wet/Dry
    if (lfoOn && lfo.targets.wetDry) {
      setParam(n.fxMixWet.gain, 0.5);
      setParam(n.fxMixDry.gain, 0.5);
      setParam(n.lfoWetMod.gain, 0.5);
      setParam(n.lfoDryMod.gain, -0.5);
    } else {
      setParam(n.fxMixWet.gain, 1);
      setParam(n.fxMixDry.gain, 0);
      setParam(n.lfoWetMod.gain, 0);
      setParam(n.lfoDryMod.gain, 0);
    }

    // ATMOSPHERE
    const radioAmt = atmosOn ? (atmosSettings.radio || 0) : 0;
    setParam(n.radioWet.gain, radioAmt);
    setParam(n.radioDry.gain, 1 - radioAmt);

    const echoAmt = atmosOn ? (atmosSettings.wastelandEcho || 0) : 0;
    setParam(n.echoWet.gain, echoAmt * 0.65);
    setParam(n.echoFb.gain, echoAmt > 0 ? Math.min(0.75, 0.25 + echoAmt * 0.48) : 0);

    setParam(n.staticGain.gain, atmosOn ? (atmosSettings.static || 0) * 0.14 : 0);
    setParam(n.windGain.gain, atmosOn ? (atmosSettings.wind || 0) * 0.32 : 0);
    setParam(n.rumbleGain.gain, atmosOn ? (atmosSettings.rumble || 0) * 0.42 : 0);
    setParam(n.humGain.gain, atmosOn ? (atmosSettings.rumble || 0) * 0.08 : 0);
    setParam(n.radGain.gain, atmosOn ? (atmosSettings.radiation || 0) * 0.55 : 0);

    // Voice-Gated Atmosphere (0ms переключение!)
    const useVoiceGate = Boolean(atmosOn && atmosSettings.voiceGate);
    setParam(n.ambienceGate.gain, useVoiceGate ? 0 : 1);
    setParam(n.gateModGain.gain, useVoiceGate ? 1 : 0);

    this._updateMasterMix(immediate);
  }
}
