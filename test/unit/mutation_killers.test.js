"use strict";

/**
 * Strict assertions aimed at killing equivalent-looking but observable mutants.
 * Prefer exact values / exact error messages over loose matches.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "pulse-desk@alex", "pd_core.js"));

describe("mutation killers: constants & exports", () => {
  it("pins LIMITS arithmetic defaults", () => {
    assert.equal(Core.LIMITS.durationMsDefault, 300000);
    assert.equal(Core.LIMITS.durationMsMin, 1000);
    assert.equal(Core.LIMITS.durationMsMax, 86400000);
    assert.equal(Core.LIMITS.bpmDefault, 100);
    assert.equal(Core.DATA_VERSION, 1);
  });

  it("pins PANEL and preset tables", () => {
    assert.equal(Core.PANEL.minWidth, 280);
    assert.equal(Core.PANEL.maxWidth, 520);
    assert.equal(Core.PANEL.defaultWidth, 360);
    assert.deepEqual(Core.PRESET_DURATIONS_MS, [60000, 300000, 600000, 1500000]);
    assert.deepEqual(Core.PRESET_BPMS, [60, 80, 100, 120, 140, 160, 180, 200]);
    assert.deepEqual(Core.DEFAULT_DICE_SET, [1, 2, 3, 4, 5, 6]);
  });
});

describe("mutation killers: asStr / clampStr / isPlainObject", () => {
  it("asStr preserves strings and blanks nullish only", () => {
    assert.equal(Core.asStr("keep"), "keep");
    assert.equal(Core.asStr(undefined), "");
    assert.equal(Core.asStr(null), "");
    assert.equal(Core.asStr(0), "0");
    assert.equal(Core.asStr(false), "false");
  });

  it("clampStr only truncates when strictly longer than max", () => {
    assert.equal(Core.clampStr("abcd", 4), "abcd");
    assert.equal(Core.clampStr("abcde", 4), "abcd");
    assert.equal(Core.clampStr("ab", 4), "ab");
  });

  it("isPlainObject rejects primitives and arrays", () => {
    assert.equal(Core.isPlainObject({ a: 1 }), true);
    assert.equal(Core.isPlainObject("obj"), false);
    assert.equal(Core.isPlainObject(1), false);
    assert.equal(Core.isPlainObject([]), false);
    assert.equal(Core.isPlainObject(null), false);
  });
});

describe("mutation killers: clamp boundaries", () => {
  it("clampBpm / clampDurationMs / clampInt nullish paths", () => {
    assert.equal(Core.clampBpm(undefined), 100);
    assert.equal(Core.clampBpm(null), 100);
    assert.equal(Core.clampBpm(""), 100);
    assert.equal(Core.clampBpm(30), 30);
    assert.equal(Core.clampBpm(300), 300);
    assert.equal(Core.clampDurationMs(null), Core.LIMITS.durationMsDefault);
    assert.equal(Core.clampDurationMs(undefined), Core.LIMITS.durationMsDefault);
    assert.equal(Core.clampDurationMs(""), Core.LIMITS.durationMsDefault);
    assert.equal(Core.clampDurationMs(1000), 1000);
    assert.equal(Core.clampDurationMs(86400000), 86400000);
    assert.equal(Core.clampInt(5, 1, 10, 0), 5);
    assert.equal(Core.clampTickMs(null), Core.LIMITS.tickMsDefault);
  });

  it("durationFromParts distinguishes number vs string coercion", () => {
    assert.equal(Core.durationFromParts(1, 0), 60000);
    assert.equal(Core.durationFromParts("2", "30"), 150000);
    assert.equal(Core.durationFromParts(0, 1), 1000);
    assert.equal(Core.durationFromParts(0, 0), 1000);
    assert.equal(Core.durationFromParts(-5, 5), 5000);
    assert.equal(Core.durationFromParts(1, -5), 60000);
  });

  it("parseDurationText reasons and leftover-unit minutes", () => {
    assert.equal(Core.parseDurationText(null).reason, "empty");
    assert.equal(Core.parseDurationText("abc").reason, "invalid");
    assert.equal(Core.parseDurationText("1h30m").ms, 90 * 60 * 1000);
    assert.equal(Core.parseDurationText("30 sec").ms, 30000);
    assert.equal(Core.parseDurationText("2 hours").ms, 2 * 60 * 60 * 1000);
    assert.equal(typeof Core.parseDurationText, "function");
  });

  it("adjust helpers ignore non-finite deltas", () => {
    assert.equal(Core.adjustDurationMs(60000, NaN), 60000);
    assert.equal(Core.adjustBpm(100, undefined), 100);
    assert.equal(Core.adjustBpm(100, 0), 100);
  });
});

describe("mutation killers: exact errors & status", () => {
  it("throws exact messages for missing state/now/random", () => {
    assert.throws(() => Core.dispatch(null, { type: "tick" }, 0), {
      message: "dispatch requires session object",
    });
    assert.throws(() => Core.tickSession(null, 0), {
      message: "tickSession requires session object",
    });
    assert.throws(() => Core.startCountdown({}, NaN), {
      message: "startCountdown requires finite nowMs",
    });
    assert.throws(() => Core.rollDice([1, 2], null), {
      message: "rollDice requires randomFn",
    });
    assert.throws(() => Core.pauseCountdown(null, 0), {
      message: "pauseCountdown requires state object",
    });
  });

  it("dispatch ok flags and bothActive semantics", () => {
    let session = Core.createSession({ durationMs: 5000, bpm: 60 });
    const reset = Core.dispatch(session, { type: "reset-timer" }, 0);
    assert.equal(reset.ok, true);

    const bpm = Core.dispatch(session, { type: "set-bpm", payload: { bpm: 90 } }, 0);
    assert.equal(bpm.ok, true);
    assert.equal(session.metronome.bpm, 90);

    const beats = Core.dispatch(session, { type: "set-beats", payload: { beatsPerMeasure: 3 } }, 0);
    assert.equal(beats.ok, true);
    assert.equal(session.metronome.beatsPerMeasure, 3);

    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    let step = Core.tickSession(session, 0);
    assert.equal(step.bothActive, false);

    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    step = Core.tickSession(session, 0);
    assert.equal(step.bothActive, true);

    session = Core.dispatch(session, { type: "stop-beat" }, 0).session;
    step = Core.tickSession(session, 10);
    assert.equal(step.bothActive, false);
  });

  it("sessionStatusLine separator and Beat prefix", () => {
    const session = Core.createSession({ durationMs: 60000, bpm: 88 });
    session.countdown = Core.startCountdown(session.countdown, 0).state;
    session.metronome = Core.startMetronome(session.metronome, 0).state;
    session.lastRoll = 3;
    const line = Core.sessionStatusLine(session);
    assert.ok(line.includes(" · "));
    assert.ok(line.includes("Beat 88 BPM"));
    assert.ok(line.includes("Rolled 3"));
    assert.ok(line.startsWith("Timer "));
  });

  it("sanitizeSettings defaults sound/flash true; dice_set undefined uses default", () => {
    const a = Core.sanitizeSettings({});
    assert.equal(a.sound_enabled, true);
    assert.equal(a.flash_beat, true);
    assert.deepEqual(a.dice_set, [1, 2, 3, 4, 5, 6]);

    const b = Core.sanitizeSettings({ dice_set: undefined, sound_enabled: true, flash_beat: true });
    assert.deepEqual(b.dice_set, [1, 2, 3, 4, 5, 6]);

    const c = Core.sanitizeSettings({ dice_set: "1,2", sound_enabled: false, flash_beat: false });
    assert.deepEqual(c.dice_set, [1, 2]);
    assert.equal(c.sound_enabled, false);
    assert.equal(c.flash_beat, false);
    assert.equal(c.dice_set_text, "1, 2");
  });

  it("createSession soundEnabled defaults true unless explicitly false", () => {
    assert.equal(Core.createSession({}).soundEnabled, true);
    assert.equal(Core.createSession({ soundEnabled: true }).soundEnabled, true);
    assert.equal(Core.createSession({ soundEnabled: false }).soundEnabled, false);
  });

  it("failed roll does not write lastRolls", () => {
    const session = Core.createSession({ diceSet: [1, 2, 3] });
    session.lastRolls = [7];
    session.lastRoll = 7;
    const bad = Core.dispatch(session, { type: "roll" }, 0, () => 1.5);
    assert.equal(bad.ok, false);
    assert.deepEqual(session.lastRolls, [7]);
    assert.equal(session.lastRoll, 7);
  });

  it("pins multi-dice constants and formatters", () => {
    assert.equal(Core.LIMITS.diceCountMax, 8);
    assert.equal(Core.LIMITS.diceCountMin, 1);
    assert.deepEqual(Core.PRESET_DICE_COUNTS, [1, 2, 3, 4, 5, 6]);
    assert.equal(Core.formatRollFaces([1, 2]), "1 · 2");
    assert.equal(Core.formatRollSummary([1, 2]), "Rolled 1 · 2 (sum 3)");
    assert.equal(Core.sanitizeSettings({}).dice_count, 1);
    assert.equal(Core.createSession({ diceCount: 4 }).diceCount, 4);
  });

  it("dispatch trim on command type rejects padded unknown", () => {
    const session = Core.createSession({});
    const r = Core.dispatch(session, { type: "  explode  " }, 0);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unknown-command");
  });
});

describe("mutation killers: metronome & countdown edges", () => {
  it("pause reason completed-on-pause exact", () => {
    let cd = Core.createCountdown(1000);
    cd = Core.startCountdown(cd, 0).state;
    const paused = Core.pauseCountdown(cd, 5000);
    assert.equal(paused.reason, "completed-on-pause");
    assert.equal(paused.ok, true);
  });

  it("setCountdownDuration reason running exact", () => {
    let cd = Core.createCountdown(5000);
    cd = Core.startCountdown(cd, 0).state;
    const set = Core.setCountdownDuration(cd, 9000);
    assert.equal(set.ok, false);
    assert.equal(set.reason, "running");
  });

  it("msPerBeat uses clamped bpm for 60 and 120 exactly", () => {
    assert.equal(Core.msPerBeat(60), 1000);
    assert.equal(Core.msPerBeat(120), 500);
    assert.equal(Core.msPerBeat(100), 600);
  });

  it("formatDuration hours branch exact", () => {
    assert.equal(Core.formatDuration(3600000), "1:00:00");
    assert.equal(Core.formatDuration(3661000), "1:01:01");
  });

  it("isPresetDuration checks every preset", () => {
    for (const ms of Core.PRESET_DURATIONS_MS) {
      assert.equal(Core.isPresetDuration(ms), true);
      assert.equal(Core.presetDurationLabel(ms).length > 0, true);
    }
    assert.equal(Core.isPresetDuration(123456), false);
  });
});
