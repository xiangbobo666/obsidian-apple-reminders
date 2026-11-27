#!/usr/bin/env bash
set -euo pipefail

if [ -f ".deploy.local" ]; then
  # shellcheck disable=SC1091
  source ".deploy.local"
fi

if [ -z "${OBSIDIAN_VAULT:-}" ]; then
  echo "Error: OBSIDIAN_VAULT is not set."
  echo "Create a .deploy.local file with: OBSIDIAN_VAULT=\"/path/to/your/vault\""
  echo "Or run: OBSIDIAN_VAULT=\"/path/to/your/vault\" npm run deploy"
  exit 1
fi

npm run build

PLUGIN_DIR="${OBSIDIAN_VAULT}/.obsidian/plugins/apple-reminders-sync"
mkdir -p "${PLUGIN_DIR}"
cp main.js manifest.json styles.css reminders-helper "${PLUGIN_DIR}/"
chmod +x "${PLUGIN_DIR}/reminders-helper"
echo "Deployed to: ${PLUGIN_DIR}"
