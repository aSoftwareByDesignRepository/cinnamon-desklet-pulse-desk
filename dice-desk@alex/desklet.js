/*
 * Pulse Dice Desklet — Cinnamon desklet (dice only).
 *
 * Copyright (C) 2026 Alexander Mäule
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Tooltips = imports.ui.tooltips;
const Main = imports.ui.main;

const UUID = "dice-desk@alex";

let PdCore = null;

function _ensureCore(metadata) {
  if (PdCore) return PdCore;
  if (!metadata || !metadata.path) throw new Error("Pulse Dice: missing metadata.path");
  imports.searchPath.unshift(metadata.path + "/../pulse-desk@alex");
  PdCore = imports.pd_core;
  return PdCore;
}

class PulseDiceDesklet extends Desklet.Desklet {
  constructor(metadata, deskletId) {
    super(metadata, deskletId);
    _ensureCore(metadata);

    this._destroyed = false;
    this.panel_width = PdCore.LIMITS.panelDefaultWidth;

    this.dice_set = "1, 2, 3, 4, 5, 6";
    this.dice_count = PdCore.LIMITS.diceCountDefault;
    this.sound_enabled = true;

    this.lastRolls = null;

    this._diceSetSanitized = PdCore.defaultDiceSet();
    this._session = {
      diceSet: this._diceSetSanitized,
      diceCount: this.dice_count,
      lastRolls: null,
    };

    this._bindSettings();
    this.setHeader(_("Pulse Dice"));
    this._buildUi();
    this._buildContextMenu();
    this._applySettingsToSession({ resetUi: true });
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
    bind("dice_set", () => this._onDiceSetChanged());
    bind("dice_count", () => this._onDiceCountChanged());
    bind("sound_enabled", () => this._refreshStatus());
  }

  _onWidthChanged() {
    const w = PdCore.clampPanelWidth(this.panel_width);
    this.panel_width = w;
    if (this._root) this._root.width = w;
  }

  _onDiceSetChanged() {
    const parsed = PdCore.sanitizeDiceSet(this.dice_set);
    if (!parsed.ok) {
      this._setStatus(_("Dice set invalid — keeping previous numbers."), true);
      return;
    }
    this._session.diceSet = parsed.values;
    this._refreshDiceSetUi();
    this._refreshStatus();
  }

  _onDiceCountChanged() {
    const n = PdCore.clampDiceCount(this.dice_count);
    this._session.diceCount = n;
    this.dice_count = n;
    this._refreshDiceCountChips();
    this._refreshDiceHint();
    this._refreshStatus();
  }

  _applySettingsToSession(opts) {
    this.panel_width = PdCore.clampPanelWidth(this.panel_width);
    this.sound_enabled = this.sound_enabled !== false;

    const parsed = PdCore.sanitizeDiceSet(this.dice_set);
    this._session.diceSet = parsed.ok ? parsed.values : PdCore.defaultDiceSet();
    this._session.diceCount = PdCore.clampDiceCount(this.dice_count);
    this.dice_count = this._session.diceCount;

    if (opts && opts.resetUi) {
      this._refreshDiceSetUi();
      this._refreshDiceCountChips();
      this._refreshDiceHint();
      this._applyDiceResultUi(null, null);
    }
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
    header.add(new St.Label({ text: _("Pulse Dice"), style_class: "pulse-desk-title" }));
    header.add(new St.Label({ text: _("Roll multiple dice at once"), style_class: "pulse-desk-subtitle" }));
    this._root.add(header, { x_fill: true });

    this._root.add(this._buildDiceSection(), { x_fill: true });
    this._root.add(this._buildStatusRow(), { x_fill: true });

    this.setContent(this._root);
  }

  _buildDiceSection() {
    const section = new St.BoxLayout({ vertical: true, style_class: "pulse-desk-section pulse-desk-section-dice" });
    section.add(new St.Label({ text: _("DICE"), style_class: "pulse-desk-section-label" }));

    this._diceResult = new St.Label({ text: _("—"), style_class: "pulse-desk-dice-result pulse-desk-dice-result-empty" });
    section.add(this._diceResult, { x_fill: true, x_align: St.Align.MIDDLE });

    this._diceSumLabel = new St.Label({ text: "", style_class: "pulse-desk-dice-sum" });
    section.add(this._diceSumLabel, { x_fill: true, x_align: St.Align.MIDDLE });

    this._diceCountHint = new St.Label({ text: _("How many dice?"), style_class: "pulse-desk-hint" });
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

    const stepper = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-stepper" });
    const minus = new St.Button({ label: "−", style_class: "pulse-desk-step-btn", can_focus: true });
    const plus = new St.Button({ label: "+", style_class: "pulse-desk-step-btn", can_focus: true });
    minus.connect("clicked", () => this._nudgeDiceCount(-1));
    plus.connect("clicked", () => this._nudgeDiceCount(1));
    stepper.add(minus, { expand: false });
    stepper.add(plus, { expand: false });
    section.add(stepper, { x_fill: false, x_align: St.Align.MIDDLE });

    this._diceSetLabel = new St.Label({ text: PdCore.diceSetToString(this._session.diceSet), style_class: "pulse-desk-hint" });
    section.add(this._diceSetLabel, { x_fill: true });

    const rollBtn = this._mkBtn(_("Roll"), "pulse-desk-btn-success", () => this._rollDice(), _("Roll dice"));
    section.add(rollBtn, { x_fill: true });

    return section;
  }

  _buildStatusRow() {
    const row = new St.BoxLayout({ vertical: false, style_class: "pulse-desk-status-row" });
    this._statusIcon = new St.Label({ text: "●", style_class: "pulse-desk-status-icon" });
    this._statusText = new St.Label({ text: _("Ready."), style_class: "pulse-desk-status-text" });
    row.add(this._statusIcon, { expand: false, y_align: St.Align.MIDDLE });
    row.add(this._statusText, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });
    this._statusRow = row;
    return row;
  }

  _setDiceCount(n) {
    const next = PdCore.clampDiceCount(n);
    this._session.diceCount = next;
    this.dice_count = next;
    try {
      this._settings.setValue("dice_count", next);
    } catch (e) {
      /* ignore */
    }
    this._refreshDiceCountChips();
    this._refreshDiceHint();
    this._refreshStatus();
  }

  _nudgeDiceCount(delta) {
    this._setDiceCount(this._session.diceCount + delta);
  }

  _refreshDiceSetUi() {
    if (this._diceSetLabel) this._diceSetLabel.set_text(PdCore.diceSetToString(this._session.diceSet));
  }

  _refreshDiceCountChips() {
    const cur = PdCore.clampDiceCount(this._session.diceCount);
    for (const chip of this._diceCountChips || []) {
      if (chip._diceCount === cur) chip.add_style_class_name("pulse-desk-chip-active");
      else chip.remove_style_class_name("pulse-desk-chip-active");
    }
  }

  _refreshDiceHint() {
    if (!this._diceCountHint) return;
    const n = PdCore.clampDiceCount(this._session.diceCount);
    this._diceCountHint.set_text(n === 1 ? _("Rolling 1 die") : _("Rolling ") + n + " " + _("dice"));
  }

  _applyDiceResultUi(values, sum) {
    if (!values || !values.length) {
      this._diceResult.set_text(_("—"));
      this._diceResult.add_style_class_name("pulse-desk-dice-result-empty");
      this._diceSumLabel.set_text("");
      this._diceSumLabel.hide();
      return;
    }
    const faces = PdCore.formatRollFaces(values);
    this._diceResult.set_text(faces);
    this._diceResult.remove_style_class_name("pulse-desk-dice-result-empty");
    if (values.length > 1) {
      this._diceSumLabel.set_text(_("Sum") + " " + sum);
      this._diceSumLabel.show();
    } else {
      this._diceSumLabel.set_text("");
      this._diceSumLabel.hide();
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
    this.lastRolls = this._session.lastRolls;
    this._applyDiceResultUi(result.values, result.sum);
    this._refreshStatus();
    this._setStatus(PdCore.formatRollSummary(result.values) + ".", false, true);
    this._playSound("roll");
  }

  _refreshDiceUi() {
    this._refreshDiceSetUi();
    this._refreshDiceCountChips();
    this._refreshDiceHint();
    if (this._session.lastRolls && this._session.lastRolls.length) {
      let sum = 0;
      for (const v of this._session.lastRolls) sum += v;
      this._applyDiceResultUi(this._session.lastRolls, sum);
    } else {
      this._applyDiceResultUi(null, null);
    }
  }

  _refreshAll() {
    this._root.width = PdCore.clampPanelWidth(this.panel_width);
    this._refreshDiceUi();
    this._refreshStatus();
  }

  _refreshStatus() {
    if (!this._statusText) return;
    if (!this._session.lastRolls) this._statusText.set_text(_("Ready."));
    else this._statusText.set_text(PdCore.formatRollSummary(this._session.lastRolls) + ".");
  }

  _setStatus(message, isError, isOk) {
    if (this._destroyed) return;
    this._statusText.set_text(message);
    if (isError) this._statusRow.add_style_class_name("pulse-desk-status-error");
    if (isOk) this._statusRow.add_style_class_name("pulse-desk-status-ok");
  }

  _playSound(kind) {
    if (this.sound_enabled === false) return;
    let id = "dialog-information";
    if (kind === "roll") id = "dialog-information";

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
      /* ignore */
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

    add(_("Roll"), () => this._rollDice());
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

  on_desklet_removed() {
    this._destroyed = true;
  }
}

function main(metadata, deskletId) {
  return new PulseDiceDesklet(metadata, deskletId);
}

