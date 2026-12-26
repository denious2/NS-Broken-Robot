# Broken Robot Audio Studio (v4.2)

![Broken Robot Audio Studio](./screen-brrbt-11.jpg)

Локальная студия и CLI-утилита на **Node.js + Web Audio API + FFmpeg Rubberband** для трансформации голоса и создания механических/роботизированных эффектов без обращения к ИИ-моделям.  
Позволяет загружать готовые голосовые записи или записывать свой голос с микрофона, а затем подбирать тембр и эффекты в реальном времени (Live Preview + A/B Dry/Wet), сохранять пресеты в `.json` и пакетно обрабатывать отдельные файлы или целые папки из командной строки.

## Установка

Проект **не требует `npm install`** — внешних Node.js-зависимостей нет.

### Требования
1. **Node.js 18+** (рекомендуется v20+): [nodejs.org](https://nodejs.org/)
2. **FFmpeg с фильтром `rubberband`** *(рекомендуется — нужен для модуля `Voice Transform`, `Podcast Clean`, `--lufs` мастеринга и экспорта в MP3/OGG/FLAC; без FFmpeg веб-студия всё равно запускается со всеми Web Audio эффектами)*.
3. **Google Chrome или Microsoft Edge** *(требуется только для пакетного CLI-рендера через `cli.js`; на Windows Edge уже установлен по умолчанию)*.

### Шаг 1. Клонируйте репозиторий
```powershell
git clone https://github.com/denious2/NS-Broken-Robot.git
cd NS-Broken-Robot
```

### Шаг 2. Установите FFmpeg (если ещё не установлен)
- **Windows (WinGet — полная сборка с `rubberband`):**
  ```powershell
  winget install Gyan.FFmpeg
  ```
- **macOS (Homebrew):**
  ```bash
  brew install ffmpeg
  ```
- **Linux (Ubuntu / Debian):**
  ```bash
  sudo apt update && sudo apt install ffmpeg
  ```

После установки перезапустите терминал и проверьте наличие `node` и фильтра `rubberband`:

```powershell
node -v
ffmpeg -hide_banner -filters | findstr rubberband
```

*(На macOS/Linux вместо `findstr` используйте `grep rubberband`.)*

## Запуск

Быстрый запуск на Windows на порту `3050` (с автооткрытием браузера):

```powershell
.\start.bat
```

*(Можно также передать другой порт: `.\start.bat 3060`, или просто запустить `start.bat` двойным кликом.)*

Ручной запуск (по умолчанию пробует порт `3000`; если занят — автоматически выберет ближайший свободный):

```powershell
node server.js
```

Явный выбор порта (любым из способов):

```powershell
node server.js --port 3050
node server.js -p 3050
node server.js 3050
node server.js --port 0   # любой свободный порт от системы
```

Или через `npm.cmd` / переменную окружения:

```powershell
npm.cmd start -- --port 3050
$env:PORT=3050; node server.js
```

Актуальный адрес (например `http://127.0.0.1:3050`) всегда выводится в консоль при старте.

## Командная обработка (CLI)

Утилита `cli.js` использует **тот же самый браузерный движок** (через Headless Chrome/Edge) + **FFmpeg Rubberband**, поэтому звук в CLI на 100% совпадает с веб-интерфейсом.

Показать все доступные пресеты (встроенные + из папки `presets/`):

```powershell
node cli.js --list-presets
```

Обработка одного файла:

```powershell
node cli.js --in .\media\voice.wav --preset servo_mech --out .\media\voice_mech.wav
```

Пакетная обработка всей папки в MP3 с подкаст-мастерингом (`-16 LUFS`), суффиксом и пропуском уже готовых файлов:

```powershell
node cli.js --in .\media --preset titan_exosuit --out .\media\out --format mp3 --suffix --clean --lufs -16 --skip-existing
```

Использование своего пресета из `presets/` (по имени или по пути к `.json`) с оверрайдом Dry/Wet:

```powershell
node cli.js --in .\media\voice.wav --preset .\presets\my_robot.json --wet 80
```

Все флаги CLI: `node cli.js --help`.

## Возможности
- **Live Preview, Peak/RMS Meter & A/B Dry/Wet**: загрузка WAV, MP3, OGG, M4A, FLAC, WEBM (Drag & Drop или запись с микрофона), прослушивание в реальном времени с Loop, Peak/RMS индикатор в dBFS, мгновенное сравнение `WET / DRY`, мастер-ползунок баланса `DRY / WET MIX (0–100%)` и сброс любого ползунка двойным кликом.
- **Voice Transform & Podcast Clean (FFmpeg Rubberband)**: независимый сдвиг Pitch (полутоны), Formant (тембр/пол) и Tempo (скорость), вокальные параметры реального времени (`Chest / Baritone`, `Voice Weight`, `Throat Grit`), `Podcast Clean` (80Hz + шумодав `afftdn` + де-эссер + компрессор) и `--lufs` мастеринг в CLI.
- **Character (Ghost Mods)**: Formant EQ, Bitcrush, Metallic Resonance, Ghost Layering, Spectral Jitter, Whisper Overlay.
- **DSP Module**: Robot Carrier Freq, **Monotone Robot (Zero-Phase STFT)**, Tape Speed, Tape Pitch, Distortion, Low-Pass Filter, Stutter, Short Circuit, Reverb, Spatial Pan.
- **LFO Engine**: Sine / Square / Sawtooth / Random модуляция на Pitch, Low-Pass, Stutter, Formant, Metallic, Bitcrush, Wet/Dry.
- **Atmosphere**: Wasteland Echo, Radio Band, Static Noise, Wind Force, Sub Rumble, Radiation (Гейгер), Radio Squelch и **Voice-Gated** (шум только во время речи).
- **Пресеты и экспорт**: встроенные пресеты (включая роботов и смену голоса), папка `presets/*.json` с экспортом/импортом JSON и экспорт готовых дублей в WAV (в веб-студии) или WAV/MP3/OGG/FLAC (через CLI).
