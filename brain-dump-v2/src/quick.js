const input = document.getElementById('quick-input');
const status = document.getElementById('status');
const help = document.getElementById('mode-help');

let mode = 'inbox';
const HELP_TEXT = {
  inbox: 'Enter guarda en 📥 Inbox',
  today: 'Enter guarda en ☀️ Hoy',
  idea: 'Enter guarda en 💡 Ideas',
  ai: 'Enter procesa con IA (detecta tipo, fecha, hora)'
};

['inbox', 'today', 'idea', 'ai'].forEach(m => {
  document.getElementById('mode-' + m).addEventListener('click', () => {
    setMode(m);
    input.focus();
  });
});

function setMode(m) {
  mode = m;
  document.querySelectorAll('.quick-mode-toggle button').forEach(b => b.classList.remove('active'));
  document.getElementById('mode-' + m).classList.add('active');
  help.textContent = HELP_TEXT[m];
}

window.addEventListener('focus', () => input.focus());
input.focus();

input.addEventListener('keydown', async e => {
  if (e.key === 'Escape') { window.api.quickClose(); return; }
  if (e.key === 'Enter' && input.value.trim()) {
    const text = input.value.trim();
    status.textContent = '';
    status.className = 'quick-status';

    if (mode === 'ai') {
      status.textContent = 'Procesando con IA...';
      const r = await window.api.aiClassify(text);
      if (!r.ok) {
        status.textContent = 'Error: ' + r.error;
        status.className = 'quick-status error';
        return;
      }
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
        summary = (type === 'idea' ? '💡 ' : '✓ ') + (data.content || text).slice(0, 60);
      }
      input.value = '';
      window.api.quickSaved({ type, summary });
    } else {
      await window.api.create({ content: text, status: mode });
      input.value = '';
      window.api.quickSaved({ type: mode, summary: text.slice(0, 60) });
    }
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const modes = ['inbox', 'today', 'idea', 'ai'];
    const next = modes[(modes.indexOf(mode) + 1) % modes.length];
    setMode(next);
  }
});
