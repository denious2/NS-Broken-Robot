#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createPresetsStore } from './lib/presetsStore.js';
import {
  detectFfmpeg,
  runFfmpegTransformFile,
  decodeAnyToWavFile,
  convertWavBufferToFile
} from './lib/ffmpegTransform.js';
import { BUILTIN_PRESETS } from './public/js/constants.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const presetsStore = createPresetsStore(__dirname);

const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.m4a', '.flac', '.webm', '.aac']);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav'
};

function printHelp() {
  console.log(`
NS-BROKEN-ROBOT STUDIO // CLI (Headless Browser + FFmpeg Rubberband)

Использование:
  node cli.js --in <файл_или_папка> --preset <имя_или_путь.json> [опции]

Обязательные параметры (для обработки):
  -i, --in <путь>            Входной аудиофайл или папка с аудиофайлами
  -p, --preset <имя|путь>    ID/имя пресета или путь к .json файлу

Опции:
  -o, --out <путь>           Выходной файл (для 1 файла) или выходная папка
  -f, --format <fmt>         Формат вывода: wav (по умолчанию), mp3, ogg, flac
  --suffix                   Добавлять _<presetId> к имени файла при обработке папки
  --skip-existing            Пропускать файлы, которые уже существуют в выходной папке
  -r, --recursive            Рекурсивно обходить подпапки
  --wet <0..100>             Переопределить баланс Dry/Wet (%) на лету
  --pitch <-12..12>          Переопределить Voice Transform Pitch (полутоны)
  --formant <-12..12>        Переопределить Voice Transform Formant (полутоны)
  --tempo <0.5..2.0>         Переопределить Voice Transform Tempo (скорость)
  --clean                    Включить Podcast Clean (highpass + шумодав + де-эссер + компрессор)
  --lufs <число>             Нормализация громкости выхода по EBU R128 (например --lufs -16)
  --deess                    Дополнительный де-эссер после робот-эффектов
  --browser <путь>           Явный путь к chrome.exe / msedge.exe
  --list-presets             Показать список встроенных и пользовательских пресетов
  -h, --help                 Показать эту справку

Примеры:
  node cli.js --list-presets
  node cli.js --in .\\media\\voice.wav --preset servo_mech --out .\\media\\voice_mech.wav
  node cli.js --in .\\media --preset titan_exosuit --out .\\media\\out --format mp3 --suffix
  node cli.js --in .\\raw --preset .\\presets\\my_bot.json --out .\\done --wet 80 --skip-existing
`);
}

function parseArgs(argv) {
  const opts = {
    inPath: null,
    outPath: null,
    preset: null,
    format: 'wav',
    suffix: false,
    skipExisting: false,
    recursive: false,
    wet: null,
    pitch: null,
    formant: null,
    tempo: null,
    clean: false,
    lufs: null,
    deess: false,
    browser: null,
    listPresets: false,
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--list-presets') opts.listPresets = true;
    else if (a === '-i' || a === '--in') opts.inPath = next();
    else if (a === '-o' || a === '--out') opts.outPath = next();
    else if (a === '-p' || a === '--preset') opts.preset = next();
    else if (a === '-f' || a === '--format') opts.format = String(next() || 'wav').toLowerCase();
    else if (a === '--suffix') opts.suffix = true;
    else if (a === '--skip-existing') opts.skipExisting = true;
    else if (a === '-r' || a === '--recursive') opts.recursive = true;
    else if (a === '--wet') opts.wet = Number(next());
    else if (a === '--pitch') opts.pitch = Number(next());
    else if (a === '--formant') opts.formant = Number(next());
    else if (a === '--tempo') opts.tempo = Number(next());
    else if (a === '--clean') opts.clean = true;
    else if (a === '--lufs') opts.lufs = Number(next());
    else if (a === '--deess') opts.deess = true;
    else if (a === '--browser') opts.browser = next();
  }

  return opts;
}

async function listAllPresets() {
  const userPresets = await presetsStore.listUserPresets();
  console.log('\n=== ВСТРОЕННЫЕ ПРЕСЕТЫ ===');
  for (const p of BUILTIN_PRESETS) {
    console.log(`  ${p.id.padEnd(20)} | ${p.name}`);
  }
  console.log(`\n=== ПОЛЬЗОВАТЕЛЬСКИЕ ПРЕСЕТЫ (${presetsStore.presetsDir}) ===`);
  if (userPresets.length === 0) {
    console.log('  (пока нет — сохраните пресет в веб-интерфейсе или положите .json в папку presets/)');
  } else {
    for (const p of userPresets) {
      console.log(`  ${p.id.padEnd(20)} | ${p.name} (${p.fileName})`);
    }
  }
  console.log('');
}

async function findChromiumBrowser(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);

  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(localApp, 'Google\\Chrome\\Application\\chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }

  for (const cand of candidates) {
    if (!cand) continue;
    try {
      const stat = await fs.stat(cand);
      if (stat.isFile()) return cand;
    } catch { /* next */ }
  }
  return null;
}

async function collectInputFiles(rootPath, recursive, excludeDirAbs) {
  const results = [];

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (excludeDirAbs && path.resolve(full) === excludeDirAbs) continue;
        if (recursive) await walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (AUDIO_EXTS.has(ext)) {
          results.push(full);
        }
      }
    }
  }

  await walk(rootPath);
  results.sort((a, b) => a.localeCompare(b, 'ru'));
  return results;
}

function applyCliOverrides(preset, opts) {
  if (opts.wet !== null && Number.isFinite(opts.wet)) {
    preset.audio.wetDry = Math.max(0, Math.min(1, opts.wet / 100));
  }
  if (opts.pitch !== null && Number.isFinite(opts.pitch)) {
    preset.voiceTransform.pitch = Math.max(-12, Math.min(12, opts.pitch));
    preset.switches.transform = true;
  }
  if (opts.formant !== null && Number.isFinite(opts.formant)) {
    preset.voiceTransform.formant = Math.max(-12, Math.min(12, opts.formant));
    preset.switches.transform = true;
  }
  if (opts.tempo !== null && Number.isFinite(opts.tempo)) {
    preset.voiceTransform.tempo = Math.max(0.5, Math.min(2.0, opts.tempo));
    preset.switches.transform = true;
  }
  if (opts.clean) {
    preset.voiceTransform.podcastClean = true;
    preset.switches.transform = true;
  }
  return preset;
}

function needsFfmpegTransform(preset) {
  if (!preset.switches?.transform) return false;
  const vt = preset.voiceTransform || {};
  return (
    Math.abs(vt.pitch || 0) > 0.01 ||
    Math.abs(vt.formant || 0) > 0.01 ||
    Math.abs((vt.tempo ?? 1.0) - 1.0) > 0.005 ||
    Boolean(vt.podcastClean)
  );
}

async function readBinaryBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function killBrowserTree(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000 });
      return;
    } catch { /* fallback */ }
  }
  try {
    child.kill('SIGKILL');
  } catch { /* ignore */ }
}

async function removeDirWithRetry(dirPath, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help || process.argv.length <= 2) {
    printHelp();
    return;
  }

  if (opts.listPresets) {
    await listAllPresets();
    return;
  }

  if (!opts.inPath || !opts.preset) {
    console.error('[ERROR] Укажите --in <файл_или_папка> и --preset <имя_или_json>. Подробнее: node cli.js --help');
    process.exit(1);
  }

  if (!['wav', 'mp3', 'ogg', 'flac'].includes(opts.format)) {
    console.error(`[ERROR] Неподдерживаемый формат --format "${opts.format}". Доступно: wav, mp3, ogg, flac`);
    process.exit(1);
  }

  // 1. Находим пресет
  const resolved = await presetsStore.resolvePreset(opts.preset);
  const preset = applyCliOverrides(resolved.preset, opts);

  // 2. Проверяем FFmpeg и браузер
  const ffmpegInfo = await detectFfmpeg();
  const useTransform = needsFfmpegTransform(preset);
  if (useTransform && (!ffmpegInfo.available || !ffmpegInfo.hasRubberband)) {
    console.error('[ERROR] Выбранный пресет использует Voice Transform (FFmpeg + rubberband), но он не найден.');
    process.exit(1);
  }
  if ((opts.format !== 'wav' || opts.lufs !== null || opts.deess) && !ffmpegInfo.available) {
    console.error(`[ERROR] Для конвертации/мастеринга требуется FFmpeg.`);
    process.exit(1);
  }

  const browserPath = await findChromiumBrowser(opts.browser);
  if (!browserPath) {
    console.error('[ERROR] Не найден Chrome или Edge. Укажите путь через --browser <путь_к_exe>.');
    process.exit(1);
  }

  // 3. Строим список заданий (файл или папка)
  const inAbs = path.resolve(opts.inPath);
  let inStat;
  try {
    inStat = await fs.stat(inAbs);
  } catch {
    console.error(`[ERROR] Входной путь не найден: ${inAbs}`);
    process.exit(1);
  }

  const jobs = [];
  if (inStat.isFile()) {
    const ext = `.${opts.format}`;
    let outAbs;
    if (opts.outPath) {
      const candidate = path.resolve(opts.outPath);
      const looksLikeDir = opts.outPath.endsWith('\\') || opts.outPath.endsWith('/') || !path.extname(candidate);
      if (looksLikeDir) {
        const base = path.basename(inAbs, path.extname(inAbs));
        const fileName = opts.suffix ? `${base}_${preset.id}${ext}` : `${base}${ext}`;
        outAbs = path.join(candidate, fileName);
      } else {
        outAbs = candidate;
      }
    } else {
      const dir = path.dirname(inAbs);
      const base = path.basename(inAbs, path.extname(inAbs));
      outAbs = path.join(dir, `${base}_${preset.id}${ext}`);
    }
    jobs.push({ inFile: inAbs, outFile: outAbs });
  } else if (inStat.isDirectory()) {
    const outDirAbs = opts.outPath
      ? path.resolve(opts.outPath)
      : path.join(inAbs, `processed_${preset.id}`);

    const files = await collectInputFiles(inAbs, opts.recursive, outDirAbs);
    const sameDir = path.resolve(outDirAbs) === inAbs;
    const ext = `.${opts.format}`;

    for (const file of files) {
      const rel = path.relative(inAbs, file);
      const relDir = path.dirname(rel);
      const base = path.basename(file, path.extname(file));
      const addSuffix = opts.suffix || sameDir;
      const outName = addSuffix ? `${base}_${preset.id}${ext}` : `${base}${ext}`;
      jobs.push({
        inFile: file,
        outFile: path.join(outDirAbs, relDir, outName)
      });
    }
  }

  if (jobs.length === 0) {
    console.log('[INFO] Аудиофайлы для обработки не найдены.');
    return;
  }

  // Фильтруем --skip-existing
  const pendingJobs = [];
  let skippedCount = 0;
  for (const job of jobs) {
    if (opts.skipExisting) {
      try {
        await fs.stat(job.outFile);
        skippedCount++;
        continue;
      } catch { /* нужно обработать */ }
    }
    pendingJobs.push(job);
  }

  console.log('');
  console.log('=====================================================');
  console.log(`  NS-BROKEN-ROBOT CLI // Preset: ${preset.name} (${preset.id})`);
  console.log(`  Файлов к обработке: ${pendingJobs.length}${skippedCount ? ` (пропущено: ${skippedCount})` : ''}`);
  console.log(`  Формат: ${opts.format.toUpperCase()} | Dry/Wet: ${Math.round((preset.audio.wetDry ?? 1) * 100)}%${opts.lufs !== null ? ` | Target: ${opts.lufs} LUFS` : ''}`);
  console.log(`  Движок: ${path.basename(browserPath)} (Headless)${useTransform ? ' + FFmpeg Rubberband' : ''}`);
  console.log('=====================================================');

  if (pendingJobs.length === 0) {
    console.log('[DONE] Все файлы уже обработаны (--skip-existing).');
    return;
  }

  // 4. Временная директория для профиля браузера и промежуточных WAV
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'nsbr_cli_'));
  const profileDir = path.join(workDir, 'profile');
  await fs.mkdir(profileDir, { recursive: true });

  let nextIdx = 0;
  let completed = 0;
  let failed = 0;
  let currentTempFiles = [];
  let workerConnected = false;

  let resolveAllDone;
  let rejectAllDone;
  const allDonePromise = new Promise((res, rej) => {
    resolveAllDone = res;
    rejectAllDone = rej;
  });

  const activeJobMap = new Map();

  async function cleanupJobTemps(files) {
    for (const f of files) {
      await fs.unlink(f).catch(() => {});
    }
  }

  // 5. Локальный HTTP-сервер для воркера
  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const p = urlObj.pathname;

      if (p === '/cli/next-job' && req.method === 'GET') {
        workerConnected = true;

        if (nextIdx >= pendingJobs.length) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ done: true }));
          return;
        }

        const jobId = nextIdx + 1;
        const job = pendingJobs[nextIdx++];
        const shortName = path.basename(job.inFile);
        const startTime = Date.now();
        process.stdout.write(`[${jobId}/${pendingJobs.length}] ${shortName} ... `);

        try {
          const tempFiles = [];
          const inExt = path.extname(job.inFile).toLowerCase();
          let origWavPath = job.inFile;

          // Если файл не WAV и есть FFmpeg — декодируем в чистый 44.1kHz WAV (надёжнее для headless)
          if (inExt !== '.wav' && ffmpegInfo.available) {
            origWavPath = path.join(workDir, `orig_${jobId}.wav`);
            await decodeAnyToWavFile(job.inFile, origWavPath);
            tempFiles.push(origWavPath);
          }

          let fxWavPath = origWavPath;
          if (useTransform) {
            fxWavPath = path.join(workDir, `fx_${jobId}.wav`);
            await runFfmpegTransformFile(job.inFile, fxWavPath, {
              pitchSt: preset.voiceTransform.pitch || 0,
              formantSt: preset.voiceTransform.formant || 0,
              tempo: preset.voiceTransform.tempo ?? 1.0,
              podcastClean: Boolean(preset.voiceTransform.podcastClean)
            });
            tempFiles.push(fxWavPath);
          }

          activeJobMap.set(String(jobId), {
            job,
            origWavPath,
            fxWavPath,
            tempFiles,
            startTime
          });

          const payload = {
            done: false,
            jobId,
            name: shortName,
            fxUrl: `/cli/file/${jobId}/fx`,
            origUrl: origWavPath !== fxWavPath ? `/cli/file/${jobId}/orig` : `/cli/file/${jobId}/fx`,
            preset
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        } catch (prepErr) {
          failed++;
          console.log(`ОШИБКА подготовки: ${prepErr.message}`);
          // Возвращаем пустой повторный вызов, либо завершаем, если это был последний
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ done: nextIdx >= pendingJobs.length }));
        }
        return;
      }

      if (p.startsWith('/cli/file/') && req.method === 'GET') {
        const [, , , jobId, kind] = p.split('/');
        const entry = activeJobMap.get(jobId);
        if (!entry) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const filePath = kind === 'orig' ? entry.origWavPath : entry.fxWavPath;
        const data = await fs.readFile(filePath);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': String(data.length) });
        res.end(data);
        return;
      }

      if (p.startsWith('/cli/result/') && req.method === 'POST') {
        const jobId = p.slice('/cli/result/'.length);
        const entry = activeJobMap.get(jobId);
        const wavBuf = await readBinaryBody(req);
        const dur = Number(req.headers['x-duration'] || 0);

        if (entry) {
          try {
            await convertWavBufferToFile(wavBuf, entry.job.outFile, opts.format, {
              targetLufs: opts.lufs,
              deess: opts.deess
            });
            completed++;
            const elapsed = ((Date.now() - entry.startTime) / 1000).toFixed(2);
            console.log(`OK (${dur.toFixed(1)}s, за ${elapsed}s) -> ${entry.job.outFile}`);
          } catch (saveErr) {
            failed++;
            console.log(`ОШИБКА сохранения: ${saveErr.message}`);
          } finally {
            await cleanupJobTemps(entry.tempFiles);
            activeJobMap.delete(jobId);
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }

      if (p.startsWith('/cli/error/') && req.method === 'POST') {
        const jobId = p.slice('/cli/error/'.length);
        const entry = activeJobMap.get(jobId);
        const body = JSON.parse((await readBinaryBody(req)).toString('utf-8') || '{}');
        failed++;
        console.log(`ОШИБКА DSP: ${body.error || 'unknown'}`);
        if (entry) {
          await cleanupJobTemps(entry.tempFiles);
          activeJobMap.delete(jobId);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }

      if (p === '/cli/worker-bye' && req.method === 'POST') {
        res.writeHead(200);
        res.end('ok');
        resolveAllDone();
        return;
      }

      if (p === '/cli/fatal' && req.method === 'POST') {
        const body = JSON.parse((await readBinaryBody(req)).toString('utf-8') || '{}');
        res.writeHead(200);
        res.end('ok');
        rejectAllDone(new Error(body.error || 'Worker fatal error'));
        return;
      }

      // Статика из public/
      const rel = path.normalize(decodeURIComponent(p)).replace(/^(\.\.(\/|\\|$))+/, '');
      const full = path.join(PUBLIC_DIR, rel);
      if (!full.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const data = await fs.readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
    } catch (err) {
      res.writeHead(500);
      res.end(err.message);
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const workerUrl = `http://127.0.0.1:${port}/cli-worker.html`;

  // 6. Запускаем Headless Chrome/Edge
  const browserArgs = [
    '--headless=new',
    '--disable-gpu',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    `--user-data-dir=${profileDir}`,
    workerUrl
  ];

  const browserChild = spawn(browserPath, browserArgs, {
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true
  });

  const startupTimer = setTimeout(() => {
    if (!workerConnected) {
      rejectAllDone(new Error('Таймаут запуска headless-браузера (25с)'));
    }
  }, 25000);

  browserChild.on('exit', (code) => {
    if (!workerConnected) {
      rejectAllDone(new Error(`Headless-браузер завершился раньше времени (код ${code})`));
    }
  });

  try {
    await allDonePromise;
  } finally {
    clearTimeout(startupTimer);
    await killBrowserTree(browserChild);
    await new Promise((resolve) => server.close(resolve));
    await cleanupJobTemps(currentTempFiles);
    await removeDirWithRetry(workDir);
  }

  console.log('');
  console.log(`Готово! Успешно: ${completed}, Ошибок: ${failed}${skippedCount ? `, Пропущено: ${skippedCount}` : ''}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`\n[FATAL] ${err.message}`);
  process.exit(1);
});
