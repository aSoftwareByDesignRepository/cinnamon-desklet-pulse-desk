"use strict";

/**
 * End-to-end session scenarios — full practice workflows against the
 * command dispatcher (the same contract the desklet buttons invoke).
 * Uses a deterministic fake clock; no GJS / Cinnamon required.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "pulse-desk@alex", "pd_core.js"));

function seqRandom(values) {
  let i = 0;
  return () => {
    const v = values[i % values.length];
    i += 1;
    return v;
  };
}

describe("e2e: practice session with timer + beat + dice", () => {
  it("granny-simple path: set 5 min, start both, roll, finish timer, stop beat", () => {
    let session = Core.createSession({});
    let now = 0;

    // Pick 5-minute preset.
    session = Core.dispatch(session, { type: "set-duration", payload: { durationMs: 5 * 60 * 1000 } }, now).session;
    session = Core.dispatch(session, { type: "set-bpm", payload: { bpm: 100 } }, now).session;
    assert.equal(Core.formatDuration(session.countdown.remainingMs), "05:00");

    session = Core.dispatch(session, { type: "start-timer" }, now).session;
    session = Core.dispatch(session, { type: "start-beat" }, now).session;

    // Roll three times with deterministic RNG.
    const rng = seqRandom([0, 0.5, 0.999]);
    const rolls = [];
    for (let i = 0; i < 3; i++) {
      const r = Core.dispatch(session, { type: "roll" }, now, rng);
      assert.equal(r.ok, true);
      rolls.push(r.value);
    }
    assert.deepEqual(rolls, [1, 4, 6]);

    // Simulate ~5 minutes of wall time in coarse steps, collecting beats.
    let beatCount = 0;
    const endAt = 5 * 60 * 1000;
    while (now < endAt) {
      now += 500;
      const step = Core.dispatch(session, { type: "tick" }, now);
      session = step.session;
      beatCount += step.metronome.fired.length;
      if (session.countdown.status === "completed") break;
    }

    assert.equal(session.countdown.status, "completed");
    assert.equal(session.metronome.status, "running");
    assert.ok(beatCount > 100, "expected many beats over 5 minutes at 100 BPM");

    session = Core.dispatch(session, { type: "stop-beat" }, now).session;
    assert.equal(session.metronome.status, "stopped");

    const line = Core.sessionStatusLine(session);
    assert.match(line, /Timer done/);
    assert.match(line, /Rolled 6/);
  });

  it("multi-dice practice: 3 dice while timer and beat run", () => {
    let session = Core.createSession({ durationMs: 60000, bpm: 100, diceCount: 3 });
    assert.equal(session.diceCount, 3);

    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;

    const seq = [0, 0.2, 0.9, 0.1, 0.4, 0.7];
    let i = 0;
    const roll = Core.dispatch(session, { type: "roll" }, 0, () => seq[i++]);
    assert.equal(roll.ok, true);
    assert.equal(roll.values.length, 3);
    assert.equal(roll.sum, roll.values[0] + roll.values[1] + roll.values[2]);
    assert.match(Core.formatRollSummary(roll.values), /sum/);

    session = Core.dispatch(session, { type: "set-dice-count", payload: { count: 2 } }, 0).session;
    const roll2 = Core.dispatch(session, { type: "roll" }, 0, () => seq[i++]);
    assert.equal(roll2.values.length, 2);
    assert.equal(session.countdown.status, "running");
    assert.equal(session.metronome.status, "running");
    assert.match(Core.sessionStatusLine(session), /Rolled/);
  });

  it("hostile dice count never exceeds max or goes below min", () => {
    let session = Core.createSession({ diceCount: -50 });
    assert.equal(session.diceCount, 1);
    session = Core.dispatch(session, { type: "set-dice-count", payload: { count: "nope" } }, 0).session;
    assert.equal(session.diceCount, 1);
    session = Core.dispatch(session, { type: "set-dice-count", payload: { count: 1000 } }, 0).session;
    assert.equal(session.diceCount, 8);
    const settings = Core.sanitizeSettings({ dice_count: -1 });
    assert.equal(settings.dice_count, 1);
  });

  it("rapid start/pause/reset does not corrupt remaining or go negative", () => {
    let session = Core.createSession({ durationMs: 10000 });
    let now = 0;

    for (let i = 0; i < 20; i++) {
      session = Core.dispatch(session, { type: "start-timer" }, now).session;
      now += 250;
      session = Core.dispatch(session, { type: "tick" }, now).session;
      session = Core.dispatch(session, { type: "pause-timer" }, now).session;
      now += 100;
    }

    assert.ok(session.countdown.remainingMs >= 0);
    assert.ok(session.countdown.remainingMs <= 10000);
    assert.ok(["paused", "completed", "idle", "running"].includes(session.countdown.status));

    session = Core.dispatch(session, { type: "reset-timer" }, now).session;
    assert.equal(session.countdown.remainingMs, 10000);
    assert.equal(session.countdown.status, "idle");
  });

  it("hostile settings + dice input never crash the session", () => {
    const settings = Core.sanitizeSettings({
      panel_width: "wide",
      default_duration_ms: -999,
      default_bpm: "fast",
      beats_per_measure: {},
      dice_set: "1-999999; DROP TABLE;;",
      sound_enabled: "yes",
      flash_beat: 0,
    });

    let session = Core.createSession({
      durationMs: settings.default_duration_ms,
      bpm: settings.default_bpm,
      beatsPerMeasure: settings.beats_per_measure,
      diceSet: settings.dice_set,
    });

    assert.ok(session.diceSet.length > 0);
    assert.ok(session.diceSet.length <= Core.LIMITS.diceSetMaxSize);

    const roll = Core.dispatch(session, { type: "roll" }, 0, () => 0.1);
    assert.equal(roll.ok, true);
    assert.ok(typeof roll.value === "number");

    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    const step = Core.dispatch(session, { type: "tick" }, 0);
    assert.equal(step.ok, true);
  });

  it("tempo change mid-session keeps metronome alive and timer accurate", () => {
    let session = Core.createSession({ durationMs: 20000, bpm: 60 });
    let now = 0;
    session = Core.dispatch(session, { type: "start-timer" }, now).session;
    session = Core.dispatch(session, { type: "start-beat" }, now).session;

    now = 2000;
    session = Core.dispatch(session, { type: "tick" }, now).session;
    session = Core.dispatch(session, { type: "set-bpm", payload: { bpm: 120 } }, now).session;

    now = 2500;
    const step = Core.dispatch(session, { type: "tick" }, now);
    session = step.session;

    assert.equal(session.metronome.bpm, 120);
    assert.equal(session.metronome.status, "running");
    assert.equal(session.countdown.status, "running");
    // 20s timer started at 0 → at 2500 remaining ≈ 17500
    assert.ok(Math.abs(session.countdown.remainingMs - 17500) < 5);
  });

  it("custom dice range 1-20 rolls only in-set values across many draws", () => {
    let session = Core.createSession({});
    session = Core.dispatch(session, { type: "set-dice", payload: { diceSet: "1-20" } }, 0).session;
    assert.equal(session.diceSet.length, 20);

    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const r = i / 40; // [0, 1)
      const roll = Core.dispatch(session, { type: "roll" }, 0, () => r);
      assert.equal(roll.ok, true);
      assert.ok(roll.value >= 1 && roll.value <= 20);
      seen.add(roll.value);
    }
    assert.ok(seen.size >= 15, "expected broad coverage of the set");
  });

  it("completed timer can restart without touching metronome generation wrongly", () => {
    let session = Core.createSession({ durationMs: 1000, bpm: 60 });
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    const metroGen = session.metronome.generation;

    session = Core.dispatch(session, { type: "tick" }, 1000).session;
    assert.equal(session.countdown.status, "completed");
    assert.equal(session.metronome.generation, metroGen);

    session = Core.dispatch(session, { type: "start-timer" }, 2000).session;
    assert.equal(session.countdown.status, "running");
    assert.equal(session.metronome.status, "running");
    assert.equal(session.metronome.generation, metroGen);
  });
});
