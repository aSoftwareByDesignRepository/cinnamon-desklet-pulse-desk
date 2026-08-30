/*
 * Pulse Tuner Desklet — Cinnamon desklet (guitar reference tones).
 *
 * Plays equal-temperament sine tones for common guitar tunings.
 * Tone generation uses ffmpeg; playback uses paplay / pw-play / aplay.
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

const UUID = "tuner-desk@alex";
const TONE_CACHE_DIR = GLib.get_tmp_dir() + "/pulse-tuner-desk-alex";
const TONE_TAG = "pulse-tuner-tone";

let PdCore = null;
let PdSound = null;

function _ensureCore(metadata) {
  if (PdCore) return PdCore;
  if (!metadata || !metadata.path) throw new Error("Pulse Tuner: missing metadata.path");
  imports.searchPath.unshift(metadata.path + "/../pulse-desk@alex");
  PdCore = imports.pd_core;
  PdSound = imports.pd_sound;
  return PdCore;
}

class PulseTunerDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this._toneDoneSourceId = 0;
    this._playAllSourceId = 0;
    this._playAllIndex = -1;
    this._toneGen = 0;

    this.panel_width = PdCore.LIMITS.panelDefaultWidth;
    this.default_tuning = PdCore.DEFAULT_TUNING_ID;
    this.concert_pitch_hz = PdCore.LIMITS.concertPitchDefault;
    this.tone_duration_ms = PdCore.LIMITS.toneDurationMsDefault;
    this.sound_enabled = true;

    this._tuner = PdCore.createTuner({
      tuningId: this.default_tuning,
      concertPitchHz: this.concert_pitch_hz,
      toneDurationMs: this.tone_duration_ms,
    });

    this._bindSettings();
    this.setHeader(_("Pulse Tuner"));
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
    bind("default_tuning", () => this._onTuningSettingChanged());
    bind("concert_pitch_hz", () => this._onPitchChanged());
    bind("tone_duration_ms", () => {
      this._tuner.toneDurationMs = PdCore.clampToneDurationMs(this.tone_duration_ms);
    });
    bind("sound_enabled", () => this._refreshStatus());
  }

  _onWidthChanged() {
    const w = PdCore.clampPanelWidth(this.panel_width);
    this.panel_width = w;
    if (this._root) this._root.width = w;
  }

  _onTuningSettingChanged() {
    this._stopTone();
    this._tuner = PdCore.setTunerTuning(this._tuner, this.default_tuning);
    this._rebuildStringChips();
    this._refreshTunerUi();
    this._refreshStatus();
  }

  _onPitchChanged() {
    this._stopTone();
    this._tuner = PdCore.setTunerConcertPitch(this._tuner, this.concert_pitch_hz);
    this._refreshTunerUi();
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
    header.add(new St.Label({ text: _("Pulse Tuner"), style_class: "pulse-desk-title" }));
    header.add(new St.Label({ text: _("Guitar reference tones"), style_class: "pulse-desk-subtitle" }));
    this._root.add(header, { x_fill: true });

    this._root.add(this._buildTunerSection(), { x_fill: true });
    this._root.add(this._buildStatusRow(), { x_fill: true });

    this.setContent(this._root);
  }

  _buildTunerSection() {
    const section = new St.BoxLayout({
      vertical: true,
      style_class: "pulse-desk-section pulse-desk-section-tune",
    });
    section.add(new St.Label({ text: _("TUNE"), style_class: "pulse-desk-section-label" }));

    this._noteDisplay = new St.Label({ text: "E2", style_class: "pulse-desk-note-display" });
    this._a11y(this._noteDisplay, _("Selected note"));
    section.add(this._noteDisplay, { x_fill: true, x_align: St.Align.MIDDLE });

    this._noteHint = new St.Label({ text: _("Pick a string"), style_class: "pulse-desk-hint" });
    section.add(this._noteHint, { x_fill: true });

    const tuningRows = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-dice-count-rows" });
    const tuningTop = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    const tuningBottom = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    this._tuningChips = [];
    const tunings = PdCore.listGuitarTunings();
    const mid = Math.ceil(tunings.length / 2);
    for (let i = 0; i < tunings.length; i++) {
      const t = tunings[i];
      const chip = this._mkChip(
        t.label,
        () => this._setTuning(t.id),
        _("Use ") + t.label + " (" + t.shortLabel + ")",
        "pulse-desk-chip-tune"
      );
      chip._tuningId = t.id;
      this._tuningChips.push(chip);
      if (i < mid) tuningTop.add(chip, { expand: true, x_fill: true });
      else tuningBottom.add(chip, { expand: true, x_fill: true });
    }
    tuningRows.add(tuningTop, { x_fill: true });
    tuningRows.add(tuningBottom, { x_fill: true });
    section.add(tuningRows, { x_fill: true });

    this._stringRow = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-chip-row" });
    this._stringChips = [];
    section.add(this._stringRow, { x_fill: true });
    this._rebuildStringChips();

    const pitchRow = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const minus = new St.Button({ label: "A4−", style_class: "pulse-desk-step-btn", can_focus: true });
    new Tooltips.Tooltip(minus, _("Lower concert pitch by 1 Hz"));
    minus.connect("clicked", () => this._nudgePitch(-1));
    this._pitchLabel = new St.Button({
      label: "A4 440",
      style_class: "pulse-desk-step-btn",
      can_focus: true,
    });
    new Tooltips.Tooltip(this._pitchLabel, _("Reset concert pitch to 440 Hz"));
    this._pitchLabel.connect("clicked", () => this._setPitch(440));
    const plus = new St.Button({ label: "A4+", style_class: "pulse-desk-step-btn", can_focus: true });
    new Tooltips.Tooltip(plus, _("Raise concert pitch by 1 Hz"));
    plus.connect("clicked", () => this._nudgePitch(1));
    pitchRow.add(minus, { expand: false });
    pitchRow.add(this._pitchLabel, { expand: true, x_fill: true });
    pitchRow.add(plus, { expand: false });
    section.add(pitchRow, { x_fill: true });

    const actions = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-actions" });
    this._playBtn = this._mkBtn(
      _("Play tone"),
      "pulse-desk-btn-primary",
      () => this._playSelected(),
      _("Play the selected string reference tone")
    );
    this._playAllBtn = this._mkBtn(
      _("Play all"),
      "pulse-desk-btn-ghost",
      () => this._playAll(),
      _("Play every string low to high")
    );
    this._stopBtn = this._mkBtn(_("Stop"), "pulse-desk-btn-ghost", () => this._stopTone(), _("Stop playback"));
    actions.add(this._playBtn, { expand: true, x_fill: true });
    actions.add(this._playAllBtn, { expand: true, x_fill: true });
    actions.add(this._stopBtn, { expand: true, x_fill: true });
    section.add(actions, { x_fill: true });

    return section;
  }

  _rebuildStringChips() {
    if (!this._stringRow) return;
    this._stringRow.destroy_all_children();
    this._stringChips = [];
    const pack = PdCore.guitarStringsForTuning(this._tuner.tuningId, this._tuner.concertPitchHz);
    for (const s of pack.strings) {
      const chip = this._mkChip(
        s.chipLabel,
        () => this._selectAndPlay(s.stringNumber),
        _("String ") + s.stringNumber + " · " + s.name + " · " + s.displayHz,
        "pulse-desk-chip-string pulse-desk-chip-tune"
      );
      chip._stringNumber = s.stringNumber;
      this._stringChips.push(chip);
      this._stringRow.add(chip, { expand: true, x_fill: true });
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

  _setTuning(id) {
    this._stopTone();
    this._tuner = PdCore.setTunerTuning(this._tuner, id);
    this.default_tuning = this._tuner.tuningId;
    try {
      this._settings.setValue("default_tuning", this._tuner.tuningId);
    } catch (e) {
      /* ignore */
    }
    this._rebuildStringChips();
    this._refreshTunerUi();
    this._refreshStatus();
  }

  _setPitch(hz) {
    this._stopTone();
    this._tuner = PdCore.setTunerConcertPitch(this._tuner, hz);
    this.concert_pitch_hz = this._tuner.concertPitchHz;
    try {
      this._settings.setValue("concert_pitch_hz", this._tuner.concertPitchHz);
    } catch (e) {
      /* ignore */
    }
    this._rebuildStringChips();
    this._refreshTunerUi();
    this._refreshStatus();
  }

  _nudgePitch(delta) {
    this._setPitch(this._tuner.concertPitchHz + delta);
  }

  _selectAndPlay(stringNumber) {
    this._tuner = PdCore.setTunerSelectedString(this._tuner, stringNumber);
    this._refreshTunerUi();
    this._playSelected();
  }

  _playSelected() {
    const sel = PdCore.selectedGuitarString(this._tuner);
    if (!sel) return;
    this._clearPlayAll();
    this._playTone(sel);
  }

  _playAll() {
    this._clearPlayAll();
    const pack = PdCore.guitarStringsForTuning(this._tuner.tuningId, this._tuner.concertPitchHz);
    if (!pack.strings.length) return;
    this._playAllIndex = 0;
    this._playAllNext(pack.strings);
  }

  _playAllNext(strings) {
    if (this._destroyed || this._playAllIndex < 0 || this._playAllIndex >= strings.length) {
      this._clearPlayAll();
      this._stopToneVisual();
      return;
    }
    const s = strings[this._playAllIndex];
    this._tuner = PdCore.setTunerSelectedString(this._tuner, s.stringNumber);
    this._refreshTunerUi();
    this._playTone(s, () => {
      if (this._destroyed || this._playAllIndex < 0) return;
      this._playAllIndex += 1;
      const gapMs = 280;
      this._playAllSourceId = Mainloop.timeout_add(gapMs, () => {
        this._playAllSourceId = 0;
        this._playAllNext(strings);
        return false;
      });
    });
  }

  _playTone(stringDesc, onDone) {
    if (this.sound_enabled === false) {
      this._setStatus(_("Sound is off — enable it in settings."), true);
      if (onDone) onDone();
      return;
    }

    this._killPlayback();
    this._toneGen += 1;
    const gen = this._toneGen;
    const durMs = PdCore.clampToneDurationMs(this._tuner.toneDurationMs);
    const hz = Math.round(stringDesc.hz * 100) / 100;

    this._tuner = PdCore.setTunerPlaying(this._tuner, true);
    this._refreshTunerUi();
    this._refreshStatus();
    this._setStatus(_("Playing ") + stringDesc.name + " · " + stringDesc.displayHz, false, true);

    let started = false;
    try {
      started = PdSound.playSine(hz, durMs, {
        cacheDir: TONE_CACHE_DIR,
        tag: TONE_TAG,
        scriptDir: this.metadata.path + "/../pulse-desk@alex",
      });
    } catch (e) {
      started = false;
    }

    if (!started) {
      this._tuner = PdCore.setTunerPlaying(this._tuner, false);
      this._refreshTunerUi();
      this._setStatus(_("Could not play tone."), true);
      if (onDone) onDone();
      return;
    }

    this._clearToneDoneSource();
    this._toneDoneSourceId = Mainloop.timeout_add(durMs + 80, () => {
      this._toneDoneSourceId = 0;
      if (this._destroyed || gen !== this._toneGen) return false;
      this._tuner = PdCore.setTunerPlaying(this._tuner, false);
      this._refreshTunerUi();
      this._refreshStatus();
      if (onDone) onDone();
      return false;
    });
  }

  _stopTone() {
    this._clearPlayAll();
    this._killPlayback();
    this._toneGen += 1;
    this._clearToneDoneSource();
    this._stopToneVisual();
  }

  _stopToneVisual() {
    this._tuner = PdCore.setTunerPlaying(this._tuner, false);
    this._refreshTunerUi();
    this._refreshStatus();
    this._setStatus(_("Stopped."), false, true);
  }

  _killPlayback() {
    try {
      PdSound.stopMatching(TONE_TAG);
    } catch (e) {
      /* optional */
    }
  }

  _clearToneDoneSource() {
    if (this._toneDoneSourceId) {
      Mainloop.source_remove(this._toneDoneSourceId);
      this._toneDoneSourceId = 0;
    }
  }

  _clearPlayAll() {
    this._playAllIndex = -1;
    if (this._playAllSourceId) {
      Mainloop.source_remove(this._playAllSourceId);
      this._playAllSourceId = 0;
    }
  }

  _refreshAll() {
    if (!this._root) return;
    this._root.width = PdCore.clampPanelWidth(this.panel_width);
    this._tuner = PdCore.createTuner({
      tuningId: this.default_tuning,
      concertPitchHz: this.concert_pitch_hz,
      toneDurationMs: this.tone_duration_ms,
      selectedStringNumber: this._tuner.selectedStringNumber,
    });
    this._rebuildStringChips();
    this._refreshTunerUi();
    this._refreshStatus();
  }

  _refreshTunerUi() {
    const sel = PdCore.selectedGuitarString(this._tuner);
    const pack = PdCore.guitarStringsForTuning(this._tuner.tuningId, this._tuner.concertPitchHz);

    if (sel) {
      this._noteDisplay.set_text(sel.name);
      this._noteHint.set_text(
        _("String ") +
          sel.stringNumber +
          " · " +
          sel.displayHz +
          " · " +
          pack.shortLabel +
          " · A4=" +
          pack.concertPitchHz
      );
    } else {
      this._noteDisplay.set_text("—");
      this._noteHint.set_text(_("Pick a string"));
    }

    if (this._tuner.playing) this._noteDisplay.add_style_class_name("pulse-desk-note-playing");
    else this._noteDisplay.remove_style_class_name("pulse-desk-note-playing");

    this._pitchLabel.set_label("A4 " + String(this._tuner.concertPitchHz));

    for (const chip of this._tuningChips || []) {
      if (chip._tuningId === this._tuner.tuningId) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
    for (const chip of this._stringChips || []) {
      if (chip._stringNumber === this._tuner.selectedStringNumber)
        chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }

    this._playBtn.set_label(this._tuner.playing ? _("Playing…") : _("Play tone"));
  }

  _refreshStatus() {
    this._statusText.set_text(PdCore.tunerStatusLine(this._tuner));
    this._statusIcon.set_text("●");
    if (this._statusRow) {
      this._statusRow.remove_style_class_name("pulse-desk-status-error");
      this._statusRow.remove_style_class_name("pulse-desk-status-ok");
    }
  }

  _setStatus(message, isError, isOk) {
    if (this._destroyed) return;
    this._statusText.set_text(message);
    if (this._statusRow) {
      this._statusRow.remove_style_class_name("pulse-desk-status-error");
      this._statusRow.remove_style_class_name("pulse-desk-status-ok");
      if (isError) this._statusRow.add_style_class_name("pulse-desk-status-error");
      else if (isOk) this._statusRow.add_style_class_name("pulse-desk-status-ok");
    }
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

    add(_("Play tone"), () => this._playSelected());
    add(_("Play all strings"), () => this._playAll());
    add(_("Stop"), () => this._stopTone());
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
    this._clearPlayAll();
    this._clearToneDoneSource();
    this._killPlayback();
    this._toneGen += 1;
  }
}

function main(metadata, deskletId) {
  return new PulseTunerDesklet(metadata, deskletId);
}
