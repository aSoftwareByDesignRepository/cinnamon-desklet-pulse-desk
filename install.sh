#!/usr/bin/env bash
#
# Install (or update) the Pulse Desk desklet for the current user.
# Uses a symlink so edits in this repo are picked up after a Cinnamon reload.
set -euo pipefail

DEST_DIR="${HOME}/.local/share/cinnamon/desklets"
mkdir -p "${DEST_DIR}"

for UUID in timer-desk@alex metronome-desk@alex dice-desk@alex; do
  SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/${UUID}"
  DEST="${DEST_DIR}/${UUID}"

  if [[ ! -f "${SRC}/metadata.json" ]]; then
    echo "error: ${SRC}/metadata.json not found. Run this script from the repo." >&2
    exit 1
  fi

  if [[ -L "${DEST}" || -e "${DEST}" ]]; then
    rm -rf "${DEST}"
  fi
  ln -s "${SRC}" "${DEST}"
  echo "Installed:"
  echo "  ${DEST} -> ${SRC}"
done

echo
echo "Next:"
echo "  1. Right-click the desktop → 'Add Desklets' → add 'Pulse Timer', 'Pulse Metronome', and/or 'Pulse Dice'."
echo "  2. If it does not appear, reload Cinnamon (Ctrl+Alt+Esc) or log out/in."
echo "  3. Optional sounds: sudo apt install libcanberra-gtk-module canberra-gtk-play"
