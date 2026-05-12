#!/bin/bash
# Arranque rápido de Brain Dump
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$SCRIPT_DIR/node_modules/.bin/electron" "$SCRIPT_DIR" "$@"
