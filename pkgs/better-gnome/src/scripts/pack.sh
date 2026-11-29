#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

glib-compile-schemas "${ROOT_DIR}/schemas/"

gnome-extensions pack "${ROOT_DIR}" \
    --force \
    --extra-source="src" \
    --schema="schemas/org.gnome.shell.extensions.better-gnome.gschema.xml"

echo "Packaged extension archive in ${ROOT_DIR}."
