#!/bin/bash
# ================================================
# Brain Dump - Script de instalación
# ================================================

set -e  # detener si hay error

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_NAME="Brain Dump"

echo ""
echo "🧠 $APP_NAME - Instalación"
echo "================================"
echo ""

# Verificar Node.js
if ! command -v node &> /dev/null; then
  echo "❌ Node.js no está instalado."
  echo "   Instálalo con: sudo apt install nodejs npm"
  echo "   O mejor, usa NVM: https://github.com/nvm-sh/nvm"
  exit 1
fi

NODE_VER=$(node --version | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VER" -lt 18 ]; then
  echo "❌ Node.js $NODE_VER es demasiado viejo. Necesitas v18+."
  echo "   Actualiza con NVM: nvm install --lts"
  exit 1
fi

echo "✓ Node.js $(node --version) detectado"

# Verificar herramientas de compilación
if ! command -v make &> /dev/null || ! command -v g++ &> /dev/null; then
  echo ""
  echo "⚠  Faltan herramientas de compilación (build-essential)."
  echo "   Instalando..."
  sudo apt update -qq && sudo apt install -y build-essential python3
fi

echo "✓ Herramientas de compilación OK"

# Ir al directorio del proyecto
cd "$SCRIPT_DIR"

# Instalar dependencias
echo ""
echo "📦 Instalando dependencias (puede tardar 2-5 min)..."
npm install --silent

# Obtener versión de Electron del package.json
ELECTRON_VER=$(node -e "const p=require('./node_modules/electron/package.json'); console.log(p.version)")
echo "✓ Electron $ELECTRON_VER detectado"

# Recompilar better-sqlite3 para Electron
echo ""
echo "🔧 Recompilando better-sqlite3 para Electron..."
npm rebuild better-sqlite3 \
  --runtime=electron \
  --target=$ELECTRON_VER \
  --dist-url=https://electronjs.org/headers/dist \
  --arch=x64

echo "✓ better-sqlite3 compilado correctamente"

# Crear acceso directo .desktop
echo ""
echo "🖥️  Creando acceso directo..."

DESKTOP_FILE="$HOME/.local/share/applications/brain-dump.desktop"
ICON_PATH="$SCRIPT_DIR/assets/icon.png"
EXEC_PATH="$SCRIPT_DIR/node_modules/.bin/electron $SCRIPT_DIR"

mkdir -p "$HOME/.local/share/applications"

cat > "$DESKTOP_FILE" << EOF
[Desktop Entry]
Name=Brain Dump
Comment=Tu asistente personal de tareas, eventos e IA
Exec=$EXEC_PATH
Icon=$ICON_PATH
Terminal=false
Type=Application
Categories=Utility;Office;
Keywords=tareas;notas;asistente;productividad;
StartupWMClass=brain-dump
EOF

chmod +x "$DESKTOP_FILE"

# Copiar también al escritorio si existe
DESKTOP_DIR="$HOME/Desktop"
if [ ! -d "$DESKTOP_DIR" ]; then
  DESKTOP_DIR="$HOME/Escritorio"
fi

if [ -d "$DESKTOP_DIR" ]; then
  cp "$DESKTOP_FILE" "$DESKTOP_DIR/brain-dump.desktop"
  chmod +x "$DESKTOP_DIR/brain-dump.desktop"
  echo "✓ Acceso directo en el escritorio"
fi

# Actualizar base de datos de aplicaciones
if command -v update-desktop-database &> /dev/null; then
  update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
fi

echo ""
echo "================================"
echo "✅ Instalación completa."
echo ""
echo "   Puedes abrir Brain Dump:"
echo "   • Desde el escritorio (doble clic en el icono)"
echo "   • Desde el menú de aplicaciones (busca 'Brain Dump')"
echo "   • Desde terminal: npm start"
echo ""
echo "   Primera vez: ve a ⚙ Configuración y pega tu API key de Groq."
echo "   Consíguela gratis en: https://console.groq.com/keys"
echo ""
