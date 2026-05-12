#!/bin/bash
# Arranque rápido — usa /opt si está instalado, sino la carpeta local
if [ -d "/opt/brain-dump" ]; then
  "/opt/brain-dump/node_modules/.bin/electron" "/opt/brain-dump" "$@"
else
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  "$SCRIPT_DIR/node_modules/.bin/electron" "$SCRIPT_DIR" "$@"
fi
