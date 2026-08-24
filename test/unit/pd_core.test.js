"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "pulse-desk@alex", "pd_core.js"));

describe("clamps & formatters", () => {
  it("clamps BPM to [30, 300] with sensible fallback", () => {
    assert.equal(Core.clampBpm(100), 100);
    assert.equal(Core.clampBpm(29), 30);
    assert.equal(Core.clampBpm(301), 300);
    assert.equal(Core.clampBpm("80"), 80);
    assert.equal(Core.clampBpm(NaN), Core.LIMITS.bpmDefault);
    assert.equal(Core.clampBpm(null), Core.LIMITS.bpmDefault);
    assert.equal(Core.clampBpm(undefined), Core.LIMITS.bpmDefault);
    assert.equal(Core.clampBpm(""), Core.LIMITS.bpmDefault);
    assert.equal(Core.clampBpm(60.9), 60);
    assert.equal(Core.clampBpm(0), 30);
  });

  it("clamps duration and rejects sub-second / over-day", () => {
    assert.equal(Core.clampDurationMs(500), Core.LIMITS.durationMsMin);
    assert.equal(Core.clampDurationMs(5 * 60 * 1000), 5 * 60 * 1000);
    assert.equal(Core.clampDurationMs(Core.LIMITS.durationMsMax + 1), Core.LIMITS.durationMsMax);
    assert.equal(Core.clampDurationMs("nope"), Core.LIMITS.durationMsDefault);
  });

  it("msPerBeat never divides by zero and matches 60000/bpm", () => {
    assert.equal(Core.msPerBeat(60), 1000);
    assert.equal(Core.msPerBeat(120), 500);
    assert.equal(Core.msPerBeat(0), Core.msPerBeat(Core.LIMITS.bpmMin));
    assert.ok(Core.msPerBeat(300) > 0);
  });

  it("formatDuration pads MM:SS and switches to H:MM:SS", () => {
    assert.equal(Core.formatDuration(0), "00:00");
    assert.equal(Core.formatDuration(1000), "00:01");
    assert.equal(Core.formatDuration(5 * 60 * 1000), "05:00");
    assert.equal(Core.formatDuration(61 * 60 * 1000), "1:01:00");
    assert.equal(Core.formatDuration(-50), "00:00");
    assert.equal(Core.formatDuration(NaN), "00:00");
  });

  it("durationFromParts / partsFromDurationMs round-trip under clamp", () => {
    assert.equal(Core.durationFromParts(5, 0), 5 * 60 * 1000);
    assert.equal(Core.durationFromParts(0, 0), Core.LIMITS.durationMsMin);
    assert.equal(Core.durationFromParts(-1, 90), Core.durationFromParts(0, 90));
    const parts = Core.partsFromDurationMs(125000);
    assert.equal(parts.minutes, 2);
    assert.equal(parts.seconds, 5);
  });

  it("adjustDurationMs and adjustBpm clamp after delta", () => {
    assert.equal(Core.adjustDurationMs(60 * 1000, -60 * 1000), Core.LIMITS.durationMsMin);
    assert.equal(Core.adjustBpm(30, -5), 30);
    assert.equal(Core.adjustBpm(300, 5), 300);
    assert.equal(Core.adjustBpm(100, 1), 101);
  });

  it("clampPanelWidth / clampBeatsPerMeasure / clampTickMs", () => {
    assert.equal(Core.clampPanelWidth(100), Core.LIMITS.panelMinWidth);
    assert.equal(Core.clampPanelWidth(9999), Core.LIMITS.panelMaxWidth);
    assert.equal(Core.clampBeatsPerMeasure(0), 1);
    assert.equal(Core.clampBeatsPerMeasure(99), 12);
    assert.equal(Core.clampTickMs(1), Core.LIMITS.tickMsMin);
    assert.equal(Core.clampTickMs(999), Core.LIMITS.tickMsMax);
  });

  it("asStr / clampStr / isPlainObject", () => {
    assert.equal(Core.asStr(null), "");
    assert.equal(Core.asStr(12), "12");
    assert.equal(Core.clampStr("abcdef", 3), "abc");
    assert.equal(Core.isPlainObject({}), true);
    assert.equal(Core.isPlainObject([]), false);
    assert.equal(Core.isPlainObject(null), false);
  });
});

describe("countdown (deadline-based)", () => {
  it("starts, ticks by wall clock, and completes once", () => {
    let cd = Core.createCountdown(5000);
    assert.equal(cd.status, "idle");
    assert.equal(cd.remainingMs, 5000);

    const started = Core.startCountdown(cd, 1000);
    assert.equal(started.started, true);
    cd = started.state;
    assert.equal(cd.status, "running");
    assert.equal(cd.endAtMs, 6000);
    assert.equal(cd.generation, 1);

    let tick = Core.tickCountdown(cd, 3000);
    cd = tick.state;
    assert.equal(tick.remainingMs, 3000);
    assert.equal(tick.display, "00:03");
    assert.equal(tick.justCompleted, false);

    tick = Core.tickCountdown(cd, 6000);
    cd = tick.state;
    assert.equal(cd.status, "completed");
    assert.equal(tick.remainingMs, 0);
    assert.equal(tick.justCompleted, true);

    tick = Core.tickCountdown(cd, 7000);
    assert.equal(tick.justCompleted, false);
    assert.equal(tick.completed, true);
  });

  it("pause freezes remaining; second start resumes", () => {
    let cd = Core.createCountdown(10000);
    cd = Core.startCountdown(cd, 0).state;
    cd = Core.pauseCountdown(cd, 4000).state;
    assert.equal(cd.status, "paused");
    assert.equal(cd.remainingMs, 6000);
    assert.equal(cd.endAtMs, null);

    cd = Core.startCountdown(cd, 10000).state;
    assert.equal(cd.endAtMs, 16000);
    const tick = Core.tickCountdown(cd, 13000);
    assert.equal(tick.remainingMs, 3000);
  });

  it("pause after deadline marks completed without negative remaining", () => {
    let cd = Core.createCountdown(2000);
    cd = Core.startCountdown(cd, 0).state;
    const paused = Core.pauseCountdown(cd, 5000);
    assert.equal(paused.state.status, "completed");
    assert.equal(paused.state.remainingMs, 0);
    assert.equal(paused.paused, false);
  });

  it("reset restores duration and bumps generation", () => {
    let cd = Core.createCountdown(8000);
    cd = Core.startCountdown(cd, 0).state;
    const gen = cd.generation;
    cd = Core.resetCountdown(cd);
    assert.equal(cd.status, "idle");
    assert.equal(cd.remainingMs, 8000);
    assert.equal(cd.generation, gen + 1);
  });

  it("refuses duration change while running", () => {
    let cd = Core.createCountdown(5000);
    cd = Core.startCountdown(cd, 0).state;
    const set = Core.setCountdownDuration(cd, 10000);
    assert.equal(set.ok, false);
    assert.equal(set.reason, "running");
    assert.equal(set.state.durationMs, 5000);
  });

  it("setCountdownDuration works when idle/paused and clears completed", () => {
    let cd = Core.createCountdown(5000);
    let set = Core.setCountdownDuration(cd, 120000);
    assert.equal(set.ok, true);
    assert.equal(set.state.durationMs, 120000);

    cd = Core.startCountdown(set.state, 0).state;
    cd = Core.pauseCountdown(cd, 1000).state;
    set = Core.setCountdownDuration(cd, 60000);
    assert.equal(set.ok, true);
    assert.equal(set.state.status, "idle");
    assert.equal(set.state.remainingMs, 60000);
  });

  it("idempotent start while already running", () => {
    let cd = Core.createCountdown(5000);
    cd = Core.startCountdown(cd, 0).state;
    const again = Core.startCountdown(cd, 10);
    assert.equal(again.started, false);
    assert.equal(again.reason, "already-running");
  });

  it("restart from completed restores full duration", () => {
    let cd = Core.createCountdown(2000);
    cd = Core.startCountdown(cd, 0).state;
    cd = Core.tickCountdown(cd, 2000).state;
    assert.equal(cd.status, "completed");
    cd = Core.startCountdown(cd, 5000).state;
    assert.equal(cd.status, "running");
    assert.equal(cd.remainingMs, 2000);
    assert.equal(cd.endAtMs, 7000);
  });

  it("start with corrupt zero remaining/duration falls back to minimum", () => {
    let cd = Core.createCountdown(5000);
    cd.remainingMs = 0;
    cd.durationMs = 0;
    cd.status = "idle";
    cd = Core.startCountdown(cd, 100).state;
    assert.equal(cd.status, "running");
    assert.equal(cd.remainingMs, Core.LIMITS.durationMsMin);
    assert.equal(cd.durationMs, Core.LIMITS.durationMsMin);
    assert.equal(cd.endAtMs, 100 + Core.LIMITS.durationMsMin);
  });

  it("pause when not running is idempotent; tick when idle leaves state", () => {
    let cd = Core.createCountdown(5000);
    const paused = Core.pauseCountdown(cd, 0);
    assert.equal(paused.paused, false);
    assert.equal(paused.reason, "not-running");
    const tick = Core.tickCountdown(cd, 999);
    assert.equal(tick.state.status, "idle");
    assert.equal(tick.justCompleted, false);
  });

  it("tick with null endAtMs while marked running uses remainingMs", () => {
    let cd = Core.createCountdown(4000);
    cd = Core.startCountdown(cd, 0).state;
    cd.endAtMs = null;
    const tick = Core.tickCountdown(cd, 1000);
    assert.equal(tick.remainingMs, 4000);
    assert.equal(tick.completed, false);
  });

  it("requires finite nowMs and state object", () => {
    assert.throws(() => Core.startCountdown({}, NaN), /nowMs/);
    assert.throws(() => Core.tickCountdown(null, 0), /state/);
    assert.throws(() => Core.setCountdownDuration(null, 1000), /state/);
    assert.throws(() => Core.pauseCountdown(null, 0), /state/);
    assert.throws(() => Core.resetCountdown(null), /state/);
  });

  it("countdownPollMs speeds up in the last 5 seconds", () => {
    assert.equal(Core.countdownPollMs(6000), Core.LIMITS.tickMsDefault);
    assert.equal(Core.countdownPollMs(5000), Core.LIMITS.tickMsMin);
    assert.equal(Core.countdownPollMs(100), Core.LIMITS.tickMsMin);
    assert.equal(Core.countdownPollMs(NaN), Core.LIMITS.tickMsMin);
  });

  it("restartCountdown starts from full duration (single generation bump)", () => {
    let cd = Core.createCountdown(5000);
    cd = Core.startCountdown(cd, 0).state;
    cd.remainingMs = 1234; // simulate partial progress
    const gen = cd.generation;

    cd = Core.restartCountdown(cd, 1000);
    assert.equal(cd.status, "running");
    assert.equal(cd.remainingMs, 5000);
    assert.equal(cd.endAtMs, 1000 + 5000);
    assert.equal(cd.generation, gen + 1);
  });

  it("restartCountdown fails closed on invalid inputs", () => {
    assert.throws(() => Core.restartCountdown(null, 0), /state object/);
    assert.throws(() => Core.restartCountdown(Core.createCountdown(1000), NaN), /nowMs/);
  });
});

describe("metronome (phase-locked)", () => {
  it("fires beat 0 at start and accents beat 1 of each measure", () => {
    let m = Core.createMetronome(60, 4);
    m = Core.startMetronome(m, 0).state;
    assert.equal(m.status, "running");

    let tick = Core.tickMetronome(m, 0);
    m = tick.state;
    assert.equal(tick.fired.length, 1);
    assert.equal(tick.fired[0].beatIndex, 0);
    assert.equal(tick.fired[0].measureBeat, 1);
    assert.equal(tick.fired[0].accent, true);
    assert.equal(tick.nextDueAtMs, 1000);

    tick = Core.tickMetronome(m, 1000);
    m = tick.state;
    assert.equal(tick.fired[0].measureBeat, 2);
    assert.equal(tick.fired[0].accent, false);
  });

  it("catch-up fires at most one measure of backlog", () => {
    let m = Core.createMetronome(60, 4);
    m = Core.startMetronome(m, 0).state;
    const tick = Core.tickMetronome(m, 10000);
    assert.equal(tick.fired.length, 4);
    assert.equal(tick.state.beatIndex, 4);
  });

  it("stop clears running state; second stop is idempotent", () => {
    let m = Core.createMetronome(100, 4);
    m = Core.startMetronome(m, 0).state;
    let stop = Core.stopMetronome(m);
    assert.equal(stop.stopped, true);
    assert.equal(stop.state.status, "stopped");
    stop = Core.stopMetronome(stop.state);
    assert.equal(stop.stopped, false);
  });

  it("BPM change while running re-anchors without stalling", () => {
    let m = Core.createMetronome(60, 4);
    m = Core.startMetronome(m, 0).state;
    m = Core.tickMetronome(m, 0).state; // fire beat 0 → index 1
    m = Core.setMetronomeBpm(m, 120);
    assert.equal(m.bpm, 120);
    const due = Core.beatDueAt(m, m.beatIndex);
    assert.ok(due !== null);
    // Next beat should still be in the near future relative to current phase.
    assert.ok(due >= 0);
  });

  it("measureBeatNumber and isAccentBeat", () => {
    assert.equal(Core.measureBeatNumber(0, 4), 1);
    assert.equal(Core.measureBeatNumber(3, 4), 4);
    assert.equal(Core.measureBeatNumber(4, 4), 1);
    assert.equal(Core.isAccentBeat(0, 4), true);
    assert.equal(Core.isAccentBeat(1, 4), false);
  });

  it("msUntilNextBeat returns null when stopped and ≥1 when due", () => {
    let m = Core.createMetronome(60, 4);
    assert.equal(Core.msUntilNextBeat(m, 0), null);
    m = Core.startMetronome(m, 0).state;
    assert.equal(Core.msUntilNextBeat(m, 0), 1);
    m = Core.tickMetronome(m, 0).state;
    assert.equal(Core.msUntilNextBeat(m, 0), 1000);
  });

  it("setMetronomeBeatsPerMeasure clamps", () => {
    let m = Core.createMetronome(100, 4);
    m = Core.setMetronomeBeatsPerMeasure(m, 99);
    assert.equal(m.beatsPerMeasure, 12);
  });

  it("idempotent start while running", () => {
    let m = Core.createMetronome(100, 4);
    m = Core.startMetronome(m, 10).state;
    const again = Core.startMetronome(m, 10);
    assert.equal(again.started, false);
  });

  it("tick when stopped returns empty; beatDueAt handles edges", () => {
    let m = Core.createMetronome(60, 4);
    const idle = Core.tickMetronome(m, 0);
    assert.equal(idle.fired.length, 0);
    assert.equal(idle.nextDueAtMs, null);
    assert.equal(Core.beatDueAt(m, 0), null);
    m = Core.startMetronome(m, 100).state;
    assert.equal(Core.beatDueAt(m, -5), 100);
    assert.equal(Core.measureBeatNumber(-3, 4), 1);
    assert.throws(() => Core.tickMetronome(null, 0), /state/);
    assert.throws(() => Core.startMetronome(null, 0), /state/);
    assert.throws(() => Core.stopMetronome(null), /state/);
    assert.throws(() => Core.setMetronomeBpm(null, 100), /state/);
    assert.throws(() => Core.setMetronomeBeatsPerMeasure(null, 4), /state/);
  });

  it("setMetronomeBpm while stopped only updates bpm", () => {
    let m = Core.createMetronome(100, 4);
    m = Core.setMetronomeBpm(m, 90);
    assert.equal(m.bpm, 90);
    assert.equal(m.status, "stopped");
  });

  it("metronomeSoundKind obeys uniformTones setting", () => {
    const beatAccent = { accent: true };
    const beatNormal = { accent: false };
    assert.equal(Core.metronomeSoundKind(beatAccent, false), "accent");
    assert.equal(Core.metronomeSoundKind(beatNormal, false), "click");
    assert.equal(Core.metronomeSoundKind(beatAccent, true), "click");
    assert.equal(Core.metronomeSoundKind(beatNormal, true), "click");
  });
});

describe("dice set & roll", () => {
  it("parses lists and inclusive ranges; drops junk", () => {
    const s = Core.sanitizeDiceSet("1, 2, 3-5, 9");
    assert.equal(s.ok, true);
    assert.deepEqual(s.values, [1, 2, 3, 4, 5, 9]);
    const inverted = Core.sanitizeDiceSet("5-1");
    assert.deepEqual(inverted.values, [1, 2, 3, 4, 5]);
    const semis = Core.sanitizeDiceSet("7;8 9");
    assert.deepEqual(semis.values, [7, 8, 9]);
  });

  it("accepts arrays, dedupes, sorts, and caps size", () => {
    const s = Core.sanitizeDiceSet([3, 1, 2, 2, 1]);
    assert.deepEqual(s.values, [1, 2, 3]);
    const big = Core.sanitizeDiceSet(Array.from({ length: 100 }, (_, i) => i + 1));
    assert.equal(big.values.length, Core.LIMITS.diceSetMaxSize);
  });

  it("rejects empty / non-numeric hostile input", () => {
    assert.equal(Core.sanitizeDiceSet("").ok, false);
    assert.equal(Core.sanitizeDiceSet("abc, xyz").ok, false);
    assert.equal(Core.sanitizeDiceSet([-5, 0]).ok, false);
  });

  it("caps huge range expansion", () => {
    const s = Core.sanitizeDiceSet("1-10000");
    assert.equal(s.ok, true);
    assert.equal(s.values.length, Core.LIMITS.diceSetMaxSize);
    assert.equal(s.values[0], 1);
  });

  it("rollDice is unbiased for endpoints and rejects bad random", () => {
    const set = [10, 20, 30];
    assert.equal(Core.rollDice(set, () => 0).value, 10);
    assert.equal(Core.rollDice(set, () => 0.999).value, 30);
    assert.equal(Core.rollDice(set, () => 1).ok, false);
    assert.equal(Core.rollDice(set, () => -0.1).ok, false);
    assert.equal(Core.rollDice([], () => 0.5).ok, false);
    assert.throws(() => Core.rollDice(set, null), /randomFn/);
  });

  it("rollDiceMany rolls N faces atomically with sum", () => {
    const set = [1, 2, 3, 4, 5, 6];
    const seq = [0, 0.5, 0.999];
    let i = 0;
    const rng = () => seq[i++];
    const r = Core.rollDiceMany(set, 3, rng);
    assert.equal(r.ok, true);
    assert.deepEqual(r.values, [1, 4, 6]);
    assert.equal(r.sum, 11);
    assert.equal(r.count, 3);
  });

  it("rollDiceMany clamps count and fails closed on mid-batch bad random", () => {
    assert.equal(Core.rollDiceMany([1, 2], 0, () => 0).count, 1);
    assert.equal(Core.rollDiceMany([1, 2], 99, () => 0).count, Core.LIMITS.diceCountMax);

    let calls = 0;
    const badSecond = () => {
      calls += 1;
      return calls === 1 ? 0.1 : 1.5;
    };
    const prior = { ok: true };
    const r = Core.rollDiceMany([1, 2, 3], 3, badSecond);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "bad-random");
    assert.deepEqual(r.values, []);
    assert.equal(r.sum, 0);
    assert.equal(prior.ok, true);
  });

  it("clampDiceCount / formatRollFaces / formatRollSummary / normalizeLastRolls", () => {
    assert.equal(Core.clampDiceCount(0), 1);
    assert.equal(Core.clampDiceCount(9), 8);
    assert.equal(Core.clampDiceCount(null), 1);
    assert.equal(Core.formatRollFaces([4]), "4");
    assert.equal(Core.formatRollFaces([4, 2, 6]), "4 · 2 · 6");
    assert.equal(Core.formatRollFaces([]), "");
    assert.equal(Core.formatRollSummary([4]), "Rolled 4");
    assert.equal(Core.formatRollSummary([4, 2, 6]), "Rolled 4 · 2 · 6 (sum 12)");
    assert.deepEqual(Core.normalizeLastRolls({ lastRolls: [1, 2] }), [1, 2]);
    assert.deepEqual(Core.normalizeLastRolls({ lastRoll: 7 }), [7]);
    assert.equal(Core.normalizeLastRolls({}), null);
    assert.equal(Core.normalizeLastRolls(null), null);
    assert.deepEqual(Core.PRESET_DICE_COUNTS, [1, 2, 3, 4, 5, 6]);
  });

  it("diceSetToString and defaultDiceSet", () => {
    assert.equal(Core.diceSetToString([3, 1, 2]), "1, 2, 3");
    assert.deepEqual(Core.defaultDiceSet(), [1, 2, 3, 4, 5, 6]);
    Core.defaultDiceSet().push(99);
    assert.deepEqual(Core.defaultDiceSet(), [1, 2, 3, 4, 5, 6]);
  });
});

describe("settings & status", () => {
  it("sanitizeSettings clamps and falls back dice", () => {
    const s = Core.sanitizeSettings({
      panel_width: 10,
      default_duration_ms: 1,
      default_bpm: 999,
      beats_per_measure: 0,
      dice_set: "nope",
      dice_count: 99,
      sound_enabled: false,
      flash_beat: false,
    });
    assert.equal(s.panel_width, Core.LIMITS.panelMinWidth);
    assert.equal(s.default_duration_ms, Core.LIMITS.durationMsMin);
    assert.equal(s.default_bpm, Core.LIMITS.bpmMax);
    assert.equal(s.beats_per_measure, 1);
    assert.deepEqual(s.dice_set, Core.DEFAULT_DICE_SET);
    assert.equal(s.dice_count, Core.LIMITS.diceCountMax);
    assert.equal(s.sound_enabled, false);
    assert.equal(s.flash_beat, false);
  });

  it("sanitizeSettings defaults when raw is garbage", () => {
    const s = Core.sanitizeSettings(null);
    assert.equal(s.panel_width, Core.LIMITS.panelDefaultWidth);
    assert.equal(s.sound_enabled, true);
  });

  it("sessionStatusLine reflects combined state", () => {
    const session = Core.createSession({ durationMs: 60000, bpm: 120 });
    assert.match(Core.sessionStatusLine(session), /Ready/);
    session.countdown = Core.startCountdown(session.countdown, 0).state;
    session.metronome = Core.startMetronome(session.metronome, 0).state;
    session.lastRoll = 4;
    const line = Core.sessionStatusLine(session);
    assert.match(line, /Timer/);
    assert.match(line, /120 BPM/);
    assert.match(line, /Rolled 4/);
    assert.equal(Core.sessionStatusLine(null), "Ready.");

    session.lastRoll = null;
    session.lastRolls = [2, 5, 5];
    assert.match(Core.sessionStatusLine(session), /sum 12/);

    session.countdown = Core.pauseCountdown(session.countdown, 1000).state;
    assert.match(Core.sessionStatusLine(session), /paused/i);

    session.countdown = Core.startCountdown(session.countdown, 2000).state;
    session.countdown = Core.tickCountdown(session.countdown, 2000 + session.countdown.remainingMs).state;
    assert.match(Core.sessionStatusLine(session), /done/i);
  });

  it("presetDurationLabel / isPresetDuration", () => {
    assert.equal(Core.presetDurationLabel(60 * 1000), "1 min");
    assert.equal(Core.presetDurationLabel(5 * 60 * 1000), "5 min");
    assert.equal(Core.presetDurationLabel(10 * 60 * 1000), "10 min");
    assert.equal(Core.presetDurationLabel(25 * 60 * 1000), "25 min");
    assert.equal(Core.presetDurationLabel(90 * 1000), "01:30");
    assert.equal(Core.isPresetDuration(5 * 60 * 1000), true);
    assert.equal(Core.isPresetDuration(90 * 1000), false);
  });

  it("createSession falls back dice and canRunConcurrently invariant", () => {
    const session = Core.createSession({ diceSet: "nope", soundEnabled: false });
    assert.deepEqual(session.diceSet, Core.DEFAULT_DICE_SET);
    assert.equal(session.soundEnabled, false);
    assert.equal(Core.canRunConcurrently(), true);
  });

  it("tickSession requires a session object", () => {
    assert.throws(() => Core.tickSession(null, 0), /session/);
  });
});

describe("dispatch", () => {
  it("rejects unknown commands fail-closed", () => {
    const session = Core.createSession({});
    const r = Core.dispatch(session, { type: "explode" }, 0);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unknown-command");
    const r2 = Core.dispatch(session, null, 0);
    assert.equal(r2.ok, false);
  });

  it("requires session object", () => {
    assert.throws(() => Core.dispatch(null, { type: "tick" }, 0), /session/);
  });

  it("roll without randomFn fails closed via rollDice", () => {
    const session = Core.createSession({});
    assert.throws(() => Core.dispatch(session, { type: "roll" }, 0), /randomFn/);
  });
});
