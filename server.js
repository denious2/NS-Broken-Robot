import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPresetsStore } from './lib/presetsStore.js';
import { detectFfmpeg, runFfmpegTransformBuffer } from './lib/ffmpegTransform.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PORT = 3000;
const MAX_AUTO_PORT_TRIES = 50;
const PUBLIC_DIR = path.join(__dirname, 'public');
const presetsStore = createPresetsStore(__dirname);

function parseCliArgs(argv) {
  let port = null;
  let host = process.env.HOST || '127.0.0.1';
  let explicitPort = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const next = argv[i + 1];
      if (next !== undefined) {
        port = Number(next);
        explicitPort = true;
        i++;
      }
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
      explicitPort = true;
    } else if (arg === '--host' || arg === '-h') {
      const next = argv[i + 1];
      if (next !== undefined) {
        host = next;
        i++;
      }
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (/^\d+$/.test(arg) && !explicitPort) {
      port = Number(arg);
      explicitPort = true;
    }
  }

  if (!explicitPort && process.env.PORT !== undefined && process.env.PORT !== '') {
    port = Number(process.env.PORT);
    explicitPort = true;
  }

  if (explicitPort && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    console.error(`[ERROR] Некорректный порт: "${port}". Укажите число от 0 до 65535.`);
    process.exit(1);
  }

  return {
    port: explicitPort ? port : DEFAULT_PORT,
    explicitPort,
    host
  };
}

const cliConfig = parseCliArgs(process.argv.slice(2));
let ffmpegInfo = { available: false, hasRubberband: false };

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg'
};

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

async function readBinaryBody(req, maxBytes = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Файл слишком большой (лимит 80 МБ)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readRequestBody(req, maxBytes = 1024 * 1024) {
  const buf = await readBinaryBody(req, maxBytes);
  return buf.toString('utf-8');
}

async function handleApi(req, res, urlObj) {
  const { pathname } = urlObj;

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      status: 'operational',
      name: 'NS-Broken-Robot Studio',
      version: '4.2.0',
      node: process.version,
      ffmpeg: ffmpegInfo,
      presetsDir: presetsStore.presetsDir
    });
  }

  if (pathname === '/api/transform' && req.method === 'POST') {
    if (!ffmpegInfo.available || !ffmpegInfo.hasRubberband) {
      return sendJson(res, 503, { error: 'FFmpeg с фильтром rubberband не найден на сервере' });
    }

    const pitchSt = Math.max(-12, Math.min(12, Number(urlObj.searchParams.get('pitch')) || 0));
    const formantSt = Math.max(-12, Math.min(12, Number(urlObj.searchParams.get('formant')) || 0));
    const tempo = Math.max(0.5, Math.min(2.0, Number(urlObj.searchParams.get('tempo')) || 1.0));
    const podcastClean = urlObj.searchParams.get('clean') === '1';

    const rawAudio = await readBinaryBody(req);
    if (!rawAudio.length) {
      return sendJson(res, 400, { error: 'Пустое тело аудиофайла' });
    }

    const rawName = decodeURIComponent((req.headers['x-file-name'] || 'input.wav').toString());
    const extMatch = rawName.match(/\.[a-z0-9]{2,5}$/i);
    const inExt = extMatch ? extMatch[0].toLowerCase() : '.wav';

    try {
      const outWav = await runFfmpegTransformBuffer(rawAudio, inExt, {
        pitchSt,
        formantSt,
        tempo,
        podcastClean
      });
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': String(outWav.length),
        'Cache-Control': 'no-store'
      });
      res.end(outWav);
      return;
    } catch (err) {
      const msg = err?.stderr ? String(err.stderr).trim() : (err?.message || 'Ошибка FFmpeg');
      return sendJson(res, 500, { error: `FFmpeg transform failed: ${msg}` });
    }
  }

  if (pathname === '/api/presets' && req.method === 'GET') {
    const presets = await presetsStore.listUserPresets();
    return sendJson(res, 200, { presets, presetsDir: presetsStore.presetsDir });
  }

  if (pathname === '/api/presets' && req.method === 'POST') {
    const bodyText = await readRequestBody(req);
    let body;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return sendJson(res, 400, { error: 'Некорректный JSON' });
    }

    if (!body || typeof body.name !== 'string' || !body.name.trim() || !body.audio || !body.atmosphere) {
      return sendJson(res, 400, { error: 'Нужны поля name, audio и atmosphere' });
    }

    const saved = await presetsStore.saveUserPreset(body);
    return sendJson(res, 201, {
      preset: saved.preset,
      filePath: saved.filePath,
      presets: saved.presets
    });
  }

  if (pathname.startsWith('/api/presets/') && req.method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/presets/'.length));
    const result = await presetsStore.deleteUserPreset(id);
    if (!result.deleted) {
      return sendJson(res, 404, { error: 'Пресет не найден' });
    }
    return sendJson(res, 200, { deleted: id, presets: result.presets });
  }

  return sendJson(res, 404, { error: 'API маршрут не найден' });
}

async function serveStatic(req, res, urlObj) {
  let reqPath = decodeURIComponent(urlObj.pathname);
  if (reqPath === '/') reqPath = '/index.html';

  const normalized = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, normalized);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store'
    });
    res.end(data);
  } catch (err) {
    if (err.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Internal Server Error');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    await serveStatic(req, res, urlObj);
  } catch (err) {
    console.error('[SERVER ERROR]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
    }
  }
});

function startServer(portToTry, attemptsLeft) {
  const onError = (err) => {
    if (err.code === 'EADDRINUSE') {
      if (!cliConfig.explicitPort && attemptsLeft > 0) {
        console.log(`[INFO] Порт ${portToTry} занят, пробую ${portToTry + 1}...`);
        startServer(portToTry + 1, attemptsLeft - 1);
        return;
      }
      console.error(`[ERROR] Порт ${portToTry} уже занят. Запустите с другим портом: node server.js --port 3050`);
      process.exit(1);
    }
    console.error('[SERVER ERROR]', err);
    process.exit(1);
  };

  server.once('error', onError);
  server.listen(portToTry, cliConfig.host, () => {
    server.removeListener('error', onError);
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : portToTry;
    console.log('');
    console.log('=====================================================');
    console.log('  NS-BROKEN-ROBOT STUDIO v4.2 (Node.js DSP + CLI)');
    console.log(`  URL: http://${cliConfig.host}:${actualPort}`);
    console.log(`  Presets folder: ${presetsStore.presetsDir}`);
    console.log('=====================================================');
    console.log('');
  });
}

Promise.all([detectFfmpeg(), presetsStore.ensureDir()]).then(([ff]) => {
  ffmpegInfo = ff;
  console.log(`[FFMPEG] available=${ffmpegInfo.available}, rubberband=${ffmpegInfo.hasRubberband}`);
  startServer(cliConfig.port, MAX_AUTO_PORT_TRIES);
});
