/*
 * Pulse Desk — Cinnamon desklet: countdown + metronome + dice.
 *
 * Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * https://software-by-design.de
 *
 * Design:
 *  - Domain logic lives in pd_core.js (deadline countdown, phase-locked metronome).
 *  - Countdown and metronome use independent Mainloop sources + generation tokens
 *    so they never deadlock or race each other; both may run together.
 *  - No compositor keyboard grab needed — all controls are buttons/chips.
 *  - Sounds are best-effort (paplay / canberra); visuals always work.
 */

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;

const UUID = "pulse-desk@alex";

let PdCore = null;

function _ensureCore(metadata) {
  if (PdCore) return PdCore;
  if (!metadata || !metadata.path) throw new Error("Pulse Desk: missing metadata.path");
  imports.searchPath.unshift(metadata.path);
  PdCore = imports.pd_core;
  return PdCore;
}

function _nowMs() {
  return GLib.get_monotonic_time() / 1000;
}

class PulseDeskDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this._countdownSourceId = 0;
    this._metronomeSourceId = 0;
    this._flashSourceId = 0;
    this._statusSourceId = 0;
    this._countdownGen = 0;
    this._metronomeGen = 0;

    this.panel_width = PdCore.LIMITS.panelDefaultWidth;
    this.default_duration_ms = PdCore.LIMITS.durationMsDefault;
    this.default_bpm = PdCore.LIMITS.bpmDefault;
    this.beats_per_measure = PdCore.LIMITS.beatsPerMeasureDefault;
    this.dice_set = "1, 2, 3, 4, 5, 6";
    this.dice_count = PdCore.LIMITS.diceCountDefault;
    this.sound_enabled = true;
    this.flash_beat = true;

    this._session = PdCore.createSession({
      durationMs: this.default_duration_ms,
      bpm: this.default_bpm,
      beatsPerMeasure: this.beats_per_measure,
      diceSet: this.dice_set,
      diceCount: this.dice_count,
      soundEnabled: this.sound_enabled,
    });

    this._bindSettings();
    this.setHeader(_("Pulse Desk"));
    this._buildUi();
    this._buildContextMenu();
    this._applySettingsToSession({ resetIdle: true });
    this._refreshAll();
  }

  // -- Settings -------------------------------------------------------------

  _bindSettings() {
    this._settings = new Settings.DeskletSettings(this, UUID, this.metadata["instance-id"]);
    const bind = (key, cb) => {
      this._settings.bind(key, key, () => {
        if (this._destroyed) return;
        if (cb) cb();
        else this._onSettingsChanged();
      });
    };
    bind("panel_width", () => this._onWidthChanged());
    bind("default_duration_ms", () => this._onSettingsChanged());
    bind("default_bpm", () => this._onSettingsChanged());
    bind("beats_per_measure", () => this._onBeatsPerMeasureChanged());
    bind("dice_set", () => this._onDiceSetChanged());
    bind("dice_count", () => this._onDiceCountChanged());
    bind("sound_enabled", () => {
      this._session.soundEnabled = this.sound_enabled !== false;
      this._setStatus(_("Sound ") + (this._session.soundEnabled ? _("on.") : _("off.")));
    });
    bind("flash_beat");
  }

  _onWidthChanged() {
    const w = PdCore.clampPanelWidth(this.panel_width);
    this.panel_width = w;
    if (this._root) this._root.width = w;
  }

  _onSettingsChanged() {
    this._applySettingsToSession({ resetIdle: false });
    this._refreshAll();
  }

  _onBeatsPerMeasureChanged() {
    this._session.metronome = PdCore.setMetronomeBeatsPerMeasure(
      this._session.metronome,
      this.beats_per_measure
    );
    this._rebuildBeatDots();
    this._refreshMetronomeUi();
    this._refreshStatus();
  }

  _onDiceSetChanged() {
    const parsed = PdCore.sanitizeDiceSet(this.dice_set);
    if (!parsed.ok) {
      this._setStatus(_("Dice set invalid — keeping previous numbers."), true);
      return;
    }
    this._session.diceSet = parsed.values;
    if (this._diceSetLabel) {
      this._diceSetLabel.set_text(PdCore.diceSetToString(parsed.values));
    }
    this._setStatus(_("Dice set updated."));
  }

  _onDiceCountChanged() {
    this._session.diceCount = PdCore.clampDiceCount(this.dice_count);
    this.dice_count = this._session.diceCount;
    this._refreshDiceCountChips();
    this._refreshDiceHint();
    this._setStatus(
      _("Rolling ") + this._session.diceCount + " " +
        (this._session.diceCount === 1 ? _("die.") : _("dice."))
    );
  }

  _applySettingsToSession(opts) {
    const resetIdle = !!(opts && opts.resetIdle);
    const sanitized = PdCore.sanitizeSettings({
      panel_width: this.panel_width,
      default_duration_ms: this.default_duration_ms,
      default_bpm: this.default_bpm,
      beats_per_measure: this.beats_per_measure,
      dice_set: this.dice_set,
      dice_count: this.dice_count,
      sound_enabled: this.sound_enabled,
      flash_beat: this.flash_beat,
    });

    this.panel_width = sanitized.panel_width;
    this.dice_count = sanitized.dice_count;
    this._session.soundEnabled = sanitized.sound_enabled;
    this._session.diceSet = sanitized.dice_set;
    this._session.diceCount = sanitized.dice_count;

    if (this._session.countdown.status === "idle" || resetIdle) {
      const set = PdCore.setCountdownDuration(this._session.countdown, sanitized.default_duration_ms);
      this._session.countdown = set.state;
    }

    if (this._session.metronome.status !== "running") {
      this._session.metronome = PdCore.setMetronomeBpm(this._session.metronome, sanitized.default_bpm);
      this._session.metronome = PdCore.setMetronomeBeatsPerMeasure(
        this._session.metronome,
        sanitized.beats_per_measure
      );
    } else {
      this._session.metronome = PdCore.setMetronomeBeatsPerMeasure(
        this._session.metronome,
        sanitized.beats_per_measure
      );
    }

    if (this._root) this._root.width = sanitized.panel_width;
  }

  // -- UI -------------------------------------------------------------------

  _a11y(actor, name) {
    try {
      actor.accessible_name = name;
    } catch (e) {
      /* older St */
    }
  }

  _mkBtn(label, styleExtra, onClick, tip) {
    const btn = new St.Button({
      label: label,
      style_class: "pulse-desk-btn" + (styleExtra ? " " + styleExtra : ""),
      can_focus: true,
    });
    this._a11y(btn, tip || label);
    new Tooltips.Tooltip(btn, tip || label);
    btn.connect("clicked", () => {
      if (this._destroyed) return;
      onClick();
    });
    return btn;
  }

  _mkChip(label, onClick, tip, extraClass) {
    const btn = new St.Button({
      label: label,
      style_class: "pulse-desk-chip" + (extraClass ? " " + extraClass : ""),
      can_focus: true,
    });
    this._a11y(btn, tip || label);
    new Tooltips.Tooltip(btn, tip || label);
    btn.connect("clicked", () => {
      if (this._destroyed) return;
      onClick(btn);
    });
    return btn;
  }

  _buildUi() {
    this._root = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-root",
    });
    this._root.width = PdCore.clampPanelWidth(this.panel_width);

    const header = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-header" });
    header.add(new St.Label({ text: _("Pulse Desk"), style_class: "pulse-desk-title" }));
    header.add(
      new St.Label({
        text: _("Timer · Beat · Dice — use any together"),
        style_class: "pulse-desk-subtitle",
      })
    );
    this._root.add(header, { x_fill: true });

    this._root.add(this._buildTimerSection(), { x_fill: true });
    this._root.add(this._buildMetronomeSection(), { x_fill: true });
    this._root.add(this._buildDiceSection(), { x_fill: true });
    this._root.add(this._buildStatusRow(), { x_fill: true });

    this.setContent(this._root);
  }

  _buildTimerSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-timer",
    });
    section.add(new St.Label({ text: _("TIMER"), style_class: "pulse-desk-section-label" }));

    this._timerDisplay = new St.Label({ text: "05:00", style_class: "pulse-desk-display" });
    this._a11y(this._timerDisplay, _("Time remaining"));
    section.add(this._timerDisplay, { x_fill: true, x_align: St.Align.MIDDLE });

    this._timerHint = new St.Label({ text: _("Stopped"), style_class: "pulse-desk-hint" });
    section.add(this._timerHint, { x_fill: true });

    const presets = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    this._durationChips = [];
    for (const ms of PdCore.PRESET_DURATIONS_MS) {
      const label = PdCore.presetDurationLabel(ms);
      const chip = this._mkChip(
        label,
        () => this._setDurationPreset(ms),
        _("Set timer to ") + label
      );
      chip._presetMs = ms;
      this._durationChips.push(chip);
      presets.add(chip, { expand: false });
    }
    section.add(presets, { x_fill: true });

    const stepper = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const minus = new St.Button({
      label: "−",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(minus, _("Minus one minute"));
    new Tooltips.Tooltip(minus, _("Minus one minute"));
    minus.connect("clicked", () => this._nudgeDuration(-60 * 1000));

    const plus = new St.Button({
      label: "+",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(plus, _("Plus one minute"));
    new Tooltips.Tooltip(plus, _("Plus one minute"));
    plus.connect("clicked", () => this._nudgeDuration(60 * 1000));

    stepper.add(minus, { expand: false });
    stepper.add(plus, { expand: false });
    section.add(stepper, { x_fill: false, x_align: St.Align.MIDDLE });

    const actions = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._timerPrimaryBtn = this._mkBtn(_("Start"), "pulse-desk-btn-primary", () => this._toggleCountdown(), _("Start or pause the timer"));
    this._timerResetBtn = this._mkBtn(_("Reset"), "pulse-desk-btn-ghost", () => this._resetCountdown(), _("Reset timer to full time"));
    actions.add(this._timerPrimaryBtn, { expand: true, x_fill: true });
    actions.add(this._timerResetBtn, { expand: true, x_fill: true });
    section.add(actions, { x_fill: true });

    return section;
  }

  _buildMetronomeSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-beat",
    });
    section.add(new St.Label({ text: _("BEAT"), style_class: "pulse-desk-section-label" }));

    this._bpmDisplay = new St.Label({ text: "100", style_class: "pulse-desk-beat-display" });
    this._a11y(this._bpmDisplay, _("Beats per minute"));
    section.add(this._bpmDisplay, { x_fill: true, x_align: St.Align.MIDDLE });

    this._beatHint = new St.Label({ text: _("Metronome stopped"), style_class: "pulse-desk-hint" });
    section.add(this._beatHint, { x_fill: true });

    this._dotsRow = new St.BoxLayout({
      vertical: false,
      style_class: "pulse-desk-dots",
      x_align: St.Align.MIDDLE,
    });
    section.add(this._dotsRow, { x_fill: false, x_align: St.Align.MIDDLE });
    this._beatDots = [];
    this._rebuildBeatDots();

    // Presets can be more than fits in one row at narrow widths. Split into two
    // rows for a clean, granny-friendly layout.
    const bpmRows = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-dice-count-rows" });
    const presetsTop = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    const presetsBottom = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    this._bpmChips = [];
    const bpms = PdCore.PRESET_BPMS || [];
    const mid = Math.ceil(bpms.length / 2);
    for (let i = 0; i < bpms.length; i++) {
      const bpm = bpms[i];
      const chip = this._mkChip(
        String(bpm),
        () => this._setBpmPreset(bpm),
        _("Set tempo to ") + bpm + " " + _("BPM"),
        "pulse-desk-chip-beat"
      );
      chip._presetBpm = bpm;
      this._bpmChips.push(chip);
      if (i < mid) presetsTop.add(chip, { expand: true, x_fill: true });
      else presetsBottom.add(chip, { expand: true, x_fill: true });
    }
    bpmRows.add(presetsTop, { x_fill: true });
    bpmRows.add(presetsBottom, { x_fill: true });
    section.add(bpmRows, { x_fill: true });

    const stepper = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const minus = new St.Button({
      label: "−",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(minus, _("Slower by 1 BPM"));
    new Tooltips.Tooltip(minus, _("Slower by 1 BPM"));
    minus.connect("clicked", () => this._nudgeBpm(-1));

    const plus = new St.Button({
      label: "+",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(plus, _("Faster by 1 BPM"));
    new Tooltips.Tooltip(plus, _("Faster by 1 BPM"));
    plus.connect("clicked", () => this._nudgeBpm(1));

    stepper.add(minus, { expand: false });
    stepper.add(plus, { expand: false });
    section.add(stepper, { x_fill: false, x_align: St.Align.MIDDLE });

    const actions = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._metroPrimaryBtn = this._mkBtn(
      _("Start beat"),
      "pulse-desk-btn-warning",
      () => this._toggleMetronome(),
      _("Start or stop the metronome")
    );
    actions.add(this._metroPrimaryBtn, { expand: true, x_fill: true });
    section.add(actions, { x_fill: true });

    return section;
  }

  _buildDiceSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-dice",
    });
    section.add(new St.Label({ text: _("DICE"), style_class: "pulse-desk-section-label" }));

    this._diceResult = new St.Label({
      text: _("—"),
      style_class: "pulse-desk-dice-result pulse-desk-dice-result-empty",
    });
    this._a11y(this._diceResult, _("Dice results"));
    section.add(this._diceResult, { x_fill: true, x_align: St.Align.MIDDLE });

    this._diceSumLabel = new St.Label({
      text: "",
      style_class: "pulse-desk-dice-sum",
    });
    this._a11y(this._diceSumLabel, _("Sum of dice"));
    section.add(this._diceSumLabel, { x_fill: true, x_align: St.Align.MIDDLE });

    this._diceCountHint = new St.Label({
      text: _("How many dice?"),
      style_class: "pulse-desk-hint",
    });
    section.add(this._diceCountHint, { x_fill: true });

    const countRows = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-dice-count-rows" });
    const countRowTop = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    const countRowBottom = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    this._diceCountChips = [];
    for (const n of PdCore.PRESET_DICE_COUNTS) {
      const chip = this._mkChip(
        String(n),
        () => this._setDiceCount(n),
        n === 1 ? _("Roll 1 die") : _("Roll ") + n + " " + _("dice"),
        "pulse-desk-chip-dice"
      );
      chip._diceCount = n;
      this._diceCountChips.push(chip);
      if (n <= 3) countRowTop.add(chip, { expand: true, x_fill: true });
      else countRowBottom.add(chip, { expand: true, x_fill: true });
    }
    countRows.add(countRowTop, { x_fill: true });
    countRows.add(countRowBottom, { x_fill: true });
    section.add(countRows, { x_fill: true });

    // Allow 7–8 via stepper beyond the common chips.
    const countStepper = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const plusCount = new St.Button({
      label: "+",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(plusCount, _("One more die"));
    new Tooltips.Tooltip(plusCount, _("One more die (max 8)"));
    plusCount.connect("clicked", () => this._nudgeDiceCount(1));
    const minusCount = new St.Button({
      label: "−",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    this._a11y(minusCount, _("One fewer die"));
    new Tooltips.Tooltip(minusCount, _("One fewer die (min 1)"));
    minusCount.connect("clicked", () => this._nudgeDiceCount(-1));
    countStepper.add(minusCount, { expand: false });
    countStepper.add(plusCount, { expand: false });
    section.add(countStepper, { x_fill: false, x_align: St.Align.MIDDLE });

    this._diceSetLabel = new St.Label({
      text: PdCore.diceSetToString(this._session.diceSet),
      style_class: "pulse-desk-hint",
    });
    this._a11y(this._diceSetLabel, _("Numbers on each die"));
    section.add(this._diceSetLabel, { x_fill: true });

    const actions = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._rollBtn = this._mkBtn(
      _("Roll"),
      "pulse-desk-btn-success",
      () => this._rollDice(),
      _("Roll the dice")
    );
    actions.add(this._rollBtn, { expand: true, x_fill: true });
    section.add(actions, { x_fill: true });

    this._refreshDiceCountChips();
    this._refreshDiceHint();
    return section;
  }

  _buildStatusRow() {
    const row = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-status-row" });
    this._statusIcon = new St.Label({ text: "●", style_class: "pulse-desk-status-icon" });
    this._statusText = new St.Label({ text: _("Ready."), style_class: "pulse-desk-status-text" });
    this._a11y(this._statusText, _("Status"));
    row.add(this._statusIcon, { expand: false, y_align: St.Align.MIDDLE });
    row.add(this._statusText, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });
    this._statusRow = row;
    return row;
  }

  _rebuildBeatDots() {
    if (!this._dotsRow) return;
    this._dotsRow.destroy_all_children();
    this._beatDots = [];
    const n = PdCore.clampBeatsPerMeasure(this._session.metronome.beatsPerMeasure);
    for (let i = 0; i < n; i++) {
      const dot = new St.Bin({ style_class: "pulse-desk-dot" });
      this._a11y(dot, _("Beat ") + (i + 1));
      this._dotsRow.add(dot, { expand: false });
      this._beatDots.push(dot);
    }
  }

  // -- Countdown actions ----------------------------------------------------

  _setDurationPreset(ms) {
    if (this._session.countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    const result = PdCore.setCountdownDuration(this._session.countdown, ms);
    this._session.countdown = result.state;
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer set to ") + PdCore.presetDurationLabel(ms) + ".");
  }

  _nudgeDuration(deltaMs) {
    if (this._session.countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    const nextMs = PdCore.adjustDurationMs(this._session.countdown.durationMs, deltaMs);
    const result = PdCore.setCountdownDuration(this._session.countdown, nextMs);
    this._session.countdown = result.state;
    this._refreshCountdownUi();
    this._refreshStatus();
  }

  _toggleCountdown() {
    if (this._session.countdown.status === "running") {
      this._pauseCountdown();
    } else {
      this._startCountdown();
    }
  }

  _startCountdown() {
    const result = PdCore.startCountdown(this._session.countdown, _nowMs());
    this._session.countdown = result.state;
    this._countdownGen = this._session.countdown.generation;
    this._armCountdownTick();
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer running."));
  }

  _pauseCountdown() {
    const result = PdCore.pauseCountdown(this._session.countdown, _nowMs());
    this._session.countdown = result.state;
    this._countdownGen = this._session.countdown.generation;
    this._clearCountdownSource();
    this._refreshCountdownUi();
    this._refreshStatus();
    if (this._session.countdown.status === "completed") {
      this._onCountdownCompleted();
    } else {
      this._setStatus(_("Timer paused."));
    }
  }

  _resetCountdown() {
    this._clearCountdownSource();
    this._session.countdown = PdCore.resetCountdown(this._session.countdown);
    this._countdownGen = this._session.countdown.generation;
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer reset."));
  }

  _armCountdownTick() {
    this._clearCountdownSource();
    if (this._destroyed || this._session.countdown.status !== "running") return;

    const gen = this._countdownGen;
    const poll = PdCore.countdownPollMs(this._session.countdown.remainingMs);
    this._countdownSourceId = Mainloop.timeout_add(poll, () => {
      if (this._destroyed || gen !== this._countdownGen) {
        this._countdownSourceId = 0;
        return false;
      }
      return this._onCountdownTick();
    });
  }

  _onCountdownTick() {
    const tick = PdCore.tickCountdown(this._session.countdown, _nowMs());
    this._session.countdown = tick.state;
    this._refreshCountdownUi();
    this._refreshStatus();

    if (tick.justCompleted) {
      this._countdownSourceId = 0;
      this._onCountdownCompleted();
      return false;
    }
    if (tick.completed) {
      this._countdownSourceId = 0;
      return false;
    }

    // Re-arm with possibly updated poll interval (near end → faster).
    this._countdownSourceId = 0;
    this._armCountdownTick();
    return false;
  }

  _onCountdownCompleted() {
    this._clearCountdownSource();
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Time is up!"), false, true);
    this._playSound("complete");
    try {
      Main.notify(_("Pulse Desk"), _("Time is up!"));
    } catch (e) {
      /* notify optional */
    }
  }

  _clearCountdownSource() {
    if (this._countdownSourceId) {
      Mainloop.source_remove(this._countdownSourceId);
      this._countdownSourceId = 0;
    }
  }

  // -- Metronome actions ----------------------------------------------------

  _setBpmPreset(bpm) {
    this._session.metronome = PdCore.setMetronomeBpm(this._session.metronome, bpm);
    this._refreshMetronomeUi();
    this._refreshStatus();
    if (this._session.metronome.status === "running") {
      this._armMetronomeTick();
    }
    this._setStatus(_("Tempo ") + PdCore.clampBpm(bpm) + " " + _("BPM."));
  }

  _nudgeBpm(delta) {
    const next = PdCore.adjustBpm(this._session.metronome.bpm, delta);
    this._session.metronome = PdCore.setMetronomeBpm(this._session.metronome, next);
    this._refreshMetronomeUi();
    this._refreshStatus();
    if (this._session.metronome.status === "running") {
      this._armMetronomeTick();
    }
  }

  _toggleMetronome() {
    if (this._session.metronome.status === "running") {
      this._stopMetronome();
    } else {
      this._startMetronome();
    }
  }

  _startMetronome() {
    const result = PdCore.startMetronome(this._session.metronome, _nowMs());
    this._session.metronome = result.state;
    this._metronomeGen = this._session.metronome.generation;
    this._armMetronomeTick();
    this._refreshMetronomeUi();
    this._refreshStatus();
    this._setStatus(_("Metronome running — timer can run too."));
  }

  _stopMetronome() {
    const result = PdCore.stopMetronome(this._session.metronome);
    this._session.metronome = result.state;
    this._metronomeGen = this._session.metronome.generation;
    this._clearMetronomeSource();
    this._clearBeatFlash();
    this._refreshMetronomeUi();
    this._refreshStatus();
    this._setStatus(_("Metronome stopped."));
  }

  _armMetronomeTick() {
    this._clearMetronomeSource();
    if (this._destroyed || this._session.metronome.status !== "running") return;

    const gen = this._metronomeGen;
    const wait = PdCore.msUntilNextBeat(this._session.metronome, _nowMs()) || 1;
    this._metronomeSourceId = Mainloop.timeout_add(wait, () => {
      if (this._destroyed || gen !== this._metronomeGen) {
        this._metronomeSourceId = 0;
        return false;
      }
      return this._onMetronomeTick();
    });
  }

  _onMetronomeTick() {
    const tick = PdCore.tickMetronome(this._session.metronome, _nowMs());
    this._session.metronome = tick.state;

    for (const beat of tick.fired) {
      this._onBeat(beat);
    }

    this._refreshMetronomeUi();
    this._refreshStatus();

    if (this._session.metronome.status !== "running") {
      this._metronomeSourceId = 0;
      return false;
    }

    this._metronomeSourceId = 0;
    this._armMetronomeTick();
    return false;
  }

  _onBeat(beat) {
    if (this.flash_beat !== false) {
      this._flashBeat(beat);
    }
    this._playSound(beat.accent ? "accent" : "click");
    this._beatHint.set_text(
      _("Beat ") + beat.measureBeat + "/" + this._session.metronome.beatsPerMeasure +
        (beat.accent ? " · " + _("accent") : "")
    );
  }

  _flashBeat(beat) {
    this._clearFlashSource();
    this._bpmDisplay.remove_style_class_name("pulse-desk-beat-flash");
    this._bpmDisplay.remove_style_class_name("pulse-desk-beat-accent");
    this._bpmDisplay.add_style_class_name(beat.accent ? "pulse-desk-beat-accent" : "pulse-desk-beat-flash");

    for (let i = 0; i < this._beatDots.length; i++) {
      const dot = this._beatDots[i];
      dot.remove_style_class_name("pulse-desk-dot-active");
      dot.remove_style_class_name("pulse-desk-dot-accent");
      if (i === beat.measureBeat - 1) {
        dot.add_style_class_name(beat.accent ? "pulse-desk-dot-accent" : "pulse-desk-dot-active");
      }
    }

    this._flashSourceId = Mainloop.timeout_add(120, () => {
      this._flashSourceId = 0;
      if (this._destroyed) return false;
      this._bpmDisplay.remove_style_class_name("pulse-desk-beat-flash");
      this._bpmDisplay.remove_style_class_name("pulse-desk-beat-accent");
      return false;
    });
  }

  _clearBeatFlash() {
    this._clearFlashSource();
    if (this._bpmDisplay) {
      this._bpmDisplay.remove_style_class_name("pulse-desk-beat-flash");
      this._bpmDisplay.remove_style_class_name("pulse-desk-beat-accent");
    }
    for (const dot of this._beatDots || []) {
      dot.remove_style_class_name("pulse-desk-dot-active");
      dot.remove_style_class_name("pulse-desk-dot-accent");
    }
  }

  _clearFlashSource() {
    if (this._flashSourceId) {
      Mainloop.source_remove(this._flashSourceId);
      this._flashSourceId = 0;
    }
  }

  _clearMetronomeSource() {
    if (this._metronomeSourceId) {
      Mainloop.source_remove(this._metronomeSourceId);
      this._metronomeSourceId = 0;
    }
  }

  // -- Dice -----------------------------------------------------------------

  _setDiceCount(n) {
    this._session.diceCount = PdCore.clampDiceCount(n);
    this.dice_count = this._session.diceCount;
    try {
      if (this._settings) this._settings.setValue("dice_count", this.dice_count);
    } catch (e) {
      /* settings optional during early init */
    }
    this._refreshDiceCountChips();
    this._refreshDiceHint();
  }

  _nudgeDiceCount(delta) {
    const next = PdCore.clampDiceCount(this._session.diceCount + delta);
    this._setDiceCount(next);
  }

  _refreshDiceCountChips() {
    if (!this._diceCountChips) return;
    const cur = PdCore.clampDiceCount(this._session.diceCount);
    for (const chip of this._diceCountChips) {
      if (chip._diceCount === cur) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
  }

  _refreshDiceHint() {
    const n = PdCore.clampDiceCount(this._session.diceCount);
    if (this._diceCountHint) {
      this._diceCountHint.set_text(
        n === 1 ? _("Rolling 1 die") : _("Rolling ") + n + " " + _("dice")
      );
    }
    if (this._rollBtn) {
      this._rollBtn.set_label(n === 1 ? _("Roll") : _("Roll ") + n);
    }
  }

  _rollDice() {
    const count = PdCore.clampDiceCount(this._session.diceCount);
    const result = PdCore.rollDiceMany(this._session.diceSet, count, () => Math.random());
    if (!result.ok) {
      this._setStatus(_("Cannot roll — check the number set in settings."), true);
      return;
    }
    this._session.lastRolls = result.values.slice();
    this._session.lastRoll = result.values.length === 1 ? result.values[0] : null;
    this._applyDiceResultUi(result.values, result.sum);
    this._refreshStatus();
    this._setStatus(PdCore.formatRollSummary(result.values) + ".", false, true);
    this._playSound("roll");
  }

  _applyDiceResultUi(values, sum) {
    const faces = PdCore.formatRollFaces(values);
    this._diceResult.set_text(faces || _("—"));
    if (faces) this._diceResult.remove_style_class_name("pulse-desk-dice-result-empty");
    else this._diceResult.add_style_class_name("pulse-desk-dice-result-empty");

    if (this._diceSumLabel) {
      if (values && values.length > 1) {
        this._diceSumLabel.set_text(_("Sum") + " " + sum);
        this._diceSumLabel.show();
      } else {
        this._diceSumLabel.set_text("");
        this._diceSumLabel.hide();
      }
    }
  }

  // -- Sound (best-effort) --------------------------------------------------

  _playSound(kind) {
    if (!this._session.soundEnabled || this.sound_enabled === false) return;
    let id = "bell";
    if (kind === "click") id = "dialog-information";
    else if (kind === "accent") id = "message-new-instant";
    else if (kind === "complete") id = "complete";
    else if (kind === "roll") id = "dialog-information";

    const oggPath = "/usr/share/sounds/freedesktop/stereo/" + id + ".oga";
    const wavPath = "/usr/share/sounds/freedesktop/stereo/" + id + ".wav";
    const quotedOgg = GLib.shell_quote(oggPath);
    const quotedWav = GLib.shell_quote(wavPath);
    const quotedId = GLib.shell_quote(id);
    const cmd =
      "sh -lc " +
      GLib.shell_quote(
        "paplay " +
          quotedOgg +
          " >/dev/null 2>&1 || " +
          "pw-play " +
          quotedOgg +
          " >/dev/null 2>&1 || " +
          "aplay -q " +
          quotedWav +
          " >/dev/null 2>&1 || " +
          "canberra-gtk-play -i " +
          quotedId +
          " >/dev/null 2>&1"
      );
    try {
      GLib.spawn_command_line_async(cmd);
    } catch (e) {
      /* visuals still work */
    }
  }

  // -- Refresh --------------------------------------------------------------

  _refreshAll() {
    this._rebuildBeatDots();
    this._refreshCountdownUi();
    this._refreshMetronomeUi();
    this._refreshDiceUi();
    this._refreshStatus();
  }

  _refreshCountdownUi() {
    const cd = this._session.countdown;
    this._timerDisplay.set_text(PdCore.formatDuration(cd.remainingMs));
    this._timerDisplay.remove_style_class_name("pulse-desk-display-done");
    this._timerDisplay.remove_style_class_name("pulse-desk-display-paused");

    if (cd.status === "running") {
      this._timerHint.set_text(_("Running"));
      this._timerPrimaryBtn.set_label(_("Pause"));
    } else if (cd.status === "paused") {
      this._timerHint.set_text(_("Paused"));
      this._timerDisplay.add_style_class_name("pulse-desk-display-paused");
      this._timerPrimaryBtn.set_label(_("Start"));
    } else if (cd.status === "completed") {
      this._timerHint.set_text(_("Done"));
      this._timerDisplay.add_style_class_name("pulse-desk-display-done");
      this._timerPrimaryBtn.set_label(_("Start"));
    } else {
      this._timerHint.set_text(_("Stopped"));
      this._timerPrimaryBtn.set_label(_("Start"));
    }

    for (const chip of this._durationChips) {
      if (cd.durationMs === chip._presetMs && cd.status !== "running") {
        chip.add_style_class_name("pulse-desk-chip-active");
      } else if (cd.durationMs === chip._presetMs && cd.status === "running") {
        chip.add_style_class_name("pulse-desk-chip-active");
      } else {
        chip.remove_style_class_name("pulse-desk-chip-active");
      }
    }
  }

  _refreshMetronomeUi() {
    const m = this._session.metronome;
    this._bpmDisplay.set_text(String(m.bpm));

    if (m.status === "running") {
      this._metroPrimaryBtn.set_label(_("Stop beat"));
      if (!this._beatHint.get_text() || this._beatHint.get_text().indexOf(_("Metronome stopped")) === 0) {
        this._beatHint.set_text(_("Running at ") + m.bpm + " " + _("BPM"));
      }
    } else {
      this._metroPrimaryBtn.set_label(_("Start beat"));
      this._beatHint.set_text(_("Metronome stopped"));
    }

    for (const chip of this._bpmChips) {
      if (m.bpm === chip._presetBpm) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
  }

  _refreshDiceUi() {
    this._diceSetLabel.set_text(PdCore.diceSetToString(this._session.diceSet));
    this._refreshDiceCountChips();
    this._refreshDiceHint();
    const rolls = PdCore.normalizeLastRolls(this._session);
    if (!rolls) {
      this._applyDiceResultUi([], 0);
      this._diceResult.set_text(_("—"));
      this._diceResult.add_style_class_name("pulse-desk-dice-result-empty");
    } else {
      let sum = 0;
      for (const v of rolls) sum += v;
      this._applyDiceResultUi(rolls, sum);
    }
  }

  _refreshStatus() {
    const line = PdCore.sessionStatusLine(this._session);
    // Don't override a temporary message mid-display unless idle.
    if (!this._statusSourceId) {
      this._statusText.set_text(line);
      this._statusRow.remove_style_class_name("pulse-desk-status-error");
      this._statusRow.remove_style_class_name("pulse-desk-status-ok");
      this._statusIcon.set_text("●");
    }
  }

  _setStatus(message, isError, isOk) {
    if (this._destroyed) return;
    this._statusText.set_text(message);
    this._statusRow.remove_style_class_name("pulse-desk-status-error");
    this._statusRow.remove_style_class_name("pulse-desk-status-ok");
    if (isError) {
      this._statusRow.add_style_class_name("pulse-desk-status-error");
      this._statusIcon.set_text("!");
    } else if (isOk) {
      this._statusRow.add_style_class_name("pulse-desk-status-ok");
      this._statusIcon.set_text("✓");
    } else {
      this._statusIcon.set_text("●");
    }

    if (this._statusSourceId) {
      Mainloop.source_remove(this._statusSourceId);
      this._statusSourceId = 0;
    }
    this._statusSourceId = Mainloop.timeout_add(3200, () => {
      this._statusSourceId = 0;
      if (this._destroyed) return false;
      this._refreshStatus();
      return false;
    });
  }

  // -- Context menu ---------------------------------------------------------

  _buildContextMenu() {
    const add = (label, cb) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect("activate", () => {
        if (!this._destroyed) cb();
      });
      this._menu.addMenuItem(item);
    };

    add(_("Start timer"), () => this._startCountdown());
    add(_("Pause timer"), () => this._pauseCountdown());
    add(_("Reset timer"), () => this._resetCountdown());
    this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    add(_("Start metronome"), () => this._startMetronome());
    add(_("Stop metronome"), () => this._stopMetronome());
    this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    add(_("Roll dice"), () => this._rollDice());
  }

  // -- Teardown -------------------------------------------------------------

  on_desklet_removed() {
    this._destroyed = true;
    this._clearCountdownSource();
    this._clearMetronomeSource();
    this._clearFlashSource();
    if (this._statusSourceId) {
      Mainloop.source_remove(this._statusSourceId);
      this._statusSourceId = 0;
    }
    // Bump generations so any in-flight callbacks no-op.
    this._countdownGen += 1;
    this._metronomeGen += 1;
  }
}

function main(metadata, deskletId) {
  return new PulseDeskDesklet(metadata, deskletId);
}
