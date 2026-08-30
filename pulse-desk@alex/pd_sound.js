/*
 * Pulse Desk — sound playback for Cinnamon (GJS).
 *
 * Do not spawn a login shell (`sh -lc`): that sources ~/.profile and can
 * abort before paplay runs. Play files with Gio.Subprocess instead.
 *
 * Copyright (C) 2026 Alexander Mäule
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;

var FREEDESKTOP_STEREO = "/usr/share/sounds/freedesktop/stereo/";

var EVENT_FILES = {
  click: "dialog-information.oga",
  roll: "dialog-information.oga",
  accent: "message-new-instant.oga",
  complete: "complete.oga",
  bell: "bell.oga",
};

var _liveProcs = [];

function _reap(proc, result) {
  try {
    proc.wait_finish(result);
  } catch (e) {
    /* ignore */
  }
  var i = _liveProcs.indexOf(proc);
  if (i >= 0) _liveProcs.splice(i, 1);
}

function _trySpawn(argv) {
  try {
    var proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    _liveProcs.push(proc);
    proc.wait_async(null, _reap);
    return true;
  } catch (e) {
    return false;
  }
}

function _program(name) {
  try {
    return GLib.find_program_in_path(name);
  } catch (e) {
    return null;
  }
}

function fileExists(path) {
  if (!path) return false;
  try {
    return Gio.File.new_for_path(path).query_exists(null);
  } catch (e) {
    return false;
  }
}

function playFile(path) {
  if (!fileExists(path)) return false;
  var paplay = _program("paplay");
  if (paplay && _trySpawn([paplay, path])) return true;
  var pw = _program("pw-play");
  if (pw && _trySpawn([pw, path])) return true;
  if (path.length >= 4 && path.slice(-4) === ".wav") {
    var aplay = _program("aplay");
    if (aplay && _trySpawn([aplay, "-q", path])) return true;
  }
  return false;
}

function playEvent(kind) {
  var name = EVENT_FILES[kind] || EVENT_FILES.bell;
  return playFile(FREEDESKTOP_STEREO + name);
}

function stopMatching(pattern) {
  if (!pattern) return false;
  var pkill = _program("pkill");
  if (!pkill) return false;
  return _trySpawn([pkill, "-f", String(pattern)]);
}

function playSine(hz, durationMs, opts) {
  opts = opts || {};
  var hzN = typeof hz === "number" && Number.isFinite(hz) ? hz : 440;
  var durMs = typeof durationMs === "number" && Number.isFinite(durationMs) ? Math.max(500, Math.floor(durationMs)) : 2500;
  var cacheDir = opts.cacheDir || GLib.get_tmp_dir() + "/pulse-tuner-desk-alex";
  try {
    GLib.mkdir_with_parents(cacheDir, 0o755);
  } catch (e) {
    /* ignore */
  }
  var tag = opts.tag || "pulse-tuner-tone";
  var wavPath =
    cacheDir +
    "/" +
    tag +
    "-" +
    String(Math.round(hzN * 100) / 100).replace(".", "p") +
    "-" +
    durMs +
    ".wav";
  var durSec = String(durMs / 1000);

  if (fileExists(wavPath)) return playFile(wavPath);

  function afterGen(proc, result) {
    try {
      proc.wait_finish(result);
    } catch (e) {
      /* ignore */
    }
    playFile(wavPath);
  }

  var ffmpeg = _program("ffmpeg");
  if (ffmpeg) {
    try {
      var ff = Gio.Subprocess.new(
        [
          ffmpeg,
          "-y",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=" + hzN + ":duration=" + durSec,
          "-ar",
          "44100",
          "-ac",
          "1",
          wavPath,
        ],
        Gio.SubprocessFlags.STDERR_SILENCE
      );
      ff.wait_async(null, afterGen);
      return true;
    } catch (e) {
      /* fall through to python */
    }
  }

  var python = _program("python3");
  var script = opts.scriptDir ? opts.scriptDir + "/gen_tone.py" : "";
  if (python && script && fileExists(script)) {
    try {
      var py = Gio.Subprocess.new(
        [python, script, wavPath, String(hzN), durSec],
        Gio.SubprocessFlags.STDERR_SILENCE
      );
      py.wait_async(null, afterGen);
      return true;
    } catch (e) {
      return false;
    }
  }
  return false;
}

var PdSound = {
  FREEDESKTOP_STEREO: FREEDESKTOP_STEREO,
  EVENT_FILES: EVENT_FILES,
  playFile: playFile,
  playEvent: playEvent,
  playSine: playSine,
  stopMatching: stopMatching,
  fileExists: fileExists,
};
