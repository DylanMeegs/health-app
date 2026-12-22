/**
 * Koppeling tussen de Health app en je eigen Google Drive.
 * - Kijkt elke 5 minuten of er een nieuwe export in Drive staat en start dan het bijwerken op GitHub.
 * - Geeft het nieuwste dashboard aan de app op je telefoon.
 * De link die je bij het implementeren krijgt is geheim: wie hem heeft, kan je gezondheidsgegevens lezen.
 */
const SLEUTEL = '';   // de app vult hier je GitHub-sleutel in; "instellen" bewaart hem daarna in dit project
const REPO = 'DylanMeegs/health-dashboard';
const WORKFLOW = 'briefing.yml';
const HOOFDMAP = 'Health dashboard', M_HEALTH = 'Health connect', M_TRAINING = 'Workout log exports', M_BRIEFING = 'Briefing';
const MAX_PER_DAG = 20;            // zoveel keer per dag start het bijwerken hooguit vanzelf
const RUST_TRIGGER = 10 * 60000;   // de workout app bewaart vaak: wacht tot er 10 minuten niets meer is veranderd
const RUST_APP = 60000;            // open je de Health app zelf, dan is 1 minuut genoeg

/* Kies deze functie en klik op Uitvoeren. Dit hoeft maar één keer. */
function instellen() {
  const p = PropertiesService.getScriptProperties();
  if (SLEUTEL) p.setProperty('SLEUTEL', SLEUTEL);
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('controleer').timeBased().everyMinutes(5).create();
  const s = bekijk(false, false);
  if (s.fout) throw new Error(s.fout);
  console.log('Gelukt. Laatste Health Connect-export: ' + (s.health ? new Date(s.health).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' }) : 'niet gevonden'));
}

/* Loopt vanzelf elke 5 minuten. */
function controleer() {
  const s = metSlot(() => bekijk(true, false, RUST_TRIGGER, true));
  if (s.fout) console.warn(s.fout);
}

function doGet() {
  return antwoord({ ok: true });
}

function doPost(e) {
  try {
    const m = JSON.parse(e.postData.contents);
    if (m.action !== 'status' && m.action !== 'start') return antwoord({ ok: false, error: 'onbekende actie' });
    const s = metSlot(() => bekijk(true, m.action === 'start', RUST_APP));
    s.ok = true;
    const f = dashboard();
    s.dashboard = f ? f.getLastUpdated().getTime() : null;
    if (f && s.dashboard !== m.have) s.html = Utilities.base64Encode(Utilities.gzip(f.getBlob()).getBytes());
    return antwoord(s);
  } catch (err) {
    return antwoord({ ok: false, error: String(err && err.message || err) });
  }
}

function metSlot(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/**
 * Vergelijkt de exports in Drive met de laatste keer bijwerken en start die zo nodig opnieuw.
 * bezig: er loopt een run. mislukt: de laatste run ging fout. fout: er is iets met de koppeling zelf.
 */
function bekijk(magStarten, forceer, rust, zuinig) {
  const p = PropertiesService.getScriptProperties(), nu = Date.now();
  const s = { health: nieuwste(M_HEALTH, /\.(zip|db)$/i), training: nieuwste(M_TRAINING, /\.csv$/i), bezig: false, mislukt: false, fout: '' };
  const telt = Math.max(s.health || 0, s.training && nu - s.training >= (rust || 0) ? s.training : 0);
  // Niets nieuws sinds de vorige geslaagde run: dan hoeft GitHub niet gevraagd te worden.
  if (zuinig && telt <= Number(p.getProperty('VERWERKT') || 0)) return s;
  try {
    const r = github('actions/workflows/' + WORKFLOW + '/runs?per_page=1').workflow_runs[0];
    const begin = r ? new Date(r.created_at).getTime() : 0, gestart = Number(p.getProperty('GESTART') || 0);
    // Een net gestarte run staat niet meteen in de lijst van GitHub.
    const onderweg = gestart > begin + 5000 && nu - gestart < 120000;
    s.bezig = onderweg || !!r && r.status !== 'completed';
    s.sinds = s.bezig ? (onderweg ? gestart : begin) : null;
    s.mislukt = !s.bezig && !!r && r.conclusion !== 'success';
    if (!s.bezig && begin > telt && !s.mislukt) p.setProperty('VERWERKT', String(telt));
    if (magStarten && !s.bezig && (forceer || telt > begin && ruimte(p))) {
      github('actions/workflows/' + WORKFLOW + '/dispatches', { ref: 'main' });
      p.setProperty('GESTART', String(nu));
      s.bezig = true; s.sinds = nu; s.mislukt = false;
    }
    s.verloopt = Number(p.getProperty('VERLOOPT')) || null;
  } catch (err) {
    s.fout = String(err && err.message || err);
  }
  return s;
}

function ruimte(p) {
  const dag = Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'yyyy-MM-dd'), t = (p.getProperty('TELLER') || '').split('|');
  const n = t[0] === dag ? Number(t[1]) : 0;
  if (n >= MAX_PER_DAG) return false;
  p.setProperty('TELLER', dag + '|' + (n + 1));
  return true;
}

function github(pad, body) {
  const p = PropertiesService.getScriptProperties(), sleutel = p.getProperty('SLEUTEL');
  if (!sleutel) throw new Error('De GitHub-sleutel ontbreekt. Voer de functie instellen uit.');
  const o = { method: 'get', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + sleutel, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
  if (body) { o.method = 'post'; o.contentType = 'application/json'; o.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + REPO + '/' + pad, o);
  const c = r.getResponseCode(), h = r.getHeaders();
  if (c === 401) throw new Error('De GitHub-sleutel is ongeldig of verlopen. Maak een nieuwe.');
  if (c === 403 || c === 404) throw new Error('De GitHub-sleutel mag het bijwerken niet starten. Controleer de repository en het recht Actions.');
  if (c >= 300) throw new Error('GitHub geeft fout ' + c + '.');
  const k = Object.keys(h).find(x => x.toLowerCase() === 'github-authentication-token-expiration');
  if (k) p.setProperty('VERLOOPT', String(datum(h[k]) || ''));
  const t = r.getContentText();
  return t ? JSON.parse(t) : {};
}
/* "2027-12-22 19:00:00 UTC" of "2027-12-22 19:00:00 +0100" */
function datum(t) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(t);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : 0;
}

function map(naam) {
  const h = DriveApp.getFoldersByName(HOOFDMAP);
  while (h.hasNext()) {
    const f = h.next();
    if (f.isTrashed()) continue;
    const it = f.getFoldersByName(naam);
    while (it.hasNext()) { const d = it.next(); if (!d.isTrashed()) return d; }
  }
  return null;
}
function nieuwste(naam, soort) {
  const d = map(naam);
  let best = null;
  if (d) for (const it = d.getFiles(); it.hasNext();) {
    const f = it.next();
    if (soort.test(f.getName()) && !f.isTrashed()) best = Math.max(best || 0, f.getLastUpdated().getTime());
  }
  return best;
}
function dashboard() {
  const d = map(M_BRIEFING), it = d && d.getFilesByName('dashboard.html');
  while (it && it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return null;
}
function antwoord(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
