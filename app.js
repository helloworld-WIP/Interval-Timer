(() => {
  'use strict';

  const STORAGE_KEY = 'interval-timer-state-v1';
  const COUNT_IN_SECONDS = 5;
  const RING_RADIUS = 124;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

  const PRESETS = {
    hypertrophy: {
      label: 'Hypertrophy',
      work: 10,
      rest: 20,
      reps: 6,
      sets: 1,
      setRest: 0
    },
    hiit: {
      label: 'HIIT',
      work: 40,
      rest: 20,
      reps: 8,
      sets: 1,
      setRest: 0
    },
    strength: {
      label: 'Strength Sets',
      work: 20,
      rest: 0,
      reps: 4,
      sets: 3,
      setRest: 60
    }
  };

  const FIELD_RULES = {
    work: { min: 1, max: 3600, step: 5 },
    rest: { min: 0, max: 3600, step: 5 },
    reps: { min: 1, max: 99, step: 1 },
    sets: { min: 1, max: 99, step: 1 },
    setRest: { min: 0, max: 3600, step: 15 }
  };

  const DEFAULT_CONFIG = {
    work: 40,
    rest: 20,
    reps: 8,
    sets: 1,
    setRest: 0,
    nameRepsEnabled: false,
    repNames: [],
    muted: false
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

  const presetButtons = Array.from(document.querySelectorAll('.preset-btn'));
  const muteButtons = [
    document.getElementById('mute-btn-setup'),
    document.getElementById('mute-btn-timer')
  ];

  const fieldInputs = {
    work: document.getElementById('input-work'),
    rest: document.getElementById('input-rest'),
    reps: document.getElementById('input-reps'),
    sets: document.getElementById('input-sets'),
    setRest: document.getElementById('input-setRest')
  };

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

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CONFIG, repNames: [] };
      const parsed = JSON.parse(raw);
      return {
        work: clamp(parseInt(parsed.work, 10) || DEFAULT_CONFIG.work, FIELD_RULES.work.min, FIELD_RULES.work.max),
        rest: clamp(Number.isFinite(parseInt(parsed.rest, 10)) ? parseInt(parsed.rest, 10) : DEFAULT_CONFIG.rest, FIELD_RULES.rest.min, FIELD_RULES.rest.max),
        reps: clamp(parseInt(parsed.reps, 10) || DEFAULT_CONFIG.reps, FIELD_RULES.reps.min, FIELD_RULES.reps.max),
        sets: clamp(parseInt(parsed.sets, 10) || DEFAULT_CONFIG.sets, FIELD_RULES.sets.min, FIELD_RULES.sets.max),
        setRest: clamp(Number.isFinite(parseInt(parsed.setRest, 10)) ? parseInt(parsed.setRest, 10) : DEFAULT_CONFIG.setRest, FIELD_RULES.setRest.min, FIELD_RULES.setRest.max),
        nameRepsEnabled: Boolean(parsed.nameRepsEnabled),
        repNames: Array.isArray(parsed.repNames)
          ? parsed.repNames.slice(0, 99).map((s) => (typeof s === 'string' ? s.slice(0, 32) : ''))
          : [],
        muted: Boolean(parsed.muted)
      };
    } catch {
      return { ...DEFAULT_CONFIG, repNames: [] };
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

  function matchesPreset(preset) {
    return (
      config.work === preset.work &&
      config.rest === preset.rest &&
      config.reps === preset.reps &&
      config.sets === preset.sets &&
      config.setRest === preset.setRest
    );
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
          if (config.setRest > 0) {
            list.push({
              type: 'set_rest',
              durationSec: config.setRest,
              durationMs: config.setRest * 1000,
              set: s,
              rep: r,
              nextRep: 1,
              nextSet: s + 1,
              totalSets: config.sets,
              totalReps: config.reps,
              countsTowardWorkout: true
            });
            totalWorkoutSec += config.setRest;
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
    if (config.sets > 1) {
      total += (config.sets - 1) * (config.setRest > 0 ? config.setRest : config.rest);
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
    for (const btn of presetButtons) {
      const preset = PRESETS[btn.dataset.preset];
      btn.classList.toggle('active', Boolean(preset && matchesPreset(preset)));
    }
  }

  function renderSteppers() {
    for (const field of Object.keys(FIELD_RULES)) {
      const input = fieldInputs[field];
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

  function renderSetup() {
    renderMuteButtons();
    renderPresets();
    renderSteppers();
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
  }

  function stepField(field, direction) {
    const rules = FIELD_RULES[field];
    setFieldValue(field, config[field] + direction * rules.step);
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

  // Presets
  for (const btn of presetButtons) {
    btn.addEventListener('click', () => {
      ensureAudioUnlocked();
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      config.work = preset.work;
      config.rest = preset.rest;
      config.reps = preset.reps;
      config.sets = preset.sets;
      config.setRest = preset.setRest;
      saveConfig();
      renderSetup();
    });
  }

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
    const dir = btn.dataset.action === 'inc' ? 1 : -1;

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ensureAudioUnlocked();
      stepField(field, dir);
      stopStepperRepeat();
      repeatTimeoutId = setTimeout(() => {
        repeatIntervalId = setInterval(() => {
          stepField(field, dir);
        }, 90);
      }, 400);
    });

    const cancelEvents = ['pointerup', 'pointerleave', 'pointercancel'];
    for (const evt of cancelEvents) {
      btn.addEventListener(evt, stopStepperRepeat);
    }
  });

  // Tap-to-edit numeric inputs
  for (const [field, input] of Object.entries(fieldInputs)) {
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
