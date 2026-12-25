import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BUILTIN_PRESETS,
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_ATMOSPHERE_SETTINGS,
  DEFAULT_VOICE_TRANSFORM,
  DEFAULT_VOCODER,
  DEFAULT_SWITCHES,
  cloneSettings
} from '../public/js/constants.js';

export function slugifyPresetName(name) {
  const clean = String(name || 'preset')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9а-яё_-]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return clean || `preset_${Date.now()}`;
}

export function normalizePresetObject(raw, fallbackId = null) {
  const audioIn = raw.audio || {};
  const atmosIn = raw.atmosphere || {};
  const vtIn = raw.voiceTransform || {};
  const vocIn = raw.vocoder || {};
  const swIn = raw.switches || {};

  return {
    id: String(raw.id || fallbackId || slugifyPresetName(raw.name)),
    name: String(raw.name || fallbackId || 'Custom Preset').trim().slice(0, 48),
    isCustom: raw.isCustom !== false,
    audio: cloneSettings({
      ...DEFAULT_AUDIO_SETTINGS,
      ...audioIn,
      ghost: { ...DEFAULT_AUDIO_SETTINGS.ghost, ...(audioIn.ghost || {}) },
      lfo: {
        ...DEFAULT_AUDIO_SETTINGS.lfo,
        ...(audioIn.lfo || {}),
        targets: { ...DEFAULT_AUDIO_SETTINGS.lfo.targets, ...(audioIn.lfo?.targets || {}) }
      }
    }),
    atmosphere: cloneSettings({
      ...DEFAULT_ATMOSPHERE_SETTINGS,
      ...atmosIn
    }),
    voiceTransform: cloneSettings({
      ...DEFAULT_VOICE_TRANSFORM,
      ...vtIn
    }),
    vocoder: cloneSettings({
      ...DEFAULT_VOCODER,
      ...vocIn
    }),
    switches: {
      ...DEFAULT_SWITCHES,
      ...swIn
    }
  };
}

export function createPresetsStore(rootDir) {
  const presetsDir = path.join(rootDir, 'presets');
  const legacyFile = path.join(rootDir, 'user-presets.json');

  async function ensureDir() {
    await fs.mkdir(presetsDir, { recursive: true });
    // Одноразовая миграция из старого user-presets.json, если он есть
    try {
      const stat = await fs.stat(legacyFile);
      if (stat.isFile()) {
        const raw = await fs.readFile(legacyFile, 'utf-8');
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          for (const item of list) {
            if (item && item.name) {
              const normalized = normalizePresetObject(item);
              const filePath = path.join(presetsDir, `${slugifyPresetName(normalized.id)}.json`);
              await fs.writeFile(filePath, JSON.stringify(normalized, null, 2), 'utf-8');
            }
          }
        }
        await fs.unlink(legacyFile).catch(() => {});
      }
    } catch {
      // legacy файла нет — всё хорошо
    }
  }

  async function listUserPresets() {
    await ensureDir();
    const entries = await fs.readdir(presetsDir, { withFileTypes: true });
    const presets = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      const fullPath = path.join(presetsDir, entry.name);
      try {
        const raw = JSON.parse(await fs.readFile(fullPath, 'utf-8'));
        const baseId = path.basename(entry.name, '.json');
        const normalized = normalizePresetObject(raw, baseId);
        normalized.isCustom = true;
        normalized.fileName = entry.name;
        presets.push(normalized);
      } catch {
        // Пропускаем битый JSON
      }
    }

    presets.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return presets;
  }

  async function saveUserPreset(payload) {
    await ensureDir();
    const name = String(payload.name || '').trim().slice(0, 48);
    if (!name) throw new Error('Не указано имя пресета');

    const id = payload.id && typeof payload.id === 'string' && !BUILTIN_PRESETS.some((b) => b.id === payload.id)
      ? slugifyPresetName(payload.id)
      : slugifyPresetName(name);

    const preset = normalizePresetObject({ ...payload, id, name, isCustom: true }, id);
    const fileName = `${id}.json`;
    const filePath = path.join(presetsDir, fileName);

    const toDisk = {
      id: preset.id,
      name: preset.name,
      audio: preset.audio,
      atmosphere: preset.atmosphere,
      voiceTransform: preset.voiceTransform,
      vocoder: preset.vocoder,
      switches: preset.switches
    };

    await fs.writeFile(filePath, JSON.stringify(toDisk, null, 2), 'utf-8');
    const presets = await listUserPresets();
    return {
      preset: { ...preset, fileName },
      filePath,
      presets
    };
  }

  async function deleteUserPreset(id) {
    await ensureDir();
    const entries = await fs.readdir(presetsDir, { withFileTypes: true });
    let deleted = false;

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue;
      const fullPath = path.join(presetsDir, entry.name);
      const baseId = path.basename(entry.name, '.json');
      let match = baseId === id;

      if (!match) {
        try {
          const raw = JSON.parse(await fs.readFile(fullPath, 'utf-8'));
          if (raw && raw.id === id) match = true;
        } catch { /* ignore */ }
      }

      if (match) {
        await fs.unlink(fullPath);
        deleted = true;
        break;
      }
    }

    const presets = await listUserPresets();
    return { deleted, presets };
  }

  async function resolvePreset(spec) {
    if (!spec || typeof spec !== 'string') {
      throw new Error('Не указан пресет');
    }

    const trimmed = spec.trim();

    // 1. Попробуем как путь к JSON-файлу (абсолютный, относительный или внутри presets/)
    const candidatePaths = [
      path.resolve(trimmed),
      path.join(presetsDir, trimmed),
      path.join(presetsDir, trimmed.endsWith('.json') ? trimmed : `${trimmed}.json`)
    ];

    for (const cand of candidatePaths) {
      try {
        const stat = await fs.stat(cand);
        if (stat.isFile()) {
          const raw = JSON.parse(await fs.readFile(cand, 'utf-8'));
          const baseId = path.basename(cand, '.json');
          return {
            preset: normalizePresetObject(raw, baseId),
            source: cand
          };
        }
      } catch { /* try next */ }
    }

    // 2. Поиск среди пользовательских и встроенных пресетов по ID или имени (без учёта регистра)
    const userPresets = await listUserPresets();
    const all = [
      ...userPresets.map((p) => ({ preset: p, source: path.join(presetsDir, p.fileName || `${p.id}.json`) })),
      ...BUILTIN_PRESETS.map((p) => ({ preset: normalizePresetObject({ ...p, isCustom: false }, p.id), source: 'builtin' }))
    ];

    const lower = trimmed.toLowerCase();
    const found = all.find(
      (item) => item.preset.id.toLowerCase() === lower || item.preset.name.toLowerCase() === lower
    );

    if (found) return found;

    throw new Error(`Пресет "${spec}" не найден. Используйте --list-presets для списка доступных.`);
  }

  return {
    presetsDir,
    ensureDir,
    listUserPresets,
    saveUserPreset,
    deleteUserPreset,
    resolvePreset
  };
}
