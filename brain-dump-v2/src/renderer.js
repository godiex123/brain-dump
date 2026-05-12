// ============ ESTADO ============
let currentView = 'inbox';
let editingEventId = null;

const VIEW_TITLES = {
  inbox: 'Inbox', today: 'Hoy', pending: 'Pendientes',
  idea: 'Ideas', done: 'Hecho'
};
const TASK_VIEWS = ['inbox', 'today', 'pending', 'idea', 'done'];

// ============ HELPERS ============
function $(id) { return document.getElementById(id); }
function escapeHtml(s) { const d = document.createElement('div'); d.textContent = s ?? ''; return d.innerHTML; }
function formatDate(s) {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T'));
  const now = new Date();
  const diff = Math.floor((now - d) / 60000);
  if (diff < 1) return 'ahora';
  if (diff < 60) return `hace ${diff} min`;
  if (diff < 1440) return `hace ${Math.floor(diff/60)} h`;
  if (diff < 10080) return `hace ${Math.floor(diff/1440)} días`;
  return d.toLocaleDateString('es-ES');
}
function showLoader(text = 'Procesando...') { $('loader-text').textContent = text; $('loader').style.display = 'flex'; }
function hideLoader() { $('loader').style.display = 'none'; }

// ============ NAVEGACIÓN ============
function switchView(view) {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
  document.querySelector(`.nav-item[data-view="${view}"]`)?.classList.add('active');

  // Ocultar todas las vistas
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

  if (TASK_VIEWS.includes(view)) {
    currentView = view;
    $('view-tasks').classList.add('active');
    $('view-title').textContent = VIEW_TITLES[view];
    renderItems();
  } else if (view === 'calendar') {
    $('view-calendar').classList.add('active');
    renderEvents();
  } else if (view === 'assistant') {
    $('view-assistant').classList.add('active');
    loadChatHistory();
  }
}

document.querySelectorAll('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});

// ============ TAREAS ============
async function renderItems() {
  const items = await window.api.list(currentView);
  const list = $('items'), empty = $('empty');
  list.innerHTML = '';
  if (items.length === 0) { empty.style.display = 'block'; }
  else {
    empty.style.display = 'none';
    items.forEach(i => list.appendChild(renderItem(i)));
  }
  updateCounts();
}

function renderItem(item) {
  const el = document.createElement('div');
  el.className = 'item' + (item.status === 'done' ? ' done' : '');
  el.dataset.id = item.id;
  const due = item.due_date ? ` · vence ${item.due_date}` : '';
  el.innerHTML = `
    <input type="checkbox" class="item-checkbox" ${item.status === 'done' ? 'checked' : ''}>
    <div class="item-body">
      <div class="item-content">${escapeHtml(item.content)}</div>
      <div class="item-meta">
        <span class="tag tag-${item.status}">${item.status}</span>
        <span>${formatDate(item.created_at)}${due}</span>
      </div>
    </div>
    <div class="item-actions">
      <button class="move" title="Mover">↪</button>
      <button class="delete" title="Eliminar">🗑</button>
    </div>
  `;
  el.querySelector('.item-checkbox').addEventListener('change', async e => {
    if (e.target.checked) await window.api.complete(item.id);
    else await window.api.update(item.id, { status: 'inbox', completed_at: null });
    renderItems();
  });
  el.querySelector('.delete').addEventListener('click', async () => {
    if (confirm('¿Eliminar este item?')) { await window.api.remove(item.id); renderItems(); }
  });
  el.querySelector('.move').addEventListener('click', async () => {
    const order = ['inbox', 'today', 'pending', 'idea'];
    const idx = order.indexOf(item.status);
    await window.api.update(item.id, { status: order[(idx + 1) % order.length] });
    renderItems();
  });
  return el;
}

// Añadir simple (Enter)
$('quick-add').addEventListener('keydown', async e => {
  if (e.key === 'Enter' && e.target.value.trim()) {
    await window.api.create({ content: e.target.value.trim(), status: TASK_VIEWS.includes(currentView) && currentView !== 'done' ? currentView : 'inbox' });
    e.target.value = '';
    renderItems();
  }
});

// Añadir con IA (✨)
$('quick-add-ai').addEventListener('click', async () => {
  const text = $('quick-add').value.trim();
  if (!text) return;
  await processWithAI(text, false);
  $('quick-add').value = '';
});

async function processWithAI(text, fromQuick) {
  showLoader('Pensando...');
  try {
    const r = await window.api.aiClassify(text);
    if (!r.ok) throw new Error(r.error);
    const { type, data } = r.result;
    let summary = '';
    if (type === 'event') {
      await window.api.eventCreate({
        title: data.title, event_date: data.event_date,
        event_time: data.event_time, location: data.location, notes: data.notes
      });
      summary = `📅 ${data.title} · ${data.event_date}${data.event_time ? ' ' + data.event_time : ''}`;
    } else {
      await window.api.create({
        content: data.content || text,
        status: type === 'idea' ? 'idea' : (data.status || 'inbox'),
        due_date: data.due_date
      });
      summary = (type === 'idea' ? '💡 ' : '✓ ') + (data.content || text).slice(0, 50);
    }
    hideLoader();
    if (fromQuick) return { type, summary };
    renderItems();
    updateCounts();
  } catch (err) {
    hideLoader();
    alert('Error con la IA: ' + err.message);
    if (fromQuick) throw err;
  }
}

// ============ EVENTOS ============
async function renderEvents() {
  const events = await window.api.eventsList({ from: new Date().toISOString().slice(0,10) });
  const list = $('events-list'), empty = $('events-empty');
  list.innerHTML = '';
  if (events.length === 0) { empty.style.display = 'block'; }
  else {
    empty.style.display = 'none';
    events.forEach(e => list.appendChild(renderEvent(e)));
  }
  updateCounts();
}

function renderEvent(ev) {
  const el = document.createElement('div');
  el.className = 'event-card';
  const d = new Date(ev.event_date + 'T00:00:00');
  const today = new Date(); today.setHours(0,0,0,0);
  if (d.getTime() === today.getTime()) el.classList.add('today');
  if (d < today) el.classList.add('past');

  const months = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
  el.innerHTML = `
    <div class="event-date-box">
      <div class="day">${d.getDate()}</div>
      <div class="month">${months[d.getMonth()]}</div>
    </div>
    <div class="event-info">
      <div class="event-title">${escapeHtml(ev.title)}</div>
      <div class="event-meta">${ev.event_time ? '🕐 ' + ev.event_time + ' · ' : ''}${ev.location ? '📍 ' + escapeHtml(ev.location) : ''}</div>
      ${ev.notes ? `<div class="event-notes">${escapeHtml(ev.notes)}</div>` : ''}
    </div>
    <div class="event-actions">
      <button class="edit">✎</button>
      <button class="delete">🗑</button>
    </div>
  `;
  el.querySelector('.edit').addEventListener('click', () => openEventModal(ev));
  el.querySelector('.delete').addEventListener('click', async () => {
    if (confirm(`¿Eliminar "${ev.title}"?`)) { await window.api.eventDelete(ev.id); renderEvents(); }
  });
  return el;
}

// Modal de evento
$('new-event-btn').addEventListener('click', () => openEventModal());
function openEventModal(ev = null) {
  editingEventId = ev?.id || null;
  $('event-modal-title').textContent = ev ? 'Editar evento' : 'Nuevo evento';
  $('ev-title').value = ev?.title || '';
  $('ev-date').value = ev?.event_date || new Date().toISOString().slice(0,10);
  $('ev-time').value = ev?.event_time || '';
  $('ev-location').value = ev?.location || '';
  $('ev-notes').value = ev?.notes || '';
  $('ev-reminder').value = ev?.reminder_minutes ?? 60;
  $('event-modal').classList.add('active');
  setTimeout(() => $('ev-title').focus(), 50);
}
function closeEventModal() { $('event-modal').classList.remove('active'); editingEventId = null; }

$('ev-save').addEventListener('click', async () => {
  const title = $('ev-title').value.trim();
  const date = $('ev-date').value;
  if (!title || !date) { alert('Título y fecha son obligatorios'); return; }
  const data = {
    title, event_date: date,
    event_time: $('ev-time').value || null,
    location: $('ev-location').value.trim() || null,
    notes: $('ev-notes').value.trim() || null,
    reminder_minutes: parseInt($('ev-reminder').value) || 0
  };
  if (editingEventId) await window.api.eventUpdate(editingEventId, data);
  else await window.api.eventCreate(data);
  closeEventModal();
  renderEvents();
});

// ============ IA - CHAT Y ACCIONES ============
async function loadChatHistory() {
  const hist = await window.api.aiHistory();
  const c = $('chat-messages');
  c.innerHTML = '';
  if (hist.length === 0) {
    addChatMsg('system', 'Hola, soy tu asistente. Puedes preguntarme sobre tus tareas y eventos, o usar los botones de arriba.');
  } else {
    hist.forEach(m => addChatMsg(m.role, m.content));
  }
}

function addChatMsg(role, content) {
  const c = $('chat-messages');
  const el = document.createElement('div');
  el.className = 'chat-msg ' + role;
  el.textContent = content;
  c.appendChild(el);
  c.scrollTop = c.scrollHeight;
}

async function sendChatMsg() {
  const input = $('chat-input');
  const msg = input.value.trim();
  if (!msg) return;
  input.value = '';
  addChatMsg('user', msg);
  showLoader('La IA está pensando...');
  const r = await window.api.aiChat(msg);
  hideLoader();
  if (r.ok) addChatMsg('assistant', r.text);
  else addChatMsg('system', 'Error: ' + r.error);
}

$('chat-send').addEventListener('click', sendChatMsg);
$('chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChatMsg(); });

$('ai-summary-btn').addEventListener('click', async () => {
  showLoader('Resumiendo tu día...');
  const r = await window.api.aiSummary();
  hideLoader();
  addChatMsg('user', '[Resumen del día]');
  addChatMsg('assistant', r.ok ? r.text : 'Error: ' + r.error);
});

$('ai-prio-btn').addEventListener('click', async () => {
  showLoader('Analizando prioridades...');
  const r = await window.api.aiPrioritize();
  hideLoader();
  addChatMsg('user', '[Priorizar mi Hoy]');
  addChatMsg('assistant', r.ok ? r.text : 'Error: ' + r.error);
});

$('ai-clear-btn').addEventListener('click', async () => {
  if (confirm('¿Borrar todo el historial del chat?')) {
    await window.api.aiClearHistory();
    loadChatHistory();
  }
});

// ============ CONFIG ============
$('open-config').addEventListener('click', async () => {
  const cfg = await window.api.configGet();
  $('cfg-apikey').value = '';
  $('cfg-apikey').placeholder = cfg.apiKeyMasked || 'gsk_...';
  $('cfg-keystatus').textContent = cfg.apiKeyMasked ? `Hay una API key guardada: ${cfg.apiKeyMasked}` : 'No hay API key configurada.';
  $('cfg-model').value = cfg.model || 'llama-3.1-8b-instant';
  $('cfg-reminder').value = cfg.reminderMinutes ?? 60;
  $('config-modal').classList.add('active');
});

$('cfg-save').addEventListener('click', async () => {
  const updates = {
    model: $('cfg-model').value,
    reminderMinutes: parseInt($('cfg-reminder').value) || 60
  };
  const newKey = $('cfg-apikey').value.trim();
  if (newKey) updates.apiKey = newKey;
  await window.api.configSet(updates);
  $('config-modal').classList.remove('active');
});

// Links externos
document.addEventListener('click', e => {
  if (e.target.tagName === 'A' && e.target.href.startsWith('http')) {
    e.preventDefault();
    // En Electron sin shell expuesto al renderer, el link no se abrirá.
    // Para que abra en navegador, agregaríamos shell.openExternal en preload.
    // Por simplicidad, mostramos la URL para que el usuario la copie:
    alert('Abre en tu navegador:\n\n' + e.target.href);
  }
});

// Cerrar modales
document.querySelectorAll('[data-close]').forEach(b => {
  b.addEventListener('click', () => b.closest('.modal').classList.remove('active'));
});
document.querySelectorAll('.modal').forEach(m => {
  m.addEventListener('click', e => { if (e.target === m) m.classList.remove('active'); });
});

// ============ CONTADORES ============
async function updateCounts() {
  const c = await window.api.counts();
  $('c-inbox').textContent = c.inbox || 0;
  $('c-today').textContent = c.today || 0;
  $('c-pending').textContent = c.pending || 0;
  $('c-idea').textContent = c.idea || 0;
  $('c-done').textContent = c.done || 0;
  $('c-events').textContent = c.events || 0;
}

// ============ BÚSQUEDA ============
let searchTimeout;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(async () => {
    const q = $('search').value.trim();
    if (!q) { renderItems(); return; }
    if (!TASK_VIEWS.includes(currentView)) switchView('inbox');
    const items = await window.api.search(q);
    const list = $('items'), empty = $('empty');
    list.innerHTML = '';
    empty.style.display = items.length ? 'none' : 'block';
    $('view-title').textContent = `Búsqueda: "${q}"`;
    items.forEach(i => list.appendChild(renderItem(i)));
  }, 200);
});

// ============ INIT ============
window.api.onRefresh(() => {
  if (TASK_VIEWS.includes(currentView)) renderItems();
  else if (currentView === 'calendar') renderEvents();
  updateCounts();
});

renderItems();
