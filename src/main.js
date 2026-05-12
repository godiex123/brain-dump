const { app, BrowserWindow, globalShortcut, ipcMain, Tray, Menu, Notification, screen, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const GoogleCalendarSync = require('./google-calendar');

let mainWindow = null;
let quickWindow = null;
let tray = null;
let db = null;
let config = {};
let configPath = '';
const reminderTimers = new Map();
const routineTimers = { morning: null, evening: null };
let gcal = null; // instancia de GoogleCalendarSync

// ====================== CONFIG ======================
function loadConfig() {
  configPath = path.join(app.getPath('userData'), 'config.json');
  try {
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (raw.apiKeyEncrypted && safeStorage.isEncryptionAvailable()) {
        try { raw.apiKey = safeStorage.decryptString(Buffer.from(raw.apiKeyEncrypted, 'base64')); }
        catch (e) { raw.apiKey = ''; }
      }
      config = raw;
    }
  } catch (e) { console.error('Error config:', e); }
  config.model = config.model || 'llama-3.1-8b-instant';
  config.reminderMinutes = config.reminderMinutes ?? 60;
  config.morningTime = config.morningTime || '09:00';
  config.eveningTime = config.eveningTime || '18:00';
  config.morningEnabled = config.morningEnabled ?? true;
  config.eveningEnabled = config.eveningEnabled ?? true;
  config.lastMorningRoutine = config.lastMorningRoutine || null;
  config.lastEveningRoutine = config.lastEveningRoutine || null;
}

function saveConfig() {
  const toSave = { ...config };
  if (config.apiKey && safeStorage.isEncryptionAvailable()) {
    toSave.apiKeyEncrypted = safeStorage.encryptString(config.apiKey).toString('base64');
    delete toSave.apiKey;
  }
  fs.writeFileSync(configPath, JSON.stringify(toSave, null, 2));
}

// ====================== BASE DE DATOS ======================
function initDatabase() {
  const dbPath = path.join(app.getPath('userData'), 'braindump.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      objective TEXT,
      client TEXT,
      stack TEXT,
      deadline TEXT,
      context TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      is_active INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'inbox',
      tag TEXT,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      priority INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
      completed_at TEXT,
      due_date TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_status ON items(status);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      event_date TEXT NOT NULL,
      event_time TEXT,
      location TEXT,
      notes TEXT,
      reminder_minutes INTEGER DEFAULT 60,
      reminded INTEGER DEFAULT 0,
      google_event_id TEXT,
      google_updated TEXT,
      deleted INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
  `);

  // Migración inline: agregar columnas nuevas a tablas existentes de forma segura
  const safeAlter = (sql) => { try { db.exec(sql); } catch(e) { /* columna ya existe */ } };

  // Columnas Google en events
  safeAlter("ALTER TABLE events ADD COLUMN google_event_id TEXT");
  safeAlter("ALTER TABLE events ADD COLUMN google_updated TEXT");
  safeAlter("ALTER TABLE events ADD COLUMN deleted INTEGER DEFAULT 0");
  safeAlter("CREATE INDEX IF NOT EXISTS idx_google_event_id ON events(google_event_id)");

  // Columnas proyecto y prioridad en items
  safeAlter("ALTER TABLE items ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL");
  safeAlter("ALTER TABLE items ADD COLUMN priority INTEGER DEFAULT 0");
  safeAlter("CREATE INDEX IF NOT EXISTS idx_project ON items(project_id)");
}

// ====================== MIGRACIÓN BD (columnas Google) ======================
function migrateDatabase() {
  // Columnas Google en events
  const evCols = db.prepare("PRAGMA table_info(events)").all().map(c => c.name);
  if (!evCols.includes('google_event_id')) {
    db.exec("ALTER TABLE events ADD COLUMN google_event_id TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS idx_google_event_id ON events(google_event_id)");
  }
  if (!evCols.includes('google_updated')) db.exec("ALTER TABLE events ADD COLUMN google_updated TEXT");
  if (!evCols.includes('deleted')) db.exec("ALTER TABLE events ADD COLUMN deleted INTEGER DEFAULT 0");

  // Columnas proyecto y prioridad en items
  const itemCols = db.prepare("PRAGMA table_info(items)").all().map(c => c.name);
  if (!itemCols.includes('project_id')) {
    db.exec("ALTER TABLE items ADD COLUMN project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL");
    db.exec("CREATE INDEX IF NOT EXISTS idx_project ON items(project_id)");
  }
  if (!itemCols.includes('priority')) db.exec("ALTER TABLE items ADD COLUMN priority INTEGER DEFAULT 0");
}

// ====================== GROQ ======================
async function groqChat(messages, { temperature = 0.3, json = false, tools = null, toolChoice = 'auto' } = {}) {
  if (!config.apiKey) throw new Error('No hay API key configurada. Ve a Configuración.');
  const body = { model: config.model, messages, temperature };
  if (json) body.response_format = { type: 'json_object' };
  if (tools) { body.tools = tools; body.tool_choice = toolChoice; }

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.apiKey}` },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`Groq ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return data.choices[0].message;
}

// ====================== HERRAMIENTAS (function calling) ======================
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'create_task',
      description: 'Crea una tarea o idea nueva. Úsalo cuando el usuario quiera agregar algo a hacer o una idea.',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'Texto de la tarea' },
          status: { type: 'string', enum: ['inbox', 'today', 'pending', 'idea'], description: 'Dónde guardarla' },
          due_date: { type: 'string', description: 'Fecha límite YYYY-MM-DD (opcional)' }
        },
        required: ['content', 'status']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_event',
      description: 'Crea un evento con fecha y hora (reunión, examen, cita).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          event_date: { type: 'string', description: 'YYYY-MM-DD' },
          event_time: { type: 'string', description: 'HH:MM 24h (opcional)' },
          location: { type: 'string' },
          notes: { type: 'string' }
        },
        required: ['title', 'event_date']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_task_status',
      description: 'Cambia el estado de una tarea (mover entre listas o completarla).',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: 'ID de la tarea' },
          status: { type: 'string', enum: ['inbox', 'today', 'pending', 'idea', 'done'] }
        },
        required: ['id', 'status']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_task',
      description: 'Elimina una tarea por ID.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        required: ['id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'reschedule_event',
      description: 'Cambia la fecha u hora de un evento.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          event_date: { type: 'string', description: 'YYYY-MM-DD' },
          event_time: { type: 'string', description: 'HH:MM (opcional)' }
        },
        required: ['id', 'event_date']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_project_tasks',
      description: 'Crea múltiples tareas asociadas a un proyecto de una vez. Ideal para descomponer un proyecto en tareas concretas.',
      parameters: {
        type: 'object',
        properties: {
          project_id: { type: 'integer', description: 'ID del proyecto' },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string' },
                status: { type: 'string', enum: ['inbox', 'today', 'pending'] },
                priority: { type: 'integer', description: '0=normal, 1=alta, 2=crítica' },
                due_date: { type: 'string', description: 'YYYY-MM-DD opcional' }
              },
              required: ['content', 'status']
            }
          }
        },
        required: ['project_id', 'tasks']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_active_project',
      description: 'Cambia el proyecto activo. Úsalo cuando el usuario diga que va a trabajar en un proyecto.',
      parameters: {
        type: 'object',
        properties: {
          project_id: { type: 'integer', description: 'ID del proyecto a activar, o 0 para desactivar todos' }
        },
        required: ['project_id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_event',
      description: 'Elimina un evento por ID.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        required: ['id']
      }
    }
  }
];

// Ejecutar acciones (después de confirmación del usuario)
function executeAction(name, args) {
  switch (name) {
    case 'create_task': {
      const r = db.prepare('INSERT INTO items (content, status, due_date) VALUES (?, ?, ?)')
        .run(args.content, args.status, args.due_date || null);
      return { ok: true, id: r.lastInsertRowid, summary: `Creada: "${args.content}" en ${args.status}` };
    }
    case 'create_event': {
      const r = db.prepare('INSERT INTO events (title, event_date, event_time, location, notes, reminder_minutes) VALUES (?,?,?,?,?,?)')
        .run(args.title, args.event_date, args.event_time || null, args.location || null, args.notes || null, config.reminderMinutes);
      const ev = db.prepare('SELECT * FROM events WHERE id=?').get(r.lastInsertRowid);
      scheduleEventReminder(ev);
      return { ok: true, id: r.lastInsertRowid, summary: `Evento creado: "${args.title}" ${args.event_date}${args.event_time ? ' '+args.event_time : ''}` };
    }
    case 'update_task_status': {
      const item = db.prepare('SELECT content FROM items WHERE id=?').get(args.id);
      if (!item) return { ok: false, error: `No existe tarea ${args.id}` };
      if (args.status === 'done')
        db.prepare("UPDATE items SET status='done', completed_at=datetime('now','localtime') WHERE id=?").run(args.id);
      else
        db.prepare("UPDATE items SET status=?, completed_at=NULL WHERE id=?").run(args.status, args.id);
      return { ok: true, summary: `"${item.content}" → ${args.status}` };
    }
    case 'delete_task': {
      const item = db.prepare('SELECT content FROM items WHERE id=?').get(args.id);
      if (!item) return { ok: false, error: `No existe tarea ${args.id}` };
      db.prepare('DELETE FROM items WHERE id=?').run(args.id);
      return { ok: true, summary: `Eliminada: "${item.content}"` };
    }
    case 'reschedule_event': {
      const ev = db.prepare('SELECT title FROM events WHERE id=?').get(args.id);
      if (!ev) return { ok: false, error: `No existe evento ${args.id}` };
      db.prepare('UPDATE events SET event_date=?, event_time=COALESCE(?, event_time), reminded=0 WHERE id=?')
        .run(args.event_date, args.event_time || null, args.id);
      const updated = db.prepare('SELECT * FROM events WHERE id=?').get(args.id);
      if (reminderTimers.has(args.id)) { clearTimeout(reminderTimers.get(args.id)); reminderTimers.delete(args.id); }
      scheduleEventReminder(updated);
      return { ok: true, summary: `Reagendado "${ev.title}" → ${args.event_date}${args.event_time ? ' '+args.event_time : ''}` };
    }
    case 'delete_event': {
      const ev = db.prepare('SELECT title FROM events WHERE id=?').get(args.id);
      if (!ev) return { ok: false, error: `No existe evento ${args.id}` };
      if (reminderTimers.has(args.id)) { clearTimeout(reminderTimers.get(args.id)); reminderTimers.delete(args.id); }
      db.prepare('DELETE FROM events WHERE id=?').run(args.id);
      return { ok: true, summary: `Evento eliminado: "${ev.title}"` };
    }
  case 'create_project_tasks': {
    const project = db.prepare('SELECT name FROM projects WHERE id=?').get(args.project_id);
    if (!project) return { ok: false, error: `Proyecto ${args.project_id} no existe` };
    let created = 0;
    for (const t of args.tasks) {
      db.prepare('INSERT INTO items (content, status, project_id, priority, due_date) VALUES (?,?,?,?,?)')
        .run(t.content, t.status || 'inbox', args.project_id, t.priority || 0, t.due_date || null);
      created++;
    }
    return { ok: true, summary: `${created} tareas creadas en proyecto "${project.name}"` };
  }
  case 'set_active_project': {
    db.prepare('UPDATE projects SET is_active=0').run();
    if (args.project_id > 0) {
      const p = db.prepare('SELECT name FROM projects WHERE id=?').get(args.project_id);
      if (!p) return { ok: false, error: `Proyecto ${args.project_id} no existe` };
      db.prepare('UPDATE projects SET is_active=1 WHERE id=?').run(args.project_id);
      return { ok: true, summary: `Proyecto activo: "${p.name}"` };
    }
    return { ok: true, summary: 'Proyecto activo desactivado' };
  }
  }
  return { ok: false, error: 'Acción desconocida' };
}

// ====================== CONTEXTO IA ======================
// ====================== PROYECTOS ======================
function getActiveProject() {
  return db.prepare("SELECT * FROM projects WHERE is_active=1 LIMIT 1").get() || null;
}

function getProjectStats(projectId) {
  const total = db.prepare("SELECT COUNT(*) c FROM items WHERE project_id=? AND status != 'done'").get(projectId)?.c || 0;
  const done = db.prepare("SELECT COUNT(*) c FROM items WHERE project_id=? AND status='done'").get(projectId)?.c || 0;
  return { total: total + done, done, pending: total };
}

function buildContext() {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0,10);
  const dayName = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'][new Date().getDay()];

  const todayEvents = db.prepare("SELECT id, title, event_time, location FROM events WHERE event_date = ? ORDER BY event_time").all(today);
  const todayTasks = db.prepare("SELECT id, content FROM items WHERE status='today'").all();
  const inbox = db.prepare("SELECT id, content FROM items WHERE status='inbox' ORDER BY created_at DESC LIMIT 15").all();
  const pending = db.prepare("SELECT id, content, due_date FROM items WHERE status='pending' ORDER BY due_date").all();
  const yesterdayLeftover = db.prepare("SELECT id, content FROM items WHERE status='today' AND date(created_at) < ?").all(today);
  const upcomingEvents = db.prepare("SELECT id, title, event_date, event_time FROM events WHERE event_date > ? ORDER BY event_date LIMIT 5").all(today);
  const completedYesterday = db.prepare("SELECT content FROM items WHERE date(completed_at) = ?").all(yesterday);

  const activeProject = getActiveProject();
  const projectTasks = activeProject
    ? db.prepare("SELECT id, content, status, priority, due_date FROM items WHERE project_id=? AND status != 'done' ORDER BY priority DESC, created_at").all(activeProject.id)
    : [];

  return {
    today, yesterday, dayName,
    todayEvents, todayTasks, inbox, pending, yesterdayLeftover, upcomingEvents, completedYesterday,
    activeProject, projectTasks
  };
}

function contextToText(ctx) {
  const fmt = (arr, mapper) => arr.length ? arr.map(mapper).join('\n') : '(nada)';
  const projectBlock = ctx.activeProject ? `
PROYECTO ACTIVO: ${ctx.activeProject.name}
- Objetivo: ${ctx.activeProject.objective || 'No definido'}
- Cliente: ${ctx.activeProject.client || 'N/A'}
- Stack: ${ctx.activeProject.stack || 'No definido'}
- Deadline: ${ctx.activeProject.deadline || 'Sin fecha'}
- Contexto: ${ctx.activeProject.context || 'Sin notas adicionales'}
- Tareas del proyecto pendientes:
${ctx.projectTasks.length ? ctx.projectTasks.map(t => `  [task_id=${t.id}] [${t.status}] ${t.content}${t.due_date ? ' (vence '+t.due_date+')' : ''}`).join('\n') : '  (ninguna)'}
` : 'SIN PROYECTO ACTIVO';

  return `Hoy: ${ctx.dayName} ${ctx.today}

${projectBlock}

EVENTOS DE HOY:
${fmt(ctx.todayEvents, e => `[event_id=${e.id}] ${e.event_time || ''} ${e.title}${e.location ? ' @ ' + e.location : ''}`)}

TAREAS EN "HOY":
${fmt(ctx.todayTasks, t => `[task_id=${t.id}] ${t.content}`)}

INBOX SIN PROCESAR (${ctx.inbox.length}):
${fmt(ctx.inbox, t => `[task_id=${t.id}] ${t.content}`)}

PENDIENTES CON PLAZO:
${fmt(ctx.pending, t => `[task_id=${t.id}] ${t.content}${t.due_date ? ' (para '+t.due_date+')' : ''}`)}

PRÓXIMOS EVENTOS:
${fmt(ctx.upcomingEvents, e => `[event_id=${e.id}] ${e.event_date} ${e.event_time || ''} ${e.title}`)}`;
}

// ====================== IA: clasificación rápida ======================
async function classifyInput(text) {
  const today = new Date();
  const todayStr = today.toISOString().slice(0,10);
  const dayName = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'][today.getDay()];

  const system = `Clasifica entradas del usuario en JSON. Hoy: ${dayName} ${todayStr}.

Tipos:
- "event": tiene fecha/hora (reunión, examen, cita)
- "task": acción a hacer
- "idea": pensamiento sin acción inmediata

Para eventos: title, event_date (YYYY-MM-DD), event_time (HH:MM 24h opcional), location, notes
Para tareas: content, status (today/pending/inbox), due_date (YYYY-MM-DD opcional)
Para ideas: content

Fechas: "mañana"=${new Date(today.getTime()+86400000).toISOString().slice(0,10)}, "el viernes"=próximo viernes, "3pm"=15:00

Respuesta: {"type":"...","data":{...}}`;

  const msg = await groqChat([
    { role: 'system', content: system },
    { role: 'user', content: text }
  ], { temperature: 0.1, json: true });
  return JSON.parse(msg.content);
}

// ====================== IA: resumen ======================
async function aiDailySummary() {
  const ctx = buildContext();
  const msg = await groqChat([
    { role: 'system', content: 'Eres un asistente personal cálido y conciso. Habla en español. Resumen ejecutivo de máximo 5 líneas: lo importante de hoy y un foco sugerido. Tono natural, sin emojis excesivos.' },
    { role: 'user', content: `Resume mi día:\n\n${contextToText(ctx)}` }
  ], { temperature: 0.5 });
  return msg.content;
}

async function aiPrioritize() {
  const ctx = buildContext();
  if (ctx.todayTasks.length === 0 && ctx.todayEvents.length === 0) return 'No tienes nada en "Hoy" para priorizar.';
  const msg = await groqChat([
    { role: 'system', content: 'Eres un coach de productividad. Habla en español. Ordena las tareas considerando urgencia, dependencias, y energía mental (cosas difíciles primero). Sé breve: 1-2 líneas por tarea.' },
    { role: 'user', content: `Prioriza:\n\n${contextToText(ctx)}` }
  ], { temperature: 0.4 });
  return msg.content;
}

// ====================== IA: rutina de mañana ======================
async function aiMorningRoutine() {
  const ctx = buildContext();
  const leftoverText = ctx.yesterdayLeftover.length
    ? `Tareas de "Hoy" que quedaron pendientes de ayer: ${ctx.yesterdayLeftover.map(t => `[id=${t.id}] ${t.content}`).join(', ')}`
    : 'No quedaron tareas pendientes de ayer.';

  const msg = await groqChat([
    { role: 'system', content: `Eres un asistente personal cálido. Habla en español, tono amigable pero conciso. Es la rutina de mañana. Hoy ${ctx.dayName} ${ctx.today}.

Estructura tu respuesta así:
1. Saludo breve (1 línea)
2. Qué hay hoy (eventos y tareas ya en "Hoy")
3. Si hay tareas que arrastra de ayer, mencionarlas y sugerir qué hacer
4. Si el inbox tiene items relevantes, sugerir cuáles mover a "Hoy" (máximo 3)
5. Pregunta abierta final: "¿Algo más que agregar?" o similar

Mantén máximo 8-10 líneas totales. No uses markdown.` },
    { role: 'user', content: `Datos:\n${contextToText(ctx)}\n\n${leftoverText}` }
  ], { temperature: 0.6 });
  return msg.content;
}

// ====================== IA: rutina de cierre ======================
async function aiEveningRoutine() {
  const today = new Date().toISOString().slice(0,10);
  const completedToday = db.prepare("SELECT content FROM items WHERE date(completed_at) = ?").all(today);
  const stillInToday = db.prepare("SELECT id, content FROM items WHERE status='today'").all();
  const ctx = buildContext();

  const msg = await groqChat([
    { role: 'system', content: `Eres un asistente personal cálido. Es la rutina de cierre del día. Habla en español. Tono empático y motivador.

Estructura:
1. Reconoce lo completado (sin exagerar, con honestidad)
2. Si quedó algo sin hacer, no juzgues; pregunta si lo movemos a mañana o lo eliminamos
3. Pregunta por aprendizajes o ideas del día
4. Cierre amable

Máximo 8 líneas. Sin markdown.` },
    { role: 'user', content: `Completado hoy (${completedToday.length}): ${completedToday.map(c => c.content).join(', ') || '(nada)'}\n\nQuedó en "Hoy" sin completar: ${stillInToday.map(c => `[id=${c.id}] ${c.content}`).join(', ') || '(nada)'}\n\nEventos próximos: ${ctx.upcomingEvents.slice(0,3).map(e => e.title).join(', ')}` }
  ], { temperature: 0.6 });
  return msg.content;
}

// ====================== IA: chat con tool use ======================
async function aiChat(userMessage) {
  db.prepare("INSERT INTO chat_history (role, content) VALUES ('user', ?)").run(userMessage);

  const ctx = buildContext();
  const recentHistory = db.prepare("SELECT role, content FROM chat_history WHERE role IN ('user','assistant') ORDER BY id DESC LIMIT 8").all().reverse();

  const messages = [
    { role: 'system', content: `Eres el asistente personal del usuario. Habla español, tono cercano, conciso. Tienes acceso a sus tareas y eventos, y puedes proponer acciones usando las herramientas disponibles.

REGLAS IMPORTANTES:
- Cuando el usuario te pida hacer algo (crear, mover, eliminar, completar, reagendar), USA las herramientas correspondientes
- Si necesitas el ID de una tarea o evento, búscalo en el contexto que te doy abajo (los IDs están entre corchetes)
- Si la acción no es clara, pregunta antes de usar herramientas
- Después de usar una herramienta, da una confirmación corta y natural
- Si solo te preguntan info (sin pedir hacer algo), responde sin herramientas

CONTEXTO ACTUAL:
${contextToText(ctx)}` },
    ...recentHistory.slice(0, -1).map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: userMessage }
  ];

  const response = await groqChat(messages, { temperature: 0.4, tools: TOOLS });

  // Si la IA pidió usar herramientas, devolvemos las propuestas (sin ejecutar)
  if (response.tool_calls && response.tool_calls.length > 0) {
    const proposals = response.tool_calls.map(tc => ({
      id: tc.id,
      name: tc.function.name,
      args: JSON.parse(tc.function.arguments)
    }));
    const assistantReply = response.content || `Propongo ${proposals.length} acción(es). Confirma para ejecutar.`;
    db.prepare("INSERT INTO chat_history (role, content) VALUES ('assistant', ?)").run(assistantReply);
    return { type: 'proposal', text: assistantReply, proposals };
  }

  // Respuesta de texto simple
  db.prepare("INSERT INTO chat_history (role, content) VALUES ('assistant', ?)").run(response.content);
  return { type: 'text', text: response.content };
}

// Ejecutar propuestas confirmadas
function aiExecuteProposals(proposals) {
  const results = [];
  for (const p of proposals) {
    const r = executeAction(p.name, p.args);
    results.push({ name: p.name, ...r });
  }
  const summary = results.map(r => r.ok ? '✓ ' + r.summary : '✗ ' + r.error).join('\n');
  db.prepare("INSERT INTO chat_history (role, content) VALUES ('assistant', ?)").run('Listo:\n' + summary);
  return results;
}

// ====================== RECORDATORIOS ======================
function scheduleEventReminder(event) {
  if (!event.event_time || event.reminded) return;
  const [h, m] = event.event_time.split(':').map(Number);
  const [Y, M, D] = event.event_date.split('-').map(Number);
  const eventTime = new Date(Y, M-1, D, h, m).getTime();
  const reminderTime = eventTime - (event.reminder_minutes || 60) * 60000;
  const delay = reminderTime - Date.now();
  if (delay <= 0 || delay > 7 * 86400000) return;

  if (reminderTimers.has(event.id)) clearTimeout(reminderTimers.get(event.id));
  const timer = setTimeout(() => {
    new Notification({
      title: `⏰ En ${event.reminder_minutes} min: ${event.title}`,
      body: `${event.event_time}${event.location ? ' @ ' + event.location : ''}`
    }).show();
    db.prepare("UPDATE events SET reminded=1 WHERE id=?").run(event.id);
    reminderTimers.delete(event.id);
  }, delay);
  reminderTimers.set(event.id, timer);
}

function reloadAllReminders() {
  reminderTimers.forEach(t => clearTimeout(t));
  reminderTimers.clear();
  db.prepare("SELECT * FROM events WHERE event_date >= date('now','localtime') AND reminded=0").all()
    .forEach(scheduleEventReminder);
}

// ====================== RUTINAS DIARIAS PROGRAMADAS ======================
function scheduleRoutine(kind) {
  if (routineTimers[kind]) clearTimeout(routineTimers[kind]);
  const enabled = kind === 'morning' ? config.morningEnabled : config.eveningEnabled;
  if (!enabled) return;

  const time = kind === 'morning' ? config.morningTime : config.eveningTime;
  const [h, m] = time.split(':').map(Number);
  const now = new Date();
  const next = new Date();
  next.setHours(h, m, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  const delay = next - now;

  routineTimers[kind] = setTimeout(() => {
    triggerRoutineNotification(kind);
    scheduleRoutine(kind); // reagendar al día siguiente
  }, delay);
}

function triggerRoutineNotification(kind) {
  const today = new Date().toISOString().slice(0,10);
  const lastKey = kind === 'morning' ? 'lastMorningRoutine' : 'lastEveningRoutine';
  if (config[lastKey] === today) return; // ya se hizo hoy

  const title = kind === 'morning' ? '☀️ Buenos días' : '🌙 Hora de cerrar el día';
  const body = kind === 'morning'
    ? 'Tu rutina de mañana te espera. Clic para empezar.'
    : '¿Cómo te fue hoy? Revisemos juntos.';

  const notif = new Notification({ title, body });
  notif.on('click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.webContents.send('routine:start', kind);
    }
  });
  notif.show();

  // si la ventana ya está abierta, abre la rutina directamente
  if (mainWindow && mainWindow.isVisible()) {
    mainWindow.webContents.send('routine:start', kind);
  }
}

// ====================== VENTANAS ======================
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1150, height: 770, minWidth: 850, minHeight: 580,
    title: 'Brain Dump',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    },
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    show: false
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', e => { if (!app.isQuitting) { e.preventDefault(); mainWindow.hide(); } });
}

function createQuickWindow() {
  if (quickWindow) { quickWindow.show(); quickWindow.focus(); return; }
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  quickWindow = new BrowserWindow({
    width: 600, height: 180,
    x: Math.floor((width-600)/2), y: Math.floor(height/3),
    frame: false, resizable: false, alwaysOnTop: true, skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  quickWindow.loadFile(path.join(__dirname, 'quick.html'));
  quickWindow.on('blur', () => { if (quickWindow && !quickWindow.isDestroyed()) quickWindow.hide(); });
  quickWindow.on('closed', () => { quickWindow = null; });
}

function toggleQuickWindow() {
  if (!quickWindow) createQuickWindow();
  else if (quickWindow.isVisible()) quickWindow.hide();
  else { quickWindow.show(); quickWindow.focus(); }
}

function createTray() {
  tray = new Tray(path.join(__dirname, '..', 'assets', 'icon.png'));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Captura rápida (Ctrl+Shift+Espacio)', click: toggleQuickWindow },
    { label: 'Abrir Brain Dump', click: () => mainWindow && mainWindow.show() },
    { type: 'separator' },
    { label: '☀️ Rutina de mañana', click: () => {
      if (mainWindow) { mainWindow.show(); mainWindow.webContents.send('routine:start', 'morning'); }
    }},
    { label: '🌙 Rutina de cierre', click: () => {
      if (mainWindow) { mainWindow.show(); mainWindow.webContents.send('routine:start', 'evening'); }
    }},
    { type: 'separator' },
    { label: 'Salir', click: () => { app.isQuitting = true; app.quit(); } }
  ]));
  tray.setToolTip('Brain Dump');
  tray.on('click', () => mainWindow && mainWindow.show());
}

// ====================== IPC ======================
// Items
ipcMain.handle('items:list', (e, opts) => {
  if (typeof opts === 'string') {
    // compatibilidad: si se pasa string, es el status
    return db.prepare('SELECT i.*, p.name as project_name FROM items i LEFT JOIN projects p ON i.project_id=p.id WHERE i.status=? ORDER BY i.priority DESC, i.created_at DESC').all(opts);
  }
  const { status, project_id } = opts || {};
  let sql = 'SELECT i.*, p.name as project_name FROM items i LEFT JOIN projects p ON i.project_id=p.id WHERE 1=1';
  const params = [];
  if (status) { sql += ' AND i.status=?'; params.push(status); }
  if (project_id) { sql += ' AND i.project_id=?'; params.push(project_id); }
  sql += ' ORDER BY i.priority DESC, i.created_at DESC';
  return db.prepare(sql).all(...params);
});
ipcMain.handle('items:create', (e, d) => {
  const r = db.prepare('INSERT INTO items (content, tag, status, due_date, project_id, priority) VALUES (?,?,?,?,?,?)')
    .run(d.content, d.tag || null, d.status || 'inbox', d.due_date || null, d.project_id || null, d.priority || 0);
  return { id: r.lastInsertRowid };
});
ipcMain.handle('items:update', (e, { id, fields }) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE items SET ${keys.map(k=>`${k}=?`).join(',')} WHERE id=?`)
    .run(...keys.map(k=>fields[k]), id);
  return true;
});
ipcMain.handle('items:complete', (e, id) => {
  db.prepare("UPDATE items SET status='done', completed_at=datetime('now','localtime') WHERE id=?").run(id);
  return true;
});
ipcMain.handle('items:delete', (e, id) => { db.prepare('DELETE FROM items WHERE id=?').run(id); return true; });
ipcMain.handle('items:counts', () => {
  const rows = db.prepare("SELECT status, COUNT(*) c FROM items GROUP BY status").all();
  const counts = { inbox:0, today:0, pending:0, idea:0, done:0 };
  rows.forEach(r => counts[r.status] = r.c);
  counts.events = db.prepare("SELECT COUNT(*) c FROM events WHERE event_date >= date('now','localtime')").get().c;
  return counts;
});
ipcMain.handle('items:search', (e, q) => db.prepare("SELECT * FROM items WHERE content LIKE ? ORDER BY created_at DESC LIMIT 50").all(`%${q}%`));

// Events
ipcMain.handle('events:list', (e, { from, to } = {}) => {
  let sql = 'SELECT * FROM events WHERE 1=1'; const p = [];
  if (from) { sql += ' AND event_date >= ?'; p.push(from); }
  if (to) { sql += ' AND event_date <= ?'; p.push(to); }
  sql += ' ORDER BY event_date, event_time';
  return db.prepare(sql).all(...p);
});
ipcMain.handle('events:create', (e, ev) => {
  const r = db.prepare('INSERT INTO events (title, event_date, event_time, location, notes, reminder_minutes) VALUES (?,?,?,?,?,?)')
    .run(ev.title, ev.event_date, ev.event_time || null, ev.location || null, ev.notes || null, ev.reminder_minutes ?? config.reminderMinutes);
  scheduleEventReminder(db.prepare('SELECT * FROM events WHERE id=?').get(r.lastInsertRowid));
  return { id: r.lastInsertRowid };
});
ipcMain.handle('events:update', (e, { id, fields }) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE events SET ${keys.map(k=>`${k}=?`).join(',')} WHERE id=?`).run(...keys.map(k=>fields[k]), id);
  if (reminderTimers.has(id)) { clearTimeout(reminderTimers.get(id)); reminderTimers.delete(id); }
  scheduleEventReminder(db.prepare('SELECT * FROM events WHERE id=?').get(id));
  return true;
});
ipcMain.handle('events:delete', (e, id) => {
  if (reminderTimers.has(id)) { clearTimeout(reminderTimers.get(id)); reminderTimers.delete(id); }
  const ev = db.prepare('SELECT google_event_id FROM events WHERE id=?').get(id);
  if (ev && ev.google_event_id && gcal && gcal.isConnected()) {
    db.prepare("UPDATE events SET deleted=1 WHERE id=?").run(id);
    gcal.sync();
  } else {
    db.prepare('DELETE FROM events WHERE id=?').run(id);
  }
  return true;
});

// IA
ipcMain.handle('ai:classify', async (e, text) => {
  try { return { ok: true, result: await classifyInput(text) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:summary', async () => {
  try { return { ok: true, text: await aiDailySummary() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:prioritize', async () => {
  try { return { ok: true, text: await aiPrioritize() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:morning', async () => {
  try {
    const text = await aiMorningRoutine();
    config.lastMorningRoutine = new Date().toISOString().slice(0,10);
    saveConfig();
    return { ok: true, text };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:evening', async () => {
  try {
    const text = await aiEveningRoutine();
    config.lastEveningRoutine = new Date().toISOString().slice(0,10);
    saveConfig();
    return { ok: true, text };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:chat', async (e, message) => {
  try { return { ok: true, ...(await aiChat(message)) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:execute', (e, proposals) => {
  try { return { ok: true, results: aiExecuteProposals(proposals) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:history', () => db.prepare("SELECT role, content FROM chat_history WHERE role IN ('user','assistant') ORDER BY id ASC LIMIT 200").all());
ipcMain.handle('ai:clearHistory', () => { db.prepare('DELETE FROM chat_history').run(); return true; });

// Journal (notas del día)
ipcMain.handle('journal:add', (e, { kind, content }) => {
  db.prepare("INSERT INTO journal (entry_date, kind, content) VALUES (date('now','localtime'), ?, ?)").run(kind, content);
  return true;
});
ipcMain.handle('journal:today', () => db.prepare("SELECT * FROM journal WHERE entry_date = date('now','localtime') ORDER BY id DESC").all());

// Config
ipcMain.handle('config:get', () => {
  const safe = { ...config };
  if (safe.apiKey) safe.apiKeyMasked = '••••' + safe.apiKey.slice(-4);
  delete safe.apiKey;
  return safe;
});
ipcMain.handle('config:set', (e, updates) => {
  Object.assign(config, updates);
  saveConfig();
  // reagendar rutinas si cambiaron horas
  scheduleRoutine('morning'); scheduleRoutine('evening');
  return true;
});

// Dashboard data (todo en una sola llamada)
ipcMain.handle('dashboard:data', () => {
  const ctx = buildContext();
  return {
    todayEvents: ctx.todayEvents,
    todayTasks: ctx.todayTasks,
    inboxCount: ctx.inbox.length,
    pendingCount: ctx.pending.length,
    upcomingEvents: ctx.upcomingEvents,
    leftoverCount: ctx.yesterdayLeftover.length,
    activeProject: ctx.activeProject,
    projectTasks: ctx.projectTasks,
    routineDone: {
      morning: config.lastMorningRoutine === ctx.today,
      evening: config.lastEveningRoutine === ctx.today
    }
  };
});

ipcMain.on('quick:close', () => quickWindow && quickWindow.hide());
ipcMain.on('quick:saved', (e, info) => {
  if (quickWindow) quickWindow.hide();
  new Notification({
    title: info?.type === 'event' ? '📅 Evento guardado' : info?.type === 'idea' ? '💡 Idea guardada' : '✓ Guardado',
    body: info?.summary || 'Capturado'
  }).show();
  if (mainWindow) mainWindow.webContents.send('refresh');
});


// ====================== PROJECTS IPC ======================
ipcMain.handle('projects:list', () => {
  return db.prepare(`
    SELECT p.*,
      COUNT(CASE WHEN i.status != 'done' THEN 1 END) as tasks_pending,
      COUNT(CASE WHEN i.status = 'done' THEN 1 END) as tasks_done
    FROM projects p
    LEFT JOIN items i ON i.project_id = p.id
    GROUP BY p.id
    ORDER BY p.is_active DESC, p.created_at DESC
  `).all();
});

ipcMain.handle('projects:get', (e, id) => {
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
  if (!p) return null;
  p.tasks = db.prepare('SELECT i.*, p.name as project_name FROM items i LEFT JOIN projects p ON i.project_id=p.id WHERE i.project_id=? ORDER BY i.priority DESC, i.status, i.created_at DESC').all(id);
  p.stats = getProjectStats(id);
  return p;
});

ipcMain.handle('projects:create', (e, d) => {
  const r = db.prepare('INSERT INTO projects (name, description, objective, client, stack, deadline, context, status) VALUES (?,?,?,?,?,?,?,?)')
    .run(d.name, d.description || null, d.objective || null, d.client || null, d.stack || null, d.deadline || null, d.context || null, 'active');
  return { id: r.lastInsertRowid };
});

ipcMain.handle('projects:update', (e, { id, fields }) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE projects SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`)
    .run(...keys.map(k => fields[k]), id);
  return true;
});

ipcMain.handle('projects:delete', (e, id) => {
  // Desvincular tareas del proyecto (no eliminarlas)
  db.prepare('UPDATE items SET project_id=NULL WHERE project_id=?').run(id);
  db.prepare('DELETE FROM projects WHERE id=?').run(id);
  return true;
});

ipcMain.handle('projects:setActive', (e, id) => {
  db.prepare('UPDATE projects SET is_active=0').run();
  if (id) db.prepare('UPDATE projects SET is_active=1 WHERE id=?').run(id);
  return true;
});

ipcMain.handle('projects:getActive', () => getActiveProject());

ipcMain.handle('projects:summary', async (e, id) => {
  try {
    const p = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
    if (!p) return { ok: false, error: 'Proyecto no encontrado' };
    const tasks = db.prepare("SELECT id, content, status, priority FROM items WHERE project_id=? ORDER BY priority DESC, status").all(id);
    const stats = getProjectStats(id);
    const context = `PROYECTO: ${p.name}
Objetivo: ${p.objective || 'No definido'}
Cliente: ${p.client || 'N/A'} | Stack: ${p.stack || 'N/A'} | Deadline: ${p.deadline || 'Sin fecha'}
Contexto: ${p.context || 'Sin notas'}

TAREAS (${stats.done} completadas de ${stats.total}):
${tasks.map(t => `[${t.status}] ${t.content}`).join('\n') || '(sin tareas)'}`;

    const msg = await groqChat([
      { role: 'system', content: 'Eres un gestor de proyectos experto. Habla en español, sé conciso. Analiza el estado del proyecto y da un resumen ejecutivo: qué va bien, qué está bloqueado, qué hay que hacer ahora. Máximo 8 líneas.' },
      { role: 'user', content: context }
    ], { temperature: 0.4 });
    return { ok: true, text: msg.content };
  } catch (err) { return { ok: false, error: err.message }; }
});

// dashboard:data actualizado con proyecto activo
// ====================== GOOGLE CALENDAR IPC ======================
function initGcal() {
  gcal = new GoogleCalendarSync({
    db,
    safeStorage,
    getUserDataPath: (f) => path.join(app.getPath('userData'), f),
    onSyncComplete: (result) => {
      if (mainWindow) mainWindow.webContents.send('gcal:syncComplete', result);
      if (result.ok) reloadAllReminders();
    },
    onStatusChange: (status) => {
      if (mainWindow) mainWindow.webContents.send('gcal:status', status);
    }
  });

  const savedCredsPath = config.googleCredsPath;
  if (savedCredsPath && fs.existsSync(savedCredsPath)) {
    gcal.loadCredentials(savedCredsPath);
  }
  gcal.loadTokens();
  if (gcal.isConnected()) gcal.startAutoSync(15);
}

ipcMain.handle('gcal:connect', async (e, credentialsPath) => {
  try {
    if (!credentialsPath || !fs.existsSync(credentialsPath))
      return { ok: false, error: 'Ruta de credenciales no válida' };
    config.googleCredsPath = credentialsPath;
    saveConfig();
    await gcal.authorize(credentialsPath);
    await gcal.ensureBrainDumpCalendar();
    gcal.startAutoSync(15);
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('gcal:sync', async () => {
  if (!gcal) return { ok: false, error: 'No inicializado' };
  return await gcal.sync();
});

ipcMain.handle('gcal:status', () => {
  if (!gcal) return { connected: false };
  return gcal.getStatus();
});

ipcMain.handle('gcal:disconnect', () => {
  if (gcal) gcal.disconnect();
  config.googleCredsPath = null;
  saveConfig();
  return { ok: true };
});

ipcMain.handle('gcal:pickCredentials', async () => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Selecciona el archivo client_secret.json de Google',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

// ====================== CICLO DE VIDA ======================
app.whenReady().then(() => {
  loadConfig();
  initDatabase();
  migrateDatabase();
  createMainWindow();
  createTray();
  reloadAllReminders();
  scheduleRoutine('morning');
  scheduleRoutine('evening');
  setInterval(reloadAllReminders, 30 * 60000);
  initGcal();

  if (!globalShortcut.register('CommandOrControl+Shift+Space', toggleQuickWindow))
    console.error('No se pudo registrar atajo');
});
app.on('window-all-closed', () => {});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  reminderTimers.forEach(t => clearTimeout(t));
  if (routineTimers.morning) clearTimeout(routineTimers.morning);
  if (routineTimers.evening) clearTimeout(routineTimers.evening);
  if (gcal) gcal.stopAutoSync();
  if (db) db.close();
});
