/*
 * Pulse Metronome Desklet — Cinnamon desklet (metronome only).
 *
 * Copyright (C) 2026 Alexander Mäule
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;

const UUID = "metronome-desk@alex";

let PdCore = null;

function _ensureCore(metadata) {
  if (PdCore) return PdCore;
  if (!metadata || !metadata.path) throw new Error("Pulse Metronome: missing metadata.path");
  imports.searchPath.unshift(metadata.path + "/../pulse-desk@alex");
  PdCore = imports.pd_core;
  return PdCore;
}

function _nowMs() {
  return GLib.get_monotonic_time() / 1000;
}

class PulseMetronomeDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this._metronomeSourceId = 0;
    this._flashSourceId = 0;
    this._statusSourceId = 0;
    this._metronomeGen = 0;

    this.panel_width = PdCore.LIMITS.panelDefaultWidth;
    this.default_bpm = PdCore.LIMITS.bpmDefault;
    this.beats_per_measure = PdCore.LIMITS.beatsPerMeasureDefault;
    this.sound_enabled = true;
    this.flash_beat = true;
    this.uniform_tones = false;

    this._metronome = PdCore.createMetronome(this.default_bpm, this.beats_per_measure);

    this._bindSettings();
    this.setHeader(_("Pulse Metronome"));
    this._buildUi();
    this._buildContextMenu();
    this._refreshAll();
  }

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
    bind("default_bpm", () => this._onBpmChanged());
    bind("beats_per_measure", () => this._onBeatsChanged());
    bind("sound_enabled", () => this._refreshStatus());
    bind("flash_beat");
    bind("uniform_tones", () => this._refreshStatus());
  }

  _onWidthChanged() {
    const w = PdCore.clampPanelWidth(this.panel_width);
    this.panel_width = w;
    if (this._root) this._root.width = w;
  }

  _onBpmChanged() {
    this._metronome = PdCore.setMetronomeBpm(this._metronome, this.default_bpm);
    if (this._metronome.status === "running") this._armMetronomeTick();
    this._refreshMetronomeUi();
    this._refreshStatus();
  }

  _onBeatsChanged() {
    this._metronome = PdCore.setMetronomeBeatsPerMeasure(this._metronome, this.beats_per_measure);
    this._rebuildBeatDots();
    if (this._metronome.status === "running") this._armMetronomeTick();
    this._refreshMetronomeUi();
    this._refreshStatus();
  }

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
    this._root = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-root" });
    this._root.width = PdCore.clampPanelWidth(this.panel_width);

    const header = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-header" });
    header.add(new St.Label({ text: _("Pulse Metronome"), style_class: "pulse-desk-title" }));
    header.add(new St.Label({ text: _("Timer-independent beat"), style_class: "pulse-desk-subtitle" }));
    this._root.add(header, { x_fill: true });

    this._root.add(this._buildMetronomeSection(), { x_fill: true });
    this._root.add(this._buildStatusRow(), { x_fill: true });

    this.setContent(this._root);
  }

  _buildMetronomeSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-beat",
    });
    section.add(new St.Label({ text: _("BEAT"), style_class: "pulse-desk-section-label" }));

    this._bpmDisplay = new St.Label({ text: String(this._metronome.bpm), style_class: "pulse-desk-beat-display" });
    this._a11y(this._bpmDisplay, _("Beats per minute"));
    section.add(this._bpmDisplay, { x_fill: true, x_align: St.Align.MIDDLE });

    this._beatHint = new St.Label({ text: _("Metronome stopped"), style_class: "pulse-desk-hint" });
    section.add(this._beatHint, { x_fill: true });

    this._dotsRow = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-dots", x_align: St.Align.MIDDLE });
    section.add(this._dotsRow, { x_fill: false, x_align: St.Align.MIDDLE });
    this._beatDots = [];
    this._rebuildBeatDots();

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
    const minus = new St.Button({ label: "−", style_class: "pulse-desk-step-btn", can_focus: true });
    new Tooltips.Tooltip(minus, _("Slower by 1 BPM"));
    minus.connect("clicked", () => this._nudgeBpm(-1));
    const plus = new St.Button({ label: "+", style_class: "pulse-desk-step-btn", can_focus: true });
    new Tooltips.Tooltip(plus, _("Faster by 1 BPM"));
    plus.connect("clicked", () => this._nudgeBpm(1));
    stepper.add(minus, { expand: false });
    stepper.add(plus, { expand: false });
    section.add(stepper, { x_fill: false, x_align: St.Align.MIDDLE });

    this._metroPrimaryBtn = this._mkBtn(
      _("Start beat"),
      "pulse-desk-btn-warning",
      () => this._toggleMetronome(),
      _("Start or stop the metronome")
    );
    section.add(this._metroPrimaryBtn, { x_fill: true });

    return section;
  }

  _rebuildBeatDots() {
    if (!this._dotsRow) return;
    this._dotsRow.destroy_all_children();
    this._beatDots = [];
    const n = PdCore.clampBeatsPerMeasure(this._metronome.beatsPerMeasure);
    for (let i = 0; i < n; i++) {
      const dot = new St.Bin({ style_class: "pulse-desk-dot" });
      this._a11y(dot, _("Beat ") + (i + 1));
      this._dotsRow.add(dot, { expand: false });
      this._beatDots.push(dot);
    }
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

  _setBpmPreset(bpm) {
    this._metronome = PdCore.setMetronomeBpm(this._metronome, bpm);
    this._refreshMetronomeUi();
    this._refreshStatus();
    if (this._metronome.status === "running") this._armMetronomeTick();
  }

  _nudgeBpm(delta) {
    const next = PdCore.adjustBpm(this._metronome.bpm, delta);
    this._metronome = PdCore.setMetronomeBpm(this._metronome, next);
    this._refreshMetronomeUi();
    this._refreshStatus();
    if (this._metronome.status === "running") this._armMetronomeTick();
  }

  _toggleMetronome() {
    if (this._metronome.status === "running") this._stopMetronome();
    else this._startMetronome();
  }

  _startMetronome() {
    const result = PdCore.startMetronome(this._metronome, _nowMs());
    this._metronome = result.state;
    this._metronomeGen = this._metronome.generation;
    this._armMetronomeTick();
    this._refreshMetronomeUi();
    this._refreshStatus();
    this._setStatus(_("Metronome running."), false, true);
  }

  _stopMetronome() {
    const result = PdCore.stopMetronome(this._metronome);
    this._metronome = result.state;
    this._metronomeGen = this._metronome.generation;
    this._clearMetronomeSource();
    this._clearBeatFlash();
    this._refreshMetronomeUi();
    this._refreshStatus();
    this._setStatus(_("Metronome stopped."), false, true);
  }

  _armMetronomeTick() {
    this._clearMetronomeSource();
    if (this._destroyed || this._metronome.status !== "running") return;
    const gen = this._metronomeGen;
    const wait = PdCore.msUntilNextBeat(this._metronome, _nowMs()) || 1;
    this._metronomeSourceId = Mainloop.timeout_add(wait, () => {
      if (this._destroyed || gen !== this._metronomeGen) {
        this._metronomeSourceId = 0;
        return false;
      }
      return this._onMetronomeTick();
    });
  }

  _onMetronomeTick() {
    const tick = PdCore.tickMetronome(this._metronome, _nowMs());
    this._metronome = tick.state;
    for (const beat of tick.fired) this._onBeat(beat);

    this._refreshMetronomeUi();
    this._refreshStatus();

    if (this._metronome.status !== "running") {
      this._metronomeSourceId = 0;
      return false;
    }
    this._metronomeSourceId = 0;
    this._armMetronomeTick();
    return false;
  }

  _onBeat(beat) {
    if (this.flash_beat !== false) this._flashBeat(beat);
    const kind = PdCore.metronomeSoundKind(beat, this.uniform_tones);
    this._playSound(kind);
    this._beatHint.set_text(
      _("Beat ") +
        beat.measureBeat +
        "/" +
        this._metronome.beatsPerMeasure +
        (beat.accent && !this.uniform_tones ? " · " + _("accent") : "")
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

  _playSound(kind) {
    if (this.sound_enabled === false) return;
    let id = "bell";
    if (kind === "click") id = "dialog-information";
    else if (kind === "accent") id = "message-new-instant";
    else if (kind === "complete") id = "complete";

    const oggPath = "/usr/share/sounds/freedesktop/stereo/" + id + ".oga";
    const wavPath = "/usr/share/sounds/freedesktop/stereo/" + id + ".wav";
    const cmd =
      "sh -lc " +
      GLib.shell_quote(
        "paplay " +
          GLib.shell_quote(oggPath) +
          " >/dev/null 2>&1 || " +
          "pw-play " +
          GLib.shell_quote(oggPath) +
          " >/dev/null 2>&1 || " +
          "aplay -q " +
          GLib.shell_quote(wavPath) +
          " >/dev/null 2>&1 || " +
          "canberra-gtk-play -i " +
          GLib.shell_quote(id) +
          " >/dev/null 2>&1"
      );

    try {
      GLib.spawn_command_line_async(cmd);
    } catch (e) {
      /* optional */
    }
  }

  _refreshAll() {
    if (!this._root) return;
    this._root.width = PdCore.clampPanelWidth(this.panel_width);
    this._rebuildBeatDots();
    this._refreshMetronomeUi();
    this._refreshStatus();
  }

  _refreshMetronomeUi() {
    const m = this._metronome;
    this._bpmDisplay.set_text(String(m.bpm));

    if (m.status === "running") {
      this._metroPrimaryBtn.set_label(_("Stop beat"));
      this._beatHint.set_text(this.uniform_tones ? _("Running (uniform tones)") : _("Running at ") + m.bpm + " " + _("BPM"));
    } else {
      this._metroPrimaryBtn.set_label(_("Start beat"));
      this._beatHint.set_text(_("Metronome stopped"));
    }

    for (const chip of this._bpmChips || []) {
      if (m.bpm === chip._presetBpm) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
  }

  _refreshStatus() {
    let line = _("Ready.");
    if (this._metronome.status === "running") line = _("Beat ") + this._metronome.bpm + " BPM";
    this._statusText.set_text(line);
    this._statusIcon.set_text("●");
  }

  _setStatus(message /*, isError, isOk */) {
    if (this._destroyed) return;
    this._statusText.set_text(message);
  }

  _buildContextMenu() {
    const add = (label, cb) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect("activate", () => {
        if (this._destroyed) return;
        cb();
      });
      this._menu.addMenuItem(item);
    };

    add(_("Start/Stop"), () => this._toggleMetronome());
    add(_("Sound"), () => {
      this.sound_enabled = !this.sound_enabled;
      try {
        this._settings.setValue("sound_enabled", this.sound_enabled);
      } catch (e) {
        /* ignore */
      }
      this._refreshStatus();
    });
  }

  on_desklet_removed() {
    this._destroyed = true;
    this._clearMetronomeSource();
    this._clearFlashSource();
    if (this._statusSourceId) Mainloop.source_remove(this._statusSourceId);
    this._metronomeGen += 1;
  }
}

function main(metadata, deskletId) {
  return new PulseMetronomeDesklet(metadata, deskletId);
}

