const { app, BrowserWindow, globalShortcut, ipcMain, Tray, Menu, Notification, screen, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

let mainWindow = null;
let quickWindow = null;
let tray = null;
let db = null;
let config = {};
let configPath = '';
const reminderTimers = new Map(); // event_id -> Timeout

// ---------- CONFIG (con safeStorage) ----------
function loadConfig() {
  configPath = path.join(app.getPath('userData'), 'config.json');
  try {
    if (fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      // desencriptar api key
      if (raw.apiKeyEncrypted && safeStorage.isEncryptionAvailable()) {
        try {
          raw.apiKey = safeStorage.decryptString(Buffer.from(raw.apiKeyEncrypted, 'base64'));
        } catch (e) { raw.apiKey = ''; }
      }
      config = raw;
    }
  } catch (e) {
    console.error('Error cargando config:', e);
  }
  // defaults
  config.model = config.model || 'llama-3.1-8b-instant';
  config.reminderMinutes = config.reminderMinutes !== undefined ? config.reminderMinutes : 60;
  config.language = config.language || 'es';
}

function saveConfig() {
  const toSave = { ...config };
  if (config.apiKey && safeStorage.isEncryptionAvailable()) {
    toSave.apiKeyEncrypted = safeStorage.encryptString(config.apiKey).toString('base64');
    delete toSave.apiKey;
  }
  fs.writeFileSync(configPath, JSON.stringify(toSave, null, 2));
}

// ---------- BASE DE DATOS ----------
function initDatabase() {
  const dbPath = path.join(app.getPath('userData'), 'braindump.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'inbox',
      tag TEXT,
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
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_event_date ON events(event_date);

    CREATE TABLE IF NOT EXISTS chat_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );
  `);
}

// ---------- IA (Groq) ----------
async function groqChat(messages, { temperature = 0.3, json = false } = {}) {
  if (!config.apiKey) throw new Error('No hay API key configurada. Ve a Configuración.');
  const body = {
    model: config.model,
    messages,
    temperature
  };
  if (json) body.response_format = { type: 'json_object' };

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.apiKey}`
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq error ${res.status}: ${err}`);
  }
  const data = await res.json();
  return data.choices[0].message.content;
}

// ---------- IA: clasificar entrada ----------
async function classifyInput(text) {
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const dayName = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'][today.getDay()];

  const system = `Eres un asistente que clasifica entradas del usuario y extrae información estructurada. Responde SIEMPRE en JSON válido y en español.

Hoy es ${dayName} ${todayStr}.

Clasifica la entrada en uno de estos tipos:
- "event": tiene fecha/hora específica (reunión, examen, cita, vencimiento con fecha)
- "task": acción a realizar (verbos: llamar, comprar, revisar, enviar, terminar)
- "idea": pensamiento, propuesta, recordatorio sin acción inmediata

Para eventos extrae: title, event_date (YYYY-MM-DD), event_time (HH:MM 24h, opcional), location (opcional), notes (opcional)
Para tareas extrae: content, status ("today" si menciona hoy o es urgente, "pending" si tiene plazo, "inbox" por defecto), due_date (YYYY-MM-DD, opcional)
Para ideas extrae: content

Reglas de fechas:
- "mañana" = ${new Date(today.getTime()+86400000).toISOString().slice(0,10)}
- "pasado mañana" = ${new Date(today.getTime()+2*86400000).toISOString().slice(0,10)}
- "el viernes", "este viernes" = próximo viernes
- "la próxima semana" = lunes siguiente
- Si dice "a las 3pm" interpreta como 15:00

Formato de respuesta JSON:
{
  "type": "event" | "task" | "idea",
  "data": { ...campos según tipo... }
}`;

  const content = await groqChat([
    { role: 'system', content: system },
    { role: 'user', content: text }
  ], { temperature: 0.1, json: true });

  return JSON.parse(content);
}

// ---------- IA: resumen del día ----------
async function aiDailySummary() {
  const today = new Date().toISOString().slice(0, 10);
  const events = db.prepare("SELECT * FROM events WHERE event_date = ? ORDER BY event_time").all(today);
  const todayTasks = db.prepare("SELECT * FROM items WHERE status = 'today'").all();
  const inbox = db.prepare("SELECT * FROM items WHERE status = 'inbox' ORDER BY created_at DESC LIMIT 10").all();

  const context = `EVENTOS DE HOY:\n${events.map(e => `- ${e.event_time || ''} ${e.title}${e.location ? ' @ '+e.location : ''}`).join('\n') || '(ninguno)'}\n\nTAREAS DEL DÍA:\n${todayTasks.map(t => `- ${t.content}`).join('\n') || '(ninguna)'}\n\nINBOX SIN PROCESAR:\n${inbox.map(t => `- ${t.content}`).join('\n') || '(vacío)'}`;

  return await groqChat([
    { role: 'system', content: 'Eres un asistente personal cálido y conciso. Habla en español. Da un resumen ejecutivo del día en máximo 4-5 líneas, destacando lo más importante y sugiriendo un foco. Sin emojis excesivos. Tono natural.' },
    { role: 'user', content: `Resume mi día con esta info:\n\n${context}` }
  ], { temperature: 0.5 });
}

// ---------- IA: priorizar tareas de Hoy ----------
async function aiPrioritize() {
  const today = db.prepare("SELECT id, content FROM items WHERE status = 'today'").all();
  if (today.length === 0) return 'No tienes nada en "Hoy" para priorizar.';

  const list = today.map((t, i) => `${i+1}. [id=${t.id}] ${t.content}`).join('\n');
  return await groqChat([
    { role: 'system', content: 'Eres un coach de productividad. Habla en español. Analiza tareas y sugiere un orden óptimo. Sé breve (1-2 líneas por tarea explicando por qué va en ese orden). Considera: urgencia, dependencias, energía mental requerida (cosas duras primero).' },
    { role: 'user', content: `Ordena estas tareas y dime por qué:\n\n${list}` }
  ], { temperature: 0.4 });
}

// ---------- IA: chat con contexto ----------
async function aiChat(userMessage) {
  // Guardar pregunta
  db.prepare("INSERT INTO chat_history (role, content) VALUES ('user', ?)").run(userMessage);

  // Contexto: items recientes + eventos próximos
  const items = db.prepare("SELECT content, status, created_at FROM items WHERE status != 'done' ORDER BY created_at DESC LIMIT 30").all();
  const upcomingEvents = db.prepare("SELECT title, event_date, event_time, location FROM events WHERE event_date >= date('now', 'localtime') ORDER BY event_date, event_time LIMIT 15").all();
  const recentHistory = db.prepare("SELECT role, content FROM chat_history ORDER BY id DESC LIMIT 10").all().reverse();

  const context = `INFO ACTUAL DEL USUARIO:
TAREAS/IDEAS:
${items.map(i => `[${i.status}] ${i.content}`).join('\n') || '(vacío)'}

EVENTOS PRÓXIMOS:
${upcomingEvents.map(e => `${e.event_date} ${e.event_time || ''} - ${e.title}${e.location ? ' @ '+e.location : ''}`).join('\n') || '(ninguno)'}`;

  const messages = [
    { role: 'system', content: `Eres el asistente personal del usuario. Habla en español, tono cercano y útil. Tienes acceso a sus tareas y eventos. Responde con base en esa info. Si te preguntan algo que no está en sus datos, dilo claramente. Sé conciso.\n\n${context}` },
    ...recentHistory.slice(0, -1).map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: userMessage }
  ];

  const response = await groqChat(messages, { temperature: 0.5 });
  db.prepare("INSERT INTO chat_history (role, content) VALUES ('assistant', ?)").run(response);
  return response;
}

// ---------- RECORDATORIOS ----------
function scheduleEventReminder(event) {
  if (!event.event_time || event.reminded) return;
  const [h, m] = event.event_time.split(':').map(Number);
  const [Y, M, D] = event.event_date.split('-').map(Number);
  const eventTime = new Date(Y, M - 1, D, h, m).getTime();
  const reminderTime = eventTime - (event.reminder_minutes || 60) * 60 * 1000;
  const now = Date.now();
  const delay = reminderTime - now;
  if (delay <= 0 || delay > 7 * 24 * 60 * 60 * 1000) return; // solo próximas 7 días

  if (reminderTimers.has(event.id)) clearTimeout(reminderTimers.get(event.id));

  const timer = setTimeout(() => {
    new Notification({
      title: `⏰ En ${event.reminder_minutes} min: ${event.title}`,
      body: `${event.event_time}${event.location ? ' @ ' + event.location : ''}`
    }).show();
    db.prepare("UPDATE events SET reminded = 1 WHERE id = ?").run(event.id);
    reminderTimers.delete(event.id);
  }, delay);

  reminderTimers.set(event.id, timer);
}

function reloadAllReminders() {
  reminderTimers.forEach(t => clearTimeout(t));
  reminderTimers.clear();
  const upcoming = db.prepare("SELECT * FROM events WHERE event_date >= date('now', 'localtime') AND reminded = 0").all();
  upcoming.forEach(scheduleEventReminder);
}

// ---------- VENTANAS ----------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 800,
    minHeight: 550,
    title: 'Brain Dump',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    show: false
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); mainWindow.hide(); }
  });
}

function createQuickWindow() {
  if (quickWindow) { quickWindow.show(); quickWindow.focus(); return; }
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  quickWindow = new BrowserWindow({
    width: 600, height: 160,
    x: Math.floor((width - 600) / 2),
    y: Math.floor(height / 3),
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
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  tray = new Tray(iconPath);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Captura rápida (Ctrl+Shift+Espacio)', click: toggleQuickWindow },
    { label: 'Abrir Brain Dump', click: () => mainWindow && mainWindow.show() },
    { type: 'separator' },
    { label: 'Salir', click: () => { app.isQuitting = true; app.quit(); } }
  ]));
  tray.setToolTip('Brain Dump');
  tray.on('click', () => mainWindow && mainWindow.show());
}

// ---------- IPC ----------
// Items
ipcMain.handle('items:list', (e, status) => {
  return status
    ? db.prepare('SELECT * FROM items WHERE status = ? ORDER BY created_at DESC').all(status)
    : db.prepare('SELECT * FROM items ORDER BY created_at DESC').all();
});
ipcMain.handle('items:create', (e, { content, tag, status, due_date }) => {
  const stmt = db.prepare('INSERT INTO items (content, tag, status, due_date) VALUES (?, ?, ?, ?)');
  const r = stmt.run(content, tag || null, status || 'inbox', due_date || null);
  return { id: r.lastInsertRowid };
});
ipcMain.handle('items:update', (e, { id, fields }) => {
  const keys = Object.keys(fields);
  const setClause = keys.map(k => `${k} = ?`).join(', ');
  db.prepare(`UPDATE items SET ${setClause} WHERE id = ?`).run(...keys.map(k => fields[k]), id);
  return true;
});
ipcMain.handle('items:complete', (e, id) => {
  db.prepare("UPDATE items SET status='done', completed_at=datetime('now','localtime') WHERE id=?").run(id);
  return true;
});
ipcMain.handle('items:delete', (e, id) => { db.prepare('DELETE FROM items WHERE id=?').run(id); return true; });
ipcMain.handle('items:counts', () => {
  const rows = db.prepare("SELECT status, COUNT(*) c FROM items GROUP BY status").all();
  const counts = { inbox: 0, today: 0, pending: 0, idea: 0, done: 0 };
  rows.forEach(r => counts[r.status] = r.c);
  counts.events = db.prepare("SELECT COUNT(*) c FROM events WHERE event_date >= date('now','localtime')").get().c;
  return counts;
});
ipcMain.handle('items:search', (e, q) => {
  return db.prepare("SELECT * FROM items WHERE content LIKE ? ORDER BY created_at DESC LIMIT 50").all(`%${q}%`);
});

// Events
ipcMain.handle('events:list', (e, { from, to } = {}) => {
  let sql = 'SELECT * FROM events WHERE 1=1';
  const params = [];
  if (from) { sql += ' AND event_date >= ?'; params.push(from); }
  if (to) { sql += ' AND event_date <= ?'; params.push(to); }
  sql += ' ORDER BY event_date, event_time';
  return db.prepare(sql).all(...params);
});
ipcMain.handle('events:create', (e, ev) => {
  const stmt = db.prepare('INSERT INTO events (title, event_date, event_time, location, notes, reminder_minutes) VALUES (?,?,?,?,?,?)');
  const r = stmt.run(ev.title, ev.event_date, ev.event_time || null, ev.location || null, ev.notes || null, ev.reminder_minutes ?? config.reminderMinutes);
  const newEvent = db.prepare('SELECT * FROM events WHERE id=?').get(r.lastInsertRowid);
  scheduleEventReminder(newEvent);
  return { id: r.lastInsertRowid };
});
ipcMain.handle('events:update', (e, { id, fields }) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE events SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`)
    .run(...keys.map(k => fields[k]), id);
  // reagendar
  if (reminderTimers.has(id)) { clearTimeout(reminderTimers.get(id)); reminderTimers.delete(id); }
  const updated = db.prepare('SELECT * FROM events WHERE id=?').get(id);
  if (updated) scheduleEventReminder(updated);
  return true;
});
ipcMain.handle('events:delete', (e, id) => {
  if (reminderTimers.has(id)) { clearTimeout(reminderTimers.get(id)); reminderTimers.delete(id); }
  db.prepare('DELETE FROM events WHERE id=?').run(id);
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
ipcMain.handle('ai:chat', async (e, message) => {
  try { return { ok: true, text: await aiChat(message) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ai:history', () => {
  return db.prepare('SELECT role, content FROM chat_history ORDER BY id ASC LIMIT 200').all();
});
ipcMain.handle('ai:clearHistory', () => {
  db.prepare('DELETE FROM chat_history').run();
  return true;
});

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
  return true;
});

// Quick window
ipcMain.on('quick:close', () => { if (quickWindow) quickWindow.hide(); });
ipcMain.on('quick:saved', (e, info) => {
  if (quickWindow) quickWindow.hide();
  new Notification({
    title: info?.type === 'event' ? '📅 Evento guardado' : info?.type === 'idea' ? '💡 Idea guardada' : '✓ Guardado',
    body: info?.summary || 'Capturado en el inbox'
  }).show();
  if (mainWindow) mainWindow.webContents.send('refresh');
});

// ---------- CICLO DE VIDA ----------
app.whenReady().then(() => {
  loadConfig();
  initDatabase();
  createMainWindow();
  createTray();
  reloadAllReminders();
  // Re-evaluar recordatorios cada 30 min (por si la app está abierta mucho tiempo)
  setInterval(reloadAllReminders, 30 * 60 * 1000);

  if (!globalShortcut.register('CommandOrControl+Shift+Space', toggleQuickWindow)) {
    console.error('No se pudo registrar el atajo global');
  }
});
app.on('window-all-closed', () => {});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  reminderTimers.forEach(t => clearTimeout(t));
  if (db) db.close();
});
