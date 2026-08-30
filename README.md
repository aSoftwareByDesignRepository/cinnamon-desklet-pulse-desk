# Pulse Desk — Cinnamon desklets

A small, clear desktop widget suite for **Linux Mint / Cinnamon** with tools
that work **independently**:

1. **Pulse Timer** — countdown with presets (1 / 5 / 10 / 25 min), ±1 min, and a **Restart** option
2. **Pulse Metronome** — metronome with BPM presets (up to 200 BPM), optional **uniform tones**, and visual beat flash
3. **Pulse Dice** — roll **1–8 dice at once** from a set you choose (e.g. `1-6` or `2, 4, 8, 10-12`); multi-rolls show faces and a sum
4. **Pulse Tuner** — guitar **reference tones** for Standard, Drop D, ½ step down, Open D/G, and DADGAD (A4 adjustable)

![type: Cinnamon desklet](https://img.shields.io/badge/Cinnamon-desklet-blue)

## Why this layout

Independent desklets, each with a very small, obvious UI:
Large numbers, big buttons, no typing required for everyday use.

Each desklet has its own settings, so you can tune timer, beat, dice, and guitar pitch separately.

## Accessibility & design

- Self-contained high-contrast panel (WCAG 2.1 AA on the desklet surface).
- Status uses **icon + text** — never colour alone (beat flash is extra).
- 2px focus rings on every control; resting borders are also 2px (no layout jump).
- Tooltips and accessible names on buttons; responsive width 280–520 px.

## Install

```bash
./install.sh
```

Then right-click the desktop → **Add Desklets** and add:
`Pulse Timer`, `Pulse Metronome`, `Pulse Dice`, and/or `Pulse Tuner`.
Reload Cinnamon with `Ctrl+Alt+Esc` if it does not appear.

Optional click/chime sounds (timer / metronome / dice):

```bash
sudo apt install libcanberra-gtk-module
```

Tuner reference tones need **ffmpeg** plus a player (`paplay`, `pw-play`, or `aplay`):

```bash
sudo apt install ffmpeg
```

(Visual feedback always works even without sound.)

## Settings

| Setting | Purpose |
| --- | --- |
| Pulse Timer: Default countdown length | Starting / reset duration |
| Pulse Timer: Sound enabled | Timer-done sound |
| Pulse Metronome: Default BPM | Starting tempo |
| Pulse Metronome: Beats per measure | Accent every N beats (1–12) |
| Pulse Metronome: Uniform tones | No accent sound (still visual accent) |
| Pulse Dice: Number set | Faces on each die (`1-6`, `2,4,8`, …) |
| Pulse Dice: Dice count | How many dice to roll at once (1–8) |
| Pulse Tuner: Default tuning | Standard, Drop D, Open G, … |
| Pulse Tuner: Concert pitch A4 | Usually 440 Hz (415–466) |
| Pulse Tuner: Tone length | How long each reference tone plays |
| Sound enabled (each desklet) | Optional audio |
| Desklet width | Layout width |

## Architecture

Domain logic lives in `pulse-desk@alex/pd_core.js` (no GJS). The desklet UI
loads it and drives **deadline-based** countdowns and **phase-locked**
metronome scheduling so load spikes do not drift tempo or skip “done”.

```
pd_core.js (shared)
└── pulse-desk@alex/
    └── pd_core.js       # pure logic (tested)

Desklets:
├── timer-desk@alex/
├── metronome-desk@alex/
├── dice-desk@alex/
└── tuner-desk@alex/
```

### Reliability notes

| Concern | Approach |
| --- | --- |
| Timer drift | `remaining = endAt − now` (monotonic clock in UI) |
| Metronome drift | `due = start + beatIndex × period` |
| Concurrent engines | Separate Mainloop sources + generation tokens |
| Teardown races | Cancel sources, bump generation, `_destroyed` guard |
| Hostile dice input | Sanitize, size-cap, fail closed on empty set |
| Bad RNG | Reject values outside `[0, 1)` |
| Tuner pitch | Equal temperament from MIDI + clamped A4 |

## Tests

```bash
npm install
npm run test:coverage    # unit + integration + e2e, 100% lines/fns/stmts on pd_core.js
npm run test:mutation    # Stryker (break threshold 80)
npm run test:all         # coverage then mutation
```

## Uninstall

```bash
rm ~/.local/share/cinnamon/desklets/timer-desk@alex
rm ~/.local/share/cinnamon/desklets/metronome-desk@alex
rm ~/.local/share/cinnamon/desklets/dice-desk@alex
rm ~/.local/share/cinnamon/desklets/tuner-desk@alex
```

## License

Copyright © 2026 [Alexander Mäule](https://software-by-design.de).

Pulse Desk is free software: you can redistribute it and/or modify it under the
terms of the [GNU Affero General Public License v3.0 or later](LICENSE).

## Author

**Alexander Mäule** — [software-by-design.de](https://software-by-design.de) · [alex@software-by-design.de](mailto:alex@software-by-design.de) · [LinkedIn](https://www.linkedin.com/in/alexander-m%C3%A4ule-7788a7a/)
