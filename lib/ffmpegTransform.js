import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function detectFfmpeg() {
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-hide_banner', '-filters'], {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024
    });
    return {
      available: true,
      hasRubberband: stdout.includes('rubberband')
    };
  } catch {
    return { available: false, hasRubberband: false };
  }
}

export function buildRubberbandFilter({ pitchSt = 0, formantSt = 0, tempo = 1.0, podcastClean = false }) {
  const sr = 44100;
  const P = Math.pow(2, pitchSt / 12);
  const F = Math.pow(2, formantSt / 12);
  const T = tempo;

  const filters = [`aresample=${sr}`];

  if (podcastClean) {
    filters.push('highpass=f=80');
    filters.push('afftdn=nf=-25:tn=1');
  }

  const needsPitchOrTempo =
    Math.abs(pitchSt) > 0.01 ||
    Math.abs(formantSt) > 0.01 ||
    Math.abs(tempo - 1) > 0.005;

  if (needsPitchOrTempo) {
    if (Math.abs(formantSt) > 0.01) {
      const rbPitch = Math.max(0.25, Math.min(4.0, P / F));
      const rbTempo = Math.max(0.25, Math.min(4.0, T / F));
      filters.push(
        `rubberband=pitch=${rbPitch.toFixed(6)}:tempo=${rbTempo.toFixed(6)}:formant=preserved:pitchq=quality:transients=mixed:channels=together`
      );
      filters.push(`asetrate=${(sr * F).toFixed(2)}`);
      filters.push(`aresample=${sr}`);
    } else {
      const rbPitch = Math.max(0.25, Math.min(4.0, P));
      const rbTempo = Math.max(0.25, Math.min(4.0, T));
      filters.push(
        `rubberband=pitch=${rbPitch.toFixed(6)}:tempo=${rbTempo.toFixed(6)}:formant=preserved:pitchq=quality:transients=mixed:channels=together`
      );
    }
  }

  if (podcastClean) {
    filters.push('deesser=i=0.35:m=0.5:f=0.5:s=o');
    filters.push('acompressor=threshold=-16dB:ratio=3:attack=5:release=80:makeup=2');
    filters.push('alimiter=limit=0.95');
  }

  return filters.join(',');
}

export async function runFfmpegTransformFile(inFile, outFile, { pitchSt = 0, formantSt = 0, tempo = 1.0, podcastClean = false }) {
  const filterChain = buildRubberbandFilter({ pitchSt, formantSt, tempo, podcastClean });
  await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-i', inFile,
      '-af', filterChain,
      '-c:a', 'pcm_s16le',
      '-ar', '44100',
      outFile
    ],
    { timeout: 120000, maxBuffer: 4 * 1024 * 1024 }
  );
}

export async function runFfmpegTransformBuffer(rawAudioBuffer, inExt, options) {
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inFile = path.join(os.tmpdir(), `nsbr_in_${stamp}${inExt || '.wav'}`);
  const outFile = path.join(os.tmpdir(), `nsbr_out_${stamp}.wav`);

  try {
    await fs.writeFile(inFile, rawAudioBuffer);
    await runFfmpegTransformFile(inFile, outFile, options);
    return await fs.readFile(outFile);
  } finally {
    await fs.unlink(inFile).catch(() => {});
    await fs.unlink(outFile).catch(() => {});
  }
}

export async function decodeAnyToWavFile(inFile, outWavFile) {
  await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-i', inFile,
      '-c:a', 'pcm_s16le',
      '-ar', '44100',
      outWavFile
    ],
    { timeout: 120000, maxBuffer: 4 * 1024 * 1024 }
  );
}

export async function convertWavBufferToFile(wavBuffer, outFile, format = 'wav', { targetLufs = null, deess = false } = {}) {
  const fmt = String(format || 'wav').toLowerCase();
  await fs.mkdir(path.dirname(outFile), { recursive: true });

  const hasMastering = (targetLufs !== null && Number.isFinite(targetLufs)) || Boolean(deess);
  if (fmt === 'wav' && !hasMastering) {
    await fs.writeFile(outFile, wavBuffer);
    return;
  }

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tmpWav = path.join(os.tmpdir(), `nsbr_conv_${stamp}.wav`);

  try {
    await fs.writeFile(tmpWav, wavBuffer);
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmpWav];

    const postFilters = [];
    if (deess) {
      postFilters.push('deesser=i=0.4:m=0.5:f=0.5:s=o');
    }
    if (targetLufs !== null && Number.isFinite(targetLufs)) {
      const lufs = Math.max(-30, Math.min(-6, targetLufs));
      postFilters.push(`loudnorm=I=${lufs}:TP=-1.5:LRA=11`);
    }
    if (postFilters.length > 0) {
      args.push('-af', postFilters.join(','));
    }

    if (fmt === 'wav') {
      args.push('-c:a', 'pcm_s16le', '-ar', '44100');
    } else if (fmt === 'mp3') {
      args.push('-c:a', 'libmp3lame', '-b:a', '192k');
    } else if (fmt === 'ogg') {
      args.push('-c:a', 'libvorbis', '-q:a', '5');
    } else if (fmt === 'flac') {
      args.push('-c:a', 'flac');
    } else {
      throw new Error(`Неподдерживаемый формат вывода: ${fmt}`);
    }

    args.push(outFile);
    await execFileAsync('ffmpeg', args, { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
  } finally {
    await fs.unlink(tmpWav).catch(() => {});
  }
}
