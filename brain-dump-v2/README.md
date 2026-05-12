# Brain Dump 🧠 v2

Tu asistente personal de escritorio: tareas, eventos y IA con Groq.

## Qué hace

- **Captura rápida sin fricción**: `Ctrl + Shift + Espacio` desde cualquier app.
- **Tareas con vistas**: Inbox → Hoy → Pendientes → Ideas → Hecho.
- **Eventos del calendario**: reuniones, exámenes, citas con recordatorio automático (notificación nativa antes del evento).
- **IA con Groq**:
  - **Captura inteligente**: "reunión con Juan mañana 3pm en su oficina" → crea evento con fecha y hora extraídas.
  - **Resumen del día**: te resume eventos y tareas con un foco sugerido.
  - **Priorizar Hoy**: ordena tus tareas pendientes con criterio.
  - **Chat con tu info**: pregúntale "¿qué tengo del trabajo?", "¿qué eventos esta semana?"
- **100% local**: tus datos en SQLite, la API key encriptada con `safeStorage` de Electron.

## Instalación

Requiere Node.js 18+.

```bash
unzip brain-dump.zip
cd brain-dump
npm install
npm start
```

En Linux, si falla la compilación de `better-sqlite3`:
```bash
sudo apt install build-essential python3
```

## Configurar la IA (Groq)

1. Entra a [console.groq.com/keys](https://console.groq.com/keys) y crea una API key gratis (no necesitas tarjeta).
2. Abre Brain Dump → clic en `⚙ Configuración` (esquina inferior izquierda).
3. Pega tu API key, elige modelo (por defecto `llama-3.1-8b-instant`), guarda.

La API key se guarda **encriptada** con el keychain del SO (libsecret en Linux, Credentials Manager en Windows). Si tu SO no soporta encriptación segura, se guarda en texto plano en `config.json`.

## Cómo usar la captura inteligente

En la ventana flotante (`Ctrl+Shift+Espacio`), presiona `Tab` o haz clic en `✨ IA` para activar el modo IA. Después escribe natural:

| Escribes... | La IA crea... |
|-------------|---------------|
| "reunión con cliente mañana 10am" | Evento mañana 10:00 |
| "examen de cálculo el viernes 8am sala 203" | Evento el próximo viernes 08:00, ubicación "sala 203" |
| "comprar regalo mamá" | Tarea en Inbox |
| "llamar al banco urgente" | Tarea en Hoy |
| "y si hacemos un dashboard de ventas" | Idea |
| "entregar informe el 20 de junio" | Tarea pendiente con due_date |

## Atajos

| Atajo | Acción |
|-------|--------|
| `Ctrl + Shift + Espacio` | Abrir captura rápida (global) |
| `Tab` (en captura) | Cambiar de modo (Inbox → Hoy → Idea → IA) |
| `Enter` | Guardar |
| `Esc` | Cerrar ventana |

## Estructura

```
brain-dump/
├── package.json
├── assets/icon.png
└── src/
    ├── main.js           ← Electron + SQLite + Groq + scheduler de recordatorios
    ├── preload.js        ← puente seguro
    ├── index.html        ← UI principal con 3 vistas: tareas, calendario, IA
    ├── renderer.js       ← lógica JS vanilla
    ├── quick.html        ← ventana flotante
    ├── quick.js          ← captura con toggle de modos
    └── style.css
```

## Base de datos

Vive en:
- **Linux**: `~/.config/brain-dump/braindump.db`
- **Windows**: `%APPDATA%/brain-dump/braindump.db`

Tres tablas: `items` (tareas/ideas), `events` (calendario), `chat_history` (chat IA).

## Compilar para distribuir

```bash
npm run build:linux   # .AppImage y .deb en dist/
npm run build:win     # .exe en dist/
```

## Próximas fases

- **Fase 2**: Sincronización con Google Calendar (OAuth).
- **Fase 3**: Integración con Gmail (correos importantes → tareas).

## Hábitos para que funcione

1. **Captura en menos de 10 segundos.** No pienses, escribe y Enter.
2. **Una vez al día revisa el Inbox.** Procesa: ¿es para hoy? ¿pendiente? ¿idea? ¿basura?
3. **Máximo 3-5 cosas en "Hoy".** Si tienes 20, no vas a hacer ninguna.
4. **Usa el chat de IA al final del día**: "qué hice hoy", "qué me quedó pendiente".
5. **Confía en la lista.** El cerebro descansa cuando sabe que está todo guardado.
