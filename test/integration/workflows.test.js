"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const Core = require(path.join(__dirname, "..", "..", "pulse-desk@alex", "pd_core.js"));

describe("integration: countdown ∥ metronome", () => {
  it("both engines run together and countdown completion leaves metronome running", () => {
    assert.equal(Core.canRunConcurrently(), true);

    let session = Core.createSession({ durationMs: 3000, bpm: 60, beatsPerMeasure: 4 });

    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;

    assert.equal(session.countdown.status, "running");
    assert.equal(session.metronome.status, "running");

    // At t=0 beat fires; timer still has 3s.
    let step = Core.tickSession(session, 0);
    session = step.session;
    assert.equal(step.metronome.fired.length, 1);
    assert.equal(step.bothActive, true);

    // Midway: one more beat due at 1000ms.
    step = Core.tickSession(session, 1000);
    session = step.session;
    assert.equal(session.countdown.status, "running");
    assert.equal(session.metronome.status, "running");
    assert.ok(step.metronome.fired.length >= 1);

    // Timer completes at 3000; metronome must still be running.
    step = Core.tickSession(session, 3000);
    session = step.session;
    assert.equal(session.countdown.status, "completed");
    assert.equal(step.countdown.justCompleted, true);
    assert.equal(session.metronome.status, "running");
    assert.equal(step.bothActive, false);

    // Further metronome ticks still work after timer done.
    step = Core.tickSession(session, 4000);
    assert.equal(session.metronome.status, "running");
    assert.ok(step.metronome.fired.length >= 1);
  });

  it("stopping metronome does not pause the countdown", () => {
    let session = Core.createSession({ durationMs: 10000, bpm: 120 });
    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    session = Core.dispatch(session, { type: "stop-beat" }, 0).session;

    assert.equal(session.metronome.status, "stopped");
    assert.equal(session.countdown.status, "running");

    const step = Core.tickSession(session, 2000);
    assert.equal(step.countdown.remainingMs, 8000);
    assert.equal(step.metronome.fired.length, 0);
  });

  it("pause/resume timer while metronome keeps phase", () => {
    let session = Core.createSession({ durationMs: 10000, bpm: 60 });
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    session = Core.dispatch(session, { type: "start-timer" }, 0).session;

    session = Core.dispatch(session, { type: "pause-timer" }, 3000).session;
    assert.equal(session.countdown.status, "paused");
    assert.equal(session.countdown.remainingMs, 7000);

    // Metronome still advances during timer pause.
    let step = Core.tickSession(session, 3000);
    session = step.session;
    assert.ok(step.metronome.fired.length >= 1);
    assert.equal(session.countdown.status, "paused");

    session = Core.dispatch(session, { type: "start-timer" }, 5000).session;
    step = Core.tickSession(session, 8000);
    assert.equal(step.countdown.remainingMs, 4000);
  });

  it("BPM preset + duration preset via dispatch while idle", () => {
    let session = Core.createSession({});
    session = Core.dispatch(session, { type: "set-duration", payload: { durationMs: 25 * 60 * 1000 } }, 0).session;
    session = Core.dispatch(session, { type: "set-bpm", payload: { bpm: 80 } }, 0).session;
    session = Core.dispatch(session, { type: "set-beats", payload: { beatsPerMeasure: 3 } }, 0).session;

    assert.equal(session.countdown.durationMs, 25 * 60 * 1000);
    assert.equal(session.metronome.bpm, 80);
    assert.equal(session.metronome.beatsPerMeasure, 3);

    const blocked = Core.dispatch(
      Core.dispatch(session, { type: "start-timer" }, 0).session,
      { type: "set-duration", payload: { durationMs: 60000 } },
      0
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "running");
  });

  it("dice set update + roll during active session", () => {
    let session = Core.createSession({ durationMs: 60000, bpm: 100 });
    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;

    const set = Core.dispatch(session, { type: "set-dice", payload: { diceSet: "2, 4, 8" } }, 0);
    assert.equal(set.ok, true);
    session = set.session;

    const roll = Core.dispatch(session, { type: "roll" }, 0, () => 0.5);
    assert.equal(roll.ok, true);
    assert.equal(roll.value, 4);
    assert.deepEqual(session.lastRolls, [4]);
    assert.equal(session.countdown.status, "running");
    assert.equal(session.metronome.status, "running");
  });

  it("multi-dice roll via set-dice-count and payload.count", () => {
    let session = Core.createSession({ diceSet: [1, 2, 3, 4, 5, 6] });
    const countRes = Core.dispatch(session, { type: "set-dice-count", payload: { count: 3 } }, 0);
    assert.equal(countRes.ok, true);
    session = countRes.session;
    assert.equal(session.diceCount, 3);

    const seq = [0, 0.5, 0.999];
    let i = 0;
    const roll = Core.dispatch(session, { type: "roll" }, 0, () => seq[i++]);
    assert.equal(roll.ok, true);
    assert.deepEqual(roll.values, [1, 4, 6]);
    assert.equal(roll.sum, 11);
    assert.equal(roll.value, null);
    assert.deepEqual(session.lastRolls, [1, 4, 6]);
    assert.equal(session.lastRoll, null);

    // Explicit payload overrides session count for one roll but updates diceCount to rolled count.
    i = 0;
    const two = Core.dispatch(session, { type: "roll", payload: { count: 2 } }, 0, () => seq[i++]);
    assert.deepEqual(two.values, [1, 4]);
    assert.equal(session.diceCount, 2);
  });

  it("failed multi-roll leaves previous lastRolls untouched", () => {
    let session = Core.createSession({});
    session = Core.dispatch(session, { type: "set-dice-count", payload: { count: 2 } }, 0).session;
    session = Core.dispatch(session, { type: "roll" }, 0, () => 0).session;
    assert.deepEqual(session.lastRolls, [1, 1]);

    const bad = Core.dispatch(session, { type: "roll" }, 0, () => 2);
    assert.equal(bad.ok, false);
    assert.deepEqual(session.lastRolls, [1, 1]);
  });

  it("invalid dice set leaves session unchanged", () => {
    let session = Core.createSession({ diceSet: [1, 2, 3] });
    const before = session.diceSet.slice();
    const bad = Core.dispatch(session, { type: "set-dice", payload: { diceSet: "nope" } }, 0);
    assert.equal(bad.ok, false);
    assert.deepEqual(session.diceSet, before);
  });

  it("reset timer bumps generation semantics used by UI guards", () => {
    let session = Core.createSession({ durationMs: 5000 });
    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    const gen = session.countdown.generation;
    session = Core.dispatch(session, { type: "reset-timer" }, 0).session;
    assert.equal(session.countdown.generation, gen + 1);
    assert.equal(session.countdown.status, "idle");
  });

  it("status line updates through a practice workflow", () => {
    let session = Core.createSession({ durationMs: 60000, bpm: 100 });
    assert.match(Core.sessionStatusLine(session), /Ready/);

    session = Core.dispatch(session, { type: "start-timer" }, 0).session;
    session = Core.dispatch(session, { type: "start-beat" }, 0).session;
    const mid = Core.sessionStatusLine(session);
    assert.match(mid, /Timer/);
    assert.match(mid, /100 BPM/);

    session = Core.dispatch(session, { type: "pause-timer" }, 1000).session;
    assert.match(Core.sessionStatusLine(session), /paused/i);
  });
});
