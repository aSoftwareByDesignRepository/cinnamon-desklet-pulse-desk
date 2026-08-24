/*
 * Pulse Desk — pure domain logic (no Cinnamon / GJS UI).
 *
 * Shared by the desklet (via imports.pd_core) and Node test runners
 * (via module.exports). Keep this file free of imports.gi / St / Main.
 *
 * Architecture notes:
 *  - Countdown uses a deadline timestamp (not interval decrement) to avoid drift.
 *  - Metronome schedules beats from start + beatIndex * period (not accumulating
 *    setTimeout jitter).
 *  - Countdown and metronome are independent state machines; either may run alone
 *    or both together.
 *  - Dice rolls use an injected randomFn in [0, 1) so tests are deterministic.
 *
 * Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

var DATA_VERSION = 1;

var LIMITS = {
  bpmMin: 30,
  bpmMax: 300,
  bpmDefault: 100,
  beatsPerMeasureMin: 1,
  beatsPerMeasureMax: 12,
  beatsPerMeasureDefault: 4,
  durationMsMin: 1000,
  durationMsMax: 24 * 60 * 60 * 1000,
  durationMsDefault: 5 * 60 * 1000,
  diceValueMin: 1,
  diceValueMax: 9999,
  diceSetMaxSize: 64,
  diceCountMin: 1,
  diceCountMax: 8,
  diceCountDefault: 1,
  panelMinWidth: 280,
  panelMaxWidth: 520,
  panelDefaultWidth: 360,
  tickMsMin: 50,
  tickMsMax: 250,
  tickMsDefault: 100,
};

var PANEL = {
  minWidth: LIMITS.panelMinWidth,
  maxWidth: LIMITS.panelMaxWidth,
  defaultWidth: LIMITS.panelDefaultWidth,
};

var DEFAULT_DICE_SET = [1, 2, 3, 4, 5, 6];

/** How-many-dice chips shown in the UI (subset of allowed count range). */
var PRESET_DICE_COUNTS = [1, 2, 3, 4, 5, 6];

var PRESET_DURATIONS_MS = [
  60 * 1000,
  5 * 60 * 1000,
  10 * 60 * 1000,
  25 * 60 * 1000,
];

// Visible UX presets. We keep these <= 200 BPM as requested.
var PRESET_BPMS = [60, 80, 100, 120, 140, 160, 180, 200];

function asStr(v) {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  return String(v);
}

function clampStr(s, max) {
  s = asStr(s);
  // Stryker disable next-line EqualityOperator: length===max slice is identical
  return s.length > max ? s.slice(0, max) : s;
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function clampInt(v, min, max, fallback) {
  // Number(null) === 0 in JS — treat nullish / blank as fallback, not zero.
  if (v === null || v === undefined || v === "") return fallback;
  var n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  n = Math.floor(n);
  // Stryker disable next-line EqualityOperator: n===min is observationally identical
  if (n < min) return min;
  // Stryker disable next-line EqualityOperator: n===max is observationally identical
  if (n > max) return max;
  return n;
}

function clampMs(v, min, max, fallback) {
  if (v === null || v === undefined || v === "") return fallback;
  var n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  n = Math.floor(n);
  // Stryker disable next-line EqualityOperator: n===min is observationally identical
  if (n < min) return min;
  // Stryker disable next-line EqualityOperator: n===max is observationally identical
  if (n > max) return max;
  return n;
}

function clampPanelWidth(v) {
  return clampInt(v, LIMITS.panelMinWidth, LIMITS.panelMaxWidth, LIMITS.panelDefaultWidth);
}

function clampBpm(v) {
  return clampInt(v, LIMITS.bpmMin, LIMITS.bpmMax, LIMITS.bpmDefault);
}

function clampBeatsPerMeasure(v) {
  return clampInt(
    v,
    LIMITS.beatsPerMeasureMin,
    LIMITS.beatsPerMeasureMax,
    LIMITS.beatsPerMeasureDefault
  );
}

function clampDurationMs(v) {
  return clampMs(v, LIMITS.durationMsMin, LIMITS.durationMsMax, LIMITS.durationMsDefault);
}

function clampTickMs(v) {
  return clampMs(v, LIMITS.tickMsMin, LIMITS.tickMsMax, LIMITS.tickMsDefault);
}

function clampDiceCount(v) {
  return clampInt(v, LIMITS.diceCountMin, LIMITS.diceCountMax, LIMITS.diceCountDefault);
}

/**
 * Milliseconds per beat at the given BPM.
 * Fail-closed: never returns 0 or Infinity.
 */
function msPerBeat(bpm) {
  var b = clampBpm(bpm);
  return Math.round(60000 / b);
}

/**
 * Format a non-negative duration for display.
 * < 1 hour → MM:SS; otherwise H:MM:SS (hours uncapped within duration max).
 */
function formatDuration(ms) {
  var n = typeof ms === "number" && Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : 0;
  var totalSec = Math.floor(n / 1000);
  var hours = Math.floor(totalSec / 3600);
  var minutes = Math.floor((totalSec % 3600) / 60);
  var seconds = totalSec % 60;
  var mm = String(minutes).padStart(2, "0");
  var ss = String(seconds).padStart(2, "0");
  if (hours > 0) return hours + ":" + mm + ":" + ss;
  return mm + ":" + ss;
}

/**
 * Parse minutes + seconds into a clamped duration.
 * Invalid / negative parts are treated as 0 before clamp.
 */
function durationFromParts(minutes, seconds) {
  var m = typeof minutes === "number" ? minutes : Number(minutes);
  var s = typeof seconds === "number" ? seconds : Number(seconds);
  if (!Number.isFinite(m) || m < 0) m = 0;
  if (!Number.isFinite(s) || s < 0) s = 0;
  m = Math.floor(m);
  s = Math.floor(s);
  var ms = m * 60 * 1000 + s * 1000;
  if (ms < LIMITS.durationMsMin) return LIMITS.durationMsMin;
  return clampDurationMs(ms);
}

function partsFromDurationMs(ms) {
  var clamped = clampDurationMs(ms);
  var totalSec = Math.floor(clamped / 1000);
  return {
    minutes: Math.floor(totalSec / 60),
    seconds: totalSec % 60,
  };
}

function adjustDurationMs(currentMs, deltaMs) {
  var cur = clampDurationMs(currentMs);
  var delta = typeof deltaMs === "number" && Number.isFinite(deltaMs) ? Math.floor(deltaMs) : 0;
  return clampDurationMs(cur + delta);
}

function adjustBpm(current, delta) {
  var cur = clampBpm(current);
  var d = typeof delta === "number" && Number.isFinite(delta) ? Math.floor(delta) : 0;
  return clampBpm(cur + d);
}

// ---------------------------------------------------------------------------
// Countdown — deadline-based (anti-drift)
// ---------------------------------------------------------------------------

/**
 * @returns {{
 *   status: 'idle'|'running'|'paused'|'completed',
 *   durationMs: number,
 *   remainingMs: number,
 *   endAtMs: number|null,
 *   generation: number,
 *   completedNotified: boolean
 * }}
 */
function createCountdown(durationMs) {
  var dur = clampDurationMs(durationMs);
  return {
    status: "idle",
    durationMs: dur,
    remainingMs: dur,
    endAtMs: null,
    generation: 0,
    completedNotified: false,
  };
}

function setCountdownDuration(state, durationMs) {
  if (!isPlainObject(state)) throw new Error("setCountdownDuration requires state object");
  if (state.status === "running") {
    return {
      ok: false,
      reason: "running",
      state: cloneCountdown(state),
    };
  }
  var dur = clampDurationMs(durationMs);
  var next = cloneCountdown(state);
  next.durationMs = dur;
  next.remainingMs = dur;
  next.endAtMs = null;
  next.completedNotified = false;
  if (next.status === "completed" || next.status === "paused") next.status = "idle";
  return { ok: true, reason: null, state: next };
}

function startCountdown(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("startCountdown requires state object");
  var now = requireNow(nowMs, "startCountdown");
  var next = cloneCountdown(state);

  if (next.status === "running") {
    return { ok: true, reason: "already-running", state: next, started: false };
  }
  if (next.status === "completed" || next.remainingMs <= 0) {
    next.remainingMs = next.durationMs;
    next.completedNotified = false;
  }
  if (next.remainingMs <= 0) {
    next.remainingMs = LIMITS.durationMsMin;
    next.durationMs = LIMITS.durationMsMin;
  }

  next.status = "running";
  next.endAtMs = now + next.remainingMs;
  next.generation += 1;
  next.completedNotified = false;
  return { ok: true, reason: null, state: next, started: true };
}

function pauseCountdown(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("pauseCountdown requires state object");
  var now = requireNow(nowMs, "pauseCountdown");
  var next = cloneCountdown(state);

  if (next.status !== "running") {
    return { ok: true, reason: "not-running", state: next, paused: false };
  }

  var remaining = next.endAtMs !== null ? next.endAtMs - now : next.remainingMs;
  if (remaining <= 0) {
    next.remainingMs = 0;
    next.endAtMs = null;
    next.status = "completed";
    return { ok: true, reason: "completed-on-pause", state: next, paused: false };
  }

  next.remainingMs = remaining;
  next.endAtMs = null;
  next.status = "paused";
  next.generation += 1;
  return { ok: true, reason: null, state: next, paused: true };
}

function resetCountdown(state) {
  if (!isPlainObject(state)) throw new Error("resetCountdown requires state object");
  var next = cloneCountdown(state);
  next.status = "idle";
  next.remainingMs = next.durationMs;
  next.endAtMs = null;
  next.generation += 1;
  next.completedNotified = false;
  return next;
}

/**
 * Restart countdown immediately from the full duration.
 * Single generation bump; fail-closed on invalid inputs.
 *
 * @returns {object} countdown state
 */
function restartCountdown(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("restartCountdown requires state object");
  var now = requireNow(nowMs, "restartCountdown");
  var next = cloneCountdown(state);

  // Always restart from full duration, not remaining time.
  var dur = clampDurationMs(next.durationMs);
  next.status = "running";
  next.remainingMs = dur;
  next.endAtMs = now + dur;
  next.generation += 1;
  next.completedNotified = false;
  return next;
}

/**
 * Advance countdown using wall/monotonic now.
 * @returns {{
 *   state: object,
 *   remainingMs: number,
 *   display: string,
 *   completed: boolean,
 *   justCompleted: boolean
 * }}
 */
function tickCountdown(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("tickCountdown requires state object");
  var now = requireNow(nowMs, "tickCountdown");
  var next = cloneCountdown(state);

  if (next.status !== "running") {
    return {
      state: next,
      remainingMs: next.remainingMs,
      display: formatDuration(next.remainingMs),
      completed: next.status === "completed",
      justCompleted: false,
    };
  }

  var remaining = next.endAtMs !== null ? next.endAtMs - now : next.remainingMs;
  if (remaining <= 0) {
    next.remainingMs = 0;
    next.endAtMs = null;
    next.status = "completed";
    var just = !next.completedNotified;
    next.completedNotified = true;
    return {
      state: next,
      remainingMs: 0,
      display: formatDuration(0),
      completed: true,
      justCompleted: just,
    };
  }

  next.remainingMs = remaining;
  return {
    state: next,
    remainingMs: remaining,
    display: formatDuration(remaining),
    completed: false,
    justCompleted: false,
  };
}

function cloneCountdown(state) {
  return {
    status: state.status,
    durationMs: state.durationMs,
    remainingMs: state.remainingMs,
    endAtMs: state.endAtMs,
    generation: state.generation,
    completedNotified: !!state.completedNotified,
  };
}

function requireNow(nowMs, label) {
  if (!isFiniteNumber(nowMs)) throw new Error(label + " requires finite nowMs");
  return nowMs;
}

/**
 * Suggested UI poll interval while countdown is running.
 * Faster near the end for smoother last seconds; never below tickMsMin.
 */
function countdownPollMs(remainingMs) {
  var r = typeof remainingMs === "number" && Number.isFinite(remainingMs) ? remainingMs : 0;
  if (r <= 5000) return LIMITS.tickMsMin;
  return LIMITS.tickMsDefault;
}

// ---------------------------------------------------------------------------
// Metronome — phase-locked to start time
// ---------------------------------------------------------------------------

/**
 * @returns {{
 *   status: 'stopped'|'running',
 *   bpm: number,
 *   beatsPerMeasure: number,
 *   beatIndex: number,
 *   startedAtMs: number|null,
 *   generation: number,
 *   lastFiredBeat: number
 * }}
 */
function createMetronome(bpm, beatsPerMeasure) {
  return {
    status: "stopped",
    bpm: clampBpm(bpm),
    beatsPerMeasure: clampBeatsPerMeasure(beatsPerMeasure),
    beatIndex: 0,
    startedAtMs: null,
    generation: 0,
    lastFiredBeat: -1,
  };
}

function setMetronomeBpm(state, bpm) {
  if (!isPlainObject(state)) throw new Error("setMetronomeBpm requires state object");
  var next = cloneMetronome(state);
  var newBpm = clampBpm(bpm);
  if (next.status === "running" && next.startedAtMs !== null) {
    // Re-anchor so tempo change does not jump backward or stall.
    var period = msPerBeat(next.bpm);
    var phase = next.beatIndex * period;
    next.bpm = newBpm;
    next.startedAtMs = next.startedAtMs + phase - next.beatIndex * msPerBeat(newBpm);
  } else {
    next.bpm = newBpm;
  }
  return next;
}

function setMetronomeBeatsPerMeasure(state, beats) {
  if (!isPlainObject(state)) throw new Error("setMetronomeBeatsPerMeasure requires state object");
  var next = cloneMetronome(state);
  next.beatsPerMeasure = clampBeatsPerMeasure(beats);
  return next;
}

function startMetronome(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("startMetronome requires state object");
  var now = requireNow(nowMs, "startMetronome");
  var next = cloneMetronome(state);
  if (next.status === "running") {
    return { ok: true, reason: "already-running", state: next, started: false };
  }
  next.status = "running";
  next.startedAtMs = now;
  next.beatIndex = 0;
  next.lastFiredBeat = -1;
  next.generation += 1;
  return { ok: true, reason: null, state: next, started: true };
}

function stopMetronome(state) {
  if (!isPlainObject(state)) throw new Error("stopMetronome requires state object");
  var next = cloneMetronome(state);
  if (next.status !== "running") {
    return { ok: true, reason: "not-running", state: next, stopped: false };
  }
  next.status = "stopped";
  next.startedAtMs = null;
  next.beatIndex = 0;
  next.lastFiredBeat = -1;
  next.generation += 1;
  return { ok: true, reason: null, state: next, stopped: true };
}

/**
 * Absolute time when beat `beatIndex` should fire (beat 0 at start).
 */
function beatDueAt(state, beatIndex) {
  if (!isPlainObject(state) || state.startedAtMs === null) return null;
  var idx = typeof beatIndex === "number" && Number.isFinite(beatIndex) ? Math.floor(beatIndex) : 0;
  if (idx < 0) idx = 0;
  return state.startedAtMs + idx * msPerBeat(state.bpm);
}

/**
 * Measure-local beat number 1..beatsPerMeasure.
 */
function measureBeatNumber(beatIndex, beatsPerMeasure) {
  var bpmMeasure = clampBeatsPerMeasure(beatsPerMeasure);
  var idx = typeof beatIndex === "number" && Number.isFinite(beatIndex) ? Math.floor(beatIndex) : 0;
  if (idx < 0) idx = 0;
  return (idx % bpmMeasure) + 1;
}

function isAccentBeat(beatIndex, beatsPerMeasure) {
  return measureBeatNumber(beatIndex, beatsPerMeasure) === 1;
}

/**
 * Process due beats at `nowMs`. May fire multiple beats if the UI lagged
 * (catch-up), but never more than one measure of backlog in a single call
 * to keep audio/UI sane.
 *
 * @returns {{
 *   state: object,
 *   fired: Array<{ beatIndex: number, measureBeat: number, accent: boolean, dueAtMs: number }>,
 *   nextDueAtMs: number|null
 * }}
 */
function tickMetronome(state, nowMs) {
  if (!isPlainObject(state)) throw new Error("tickMetronome requires state object");
  var now = requireNow(nowMs, "tickMetronome");
  var next = cloneMetronome(state);
  var fired = [];

  if (next.status !== "running" || next.startedAtMs === null) {
    return { state: next, fired: fired, nextDueAtMs: null };
  }

  var period = msPerBeat(next.bpm);
  var maxCatchUp = next.beatsPerMeasure;
  var safety = 0;

  while (safety < maxCatchUp) {
    var due = next.startedAtMs + next.beatIndex * period;
    if (due > now) break;
    var measureBeat = measureBeatNumber(next.beatIndex, next.beatsPerMeasure);
    fired.push({
      beatIndex: next.beatIndex,
      measureBeat: measureBeat,
      accent: measureBeat === 1,
      dueAtMs: due,
    });
    next.lastFiredBeat = next.beatIndex;
    next.beatIndex += 1;
    safety += 1;
  }

  var nextDue = next.startedAtMs + next.beatIndex * period;
  return { state: next, fired: fired, nextDueAtMs: nextDue };
}

/**
 * Delay until next beat, clamped for Mainloop scheduling.
 */
function msUntilNextBeat(state, nowMs) {
  if (!isPlainObject(state) || state.status !== "running" || state.startedAtMs === null) {
    return null;
  }
  var now = requireNow(nowMs, "msUntilNextBeat");
  var due = state.startedAtMs + state.beatIndex * msPerBeat(state.bpm);
  var wait = Math.ceil(due - now);
  if (wait < 1) return 1;
  return wait;
}

/**
 * Decide which sound kind to use for the given beat.
 * @param {{accent: boolean}} beat
 * @param {boolean} uniformTones
 * @returns {'click'|'accent'}
 */
function metronomeSoundKind(beat, uniformTones) {
  var u = !!uniformTones;
  var accent = beat && !!beat.accent;
  if (u) return "click";
  return accent ? "accent" : "click";
}

function cloneMetronome(state) {
  return {
    status: state.status,
    bpm: state.bpm,
    beatsPerMeasure: state.beatsPerMeasure,
    beatIndex: state.beatIndex,
    startedAtMs: state.startedAtMs,
    generation: state.generation,
    lastFiredBeat: state.lastFiredBeat,
  };
}

// ---------------------------------------------------------------------------
// Dice — predefined integer set
// ---------------------------------------------------------------------------

/**
 * Sanitize a raw set (array or comma/range string) into unique sorted ints.
 * Ranges: "1-6" inclusive. Drops non-integers and out-of-range values.
 *
 * @returns {{ ok: boolean, values: number[], reason: string|null }}
 */
function sanitizeDiceSet(raw) {
  var values = [];
  var seen = {};

  function add(n) {
    if (!Number.isFinite(n)) return;
    n = Math.floor(n);
    if (n < LIMITS.diceValueMin || n > LIMITS.diceValueMax) return;
    if (seen[n]) return;
    seen[n] = true;
    values.push(n);
  }

  if (Array.isArray(raw)) {
    for (var i = 0; i < raw.length; i++) {
      add(Number(raw[i]));
      if (values.length >= LIMITS.diceSetMaxSize) break;
    }
  } else {
    var text = asStr(raw).trim();
    if (!text) {
      return { ok: false, values: [], reason: "empty" };
    }
    // Cap hostile input length before parse.
    text = clampStr(text, 500);
    var parts = text.split(/[,;\s]+/);
    for (var p = 0; p < parts.length; p++) {
      var token = parts[p].trim();
      if (!token) continue;
      var range = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(token);
      if (range) {
        var a = Number(range[1]);
        var b = Number(range[2]);
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        a = Math.floor(a);
        b = Math.floor(b);
        var lo = Math.min(a, b);
        var hi = Math.max(a, b);
        // Cap expansion of huge ranges.
        if (hi - lo > LIMITS.diceSetMaxSize) {
          hi = lo + LIMITS.diceSetMaxSize - 1;
        }
        for (var n = lo; n <= hi; n++) {
          add(n);
          if (values.length >= LIMITS.diceSetMaxSize) break;
        }
      } else {
        add(Number(token));
      }
      if (values.length >= LIMITS.diceSetMaxSize) break;
    }
  }

  values.sort(function (x, y) {
    return x - y;
  });

  if (!values.length) return { ok: false, values: [], reason: "empty" };
  return { ok: true, values: values, reason: null };
}

function diceSetToString(values) {
  var s = sanitizeDiceSet(values);
  return s.values.join(", ");
}

/**
 * Pick one face from an already-sanitized non-empty set.
 * @returns {{ ok: boolean, value: number|null, reason: string|null }}
 */
function pickOneFromSet(cleanedValues, randomFn) {
  var r = randomFn();
  if (typeof r !== "number" || !Number.isFinite(r) || r < 0 || r >= 1) {
    return { ok: false, value: null, reason: "bad-random" };
  }
  var idx = Math.floor(r * cleanedValues.length);
  // Belt-and-suspenders for floating-point edge (should not happen if r < 1).
  if (idx >= cleanedValues.length) idx = cleanedValues.length - 1;
  return { ok: true, value: cleanedValues[idx], reason: null };
}

/**
 * Unbiased pick of a single die from sanitized set.
 * @param {number[]} values
 * @param {function(): number} randomFn — must return [0, 1)
 * @returns {{ ok: boolean, value: number|null, reason: string|null }}
 */
function rollDice(values, randomFn) {
  var many = rollDiceMany(values, 1, randomFn);
  return {
    ok: many.ok,
    value: many.ok ? many.values[0] : null,
    reason: many.reason,
  };
}

/**
 * Roll `count` independent dice from the same set (with replacement).
 * Atomic: if any draw fails, the whole roll fails and no values are returned.
 *
 * @param {number[]} values
 * @param {number} count
 * @param {function(): number} randomFn — must return [0, 1) per call
 * @returns {{
 *   ok: boolean,
 *   values: number[],
 *   sum: number,
 *   count: number,
 *   reason: string|null
 * }}
 */
function rollDiceMany(values, count, randomFn) {
  var cleaned = sanitizeDiceSet(values);
  if (!cleaned.ok) {
    return { ok: false, values: [], sum: 0, count: 0, reason: cleaned.reason || "empty" };
  }
  if (typeof randomFn !== "function") {
    throw new Error("rollDice requires randomFn");
  }
  var n = clampDiceCount(count);
  var out = [];
  var sum = 0;
  for (var i = 0; i < n; i++) {
    var one = pickOneFromSet(cleaned.values, randomFn);
    if (!one.ok) {
      return { ok: false, values: [], sum: 0, count: 0, reason: one.reason || "bad-random" };
    }
    out.push(one.value);
    sum += one.value;
  }
  return { ok: true, values: out, sum: sum, count: n, reason: null };
}

/**
 * Display faces: "4" or "4 · 2 · 6".
 */
function formatRollFaces(rolls) {
  if (!Array.isArray(rolls) || !rolls.length) return "";
  return rolls.join(" · ");
}

/**
 * Status / spoken summary: "Rolled 4" or "Rolled 4 · 2 · 6 (sum 12)".
 */
function formatRollSummary(rolls) {
  if (!Array.isArray(rolls) || !rolls.length) return "";
  var faces = formatRollFaces(rolls);
  if (rolls.length === 1) return "Rolled " + faces;
  var sum = 0;
  for (var i = 0; i < rolls.length; i++) sum += rolls[i];
  return "Rolled " + faces + " (sum " + sum + ")";
}

/**
 * Normalize session.lastRolls from legacy scalar lastRoll or array.
 * @returns {number[]|null}
 */
function normalizeLastRolls(session) {
  if (!isPlainObject(session)) return null;
  if (Array.isArray(session.lastRolls) && session.lastRolls.length) {
    var out = [];
    for (var i = 0; i < session.lastRolls.length; i++) {
      var n = Number(session.lastRolls[i]);
      if (!Number.isFinite(n)) return null;
      out.push(Math.floor(n));
    }
    return out.length ? out : null;
  }
  // Legacy single-value field (tests / older callers).
  if (session.lastRoll !== null && session.lastRoll !== undefined) {
    var one = Number(session.lastRoll);
    if (!Number.isFinite(one)) return null;
    return [Math.floor(one)];
  }
  return null;
}

function defaultDiceSet() {
  return DEFAULT_DICE_SET.slice();
}

// ---------------------------------------------------------------------------
// Combined session helpers (countdown ∥ metronome)
// ---------------------------------------------------------------------------

/**
 * Create a full practice session state.
 */
function createSession(opts) {
  opts = isPlainObject(opts) ? opts : {};
  var dice = sanitizeDiceSet(opts.diceSet != null ? opts.diceSet : DEFAULT_DICE_SET);
  return {
    version: DATA_VERSION,
    countdown: createCountdown(opts.durationMs != null ? opts.durationMs : LIMITS.durationMsDefault),
    metronome: createMetronome(
      opts.bpm != null ? opts.bpm : LIMITS.bpmDefault,
      opts.beatsPerMeasure != null ? opts.beatsPerMeasure : LIMITS.beatsPerMeasureDefault
    ),
    diceSet: dice.ok ? dice.values : defaultDiceSet(),
    diceCount: clampDiceCount(opts.diceCount != null ? opts.diceCount : LIMITS.diceCountDefault),
    lastRolls: null,
    /** @deprecated use lastRolls — kept null; normalizeLastRolls reads either */
    lastRoll: null,
    soundEnabled: opts.soundEnabled !== false,
  };
}

/**
 * Snapshot whether both engines may run concurrently (always true by design;
 * exposed so UI/tests assert the invariant).
 */
function canRunConcurrently() {
  return true;
}

/**
 * Advance both engines at the same instant. Independent: one completing
 * never stops the other.
 */
function tickSession(session, nowMs) {
  if (!isPlainObject(session)) throw new Error("tickSession requires session object");
  var now = requireNow(nowMs, "tickSession");
  var cdTick = tickCountdown(session.countdown, now);
  var metroTick = tickMetronome(session.metronome, now);
  session.countdown = cdTick.state;
  session.metronome = metroTick.state;
  return {
    session: session,
    countdown: cdTick,
    metronome: metroTick,
    bothActive: session.countdown.status === "running" && session.metronome.status === "running",
  };
}

/**
 * Command dispatcher for the desklet. Fail-closed on unknown commands.
 *
 * @param {object} session
 * @param {{ type: string, payload?: object }} command
 * @param {number} nowMs
 * @param {function(): number} [randomFn]
 */
function dispatch(session, command, nowMs, randomFn) {
  if (!isPlainObject(session)) throw new Error("dispatch requires session object");
  var cmd = isPlainObject(command) ? command : {};
  var type = asStr(cmd.type).trim();
  var payload = isPlainObject(cmd.payload) ? cmd.payload : {};
  var result = { ok: false, reason: "unknown-command", session: session };

  if (type === "tick") {
    var t = tickSession(session, nowMs);
    return { ok: true, reason: null, session: t.session, countdown: t.countdown, metronome: t.metronome };
  }

  if (type === "start-timer") {
    var started = startCountdown(session.countdown, nowMs);
    session.countdown = started.state;
    return { ok: started.ok, reason: started.reason, session: session, started: started.started };
  }
  if (type === "pause-timer") {
    var paused = pauseCountdown(session.countdown, nowMs);
    session.countdown = paused.state;
    return { ok: paused.ok, reason: paused.reason, session: session, paused: paused.paused };
  }
  if (type === "reset-timer") {
    session.countdown = resetCountdown(session.countdown);
    return { ok: true, reason: null, session: session };
  }
  if (type === "set-duration") {
    var setDur = setCountdownDuration(session.countdown, payload.durationMs);
    session.countdown = setDur.state;
    return { ok: setDur.ok, reason: setDur.reason, session: session };
  }
  if (type === "start-beat") {
    var beatOn = startMetronome(session.metronome, nowMs);
    session.metronome = beatOn.state;
    return { ok: beatOn.ok, reason: beatOn.reason, session: session, started: beatOn.started };
  }
  if (type === "stop-beat") {
    var beatOff = stopMetronome(session.metronome);
    session.metronome = beatOff.state;
    return { ok: beatOff.ok, reason: beatOff.reason, session: session, stopped: beatOff.stopped };
  }
  if (type === "set-bpm") {
    session.metronome = setMetronomeBpm(session.metronome, payload.bpm);
    return { ok: true, reason: null, session: session };
  }
  if (type === "set-beats") {
    session.metronome = setMetronomeBeatsPerMeasure(session.metronome, payload.beatsPerMeasure);
    return { ok: true, reason: null, session: session };
  }
  if (type === "roll") {
    var count =
      payload.count != null ? clampDiceCount(payload.count) : clampDiceCount(session.diceCount);
    var rolled = rollDiceMany(session.diceSet, count, randomFn);
    if (rolled.ok) {
      session.lastRolls = rolled.values.slice();
      session.lastRoll = rolled.values.length === 1 ? rolled.values[0] : null;
      session.diceCount = rolled.count;
    }
    return {
      ok: rolled.ok,
      reason: rolled.reason,
      session: session,
      values: rolled.values,
      value: rolled.ok && rolled.values.length === 1 ? rolled.values[0] : null,
      sum: rolled.sum,
      count: rolled.count,
    };
  }
  if (type === "set-dice-count") {
    session.diceCount = clampDiceCount(payload.count);
    return { ok: true, reason: null, session: session, count: session.diceCount };
  }
  if (type === "set-dice") {
    var dice = sanitizeDiceSet(payload.diceSet);
    if (!dice.ok) return { ok: false, reason: dice.reason, session: session };
    session.diceSet = dice.values;
    return { ok: true, reason: null, session: session };
  }

  return result;
}

/**
 * Human status line for the combined desklet (icon meaning carried by text).
 */
function sessionStatusLine(session) {
  if (!isPlainObject(session)) return "Ready.";
  var parts = [];
  var cd = session.countdown;
  var metro = session.metronome;

  if (cd) {
    if (cd.status === "running") parts.push("Timer " + formatDuration(cd.remainingMs));
    else if (cd.status === "paused") parts.push("Timer paused " + formatDuration(cd.remainingMs));
    else if (cd.status === "completed") parts.push("Timer done");
  }
  if (metro && metro.status === "running") {
    parts.push("Beat " + clampBpm(metro.bpm) + " BPM");
  }
  var rolls = normalizeLastRolls(session);
  if (rolls) {
    parts.push(formatRollSummary(rolls));
  }
  if (!parts.length) return "Ready. Set a time, start the beat, or roll.";
  return parts.join(" · ");
}

/**
 * Validate settings blob from Cinnamon schema (fail closed / clamp).
 */
function sanitizeSettings(raw) {
  var o = isPlainObject(raw) ? raw : {};
  var dice = sanitizeDiceSet(o.dice_set != null ? o.dice_set : DEFAULT_DICE_SET);
  return {
    panel_width: clampPanelWidth(o.panel_width),
    default_duration_ms: clampDurationMs(o.default_duration_ms),
    default_bpm: clampBpm(o.default_bpm),
    beats_per_measure: clampBeatsPerMeasure(o.beats_per_measure),
    dice_set: dice.ok ? dice.values : defaultDiceSet(),
    dice_set_text: dice.ok ? diceSetToString(dice.values) : diceSetToString(DEFAULT_DICE_SET),
    dice_count: clampDiceCount(o.dice_count != null ? o.dice_count : LIMITS.diceCountDefault),
    sound_enabled: o.sound_enabled !== false,
    flash_beat: o.flash_beat !== false,
  };
}

function presetDurationLabel(ms) {
  var clamped = clampDurationMs(ms);
  if (clamped === 60 * 1000) return "1 min";
  if (clamped === 5 * 60 * 1000) return "5 min";
  if (clamped === 10 * 60 * 1000) return "10 min";
  if (clamped === 25 * 60 * 1000) return "25 min";
  return formatDuration(clamped);
}

function isPresetDuration(ms) {
  var clamped = clampDurationMs(ms);
  for (var i = 0; i < PRESET_DURATIONS_MS.length; i++) {
    if (PRESET_DURATIONS_MS[i] === clamped) return true;
  }
  return false;
}

var PdCore = {
  DATA_VERSION: DATA_VERSION,
  LIMITS: LIMITS,
  PANEL: PANEL,
  DEFAULT_DICE_SET: DEFAULT_DICE_SET,
  PRESET_DURATIONS_MS: PRESET_DURATIONS_MS,
  PRESET_BPMS: PRESET_BPMS,
  PRESET_DICE_COUNTS: PRESET_DICE_COUNTS,
  asStr: asStr,
  clampStr: clampStr,
  isPlainObject: isPlainObject,
  clampInt: clampInt,
  clampPanelWidth: clampPanelWidth,
  clampBpm: clampBpm,
  clampBeatsPerMeasure: clampBeatsPerMeasure,
  clampDurationMs: clampDurationMs,
  clampTickMs: clampTickMs,
  clampDiceCount: clampDiceCount,
  msPerBeat: msPerBeat,
  formatDuration: formatDuration,
  durationFromParts: durationFromParts,
  partsFromDurationMs: partsFromDurationMs,
  adjustDurationMs: adjustDurationMs,
  adjustBpm: adjustBpm,
  createCountdown: createCountdown,
  setCountdownDuration: setCountdownDuration,
  startCountdown: startCountdown,
  pauseCountdown: pauseCountdown,
  resetCountdown: resetCountdown,
  restartCountdown: restartCountdown,
  tickCountdown: tickCountdown,
  countdownPollMs: countdownPollMs,
  createMetronome: createMetronome,
  setMetronomeBpm: setMetronomeBpm,
  setMetronomeBeatsPerMeasure: setMetronomeBeatsPerMeasure,
  startMetronome: startMetronome,
  stopMetronome: stopMetronome,
  beatDueAt: beatDueAt,
  measureBeatNumber: measureBeatNumber,
  isAccentBeat: isAccentBeat,
  tickMetronome: tickMetronome,
  msUntilNextBeat: msUntilNextBeat,
  metronomeSoundKind: metronomeSoundKind,
  sanitizeDiceSet: sanitizeDiceSet,
  diceSetToString: diceSetToString,
  rollDice: rollDice,
  rollDiceMany: rollDiceMany,
  formatRollFaces: formatRollFaces,
  formatRollSummary: formatRollSummary,
  normalizeLastRolls: normalizeLastRolls,
  defaultDiceSet: defaultDiceSet,
  createSession: createSession,
  canRunConcurrently: canRunConcurrently,
  tickSession: tickSession,
  dispatch: dispatch,
  sessionStatusLine: sessionStatusLine,
  sanitizeSettings: sanitizeSettings,
  presetDurationLabel: presetDurationLabel,
  isPresetDuration: isPresetDuration,
};

/* Stryker disable all: Node/CJS export shim — not domain logic */
if (typeof module !== "undefined" && module.exports) {
  module.exports = PdCore;
}
/* Stryker restore all */
