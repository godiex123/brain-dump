// ============ ESTADO ============
let currentView = 'dashboard';
let editingEventId = null;
let activeRoutine = null;
let pendingProposals = null; // { msgId, proposals }

const VIEW_TITLES = { inbox:'Inbox', today:'Hoy', pending:'Pendientes', idea:'Ideas', done:'Hecho' };
const TASK_VIEWS = ['inbox','today','pending','idea','done'];

// ============ HELPERS ============
function $(id) { return document.getElementById(id); }
function escapeHtml(s) { const d=document.createElement('div'); d.textContent=s??''; return d.innerHTML; }
function formatDate(s) {
  if (!s) return '';
  const d=new Date(s.replace(' ','T'));
  const diff=Math.floor((Date.now()-d)/60000);
  if (diff<1) return 'ahora';
  if (diff<60) return `hace ${diff} min`;
  if (diff<1440) return `hace ${Math.floor(diff/60)} h`;
  if (diff<10080) return `hace ${Math.floor(diff/1440)} días`;
  return d.toLocaleDateString('es-ES');
}
function showLoader(text='Procesando...') { $('loader-text').textContent=text; $('loader').style.display='flex'; }
function hideLoader() { $('loader').style.display='none'; }

// ============ NAVEGACIÓN ============
function switchView(view) {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
  const navBtn = document.querySelector(`.nav-item[data-view="${view}"]`);
  if (navBtn) navBtn.classList.add('active');

  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

  if (view === 'dashboard') {
    $('view-dashboard').classList.add('active');
    renderDashboard();
  } else if (TASK_VIEWS.includes(view)) {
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
  currentView = view;
}

document.querySelectorAll('.nav-item').forEach(b => b.addEventListener('click', () => switchView(b.dataset.view)));

// ============ DASHBOARD ============
async function renderDashboard() {
  const d = await window.api.dashboard();
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? '☀️ Buenos días' : hour < 19 ? '👋 Buenas tardes' : '🌙 Buenas noches';
  $('greeting').textContent = greeting;
  $('dash-date').textContent = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });

  // Estado de rutinas
  $('morning-status').textContent = d.routineDone.morning ? '✓ Ya completada hoy' : 'Planifica el día';
  $('evening-status').textContent = d.routineDone.evening ? '✓ Ya completada hoy' : 'Revisa cómo te fue';
  $('btn-morning').classList.toggle('done', d.routineDone.morning);
  $('btn-evening').classList.toggle('done', d.routineDone.evening);

  // Eventos de hoy
  $('dash-events').innerHTML = d.todayEvents.length
    ? d.todayEvents.map(e => `<div class="dash-row"><span class="dash-time">${e.event_time||''}</span><span>${escapeHtml(e.title)}</span></div>`).join('')
    : '<div class="dash-empty">Sin eventos hoy</div>';

  // Tareas de hoy
  $('dash-tasks').innerHTML = d.todayTasks.length
    ? d.todayTasks.slice(0,5).map(t => `<div class="dash-row"><span>•</span><span>${escapeHtml(t.content)}</span></div>`).join('')
    : '<div class="dash-empty">Nada en "Hoy" aún</div>';

  // Inbox info
  $('dash-inbox-info').innerHTML = `
    <div class="dash-row"><span>📥 ${d.inboxCount}</span><span>en inbox sin procesar</span></div>
    ${d.leftoverCount ? `<div class="dash-row" style="color:#a32d2d;"><span>⚠ ${d.leftoverCount}</span><span>arrastradas de días anteriores</span></div>` : ''}
    <div class="dash-row"><span>📋 ${d.pendingCount}</span><span>pendientes con plazo</span></div>
  `;

  // Próximos eventos
  $('dash-upcoming').innerHTML = d.upcomingEvents.length
    ? d.upcomingEvents.slice(0,4).map(e => `<div class="dash-row"><span class="dash-time">${e.event_date.slice(5)}</span><span>${escapeHtml(e.title)}</span></div>`).join('')
    : '<div class="dash-empty">Sin eventos próximos</div>';

  updateCounts();
}

$('btn-morning').addEventListener('click', () => startRoutine('morning'));
$('btn-evening').addEventListener('click', () => startRoutine('evening'));

// ============ RUTINAS ============
async function startRoutine(kind) {
  activeRoutine = kind;
  $('routine-title').textContent = kind === 'morning' ? '☀️ Rutina de mañana' : '🌙 Cierre del día';
  $('routine-ai-text').innerHTML = '<span class="spinner"></span> La IA está preparando tu rutina...';
  $('routine-modal').classList.add('active');

  // Reset secciones
  $('routine-leftover').style.display = 'none';
  $('routine-completed').style.display = 'none';
  $('routine-still').style.display = 'none';
  $('routine-journal').style.display = 'none';

  // Llamar IA
  try {
    const r = kind === 'morning' ? await window.api.aiMorning() : await window.api.aiEvening();
    $('routine-ai-text').textContent = r.ok ? r.text : 'Error: ' + r.error;
  } catch (e) {
    $('routine-ai-text').textContent = 'Error al cargar la IA. Revisa tu API key.';
  }

  // Cargar datos
  await populateRoutineSections(kind);
}

async function populateRoutineSections(kind) {
  const dash = await window.api.dashboard();
  const items = await window.api.list();

  if (kind === 'morning') {
    // Tareas que arrastra de ayer (en "today" pero creadas antes de hoy)
    const today = new Date().toISOString().slice(0,10);
    const leftover = items.filter(i => i.status === 'today' && i.created_at.slice(0,10) < today);
    if (leftover.length) {
      $('routine-leftover').style.display = 'block';
      $('leftover-list').innerHTML = leftover.map(i => renderRoutineItem(i, ['complete-it','move-tomorrow','delete-it'])).join('');
      attachRoutineHandlers('leftover-list');
    }

    // Inbox: items recientes para procesar
    const inbox = items.filter(i => i.status === 'inbox').slice(0, 8);
    $('routine-inbox').innerHTML = inbox.length
      ? inbox.map(i => renderRoutineItem(i, ['move-today','delete-it'])).join('')
      : '<div class="dash-empty">Inbox vacío 🎉</div>';
    attachRoutineHandlers('routine-inbox');

  } else { // evening
    const todayStr = new Date().toISOString().slice(0,10);
    const completedToday = items.filter(i => i.status === 'done' && i.completed_at && i.completed_at.slice(0,10) === todayStr);
    const stillInToday = items.filter(i => i.status === 'today');

    $('routine-completed').style.display = 'block';
    $('completed-list').innerHTML = completedToday.length
      ? completedToday.map(i => `<div class="routine-item"><span class="routine-item-text">✓ ${escapeHtml(i.content)}</span></div>`).join('')
      : '<div class="dash-empty">No completaste tareas hoy. ¡Mañana es otra oportunidad!</div>';

    if (stillInToday.length) {
      $('routine-still').style.display = 'block';
      $('still-list').innerHTML = stillInToday.map(i => renderRoutineItem(i, ['complete-it','move-tomorrow','delete-it'])).join('');
      attachRoutineHandlers('still-list');
    }

    $('routine-journal').style.display = 'block';
    $('journal-input').value = '';
  }
}

function renderRoutineItem(item, actions) {
  const btns = actions.map(a => {
    const labels = {
      'move-today': '☀️ A Hoy',
      'move-tomorrow': '→ Mañana',
      'complete-it': '✓ Hecha',
      'delete-it': '🗑'
    };
    return `<button class="${a}" data-id="${item.id}" data-action="${a}">${labels[a]}</button>`;
  }).join('');
  return `<div class="routine-item" data-id="${item.id}"><span class="routine-item-text">${escapeHtml(item.content)}</span><div class="routine-item-actions">${btns}</div></div>`;
}

function attachRoutineHandlers(containerId) {
  document.querySelectorAll(`#${containerId} button[data-action]`).forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.id);
      const action = btn.dataset.action;
      if (action === 'move-today') await window.api.update(id, { status: 'today' });
      else if (action === 'move-tomorrow') {
        // Crear due_date mañana y mover a pending
        const tomorrow = new Date(Date.now()+86400000).toISOString().slice(0,10);
        await window.api.update(id, { status: 'today', due_date: tomorrow });
      }
      else if (action === 'complete-it') await window.api.complete(id);
      else if (action === 'delete-it') await window.api.remove(id);
      btn.closest('.routine-item').style.opacity = '0.4';
      btn.closest('.routine-item').querySelectorAll('button').forEach(b => b.disabled = true);
    });
  });
}

$('routine-add-btn').addEventListener('click', async () => {
  const text = $('routine-add').value.trim();
  if (!text) return;
  showLoader('Procesando con IA...');
  const r = await window.api.aiClassify(text);
  hideLoader();
  if (!r.ok) { alert('Error: ' + r.error); return; }
  const { type, data } = r.result;
  if (type === 'event') {
    await window.api.eventCreate({
      title: data.title, event_date: data.event_date,
      event_time: data.event_time, location: data.location, notes: data.notes
    });
  } else {
    await window.api.create({
      content: data.content || text,
      status: type === 'idea' ? 'idea' : (data.status || 'today'),
      due_date: data.due_date
    });
  }
  $('routine-add').value = '';
  populateRoutineSections(activeRoutine);
});

$('journal-save').addEventListener('click', async () => {
  const content = $('journal-input').value.trim();
  if (!content) return;
  await window.api.journalAdd({ kind: 'reflection', content });
  $('journal-input').value = '';
  alert('Nota guardada en tu journal ✓');
});

// Recibir trigger de rutina desde el main process (notificación)
window.api.onRoutineStart(kind => {
  switchView('dashboard');
  setTimeout(() => startRoutine(kind), 200);
});

// ============ TAREAS ============
async function renderItems() {
  const items = await window.api.list(currentView);
  const list = $('items'), empty = $('empty');
  list.innerHTML = '';
  if (!items.length) empty.style.display = 'block';
  else {
    empty.style.display = 'none';
    items.forEach(i => list.appendChild(renderItem(i)));
  }
  updateCounts();
}

function renderItem(item) {
  const el = document.createElement('div');
  el.className = 'item' + (item.status === 'done' ? ' done' : '');
  const due = item.due_date ? ` · vence ${item.due_date}` : '';
  el.innerHTML = `
    <input type="checkbox" class="item-checkbox" ${item.status === 'done' ? 'checked' : ''}>
    <div class="item-body">
      <div class="item-content">${escapeHtml(item.content)}</div>
      <div class="item-meta"><span class="tag tag-${item.status}">${item.status}</span><span>${formatDate(item.created_at)}${due}</span></div>
    </div>
    <div class="item-actions"><button class="move">↪</button><button class="delete">🗑</button></div>
  `;
  el.querySelector('.item-checkbox').addEventListener('change', async e => {
    if (e.target.checked) await window.api.complete(item.id);
    else await window.api.update(item.id, { status: 'inbox', completed_at: null });
    renderItems();
  });
  el.querySelector('.delete').addEventListener('click', async () => {
    if (confirm('¿Eliminar?')) { await window.api.remove(item.id); renderItems(); }
  });
  el.querySelector('.move').addEventListener('click', async () => {
    const order = ['inbox','today','pending','idea'];
    const idx = order.indexOf(item.status);
    await window.api.update(item.id, { status: order[(idx+1)%order.length] });
    renderItems();
  });
  return el;
}

$('quick-add').addEventListener('keydown', async e => {
  if (e.key === 'Enter' && e.target.value.trim()) {
    await window.api.create({
      content: e.target.value.trim(),
      status: TASK_VIEWS.includes(currentView) && currentView !== 'done' ? currentView : 'inbox'
    });
    e.target.value = '';
    renderItems();
  }
});

$('quick-add-ai').addEventListener('click', async () => {
  const text = $('quick-add').value.trim();
  if (!text) return;
  showLoader('Pensando...');
  const r = await window.api.aiClassify(text);
  hideLoader();
  if (!r.ok) { alert('Error: ' + r.error); return; }
  const { type, data } = r.result;
  if (type === 'event') {
    await window.api.eventCreate({
      title: data.title, event_date: data.event_date,
      event_time: data.event_time, location: data.location, notes: data.notes
    });
  } else {
    await window.api.create({
      content: data.content || text,
      status: type === 'idea' ? 'idea' : (data.status || 'inbox'),
      due_date: data.due_date
    });
  }
  $('quick-add').value = '';
  renderItems();
});

// ============ EVENTOS ============
async function renderEvents() {
  const events = await window.api.eventsList({ from: new Date().toISOString().slice(0,10) });
  const list = $('events-list'), empty = $('events-empty');
  list.innerHTML = '';
  if (!events.length) empty.style.display = 'block';
  else { empty.style.display = 'none'; events.forEach(e => list.appendChild(renderEvent(e))); }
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
    <div class="event-date-box"><div class="day">${d.getDate()}</div><div class="month">${months[d.getMonth()]}</div></div>
    <div>
      <div class="event-title">${escapeHtml(ev.title)}</div>
      <div class="event-meta">${ev.event_time ? '🕐 ' + ev.event_time + ' · ' : ''}${ev.location ? '📍 ' + escapeHtml(ev.location) : ''}</div>
      ${ev.notes ? `<div class="event-notes">${escapeHtml(ev.notes)}</div>` : ''}
    </div>
    <div class="event-actions"><button class="edit">✎</button><button class="delete">🗑</button></div>
  `;
  el.querySelector('.edit').addEventListener('click', () => openEventModal(ev));
  el.querySelector('.delete').addEventListener('click', async () => {
    if (confirm(`¿Eliminar "${ev.title}"?`)) { await window.api.eventDelete(ev.id); renderEvents(); }
  });
  return el;
}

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
  $('event-modal').classList.remove('active');
  editingEventId = null;
  renderEvents();
});

// ============ CHAT IA con propuestas ============
async function loadChatHistory() {
  const hist = await window.api.aiHistory();
  const c = $('chat-messages');
  c.innerHTML = '';
  if (!hist.length) {
    addChatMsg('system', 'Hola, soy tu asistente. Puedes pedirme cosas como "mueve la tarea X a hoy", "crea un recordatorio para mañana", o solo preguntar "¿qué tengo pendiente?". Si propongo acciones, te pediré confirmación.');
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
  return el;
}

function renderProposalCard(proposals) {
  const c = $('chat-messages');
  const card = document.createElement('div');
  card.className = 'proposal-card';
  const ACTION_LABELS = {
    create_task: '➕ Crear tarea',
    create_event: '📅 Crear evento',
    update_task_status: '↪ Mover tarea',
    delete_task: '🗑 Eliminar tarea',
    reschedule_event: '🕐 Reagendar evento',
    delete_event: '🗑 Eliminar evento'
  };
  card.innerHTML = `
    <h4>La IA propone ${proposals.length} acción(es):</h4>
    ${proposals.map(p => `
      <div class="proposal-item">
        <div class="action-name">${ACTION_LABELS[p.name] || p.name}</div>
        <div class="action-args">${escapeHtml(JSON.stringify(p.args, null, 0))}</div>
      </div>
    `).join('')}
    <div class="proposal-actions">
      <button class="btn-confirm">✓ Confirmar todo</button>
      <button class="btn-cancel">Cancelar</button>
    </div>
  `;
  c.appendChild(card);
  c.scrollTop = c.scrollHeight;

  card.querySelector('.btn-confirm').addEventListener('click', async () => {
    card.querySelectorAll('button').forEach(b => b.disabled = true);
    showLoader('Ejecutando...');
    const r = await window.api.aiExecute(proposals);
    hideLoader();
    if (r.ok) {
      const summary = r.results.map(x => x.ok ? '✓ ' + x.summary : '✗ ' + x.error).join('\n');
      const el = document.createElement('div');
      el.className = 'chat-msg result';
      el.textContent = summary;
      c.appendChild(el);
      c.scrollTop = c.scrollHeight;
      card.style.opacity = '0.5';
      // Refrescar dashboard si está visible
      if (currentView === 'dashboard') renderDashboard();
    } else {
      addChatMsg('system', 'Error ejecutando: ' + r.error);
    }
  });
  card.querySelector('.btn-cancel').addEventListener('click', () => {
    card.style.opacity = '0.5';
    card.querySelectorAll('button').forEach(b => b.disabled = true);
    addChatMsg('system', 'Acciones canceladas.');
  });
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
  if (!r.ok) { addChatMsg('system', 'Error: ' + r.error); return; }
  if (r.text) addChatMsg('assistant', r.text);
  if (r.type === 'proposal' && r.proposals?.length) renderProposalCard(r.proposals);
}

$('chat-send').addEventListener('click', sendChatMsg);
$('chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChatMsg(); });

$('ai-summary-btn').addEventListener('click', async () => {
  showLoader('Resumiendo...');
  const r = await window.api.aiSummary();
  hideLoader();
  addChatMsg('user', '[Resumen del día]');
  addChatMsg('assistant', r.ok ? r.text : 'Error: ' + r.error);
});
$('ai-prio-btn').addEventListener('click', async () => {
  showLoader('Analizando...');
  const r = await window.api.aiPrioritize();
  hideLoader();
  addChatMsg('user', '[Priorizar Hoy]');
  addChatMsg('assistant', r.ok ? r.text : 'Error: ' + r.error);
});
$('ai-clear-btn').addEventListener('click', async () => {
  if (confirm('¿Borrar historial?')) { await window.api.aiClearHistory(); loadChatHistory(); }
});

// ============ CONFIG ============
$('open-config').addEventListener('click', async () => {
  const cfg = await window.api.configGet();
  $('cfg-apikey').value = '';
  $('cfg-apikey').placeholder = cfg.apiKeyMasked || 'gsk_...';
  $('cfg-keystatus').textContent = cfg.apiKeyMasked ? `Hay API key: ${cfg.apiKeyMasked}` : 'Sin API key.';
  $('cfg-model').value = cfg.model || 'llama-3.1-8b-instant';
  $('cfg-reminder').value = cfg.reminderMinutes ?? 60;
  $('cfg-morning').value = cfg.morningTime || '09:00';
  $('cfg-evening').value = cfg.eveningTime || '18:00';
  $('cfg-morning-on').checked = cfg.morningEnabled !== false;
  $('cfg-evening-on').checked = cfg.eveningEnabled !== false;
  $('config-modal').classList.add('active');
});

$('cfg-save').addEventListener('click', async () => {
  const updates = {
    model: $('cfg-model').value,
    reminderMinutes: parseInt($('cfg-reminder').value) || 60,
    morningTime: $('cfg-morning').value,
    eveningTime: $('cfg-evening').value,
    morningEnabled: $('cfg-morning-on').checked,
    eveningEnabled: $('cfg-evening-on').checked
  };
  const newKey = $('cfg-apikey').value.trim();
  if (newKey) updates.apiKey = newKey;
  await window.api.configSet(updates);
  $('config-modal').classList.remove('active');
});

// Cerrar modales
document.querySelectorAll('[data-close]').forEach(b => {
  b.addEventListener('click', () => {
    b.closest('.modal').classList.remove('active');
    // Si cerramos modal de rutina, refrescar dashboard
    if (b.closest('#routine-modal')) { activeRoutine = null; renderDashboard(); }
  });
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
    if (!q) { if (TASK_VIEWS.includes(currentView)) renderItems(); return; }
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
  if (currentView === 'dashboard') renderDashboard();
  else if (TASK_VIEWS.includes(currentView)) renderItems();
  else if (currentView === 'calendar') renderEvents();
  updateCounts();
});

renderDashboard();

// ============ GOOGLE CALENDAR ============
let gcalConnected = false;

async function initGcalUI() {
  const status = await window.api.gcalStatus();
  updateGcalUI(status);
}

function updateGcalUI(status) {
  gcalConnected = status.connected;
  const badge = $('gcal-badge');
  const sidebarBadge = $('gcal-sidebar-badge');
  const connectBlock = $('gcal-connect-block');
  const connectedBlock = $('gcal-connected-block');
  const syncBtn = $('gcal-sync-btn');
  const pill = $('gcal-pill');
  const lastSync = $('gcal-last-sync');

  if (status.connected) {
    badge.textContent = status.isSyncing ? '🔄 Sincronizando...' : '🟢 Conectado a Google Calendar';
    badge.className = 'gcal-status ' + (status.isSyncing ? 'syncing' : 'connected');
    connectBlock.style.display = 'none';
    connectedBlock.style.display = 'block';
    syncBtn.style.display = 'inline-block';
    if (pill) { pill.style.display = 'inline-flex'; pill.textContent = status.isSyncing ? '🔄 Sincronizando...' : '🟢 Google Calendar'; pill.className = 'gcal-pill' + (status.isSyncing ? ' syncing' : ''); }
    if (sidebarBadge) { sidebarBadge.style.display = 'block'; sidebarBadge.textContent = status.isSyncing ? '🔄 Sync...' : '🟢 Google Sync activo'; sidebarBadge.className = 'gcal-sidebar-badge' + (status.isSyncing ? ' syncing' : ''); }
    if (lastSync && status.lastSync) lastSync.textContent = 'Última sync: ' + new Date(status.lastSync).toLocaleTimeString('es-ES');
  } else {
    badge.textContent = '⚪ No conectado';
    badge.className = 'gcal-status disconnected';
    connectBlock.style.display = 'block';
    connectedBlock.style.display = 'none';
    syncBtn.style.display = 'none';
    if (pill) pill.style.display = 'none';
    if (sidebarBadge) sidebarBadge.style.display = 'none';
  }
}

// Botón conectar → abre diálogo de archivo
$('cfg-gcal-connect').addEventListener('click', async () => {
  const credPath = await window.api.gcalPickCredentials();
  if (!credPath) return;
  showLoader('Abriendo Google en el navegador...');
  const r = await window.api.gcalConnect(credPath);
  hideLoader();
  if (r.ok) {
    const status = await window.api.gcalStatus();
    updateGcalUI(status);
    addSyncResult('✅ Google Calendar conectado. Sincronización iniciada.');
    renderEvents();
  } else {
    alert('Error conectando: ' + r.error);
  }
});

// Sync manual desde config
$('cfg-gcal-sync').addEventListener('click', async () => {
  showLoader('Sincronizando con Google...');
  const r = await window.api.gcalSync();
  hideLoader();
  if (r.ok) {
    addSyncResult(`↻ Sync: ${r.pushed} subidos, ${r.pulled} bajados, ${r.deleted} eliminados.`);
    renderEvents();
    renderDashboard();
  } else {
    alert('Error sync: ' + r.error);
  }
});

// Sync manual desde vista calendario
$('gcal-sync-btn').addEventListener('click', async () => {
  $('gcal-sync-btn').textContent = '↻ Sincronizando...';
  $('gcal-sync-btn').disabled = true;
  const r = await window.api.gcalSync();
  $('gcal-sync-btn').textContent = '↻ Sync Google';
  $('gcal-sync-btn').disabled = false;
  if (r.ok) {
    addSyncResult(`↻ ${r.pushed} subidos, ${r.pulled} bajados, ${r.deleted} eliminados.`);
    renderEvents();
  }
});

// Desconectar
$('cfg-gcal-disconnect').addEventListener('click', async () => {
  if (!confirm('¿Desconectar Google Calendar? Los eventos locales se conservan pero dejarán de sincronizarse.')) return;
  await window.api.gcalDisconnect();
  updateGcalUI({ connected: false });
  renderEvents();
});

// Mostrar resultado de sync en el chat del asistente (no intrusivo)
function addSyncResult(msg) {
  const c = $('chat-messages');
  if (!c) return;
  const el = document.createElement('div');
  el.className = 'chat-msg system';
  el.textContent = msg;
  c.appendChild(el);
  c.scrollTop = c.scrollHeight;
}

// Recibir actualizaciones de sync desde main process
window.api.onGcalStatus(async (status) => {
  const full = await window.api.gcalStatus();
  updateGcalUI(full);
});

window.api.onGcalSyncComplete(async (result) => {
  const full = await window.api.gcalStatus();
  updateGcalUI(full);
  if (result.ok && (result.pulled > 0 || result.deleted > 0)) {
    if (currentView === 'calendar') renderEvents();
    if (currentView === 'dashboard') renderDashboard();
  }
  if (result.ok && (result.pushed + result.pulled + result.deleted) > 0) {
    addSyncResult(`Google Sync: ${result.pushed} subidos · ${result.pulled} bajados · ${result.deleted} eliminados`);
  }
});

// Mostrar badge de Google en eventos sincronizados
const _origRenderEvent = renderEvent;
// (renderEvent ya está definido arriba, agrego el badge de gcal después del render)

// Init Google Calendar UI cuando abre config
const _origOpenConfig = $('open-config').onclick;
$('open-config').addEventListener('click', () => initGcalUI());

// Inicializar al cargar
initGcalUI();

// ============ PROYECTOS ============
let currentProjectId = null;
let currentProjectTab = 'pending';
let editingProjectId = null;

async function renderProjects() {
  const projects = await window.api.projectsList();
  const list = $('projects-list');
  const empty = $('projects-empty');
  const detail = $('project-detail');

  list.innerHTML = '';
  detail.style.display = 'none';

  if (!projects.length) { empty.style.display = 'block'; return; }
  empty.style.display = 'none';

  $('c-projects').textContent = projects.filter(p => p.status === 'active').length;

  list.innerHTML = '<div class="projects-grid"></div>';
  const grid = list.querySelector('.projects-grid');
  projects.forEach(p => grid.appendChild(renderProjectCard(p)));
}

function renderProjectCard(p) {
  const el = document.createElement('div');
  el.className = 'project-card' +
    (p.is_active ? ' active-project' : '') +
    (p.status === 'paused' ? ' paused' : '') +
    (p.status === 'done' ? ' done-project' : '');

  const total = (p.tasks_pending || 0) + (p.tasks_done || 0);
  const pct = total > 0 ? Math.round((p.tasks_done / total) * 100) : 0;
  const PRIORITY_LABELS = { normal: '', alta: '🔴', crítica: '🚨' };
  const deadlineText = p.deadline ? `📅 ${p.deadline}` : '';
  const clientText = p.client ? `👤 ${p.client}` : '';
  const stackText = p.stack ? `⚙ ${p.stack}` : '';
  const isActiveLabel = p.is_active ? '🟠 Activo' : 'Activar';

  el.innerHTML = `
    <div>
      <div class="project-card-name">${escapeHtml(p.name)}</div>
      <div class="project-card-meta">
        ${clientText ? `<span>${clientText}</span>` : ''}
        ${deadlineText ? `<span>${deadlineText}</span>` : ''}
        ${stackText ? `<span>${stackText}</span>` : ''}
        <span>📋 ${p.tasks_pending || 0} pend · ✓ ${p.tasks_done || 0}</span>
      </div>
      <div class="project-progress"><div class="project-progress-bar" style="width:${pct}%"></div></div>
    </div>
    <div class="project-card-actions">
      <button class="activate-btn ${p.is_active ? 'is-active' : ''}" data-id="${p.id}">${isActiveLabel}</button>
      <button class="open-btn" data-id="${p.id}">Abrir</button>
      <button class="delete-btn" data-id="${p.id}">🗑</button>
    </div>
  `;
  el.querySelector('.activate-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    await window.api.projectsSetActive(p.is_active ? null : p.id);
    renderProjects(); renderDashboard();
  });
  el.querySelector('.open-btn').addEventListener('click', (e) => { e.stopPropagation(); openProjectDetail(p.id); });
  el.querySelector('.delete-btn').addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(`¿Eliminar "${p.name}"? Las tareas quedarán sueltas.`)) {
      await window.api.projectsDelete(p.id); renderProjects(); updateCounts();
    }
  });
  el.addEventListener('click', () => openProjectDetail(p.id));
  return el;
}

async function openProjectDetail(id) {
  currentProjectId = id;
  const p = await window.api.projectsGet(id);
  if (!p) return;

  $('projects-list').style.display = 'none';
  $('projects-empty').style.display = 'none';
  $('project-detail').style.display = 'block';

  $('pd-name').textContent = p.name;
  const meta = [
    p.client ? `👤 ${p.client}` : '',
    p.stack ? `⚙ ${p.stack}` : '',
    p.deadline ? `📅 Deadline: ${p.deadline}` : '',
    p.status === 'paused' ? '⏸ Pausado' : p.status === 'done' ? '✓ Completado' : ''
  ].filter(Boolean).join(' · ');
  $('pd-meta').textContent = meta;

  if (p.context || p.objective) {
    $('pd-context').style.display = 'block';
    $('pd-context').textContent = [p.objective ? `Objetivo: ${p.objective}` : '', p.context || ''].filter(Boolean).join('\n\n');
  } else {
    $('pd-context').style.display = 'none';
  }

  const isActive = p.is_active;
  $('pd-activate-btn').textContent = isActive ? '🟠 Proyecto activo' : '☆ Activar';
  $('pd-activate-btn').onclick = async () => {
    await window.api.projectsSetActive(isActive ? null : id);
    openProjectDetail(id); renderDashboard();
  };
  $('pd-edit-btn').onclick = () => openProjectModal(p);

  $('pd-summary-btn').onclick = async () => {
    showLoader('Analizando el proyecto...');
    const r = await window.api.projectsSummary(id);
    hideLoader();
    addChatMsg('user', `[Resumen del proyecto: ${p.name}]`);
    addChatMsg('assistant', r.ok ? r.text : 'Error: ' + r.error);
    switchView('assistant');
  };

  renderProjectTasks(p);
}

function renderProjectTasks(p) {
  // Tabs
  document.querySelectorAll('.pd-tab').forEach(t => {
    t.classList.toggle('active', t.dataset.tab === currentProjectTab);
  });

  const filtered = (p.tasks || []).filter(t =>
    currentProjectTab === 'done' ? t.status === 'done' : t.status === currentProjectTab
  );

  $('pd-count-pending').textContent = (p.tasks || []).filter(t => t.status !== 'done' && t.status !== 'today').length;
  $('pd-count-today').textContent = (p.tasks || []).filter(t => t.status === 'today').length;
  $('pd-count-done').textContent = (p.tasks || []).filter(t => t.status === 'done').length;

  const container = $('pd-tasks');
  container.innerHTML = '';
  if (!filtered.length) {
    container.innerHTML = '<div class="dash-empty" style="padding:20px 0;">No hay tareas en esta categoría.</div>';
    return;
  }

  const PRIORITY_LABELS = ['', 'Alta', 'Crítica'];
  filtered.forEach(item => {
    const el = document.createElement('div');
    el.className = 'item' + (item.status === 'done' ? ' done' : '');
    el.innerHTML = `
      <input type="checkbox" class="item-checkbox" ${item.status === 'done' ? 'checked' : ''}>
      <div class="item-body">
        <div class="item-content">${escapeHtml(item.content)}</div>
        <div class="item-meta">
          <span class="tag tag-${item.status}">${item.status}</span>
          ${item.priority > 0 ? `<span class="priority-badge priority-${item.priority}">${PRIORITY_LABELS[item.priority]}</span>` : ''}
          ${item.due_date ? `<span>vence ${item.due_date}</span>` : ''}
        </div>
      </div>
      <div class="item-actions"><button class="move">↪</button><button class="delete">🗑</button></div>
    `;
    el.querySelector('.item-checkbox').addEventListener('change', async (e) => {
      if (e.target.checked) await window.api.complete(item.id);
      else await window.api.update(item.id, { status: 'inbox', completed_at: null });
      const p2 = await window.api.projectsGet(currentProjectId);
      renderProjectTasks(p2);
    });
    el.querySelector('.delete').addEventListener('click', async () => {
      if (confirm('¿Eliminar esta tarea?')) {
        await window.api.remove(item.id);
        const p2 = await window.api.projectsGet(currentProjectId);
        renderProjectTasks(p2);
      }
    });
    el.querySelector('.move').addEventListener('click', async () => {
      const order = ['inbox', 'today', 'pending'];
      const idx = order.indexOf(item.status);
      await window.api.update(item.id, { status: order[(idx + 1) % order.length] });
      const p2 = await window.api.projectsGet(currentProjectId);
      renderProjectTasks(p2);
    });
    container.appendChild(el);
  });
}

// Tabs del detalle
document.querySelectorAll('.pd-tab').forEach(t => {
  t.addEventListener('click', async () => {
    currentProjectTab = t.dataset.tab;
    if (currentProjectId) {
      const p = await window.api.projectsGet(currentProjectId);
      renderProjectTasks(p);
    }
  });
});

// Descomponer con IA desde el detalle del proyecto
$('pd-ai-btn').addEventListener('click', () => aiDecomposeProject());
$('pd-ai-input').addEventListener('keydown', e => { if (e.key === 'Enter') aiDecomposeProject(); });

async function aiDecomposeProject() {
  const text = $('pd-ai-input').value.trim();
  if (!text || !currentProjectId) return;
  showLoader('La IA está descomponiendo...');
  // Enviamos al chat del asistente con contexto de proyecto
  const p = await window.api.projectsGet(currentProjectId);
  const msg = `Estoy trabajando en el proyecto "${p.name}" (id=${p.id}). ${text}. Crea las tareas necesarias asociadas a este proyecto usando create_project_tasks.`;
  const r = await window.api.aiChat(msg);
  hideLoader();
  $('pd-ai-input').value = '';

  if (r.ok && r.type === 'proposal' && r.proposals?.length) {
    // Mostrar propuesta en el chat y navegar al asistente
    switchView('assistant');
    addChatMsg('user', msg);
    addChatMsg('assistant', r.text || 'Propongo crear estas tareas:');
    renderProposalCard(r.proposals);
  } else if (r.ok) {
    const p2 = await window.api.projectsGet(currentProjectId);
    renderProjectTasks(p2);
    switchView('assistant');
    addChatMsg('user', msg);
    if (r.text) addChatMsg('assistant', r.text);
  }
}

// Añadir tarea manual al proyecto
$('pd-add-task-btn').addEventListener('click', () => {
  $('ptm-content').value = '';
  $('ptm-status').value = 'inbox';
  $('ptm-priority').value = '0';
  $('ptm-due').value = '';
  $('project-task-modal').classList.add('active');
  setTimeout(() => $('ptm-content').focus(), 50);
});

$('ptm-save').addEventListener('click', async () => {
  const content = $('ptm-content').value.trim();
  if (!content) return;
  await window.api.create({
    content, status: $('ptm-status').value,
    priority: parseInt($('ptm-priority').value),
    due_date: $('ptm-due').value || null,
    project_id: currentProjectId
  });
  $('project-task-modal').classList.remove('active');
  const p = await window.api.projectsGet(currentProjectId);
  renderProjectTasks(p);
  updateCounts();
});

// Botón volver a la lista desde el detalle
// (hacer clic en "🗂 Proyectos" del sidebar vuelve a renderProjects)

// MODAL crear/editar proyecto
$('new-project-btn').addEventListener('click', () => openProjectModal());
function openProjectModal(p = null) {
  editingProjectId = p?.id || null;
  $('project-modal-title').textContent = p ? 'Editar proyecto' : 'Nuevo proyecto';
  $('pm-name').value = p?.name || '';
  $('pm-client').value = p?.client || '';
  $('pm-deadline').value = p?.deadline || '';
  $('pm-objective').value = p?.objective || '';
  $('pm-stack').value = p?.stack || '';
  $('pm-context').value = p?.context || '';
  $('pm-status').value = p?.status || 'active';
  $('project-modal').classList.add('active');
  setTimeout(() => $('pm-name').focus(), 50);
}

$('pm-save').addEventListener('click', async () => {
  const name = $('pm-name').value.trim();
  if (!name) { alert('El nombre es obligatorio'); return; }
  const data = {
    name, client: $('pm-client').value.trim() || null,
    deadline: $('pm-deadline').value || null,
    objective: $('pm-objective').value.trim() || null,
    stack: $('pm-stack').value.trim() || null,
    context: $('pm-context').value.trim() || null,
    status: $('pm-status').value
  };
  if (editingProjectId) {
    await window.api.projectsUpdate(editingProjectId, data);
  } else {
    const r = await window.api.projectsCreate(data);
    editingProjectId = r.id;
  }
  $('project-modal').classList.remove('active');
  renderProjects(); updateCounts();
});

// Dashboard: mostrar proyecto activo
async function renderDashboardProject(data) {
  const block = $('dash-active-project');
  if (!data.activeProject) { block.style.display = 'none'; return; }
  block.style.display = 'block';
  $('dap-name').textContent = '🗂 ' + data.activeProject.name;
  $('dap-deadline').textContent = data.activeProject.deadline ? `📅 ${data.activeProject.deadline}` : '';
  $('dap-go-btn').onclick = () => { switchView('projects'); openProjectDetail(data.activeProject.id); };

  const total = data.projectTasks.length;
  const done = (await window.api.projectsGet(data.activeProject.id))?.stats?.done || 0;
  const pct = (total + done) > 0 ? Math.round((done / (total + done)) * 100) : 0;
  $('dap-progress').innerHTML = `
    <div class="dap-progress-row">
      <div class="dap-progress-bar-wrap"><div class="dap-progress-bar" style="width:${pct}%"></div></div>
      <div class="dap-progress-text">${pct}% · ${total} pendientes</div>
    </div>
  `;
}

// Parchear renderDashboard para incluir proyecto activo
const _origRenderDashboard = renderDashboard;
async function renderDashboard() {
  const d = await window.api.dashboard();
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? '☀️ Buenos días' : hour < 19 ? '👋 Buenas tardes' : '🌙 Buenas noches';
  $('greeting').textContent = greeting;
  $('dash-date').textContent = now.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' });

  $('morning-status').textContent = d.routineDone.morning ? '✓ Ya completada hoy' : 'Planifica el día';
  $('evening-status').textContent = d.routineDone.evening ? '✓ Ya completada hoy' : 'Revisa cómo te fue';
  $('btn-morning').classList.toggle('done', d.routineDone.morning);
  $('btn-evening').classList.toggle('done', d.routineDone.evening);

  $('dash-events').innerHTML = d.todayEvents.length
    ? d.todayEvents.map(e => `<div class="dash-row"><span class="dash-time">${e.event_time || ''}</span><span>${escapeHtml(e.title)}</span></div>`).join('')
    : '<div class="dash-empty">Sin eventos hoy</div>';

  $('dash-tasks').innerHTML = d.todayTasks.length
    ? d.todayTasks.slice(0, 5).map(t => `<div class="dash-row"><span>•</span><span>${escapeHtml(t.content)}</span></div>`).join('')
    : '<div class="dash-empty">Nada en "Hoy" aún</div>';

  $('dash-inbox-info').innerHTML = `
    <div class="dash-row"><span>📥 ${d.inboxCount}</span><span>sin procesar</span></div>
    ${d.leftoverCount ? `<div class="dash-row" style="color:#a32d2d;"><span>⚠ ${d.leftoverCount}</span><span>de días anteriores</span></div>` : ''}
    <div class="dash-row"><span>📋 ${d.pendingCount}</span><span>pendientes</span></div>
  `;

  $('dash-upcoming').innerHTML = d.upcomingEvents.length
    ? d.upcomingEvents.slice(0, 4).map(e => `<div class="dash-row"><span class="dash-time">${e.event_date.slice(5)}</span><span>${escapeHtml(e.title)}</span></div>`).join('')
    : '<div class="dash-empty">Sin eventos próximos</div>';

  await renderDashboardProject(d);
  updateCounts();
}

// Actualizar switchView para proyectos
const _origSwitchView = switchView;
function switchView(view) {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
  const navBtn = document.querySelector(`.nav-item[data-view="${view}"]`);
  if (navBtn) navBtn.classList.add('active');
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));

  if (view === 'dashboard') { $('view-dashboard').classList.add('active'); renderDashboard(); }
  else if (TASK_VIEWS.includes(view)) {
    currentView = view;
    $('view-tasks').classList.add('active');
    $('view-title').textContent = VIEW_TITLES[view];
    renderItems();
  }
  else if (view === 'calendar') { $('view-calendar').classList.add('active'); renderEvents(); }
  else if (view === 'assistant') { $('view-assistant').classList.add('active'); loadChatHistory(); }
  else if (view === 'projects') {
    $('view-projects').classList.add('active');
    $('view-projects').style.display = 'block';
    // Resetear vista de detalle
    $('project-detail').style.display = 'none';
    $('projects-list').style.display = 'block';
    currentProjectId = null;
    renderProjects();
  }
  currentView = view;
}
