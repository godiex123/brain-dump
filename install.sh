#!/bin/bash
# ================================================
# Brain Dump - Instalador del sistema
# Instala en /opt/brain-dump (requiere sudo)
# ================================================

set -e

INSTALL_DIR="/opt/brain-dump"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo ""
echo "🧠 Brain Dump - Instalación del sistema"
echo "========================================"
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
  echo "❌ Node.js v$NODE_VER es muy viejo. Necesitas v18+."
  exit 1
fi
echo "✓ Node.js $(node --version)"

# Verificar herramientas de compilación
if ! command -v make &> /dev/null || ! command -v g++ &> /dev/null; then
  echo "📦 Instalando herramientas de compilación..."
  sudo apt update -qq && sudo apt install -y build-essential python3
fi
echo "✓ Herramientas de compilación"

# Instalar dependencias npm
echo ""
echo "📦 Instalando dependencias npm..."
cd "$SCRIPT_DIR"
npm install --silent
echo "✓ Dependencias instaladas"

# Recompilar better-sqlite3 para Electron
echo ""
echo "🔧 Recompilando better-sqlite3 para Electron..."
ELECTRON_VER=$(node -e "const p=require('./node_modules/electron/package.json'); console.log(p.version)")
npm rebuild better-sqlite3 \
  --runtime=electron \
  --target=$ELECTRON_VER \
  --dist-url=https://electronjs.org/headers/dist \
  --arch=x64
echo "✓ better-sqlite3 listo"

# Copiar todo a /opt/brain-dump
echo ""
echo "📂 Instalando en $INSTALL_DIR..."
sudo mkdir -p "$INSTALL_DIR"
sudo cp -r "$SCRIPT_DIR/src"          "$INSTALL_DIR/"
sudo cp -r "$SCRIPT_DIR/assets"       "$INSTALL_DIR/"
sudo cp    "$SCRIPT_DIR/package.json" "$INSTALL_DIR/"
sudo cp -r "$SCRIPT_DIR/node_modules" "$INSTALL_DIR/"
sudo chown -R root:root "$INSTALL_DIR"
sudo chmod -R 755 "$INSTALL_DIR"
echo "✓ Instalado en $INSTALL_DIR"

# Comando global en /usr/local/bin
echo ""
echo "🔗 Creando comando 'brain-dump'..."
sudo tee /usr/local/bin/brain-dump > /dev/null << LAUNCHER
#!/bin/bash
"$INSTALL_DIR/node_modules/.bin/electron" "$INSTALL_DIR" "\$@"
LAUNCHER
sudo chmod +x /usr/local/bin/brain-dump
echo "✓ Comando: brain-dump"

# Ícono en el sistema
sudo cp "$SCRIPT_DIR/assets/icon.png" /usr/share/pixmaps/brain-dump.png 2>/dev/null || true

# Acceso directo del sistema
sudo tee /usr/share/applications/brain-dump.desktop > /dev/null << DESKTOP
[Desktop Entry]
Name=Brain Dump
Comment=Asistente personal: tareas, eventos, proyectos e IA
Exec=/usr/local/bin/brain-dump
Icon=/usr/share/pixmaps/brain-dump.png
Terminal=false
Type=Application
Categories=Utility;Office;
Keywords=tareas;notas;asistente;productividad;
StartupWMClass=brain-dump
DESKTOP

# Acceso directo en el escritorio del usuario
for DESK in "$HOME/Desktop" "$HOME/Escritorio"; do
  if [ -d "$DESK" ]; then
    cp /usr/share/applications/brain-dump.desktop "$DESK/brain-dump.desktop"
    chmod +x "$DESK/brain-dump.desktop"
    echo "✓ Ícono en el escritorio"
  fi
done

sudo update-desktop-database /usr/share/applications 2>/dev/null || true

echo ""
echo "========================================"
echo "✅ Brain Dump instalado correctamente."
echo ""
echo "   Puedes abrirlo:"
echo "   • Doble clic en el ícono del escritorio"
echo "   • Desde el menú de aplicaciones"
echo "   • Desde terminal: brain-dump"
echo ""
echo "   Tus datos se guardan en:"
echo "   ~/.config/brain-dump/"
echo ""
echo "   Para desinstalar:"
echo "   sudo rm -rf /opt/brain-dump"
echo "   sudo rm /usr/local/bin/brain-dump"
echo "   sudo rm /usr/share/applications/brain-dump.desktop"
echo "   sudo rm /usr/share/pixmaps/brain-dump.png"
echo ""
