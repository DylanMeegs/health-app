/**
 * Koppeling tussen de Health app en je eigen Google Drive.
 * - Kijkt elke 5 minuten of er een nieuwe export in Drive staat en start dan het bijwerken op GitHub.
 * - Geeft het nieuwste dashboard aan de app op je telefoon, en je laatste voeding rechtstreeks uit het bestand van je voedingsapp.
 * - Vraagt je Fitbit-koppeling om meteen bij Google te kijken als je de app opent of ververst.
 * - Geeft de stand van vandaag door (stappen, cardio, activiteiten) die je Fitbit-koppeling klaarzet, en bewaart het gewicht en de activiteiten die je zelf invult.
 * - Stuurt 's ochtends een seintje naar je telefoon over je nacht. In dat seintje staan geen gegevens: je telefoon haalt de tekst zelf op via je geheime link.
 * De link die je bij het implementeren krijgt is geheim: wie hem heeft, kan je gezondheidsgegevens lezen.
 */
const SLEUTEL = '';   // de app vult hier je GitHub-sleutel in; "instellen" bewaart hem daarna in dit project
const REPO = 'DylanMeegs/health-dashboard';
const WORKFLOW = 'briefing.yml';
const VERSIE = 7;                  // zo weet de app of dit script bijgewerkt moet worden
const HOOFDMAP = 'Health dashboard', M_HEALTH = 'Health connect', M_TRAINING = 'Workout log exports', M_BRIEFING = 'Briefing', M_VOEDING = 'Voeding app', F_KRACHT = 'workoutlog-app.csv', F_VOEDING = 'voeding-app-dagen.csv',
  M_FITBIT = 'Fitbit', F_VANDAAG = 'vandaag.json', F_VRAAG = 'nu-ophalen.txt', F_TOEGANG = 'toegang.json', M_INVOER = 'Health app', F_INVOER = 'health-app-invoer.json';
const MAX_PER_DAG = 20;            // zoveel keer per dag start het bijwerken hooguit vanzelf
const RUST_TRIGGER = 10 * 60000;   // de workout app bewaart vaak: wacht tot er 10 minuten niets meer is veranderd
const RUST_APP = 60000;            // open je de Health app zelf, dan is 1 minuut genoeg

/* Kies deze functie en klik op Uitvoeren. Dit hoeft maar één keer. */
function instellen() {
  const p = PropertiesService.getScriptProperties();
  if (SLEUTEL) p.setProperty('SLEUTEL', SLEUTEL);
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('controleer').timeBased().everyMinutes(5).create();
  invoerMap();                      // vraagt meteen toestemming om je gewicht en activiteiten te mogen bewaren
  const s = bekijk(false, false);
  if (s.fout) throw new Error(s.fout);
  console.log('Gelukt. Laatste Health Connect-export: ' + (s.health ? new Date(s.health).toLocaleString('nl-NL', { timeZone: 'Europe/Amsterdam' }) : 'niet gevonden'));
}

/* Loopt vanzelf elke 5 minuten. */
function controleer() {
  const s = metSlot(() => {
    const s = bekijk(true, false, RUST_TRIGGER, true);
    try { meldingen(s); } catch (err) { console.warn('Melding mislukt: ' + err); }
    return s;
  });
  if (s.fout) console.warn(s.fout);
}

function doGet() {
  return antwoord({ ok: true });
}

function doPost(e) {
  try {
    const m = JSON.parse(e.postData.contents);
    if (m.action === 'toegang') return antwoord(Object.assign({ ok: true }, leesToegang()));   // zo kort mogelijk: hier wacht je op
    if (m.action === 'melding') return antwoord({ ok: true, melding: lees('MELDING', null) });
    if (m.action === 'meld') return antwoord(metSlot(() => meldInstellen(m)));
    if (m.action === 'invoer') return antwoord(metSlot(() => { bewaarInvoer(m); return { ok: true, invoer: laatsteInvoer() }; }));
    if (m.action !== 'status' && m.action !== 'start') return antwoord({ ok: false, error: 'onbekende actie' });
    const s = metSlot(() => bekijk(true, m.action === 'start', RUST_APP));
    s.ok = true;
    s.versie = VERSIE;
    try { s.gevraagd = !s.bezig && vraagFitbit(); } catch (err) { s.gevraagd = false; }
    s.meld = metSlot(meldStand);
    try { s.voeding = laatsteVoeding(); } catch (err) { s.voeding = { fout: String(err && err.message || err) }; }
    try { s.vandaag = leesJson(M_FITBIT, F_VANDAAG); } catch (err) { s.vandaag = null; }
    try { s.invoer = laatsteInvoer(); } catch (err) { s.invoer = { fout: String(err && err.message || err) }; }
    try { s.kracht = krachtVandaag(); } catch (err) { s.kracht = null; }
    const f = dashboard();
    s.dashboard = f ? f.getLastUpdated().getTime() : null;
    if (f && s.dashboard !== m.have) s.html = Utilities.base64Encode(Utilities.gzip(f.getBlob()).getBytes());
    return antwoord(s);
  } catch (err) {
    return antwoord({ ok: false, error: String(err && err.message || err) });
  }
}

/* Wijzigt een bestandje dat de Fitbit-koppeling elke minuut bekijkt. Hooguit eens per 2 minuten, want de app vraagt vaker om de stand. */
function vraagFitbit() {
  const f = bestand(map(M_FITBIT), F_VRAAG);
  if (!f) return false;
  if (Date.now() - f.getLastUpdated().getTime() >= 120000) f.setContent('Seintje van de Health app. ' + new Date().toISOString());
  return true;
}

/* De tijdelijke leessleutel van de Fitbit-koppeling, waarmee de app je cijfers van vandaag rechtstreeks bij Google leest. */
function leesToegang() {
  const p = PropertiesService.getScriptProperties(), id = p.getProperty('TOEGANG_ID');
  let f = null;
  if (id) try { f = DriveApp.getFileById(id); } catch (err) { f = null; }
  if (!f || f.isTrashed()) {
    f = bestand(map(M_FITBIT), F_TOEGANG);
    if (f) p.setProperty('TOEGANG_ID', f.getId());
  }
  const t = f ? JSON.parse(f.getBlob().getDataAsString('UTF-8')) : {};
  return t.tot - Date.now() > 60000 ? { sleutel: t.sleutel, tot: t.tot } : { sleutel: null, tot: 0 };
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
  const telt = Math.max(s.health || 0, s.training && nu - s.training >= (rust || 0) ? s.training : 0, oudeVoeding(p, s.health, nu, rust || 0), rustig(nieuwste(M_INVOER, /^health-app-invoer\.json$/), nu));
  s.verloopt = Number(p.getProperty('VERLOOPT')) || null;
  // Niets nieuws sinds de vorige geslaagde run: dan hoeft GitHub niet gevraagd te worden. Net zelf gestart: dan wel, anders zie je niet dat hij bezig is.
  if (telt <= Number(p.getProperty('VERWERKT') || 0) && (zuinig || !forceer && nu - Number(p.getProperty('GESTART') || 0) > 600000)) return s;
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

/* Vul je meer achter elkaar in, dan start het bijwerken pas als je een minuut klaar bent. */
function rustig(t, nu) { return t && nu - t >= RUST_APP ? t : 0; }

/* ------------------------------------------------------------------ zelf ingevuld: gewicht en activiteiten */
function invoerMap() {
  const d = map(M_INVOER);
  if (d) return d;
  const h = DriveApp.getFoldersByName(HOOFDMAP);
  while (h.hasNext()) { const f = h.next(); if (!f.isTrashed()) return f.createFolder(M_INVOER); }
  throw new Error('De map ' + HOOFDMAP + ' staat niet in je Drive.');
}
function bestand(d, naam) {
  const it = d && d.getFilesByName(naam);
  while (it && it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return null;
}
function leesJson(m, naam) {
  const f = bestand(map(m), naam);
  return f ? JSON.parse(f.getBlob().getDataAsString('UTF-8')) : null;
}
function leesInvoer() {
  return leesJson(M_INVOER, F_INVOER) || { v: 1, gewicht: [], activiteiten: [] };   // is het bestand onleesbaar, dan stopt dit met een fout in plaats van het te overschrijven
}
/* bij: { id, soort: 'gewicht', t, kg, vet } of { id, soort: 'activiteit', naam, s, e }. weg: id. Dezelfde id nog eens sturen verandert niets dubbel. */
function bewaarInvoer(m) {
  const o = leesInvoer(), x = m.bij, id = String(m.weg || x && x.id || ''), getal = (v, a, b) => typeof v === 'number' && v >= a && v <= b, straks = Date.now() + 3600000;
  if (!/^[\w-]{6,40}$/.test(id)) throw new Error('Onbekende invoer.');
  let nieuw = null;
  if (x && x.soort === 'gewicht') {
    if (!getal(x.kg, 30, 250) || !getal(x.t, 1, straks) || x.vet !== null && !getal(x.vet, 2, 70)) throw new Error('Dit gewicht of vetpercentage klopt niet.');
    nieuw = { id: id, t: x.t, kg: x.kg, vet: x.vet };
  } else if (x && x.soort === 'activiteit') {
    if (!getal(x.s, 1, straks) || !getal(x.e, x.s + 1, Math.min(straks, x.s + 864e5)) || typeof x.naam !== 'string' || !x.naam.trim()) throw new Error('Deze tijden kloppen niet.');
    nieuw = { id: id, s: x.s, e: x.e, naam: x.naam.trim().slice(0, 40) };
  } else if (!m.weg) throw new Error('Onbekende invoer.');
  ['gewicht', 'activiteiten'].forEach(k => { o[k] = o[k].filter(y => y.id !== id); });
  if (nieuw) o[x.soort === 'gewicht' ? 'gewicht' : 'activiteiten'].push(nieuw);
  o.gewicht.sort((a, b) => a.t - b.t);
  o.activiteiten.sort((a, b) => a.s - b.s);
  const d = invoerMap(), f = bestand(d, F_INVOER), tekst = JSON.stringify(o);
  if (f) f.setContent(tekst); else d.createFile(F_INVOER, tekst, 'application/json');
}
function laatsteInvoer() {
  const o = leesInvoer();
  return { gewicht: o.gewicht.slice(-10), activiteiten: o.activiteiten.slice(-20) };
}

/**
 * Vandaag toont de app rechtstreeks, daar is geen run voor nodig. Pas je een dag aan die al in het dashboard staat
 * (vóór de dag van de laatste export), dan moeten de gemiddelden en adviezen wel opnieuw. Geeft de tijd van die wijziging.
 */
function oudeVoeding(p, health, nu, rust) {
  const eerder = Number(p.getProperty('VOEDING_TIJD') || 0);
  try {
    const f = voedingBestand(), t = f ? f.getLastUpdated().getTime() : 0;
    if (!t || !health || nu - t < rust) return eerder;
    const grens = Utilities.formatDate(new Date(health), 'Europe/Amsterdam', 'yyyy-MM-dd'), sleutel = t + '|' + grens;
    if (p.getProperty('VOEDING_GEZIEN') === sleutel) return eerder;
    const rijen = leesVoeding(f).filter(r => r.datum < grens);
    const stempel = rijen.length ? Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(rijen))) : '';
    p.setProperty('VOEDING_GEZIEN', sleutel);
    if (stempel === (p.getProperty('VOEDING_STEMPEL') || '')) return eerder;
    p.setProperty('VOEDING_STEMPEL', stempel);
    p.setProperty('VOEDING_TIJD', String(t));
    return t;
  } catch (err) {
    console.warn('Voeding niet te lezen: ' + err);
    return eerder;
  }
}
/* Je sets van vandaag, rechtstreeks uit het bestand dat je workout app na een training bewaart. De nieuwste regels staan bovenaan. */
function krachtVandaag() {
  const f = bestand(map(M_TRAINING), F_KRACHT), dag = t => Utilities.formatDate(t, 'Europe/Amsterdam', 'yyyy-MM-dd'), vandaag = dag(new Date());
  if (!f || dag(f.getLastUpdated()) !== vandaag) return null;
  const tekst = f.getBlob().getDataAsString('UTF-8').replace(/\r\n/g, '\n'), nl = vandaag.split('-').reverse().join('/'), sets = [];
  // Een notitie kan over meer regels lopen: splits alleen waar een nieuwe set begint.
  for (const r of tekst.slice(tekst.indexOf('Notes\n') + 6, tekst.indexOf('-----Cardio-----')).split(/\n(?="\d\d\/\d\d\/\d{4}",")/)) {
    if (r.slice(1, 11) !== nl) break;
    const k = Utilities.parseCsv(r.trim())[0];
    sets.push([k[1], k[2], Number(k[3]), Number(k[4])]);
  }
  return { dag: vandaag, tijd: f.getLastUpdated().getTime(), sets: sets };
}
function laatsteVoeding() {
  const f = voedingBestand();
  return f ? { tijd: f.getLastUpdated().getTime(), dagen: leesVoeding(f).slice(-14) } : null;
}
function voedingBestand() {
  const d = map(M_VOEDING), it = d && d.getFilesByName(F_VOEDING);
  while (it && it.hasNext()) { const f = it.next(); if (!f.isTrashed()) return f; }
  return null;
}
/* Alleen dagen die je in de voedingsapp zelf logde. Koolhydraten met vezels erbij, net als in het dashboard. */
function leesVoeding(f) {
  const [kop, ...rijen] = Utilities.parseCsv(f.getBlob().getDataAsString('UTF-8').replace(/^\uFEFF/, ''));
  const k = n => kop.indexOf(n);
  if (k('datum') < 0 || k('bron') < 0 || k('kcal') < 0) throw new Error('Open je voedingsapp één keer. Hij maakt dan een nieuw overzicht.');
  const getal = (r, n) => k(n) < 0 || !r[k(n)] ? null : Number(r[k(n)]);
  return rijen.filter(r => r[k('bron')] === 'app' && /^\d{4}-\d\d-\d\d$/.test(r[k('datum')]) && getal(r, 'kcal')).map(r => {
    const kh = getal(r, 'carb_g');
    return { datum: r[k('datum')], kcal: getal(r, 'kcal'), eiwit: getal(r, 'prot_g'), kh: kh === null ? null : kh + (getal(r, 'fib_g') || 0), vet: getal(r, 'fat_g'),
      vezels: getal(r, 'fib_g'), cafeine: getal(r, 'caf_mg'), momenten: k('momenten') < 0 ? '' : r[k('momenten')] };
  }).sort((a, b) => a.datum < b.datum ? -1 : 1);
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

/* Zoeken op naam is traag. Daarom onthoudt dit script welke map het was, en zoekt het pas opnieuw als die weg is. */
const GEVONDEN = {};
function map(naam) {
  if (GEVONDEN[naam]) return GEVONDEN[naam];
  const p = PropertiesService.getScriptProperties(), id = p.getProperty('MAP_' + naam);
  if (id) try { const d = DriveApp.getFolderById(id); if (!d.isTrashed()) return GEVONDEN[naam] = d; } catch (err) { /* map is weg: zoek opnieuw */ }
  const h = DriveApp.getFoldersByName(HOOFDMAP);
  while (h.hasNext()) {
    const f = h.next();
    if (f.isTrashed()) continue;
    const it = f.getFoldersByName(naam);
    while (it.hasNext()) { const d = it.next(); if (!d.isTrashed()) { p.setProperty('MAP_' + naam, d.getId()); return GEVONDEN[naam] = d; } }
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

/* ------------------------------------------------------------------ meldingen */
const WACHT = 30;                  // zoveel minuten na de meldtijd wacht hij nog op gegevens die al binnen zijn maar nog verwerkt worden
const PUSHDIENSTEN = /^https:\/\/([\w-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)\//;

function lees(k, anders) {
  const t = PropertiesService.getScriptProperties().getProperty(k);
  return t ? JSON.parse(t) : anders;
}
function bewaar(k, v) {
  PropertiesService.getScriptProperties().setProperty(k, JSON.stringify(v));
}
function meldStand() {
  const m = lees('MELD', { tijd: '09:00', naar: [] });
  return { sleutel: sleutels().openbaar, tijd: m.tijd, naar: m.naar.length, fout: lees('MELD_FOUT', '') };
}
function meldInstellen(m) {
  const w = lees('MELD', { tijd: '09:00', naar: [] });
  if (m.uit) w.naar = w.naar.filter(x => x !== m.uit);
  if (m.aan) {
    if (!PUSHDIENSTEN.test(m.aan) || m.aan.length > 1000) throw new Error('Deze browser wordt niet ondersteund voor meldingen.');
    w.naar = w.naar.filter(x => x !== m.aan && x !== m.oud).concat(m.aan).slice(-4);
  }
  if (/^\d\d:\d\d$/.test(m.tijd || '')) w.tijd = m.tijd;
  bewaar('MELD', w);
  if (m.proef) stuur('Meldingen werken', 'Je krijgt elke dag rond ' + w.tijd + ' een bericht over je nacht.', 'proef');
  return { ok: true, meld: meldStand() };
}

/**
 * Eén bericht per dag over je nacht. Wijkt er iets echt af, dan komt het zodra de gegevens er zijn, anders op de meldtijd.
 * Is er op de meldtijd nog geen slaap, dan meldt hij dat en volgt het bericht over je nacht daarna alsnog.
 */
function meldingen(s) {
  const m = lees('MELD', null);
  if (!m || !m.naar.length) return;
  const nu = Utilities.formatDate(new Date(), 'Europe/Amsterdam', 'yyyy-MM-dd HH:mm'), dag = nu.slice(0, 10), min = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const later = min(nu.slice(11)) - min(m.tijd), c = cijfers();
  let st = lees('MELD_DAG', {});
  if (st.dag !== dag) st = { dag: dag, afw: [] };
  if (c && c.dag === dag && c.wek !== null) {
    const nieuw = c.afw.filter(a => !st.afw.includes(a.k));
    // Vroeg opgehaalde slaap kan nog veranderen. Waarschuw pas voor de meldtijd als er een half uur na het opstaan nog is gemeten.
    const zeker = min(c.exp.slice(11)) - c.wek * 60 >= 30;
    if (!st.nacht && (later >= 0 || nieuw.length && zeker)) {
      const b = nachtbericht(c);
      stuur(b.titel, b.tekst, 'nacht');
      st.nacht = 1;
    } else if (st.nacht && nieuw.length) {
      stuur('Let op: ' + nieuw[0].kort, nieuw.map(a => a.t).join(' '), 'afwijking');
    } else return;
    st.afw = st.afw.concat(nieuw.map(a => a.k));
    bewaar('MELD_DAG', st);
  } else if (later >= 0 && !st.vraag) {
    const export_ = s.health ? Utilities.formatDate(new Date(s.health), 'Europe/Amsterdam', 'yyyy-MM-dd HH:mm') : '', vandaag = export_.slice(0, 10) === dag;
    const bezig = vandaag && !s.fout && !s.mislukt && (s.bezig || !c || c.exp < export_);
    if (bezig && later < WACHT) return;
    if (s.fout || s.mislukt || bezig) stuur('Je dashboard is niet bijgewerkt', (s.fout || 'Het bijwerken is mislukt.') + ' Open de app om het op te lossen.', 'nacht');
    else if (vandaag) stuur('Je slaap van vannacht ontbreekt', 'Open Google Health, dan synchroniseert je Fitbit. Open daarna je Health app, dan wordt je slaap meteen opgehaald.', 'nacht');
    else stuur('Nog geen slaapgegevens', 'Open Google Health, dan synchroniseert je Fitbit. Open daarna je Health app, dan wordt je slaap meteen opgehaald.', 'nacht');
    st.vraag = 1;
    bewaar('MELD_DAG', st);
  }
}

function nachtbericht(c) {
  const r = [];
  c.afw.forEach(a => r.push(a.t));
  let nacht = 'Van ' + klok(c.bed) + ' tot ' + klok(c.wek);
  if (c.score !== null) nacht += ', slaapscore ' + Math.round(c.score);
  r.push(nacht + '.');
  if (c.wekN !== null && c.wekN - c.wek > 2) r.push('Dat is vroeg voor jou. Klopt het niet, open dan Google Health en daarna je Health app.');
  const h = [];
  const al = k => c.afw.some(a => a.k === k);   // staat al bij de afwijkingen
  if (c.hrv !== null && !al('hrv')) h.push('HRV ' + Math.round(c.hrv) + ' ms' + (c.hrvN === null ? '' : ' (normaal ' + Math.round(c.hrvN) + ')'));
  if (c.rhr !== null && !al('rhr')) h.push('rusthartslag ' + Math.round(c.rhr) + (c.rhrN === null ? '' : ' (normaal ' + Math.round(c.rhrN) + ')'));
  if (h.length) { const t = h.join(', '); r.push(t[0].toUpperCase() + t.slice(1) + '.'); }
  if (c.advies) r.push(c.advies);
  const uur = komma(c.slaap, 1) + ' uur geslapen';
  return { titel: c.afw.length ? 'Let op: ' + c.afw[0].kort : uur + (c.herstel === null ? '' : ', herstel ' + Math.round(c.herstel)), tekst: (c.afw.length ? [uur[0].toUpperCase() + uur.slice(1) + '.'] : []).concat(r).join(' ') };
}
const komma = (v, d) => v.toFixed(d).replace('.', ',');
function klok(h) {
  const m = Math.round((((h % 24) + 24) % 24) * 60) % 1440;
  return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2);
}

/* De laatste nacht uit het dashboard. Alleen opnieuw gelezen als er een nieuw dashboard staat. */
function cijfers() {
  const f = dashboard(), stempel = f ? f.getLastUpdated().getTime() : 0, eerder = lees('MELD_CIJFERS', null);
  if (!f || eerder && eerder.stempel === stempel) return eerder;
  const html = f.getBlob().getDataAsString('UTF-8'), a = html.indexOf('>', html.indexOf('<script id="data"')) + 1;
  const d = JSON.parse(html.slice(a, html.indexOf('</script>', a))), S = d.series, i = d.labels.length - 1;
  const v = k => S[k] && S[k][i] !== null && S[k][i] !== undefined ? S[k][i] : null, e = /Export van (\d\d)-(\d\d)-(\d{4}) (\d\d:\d\d)/.exec(html);
  const c = { stempel: stempel, exp: e ? e[3] + '-' + e[2] + '-' + e[1] + ' ' + e[4] : '', dag: d.labels[i], slaap: v('sleep_asleep') === null ? v('sleep') : v('sleep_asleep'), score: v('sleep_score'),
    bed: v('bedtime'), wek: v('waketime'), wekN: (normaal(S, 'waketime', i) || { gem: null }).gem, hrv: v('hrv'), hrvN: (normaal(S, 'hrv', i) || { gem: null }).gem,
    rhr: v('rhr'), rhrN: (normaal(S, 'rhr', i) || { gem: null }).gem, herstel: v('readiness'), advies: '', afw: afwijkingen(S, i) };
  if (c.slaap === null || c.bed === null) c.wek = null;
  const h = herstel();
  if (h && h.datum === c.dag) {
    c.advies = h.tekst || '';
    // Alleen melden als het alarm oploopt, niet elke dag dat het aan blijft staan.
    const rang = ['geen', 'let op', 'lichtere week'], was = lees('MELD_ALARM', null), nu = Math.max(0, rang.indexOf(h.alarm));
    if (was && was.dag === c.dag && was.op || was && nu > was.nu) {
      if (nu) c.afw.push({ k: 'alarm' + nu, kort: nu === 2 ? 'neem een lichtere week' : 'je herstel blijft achter', t: nu === 2 ? 'Meerdere signalen wijzen al dagen op te weinig herstel.' : 'Je HRV is al dagen lager dan normaal.' });
    }
    bewaar('MELD_ALARM', { dag: c.dag, nu: nu, op: !!nu && !!was && (nu > was.nu || was.dag === c.dag && was.op) });
  }
  bewaar('MELD_CIJFERS', c);
  return c;
}
function herstel() {
  const d = map(M_BRIEFING), it = d && d.getFilesByName('herstel.json');
  while (it && it.hasNext()) { const f = it.next(); if (!f.isTrashed()) try { return JSON.parse(f.getBlob().getDataAsString('UTF-8')); } catch (err) { return null; } }
  return null;
}
function normaal(S, k, i) {
  const w = (S[k] || []).slice(Math.max(0, i - 28), i).filter(x => x !== null);
  if (w.length < 10) return null;
  const gem = w.reduce((a, b) => a + b, 0) / w.length;
  return { gem: gem, sd: Math.sqrt(w.reduce((a, b) => a + (b - gem) * (b - gem), 0) / (w.length - 1)) };
}
/* Streng gekozen: op je eigen gegevens komt dit neer op één of twee meldingen per maand. */
function afwijkingen(S, i) {
  const uit = [], v = k => S[k] ? S[k][i] : null;
  const kijk = (k, test, maak) => {
    const x = v(k), n = normaal(S, k, i);
    if (x === null || x === undefined || !n || !n.sd) return;
    if (test(x - n.gem, (x - n.gem) / n.sd, n.gem)) uit.push(Object.assign({ k: k }, maak(x, x - n.gem, n.gem)));
  };
  kijk('rhr', (d, z) => d >= 5 && z >= 2, (x, d, g) => ({ kort: 'je rusthartslag is hoog', t: 'Rusthartslag ' + Math.round(x) + ', ' + Math.round(d) + ' hoger dan normaal.' }));
  kijk('hrv', (d, z, g) => z <= -2 && d / g <= -0.25, (x, d, g) => ({ kort: 'je HRV is erg laag', t: 'HRV ' + Math.round(x) + ' ms, ' + Math.round(-d / g * 100) + '% lager dan normaal.' }));
  kijk('resp', (d, z) => d >= 1.5 && z >= 2.5, (x, d, g) => ({ kort: 'je ademhaling is sneller', t: 'Ademhaling ' + komma(x, 1) + ' per minuut, normaal ' + komma(g, 1) + '. Dat kan een vroeg teken van ziek worden zijn.' }));
  kijk('skin_temp', (d, z) => d >= 0.8 && z >= 2.5, (x, d) => ({ kort: 'je huid was warmer', t: 'Huidtemperatuur ' + komma(d, 1) + ' graad hoger dan normaal. Dat kan een vroeg teken van ziek worden zijn.' }));
  const uren = v('sleep_asleep');
  if (uren !== null && uren !== undefined && uren < 5) uit.push({ k: 'kort', kort: 'je sliep heel kort', t: 'Minder dan 5 uur slaap.' });
  return uit;
}

/* Bewaart de tekst hier en stuurt alleen een leeg seintje. Je telefoon haalt de tekst daarna op via je geheime link. */
function stuur(titel, tekst, soort) {
  bewaar('MELDING', { titel: titel, tekst: tekst, soort: soort, tijd: Date.now() });
  const m = lees('MELD', { tijd: '09:00', naar: [] }), weg = [];
  let fout = '';
  m.naar.forEach(url => {
    try {
      const c = UrlFetchApp.fetch(url, { method: 'post', payload: '', contentType: 'application/octet-stream', muteHttpExceptions: true,
        headers: { Authorization: 'vapid t=' + bewijs(url.split('/').slice(0, 3).join('/')) + ', k=' + sleutels().openbaar, TTL: '21600', Urgency: 'high' } }).getResponseCode();
      if (c === 404 || c === 410) weg.push(url);
      else if (c >= 300) fout = 'De meldingendienst gaf fout ' + c + '.';
    } catch (err) { fout = String(err && err.message || err); }
  });
  if (weg.length) { m.naar = m.naar.filter(x => !weg.includes(x)); bewaar('MELD', m); }
  bewaar('MELD_FOUT', fout);
}

/* Ondertekenen voor de meldingendienst (VAPID, ES256). Apps Script heeft hier geen functie voor. */
const EC = {
  p: BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff'), n: BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
  g: [BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')]
};
const [N0, N1, N2, N3] = [0, 1, 2, 3].map(x => BigInt(x));
const mod = (a, m) => { const r = a % m; return r < N0 ? r + m : r; };
function inv(a, m) {
  let [r, s, x, y] = [mod(a, m), m, N1, N0];
  while (r > N0) { const q = s / r; [s, r] = [r, s - q * r]; [y, x] = [x, y - q * x]; }
  return mod(y, m);
}
function plus(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const l = a[0] === b[0] ? mod((N3 * a[0] * a[0] - N3) * inv(N2 * a[1], EC.p), EC.p) : mod((b[1] - a[1]) * inv(b[0] - a[0], EC.p), EC.p);
  const x = mod(l * l - a[0] - b[0], EC.p);
  return [x, mod(l * (a[0] - x) - a[1], EC.p)];
}
function maal(k, q) {
  let r = null;
  for (; k > N0; k >>= N1) { if (k & N1) r = plus(r, q); q = plus(q, q); }
  return r;
}
const hex32 = v => ('0'.repeat(64) + v.toString(16)).slice(-64);
const url64 = hex => Utilities.base64EncodeWebSafe(hex.match(/../g).map(x => { const b = parseInt(x, 16); return b > 127 ? b - 256 : b; })).replace(/=+$/, '');
const sha = t => BigInt('0x' + Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, t).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join(''));
const toeval = () => Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
let paar = null;
function sleutels() {
  if (paar) return paar;
  let geheim = lees('MELD_SLEUTEL', null);
  if (!geheim) { geheim = hex32(mod(sha(toeval()), EC.n - N1) + N1); bewaar('MELD_SLEUTEL', geheim); }
  let openbaar = lees('MELD_OPENBAAR', null);
  if (!openbaar) { const q = maal(BigInt('0x' + geheim), EC.g); openbaar = url64('04' + hex32(q[0]) + hex32(q[1])); bewaar('MELD_OPENBAAR', openbaar); }
  return paar = { geheim: geheim, openbaar: openbaar };
}
function bewijs(dienst) {
  const b = o => Utilities.base64EncodeWebSafe(JSON.stringify(o)).replace(/=+$/, '');
  const t = b({ typ: 'JWT', alg: 'ES256' }) + '.' + b({ aud: dienst, exp: Math.floor(Date.now() / 1000) + 43200, sub: 'https://dylanmeegs.github.io/health-app/' });
  const d = BigInt('0x' + sleutels().geheim), z = sha(t);
  for (;;) {
    const k = mod(sha(sleutels().geheim + toeval() + t), EC.n - N1) + N1, r = mod(maal(k, EC.g)[0], EC.n), s = mod(inv(k, EC.n) * (z + r * d), EC.n);
    if (r && s) return t + '.' + url64(hex32(r) + hex32(s));
  }
}
