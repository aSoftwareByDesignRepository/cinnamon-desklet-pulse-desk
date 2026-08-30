/*
 * Pulse Timer Desklet — Cinnamon desklet (timer only).
 *
 * Copyright (C) 2026 Alexander Mäule
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;
const CinnamonEntry = imports.ui.cinnamonEntry;

const UUID = "timer-desk@alex";

let PdCore = null;
let PdSound = null;

function _ensureCore(metadata) {
  if (PdCore) return PdCore;
  if (!metadata || !metadata.path) throw new Error("Pulse Timer: missing metadata.path");
  // Shared core lives in ../pulse-desk@alex/pd_core.js
  imports.searchPath.unshift(metadata.path + "/../pulse-desk@alex");
  PdCore = imports.pd_core;
  PdSound = imports.pd_sound;
  return PdCore;
}

function _nowMs() {
  return GLib.get_monotonic_time() / 1000;
}

class PulseTimerDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this._countdownSourceId = 0;
    this._statusSourceId = 0;
    this._countdownGen = 0;
    this._grabbed = false;
    this._stageCaptureId = 0;
    this._lastFocusedEntry = null;
    this._customDirty = false;

    this.panel_width = PdCore.LIMITS.panelDefaultWidth;
    this.default_duration_ms = PdCore.LIMITS.durationMsDefault;
    this.sound_enabled = true;

    this._countdown = PdCore.createCountdown(this.default_duration_ms);

    this._bindSettings();
    this.setHeader(_("Pulse Timer"));
    this._buildUi();
    this._buildContextMenu();
    this._applySettingsToCountdown({ resetIdle: true });
    this._refreshAll();
  }

  // -- Settings -------------------------------------------------------------

  _bindSettings() {
    this._settings = new Settings.DeskletSettings(this, UUID, this.metadata["instance-id"]);
    const bind = (key, cb) => {
      this._settings.bind(key, key, () => {
        if (this._destroyed) return;
        if (cb) cb();
        else this._refreshAll();
      });
    };

    bind("panel_width", () => this._onWidthChanged());
    bind("default_duration_ms", () => this._onDurationChanged());
    bind("sound_enabled", () => this._refreshStatus());
  }

  _onWidthChanged() {
    const w = PdCore.clampPanelWidth(this.panel_width);
    this.panel_width = w;
    if (this._root) this._root.width = w;
  }

  _onDurationChanged() {
    // Fail-safe: if running, don't change duration.
    if (this._countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    this._applySettingsToCountdown({ resetIdle: true });
    this._refreshAll();
  }

  _applySettingsToCountdown(opts) {
    const resetIdle = !!(opts && opts.resetIdle);
    this.panel_width = PdCore.clampPanelWidth(this.panel_width);
    this.default_duration_ms = PdCore.clampDurationMs(this.default_duration_ms);
    this.sound_enabled = this.sound_enabled !== false;

    if (resetIdle || this._countdown.status === "idle") {
      const set = PdCore.setCountdownDuration(this._countdown, this.default_duration_ms);
      if (set.ok) this._countdown = set.state;
    }
  }

  // -- UI -------------------------------------------------------------------

  _a11y(actor, name) {
    try {
      actor.accessible_name = name;
    } catch (e) {
      /* ignore */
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
      onClick();
    });
    return btn;
  }

  _buildUi() {
    this._root = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-root",
    });
    this._root.width = this.panel_width;

    const header = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-header" });
    header.add(new St.Label({ text: _("Pulse Timer"), style_class: "pulse-desk-title" }));
    header.add(new St.Label({ text: _("Timer only · set any time you like"), style_class: "pulse-desk-subtitle" }));
    this._root.add(header, { x_fill: true });

    this._root.add(this._buildTimerSection(), { x_fill: true });
    this._root.add(this._buildStatusRow(), { x_fill: true });

    this.setContent(this._root);
  }

  _buildTimerSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-timer",
    });
    section.add(new St.Label({ text: _("TIMER"), style_class: "pulse-desk-section-label" }));

    this._timerDisplay = new St.Label({
      text: PdCore.formatDuration(this._countdown.remainingMs),
      style_class: "pulse-desk-display",
    });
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

    section.add(this._buildCustomTimeRow(), { x_fill: true });

    const stepper = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const minus = new St.Button({ label: "−", style_class: "pulse-desk-step-btn", can_focus: true });
    const plus = new St.Button({ label: "+", style_class: "pulse-desk-step-btn", can_focus: true });
    this._a11y(minus, _("Minus one minute"));
    this._a11y(plus, _("Plus one minute"));
    new Tooltips.Tooltip(minus, _("Minus one minute"));
    new Tooltips.Tooltip(plus, _("Plus one minute"));
    minus.connect("clicked", () => this._nudgeDuration(-60 * 1000));
    plus.connect("clicked", () => this._nudgeDuration(60 * 1000));
    stepper.add(minus, { expand: false });
    stepper.add(plus, { expand: false });
    section.add(stepper, { x_fill: false, x_align: St.Align.MIDDLE });

    const actionsRow1 = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._timerPrimaryBtn = this._mkBtn(_("Start"), "pulse-desk-btn-primary", () => this._toggleCountdown(), _("Start or pause the timer"));
    this._timerRestartBtn = this._mkBtn(_("Restart"), "pulse-desk-btn-warning", () => this._restartCountdown(), _("Restart from full time"));
    actionsRow1.add(this._timerPrimaryBtn, { expand: true, x_fill: true });
    actionsRow1.add(this._timerRestartBtn, { expand: true, x_fill: true });
    section.add(actionsRow1, { x_fill: true });

    const actionsRow2 = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._timerResetBtn = this._mkBtn(_("Reset"), "pulse-desk-btn-ghost", () => this._resetCountdown(), _("Reset to full time and stop"));
    actionsRow2.add(this._timerResetBtn, { expand: true, x_fill: true });
    section.add(actionsRow2, { x_fill: true });

    return section;
  }

  _buildCustomTimeRow() {
    const wrap = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-custom-wrap" });

    const row = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-custom-row" });
    this._customEntry = new St.Entry({
      hint_text: _("7:30 or 90"),
      style_class: "pulse-desk-custom-entry",
      can_focus: true,
    });
    this._a11y(this._customEntry, _("Custom timer duration"));
    new Tooltips.Tooltip(this._customEntry, _("Type minutes, 7:30, or 1h 20m"));
    this._wireCustomEntry(this._customEntry);
    row.add(this._customEntry, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });

    this._customSetBtn = this._mkBtn(_("Set"), "pulse-desk-btn-ghost pulse-desk-custom-set", () => this._applyCustomTime(), _("Set the timer to the time you typed"));
    row.add(this._customSetBtn, { expand: false, y_align: St.Align.MIDDLE });
    wrap.add(row, { x_fill: true });

    wrap.add(
      new St.Label({
        text: _("Your time · minutes, 7:30, or 1h 20m"),
        style_class: "pulse-desk-custom-hint",
      }),
      { x_fill: true }
    );
    return wrap;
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

  // -- Countdown logic -----------------------------------------------------

  _setDurationPreset(ms) {
    if (this._countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    const set = PdCore.setCountdownDuration(this._countdown, ms);
    if (set.ok) this._countdown = set.state;
    this._countdownGen = this._countdown.generation;
    this._customDirty = false;
    this._syncCustomEntry();
    this._releaseGrab();
    this._refreshCountdownUi();
    this._refreshStatus();
  }

  _nudgeDuration(deltaMs) {
    if (this._countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    const nextMs = PdCore.adjustDurationMs(this._countdown.durationMs, deltaMs);
    const set = PdCore.setCountdownDuration(this._countdown, nextMs);
    if (set.ok) this._countdown = set.state;
    this._countdownGen = this._countdown.generation;
    this._customDirty = false;
    this._syncCustomEntry();
    this._refreshCountdownUi();
    this._refreshStatus();
  }

  _applyCustomTime() {
    if (this._destroyed) return;
    if (this._countdown.status === "running") {
      this._setStatus(_("Pause the timer before changing the time."), true);
      return;
    }
    const parsed = PdCore.parseDurationText(this._customEntry ? this._customEntry.get_text() : "");
    if (!parsed.ok) {
      this._setStatus(
        parsed.reason === "empty"
          ? _("Type a time first — try 7:30 or 90.")
          : _("Could not read that time. Try 7:30, 90, or 1h 20m."),
        true
      );
      this._focusCustomEntry();
      return;
    }
    const set = PdCore.setCountdownDuration(this._countdown, parsed.ms);
    if (set.ok) this._countdown = set.state;
    this._countdownGen = this._countdown.generation;
    this._customDirty = false;
    this._syncCustomEntry();
    this._releaseGrab();
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer set to ") + PdCore.formatDuration(this._countdown.durationMs) + ".", false, true);
  }

  _toggleCountdown() {
    if (this._countdown.status === "running") this._pauseCountdown();
    else this._startCountdown();
  }

  _startCountdown() {
    const result = PdCore.startCountdown(this._countdown, _nowMs());
    this._countdown = result.state;
    this._countdownGen = this._countdown.generation;
    this._armCountdownTick();
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer running."), false, true);
  }

  _pauseCountdown() {
    const result = PdCore.pauseCountdown(this._countdown, _nowMs());
    this._countdown = result.state;
    this._countdownGen = this._countdown.generation;
    this._clearCountdownSource();
    this._refreshCountdownUi();
    this._refreshStatus();
    if (this._countdown.status === "completed") this._onCountdownCompleted();
    else this._setStatus(_("Timer paused."), false, true);
  }

  _restartCountdown() {
    this._clearCountdownSource();
    this._countdown = PdCore.restartCountdown(this._countdown, _nowMs());
    this._countdownGen = this._countdown.generation;
    this._armCountdownTick();
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer restarted."), false, true);
  }

  _resetCountdown() {
    this._clearCountdownSource();
    this._countdown = PdCore.resetCountdown(this._countdown);
    this._countdownGen = this._countdown.generation;
    this._refreshCountdownUi();
    this._refreshStatus();
    this._setStatus(_("Timer reset."), false, true);
  }

  _armCountdownTick() {
    this._clearCountdownSource();
    if (this._destroyed || this._countdown.status !== "running") return;
    const gen = this._countdownGen;
    const poll = PdCore.countdownPollMs(this._countdown.remainingMs);
    this._countdownSourceId = Mainloop.timeout_add(poll, () => {
      if (this._destroyed || gen !== this._countdownGen) {
        this._countdownSourceId = 0;
        return false;
      }
      return this._onCountdownTick();
    });
  }

  _onCountdownTick() {
    const tick = PdCore.tickCountdown(this._countdown, _nowMs());
    this._countdown = tick.state;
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
      Main.notify(_("Pulse Timer"), _("Time is up!"));
    } catch (e) {
      /* optional */
    }
  }

  _clearCountdownSource() {
    if (this._countdownSourceId) {
      Mainloop.source_remove(this._countdownSourceId);
      this._countdownSourceId = 0;
    }
  }

  // -- Sounds --------------------------------------------------------------

  _playSound(kind) {
    if (!this._sessionSoundEnabled()) return;
    try {
      PdSound.playEvent(kind);
    } catch (e) {
      /* visuals still work */
    }
  }

  _sessionSoundEnabled() {
    return this.sound_enabled !== false;
  }

  // -- Refresh -------------------------------------------------------------

  _refreshAll() {
    this._root.width = PdCore.clampPanelWidth(this.panel_width);
    this._refreshCountdownUi();
    this._refreshStatus();
  }

  _refreshCountdownUi() {
    const cd = this._countdown;
    this._timerDisplay.set_text(PdCore.formatDuration(cd.remainingMs));
    this._timerDisplay.remove_style_class_name("pulse-desk-display-done");
    this._timerDisplay.remove_style_class_name("pulse-desk-display-paused");

    for (const chip of this._durationChips) {
      if (cd.durationMs === chip._presetMs) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
    this._syncCustomEntry();
    if (this._customEntry) {
      if (!PdCore.isPresetDuration(cd.durationMs)) this._customEntry.add_style_class_name("pulse-desk-custom-entry-active");
      else this._customEntry.remove_style_class_name("pulse-desk-custom-entry-active");
    }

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
  }

  _refreshStatus() {
    const st = this._countdown.status;
    let line = _("Ready.");
    if (st === "running") line = _("Timer running.");
    else if (st === "paused") line = _("Timer paused.");
    else if (st === "completed") line = _("Timer done.");
    this._statusText.set_text(line);
    this._statusIcon.set_text("●");
  }

  _setStatus(message, isError, isOk) {
    if (this._destroyed) return;
    this._statusText.set_text(message);
    if (this._statusSourceId) {
      Mainloop.source_remove(this._statusSourceId);
      this._statusSourceId = 0;
    }

    if (isError) {
      this._statusRow.add_style_class_name("pulse-desk-status-error");
      this._statusIcon.set_text("!");
    } else if (isOk) {
      this._statusRow.add_style_class_name("pulse-desk-status-ok");
      this._statusIcon.set_text("✓");
    } else {
      this._statusIcon.set_text("●");
    }

    this._statusSourceId = Mainloop.timeout_add(2200, () => {
      this._statusSourceId = 0;
      if (this._destroyed) return false;
      this._refreshStatus();
      return false;
    });
  }

  _syncCustomEntry() {
    if (!this._customEntry || this._customDirty) return;
    try {
      this._customEntry.set_text(PdCore.formatDuration(this._countdown.durationMs));
    } catch (e) {
      /* ignore */
    }
  }

  // -- Keyboard grab (desklets sit on the desktop layer) -------------------

  _wireCustomEntry(entry) {
    const ct = entry.clutter_text;
    ct.set_editable(true);
    ct.set_selectable(true);
    entry.set_can_focus(true);
    try {
      CinnamonEntry.addContextMenu(entry);
    } catch (e) {
      /* optional */
    }

    const onPress = (actor, event) => {
      if (event) {
        const button = event.get_button();
        if (button === 3) return Clutter.EVENT_PROPAGATE;
      }
      this._customDirty = true;
      this._lastFocusedEntry = entry;
      this._ensureGrab();
      if (global.stage.get_key_focus() !== ct) {
        try {
          ct.grab_key_focus();
        } catch (e) {
          /* ignore */
        }
      }
      return Clutter.EVENT_PROPAGATE;
    };

    entry.connect("button-press-event", onPress);
    ct.connect("button-press-event", onPress);
    ct.connect("key-focus-in", () => {
      this._lastFocusedEntry = entry;
      this._customDirty = true;
    });
    ct.connect("text-changed", () => {
      this._customDirty = true;
    });
    ct.connect("key-press-event", (actor, event) => {
      const symbol = event.get_key_symbol();
      if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
        this._applyCustomTime();
        return Clutter.EVENT_STOP;
      }
      if (symbol === Clutter.KEY_Escape) {
        this._customDirty = false;
        this._syncCustomEntry();
        this._releaseGrab();
        return Clutter.EVENT_STOP;
      }
      const mods = Cinnamon.get_event_state(event);
      const ctrl = (mods & Clutter.ModifierType.CONTROL_MASK) !== 0;
      if (ctrl && (symbol === Clutter.KEY_a || symbol === Clutter.KEY_A)) {
        const len = ct.get_text().length;
        if (len > 0) {
          ct.set_selection(0, len);
          ct.set_cursor_position(len);
        }
        return Clutter.EVENT_STOP;
      }
      return Clutter.EVENT_PROPAGATE;
    });
  }

  _focusCustomEntry() {
    if (!this._customEntry || this._destroyed) return;
    this._lastFocusedEntry = this._customEntry;
    this._ensureGrab();
    try {
      const ct = this._customEntry.clutter_text;
      ct.set_editable(true);
      ct.set_selectable(true);
      const text = this._customEntry.get_text() || "";
      if (text) {
        ct.set_selection(0, text.length);
        ct.set_cursor_position(text.length);
      }
      ct.grab_key_focus();
    } catch (e) {
      /* ignore */
    }
  }

  _ensureGrab() {
    if (this._destroyed) return false;
    if (this._grabbed) return true;
    let ok = false;
    try {
      ok = Main.pushModal(this.actor);
    } catch (e) {
      global.logWarning("[Pulse Timer] pushModal failed: " + e);
      ok = false;
    }
    if (ok) {
      this._grabbed = true;
      this._stageCaptureId = global.stage.connect("captured-event", (actor, event) =>
        this._onStageCapture(event)
      );
      if (this._lastFocusedEntry) {
        try {
          this._lastFocusedEntry.clutter_text.grab_key_focus();
        } catch (e) {
          /* ignore */
        }
      }
    } else {
      try {
        if (global.stage_input_mode !== Cinnamon.StageInputMode.FULLSCREEN) {
          global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
        }
      } catch (e) {
        /* ignore */
      }
    }
    return this._grabbed;
  }

  _releaseGrab() {
    if (this._stageCaptureId) {
      try {
        global.stage.disconnect(this._stageCaptureId);
      } catch (e) {
        /* ignore */
      }
      this._stageCaptureId = 0;
    }
    if (this._grabbed) {
      this._grabbed = false;
      try {
        Main.popModal(this.actor);
      } catch (e) {
        /* ignore */
      }
    } else {
      try {
        if (global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED) {
          global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
        }
      } catch (e) {
        /* ignore */
      }
    }
    try {
      global.stage.set_key_focus(null);
    } catch (e) {
      /* ignore */
    }
  }

  _onStageCapture(event) {
    if (!this._grabbed || this._destroyed) return Clutter.EVENT_PROPAGATE;
    if (this._menu && this._menu.isOpen) return Clutter.EVENT_PROPAGATE;
    let type;
    try {
      type = event.type();
    } catch (e) {
      return Clutter.EVENT_PROPAGATE;
    }
    if (type !== Clutter.EventType.BUTTON_PRESS) return Clutter.EVENT_PROPAGATE;
    const src = event.get_source();
    if (
      src &&
      (typeof src.is_finalized !== "function" || !src.is_finalized()) &&
      this._root &&
      this._root.contains(src)
    ) {
      return Clutter.EVENT_PROPAGATE;
    }
    this._releaseGrab();
    return Clutter.EVENT_STOP;
  }

  // -- Context Menu --------------------------------------------------------

  _buildContextMenu() {
    const add = (label, cb) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect("activate", () => {
        if (this._destroyed) return;
        cb();
      });
      this._menu.addMenuItem(item);
    };

    if (this._countdown.status === "running") {
      add(_("Pause"), () => this._pauseCountdown());
    } else {
      add(_("Start"), () => this._startCountdown());
    }
    add(_("Restart"), () => this._restartCountdown());
    add(_("Reset"), () => this._resetCountdown());
    this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    add(_("Sound toggle"), () => {
      this.sound_enabled = !this.sound_enabled;
      try {
        this._settings.setValue("sound_enabled", this.sound_enabled);
      } catch (e) {
        /* ignore */
      }
      this._refreshStatus();
    });
  }

  // -- Teardown ------------------------------------------------------------

  on_desklet_removed() {
    this._destroyed = true;
    this._clearCountdownSource();
    if (this._statusSourceId) {
      Mainloop.source_remove(this._statusSourceId);
      this._statusSourceId = 0;
    }
    this._countdownGen += 1;
    this._releaseGrab();
  }
}

function main(metadata, deskletId) {
  return new PulseTimerDesklet(metadata, deskletId);
}

