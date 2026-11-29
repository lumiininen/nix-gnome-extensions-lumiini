#!/usr/bin/env bash
set -euo pipefail

UUID="better-gnome@lumiini.github.io"
DEST_DIR="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "Compiling GSettings schemas..."
glib-compile-schemas "${ROOT_DIR}/schemas/"

echo "Installing ${UUID} to ${DEST_DIR}..."
mkdir -p "${DEST_DIR}/schemas" "${DEST_DIR}/src"

cp "${ROOT_DIR}/metadata.json" "${DEST_DIR}/"
cp "${ROOT_DIR}/extension.js" "${DEST_DIR}/"
cp "${ROOT_DIR}/prefs.js" "${DEST_DIR}/"
cp "${ROOT_DIR}/stylesheet.css" "${DEST_DIR}/"
cp "${ROOT_DIR}/schemas/"*.xml "${DEST_DIR}/schemas/"
cp "${ROOT_DIR}/schemas/gschemas.compiled" "${DEST_DIR}/schemas/"
cp "${ROOT_DIR}/src/"*.js "${DEST_DIR}/src/"

echo "Installed successfully. Enable with:"
echo "  gnome-extensions enable ${UUID}"
