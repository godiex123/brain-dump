/**
 * google-calendar.js
 * Módulo de integración con Google Calendar
 * - OAuth 2.0 con servidor local temporal
 * - Sincronización bidireccional cada 15 min
 * - Crea/usa calendario "Brain Dump" exclusivo
 */

const http = require('http');
const { shell } = require('electron');
const fs = require('fs');
const path = require('path');

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events'
];
const REDIRECT_PORT = 3456;
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}`;
const CALENDAR_NAME = 'Brain Dump';

class GoogleCalendarSync {
  constructor({ db, safeStorage, getUserDataPath, onSyncComplete, onStatusChange }) {
    this.db = db;
    this.safeStorage = safeStorage;
    this.getUserDataPath = getUserDataPath;
    this.onSyncComplete = onSyncComplete || (() => {});
    this.onStatusChange = onStatusChange || (() => {});

    this.credentials = null;   // client_id, client_secret
    this.tokens = null;        // access_token, refresh_token, expiry
    this.calendarId = null;    // ID del calendario "Brain Dump" en Google
    this.syncTimer = null;
    this.isSyncing = false;
    this.lastSyncTime = null;

  }

  // ── CREDENCIALES ─────────────────────────────────────────────────────────
  loadCredentials(jsonPath) {
    try {
      const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const creds = raw.installed || raw.web;
      if (!creds) throw new Error('Formato de credenciales no reconocido');
      this.credentials = {
        client_id: creds.client_id,
        client_secret: creds.client_secret,
        redirect_uris: creds.redirect_uris
      };
      return true;
    } catch (e) {
      console.error('Error cargando credenciales:', e.message);
      return false;
    }
  }

  saveTokens(tokens) {
    this.tokens = tokens;
    const tokenPath = this.getUserDataPath('google_tokens.json');
    try {
      if (this.safeStorage.isEncryptionAvailable()) {
        const encrypted = this.safeStorage.encryptString(JSON.stringify(tokens));
        fs.writeFileSync(tokenPath + '.enc', encrypted);
      } else {
        fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2));
      }
    } catch (e) {
      console.error('Error guardando tokens:', e.message);
    }
  }

  loadTokens() {
    const tokenPath = this.getUserDataPath('google_tokens.json');
    try {
      if (fs.existsSync(tokenPath + '.enc') && this.safeStorage.isEncryptionAvailable()) {
        const encrypted = fs.readFileSync(tokenPath + '.enc');
        this.tokens = JSON.parse(this.safeStorage.decryptString(encrypted));
        return true;
      } else if (fs.existsSync(tokenPath)) {
        this.tokens = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
        return true;
      }
    } catch (e) {
      console.error('Error cargando tokens:', e.message);
    }
    return false;
  }

  loadCalendarId() {
    const p = this.getUserDataPath('gcal_id.txt');
    if (fs.existsSync(p)) {
      this.calendarId = fs.readFileSync(p, 'utf8').trim();
      return true;
    }
    return false;
  }

  saveCalendarId(id) {
    this.calendarId = id;
    fs.writeFileSync(this.getUserDataPath('gcal_id.txt'), id);
  }

  isConnected() {
    return !!(this.tokens && this.credentials);
  }

  // ── OAUTH ────────────────────────────────────────────────────────────────
  async authorize(credentialsPath) {
    if (!this.loadCredentials(credentialsPath)) {
      throw new Error('No se pudieron cargar las credenciales. Verifica el archivo JSON.');
    }

    return new Promise((resolve, reject) => {
      // Servidor temporal para capturar el código OAuth
      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, REDIRECT_URI);
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        if (error) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><h2>❌ Acceso denegado.</h2><p>Cierra esta ventana.</p></body></html>');
          server.close();
          reject(new Error('Acceso denegado por el usuario'));
          return;
        }

        if (!code) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><p>Esperando...</p></body></html>');
          return;
        }

        try {
          // Intercambiar código por tokens
          const tokens = await this._exchangeCode(code);
          this.saveTokens(tokens);

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(`
            <html><body style="font-family:sans-serif;text-align:center;padding:60px;">
              <h2>✅ Brain Dump conectado a Google Calendar</h2>
              <p>Puedes cerrar esta ventana y volver a la app.</p>
              <script>setTimeout(()=>window.close(),2000)</script>
            </body></html>
          `);
          server.close();
          resolve(tokens);
        } catch (e) {
          res.writeHead(500);
          res.end('Error: ' + e.message);
          server.close();
          reject(e);
        }
      });

      server.listen(REDIRECT_PORT, () => {
        const authUrl = this._buildAuthUrl();
        shell.openExternal(authUrl);
        this.onStatusChange('waiting_auth');
      });

      server.on('error', (e) => {
        reject(new Error(`No se pudo iniciar servidor OAuth en puerto ${REDIRECT_PORT}: ${e.message}`));
      });

      // Timeout de 3 minutos
      setTimeout(() => {
        server.close();
        reject(new Error('Tiempo de espera agotado para la autorización OAuth'));
      }, 180000);
    });
  }

  _buildAuthUrl() {
    const params = new URLSearchParams({
      client_id: this.credentials.client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent'
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  }

  async _exchangeCode(code) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.credentials.client_id,
        client_secret: this.credentials.client_secret,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code'
      })
    });
    if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`);
    const data = await res.json();
    data.expiry_date = Date.now() + data.expires_in * 1000;
    return data;
  }

  async _refreshTokenIfNeeded() {
    if (!this.tokens) throw new Error('Sin tokens de autenticación');
    if (this.tokens.expiry_date && Date.now() < this.tokens.expiry_date - 60000) return;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        refresh_token: this.tokens.refresh_token,
        client_id: this.credentials.client_id,
        client_secret: this.credentials.client_secret,
        grant_type: 'refresh_token'
      })
    });
    if (!res.ok) throw new Error(`Token refresh failed: ${await res.text()}`);
    const data = await res.json();
    this.tokens.access_token = data.access_token;
    this.tokens.expiry_date = Date.now() + data.expires_in * 1000;
    this.saveTokens(this.tokens);
  }

  // ── API CALLS ────────────────────────────────────────────────────────────
  async _apiCall(url, options = {}) {
    await this._refreshTokenIfNeeded();
    const res = await fetch(url, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.tokens.access_token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    if (res.status === 204 || res.status === 410) return null; // No content / Gone
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google API ${res.status}: ${errText}`);
    }
    return res.json();
  }

  // ── CALENDARIO ───────────────────────────────────────────────────────────
  async ensureBrainDumpCalendar() {
    // Intentar cargar ID guardado
    if (this.loadCalendarId()) {
      // Verificar que todavía existe
      try {
        await this._apiCall(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}`);
        return this.calendarId;
      } catch (e) {
        this.calendarId = null;
      }
    }

    // Buscar entre calendarios existentes
    const list = await this._apiCall('https://www.googleapis.com/calendar/v3/users/me/calendarList');
    const existing = list.items?.find(c => c.summary === CALENDAR_NAME);
    if (existing) {
      this.saveCalendarId(existing.id);
      return existing.id;
    }

    // Crear nuevo calendario
    const created = await this._apiCall('https://www.googleapis.com/calendar/v3/calendars', {
      method: 'POST',
      body: JSON.stringify({
        summary: CALENDAR_NAME,
        description: 'Eventos sincronizados desde Brain Dump',
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
      })
    });
    this.saveCalendarId(created.id);
    return created.id;
  }

  // ── SINCRONIZACIÓN ───────────────────────────────────────────────────────
  async sync() {
    if (this.isSyncing) return { ok: false, error: 'Sincronización en curso' };
    if (!this.isConnected()) return { ok: false, error: 'No conectado a Google' };

    this.isSyncing = true;
    this.onStatusChange('syncing');

    try {
      await this.ensureBrainDumpCalendar();

      const results = { pushed: 0, pulled: 0, deleted: 0, errors: [] };

      await this._pushLocalToGoogle(results);
      await this._pullGoogleToLocal(results);
      await this._syncDeletions(results);

      this.lastSyncTime = new Date().toISOString();
      this.onSyncComplete({ ok: true, ...results, lastSync: this.lastSyncTime });
      this.onStatusChange('connected');
      return { ok: true, ...results };
    } catch (e) {
      console.error('Sync error:', e);
      this.onStatusChange('error');
      this.onSyncComplete({ ok: false, error: e.message });
      return { ok: false, error: e.message };
    } finally {
      this.isSyncing = false;
    }
  }

  // Subir eventos locales nuevos (sin google_event_id) a Google
  async _pushLocalToGoogle(results) {
    const localNew = this.db.prepare(
      "SELECT * FROM events WHERE google_event_id IS NULL AND deleted = 0 AND event_date >= date('now', 'localtime', '-1 day')"
    ).all();

    for (const ev of localNew) {
      try {
        const gEvent = this._localToGoogle(ev);
        const created = await this._apiCall(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}/events`,
          { method: 'POST', body: JSON.stringify(gEvent) }
        );
        this.db.prepare("UPDATE events SET google_event_id=?, google_updated=? WHERE id=?")
          .run(created.id, created.updated, ev.id);
        results.pushed++;
      } catch (e) {
        results.errors.push(`Push ${ev.title}: ${e.message}`);
      }
    }
  }

  // Bajar eventos de Google que no existen localmente o fueron modificados
  async _pullGoogleToLocal(results) {
    const timeMin = new Date(Date.now() - 7 * 86400000).toISOString();
    const timeMax = new Date(Date.now() + 60 * 86400000).toISOString();

    const res = await this._apiCall(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}/events?` +
      new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', maxResults: '500' })
    );

    const gEvents = res?.items || [];

    for (const gEv of gEvents) {
      if (gEv.status === 'cancelled') continue;

      const local = this.db.prepare("SELECT * FROM events WHERE google_event_id=?").get(gEv.id);

      if (!local) {
        // Nuevo en Google → crear localmente
        const parsed = this._googleToLocal(gEv);
        if (!parsed) continue;
        this.db.prepare(
          "INSERT INTO events (title, event_date, event_time, location, notes, google_event_id, google_updated, reminder_minutes) VALUES (?,?,?,?,?,?,?,?)"
        ).run(parsed.title, parsed.event_date, parsed.event_time, parsed.location, parsed.notes, gEv.id, gEv.updated, 60);
        results.pulled++;
      } else if (gEv.updated > (local.google_updated || '')) {
        // Google tiene versión más nueva → actualizar local (Google gana conflictos)
        const parsed = this._googleToLocal(gEv);
        if (!parsed) continue;
        this.db.prepare(
          "UPDATE events SET title=?, event_date=?, event_time=?, location=?, notes=?, google_updated=? WHERE google_event_id=?"
        ).run(parsed.title, parsed.event_date, parsed.event_time, parsed.location, parsed.notes, gEv.updated, gEv.id);
        results.pulled++;
      }
    }
  }

  // Sincronizar eliminaciones en ambos lados
  async _syncDeletions(results) {
    // Eventos locales marcados como deleted → eliminar en Google
    const toDelete = this.db.prepare("SELECT * FROM events WHERE deleted=1 AND google_event_id IS NOT NULL").all();
    for (const ev of toDelete) {
      try {
        await this._apiCall(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.calendarId)}/events/${ev.google_event_id}`,
          { method: 'DELETE' }
        );
        this.db.prepare("DELETE FROM events WHERE id=?").run(ev.id);
        results.deleted++;
      } catch (e) {
        if (e.message.includes('410') || e.message.includes('404')) {
          // Ya no existe en Google, limpiar local
          this.db.prepare("DELETE FROM events WHERE id=?").run(ev.id);
        } else {
          results.errors.push(`Delete ${ev.title}: ${e.message}`);
        }
      }
    }
  }

  // ── CONVERSIÓN DE FORMATOS ───────────────────────────────────────────────
  _localToGoogle(ev) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    let start, end;

    if (ev.event_time) {
      const startDt = `${ev.event_date}T${ev.event_time}:00`;
      const endDate = new Date(`${ev.event_date}T${ev.event_time}:00`);
      endDate.setHours(endDate.getHours() + 1);
      const endTime = endDate.toTimeString().slice(0, 5);
      start = { dateTime: `${ev.event_date}T${ev.event_time}:00`, timeZone: tz };
      end = { dateTime: `${ev.event_date}T${endTime}:00`, timeZone: tz };
    } else {
      start = { date: ev.event_date };
      end = { date: ev.event_date };
    }

    return {
      summary: ev.title,
      description: ev.notes || '',
      location: ev.location || '',
      start,
      end,
      reminders: {
        useDefault: false,
        overrides: ev.reminder_minutes > 0
          ? [{ method: 'popup', minutes: ev.reminder_minutes }]
          : []
      }
    };
  }

  _googleToLocal(gEv) {
    try {
      let event_date, event_time = null;
      if (gEv.start.dateTime) {
        const dt = new Date(gEv.start.dateTime);
        event_date = dt.toISOString().slice(0, 10);
        event_time = dt.toTimeString().slice(0, 5);
      } else if (gEv.start.date) {
        event_date = gEv.start.date;
      } else return null;

      return {
        title: gEv.summary || '(Sin título)',
        event_date,
        event_time,
        location: gEv.location || null,
        notes: gEv.description || null
      };
    } catch (e) {
      return null;
    }
  }

  // ── SCHEDULER ────────────────────────────────────────────────────────────
  startAutoSync(intervalMinutes = 15) {
    this.stopAutoSync();
    if (!this.isConnected()) return;
    // Primera sync inmediata
    this.sync();
    this.syncTimer = setInterval(() => this.sync(), intervalMinutes * 60 * 1000);
  }

  stopAutoSync() {
    if (this.syncTimer) { clearInterval(this.syncTimer); this.syncTimer = null; }
  }

  // ── DESCONECTAR ──────────────────────────────────────────────────────────
  disconnect() {
    this.stopAutoSync();
    this.tokens = null;
    this.calendarId = null;
    // Limpiar archivos guardados
    for (const f of ['google_tokens.json', 'google_tokens.json.enc', 'gcal_id.txt']) {
      const p = this.getUserDataPath(f);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    // Limpiar IDs de google de eventos locales (los eventos quedan pero sin sync)
    this.db.prepare("UPDATE events SET google_event_id=NULL, google_updated=NULL WHERE 1=1").run();
    this.onStatusChange('disconnected');
  }

  // Estado para mostrar en la UI
  getStatus() {
    return {
      connected: this.isConnected(),
      calendarId: this.calendarId,
      lastSync: this.lastSyncTime,
      isSyncing: this.isSyncing
    };
  }
}

module.exports = GoogleCalendarSync;
