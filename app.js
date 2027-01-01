(() => {
  'use strict';

  const STORAGE_KEY = 'interval-timer-state-v1';
  const COUNT_IN_SECONDS = 5;
  const RING_RADIUS = 124;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  const TIME_FIELDS = ['work', 'rest', 'setRest'];
  const MAX_TIME_SECONDS = 99 * 60 + 59;

  const FIELD_RULES = {
    work: { min: 1, max: MAX_TIME_SECONDS, secStep: 5, minStep: 1 },
    rest: { min: 0, max: MAX_TIME_SECONDS, secStep: 5, minStep: 1 },
    reps: { min: 1, max: 99, step: 1 },
    sets: { min: 1, max: 99, step: 1 },
    setRest: { min: 0, max: MAX_TIME_SECONDS, secStep: 5, minStep: 1 }
  };

  const DEFAULT_CONFIG = {
    work: 40,
    rest: 20,
    reps: 8,
    sets: 1,
    setRestEnabled: false,
    setRest: 60,
    customSetRestEnabled: false,
    customSetRests: [],
    nameRepsEnabled: false,
    repNames: [],
    muted: false,
    savedPresets: []
  };

  // ==================== STATE ====================
  let config = loadConfig();
  let phases = [];
  let workoutDurationMs = 0;
  let timerStatus = 'idle'; // 'idle' | 'running' | 'paused' | 'done'
  let currentPhaseIndex = 0;
  let remainingMs = 0;
  let phaseEndWallMs = 0;
  let lastBeepSecond = null;
  let rafId = null;

  // Audio
  let audioCtx = null;
  let audioUnlocked = false;

  // Wake Lock
  let wakeLockSentinel = null;
  const wakeLockSupported = 'wakeLock' in navigator;

  // Hold-to-repeat timer for steppers
  let repeatTimeoutId = null;
  let repeatIntervalId = null;

  // ==================== DOM ====================
  const setupView = document.getElementById('setup-view');
  const timerView = document.getElementById('timer-view');

  const presetsList = document.getElementById('presets-list');
  const presetsEmpty = document.getElementById('presets-empty');
  const openSavePresetBtn = document.getElementById('open-save-preset-btn');
  const savePresetModal = document.getElementById('save-preset-modal');
  const savePresetForm = document.getElementById('save-preset-form');
  const savePresetSummary = document.getElementById('save-preset-summary');
  const savePresetNameInput = document.getElementById('save-preset-name');
  const cancelSavePresetBtn = document.getElementById('cancel-save-preset-btn');

  const muteButtons = [
    document.getElementById('mute-btn-setup'),
    document.getElementById('mute-btn-timer')
  ];

  const timeDisplays = {
    work: document.getElementById('display-work'),
    rest: document.getElementById('display-rest'),
    setRest: document.getElementById('display-setRest')
  };

  const timeInputs = {
    work: {
      min: document.getElementById('input-work-min'),
      sec: document.getElementById('input-work-sec')
    },
    rest: {
      min: document.getElementById('input-rest-min'),
      sec: document.getElementById('input-rest-sec')
    },
    setRest: {
      min: document.getElementById('input-setRest-min'),
      sec: document.getElementById('input-setRest-sec')
    }
  };

  const countInputs = {
    reps: document.getElementById('input-reps'),
    sets: document.getElementById('input-sets')
  };

  const toggleSetRest = document.getElementById('toggle-set-rest');
  const setRestPanel = document.getElementById('set-rest-panel');
  const toggleCustomSetRest = document.getElementById('toggle-custom-set-rest');
  const customSetRestHint = document.getElementById('custom-set-rest-hint');
  const customSetRestList = document.getElementById('custom-set-rest-list');

  const toggleNameReps = document.getElementById('toggle-name-reps');
  const repNamesPanel = document.getElementById('rep-names-panel');
  const repNamesList = document.getElementById('rep-names-list');

  const summaryTotal = document.getElementById('summary-total');
  const startWorkoutBtn = document.getElementById('start-workout-btn');

  const backBtn = document.getElementById('back-btn');
  const wakeStatus = document.getElementById('wake-status');
  const wakeStatusText = document.getElementById('wake-status-text');

  const phaseBadge = document.getElementById('phase-badge');
  const setRepIndicator = document.getElementById('set-rep-indicator');
  const repNameDisplay = document.getElementById('rep-name-display');
  const ringProgress = document.getElementById('ring-progress');
  const clockDisplay = document.getElementById('clock-display');
  const clockSub = document.getElementById('clock-sub');
  const nextUp = document.getElementById('next-up');
  const overallFill = document.getElementById('overall-fill');
  const elapsedDisplay = document.getElementById('elapsed-display');
  const remainingDisplay = document.getElementById('remaining-display');

  const resetBtn = document.getElementById('reset-btn');
  const playPauseBtn = document.getElementById('play-pause-btn');
  const skipBtn = document.getElementById('skip-btn');

  ringProgress.style.strokeDasharray = `${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`;
  ringProgress.style.strokeDashoffset = '0';

  // ==================== STORAGE ====================
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function sanitizeSetRestArray(arr, fallback) {
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, 98).map((v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? clamp(n, 0, MAX_TIME_SECONDS) : fallback;
    });
  }

  function sanitizePreset(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 32) : '';
    if (!name) return null;
    const parsedSetRest = parseInt(raw.setRest, 10);
    const setRestVal = clamp(Number.isFinite(parsedSetRest) ? parsedSetRest : 0, FIELD_RULES.setRest.min, FIELD_RULES.setRest.max);
    const hasExplicitFlag = typeof raw.setRestEnabled === 'boolean';
    return {
      id: typeof raw.id === 'string' ? raw.id : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      work: clamp(parseInt(raw.work, 10) || DEFAULT_CONFIG.work, FIELD_RULES.work.min, FIELD_RULES.work.max),
      rest: clamp(Number.isFinite(parseInt(raw.rest, 10)) ? parseInt(raw.rest, 10) : DEFAULT_CONFIG.rest, FIELD_RULES.rest.min, FIELD_RULES.rest.max),
      reps: clamp(parseInt(raw.reps, 10) || DEFAULT_CONFIG.reps, FIELD_RULES.reps.min, FIELD_RULES.reps.max),
      sets: clamp(parseInt(raw.sets, 10) || DEFAULT_CONFIG.sets, FIELD_RULES.sets.min, FIELD_RULES.sets.max),
      setRestEnabled: hasExplicitFlag ? raw.setRestEnabled : setRestVal > 0,
      setRest: setRestVal,
      customSetRestEnabled: Boolean(raw.customSetRestEnabled),
      customSetRests: sanitizeSetRestArray(raw.customSetRests, setRestVal),
      nameRepsEnabled: Boolean(raw.nameRepsEnabled),
      repNames: Array.isArray(raw.repNames)
        ? raw.repNames.slice(0, 99).map((s) => (typeof s === 'string' ? s.slice(0, 32) : ''))
        : []
    };
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG, repNames: [], customSetRests: [], savedPresets: [] };
      const parsed = JSON.parse(raw);
      const parsedSetRest = parseInt(parsed.setRest, 10);
      const setRestVal = clamp(Number.isFinite(parsedSetRest) ? parsedSetRest : DEFAULT_CONFIG.setRest, FIELD_RULES.setRest.min, FIELD_RULES.setRest.max);
      const hasExplicitFlag = typeof parsed.setRestEnabled === 'boolean';
      return {
        work: clamp(parseInt(parsed.work, 10) || DEFAULT_CONFIG.work, FIELD_RULES.work.min, FIELD_RULES.work.max),
        rest: clamp(Number.isFinite(parseInt(parsed.rest, 10)) ? parseInt(parsed.rest, 10) : DEFAULT_CONFIG.rest, FIELD_RULES.rest.min, FIELD_RULES.rest.max),
        reps: clamp(parseInt(parsed.reps, 10) || DEFAULT_CONFIG.reps, FIELD_RULES.reps.min, FIELD_RULES.reps.max),
        sets: clamp(parseInt(parsed.sets, 10) || DEFAULT_CONFIG.sets, FIELD_RULES.sets.min, FIELD_RULES.sets.max),
        setRestEnabled: hasExplicitFlag ? parsed.setRestEnabled : setRestVal > 0,
        setRest: setRestVal,
        customSetRestEnabled: Boolean(parsed.customSetRestEnabled),
        customSetRests: sanitizeSetRestArray(parsed.customSetRests, setRestVal),
        nameRepsEnabled: Boolean(parsed.nameRepsEnabled),
        repNames: Array.isArray(parsed.repNames)
          ? parsed.repNames.slice(0, 99).map((s) => (typeof s === 'string' ? s.slice(0, 32) : ''))
          : [],
        muted: Boolean(parsed.muted),
        savedPresets: Array.isArray(parsed.savedPresets)
          ? parsed.savedPresets.map(sanitizePreset).filter(Boolean)
          : []
      };
    } catch {
      return { ...DEFAULT_CONFIG, repNames: [], customSetRests: [], savedPresets: [] };
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  // ==================== HELPERS ====================
  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.round(totalSeconds));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function formatClock(seconds) {
    const secs = Math.max(0, seconds);
    if (secs >= 60) {
      return formatDuration(secs);
    }
    return String(secs);
  }

  function getRepLabel(repIndexOneBased) {
    if (config.nameRepsEnabled) {
      const custom = (config.repNames[repIndexOneBased - 1] || '').trim();
      if (custom.length > 0) return custom;
    }
    return `Rep ${repIndexOneBased}`;
  }

  function formatShortTime(totalSeconds) {
    const secs = Math.max(0, Math.round(totalSeconds));
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    if (m === 0) return `${s}s`;
    if (s === 0) return `${m}m`;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function getSetRestForSet(setIndexOneBased, cfg = config) {
    if (!cfg.setRestEnabled) return 0;
    if (cfg.customSetRestEnabled) {
      const val = cfg.customSetRests[setIndexOneBased - 1];
      if (Number.isFinite(val)) return clamp(val, 0, MAX_TIME_SECONDS);
    }
    return clamp(cfg.setRest, 0, MAX_TIME_SECONDS);
  }

  function formatPresetSummary(preset) {
    const base = `${formatShortTime(preset.work)} / ${formatShortTime(preset.rest)} · ${preset.reps}×${preset.sets}`;
    if (preset.setRestEnabled && preset.sets > 1) {
      if (preset.customSetRestEnabled) return `${base} (custom)`;
      if (preset.setRest > 0) return `${base} (${formatShortTime(preset.setRest)})`;
    }
    return base;
  }

  function matchesPreset(preset) {
    if (
      config.work !== preset.work ||
      config.rest !== preset.rest ||
      config.reps !== preset.reps ||
      config.sets !== preset.sets ||
      config.setRestEnabled !== preset.setRestEnabled ||
      config.setRest !== preset.setRest ||
      config.customSetRestEnabled !== preset.customSetRestEnabled ||
      config.nameRepsEnabled !== preset.nameRepsEnabled
    ) {
      return false;
    }
    if (config.customSetRestEnabled && config.sets > 1) {
      for (let i = 1; i < config.sets; i++) {
        if (getSetRestForSet(i, config) !== getSetRestForSet(i, preset)) {
          return false;
        }
      }
    }
    if (config.nameRepsEnabled) {
      for (let i = 0; i < config.reps; i++) {
        if ((config.repNames[i] || '').trim() !== (preset.repNames[i] || '').trim()) {
          return false;
        }
      }
    }
    return true;
  }

  function buildPhases() {
    const list = [];
    list.push({
      type: 'count_in',
      durationSec: COUNT_IN_SECONDS,
      durationMs: COUNT_IN_SECONDS * 1000,
      set: 1,
      rep: 1,
      totalSets: config.sets,
      totalReps: config.reps,
      countsTowardWorkout: false
    });

    let totalWorkoutSec = 0;
    for (let s = 1; s <= config.sets; s++) {
      for (let r = 1; r <= config.reps; r++) {
        list.push({
          type: 'work',
          durationSec: config.work,
          durationMs: config.work * 1000,
          set: s,
          rep: r,
          totalSets: config.sets,
          totalReps: config.reps,
          countsTowardWorkout: true
        });
        totalWorkoutSec += config.work;

        const isLastRep = r === config.reps;
        const isLastSet = s === config.sets;

        if (!isLastRep && config.rest > 0) {
          list.push({
            type: 'rest',
            durationSec: config.rest,
            durationMs: config.rest * 1000,
            set: s,
            rep: r,
            nextRep: r + 1,
            nextSet: s,
            totalSets: config.sets,
            totalReps: config.reps,
            countsTowardWorkout: true
          });
          totalWorkoutSec += config.rest;
        } else if (isLastRep && !isLastSet) {
          const betweenSetRest = getSetRestForSet(s);
          if (betweenSetRest > 0) {
            list.push({
              type: 'set_rest',
              durationSec: betweenSetRest,
              durationMs: betweenSetRest * 1000,
              set: s,
              rep: r,
              nextRep: 1,
              nextSet: s + 1,
              totalSets: config.sets,
              totalReps: config.reps,
              countsTowardWorkout: true
            });
            totalWorkoutSec += betweenSetRest;
          } else if (config.rest > 0) {
            list.push({
              type: 'rest',
              durationSec: config.rest,
              durationMs: config.rest * 1000,
              set: s,
              rep: r,
              nextRep: 1,
              nextSet: s + 1,
              totalSets: config.sets,
              totalReps: config.reps,
              countsTowardWorkout: true
            });
            totalWorkoutSec += config.rest;
          }
        }
      }
    }

    return { list, totalWorkoutMs: totalWorkoutSec * 1000 };
  }

  function calcTotalWorkoutSec() {
    let total = config.sets * config.reps * config.work;
    total += config.sets * Math.max(0, config.reps - 1) * config.rest;
    for (let s = 1; s < config.sets; s++) {
      const betweenSetRest = getSetRestForSet(s);
      total += betweenSetRest > 0 ? betweenSetRest : config.rest;
    }
    return total;
  }

  // ==================== WEB AUDIO API ====================
  function ensureAudioUnlocked() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    if (!audioCtx) {
      try {
        audioCtx = new AudioContextClass();
      } catch {
        return;
      }
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }

    if (!audioUnlocked) {
      try {
        const buffer = audioCtx.createBuffer(1, 1, audioCtx.sampleRate);
        const source = audioCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(audioCtx.destination);
        source.start(0);
        if (audioCtx.state === 'running') {
          audioUnlocked = true;
        }
      } catch {
        // Ignore unlock error
      }
    }
  }

  function playTone(freq, startOffsetSec, durationSec, volume = 0.24, type = 'sine') {
    if (config.muted || !audioCtx) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    try {
      const now = audioCtx.currentTime + startOffsetSec;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    } catch {
      // Audio playback can fail when backgrounded on iOS
    }
  }

  function playCountdownBeep() {
    playTone(660, 0, 0.11, 0.22, 'sine');
  }

  function playPhaseCue(type) {
    if (config.muted) return;
    if (type === 'work') {
      playTone(880, 0, 0.12, 0.28, 'triangle');
      playTone(1174.66, 0.12, 0.2, 0.3, 'triangle');
    } else if (type === 'rest') {
      playTone(587.33, 0, 0.13, 0.24, 'sine');
      playTone(440, 0.13, 0.2, 0.22, 'sine');
    } else if (type === 'set_rest') {
      playTone(523.25, 0, 0.15, 0.26, 'sine');
      playTone(392, 0.16, 0.28, 0.24, 'sine');
    } else if (type === 'done') {
      playTone(523.25, 0, 0.16, 0.26, 'triangle');
      playTone(659.25, 0.16, 0.16, 0.26, 'triangle');
      playTone(783.99, 0.32, 0.38, 0.28, 'triangle');
    }
  }

  // ==================== WAKE LOCK ====================
  function updateWakeUI(stateText, isActive) {
    if (!wakeLockSupported) {
      wakeStatus.hidden = false;
      wakeStatus.classList.remove('active');
      wakeStatusText.textContent = 'Auto-lock on';
      return;
    }
    if (isActive) {
      wakeStatus.hidden = false;
      wakeStatus.classList.add('active');
      wakeStatusText.textContent = stateText || 'Awake';
    } else {
      wakeStatus.hidden = true;
      wakeStatus.classList.remove('active');
    }
  }

  async function requestWakeLock() {
    if (!wakeLockSupported || document.visibilityState !== 'visible') {
      updateWakeUI('', false);
      return;
    }
    if (wakeLockSentinel && !wakeLockSentinel.released) {
      updateWakeUI('Awake', true);
      return;
    }
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        if (timerStatus !== 'running' || document.visibilityState !== 'visible') {
          updateWakeUI('', false);
        }
      });
      updateWakeUI('Awake', true);
    } catch {
      updateWakeUI('', false);
    }
  }

  async function releaseWakeLock() {
    if (wakeLockSentinel) {
      try {
        await wakeLockSentinel.release();
      } catch {
        // Already released
      }
      wakeLockSentinel = null;
    }
    updateWakeUI('', false);
  }

  // ==================== SETUP UI ====================
  function renderMuteButtons() {
    for (const btn of muteButtons) {
      btn.setAttribute('aria-pressed', config.muted ? 'true' : 'false');
      btn.setAttribute('aria-label', config.muted ? 'Unmute audio cues' : 'Mute audio cues');
    }
  }

  function renderPresets() {
    const hasPresets = config.savedPresets.length > 0;
    presetsList.hidden = !hasPresets;
    presetsEmpty.hidden = hasPresets;
    presetsList.innerHTML = '';
    if (!hasPresets) return;

    const fragment = document.createDocumentFragment();
    for (const preset of config.savedPresets) {
      const chip = document.createElement('div');
      chip.className = 'preset-chip';
      if (matchesPreset(preset)) {
        chip.classList.add('active');
      }

      const loadBtn = document.createElement('button');
      loadBtn.className = 'preset-btn';
      loadBtn.type = 'button';

      const nameEl = document.createElement('span');
      nameEl.className = 'preset-name';
      nameEl.textContent = preset.name;

      const metaEl = document.createElement('span');
      metaEl.className = 'preset-meta';
      metaEl.textContent = formatPresetSummary(preset);

      loadBtn.appendChild(nameEl);
      loadBtn.appendChild(metaEl);
      loadBtn.addEventListener('click', () => {
        ensureAudioUnlocked();
        config.work = preset.work;
        config.rest = preset.rest;
        config.reps = preset.reps;
        config.sets = preset.sets;
        config.setRestEnabled = Boolean(preset.setRestEnabled);
        config.setRest = preset.setRest;
        config.customSetRestEnabled = Boolean(preset.customSetRestEnabled);
        config.customSetRests = Array.isArray(preset.customSetRests) ? preset.customSetRests.slice() : [];
        config.nameRepsEnabled = Boolean(preset.nameRepsEnabled);
        config.repNames = Array.isArray(preset.repNames) ? preset.repNames.slice() : [];
        saveConfig();
        renderSetup();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'preset-delete-btn';
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', `Delete preset ${preset.name}`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!window.confirm(`Delete preset "${preset.name}"?`)) return;
        config.savedPresets = config.savedPresets.filter((p) => p.id !== preset.id);
        saveConfig();
        renderPresets();
      });

      chip.appendChild(loadBtn);
      chip.appendChild(delBtn);
      fragment.appendChild(chip);
    }

    presetsList.appendChild(fragment);
  }

  function renderSteppers() {
    for (const field of TIME_FIELDS) {
      const total = config[field];
      const rules = FIELD_RULES[field];
      const mins = Math.floor(total / 60);
      const secs = total % 60;

      if (timeDisplays[field]) {
        timeDisplays[field].textContent = formatDuration(total);
      }

      const inputs = timeInputs[field];
      if (document.activeElement !== inputs.min) {
        inputs.min.value = String(mins);
      }
      if (document.activeElement !== inputs.sec) {
        inputs.sec.value = String(secs).padStart(2, '0');
      }

      const decMin = document.querySelector(`.step-btn[data-action="dec"][data-field="${field}"][data-unit="min"]`);
      const incMin = document.querySelector(`.step-btn[data-action="inc"][data-field="${field}"][data-unit="min"]`);
      const decSec = document.querySelector(`.step-btn[data-action="dec"][data-field="${field}"][data-unit="sec"]`);
      const incSec = document.querySelector(`.step-btn[data-action="inc"][data-field="${field}"][data-unit="sec"]`);
      if (decMin) decMin.disabled = total <= rules.min;
      if (incMin) incMin.disabled = mins >= 99;
      if (decSec) decSec.disabled = total <= rules.min;
      if (incSec) incSec.disabled = total >= rules.max;
    }

    for (const field of ['reps', 'sets']) {
      const input = countInputs[field];
      const rules = FIELD_RULES[field];
      if (document.activeElement !== input) {
        input.value = String(config[field]);
      }
      const decBtn = document.querySelector(`.step-btn[data-action="dec"][data-field="${field}"]`);
      const incBtn = document.querySelector(`.step-btn[data-action="inc"][data-field="${field}"]`);
      if (decBtn) decBtn.disabled = config[field] <= rules.min;
      if (incBtn) incBtn.disabled = config[field] >= rules.max;
    }
  }

  function renderRepNames() {
    toggleNameReps.checked = config.nameRepsEnabled;
    repNamesPanel.hidden = !config.nameRepsEnabled;
    if (!config.nameRepsEnabled) return;

    const existingCount = repNamesList.children.length;
    if (existingCount === config.reps) {
      for (let i = 0; i < config.reps; i++) {
        const input = repNamesList.children[i].querySelector('input');
        if (input && document.activeElement !== input) {
          input.value = config.repNames[i] || '';
        }
      }
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < config.reps; i++) {
      const row = document.createElement('div');
      row.className = 'rep-name-item';

      const idxLabel = document.createElement('label');
      idxLabel.className = 'rep-name-index';
      idxLabel.setAttribute('for', `rep-name-${i}`);
      idxLabel.textContent = `Rep ${i + 1}`;

      const input = document.createElement('input');
      input.id = `rep-name-${i}`;
      input.className = 'rep-name-input';
      input.type = 'text';
      input.maxLength = 32;
      input.autocomplete = 'off';
      input.autocapitalize = 'words';
      input.enterKeyHint = i === config.reps - 1 ? 'done' : 'next';
      input.placeholder = `Rep ${i + 1}`;
      input.value = config.repNames[i] || '';
      input.dataset.index = String(i);

      input.addEventListener('input', (e) => {
        const idx = parseInt(e.target.dataset.index, 10);
        config.repNames[idx] = e.target.value.slice(0, 32);
        saveConfig();
      });

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const next = document.getElementById(`rep-name-${i + 1}`);
          if (next) next.focus();
          else input.blur();
        }
      });

      row.appendChild(idxLabel);
      row.appendChild(input);
      fragment.appendChild(row);
    }

    repNamesList.innerHTML = '';
    repNamesList.appendChild(fragment);
  }

  function renderSummary() {
    summaryTotal.textContent = `Total ${formatDuration(calcTotalWorkoutSec())}`;
  }

  function setCustomSetRestValue(gapIndex, newTotal) {
    const clamped = clamp(newTotal, 0, MAX_TIME_SECONDS);
    if (config.customSetRests[gapIndex] === clamped) return;
    config.customSetRests[gapIndex] = clamped;
    saveConfig();
    renderCustomSetRestRowValues(gapIndex);
    renderPresets();
    renderSummary();
  }

  function renderCustomSetRestRowValues(gapIndex) {
    const row = customSetRestList.children[gapIndex];
    if (!row) return;
    const total = Number.isFinite(config.customSetRests[gapIndex])
      ? config.customSetRests[gapIndex]
      : config.setRest;
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    const totalEl = row.querySelector('.custom-set-rest-total');
    const minInput = row.querySelector('input[data-unit="min"]');
    const secInput = row.querySelector('input[data-unit="sec"]');
    if (totalEl) totalEl.textContent = formatDuration(total);
    if (minInput && document.activeElement !== minInput) minInput.value = String(mins);
    if (secInput && document.activeElement !== secInput) secInput.value = String(secs).padStart(2, '0');
    const decMin = row.querySelector('.step-btn[data-action="dec"][data-unit="min"]');
    const incMin = row.querySelector('.step-btn[data-action="inc"][data-unit="min"]');
    const decSec = row.querySelector('.step-btn[data-action="dec"][data-unit="sec"]');
    const incSec = row.querySelector('.step-btn[data-action="inc"][data-unit="sec"]');
    if (decMin) decMin.disabled = total <= 0;
    if (incMin) incMin.disabled = mins >= 99;
    if (decSec) decSec.disabled = total <= 0;
    if (incSec) incSec.disabled = total >= MAX_TIME_SECONDS;
  }

  function bindHoldRepeat(btn, onStep) {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ensureAudioUnlocked();
      onStep();
      stopStepperRepeat();
      repeatTimeoutId = setTimeout(() => {
        repeatIntervalId = setInterval(onStep, 90);
      }, 400);
    });
    const cancelEvents = ['pointerup', 'pointerleave', 'pointercancel'];
    for (const evt of cancelEvents) {
      btn.addEventListener(evt, stopStepperRepeat);
    }
  }

  function renderSetRestSection() {
    toggleSetRest.checked = config.setRestEnabled;
    setRestPanel.hidden = !config.setRestEnabled;
    if (!config.setRestEnabled) return;

    toggleCustomSetRest.checked = config.customSetRestEnabled;
    const gapCount = Math.max(0, config.sets - 1);
    const showHint = config.customSetRestEnabled && gapCount === 0;
    const showList = config.customSetRestEnabled && gapCount > 0;
    customSetRestHint.hidden = !showHint;
    customSetRestList.hidden = !showList;

    if (!showList) return;

    for (let i = 0; i < gapCount; i++) {
      if (!Number.isFinite(config.customSetRests[i])) {
        config.customSetRests[i] = config.setRest;
      }
    }

    if (customSetRestList.children.length === gapCount) {
      for (let i = 0; i < gapCount; i++) {
        renderCustomSetRestRowValues(i);
      }
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let i = 0; i < gapCount; i++) {
      const item = document.createElement('div');
      item.className = 'custom-set-rest-item';

      const header = document.createElement('div');
      header.className = 'custom-set-rest-header';
      const label = document.createElement('span');
      label.className = 'custom-set-rest-label';
      label.textContent = `After Set ${i + 1}`;
      const totalEl = document.createElement('span');
      totalEl.className = 'custom-set-rest-total';
      totalEl.textContent = formatDuration(config.customSetRests[i]);
      header.appendChild(label);
      header.appendChild(totalEl);

      const grid = document.createElement('div');
      grid.className = 'time-controls-grid';

      const buildPair = (unit) => {
        const ctrl = document.createElement('div');
        ctrl.className = 'stepper-controls';

        const decBtn = document.createElement('button');
        decBtn.className = 'step-btn step-btn-sm';
        decBtn.type = 'button';
        decBtn.dataset.action = 'dec';
        decBtn.dataset.unit = unit;
        decBtn.setAttribute('aria-label', `Decrease rest after set ${i + 1} ${unit === 'min' ? 'minutes' : 'seconds'}`);
        decBtn.textContent = '−';

        const wrap = document.createElement('div');
        wrap.className = 'value-wrap value-wrap-sm';
        const input = document.createElement('input');
        input.className = 'value-input value-input-sm';
        input.type = 'text';
        input.inputMode = 'numeric';
        input.pattern = '[0-9]*';
        input.dataset.unit = unit;
        input.setAttribute('aria-label', `Rest after set ${i + 1} ${unit === 'min' ? 'minutes' : 'seconds'}`);
        const unitSpan = document.createElement('span');
        unitSpan.className = 'value-unit';
        unitSpan.textContent = unit === 'min' ? 'm' : 's';
        wrap.appendChild(input);
        wrap.appendChild(unitSpan);

        const incBtn = document.createElement('button');
        incBtn.className = 'step-btn step-btn-sm';
        incBtn.type = 'button';
        incBtn.dataset.action = 'inc';
        incBtn.dataset.unit = unit;
        incBtn.setAttribute('aria-label', `Increase rest after set ${i + 1} ${unit === 'min' ? 'minutes' : 'seconds'}`);
        incBtn.textContent = '+';

        const delta = unit === 'min' ? 60 : 5;
        bindHoldRepeat(decBtn, () => setCustomSetRestValue(i, config.customSetRests[i] - delta));
        bindHoldRepeat(incBtn, () => setCustomSetRestValue(i, config.customSetRests[i] + delta));

        input.addEventListener('focus', () => requestAnimationFrame(() => input.select()));
        input.addEventListener('input', () => {
          input.value = input.value.replace(/[^0-9]/g, '').slice(0, 2);
        });
        const commitCustom = () => {
          const mIn = item.querySelector('input[data-unit="min"]');
          const sIn = item.querySelector('input[data-unit="sec"]');
          const mRaw = parseInt(mIn.value, 10);
          const sRaw = parseInt(sIn.value, 10);
          const cur = config.customSetRests[i];
          const mins = Number.isFinite(mRaw) ? Math.max(0, mRaw) : Math.floor(cur / 60);
          const secs = Number.isFinite(sRaw) ? Math.max(0, sRaw) : cur % 60;
          const total = clamp(mins * 60 + secs, 0, MAX_TIME_SECONDS);
          setCustomSetRestValue(i, total);
          mIn.value = String(Math.floor(total / 60));
          sIn.value = String(total % 60).padStart(2, '0');
        };
        input.addEventListener('blur', commitCustom);
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitCustom();
            input.blur();
          }
        });

        ctrl.appendChild(decBtn);
        ctrl.appendChild(wrap);
        ctrl.appendChild(incBtn);
        return ctrl;
      };

      grid.appendChild(buildPair('min'));
      grid.appendChild(buildPair('sec'));
      item.appendChild(header);
      item.appendChild(grid);
      fragment.appendChild(item);
    }

    customSetRestList.innerHTML = '';
    customSetRestList.appendChild(fragment);
    for (let i = 0; i < gapCount; i++) {
      renderCustomSetRestRowValues(i);
    }
  }

  function renderSetup() {
    renderMuteButtons();
    renderPresets();
    renderSteppers();
    renderSetRestSection();
    renderRepNames();
    renderSummary();
  }

  function setFieldValue(field, newValue) {
    const rules = FIELD_RULES[field];
    const clamped = clamp(newValue, rules.min, rules.max);
    if (config[field] === clamped) return;
    config[field] = clamped;
    saveConfig();
    renderSteppers();
    renderPresets();
    renderSummary();
    if (field === 'reps') {
      renderRepNames();
    }
    if (field === 'sets' || (field === 'setRest' && config.customSetRestEnabled)) {
      renderSetRestSection();
    }
  }

  function stepField(field, direction, unit) {
    const rules = FIELD_RULES[field];
    if (TIME_FIELDS.includes(field)) {
      const delta = unit === 'min' ? direction * rules.minStep * 60 : direction * rules.secStep;
      setFieldValue(field, config[field] + delta);
    } else {
      setFieldValue(field, config[field] + direction * rules.step);
    }
  }

  function openSavePresetModal() {
    ensureAudioUnlocked();
    let setRestNote = '';
    if (config.setRestEnabled && config.sets > 1) {
      if (config.customSetRestEnabled) {
        setRestNote = ' · custom set rest';
      } else if (config.setRest > 0) {
        setRestNote = ` · ${formatDuration(config.setRest)} set rest`;
      }
    }
    savePresetSummary.textContent = `${formatDuration(config.work)} work · ${formatDuration(config.rest)} rest · ${config.reps} reps × ${config.sets} ${config.sets === 1 ? 'set' : 'sets'}${setRestNote}`;
    savePresetNameInput.value = '';
    savePresetModal.hidden = false;
    requestAnimationFrame(() => savePresetNameInput.focus());
  }

  function closeSavePresetModal() {
    savePresetModal.hidden = true;
    savePresetNameInput.blur();
  }

  function commitSavePreset(e) {
    e.preventDefault();
    const rawName = savePresetNameInput.value.trim().slice(0, 32);
    const fallbackName = `${formatShortTime(config.work)}/${formatShortTime(config.rest)} · ${config.reps}×${config.sets}`;
    const name = rawName || fallbackName;
    const newPreset = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      work: config.work,
      rest: config.rest,
      reps: config.reps,
      sets: config.sets,
      setRestEnabled: config.setRestEnabled,
      setRest: config.setRest,
      customSetRestEnabled: config.customSetRestEnabled,
      customSetRests: config.customSetRests.slice(0, Math.max(0, config.sets - 1)),
      nameRepsEnabled: config.nameRepsEnabled,
      repNames: config.repNames.slice(0, config.reps)
    };
    config.savedPresets.push(newPreset);
    saveConfig();
    closeSavePresetModal();
    renderPresets();
  }

  function stopStepperRepeat() {
    if (repeatTimeoutId !== null) {
      clearTimeout(repeatTimeoutId);
      repeatTimeoutId = null;
    }
    if (repeatIntervalId !== null) {
      clearInterval(repeatIntervalId);
      repeatIntervalId = null;
    }
  }

  // ==================== TIMER ENGINE & RENDER ====================
  function showSetupView() {
    stopLoop();
    timerStatus = 'idle';
    releaseWakeLock();
    document.body.classList.remove('is-timer-active');
    timerView.hidden = true;
    setupView.hidden = false;
    renderSetup();
  }

  function startWorkout() {
    ensureAudioUnlocked();
    const built = buildPhases();
    phases = built.list;
    workoutDurationMs = built.totalWorkoutMs;
    currentPhaseIndex = 0;
    remainingMs = phases[0].durationMs;
    lastBeepSecond = null;
    timerStatus = 'running';
    phaseEndWallMs = Date.now() + remainingMs;

    setupView.hidden = true;
    timerView.hidden = false;
    document.body.classList.add('is-timer-active');
    window.scrollTo(0, 0);

    requestWakeLock();
    renderTimerFrame();
    startLoop();
  }

  function finishWorkout() {
    stopLoop();
    timerStatus = 'done';
    remainingMs = 0;
    lastBeepSecond = null;
    playPhaseCue('done');
    releaseWakeLock();
    renderTimerFrame();
  }

  function advanceToPhase(index, playCue = true, carryOverMs = 0) {
    if (index >= phases.length) {
      finishWorkout();
      return;
    }
    currentPhaseIndex = index;
    const phase = phases[index];
    remainingMs = Math.max(0, phase.durationMs - carryOverMs);
    lastBeepSecond = null;
    phaseEndWallMs = Date.now() + remainingMs;
    if (playCue) {
      playPhaseCue(phase.type);
    }
  }

  function startLoop() {
    stopLoop();
    const tick = () => {
      if (timerStatus !== 'running') return;
      syncClock(true);
      if (timerStatus === 'running') {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function syncClock(allowAudio) {
    if (timerStatus !== 'running') return;
    const now = Date.now();
    remainingMs = phaseEndWallMs - now;

    if (remainingMs <= 0) {
      // Catch up across one or more elapsed phases (handles brief backgrounding cleanly)
      let overdue = -remainingMs;
      let nextIdx = currentPhaseIndex + 1;
      while (nextIdx < phases.length && overdue >= phases[nextIdx].durationMs) {
        overdue -= phases[nextIdx].durationMs;
        nextIdx += 1;
      }
      if (nextIdx >= phases.length) {
        finishWorkout();
        return;
      }
      // Only play transition cue if catch-up wasn't a massive background jump
      advanceToPhase(nextIdx, allowAudio && overdue < 1500, overdue);
      renderTimerFrame();
      return;
    }

    const sec = Math.ceil(remainingMs / 1000);
    if (allowAudio && sec <= 3 && sec >= 1 && lastBeepSecond !== sec) {
      lastBeepSecond = sec;
      playCountdownBeep();
    }

    renderTimerFrame();
  }

  function computeWorkoutProgress() {
    if (timerStatus === 'done') {
      return { elapsedMs: workoutDurationMs, remainingTotalMs: 0, ratio: 1 };
    }
    let elapsedMs = 0;
    for (let i = 0; i < currentPhaseIndex; i++) {
      if (phases[i].countsTowardWorkout) {
        elapsedMs += phases[i].durationMs;
      }
    }
    const current = phases[currentPhaseIndex];
    if (current && current.countsTowardWorkout) {
      elapsedMs += Math.max(0, current.durationMs - remainingMs);
    }
    const clampedElapsed = clamp(elapsedMs, 0, workoutDurationMs);
    const ratio = workoutDurationMs > 0 ? clampedElapsed / workoutDurationMs : 0;
    return {
      elapsedMs: clampedElapsed,
      remainingTotalMs: Math.max(0, workoutDurationMs - clampedElapsed),
      ratio
    };
  }

  function getNextUpText() {
    const next = phases[currentPhaseIndex + 1];
    if (!next) return 'Last interval';
    if (next.type === 'work') {
      return `Next: ${getRepLabel(next.rep)} · ${next.durationSec}s`;
    }
    if (next.type === 'rest') {
      return `Next: Rest · ${next.durationSec}s`;
    }
    if (next.type === 'set_rest') {
      return `Next: Set Rest · ${next.durationSec}s`;
    }
    return '';
  }

  function renderTimerFrame() {
    const phase = phases[currentPhaseIndex];

    if (timerStatus === 'done') {
      timerView.dataset.phase = 'done';
      timerView.classList.remove('is-paused');
      phaseBadge.textContent = 'COMPLETE';
      setRepIndicator.textContent = `${config.sets} ${config.sets === 1 ? 'Set' : 'Sets'} · ${config.reps} ${config.reps === 1 ? 'Rep' : 'Reps'}`;
      repNameDisplay.textContent = 'Workout Complete';
      clockDisplay.textContent = formatDuration(Math.round(workoutDurationMs / 1000));
      clockDisplay.classList.toggle('is-long', clockDisplay.textContent.length >= 3);
      clockSub.textContent = 'total time';
      ringProgress.style.strokeDashoffset = '0';
      nextUp.textContent = 'Nice work — ready for another round?';
      overallFill.style.width = '100%';
      elapsedDisplay.textContent = formatDuration(Math.round(workoutDurationMs / 1000));
      remainingDisplay.textContent = '0:00 left';
      playPauseBtn.textContent = 'Restart';
      skipBtn.disabled = true;
      return;
    }

    if (!phase) return;

    timerView.dataset.phase = phase.type;
    timerView.classList.toggle('is-paused', timerStatus === 'paused');

    const sec = Math.max(0, Math.ceil(remainingMs / 1000));
    const clockText = formatClock(sec);
    clockDisplay.textContent = clockText;
    clockDisplay.classList.toggle('is-long', clockText.length >= 3);
    clockSub.textContent = sec >= 60 ? 'remaining' : sec === 1 ? 'second' : 'seconds';

    const progress = phase.durationMs > 0 ? clamp(remainingMs / phase.durationMs, 0, 1) : 0;
    const dashOffset = RING_CIRCUMFERENCE * (1 - progress);
    ringProgress.style.strokeDashoffset = String(dashOffset);

    if (timerStatus === 'paused') {
      phaseBadge.textContent = 'PAUSED';
    } else if (phase.type === 'count_in') {
      phaseBadge.textContent = 'GET READY';
    } else if (phase.type === 'work') {
      phaseBadge.textContent = 'WORK';
    } else if (phase.type === 'rest') {
      phaseBadge.textContent = 'REST';
    } else if (phase.type === 'set_rest') {
      phaseBadge.textContent = 'SET REST';
    }

    if (phase.type === 'count_in') {
      setRepIndicator.textContent = `Set 1 / ${phase.totalSets} · Rep 1 / ${phase.totalReps}`;
      repNameDisplay.textContent = `Up first: ${getRepLabel(1)}`;
    } else if (phase.type === 'work') {
      setRepIndicator.textContent = `Set ${phase.set} / ${phase.totalSets} · Rep ${phase.rep} / ${phase.totalReps}`;
      repNameDisplay.textContent = getRepLabel(phase.rep);
    } else if (phase.type === 'rest') {
      setRepIndicator.textContent = `Set ${phase.set} / ${phase.totalSets} · After Rep ${phase.rep}`;
      repNameDisplay.textContent = 'Rest';
    } else if (phase.type === 'set_rest') {
      setRepIndicator.textContent = `Between Set ${phase.set} & Set ${phase.set + 1}`;
      repNameDisplay.textContent = 'Set Rest';
    }

    nextUp.textContent = getNextUpText();

    const overall = computeWorkoutProgress();
    overallFill.style.width = `${(overall.ratio * 100).toFixed(2)}%`;
    elapsedDisplay.textContent = formatDuration(Math.floor(overall.elapsedMs / 1000));
    remainingDisplay.textContent = `${formatDuration(Math.ceil(overall.remainingTotalMs / 1000))} left`;

    playPauseBtn.textContent = timerStatus === 'running' ? 'Pause' : 'Resume';
    skipBtn.disabled = false;
  }

  function togglePlayPause() {
    ensureAudioUnlocked();
    if (timerStatus === 'done') {
      startWorkout();
      return;
    }
    if (timerStatus === 'running') {
      syncClock(false);
      if (timerStatus !== 'running') return;
      timerStatus = 'paused';
      stopLoop();
      releaseWakeLock();
      renderTimerFrame();
    } else if (timerStatus === 'paused') {
      timerStatus = 'running';
      phaseEndWallMs = Date.now() + remainingMs;
      requestWakeLock();
      renderTimerFrame();
      startLoop();
    }
  }

  function skipPhase() {
    ensureAudioUnlocked();
    if (timerStatus === 'done' || timerStatus === 'idle') return;
    const nextIdx = currentPhaseIndex + 1;
    if (nextIdx >= phases.length) {
      finishWorkout();
      return;
    }
    advanceToPhase(nextIdx, timerStatus === 'running', 0);
    renderTimerFrame();
  }

  // ==================== EVENT LISTENERS ====================
  // Unlock Web Audio on the very first tap anywhere
  document.addEventListener('pointerdown', ensureAudioUnlocked, { once: true, passive: true });

  // Save preset modal
  openSavePresetBtn.addEventListener('click', openSavePresetModal);
  cancelSavePresetBtn.addEventListener('click', closeSavePresetModal);
  savePresetForm.addEventListener('submit', commitSavePreset);
  savePresetModal.addEventListener('click', (e) => {
    if (e.target === savePresetModal) {
      closeSavePresetModal();
    }
  });

  // Mute toggles
  for (const btn of muteButtons) {
    btn.addEventListener('click', () => {
      ensureAudioUnlocked();
      config.muted = !config.muted;
      saveConfig();
      renderMuteButtons();
      if (!config.muted) {
        playTone(740, 0, 0.08, 0.16, 'sine');
      }
    });
  }

  // Stepper buttons (single tap + press-and-hold)
  document.querySelectorAll('.step-btn').forEach((btn) => {
    const field = btn.dataset.field;
    const unit = btn.dataset.unit || '';
    const dir = btn.dataset.action === 'inc' ? 1 : -1;
    bindHoldRepeat(btn, () => stepField(field, dir, unit));
  });

  // Tap-to-edit time inputs (minutes + seconds)
  for (const field of TIME_FIELDS) {
    const { min: minInput, sec: secInput } = timeInputs[field];
    const rules = FIELD_RULES[field];

    const commitTime = () => {
      const mRaw = parseInt(minInput.value, 10);
      const sRaw = parseInt(secInput.value, 10);
      const mins = Number.isFinite(mRaw) ? Math.max(0, mRaw) : Math.floor(config[field] / 60);
      const secs = Number.isFinite(sRaw) ? Math.max(0, sRaw) : config[field] % 60;
      const total = clamp(mins * 60 + secs, rules.min, rules.max);
      setFieldValue(field, total);
      minInput.value = String(Math.floor(total / 60));
      secInput.value = String(total % 60).padStart(2, '0');
    };

    for (const input of [minInput, secInput]) {
      input.addEventListener('focus', () => {
        requestAnimationFrame(() => input.select());
      });
      input.addEventListener('input', () => {
        input.value = input.value.replace(/[^0-9]/g, '').slice(0, 2);
      });
      input.addEventListener('blur', commitTime);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitTime();
          input.blur();
        }
      });
    }
  }

  // Tap-to-edit count inputs (reps, sets)
  for (const [field, input] of Object.entries(countInputs)) {
    input.addEventListener('focus', () => {
      requestAnimationFrame(() => input.select());
    });

    input.addEventListener('input', () => {
      input.value = input.value.replace(/[^0-9]/g, '');
    });

    const commit = () => {
      const rules = FIELD_RULES[field];
      const parsed = parseInt(input.value, 10);
      const safe = Number.isFinite(parsed) ? clamp(parsed, rules.min, rules.max) : config[field];
      input.value = String(safe);
      setFieldValue(field, safe);
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
        input.blur();
      }
    });
  }

  // Optional Set Rest toggles
  toggleSetRest.addEventListener('change', () => {
    config.setRestEnabled = toggleSetRest.checked;
    if (config.setRestEnabled && config.setRest === 0) {
      config.setRest = 60;
    }
    saveConfig();
    renderSteppers();
    renderSetRestSection();
    renderPresets();
    renderSummary();
  });

  toggleCustomSetRest.addEventListener('change', () => {
    config.customSetRestEnabled = toggleCustomSetRest.checked;
    if (config.customSetRestEnabled) {
      const gapCount = Math.max(0, config.sets - 1);
      for (let i = 0; i < gapCount; i++) {
        if (!Number.isFinite(config.customSetRests[i])) {
          config.customSetRests[i] = config.setRest;
        }
      }
    }
    saveConfig();
    renderSetRestSection();
    renderPresets();
    renderSummary();
  });

  // Collapsible Name Reps toggle
  toggleNameReps.addEventListener('change', () => {
    config.nameRepsEnabled = toggleNameReps.checked;
    saveConfig();
    renderRepNames();
  });

  // Navigation & controls
  startWorkoutBtn.addEventListener('click', startWorkout);
  backBtn.addEventListener('click', showSetupView);
  resetBtn.addEventListener('click', showSetupView);
  playPauseBtn.addEventListener('click', togglePlayPause);
  skipBtn.addEventListener('click', skipPhase);

  // Visibility handling (Wake Lock re-acquire + clock catch-up)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && timerStatus === 'running') {
      syncClock(false);
      if (timerStatus === 'running') {
        requestWakeLock();
        startLoop();
      }
    }
  });

  // Service worker registration
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {
        // Fails quietly on unsupported origins (e.g. non-HTTPS LAN IPs)
      });
    });
  }

  // Initial render
  renderSetup();
})();
