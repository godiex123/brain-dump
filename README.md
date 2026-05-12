# Brain Dump 🧠 v3

Tu asistente personal proactivo. Captura, organiza, planifica y cierra el día con IA.

## Lo nuevo en v3

- **🏠 Dashboard "Hoy"** como pantalla principal, con saludo, estado del día y accesos a rutinas.
- **☀️ Rutina de mañana** (9 AM): la IA te saluda, te muestra qué tienes, qué quedó de ayer, y te ayuda a planificar.
- **🌙 Rutina de cierre** (6 PM): repaso de lo completado, qué hacer con lo pendiente, journal del día.
- **🔔 Notificaciones automáticas** a esas horas para empezar la rutina.
- **🤖 Function calling**: la IA puede ejecutar acciones reales (crear, mover, completar, eliminar, reagendar). **Siempre te pide confirmación antes**.
- **📝 Journal**: notas/reflexiones del día guardadas con la rutina de cierre.

## Qué puede hacer la IA por ti

Hablándole natural en el **chat del asistente** puedes pedirle cosas como:

| Le dices... | Lo que hace |
|-------------|-------------|
| "Mueve la tarea de pagar luz a hoy" | Encuentra la tarea, propone `update_task_status`, confirmas y se mueve |
| "Crea recordatorio para llamar al banco el viernes 10am" | Propone `create_event` con la fecha y hora |
| "Elimina todas las ideas viejas que ya no aplican" | Lista las ideas, propone eliminarlas, confirmas las que quieras |
| "Reagenda la reunión con Juan para mañana" | Encuentra el evento, propone `reschedule_event` |
| "Crea 3 tareas para preparar el examen de cálculo" | Propone 3 `create_task` de una vez |
| "¿Qué tengo pendiente del trabajo?" | Solo responde, sin proponer acciones |

**Importante**: Cuando propone acciones, aparece una **tarjeta naranja con la lista**, y tú haces clic en `✓ Confirmar todo` o `Cancelar`.

## Las dos rutinas

### Rutina de mañana
A las 9:00 AM (configurable) recibes notificación. Al abrir:
1. **Saludo IA con resumen** de eventos y tareas del día
2. **Tareas que arrastra de ayer** (te ayuda a decidir si las completaste, las mueves, o las eliminas)
3. **Inbox para procesar** con un clic puedes mover items a Hoy
4. **Añadir algo nuevo** con captura inteligente (la IA detecta tipo, fecha y hora)

### Rutina de cierre
A las 6:00 PM (configurable):
1. **Lo que completaste hoy** (sin juicio, solo reconocimiento)
2. **Lo que quedó sin hacer** y decides: ¿mover a mañana? ¿eliminar?
3. **Journal**: apunta una idea, reflexión o aprendizaje del día

## Instalación

```bash
unzip brain-dump-v3.zip
cd brain-dump
npm install
npm start
```

En Linux, si falla `better-sqlite3`:
```bash
sudo apt install build-essential python3
```

## Configurar Groq

1. Crea API key en [console.groq.com/keys](https://console.groq.com/keys) (gratis, sin tarjeta).
2. En la app: `⚙ Configuración` → pega la key → guarda.
3. Modelo recomendado: `llama-3.1-8b-instant` (rápido, ahorra tokens).

## Atajos

| Atajo | Acción |
|-------|--------|
| `Ctrl + Shift + Espacio` | Captura rápida flotante (global) |
| Tray icon → menú | Acceso directo a rutinas |
| Click en notificación de rutina | Abre la app y empieza la rutina |

## Configuración disponible

- Hora rutina mañana (default 09:00)
- Hora rutina cierre (default 18:00)
- Activar/desactivar cada rutina
- Recordatorio default para eventos (default 60 min antes)
- Modelo de Groq

## Estructura

```
brain-dump/
├── package.json
├── assets/icon.png
└── src/
    ├── main.js       ← Electron + SQLite + Groq con function calling + scheduler
    ├── preload.js
    ├── index.html    ← Dashboard, tareas, calendario, asistente
    ├── renderer.js   ← UI + propuestas confirmables + rutinas guiadas
    ├── quick.html
    ├── quick.js
    └── style.css
```

## Base de datos

`~/.config/brain-dump/braindump.db` (Linux) o `%APPDATA%/brain-dump/braindump.db` (Windows).

Tablas: `items`, `events`, `chat_history`, `journal`.

## Importante sobre límites de la IA

- **Lo que SÍ hace**: acciones sobre la base de datos de Brain Dump (crear, mover, completar, eliminar, reagendar tareas y eventos).
- **Lo que NO hace (todavía)**: enviar correos, llamar, comprar cosas, abrir otras apps. Eso vendría en Fase 2 (Gmail) y Fase 3 (acciones externas).
- **Siempre confirma** antes de ejecutar cambios. No actúa por su cuenta a menos que tú aceptes en la tarjeta naranja.

## Próximas fases

- **Fase 2**: Google Calendar bidireccional (lee/escribe eventos).
- **Fase 3**: Gmail (correos importantes → tareas; redactar respuestas).
- **Fase 4**: Recordatorios proactivos extra (a media tarde si no hubo actividad, etc).

## Hábitos recomendados

1. **Captura rápido (Ctrl+Shift+Espacio)** durante el día, sin pensar.
2. **Rutina de mañana**: decide qué va a "Hoy" (max 3-5 cosas).
3. **Durante el día**: marca como hecho a medida que completas.
4. **Rutina de cierre**: cierra el ciclo, anota una idea, descansa la cabeza.
5. **Confía en la lista.** Tu cerebro se libera cuando sabe que la app guarda todo.
