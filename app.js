/* Cesta · Južná Amerika – offline PWA nad Google tabuľkou
   Údaje: Google Sheets (iba účty, s ktorými je tabuľka zdieľaná)
   Cache: localStorage v zariadení · Počasie: Open-Meteo · Kurzy: ECB (frankfurter.app) a NBS (cez tabuľku) */
'use strict';

const TZ = 'America/Sao_Paulo';            // AR, UY, BR = UTC−3
// Disk: čítanie a nahrávanie potvrdení v priečinku cesty (appka pracuje iba s priečinkom, v ktorom je tabuľka)
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive';
const SCOPE_VER = 2;
const APP_VER = '1.22 · 23. 12. 2026';
const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
const LS = {
  get(k, d) { try { const v = localStorage.getItem('cesta.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('cesta.' + k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem('cesta.' + k); } catch (e) {} }
};

/* ---------- štruktúra tabuľky (poradie stĺpcov ako v hárkoch) ---------- */
const SHEETS = {
  Itinerar:   { cols: 'G', keys: ['datum','cas','typ','odkial','kam','popis','pozn'] },
  Lety:       { cols: 'J', keys: ['datum','let','spol','z','odlet','do','prilet','trieda','batozina','rez'] },
  Ubytovanie: { cols: 'I', keys: ['miesto','od','do','noci','hotel','adresa','tel','rez','pozn'] },
  Doprava:    { cols: 'I', keys: ['typ','spol','datum','odchod','z','prichod','do','rez','pozn'] },
  Plavba:     { cols: 'E', keys: ['datum','pristav','typ','casy','plan'] },
  Tipy:       { cols: 'L', keys: ['miesto','tip','kat','hotovo','popis','deti','cas','cena','adresa','foto','den','poradie'] },
  Kontakty:   { cols: 'C', keys: ['nazov','tel','pozn'] },
  Vydavky:    { cols: 'E', keys: ['datum','popis','suma','mena','kto'] }
};
const TIME_KEYS = new Set(['cas','odlet','prilet','odchod','prichod']);
const NO_TIME = { Tipy: true };   // v Tipoch je „čas“ dĺžka trvania (text)
const DATE_COLS = { Ubytovanie: ['od','do'], Tipy: ['den'] };   // v Ubytovaní je "do" dátum, inde text

const PLACES = {
  'buenos aires': [-34.6037,-58.3816], 'montevideo': [-34.9011,-56.1645], 'punta del este': [-34.9620,-54.9450],
  'sao paulo': [-23.5505,-46.6333], 'brasilia': [-15.7939,-47.8828], 'santos': [-23.9608,-46.3336],
  'buzios': [-22.7469,-41.8817], 'salvador': [-12.9777,-38.5016], 'maceio': [-9.6658,-35.7353],
  'rio de janeiro': [-22.9068,-43.1729], 'msc virtuosa': null
};
const ICON = { let:'✈️', trajekt:'⛴️', 'loď':'🚢', lod:'🚢', auto:'🚗', autobus:'🚌', vlak:'🚆', taxi:'🚕', 'výlet':'⭐', vylet:'⭐', jedlo:'🍽️', 'iné':'📌', ine:'📌', pobyt:'🏨', more:'🌊', 'prístav':'⚓', nalodenie:'🚢', vylodenie:'🚢' };
const CUR = ['EUR','USD','ARS','UYU','BRL'];

/* ---------- stav ---------- */
const S = {
  cfg: LS.get('cfg', {}), data: LS.get('data', null), syncedAt: LS.get('syncedAt', null),
  queue: LS.get('queue', []), token: null, tokenExp: 0, tab: 'prehlad', sub: null,
  demo: /[?&]demo/.test(location.search), busy: false, err: null
};
let tokenClient = null;

/* ---------- pomocné ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// žiadne jednopísmenové predložky a spojky na konci riadka
const nb = s => esc(s).replace(/(^|[\s(])([aiouvszkAIOUVSZK])\s+/g, '$1$2 ');
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const pad = n => String(n).padStart(2, '0');
function serialToISO(v) { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 864e5)); return d.toISOString().slice(0, 10); }
function serialToTime(v) { const m = Math.round((v % 1) * 1440); return pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60); }
function todayISO() { const q = S && S.demo && new URLSearchParams(location.search).get('today'); if (q) return q; return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()); }
function nowHM() { return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()); }
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function diffDays(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5); }
const DOW = ['ne','po','ut','st','št','pi','so'];
function fmtD(iso, withDow) {
  if (!iso) return ''; const d = new Date(iso + 'T12:00:00Z');
  return (withDow ? DOW[d.getUTCDay()] + ' ' : '') + d.getUTCDate() + '. ' + (d.getUTCMonth() + 1) + '.';
}
function placeKey(name) { const n = norm(name); return Object.keys(PLACES).find(k => n.includes(k)); }
function mapsUrl(q) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q); }
function telUrl(t) { return 'tel:' + String(t).replace(/[^\d+]/g, ''); }
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 2200); }
function money(n) { return Number(n || 0).toLocaleString('sk-SK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

/* ---------- konfigurácia z odkazu (#c=CLIENT_ID&s=SHEET_ID) ---------- */
(function readSetupLink() {
  if (!location.hash.includes('c=') && !location.hash.includes('s=')) return;
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('c')) S.cfg.clientId = p.get('c');
  if (p.get('s')) S.cfg.sheetId = p.get('s');
  LS.set('cfg', S.cfg);
  history.replaceState(null, '', location.pathname + location.search);   // odkaz nenechávať v histórii
})();
function sheetIdFrom(input) { const m = String(input).match(/\/d\/([a-zA-Z0-9_-]{20,})/); return m ? m[1] : String(input).trim(); }

/* ---------- parsovanie odpovede Sheets API ---------- */
function parse(valueRanges) {
  const out = {};
  Object.keys(SHEETS).forEach((name, i) => {
    const { keys } = SHEETS[name]; const rows = (valueRanges[i] && valueRanges[i].values) || [];
    out[name] = rows.map((r, idx) => {
      const o = { _row: idx + 2 };
      keys.forEach((k, j) => {
        let v = r[j];
        const isDate = DATE_COLS[name] ? DATE_COLS[name].includes(k) : (k === 'datum');
        if (typeof v === 'number' && isDate) v = serialToISO(v);
        else if (typeof v === 'number' && TIME_KEYS.has(k) && !NO_TIME[name]) v = serialToTime(v);
        o[k] = v ?? '';
      });
      return o;
    }).filter(o => keys.some(k => o[k] !== '' && o[k] != null));
  });
  return out;
}

/* ---------- prihlásenie Google ---------- */
window.gisReady = function () {
  if (!S.cfg.clientId || !window.google || S.demo) return render();
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: S.cfg.clientId, scope: SCOPE, hint: LS.get('email', undefined),
    callback: r => {
      if (r.error) { S.err = 'Prihlásenie zlyhalo'; return status(); }
      S.token = r.access_token; S.tokenExp = Date.now() + (r.expires_in - 60) * 1000; LS.set('authed', true); LS.set('scopeVer', SCOPE_VER);
      sync();
    }
  });
  if (LS.get('authed', false) && navigator.onLine) tokenClient.requestAccessToken({ prompt: LS.get('scopeVer', 1) < SCOPE_VER ? 'consent' : '' });
  status();
};
function login(force) { if (!tokenClient) return toast(S.cfg.clientId ? 'Prihlásenie sa načítava…' : 'Najprv nastavte appku (Viac → Nastavenia)'); tokenClient.requestAccessToken({ prompt: force || LS.get('scopeVer', 1) < SCOPE_VER ? 'consent' : '' }); }
const hasToken = () => S.token && Date.now() < S.tokenExp;

async function api(path, opt = {}) {
  const r = await fetch(API + S.cfg.sheetId + path, { ...opt, headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': 'application/json' } });
  if (r.status === 401) { S.token = null; throw new Error('auth'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/* ---------- synchronizácia (najprv odoslať zmeny, potom načítať) ---------- */
async function sync() {
  if (S.demo) return loadDemo();
  if (!S.cfg.sheetId) return status();
  if (!navigator.onLine) return status();
  if (!hasToken()) return login(false);
  if (S.busy) return; S.busy = true; S.err = null; status();
  try {
    while (S.queue.length) {
      const op = S.queue[0];
      if (op.m === 'update') await api('/values/' + encodeURIComponent(op.range) + '?valueInputOption=USER_ENTERED', { method: 'PUT', body: JSON.stringify({ values: op.values }) });
      if (op.m === 'append') await api('/values/' + encodeURIComponent(op.sheet + '!A1') + ':append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS', { method: 'POST', body: JSON.stringify({ values: op.values }) });
      if (op.m === 'clear') await api('/values/' + encodeURIComponent(op.range) + ':clear', { method: 'POST', body: '{}' });
      S.queue.shift(); LS.set('queue', S.queue);
    }
    const q = Object.entries(SHEETS).map(([n, s]) => 'ranges=' + encodeURIComponent(n + '!A2:' + s.cols)).join('&');
    const res = await api('/values:batchGet?' + q + '&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER');
    S.data = parse(res.valueRanges);
    S.data.Kurzy = await kurzySheet();
    S.data.Dokumenty = await dokumentySheet();
    S.data.Balenie = await sheetList('Balenie', PACK_KEYS, PACK_HDR, PACK_SEED);
    if (!LS.get('packHdr3', false)) { try { await api('/values/' + encodeURIComponent('Balenie!A1:G1') + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [PACK_HDR] }) }); LS.set('packHdr3', true); } catch (e) {} }
    S.data.Bingo = await sheetList('Bingo', ['id', 'datum'], ['Úloha', 'Splnené']);
    await listDocs();
    S.syncedAt = Date.now();
    LS.set('data', S.data); LS.set('syncedAt', S.syncedAt);
  } catch (e) {
    S.err = e.message === 'auth' ? 'Treba sa prihlásiť' : 'Synchronizácia zlyhala';
  }
  S.busy = false; status(); render();
}
async function kurzySheet() {
  const read = async () => ((await api('/values/' + encodeURIComponent('Kurzy!A2:D') + '?valueRenderOption=UNFORMATTED_VALUE')).values || [])
    .map(r => ({ mena: r[0], kurz: r[1], zdroj: r[2], datum: r[3] })).filter(k => k.mena);
  try { return await read(); } catch (e) {
    try {   // hárok ešte neexistuje – vytvoriť s IMPORTXML vzorcami
      const meta = await api('?fields=properties.locale'); const sep = /^(en|ja|zh|ko|th|iw|he)/.test(meta.properties.locale || '') ? ',' : ';';
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Kurzy' } } }] }) });
      const f = (url, xp) => `=IMPORTXML("${url}"${sep}"concat('#',${xp})")`;
      const day = c => f(NBS_DAY, `//*[local-name()='Cube'][@currency='${c}']/@rate`);
      const mon = c => f(NBS_MON, `//*[local-name()='rate'][*[local-name()='ccyCode']='${c}']/*[local-name()='value']`);
      const dDay = f(NBS_DAY, `//*[local-name()='Cube'][@time]/@time`), dMon = f(NBS_MON, `//*[local-name()='validFrom']`);
      const values = [['Mena', 'Kurz (1 EUR =)', 'Zdroj', 'Platí od'],
        ['USD', day('USD'), 'ECB/NBS denný', dDay], ['BRL', day('BRL'), 'ECB/NBS denný', dDay],
        ['ARS', mon('ARS'), 'NBS mesačný', dMon], ['UYU', mon('UYU'), 'NBS mesačný', dMon]];
      await api('/values/' + encodeURIComponent('Kurzy!A1:D5') + '?valueInputOption=USER_ENTERED', { method: 'PUT', body: JSON.stringify({ values }) });
      await new Promise(r => setTimeout(r, 4000));
      return await read();
    } catch (e2) { return []; }
  }
}
function queue(op) { if (S.demo) return;   // ukážka: zmeny sa nikam neposielajú
  S.queue.push(op); LS.set('queue', S.queue); LS.set('data', S.data); status(); if (navigator.onLine) sync(); }

async function loadDemo() {
  try { const r = await fetch('demo.json'); const j = await r.json(); S.docs = j.Docs || []; j.Balenie = (S.data && S.data.Balenie) || PACK_SEED.map((x, i) => ({ vec: x[0], kat: x[1], kto: i < 12 ? 'Karin' : '', zbalene: i < 4 ? 'áno' : 'nie', _row: i + 2 })); j.Bingo = (S.data && S.data.Bingo) || [{ id: 'b1', datum: '2026-12-28' }, { id: 'b6', datum: '2026-12-25' }, { id: 'b11', datum: '2026-12-26' }, { id: 'b13', datum: '2027-01-10' }]; S.data = Object.assign(j, { Dokumenty: (S.data && S.data.Dokumenty) || j.Dokumenty || [] }); S.syncedAt = Date.now(); } catch (e) { S.err = 'demo.json chýba'; }
  status(); render();
}

function status() {
  const dot = $('#syncDot'), tx = $('#syncText');
  const t = S.syncedAt ? new Date(S.syncedAt).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' }) : null;
  let cls = '', txt;
  if (S.demo) { cls = 'ok'; txt = 'ukážka'; }
  else if (!S.cfg.sheetId || !S.cfg.clientId) { cls = 'err'; txt = 'nastaviť'; }
  else if (S.busy) { cls = 'wait'; txt = 'synchronizujem…'; }
  else if (S.err) { cls = 'err'; txt = S.err; }
  else if (!navigator.onLine) { cls = S.queue.length ? 'wait' : ''; txt = 'offline' + (S.queue.length ? ' · ' + S.queue.length + ' zmien čaká' : t ? ' · ' + t : ''); }
  else if (!hasToken()) { cls = 'wait'; txt = 'prihlásiť'; }
  else { cls = 'ok'; txt = t ? 'aktuálne · ' + t : 'pripojené'; }
  dot.className = 'dot ' + cls; tx.textContent = txt;
}

/* ---------- odvodené údaje ---------- */
const D = () => S.data || {};
function tripRange() {
  const it = (D().Itinerar || []).map(r => r.datum).filter(Boolean).sort();
  return it.length ? [it[0], it[it.length - 1]] : [null, null];
}
function stayOn(iso) {
  const cruise = (D().Plavba || []).find(p => p.datum === iso);
  const st = (D().Ubytovanie || []).find(u => u.od && u.do && u.od <= iso && iso < u.do);
  if (cruise && st && norm(st.miesto).includes('msc')) return { miesto: cruise.pristav, stay: st, cruise };
  return st ? { miesto: st.miesto, stay: st } : null;
}
function weatherPlaces() {
  const list = [];
  (D().Ubytovanie || []).forEach(u => { const k = placeKey(u.miesto); if (k && PLACES[k]) list.push({ name: u.miesto, key: k, od: u.od, do: u.do }); });
  (D().Plavba || []).forEach(p => { const k = placeKey(p.pristav); if (k && PLACES[k]) list.push({ name: p.pristav.replace(/\s*\(.*\)/, ''), key: k, od: p.datum, do: addDays(p.datum, 1) }); });
  return list.sort((a, b) => a.od < b.od ? -1 : 1);
}

function allItems() {
  const extra = (D().Plavba || []).filter(c => norm(c.typ) !== 'nalodenie').map(c => ({
    datum: c.datum, cas: '', typ: norm(c.typ) === 'more' ? 'more' : norm(c.typ) === 'vylodenie' ? 'loď' : 'prístav',
    odkial: c.pristav, kam: '', popis: c.plan || (norm(c.typ) === 'more' ? 'Plavba · deň na mori' : norm(c.typ) === 'vylodenie' ? 'Vylodenie z MSC Virtuosa' : 'Zastávka lode MSC Virtuosa'),
    pozn: c.casy || '' }));
  const base = (D().Itinerar || []).map((r, i) => ({ ...r, _o: i }));
  // čas v rámci dňa: položka bez času sa drží za predchádzajúcou položkou toho dňa
  const last = {}; base.forEach(r => { r._t = r.cas ? String(r.cas).slice(0, 5) : (last[r.datum] || '00:00'); last[r.datum] = r._t; });
  extra.forEach(x => { x._o = x.typ === 'loď' ? -1 : 9999; x._t = x.typ === 'loď' ? '00:00' : '99:99'; });   // vylodenie na začiatok dňa, zastávky na koniec
  return base.concat(extra).sort((a, b) => a.datum < b.datum ? -1 : a.datum > b.datum ? 1 : a._t < b._t ? -1 : a._t > b._t ? 1 : a._o - b._o);
}

/* ---------- počasie (Open-Meteo, posiela sa iba poloha mesta) ---------- */
const WX = { 0:'☀️',1:'🌤️',2:'⛅',3:'☁️',45:'🌫️',48:'🌫️',51:'🌦️',53:'🌦️',55:'🌦️',61:'🌧️',63:'🌧️',65:'🌧️',80:'🌦️',81:'🌧️',82:'⛈️',95:'⛈️',96:'⛈️',99:'⛈️' };
async function weather(key) {
  const cache = LS.get('wx2.' + key, null);
  if (cache && Date.now() - cache.t < 3 * 3600e3) return cache.d;
  if (!navigator.onLine) return cache ? cache.d : null;
  try {
    const [la, lo] = PLACES[key];
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max&timezone=${encodeURIComponent(TZ)}&forecast_days=16`);
    const j = await r.json(); const d = j.daily; LS.set('wx2.' + key, { t: Date.now(), d }); return d;
  } catch (e) { return cache ? cache.d : null; }
}
async function wxBlock(p) {
  const d = await weather(p.key); const days = [];
  if (d) d.time.forEach((t, i) => { if (t >= p.od && t < p.do) days.push(`<div>${fmtD(t, true)}<b>${WX[d.weather_code[i]] || '🌡️'}</b>${Math.round(d.temperature_2m_max[i])}° / ${Math.round(d.temperature_2m_min[i])}°<br><span class="muted">💧${d.precipitation_probability_max[i] ?? '–'} %</span>${d.uv_index_max ? `<br><span class="muted">UV ${Math.round(d.uv_index_max[i])}</span>` : ''}</div>`); });
  const ti = d ? d.time.indexOf(todayISO()) : -1;
  if (days.length && ti >= 0 && d.uv_index_max && todayISO() >= p.od && todayISO() < p.do) days.unshift('UV:' + d.uv_index_max[ti]);
  if (days.length) { let uv = ''; if (String(days[0]).startsWith('UV:')) uv = uvInfo(Number(days.shift().slice(3))); return uv + `<div class="wx">${days.join('')}</div>`; }
  const from = addDays(p.od, -15);
  return `<p class="muted center" style="margin-top:8px">${todayISO() < from ? 'Predpoveď bude dostupná od ' + fmtD(from) : (d ? 'Predpoveď pre tieto dni nie je k dispozícii' : 'Počasie sa načíta po pripojení')}</p>`;
}
function fillWeather() { document.querySelectorAll('[data-wx]').forEach(async el => { const p = JSON.parse(el.dataset.wx); el.innerHTML = await wxBlock(p); }); }

/* ---------- kurzy mien: ECB / NBS ----------
   USD, BRL: denný referenčný kurz ECB (= kurzový lístok NBS), priamo z api.frankfurter.app (zdroj ECB)
   ARS, UYU: mesačný kurz NBS „Kurzy vybraných cudzích mien“ – sťahuje ho Google tabuľka (hárok Kurzy, IMPORTXML)
   Hodnoty = počet jednotiek meny za 1 EUR. */
const NBS_DAY = 'https://nbs.sk/export/en/exchange-rate/latest/xml';
const NBS_MON = 'https://nbs.sk/export/en/exchange-rate-foreign/latest/xml';
function num(v) {
  if (typeof v === 'number') return v;
  let t = String(v || '').replace(/^#/, '').replace(/[\s ]/g, '');
  if (t.includes(',') && t.includes('.')) t = t.replace(/,/g, ''); else t = t.replace(',', '.');
  const n = parseFloat(t); return isFinite(n) ? n : null;
}
const SANE = { USD: [0.5, 3], BRL: [2, 20], ARS: [100, 100000], UYU: [10, 200] };   // ochrana pred zle prečítaným číslom
const sane = (c, r) => !SANE[c] || (r >= SANE[c][0] && r <= SANE[c][1]);
function sheetRates() {
  const out = {};
  (D().Kurzy || []).forEach(k => { const r = num(k.kurz); if (k.mena && r && sane(k.mena, r)) out[k.mena] = { rate: r, src: k.zdroj || 'NBS', date: String(k.datum || '').replace(/^#/, '') }; });
  return out;
}
async function nbsMonthly() {   // mesačný kurzový lístok NBS priamo z nbs.sk
  const x = new DOMParser().parseFromString(await (await fetch(NBS_MON)).text(), 'application/xml');
  const from = (x.getElementsByTagName('validFrom')[0] || {}).textContent || ''; const out = {};
  [...x.getElementsByTagName('rate')].forEach(r => {
    const code = (r.getElementsByTagName('ccyCode')[0] || {}).textContent, v = num((r.getElementsByTagName('value')[0] || {}).textContent);
    if (code && v && sane(code.trim(), v)) out[code.trim()] = { rate: v, src: 'NBS mesačný', date: from.trim() };
  });
  return out;
}
async function rates() {
  let c = LS.get('rates2', { t: 0, r: { EUR: 1 }, m: {} });
  Object.entries(sheetRates()).forEach(([k, v]) => { c.r[k] = v.rate; c.m[k] = { src: v.src, date: v.date }; });
  // ARS, UYU: 1) hárok Kurzy, 2) priamo nbs.sk, 3) náhradne trhový kurz – nech kalkulačka vždy počíta
  const need = ['ARS', 'UYU'].filter(k => !(c.m[k] && /NBS/.test(c.m[k].src) && Date.now() - (c.mt || 0) < 12 * 3600e3) && !sheetRates()[k]);
  if (navigator.onLine && need.length) {
    try { const n = await nbsMonthly(); need.forEach(k => { if (n[k]) { c.r[k] = n[k].rate; c.m[k] = { src: n[k].src, date: n[k].date }; } }); c.mt = Date.now(); } catch (e) {}
    const still = need.filter(k => !(c.m[k] && /NBS/.test(c.m[k].src)));
    if (still.length) {
      try { const j = await (await fetch('https://open.er-api.com/v6/latest/EUR')).json();
        still.forEach(k => { if (j.rates && j.rates[k] && sane(k, j.rates[k])) { c.r[k] = j.rates[k]; c.m[k] = { src: 'trhový (náhradný)', date: new Date().toISOString().slice(0, 10) }; } }); } catch (e) {}
    }
  }
  if (navigator.onLine && Date.now() - c.t > 3 * 3600e3) {
    try {
      let j; try { j = await (await fetch('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,BRL')).json(); }
      catch (e) { j = await (await fetch('https://api.frankfurter.app/latest?from=EUR&to=USD,BRL')).json(); }
      Object.entries(j.rates).forEach(([k, v]) => { c.r[k] = v; c.m[k] = { src: 'ECB/NBS', date: j.date }; });
      c.t = Date.now();
    } catch (e) {}
  }
  LS.set('rates2', c); return c;
}

/* ---------- potvrdenia (súbory v priečinku cesty na Disku) ----------
   Zoznam = súbory v priečinku, kde leží tabuľka. Priradenie k itineráru = hárok „Dokumenty“.
   Offline: obsah súborov sa ukladá do Cache v zariadení. Vymazanie = presun do koša na Disku (30 dní obnoviteľné). */
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
S.docs = LS.get('docs', []);
async function gapi(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + S.token, ...(opt.headers || {}) } });
  if (r.status === 401) { S.token = null; throw new Error('auth'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r;
}
async function dokumentySheet() {
  const read = async () => ((await api('/values/' + encodeURIComponent('Dokumenty!A2:E'))).values || [])
    .map((r, i) => ({ _row: i + 2, fileId: r[0], nazov: r[1] || '', datum: r[2] || '', polozka: r[3] || '', pozn: r[4] || '' })).filter(d => d.fileId);
  try { return await read(); } catch (e) {
    try {
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: 'Dokumenty' } } }] }) });
      await api('/values/' + encodeURIComponent('Dokumenty!A1:E1') + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [['ID súboru', 'Názov', 'Dátum', 'Položka itinerára', 'Poznámka']] }) });
      return [];
    } catch (e2) { return []; }
  }
}
async function folderId() {
  if (S.cfg.folderId) return S.cfg.folderId;
  const j = await (await gapi(`${DRIVE}/${S.cfg.sheetId}?fields=parents&supportsAllDrives=true`)).json();
  const f = j.parents && j.parents[0]; if (f) { S.cfg.folderId = f; LS.set('cfg', S.cfg); } return f;
}
async function listDocs() {
  try {
    const f = await folderId(); if (!f) { S.docErr = 'Priečinok s tabuľkou nie je zdieľaný s týmto účtom.'; return; }
    const q = encodeURIComponent(`'${f}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder' and mimeType!='application/vnd.google-apps.spreadsheet'`);
    const j = await (await gapi(`${DRIVE}?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json();
    S.docs = (j.files || []).filter(x => !/\.xlsx$/i.test(x.name)); S.docErr = null; LS.set('docs', S.docs);
  } catch (e) { S.docErr = 'Zoznam potvrdení sa nepodarilo načítať.'; }
}
const DOC_CACHE = 'cesta-docs';
const docKey = id => location.origin + '/__doc/' + id;
async function docCached(id) { try { return !!(await (await caches.open(DOC_CACHE)).match(docKey(id))); } catch (e) { return false; } }
async function docBlob(d) {
  try { const hit = await (await caches.open(DOC_CACHE)).match(docKey(d.id)); if (hit) return await hit.blob(); } catch (e) {}
  if (!navigator.onLine) throw new Error('offline');
  let blob;
  if (S.demo) blob = await (await fetch(d.demoUrl)).blob();
  else { if (!hasToken()) { login(false); throw new Error('auth'); } blob = await (await gapi(`${DRIVE}/${d.id}?alt=media&supportsAllDrives=true`)).blob(); }
  try { await (await caches.open(DOC_CACHE)).put(docKey(d.id), new Response(blob, { headers: { 'Content-Type': d.mimeType || blob.type } })); } catch (e) {}
  return blob;
}
function docIcon(m) { m = m || ''; return m.includes('pdf') ? '📄' : m.startsWith('image') ? '🖼️' : m.startsWith('video') ? '🎬' : m.includes('word') ? '📝' : '📎'; }
function fmtSize(b) { b = Number(b) || 0; return b > 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' kB'; }
const docLinks = id => (D().Dokumenty || []).filter(x => x.fileId === id);
function itemDocs(r) { const k = norm(r.popis); return [...new Set((D().Dokumenty || []).filter(x => x.datum === r.datum && norm(x.polozka) === k).map(x => x.fileId))].map(id => S.docs.find(d => d.id === id)).filter(Boolean); }

async function openDoc(id) {
  const d = S.docs.find(x => x.id === id); if (!d) return;
  const box = document.createElement('div'); box.className = 'viewer';
  box.innerHTML = `<div class="vhead"><b>${esc(d.name)}</b><span>${d.webViewLink ? `<a class="mini" href="${esc(d.webViewLink)}" target="_blank" title="Otvoriť na Disku">↗</a>` : ''}<button class="mini" id="vClose">✕</button></span></div><div class="vbody"><p class="muted center">Načítavam…</p></div>`;
  document.body.appendChild(box); document.body.style.overflow = 'hidden';
  box.querySelector('#vClose').onclick = () => { box.remove(); document.body.style.overflow = ''; if (box._url) URL.revokeObjectURL(box._url); };
  const body = box.querySelector('.vbody');
  try {
    const blob = await docBlob(d); const url = URL.createObjectURL(blob); box._url = url; const m = d.mimeType || blob.type;
    if (m.startsWith('image')) body.innerHTML = `<img src="${url}" alt="">`;
    else if (m.includes('pdf')) body.innerHTML = `<iframe src="${url}" title="PDF"></iframe><a class="btn pri vopen" href="${url}" target="_blank">Otvoriť PDF na celú obrazovku</a>`;
    else if (m.startsWith('video')) body.innerHTML = `<video src="${url}" controls playsinline></video>`;
    else body.innerHTML = `<p class="center j" style="padding:20px">Tento typ súboru appka nevie zobraziť priamo.</p><a class="btn pri vopen" href="${url}" download="${esc(d.name)}">Otvoriť / stiahnuť</a>`;
    fillDocMarks();
  } catch (e) {
    body.innerHTML = `<p class="center j" style="padding:20px">${e.message === 'offline' ? 'Súbor nie je uložený v telefóne a ste offline. Pred cestou použite „Stiahnuť všetko do telefónu“.' : 'Súbor sa nepodarilo otvoriť.'}</p>`;
  }
}
function docPicker(r) {   // tlačidlo 📎 v itinerári
  const ds = itemDocs(r); if (!ds.length) return '';
  return `<div class="doclinks">${ds.map(d => `<span class="dlw"><button class="dl" data-open="${esc(d.id)}">📎 ${esc(d.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 28))}</button><button class="dlx" data-unitem="${esc(d.id)}" data-d="${esc(r.datum)}" data-p="${esc(r.popis || '')}" title="Odobrať z tohto bodu" aria-label="Odobrať z tohto bodu">✕</button></span>`).join('')}</div>`;
}
function unlinkItem(id, datum, popis) {   // odoberie priradenie len k tomuto bodu; súbor na disku ostáva
  const k = norm(popis), hit = x => x.fileId === id && x.datum === datum && norm(x.polozka) === k;
  (D().Dokumenty || []).filter(hit).forEach(l => l._row && queue({ m: 'clear', range: `Dokumenty!A${l._row}:E${l._row}` }));
  S.data.Dokumenty = (D().Dokumenty || []).filter(x => !hit(x));
  S.queue = (S.queue || []).filter(o => !(o.m === 'append' && o.sheet === 'Dokumenty' && o.values && o.values[0] && o.values[0][0] === id && o.values[0][2] === datum && norm(o.values[0][3]) === k));
  LS.set('queue', S.queue); LS.set('data', S.data);
}
function vDoklady() {
  const items = allItems();
  const opts = items.map(r => `<option value="${esc(r.datum + '|' + r.popis)}">${fmtD(r.datum)} · ${esc((r.popis || '').slice(0, 34))}</option>`).join('');
  const list = S.docs.map(d => {
    const links = docLinks(d.id);
    return `<div class="card doc"><div class="row"><h3>${docIcon(d.mimeType)} ${nb(d.name)}</h3><span class="tag" data-mark="${esc(d.id)}">—</span></div>
      <div class="muted">${fmtSize(d.size)}${d.modifiedTime ? ' · ' + fmtD(d.modifiedTime.slice(0, 10)) + ' ' + d.modifiedTime.slice(0, 4) : ''}</div>
      ${links.length ? `<div class="doclinks">${links.map(l => `<span class="chip on small">${fmtD(l.datum)} · ${esc((l.polozka || 'celý deň').slice(0, 26))}<button data-unlink="${l._row || ''}" title="Odobrať">✕</button></span>`).join('')}</div>` : '<div class="muted">Nepriradené k itineráru</div>'}
      <div class="docact"><button class="btn pri" data-open="${esc(d.id)}">👁 Zobraziť</button>
        <select data-link="${esc(d.id)}"><option value="">🔗 Priradiť k…</option>${opts}</select>
        <button class="btn" data-del="${esc(d.id)}" data-kind="doc" title="Vymazať">🗑</button></div></div>`;
  }).join('');
  return `<h2>Potvrdenia</h2>
    ${S.docErr ? `<div class="card j" style="margin-bottom:12px;border-color:var(--red)">${nb(S.docErr)}</div>` : ''}
    <div class="btns" style="grid-template-columns:1fr 1fr 1fr;margin-bottom:14px">
      <label class="btn pri">➕ Pridať<input type="file" id="docUp" accept="image/*,application/pdf,.doc,.docx" multiple hidden></label>
      <button class="btn" id="docAll">⬇️ Do telefónu</button><button class="btn" id="docAuto">🔗 Priradiť auto</button></div>
    <div class="grid two">${list || '<div class="empty">Zatiaľ žiadne potvrdenia</div>'}</div>
    <p class="muted j center" style="margin-top:12px">Súbory sú v&nbsp;priečinku na Disku, kde je aj tabuľka. Vymazaný súbor sa presunie do koša na Disku a&nbsp;30 dní sa dá obnoviť.</p>`;
}
async function fillDocMarks() { for (const el of document.querySelectorAll('[data-mark]')) { const ok = await docCached(el.dataset.mark); el.textContent = ok ? '✅ v telefóne' : '☁️ online'; } }
async function uploadDocs(files) {
  if (S.demo) return toast('V ukážke sa súbory nenahrávajú');
  if (!navigator.onLine) return toast('Pridávať sa dá iba s pripojením');
  if (!hasToken()) return login(false);
  const f = await folderId().catch(() => null); if (!f) return toast('Priečinok nie je dostupný');
  for (const file of files) {
    toast('Nahrávam ' + file.name + '…');
    const b = 'cesta' + Date.now(); const meta = { name: file.name, parents: [f] };
    const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`, file, `\r\n--${b}--`]);
    try {
      const d = await (await gapi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime,webViewLink', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body })).json();
      S.docs.push(d); LS.set('docs', S.docs);
      try { await (await caches.open(DOC_CACHE)).put(docKey(d.id), new Response(file, { headers: { 'Content-Type': d.mimeType || file.type } })); } catch (e) {}
    } catch (e) { toast('Nahratie zlyhalo: ' + file.name); }
  }
  render(); toast('Hotovo');
}
async function deleteDoc(id) {
  const d = S.docs.find(x => x.id === id); if (!d) return;
  if (!confirm(`Vymazať „${d.name}“?\n\nSúbor sa presunie do koša na Disku (30 dní sa dá obnoviť) a zmizne z appky u všetkých.`)) return;
  if (!S.demo) {
    if (!navigator.onLine) return toast('Mazať sa dá iba s pripojením');
    if (!hasToken()) return login(false);
    try { await gapi(`${DRIVE}/${id}?supportsAllDrives=true`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }); }
    catch (e) { return toast('Vymazanie zlyhalo – možno nemáte práva na tento súbor'); }
  }
  docLinks(id).forEach(l => l._row && queue({ m: 'clear', range: `Dokumenty!A${l._row}:E${l._row}` }));
  S.data.Dokumenty = (D().Dokumenty || []).filter(x => x.fileId !== id);
  S.docs = S.docs.filter(x => x.id !== id); LS.set('docs', S.docs);
  try { await (await caches.open(DOC_CACHE)).delete(docKey(id)); } catch (e) {}
  render(); toast('Presunuté do koša');
}
function linkDoc(id, datum, polozka) {
  const d = S.docs.find(x => x.id === id); if (!d) return;
  if ((D().Dokumenty || []).some(x => x.fileId === id && x.datum === datum && norm(x.polozka) === norm(polozka))) return;
  (S.data.Dokumenty = S.data.Dokumenty || []).push({ fileId: id, nazov: d.name, datum, polozka, pozn: '', _row: S.demo ? 5000 + S.data.Dokumenty.length : null });
  queue({ m: 'append', sheet: 'Dokumenty', values: [[id, d.name, datum, polozka, '']] });
}
function autoLink() {   // podľa kódov rezervácií a kódov leteckých spoločností v názve súboru
  const items = allItems(); let n = 0;
  const words = s => norm(s).split(/[^a-z0-9]+/).filter(Boolean);
  S.docs.forEach(d => {
    if (docLinks(d.id).length) return; const name = norm(d.name), w = new Set(words(d.name));
    const L = D().Lety || [], hit = new Set();
    L.forEach(f => { const code = norm(f.let).split(' ')[0]; if ((f.rez && name.includes(norm(f.rez))) || (code && w.has(code))) hit.add(norm(f.rez) || f.let); });
    // celá rezervácia: všetky lety s rovnakým kódom rezervácie
    L.filter(f => hit.has(norm(f.rez) || f.let)).forEach(f => items.filter(r => r.datum === f.datum && norm(r.popis) === norm(f.let)).forEach(r => { linkDoc(d.id, r.datum, r.popis); n++; }));
    (D().Doprava || []).forEach(p => {
      const refs = String(p.rez || '').split(/[\/,]/).map(x => norm(x).replace(/^.*\s/, '')).filter(x => x.length >= 5);
      if (refs.some(x => name.includes(x)) || (p.spol && w.has(words(p.spol)[0]))) items.filter(r => r.datum === p.datum && words(r.popis).includes(words(p.spol || p.typ)[0])).forEach(r => { linkDoc(d.id, r.datum, r.popis); n++; });
    });
  });
  render(); toast(n ? `Priradených ${n} potvrdení` : 'Nenašiel som zhodu – priraďte ručne');
}

/* ---------- zobrazenia ---------- */
function itemCard(r, extra = '') {
  const ic = ICON[norm(r.typ)] || ICON[r.typ] || '•';
  const route = r.kam ? `${nb(r.odkial)} → ${nb(r.kam)}` : nb(r.odkial);
  return `<div class="card item"><div class="ic">${ic}</div>
    <div><h3>${route}</h3><div class="j">${nb(r.popis)}</div>${r.pozn ? `<div class="muted j">${nb(r.pozn)}</div>` : ''}${docPicker(r)}${extra}</div>
    <div class="tm">${esc(r.cas || '')}${r._row && S.tab === 'itinerar' ? `<button class="mini edit" data-edit="${r._row}" title="Upraviť">✏️</button>` : ''}</div></div>`;
}

function vPrehlad() {
  const [a, b] = tripRange(); if (!a) return emptyState();
  const t = todayISO(); let hero;
  if (t < a) hero = `<div class="big">${diffDays(t, a)}</div><div>dní do odletu · ${fmtD(a, true)}</div>`;
  else if (t <= b) { const s = stayOn(t); hero = `<div class="big">Deň ${diffDays(a, t) + 1} / ${diffDays(a, b) + 1}</div><div>${s ? nb(s.miesto) : 'na ceste'}</div>`; }
  else hero = `<div class="big">Vitajte doma</div><div>cesta skončila ${fmtD(b)}</div>`;
  const nights = (D().Ubytovanie || []).reduce((n, u) => n + (Number(u.noci) || diffDays(u.od, u.do) || 0), 0);
  const next = allItems().filter(r => r.datum > t || (r.datum === t && (!r.cas || r.cas >= nowHM()))).slice(0, 3);
  const focus = t < a ? a : t;
  const s = stayOn(focus) || stayOn(a);
  const wp = s && placeKey(s.miesto) && PLACES[placeKey(s.miesto)] ? { name: s.miesto, key: placeKey(s.miesto), od: focus, do: addDays(focus, 7) } : null;
  return `<div class="card hero">${hero}
      <div class="stats"><div><b>${diffDays(a, b) + 1}</b><span>dní</span></div><div><b>${(D().Lety || []).length}</b><span>letov</span></div><div><b>${nights}</b><span>nocí</span></div></div></div>
    ${vDnes()}
    <div class="btns" style="grid-template-columns:1fr 1fr 1fr"><button class="btn pri" data-go="doklady">📄 Potvrdenia</button><button class="btn" data-go="meny">💱 Kalkulačka</button><button class="btn" data-go="vydavky">💳 Výdavok</button></div>
    <h2>Najbližšie</h2>
    ${next.length ? next.map(r => `<div class="muted" style="margin:4px 4px">${fmtD(r.datum, true)}</div>` + itemCard(r)).join('') : '<div class="empty">Žiadne ďalšie body programu</div>'}
    ${planBlock(t < a ? a : t)}
    ${s ? stayCard(s.stay, true) : ''}
    ${wp ? `<h2>Počasie · ${nb(wp.name)}</h2><div class="card" data-wx='${esc(JSON.stringify(wp))}'><p class="muted center">Načítavam…</p></div>` : ''}`;
}

function planBlock(d) {
  const P = planned(d); if (!P.length) return '';
  return `<div class="card planday"><div class="row"><h3>⭐ Plán výletov</h3><span class="muted">${P.length}</span></div>
    ${P.map((t, i) => `<div class="pl">${tipPhoto(t, 'th')}<div class="tipopen" data-tipi="${(D().Tipy || []).indexOf(t)}"><b>${i + 1}. ${nb(t.tip)}</b><div class="muted">${esc(t.miesto.replace(/\s*\(.*\)/, ''))}${t.cas ? ' · ⏱ ' + esc(t.cas) : ''}</div></div>
      <span class="plbtn">${t.adresa ? `<a class="mini" href="${mapsUrl(t.adresa)}" target="_blank">📍</a>` : ''}<button class="mini" data-mv="${t._row || ''}" data-d="-1">↑</button><button class="mini" data-mv="${t._row || ''}" data-d="1">↓</button></span></div>`).join('')}</div>`;
}
function vItinerar() {
  const it = allItems(); if (!it.length) return emptyState();
  const [a] = tripRange(); const t = todayISO(); const days = {};
  it.forEach(r => (days[r.datum] = days[r.datum] || []).push(r));
  (D().Tipy || []).forEach(t => { if (t.den && !days[t.den]) days[t.den] = []; });
  const [ra, rb] = tripRange(); if (ra) for (let d = ra; d <= rb; d = addDays(d, 1)) if (!days[d]) days[d] = [];   // každý deň cesty, aj bez programu
  const keys = Object.keys(days).sort(); const during = t >= keys[0] && t <= keys[keys.length - 1];
  return '<h2>Itinerár</h2><div class="btns" style="grid-template-columns:1fr;margin-bottom:12px"><button class="btn pri" data-addday="">➕ Pridať bod do itinerára</button></div>' + keys.map(d => `<div class="day ${d === t ? 'isToday' : during && d < t ? 'past' : ''}" ${d === t ? 'id="today"' : ''}>
    <div class="dayhead ${d === t ? 'today' : ''}"><span>Deň ${diffDays(a, d) + 1}${d === t ? ' <b class="dnesbadge">DNES</b>' : ''}</span><span>${fmtD(d, true)}${during && d < t ? ' · ✓' : ''}</span></div>
    ${days[d].map(r => itemCard(r)).join('')}${!days[d].length && !planned(d).length ? `<div class="muted freeday">${stayOn(d) ? '🏨 ' + nb(String(stayOn(d).miesto).replace(/\s*\(.*\)/, '')) + ' – voľný deň' : 'Voľný deň'}</div>` : ''}${planBlock(d)}<button class="addday" data-addday="${d}">➕ Pridať výlet alebo bod</button></div>`).join('') + (during ? '<button class="jumpToday" id="jumpToday">📍 Dnes</button>' : '');
}

function vPresuny() {
  const L = D().Lety || [], P = D().Doprava || [], C = D().Plavba || [];
  const lety = L.map(f => `<div class="card"><div class="row"><h3>✈️ ${esc(f.let)} · ${esc(f.spol)}</h3><span class="tag">${fmtD(f.datum, true)}</span></div>
    <div class="kv"><div><span>Odlet ${esc(f.odlet)}</span>${nb(f.z)}</div><div><span>Prílet ${esc(f.prilet)}</span>${nb(f.do)}</div>
    <div><span>Trieda</span>${esc(f.trieda)}</div><div><span>Batožina · rezervácia</span>${esc(f.batozina)} · ${esc(f.rez)}</div></div></div>`).join('');
  const dop = P.map(p => `<div class="card"><div class="row"><h3>${ICON[norm(p.typ)] || '•'} ${nb(p.spol || p.typ)}</h3><span class="tag">${fmtD(p.datum, true)}</span></div>
    <div class="kv"><div><span>Odchod ${esc(p.odchod)}</span>${nb(p.z)}</div><div><span>Príchod ${esc(p.prichod)}</span>${nb(p.do)}</div></div>
    ${p.rez ? `<div class="muted" style="margin-top:8px">Rezervácia: ${esc(p.rez)}</div>` : ''}${p.pozn ? `<p class="j" style="margin-top:6px">${nb(p.pozn)}</p>` : ''}
    ${p.z ? `<div class="btns"><a class="btn" href="${mapsUrl(p.z)}" target="_blank">📍 Odkiaľ</a><a class="btn" href="${mapsUrl(p.do || p.z)}" target="_blank">📍 Kam</a></div>` : ''}</div>`).join('');
  const lod = C.length ? `<h2>Plavba</h2><div class="card">${C.map(c => `<div style="padding:8px 0;border-bottom:1px solid var(--line)">
      <div class="row"><b>${ICON[norm(c.typ)] || '⚓'} ${nb(c.pristav)}</b><span class="tag">${fmtD(c.datum, true)}</span></div>
      ${c.casy ? `<div class="muted">${esc(c.casy)}</div>` : ''}
      <input data-plan="${c._row || ''}" value="${esc(c.plan)}" placeholder="Plán / výlet…" style="margin-top:6px" ${c._row ? '' : 'disabled'}></div>`).join('')}</div>` : '';
  return `<h2>Lety</h2><div class="grid two">${lety || '<div class="empty">Bez letov</div>'}</div><h2>Doprava</h2><div class="grid two">${dop}</div>${lod}`;
}

function stayCard(u, small) {
  const k = placeKey(u.miesto); const wp = k && PLACES[k] ? { name: u.miesto, key: k, od: u.od, do: u.do } : null;
  const noci = Number(u.noci) || diffDays(u.od, u.do);
  return `<div class="card ${stayOn(todayISO())?.stay === u ? 'hl' : ''}" style="margin-top:${small ? 14 : 0}px">
    <div class="row"><h3>🏨 ${nb(u.miesto)}</h3><span class="tag">${fmtD(u.od)} – ${fmtD(u.do)} · ${noci} ${noci === 1 ? 'noc' : noci < 5 ? 'noci' : 'nocí'}</span></div>
    <div style="font-weight:600;margin-top:6px">${nb(u.hotel)}</div>
    ${u.adresa ? `<div class="muted">${nb(u.adresa)}</div>` : ''}
    ${u.rez && u.rez !== '—' ? `<div class="muted">Rezervácia: ${esc(u.rez)}</div>` : ''}
    ${u.pozn ? `<p class="j" style="margin-top:6px">${nb(u.pozn)}</p>` : ''}
    <div class="btns"><a class="btn pri" href="${mapsUrl(u.adresa || u.hotel + ' ' + u.miesto)}" target="_blank">📍 Navigovať</a>
      ${u.tel ? `<a class="btn" href="${telUrl(u.tel)}">📞 Zavolať</a>` : '<span class="btn muted">📞 bez čísla</span>'}</div>
    ${!small && wp ? `<div data-wx='${esc(JSON.stringify(wp))}'></div>` : ''}</div>`;
}
function vUbytovanie() { const U = D().Ubytovanie || []; return '<h2>Ubytovanie</h2>' + (U.length ? `<div class="grid two">${U.map(u => stayCard(u)).join('')}</div>` : emptyState()); }

/* ================= Dnes: najbližší presun, UV, doklady ================= */
const COUNTRY = { bratislava: 'EU', schwechat: 'EU', 'viedeň': 'EU', 'vieden': 'EU', 'paríž': 'EU', 'pariz': 'EU', 'buenos aires': 'AR', montevideo: 'UY', 'punta del este': 'UY', 'sao paulo': 'BR', brasilia: 'BR', santos: 'BR', buzios: 'BR', salvador: 'BR', maceio: 'BR', 'rio de janeiro': 'BR' };
const countryOf = x => { const n = norm(x); const k = Object.keys(COUNTRY).find(c => n.includes(norm(c))); return k ? COUNTRY[k] : ''; };
const TRANSFER = new Set(['let', 'trajekt', 'auto', 'autobus', 'loď', 'lod', 'vlak', 'taxi']);
function itemTime(r) { const off = countryOf(r.odkial) === 'EU' ? '+01:00' : '-03:00'; return new Date(`${r.datum}T${(r.cas || '00:00').slice(0, 5)}:00${off}`); }
function fmtLeft(ms) {
  if (ms < 0) return 'práve teraz'; const m = Math.round(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mi = m % 60;
  return 'o ' + (d ? `${d} d ${h} h` : h ? `${h} h ${mi} min` : `${mi} min`);
}
function nextTransfer() {
  const now = Date.now();
  return allItems().filter(r => TRANSFER.has(norm(r.typ)) && r.cas && itemTime(r).getTime() > now - 30 * 60000).sort((a, b) => itemTime(a) - itemTime(b))[0];
}
function vDnes() {
  const r = nextTransfer(); if (!r) return '';
  const typ = norm(r.typ), intl = countryOf(r.odkial) && countryOf(r.kam) && countryOf(r.odkial) !== countryOf(r.kam);
  const lead = typ === 'let' ? (intl ? 180 : 120) : typ === 'trajekt' ? 120 : typ === 'auto' ? 15 : typ === 'autobus' ? 15 : typ === 'vlak' ? 15 : 0;
  const t = itemTime(r); const be = new Date(t.getTime() - lead * 60000);
  const hm = d => new Intl.DateTimeFormat('sk-SK', { timeZone: countryOf(r.odkial) === 'EU' ? 'Europe/Vienna' : TZ, hour: '2-digit', minute: '2-digit' }).format(d);
  const tip = typ === 'let' ? `Byť na letisku najneskôr o ${hm(be)} (${intl ? '3 h – medzinárodný let' : '2 h – vnútroštátny let'}).` : typ === 'trajekt' ? `Byť v prístave o ${hm(be)} (2 h pred odchodom).` : lead ? `Pripraviť sa o ${hm(be)}.` : '';
  return `<div class="card hl dnes"><div class="row"><h3>⏱ Najbližší presun</h3><span class="tag">${fmtD(r.datum, true)} · ${esc(r.cas)}</span></div>
    <div class="big2">${fmtLeft(t - Date.now())}</div>
    <div><b>${ICON[typ] || '•'} ${nb(r.odkial)}${r.kam ? ' → ' + nb(r.kam) : ''}</b> · ${nb(r.popis)}</div>
    ${tip ? `<p class="j" style="margin-top:6px">${nb(tip)}</p>` : ''}
    <div class="doclinks">${intl ? '<span class="chip on small">🛂 Pasy</span>' : ''}${typ === 'auto' ? '<span class="chip on small">🪪 Vodičský preukaz + kreditná karta</span>' : ''}</div>
    ${docPicker(r)}</div>`;
}
function uvInfo(u) {
  if (u == null) return '';
  const lvl = u >= 11 ? ['extrémne', 'Krém 50+, klobúk, tričko do vody, medzi 11:00 a 15:00 v tieni.'] : u >= 8 ? ['veľmi vysoké', 'Krém 50+, klobúk a okuliare, na poludnie do tieňa.'] : u >= 6 ? ['vysoké', 'Krém a pokrývka hlavy.'] : u >= 3 ? ['stredné', 'Krém pri dlhšom pobyte vonku.'] : ['nízke', ''];
  return `<div class="uv ${u >= 8 ? 'hi' : ''}"><b>☀️ UV ${Math.round(u)} – ${lvl[0]}</b>${lvl[1] ? `<span>${lvl[1]}</span>` : ''}</div>`;
}

/* ================= spoločné hárky: Balenie, Bingo ================= */
async function sheetList(name, keys, header, seed) {
  const cols = String.fromCharCode(64 + keys.length);
  const read = async () => ((await api('/values/' + encodeURIComponent(`${name}!A2:${cols}`))).values || [])
    .map((r, i) => Object.assign({ _row: i + 2 }, Object.fromEntries(keys.map((k, j) => [k, r[j] || ''])))).filter(o => o[keys[0]]);
  try { return await read(); } catch (e) {
    try {
      await api(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests: [{ addSheet: { properties: { title: name } } }] }) });
      await api('/values/' + encodeURIComponent(`${name}!A1:${cols}${1 + (seed || []).length}`) + '?valueInputOption=RAW', { method: 'PUT', body: JSON.stringify({ values: [header].concat(seed || []) }) });
      return await read();
    } catch (e2) { return []; }
  }
}
const PEOPLE = [['stefan', 'Štefan', '👨'], ['terez', 'Terez', '👩'], ['karin', 'Karin', '👧']];
const PACK_KEYS = ['vec', 'kat', 'zbalene', 'kto', 'stefan', 'terez', 'karin'];
const PACK_HDR = ['Vec', 'Kategória', 'Zbalené (áno/nie)', 'Majiteľ (prázdne = spoločný zoznam)', '', '', ''];
const PCOL = { stefan: 'E', terez: 'F', karin: 'G' };
const forWho = (x, p) => { const k = norm(x.kto || ''); if (!k || /vsetci|spolu/.test(k)) return true; const hit = PEOPLE.filter(q => k.includes(q[0].slice(0, 4))); return !hit.length || hit.some(q => q[0] === p); };
const packed = (x, p) => norm(x[p] || '') === 'ano';
const PACK_SEED = [
  ['Doklady', 'Doklady a peniaze'], ['Pasy', 'Doklady a peniaze'], ['Peniaze', 'Doklady a peniaze'], ['Drobné na prepitné', 'Doklady a peniaze'],
  ['Šľapky', 'Pláž a voda'], ['Plavky', 'Pláž a voda'], ['Plavecké okuliare', 'Pláž a voda'], ['Plutvy, šnorchel', 'Pláž a voda'], ['Topánky do vody', 'Pláž a voda'], ['Na pláž – hračky, stan, šport, deka', 'Pláž a voda'],
  ['Okuliare', 'Oblečenie a doplnky'], ['Športové okuliare', 'Oblečenie a doplnky'], ['Šiltovka', 'Oblečenie a doplnky'], ['Pršiplášte', 'Oblečenie a doplnky'], ['Traks', 'Oblečenie a doplnky'], ['Vejáre', 'Oblečenie a doplnky'],
  ['Nabíjačky', 'Elektronika'], ['Powerbanka', 'Elektronika'], ['Slúchadlá', 'Elektronika'], ['Rozdvojka, adaptér', 'Elektronika'], ['Repráčik', 'Elektronika'], ['Kodi', 'Elektronika'],
  ['Hygienické potreby', 'Hygiena a zdravie'], ['Vlhčené obrúsky', 'Hygiena a zdravie'], ['Lieky', 'Hygiena a zdravie'], ['Opaľovací krém', 'Hygiena a zdravie'], ['Holiaci strojček', 'Hygiena a zdravie'],
  ['Na spanie', 'Spánok a cesta'], ['Štuple do uší', 'Spánok a cesta'], ['Vankúš', 'Spánok a cesta'], ['Nafukovací vankúš na cestu', 'Spánok a cesta'],
  ['Kniha', 'Zábava'], ['Krížovky', 'Zábava'], ['Karty – sedma, žolík', 'Zábava'], ['Kolobežka', 'Zábava'], ['Ďalekohľad', 'Zábava'],
  ['Kávovar, šálky, lyžičky', 'Kuchynka'], ['Príbor', 'Kuchynka'], ['Švajčiarsky nožík', 'Kuchynka']
].map(([v, k]) => [v, k, '', '', '', '', '']);
const PACK_TIPS = [
  ['Adaptér do zásuvky typ I (Argentína, Uruguaj)', 'Elektronika'], ['Adaptér do zásuvky typ N (Brazília)', 'Elektronika'],
  ['Repelent proti komárom', 'Hygiena a zdravie'], ['Tabletky proti nevoľnosti (loď)', 'Hygiena a zdravie'], ['Krém po opaľovaní', 'Hygiena a zdravie'],
  ['Kópie pasov (papier aj v mobile)', 'Doklady a peniaze'], ['Kreditná karta na zálohu za auto', 'Doklady a peniaze'], ['Medzinárodný vodičský preukaz', 'Doklady a peniaze'], ['Doklad o cestovnom poistení', 'Doklady a peniaze'],
  ['Niečo biele na Biely večer na lodi', 'Oblečenie a doplnky'], ['Tričko do vody s UV ochranou', 'Pláž a voda'], ['Fľaša na vodu', 'Spánok a cesta'], ['Vodotesný obal na mobil', 'Pláž a voda']
];
const ownerOf = x => { const k = norm(x.kto || ''); const q = PEOPLE.find(q => k.includes(q[0].slice(0, 4))); return q ? q[0] : ''; };
const pname = id => (PEOPLE.find(q => q[0] === id) || [])[1] || '';
function packNew(vec, kat, me) {
  (S.data.Balenie = S.data.Balenie || []).push({ vec, kat, zbalene: 'nie', kto: pname(me), stefan: '', terez: '', karin: '', _row: S.demo ? 9000 + S.data.Balenie.length : null });
  return [vec, kat, 'nie', pname(me), '', '', ''];
}
function togglePack(r, val) {
  const it = (S.data.Balenie || []).find(x => x._row === r); if (!it) return;
  it.zbalene = val ? 'áno' : 'nie';
  queue({ m: 'update', range: `Balenie!C${r}`, values: [[it.zbalene]] }); render();
}
const packTarget = () => LS.get('packView', 'spol') === 'spol' ? '' : LS.get('packMe', '');
const packSeg = () => { const v = LS.get('packView', 'spol'); return `<div class="whotabs two">${[['spol', '👪 Spoločný zoznam'], ['moj', '🙋 Môj zoznam']].map(([id, n]) => `<button class="${v === id ? 'on' : ''}" data-packview="${id}">${n}</button>`).join('')}</div>`; };
function vBalenie() { return LS.get('packView', 'spol') === 'spol' ? vBalenieSpol() : vBalenieMoj(); }
function vBalenieSpol() {   // pôvodný spoločný zoznam
  const L = (D().Balenie || []).filter(x => !ownerOf(x)); const done = L.filter(x => norm(x.zbalene) === 'ano').length;
  const cats = [...new Set(L.map(x => x.kat || 'Ostatné'))];
  const have = new Set(L.map(x => norm(x.vec)));
  const tips = PACK_TIPS.filter(t => !have.has(norm(t[0])));
  return `<h2>Zoznam vecí</h2>${packSeg()}
    <div class="card"><div class="row"><b>Zbalené ${done} / ${L.length}</b><span class="muted">${L.length ? Math.round(done / L.length * 100) : 0} %</span></div>
      <div class="bar"><i style="width:${L.length ? done / L.length * 100 : 0}%"></i></div></div>
    <div class="card" style="margin-top:12px"><h3>➕ Pridať vec</h3><div class="form">
      <input id="pVec" class="full" placeholder="Čo pribaliť">
      <select id="pKat" class="full">${[...new Set(cats.concat(['Doklady a peniaze', 'Pláž a voda', 'Oblečenie a doplnky', 'Elektronika', 'Hygiena a zdravie', 'Spánok a cesta', 'Zábava', 'Kuchynka', 'Ostatné']))].map(c => `<option>${esc(c)}</option>`).join('')}</select>
      <button class="btn pri full" id="pAdd">Pridať</button></div></div>
    ${cats.map(c => `<div class="card" style="margin-top:12px"><h3>${esc(c)}</h3>${L.filter(x => (x.kat || 'Ostatné') === c).map(x => `
      <div class="packrow"><label class="check"><input type="checkbox" data-packp="${x._row || ''}" ${norm(x.zbalene) === 'ano' ? 'checked' : ''} ${x._row ? '' : 'disabled'}>
        <span class="${norm(x.zbalene) === 'ano' ? 'done' : ''}">${nb(x.vec)}</span></label>
        <button class="mini" data-unpack="${x._row || ''}" title="Vymazať" ${x._row ? '' : 'disabled'}>✕</button></div>`).join('')}</div>`).join('')}
    ${tips.length ? `<div class="card" style="margin-top:12px"><h3>💡 Návrhy na doplnenie</h3><p class="muted">Ťuknutím pridáte do zoznamu.</p><div class="doclinks">${tips.map(t => `<button class="chip small" data-addtip="${esc(t[0])}" data-kat="${esc(t[1])}">＋ ${esc(t[0])}</button>`).join('')}</div></div>` : ''}`;
}
function vBalenieMoj() {
  const me = LS.get('packMe', '');
  if (!PEOPLE.some(q => q[0] === me)) return `<h2>Zoznam vecí</h2>${packSeg()}<div class="card"><h3>Kto ste?</h3>
    <p class="muted j">Každý má vlastný zoznam, ktorý si sám dopĺňa, upravuje, maže a odklikáva. V appke ho vidí len on. Výber si telefón zapamätá.</p>
    <div class="whotabs three">${PEOPLE.map(([id, n, ic]) => `<button data-packme="${id}">${ic} ${n}</button>`).join('')}</div></div>`;
  const All = D().Balenie || [], L = All.filter(x => ownerOf(x) === me), [, myName, myIc] = PEOPLE.find(q => q[0] === me);
  const done = L.filter(x => norm(x.zbalene) === 'ano').length;
  const head = `<h2>Zoznam vecí</h2>${packSeg()}<div class="card"><div class="row"><b>${myIc} ${myName}</b><button class="mini txt" data-packme="">Zmeniť</button></div>`;
  if (!L.length && !S.packFresh) {
    const tpl = All.filter(x => !ownerOf(x)).length || PACK_SEED.length;
    return head + `<p class="muted j">Váš zoznam je zatiaľ prázdny. Môžete si skopírovať spoločný zoznam (${tpl} vecí) a upraviť si ho, alebo začať od nuly. Spoločný zoznam ostane bez zmeny.</p>
      <div class="btns"><button class="btn pri" id="pTpl">📋 Začať so základom</button><button class="btn" id="pEmpty">✏️ Začať od nuly</button></div></div>`;
  }
  const cats = [...new Set(L.map(x => x.kat || 'Ostatné'))], allCats = [...new Set(cats.concat(['Doklady a peniaze', 'Pláž a voda', 'Oblečenie a doplnky', 'Elektronika', 'Hygiena a zdravie', 'Spánok a cesta', 'Zábava', 'Kuchynka', 'Ostatné']))];
  const have = new Set(L.map(x => norm(x.vec))), tips = PACK_TIPS.filter(t => !have.has(norm(t[0])));
  const catSel = (id, v) => `<select id="${id}">${allCats.map(c => `<option ${c === v ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
  const row = x => S.packEdit === x._row && x._row ? `<div class="packrow edit"><div class="form" style="flex:1">
      <input id="peVec" class="full" value="${esc(x.vec)}">${catSel('peKat', x.kat || 'Ostatné')}
      <div class="btns" style="margin:0"><button class="btn pri" data-pesave="${x._row}">Uložiť</button><button class="btn" data-pecancel="1">Zrušiť</button></div></div></div>`
    : `<div class="packrow"><label class="check"><input type="checkbox" data-packp="${x._row || ''}" ${norm(x.zbalene) === 'ano' ? 'checked' : ''} ${x._row ? '' : 'disabled'}>
        <span class="${norm(x.zbalene) === 'ano' ? 'done' : ''}">${nb(x.vec)}</span></label>
        <button class="mini" data-pedit="${x._row || ''}" title="Upraviť" ${x._row ? '' : 'disabled'}>✏️</button>
        <button class="mini" data-unpack="${x._row || ''}" title="Vymazať" ${x._row ? '' : 'disabled'}>✕</button></div>`;
  return head + `<div class="row" style="margin-top:6px"><span>Zbalené ${done} / ${L.length}</span><span class="muted">${L.length ? Math.round(done / L.length * 100) : 0} %</span></div>
      <div class="bar"><i style="width:${L.length ? done / L.length * 100 : 0}%"></i></div></div>
    <div class="card" style="margin-top:12px"><h3>➕ Pridať vec</h3><div class="form">
      <input id="pVec" class="full" placeholder="Čo pribaliť">${catSel('pKat', 'Ostatné').replace('<select', '<select class="full"')}
      <button class="btn pri full" id="pAdd">Pridať</button></div></div>
    ${cats.map(c => `<div class="card" style="margin-top:12px"><h3>${esc(c)}</h3>${L.filter(x => (x.kat || 'Ostatné') === c).map(row).join('')}</div>`).join('')}
    ${tips.length ? `<div class="card" style="margin-top:12px"><h3>💡 Návrhy na doplnenie</h3><p class="muted">Ťuknutím pridáte do svojho zoznamu.</p><div class="doclinks">${tips.map(t => `<button class="chip small" data-addtip="${esc(t[0])}" data-kat="${esc(t[1])}">＋ ${esc(t[0])}</button>`).join('')}</div></div>` : ''}`;
}

/* ================= Bingo pre cestovateľku ================= */
const BINGO = [
  ['b1', '🦭', 'Uvidieť lachtana', 'zviera'], ['b2', '🐬', 'Zahliadnuť delfína alebo lietajúcu rybu', 'zviera'], ['b3', '🐒', 'Uvidieť opičku', 'zviera'], ['b4', '🦜', 'Uvidieť papagája', 'zviera'], ['b5', '🐢', 'Uvidieť morskú korytnačku', 'zviera'],
  ['b6', '🍮', 'Ochutnať dulce de leche', 'jedlo'], ['b7', '🫐', 'Zjesť açaí v miske', 'jedlo'], ['b8', '🧀', 'Ochutnať pão de queijo', 'jedlo'], ['b26', '🦆', 'Nájsť kačičku na lodi', 'zážitok'], ['b10', '🍫', 'Ochutnať brigadeiro', 'jedlo'],
  ['b11', '💃', 'Uvidieť tanečníkov tanga', 'zážitok'], ['b12', '🥁', 'Uvidieť capoeiru alebo bubeníkov', 'zážitok'], ['b13', '🙏', 'Odfotiť sa pri soche Krista', 'miesto'], ['b14', '🚠', 'Ísť lanovkou na Cukrovú homoľu', 'miesto'],
  ['b25', '🛝', 'Zviesť sa na tobogane', 'zážitok'],
  ['b15', '🎨', 'Nájsť slovenskú kachličku na schodoch Selarón', 'miesto'], ['b16', '✋', 'Odfotiť sa pri prstoch v piesku', 'miesto'], ['b17', '🎗️', 'Uviazať si stužku želaní v Salvadore', 'miesto'], ['b18', '🌅', 'Zatlieskať západu slnka', 'zážitok'],
  ['b19', '🤖', 'Nájsť robota Roba na lodi', 'zážitok'], ['b20', '🤿', 'Šnorchlovať a vidieť rybky', 'zážitok'], ['b21', '🗣️', 'Povedať „gracias“ aj „obrigada“', 'zážitok'], ['b22', '🌊', 'Okúpať sa v Atlantiku', 'zážitok'], ['b23', '🎆', 'Pozerať silvestrovský ohňostroj', 'zážitok'], ['b24', '💱', 'Zaplatiť sama v troch menách', 'zážitok']
];
const BADGES = [['zviera', '🦁', 'Prieskumníčka zvierat'], ['jedlo', '😋', 'Malá gurmánka'], ['miesto', '📸', 'Lovkyňa pamiatok'], ['zážitok', '✨', 'Dobrodruhá']];
function bingoDone() { return new Set((D().Bingo || []).map(x => x.id)); }
function bingoLines(done) {
  const g = BINGO.map(b => done.has(b[0])); let n = 0;
  for (let i = 0; i < 5; i++) { if ([0, 1, 2, 3, 4].every(j => g[i * 5 + j])) n++; if ([0, 1, 2, 3, 4].every(j => g[j * 5 + i])) n++; }
  if ([0, 6, 12, 18, 24].every(i => g[i])) n++; if ([4, 8, 12, 16, 20].every(i => g[i])) n++; return n;
}
function vBingo() {
  const done = bingoDone(); const cnt = BINGO.filter(b => done.has(b[0])).length; const lines = bingoLines(done);
  const pts = cnt * 10 + lines * 50;
  const badges = BADGES.map(([k, ic, n]) => { const all = BINGO.filter(b => b[3] === k); const ok = all.every(b => done.has(b[0])); return `<div class="badge ${ok ? 'on' : ''}"><span>${ic}</span>${n}<small>${all.filter(b => done.has(b[0])).length}/${all.length}</small></div>`; }).join('');
  return `<h2>Cestovateľské bingo</h2>
    <div class="card hero"><div class="big">${pts} bodov</div><div class="muted">${cnt} z ${BINGO.length} úloh · ${lines} ${lines === 1 ? 'bingo' : 'bingá'} (+50 b. za každý riadok, stĺpec či uhlopriečku)</div></div>
    <div class="bingo">${BINGO.map(b => `<button class="bcell ${done.has(b[0]) ? 'on' : ''} ${b[0] === 'FREE' ? 'free' : ''}" data-bingo="${b[0]}"><span>${b[1]}</span><small>${esc(b[2])}</small></button>`).join('')}</div>
    <h2>Odznaky</h2><div class="badges">${badges}</div>
    <p class="muted center j" style="margin-top:10px">Ťuknutím na políčko úlohu splníš alebo zrušíš. Body vidia všetci v&nbsp;appke.</p>`;
}

/* ================= Slovníček fráz ================= */
const FRAZY = [
  ['Základné', [
    ['Ahoj', 'Hola', 'ola', 'Olá', 'olá'], ['Dobré ráno', 'Buenos días', 'buenos días', 'Bom dia', 'bon džia'], ['Dobrý deň (popoludní)', 'Buenas tardes', 'buenas tardes', 'Boa tarde', 'boa tardži'],
    ['Dobrý večer / Dobrú noc', 'Buenas noches', 'buenas nočes', 'Boa noite', 'boa nojči'], ['Ďakujem', 'Gracias', 'grasias', 'Obrigada (žena) / Obrigado (muž)', 'obrigada / obrigadu'],
    ['Prosím (keď niečo chcem)', 'Por favor', 'por fabor', 'Por favor', 'pur favor'], ['Nie je za čo', 'De nada', 'de nada', 'De nada', 'dži nada'], ['Prepáčte', 'Disculpe', 'diskulpe', 'Desculpe', 'džiskulpi'],
    ['Áno / Nie', 'Sí / No', 'sí / no', 'Sim / Não', 'sin / naun'], ['Volám sa …', 'Me llamo …', 'me šamo … (v Argentíne)', 'Meu nome é …', 'meu nomi é …'], ['Mám 11 rokov', 'Tengo once años', 'tengo onse aňos', 'Tenho onze anos', 'teňu onzi anus']]],
  ['Jedlo a nákupy', [
    ['Koľko to stojí?', '¿Cuánto cuesta?', 'kuanto kuesta', 'Quanto custa?', 'kuantu kusta'], ['Zmrzlinu, prosím', 'Un helado, por favor', 'un elado, por fabor', 'Um sorvete, por favor', 'un sorveči, pur favor'],
    ['Účet, prosím', 'La cuenta, por favor', 'la kuenta, por fabor', 'A conta, por favor', 'a konta, pur favor'], ['Vodu bez bubliniek', 'Agua sin gas', 'agua sin gas', 'Água sem gás', 'agua sen gas'],
    ['Je to chutné!', '¡Está rico!', 'está riko', 'Está gostoso!', 'istá gostozu'], ['Môžem platiť kartou?', '¿Puedo pagar con tarjeta?', 'puedo pagar kon tarcheta', 'Posso pagar com cartão?', 'posu pagar kon kartaun']]],
  ['Orientácia a pomoc', [
    ['Kde je toaleta?', '¿Dónde está el baño?', 'donde está el baňo', 'Onde fica o banheiro?', 'ondži fika u baňejru'], ['Kde je pláž?', '¿Dónde está la playa?', 'donde está la plaša', 'Onde fica a praia?', 'ondži fika a praja'],
    ['Nerozumiem', 'No entiendo', 'no entiendo', 'Não entendo', 'naun entendu'], ['Hovoríte po anglicky?', '¿Habla inglés?', 'abla inglés', 'Fala inglês?', 'fala inglés'],
    ['Stratila som sa', 'Me perdí', 'me perdí', 'Estou perdida', 'istou perdžida'], ['Pomoc!', '¡Ayuda!', 'ajuda', 'Socorro!', 'sokohu'], ['Zavolajte lekára', 'Llame a un médico', 'šame a un mediko', 'Chame um médico', 'šami un mežiku']]]
];
function speak(text, lang) {
  if (!('speechSynthesis' in window)) return toast('Tento telefón nevie čítať nahlas');
  const u = new SpeechSynthesisUtterance(text.replace(/\(.*?\)/g, '').split('/')[0]); u.lang = lang; u.rate = 0.85;
  const v = speechSynthesis.getVoices().find(x => x.lang.replace('_', '-').toLowerCase().startsWith(lang.toLowerCase())); if (v) u.voice = v;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
function vFrazy() {
  const lang = S.frLang || 'es';
  return `<h2>Slovníček fráz</h2>
    <div class="chips" style="justify-content:center"><button class="chip ${lang === 'es' ? 'on' : ''}" data-fr="es">🇦🇷 🇺🇾 Španielsky</button><button class="chip ${lang === 'pt' ? 'on' : ''}" data-fr="pt">🇧🇷 Portugalsky</button></div>
    ${FRAZY.map(([cat, list]) => `<div class="card" style="margin-bottom:12px"><h3>${esc(cat)}</h3>${list.map(f => { const t = lang === 'es' ? f[1] : f[3], p = lang === 'es' ? f[2] : f[4];
      return `<div class="fraza"><div><div class="muted">${esc(f[0])}</div><b>${esc(t)}</b><div class="vysl">[${esc(p)}]</div></div><button class="mini say" data-say="${esc(t)}" data-lang="${lang === 'es' ? 'es-AR' : 'pt-BR'}" title="Prečítať nahlas">🔊</button></div>`; }).join('')}</div>`).join('')}
    <p class="muted center j">Hlas používa telefón. Bez internetu funguje, ak má telefón stiahnutý hlas pre španielčinu alebo portugalčinu (Nastavenia → Prevod textu na reč).</p>`;
}

/* ================= Núdzová karta ================= */
function vNudzove() {
  const ins = LS.get('poistenie', { nazov: '', tel: '', cislo: '' });
  const hotels = (D().Ubytovanie || []).filter(u => u.tel);
  const row = (t, n, sub) => `<div class="packrow"><div><b>${esc(t)}</b>${sub ? `<div class="muted">${nb(sub)}</div>` : ''}</div>${n ? `<a class="btn pri" href="${telUrl(n)}">📞 ${esc(n)}</a>` : ''}</div>`;
  return `<h2>🆘 Núdzová karta</h2>
    <div class="card"><h3>Tiesňové čísla</h3>
      ${row('🇦🇷 Argentína – polícia', '911', 'Záchranka 107, hasiči 100')}${row('🇦🇷 Argentína – záchranka', '107', '')}
      ${row('🇺🇾 Uruguaj – všetky zložky', '911', '')}
      ${row('🇧🇷 Brazília – polícia', '190', 'Záchranka 192, hasiči 193')}${row('🇧🇷 Brazília – záchranka', '192', '')}</div>
    <div class="card" style="margin-top:12px"><h3>Slovenské úrady</h3>
      ${row('Konzulárna pohotovosť MZVEZ SR (24/7)', '+421 2 5978 5978', 'Pomoc pri strate pasu, okradnutí či nehode. Hovory spoplatňuje operátor.')}
      ${row('Veľvyslanectvo SR v Buenos Aires', '+54 11 4801 3917', 'Av. Figueroa Alcorta 3240, Buenos Aires · emb.buenosaires@mzv.sk')}
      ${row('Veľvyslanectvo SR v Brazílii', '+55 61 3443 1263', 'SES, Av. das Nações, Qd. 805, Lote 21B, Brasília')}
      <p class="muted j" style="margin-top:8px">Ak slovenský úrad nie je nablízku, ako občan EÚ môžete požiadať o pomoc veľvyslanectvo ktorejkoľvek krajiny EÚ.</p></div>
    <div class="card" style="margin-top:12px"><h3>Cestovné poistenie</h3>
      ${ins.tel ? row(ins.nazov || 'Asistenčná služba poisťovne', ins.tel, ins.cislo ? 'Číslo poistky: ' + ins.cislo : '') : '<p class="muted">Zatiaľ nevyplnené.</p>'}
      <div class="form"><input id="insN" placeholder="Poisťovňa" value="${esc(ins.nazov)}"><input id="insT" placeholder="Asistenčná linka" inputmode="tel" value="${esc(ins.tel)}">
        <input id="insC" class="full" placeholder="Číslo poistky" value="${esc(ins.cislo)}"><button class="btn pri full" id="insSave">Uložiť do tohto telefónu</button></div>
      <p class="muted j" style="margin-top:6px">Údaje o&nbsp;poistení sa ukladajú iba v&nbsp;tomto zariadení, nie do tabuľky.</p></div>
    ${hotels.length ? `<div class="card" style="margin-top:12px"><h3>Ubytovanie</h3>${hotels.map(u => row(u.hotel, u.tel, u.miesto)).join('')}</div>` : ''}`;
}

/* ================= Informácie o krajinách ================= */
const KRAJINY = [
  ['🇦🇷', 'Argentína', [['Vstup', 'Občania SR bez víza na turistický pobyt do 90 dní, s platným pasom.'], ['Mena', 'Argentínske peso (ARS). Ceny sa rýchlo menia.'],
    ['Platby', 'Zahraničné karty Visa a Mastercard sa prepočítavajú výhodným kurzom pre turistov (MEP), karta je preto dobrá voľba. Drobné v hotovosti sa hodia na taxík, prepitné a malé obchody, niektoré podniky dávajú zľavu za hotovosť.'],
    ['Zásuvky', 'Typ I (šikmé ploché kolíky), menej často typ C (európska). 220 V – nabíjačky fungujú, treba adaptér typ I.'], ['Sprepitné', 'V reštaurácii zvyčajne okolo 10 %.'], ['Bezpečnosť', 'Pozor na mobily a tašky na verejnosti, v doprave a na terasách.']]],
  ['🇺🇾', 'Uruguaj', [['Vstup', 'Bez víza do 90 dní. Na hranici sa vypĺňa vstupný a výstupný formulár.'], ['Mena', 'Uruguajské peso (UYU), často sa prijímajú aj americké doláre.'],
    ['Platby', 'Karty sú bežne akceptované. V minulých sezónach dostávali turisti pri platbe zahraničnou kartou v reštauráciách späť časť DPH – overte, či to platí aj teraz.'],
    ['Zásuvky', 'Viac typov (C, F, I, L), 220–230 V. Najistejší je univerzálny adaptér.'], ['Sprepitné', 'Okolo 10 % v reštauráciách.'], ['Auto', 'Okrem slovenského vodičského preukazu sa odporúča aj medzinárodný.']]],
  ['🇧🇷', 'Brazília', [['Vstup', 'Občania SR bez víza na turistický pobyt do 90 dní, s platným pasom.'],
    ['Očkovanie', 'Očkovanie proti žltej zimnici nie je povinné, ale odporúča sa – oblasť Brasílie (Distrito Federal) patrí medzi oblasti s odporúčaním. Treba ho dostať aspoň 10 dní pred cestou. Poraďte sa v centre cestovnej medicíny.'],
    ['Mena', 'Brazílsky real (BRL). Karty sa akceptujú takmer všade, bežne aj bezkontaktne.'], ['Zásuvky', 'Typ N (a C). Napätie sa líši podľa mesta (127 V alebo 220 V) – nabíjačky mobilov to zvládnu, fén či kulmu skontrolujte.'],
    ['Sprepitné', 'V reštauráciách sa často pripočíta 10 % „serviço“ priamo na účet.'], ['Komáre', 'Používajte repelent – chránia pred horúčkou dengue.'], ['Bezpečnosť', 'Mobil nenechávajte na stole a na pláži, cennosti nechajte v hoteli.']]]
];
function vKrajiny() {
  return `<h2>Krajiny – užitočné info</h2>${KRAJINY.map(([f, n, rows]) => `<div class="card" style="margin-bottom:12px"><h3>${f} ${n}</h3>${rows.map(([k, v]) => `<div class="kinfo"><b>${esc(k)}</b><p class="j">${nb(v)}</p></div>`).join('')}</div>`).join('')}
    <p class="muted center j">Orientačné informácie k&nbsp;30. 11. 2026. Pred odletom si podmienky vstupu overte na mzv.sk.</p>`;
}

/* ================= Kvíz o Južnej Amerike (s fun factmi) ================= */
// [otázka, [možnosti], index správnej, fun fact]
const KVIZ = [
  ['Čo znamená v španielčine „lobo marino“, ako sa hovorí lachtanovi?', ['Morský vlk', 'Morská krava', 'Plávajúci pes', 'Vodný lev'], 0, 'Doslova „morský vlk“. V Punta del Este ich uvidíte v prístave, ako žobrú o ryby od rybárov – úplne bez hanby. 🦭'],
  ['Prečo sa Rio de Janeiro volá „Januárová rieka“?', ['Portugalci tam prišli v januári a záliv si pomýlili s riekou', 'V januári tam vždy prší', 'Rieka tam zamŕza v januári', 'Mesto založil muž menom Janeiro'], 0, 'Moreplavci tam dorazili v januári 1502 a obrovský záliv považovali za ústie rieky. Rieka tam žiadna nie je – a vy tam budete tiež v januári! 😄'],
  ['Koľkokrát vyhrala Brazília majstrovstvá sveta vo futbale?', ['5-krát', '3-krát', '7-krát', 'Nikdy'], 0, 'Päť titulov – najviac zo všetkých krajín. Preto má na drese päť hviezdičiek. ⚽'],
  ['Ktorá krajina vyhrala úplne prvé majstrovstvá sveta vo futbale v roku 1930?', ['Uruguaj', 'Brazília', 'Argentína', 'Taliansko'], 0, 'Malý Uruguaj ich usporiadal aj vyhral. A v roku 1950 porazil Brazíliu priamo na Maracanã pred takmer 200 000 divákmi – Brazílčania to volajú „Maracanazo“ a dodnes ich to bolí. 😅'],
  ['Akým jazykom hovoria v Brazílii?', ['Portugalsky', 'Španielsky', 'Brazílsky', 'Anglicky'], 0, 'Portugalsky – a v Brazílii žije asi 20-krát viac ľudí, ktorí hovoria po portugalsky, než v samotnom Portugalsku. 🇧🇷'],
  ['Ako vysoká je socha Krista v Riu (bez podstavca)?', ['30 metrov', '10 metrov', '80 metrov', '150 metrov'], 0, 'Asi 30 metrov plus 8-metrový podstavec. A blesk do nej udrie niekoľkokrát do roka – občas jej musia opravovať prsty! ⚡'],
  ['Ako dlho trvalo postaviť hlavné mesto Brasília?', ['Asi 4 roky', '50 rokov', '100 rokov', '1 rok'], 0, 'Celé mesto vyrástlo uprostred savany asi za 41 mesiacov a otvorili ho v roku 1960. Pri pohľade zhora vyzerá ako lietadlo alebo vták. ✈️'],
  ['Koľkých rokov sa dožil architekt Oscar Niemeyer, ktorý navrhol budovy v Brasílii?', ['104', '64', '82', '120'], 0, 'Dožil sa 104 rokov a pracoval skoro do konca. Miloval krivky – hovoril, že pravý uhol ho nudí. 📐'],
  ['Ktoré zviera je najväčší hlodavec na svete?', ['Kapybara', 'Bobor', 'Dikobraz', 'Svišť'], 0, 'Kapybara váži aj vyše 50 kg a je to najpokojnejšie zviera sveta – sedia na nej vtáky, opice aj mačky a jej je to úplne jedno. 😌'],
  ['Prečo sa v srsti lenivca môžu zelenať riasy?', ['Je taký pomalý a vlhký, že v ňom rastú', 'Farbí sa, aby sa skryl', 'Jedáva riasy', 'To je len vtip'], 0, 'Lenivce sú také pomalé, že v ich vlhkej srsti rastú riasy – a to im pomáha splynúť so stromami. Zo stromu zliezajú asi raz za týždeň… na záchod. 🦥'],
  ['Ako dlhý jazyk má mravčiar veľký?', ['Až okolo 60 cm', '5 cm', '2 metre', '15 cm'], 0, 'Až okolo 60 cm a za deň ním zje desaťtisíce mravcov a termitov. Zubov nemá ani jeden. 🐜'],
  ['Na čo slúži tukanovi obrovský zobák?', ['Aj na chladenie tela', 'Na kopanie dier', 'Na plávanie', 'Na boj s jaguármi'], 0, 'Zobák je prekvapivo ľahký a tukan ním vyžaruje teplo – funguje ako klimatizácia. 🦜'],
  ['Ako spia delfíny?', ['Polovicou mozgu – druhá polovica stráži', 'Vôbec nespia', 'Na dne mora', 'Len v zime'], 0, 'Jedna polovica mozgu spí a druhá dáva pozor a pripomína dýchanie. Predstav si spať jedným okom! 🐬'],
  ['Ako ďaleko vie preletieť lietajúca ryba?', ['Až okolo 200 metrov', '2 metre', '5 kilometrov', 'Lietajú len v rozprávkach'], 0, 'Vyskočí z vody a plachtí na veľkých prsných plutvách. Z paluby lode ich možno uvidíš v dňoch na mori! 🐟'],
  ['Kto v rodine nandu (juhoamerického pštrosa) sedí na vajciach?', ['Otec', 'Mama', 'Babka', 'Nikto, vajcia hreje slnko'], 0, 'Samec vysedáva vajcia aj od viacerých samíc a potom sa sám stará o mláďatá. Super otec! 🐣'],
  ['Čím sa líši lachtan od tuleňa?', ['Lachtan má malé ušnice a vie „chodiť“ po predných plutvách', 'Lachtan nevie plávať', 'Tuleň je väčší vždy', 'Ničím'], 0, 'Lachtany majú malé uši a na súši sa dokážu postaviť na predné plutvy a dokonca cválať. Tulene sa plazia ako húsenice. 🦭'],
  ['Z čoho je dulce de leche?', ['Z mlieka a cukru', 'Z banánov', 'Z kakaa a vajec', 'Z kukurice'], 0, 'Mlieko s cukrom sa varí hodiny, až z neho vznikne hustý karamel. Argentínčania ho dávajú do všetkého – do zmrzliny, na palacinky aj do sušienok alfajores. 🍮'],
  ['Čo je maté?', ['Bylinkový nápoj, ktorý sa pije cez kovovú slamku z tekvičky', 'Druh futbalovej lopty', 'Tanec', 'Pečivo'], 0, 'Pije sa spoločne z jednej nádobky, ktorá koluje dookola. Pozor: keď povieš „gracias“, znamená to, že už viac nechceš! 🧉'],
  ['V ktorej krajine je viac kráv ako ľudí?', ['V Uruguaji', 'Na Slovensku', 'V Brazílii', 'V Japonsku'], 0, 'Uruguaj má okolo 3,4 milióna obyvateľov a asi 12 miliónov kusov hovädzieho dobytka – zhruba tri kravy na človeka. 🐄'],
  ['Z čoho je brazílske pão de queijo?', ['Z maniokovej múky a syra', 'Z pšeničnej múky', 'Z ryže', 'Z kukurice a banánov'], 0, 'Maniokový škrob ho robí krásne gumovým a je bez lepku. Brazílčania ho jedia na raňajky aj k olovrantu. 🧀'],
  ['Čo je açaí?', ['Fialové bobule z palmy', 'Druh rýb', 'Tanec', 'Brazílsky syr'], 0, 'Bobule z amazonskej palmy sa mrazia a mixujú do misky s banánom a granolou. Pozor – farbia jazyk na fialovo! 🫐'],
  ['Prečo sa Brazílčania na Silvestra obliekajú do bielej?', ['Pre šťastie a pokoj v novom roku', 'Lebo je horúco', 'Je to zákon', 'Aby ich bolo vidno v tme'], 0, 'Biela prináša pokoj a šťastie. A kto je o polnoci pri mori, preskočí sedem vĺn a ku každej si niečo zaželá. 🌊'],
  ['Koľko ľudí oslavuje Silvester na pláži Copacabana?', ['Okolo 2 miliónov', '20 000', '200', '50 miliónov'], 0, 'Je to jedna z najväčších silvestrovských osláv na svete – ohňostroj sa púšťa aj z lodí na mori. 🎆'],
  ['Kde vzniklo tango?', ['V Buenos Aires a Montevideu', 'V Španielsku', 'V Paríži', 'V Brazílii'], 0, 'Tango vzniklo v prístavných štvrtiach pri rieke Río de la Plata a je zapísané na zozname UNESCO. Kedysi ho spolu tancovali aj muži, keď si nacvičovali kroky. 💃'],
  ['Ako široké je ústie rieky Río de la Plata, cez ktoré sa preplavíte trajektom?', ['Až okolo 220 km', '200 metrov', '2 km', '20 km'], 0, 'Je také široké, že z jedného brehu nevidno druhý – vyzerá ako more. Jeho voda je hnedá od bahna, ktoré nesú rieky. 🚢'],
  ['Koľko mostov vedie cez hlavný tok Amazonky?', ['Ani jeden', 'Viac ako 100', 'Presne 3', '12'], 0, 'Najväčšia rieka sveta nemá cez hlavný tok ani jeden most – ľudia sa prepravujú loďami. 🛶'],
  ['Ktoré pohorie je najdlhšie na súši na svete?', ['Andy', 'Himaláje', 'Alpy', 'Tatry'], 0, 'Andy merajú asi 7 000 km – ako keby siahali zo Slovenska až do Afriky a ešte kus ďalej. 🏔️'],
  ['Ako sa volá najvyššia hora Ameriky (v Argentíne)?', ['Aconcagua', 'Kilimandžáro', 'Mount Everest', 'Gerlach'], 0, 'Aconcagua má takmer 7 000 metrov – je skoro trikrát vyššia ako Gerlachovský štít. ⛰️'],
  ['Ako sa volá mesto v Argentíne, ktoré sa nazýva „koniec sveta“?', ['Ushuaia', 'Mendoza', 'Córdoba', 'Salta'], 0, 'Ushuaia leží úplne na juhu kontinentu a odtiaľ sa plaví do Antarktídy. Pošta tam dá do pasu pečiatku „Fin del mundo“. 🐧'],
  ['Koľko krajín susedí s Brazíliou?', ['10', '3', '6', '14'], 0, 'Brazília hraničí so všetkými krajinami Južnej Ameriky okrem Čile a Ekvádoru. Je to piata najväčšia krajina sveta. 🗺️'],
  ['Prečo budete mať na Vianoce leto?', ['Na južnej pologuli sú ročné obdobia opačne', 'Kvôli globálnemu otepleniu', 'Lebo sú bližšie k Mesiacu', 'Vianoce tam nie sú'], 0, 'Keď je u nás zima, na južnej pologuli je leto. Vianoce v plavkách a Silvester na pláži! 🎄🏖️'],
  ['Z koľkých krajín sú kachličky na schodoch Selarón v Riu?', ['Z vyše 60 krajín', 'Iba z Brazílie', 'Z 5 krajín', 'Zo 100 000 krajín'], 0, 'Čilský umelec Jorge Selarón na nich pracoval vyše 20 rokov a kachličky mu posielali ľudia z celého sveta. Skús nájsť slovenskú! 🎨'],
  ['Čo znamená argentínske slovo „che“?', ['Niečo ako „hej, kamoš“', 'Ďakujem', 'Dovidenia', 'Čokoláda'], 0, 'Argentínčania ho hovoria stále. Odtiaľ dostal prezývku aj slávny Che Guevara – lebo tak oslovoval každého. 👋'],
  ['Kedy sú Argentínčania zvyknutí večerať?', ['Okolo 21:00 – 22:00 aj neskôr', 'O 17:00', 'O 18:30', 'Večere vôbec nejedia'], 0, 'Reštaurácie sa zapĺňajú až okolo desiatej večer. Ak prídete o šiestej, budete tam možno úplne sami. 🍽️'],
  ['Koľko vodopádov tvorí slávne Iguazú na hranici Argentíny a Brazílie?', ['Okolo 275', '1', '12', '3 000'], 0, 'Okolo 275 vodopádov vedľa seba. Najväčší sa volá „Diablov chrtan“. 💦'],
  ['Ktorý vodopád je najvyšší na svete?', ['Salto Ángel vo Venezuele', 'Niagara', 'Iguazú', 'Viktóriine vodopády'], 0, 'Má takmer kilometer – vyše 900 metrov. Voda sa cestou dole často rozpráši na hmlu skôr, než dopadne. 🌫️'],
  ['Ktorá dvojica krajín má na vlajke slnko s tvárou?', ['Argentína a Uruguaj', 'Brazília a Čile', 'Peru a Bolívia', 'Kolumbia a Ekvádor'], 0, 'Volá sa „Sol de Mayo“ – Májové slnko. Pozri sa, aký má výraz – vyzerá trochu prekvapene. 🌞'],
  ['Koľko hviezd je na brazílskej vlajke?', ['27', '5', '50', '12'], 0, 'Každá hviezda patrí jednému štátu a hlavnému mestu. Sú rozmiestnené presne ako nočná obloha nad Riom 15. 11. 1889. ✨'],
];

/* ================= Hádaj vlajku ================= */
const FLAGS_SA = [['ar', 'Argentína', 'Slnko na vlajke sa volá „Sol de Mayo“ a má tvár.'], ['bo', 'Bolívia', 'Bolívia má dve hlavné mestá – Sucre a La Paz.'], ['br', 'Brazília', 'Na vlajke je 27 hviezd a nápis „Ordem e Progresso“ – Poriadok a pokrok.'],
  ['cl', 'Čile', 'Vlajka je veľmi podobná vlajke amerického štátu Texas.'], ['co', 'Kolumbia', 'Kolumbia, Ekvádor a Venezuela majú podobné farby – kedysi tvorili jednu krajinu.'], ['ec', 'Ekvádor', 'Na erbe je kondor a sopka Chimborazo.'],
  ['gy', 'Guyana', 'Vlajka sa volá „Zlatá šípka“.'], ['py', 'Paraguaj', 'Paraguajská vlajka má z každej strany iný erb – jedna z mála na svete!'], ['pe', 'Peru', 'Podľa legendy farby inšpirovali plameniaky.'],
  ['sr', 'Surinam', 'V Surinam sa hovorí po holandsky.'], ['uy', 'Uruguaj', 'Deväť pruhov a tiež Májové slnko s tvárou.'], ['ve', 'Venezuela', 'Vo Venezuele je najvyšší vodopád sveta, Salto Ángel.']];
const FLAGS_W = [['sk', 'Slovensko'], ['cz', 'Česko'], ['at', 'Rakúsko'], ['de', 'Nemecko'], ['fr', 'Francúzsko'], ['it', 'Taliansko'], ['es', 'Španielsko'], ['pt', 'Portugalsko'], ['gb', 'Spojené kráľovstvo'], ['ie', 'Írsko'],
  ['nl', 'Holandsko'], ['be', 'Belgicko'], ['ch', 'Švajčiarsko'], ['pl', 'Poľsko'], ['hu', 'Maďarsko'], ['hr', 'Chorvátsko'], ['si', 'Slovinsko'], ['gr', 'Grécko'], ['se', 'Švédsko'], ['no', 'Nórsko'],
  ['fi', 'Fínsko'], ['dk', 'Dánsko'], ['is', 'Island'], ['ua', 'Ukrajina'], ['tr', 'Turecko'], ['us', 'USA'], ['ca', 'Kanada'], ['mx', 'Mexiko'], ['cu', 'Kuba'], ['jm', 'Jamajka'],
  ['jp', 'Japonsko'], ['cn', 'Čína'], ['kr', 'Južná Kórea'], ['in', 'India'], ['th', 'Thajsko'], ['au', 'Austrália'], ['nz', 'Nový Zéland'], ['za', 'Južná Afrika'], ['eg', 'Egypt'], ['ma', 'Maroko']];
const flagUrl = c => `https://flagcdn.com/w320/${c}.png`;
const flagEmoji = c => c.toUpperCase().replace(/./g, ch => String.fromCodePoint(127397 + ch.charCodeAt(0)));
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* stav hier */
function newKviz() { S.kq = { list: shuffle(KVIZ.map((_, i) => i)).slice(0, 10), i: 0, ok: 0, ans: null, order: null }; }
function newVlajky(mode) {
  const pool = mode === 'svet' ? FLAGS_SA.concat(FLAGS_W) : FLAGS_SA;
  S.vq = { mode, list: shuffle(pool).slice(0, 10), i: 0, ok: 0, ans: null, streak: 0, opts: null };
}
function vKviz() {
  if (!S.kq) newKviz(); const q = S.kq; const best = LS.get('kvizBest', 0);
  if (q.i >= q.list.length) {
    if (q.ok > best) LS.set('kvizBest', q.ok);
    const msg = q.ok === 10 ? 'Dokonalé! Si expertka na Južnú Ameriku! 🏆' : q.ok >= 7 ? 'Super! Skoro všetko! 🌟' : q.ok >= 4 ? 'Dobré! Na ceste sa dozvieš ešte viac. 😎' : 'Nevadí – teraz už vieš kopu nových vecí! 💪';
    return `<h2>🧠 Kvíz</h2><div class="card hero"><div class="big">${q.ok} / 10</div><p>${msg}</p><p class="muted">Najlepšie skóre: ${Math.max(best, q.ok)} / 10</p>
      <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="kNew">Nové kolo (iné otázky)</button></div></div>`;
  }
  const [txt, opts, corr, fact] = KVIZ[q.list[q.i]];
  if (!q.order) q.order = shuffle(opts.map((_, i) => i));
  return `<h2>🧠 Kvíz o Južnej Amerike</h2>
    <div class="row muted" style="margin-bottom:6px"><span>Otázka ${q.i + 1} / 10</span><span>✅ ${q.ok} · rekord ${best}</span></div>
    <div class="bar"><i style="width:${q.i * 10}%"></i></div>
    <div class="card" style="margin-top:12px"><h3 class="qtext">${nb(txt)}</h3>
      <div class="answers">${q.order.map(i => { const cls = q.ans === null ? '' : i === corr ? 'right' : i === q.ans ? 'wrong' : 'dim';
        return `<button class="ans ${cls}" data-ans="${i}" ${q.ans !== null ? 'disabled' : ''}>${esc(opts[i])}</button>`; }).join('')}</div>
      ${q.ans !== null ? `<div class="fact ${q.ans === corr ? 'ok' : ''}"><b>${q.ans === corr ? ['Správne! 🎉', 'Presne tak! 🙌', 'Bingo! ✨'][q.i % 3] : 'Tesne vedľa! 🙈'}</b><p class="j">${nb(fact)}</p></div>
        <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="kNext">${q.i === 9 ? 'Výsledok' : 'Ďalšia otázka →'}</button></div>` : ''}</div>`;
}
function vVlajky() {
  if (!S.vq) return `<h2>🏁 Hádaj vlajku</h2><div class="card"><p class="j">Uhádneš, ktorej krajine patrí vlajka? Za správnu odpoveď bod, za sériu správnych odpovedí bonus!</p>
    <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" data-vmode="sa">🌎 Južná Amerika (12 krajín)</button><button class="btn" data-vmode="svet">🌍 Celý svet (52 krajín)</button></div>
    <p class="muted center" style="margin-top:8px">Rekord: Južná Amerika ${LS.get('vlBest.sa', 0)} · svet ${LS.get('vlBest.svet', 0)}</p></div>`;
  const q = S.vq; const key = 'vlBest.' + q.mode; const best = LS.get(key, 0);
  if (q.i >= q.list.length) {
    if (q.ok > best) LS.set(key, q.ok);
    return `<h2>🏁 Hádaj vlajku</h2><div class="card hero"><div class="big">${q.ok} bodov</div><p>${q.ok >= 12 ? 'Vlajková majsterka! 🏆' : q.ok >= 8 ? 'Výborne! 🌟' : 'Skús to ešte raz! 💪'}</p>
      <p class="muted">Rekord: ${Math.max(best, q.ok)}</p><div class="btns"><button class="btn pri" data-vmode="${q.mode}">Hrať znova</button><button class="btn" id="vBack">Iný režim</button></div></div>`;
  }
  const [code, name, fact] = q.list[q.i]; const pool = q.mode === 'svet' ? FLAGS_SA.concat(FLAGS_W) : FLAGS_SA;
  if (!q.opts) q.opts = shuffle([q.list[q.i]].concat(shuffle(pool.filter(x => x[0] !== code)).slice(0, 3)));
  return `<h2>🏁 Hádaj vlajku</h2>
    <div class="row muted" style="margin-bottom:6px"><span>${q.i + 1} / 10</span><span>⭐ ${q.ok}${q.streak >= 3 ? ` · 🔥 séria ${q.streak}` : ''}</span></div>
    <div class="card"><div class="flagbox"><img src="${flagUrl(code)}" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'femoji',textContent:'${flagEmoji(code)}'}))"></div>
      <div class="answers">${q.opts.map(o => { const cls = q.ans === null ? '' : o[0] === code ? 'right' : o[0] === q.ans ? 'wrong' : 'dim';
        return `<button class="ans ${cls}" data-flag="${o[0]}" ${q.ans !== null ? 'disabled' : ''}>${esc(o[1])}</button>`; }).join('')}</div>
      ${q.ans !== null ? `<div class="fact ${q.ans === code ? 'ok' : ''}"><b>${q.ans === code ? (q.streak >= 3 ? `Správne! 🔥 Séria ${q.streak} – bonus +1` : 'Správne! 🎉') : `Toto je ${esc(name)} 🙈`}</b>${fact ? `<p class="j">${nb(fact)}</p>` : ''}</div>
        <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="vNext">${q.i === 9 ? 'Výsledok' : 'Ďalšia vlajka →'}</button></div>` : ''}</div>`;
}


/* ================= pridanie / úprava bodu itinerára ================= */
const ITYPES = [['výlet', '⭐ Výlet / program'], ['autobus', '🚌 Autobus'], ['vlak', '🚆 Vlak'], ['taxi', '🚕 Taxi / transfer'], ['let', '✈️ Let'], ['trajekt', '⛴️ Trajekt'], ['auto', '🚗 Auto'], ['loď', '🚢 Loď'], ['jedlo', '🍽️ Jedlo / reštaurácia'], ['pobyt', '🏨 Ubytovanie'], ['iné', '📌 Iné']];
function placesOn(d) {
  const set = new Set();
  (D().Ubytovanie || []).forEach(u => { if (u.od <= d && d <= u.do) set.add(u.miesto); });
  (D().Plavba || []).forEach(p => { if (p.datum === d) set.add(p.pristav); });
  (D().Itinerar || []).forEach(r => { if (r.datum === d) { if (r.odkial) set.add(r.odkial); if (r.kam) set.add(r.kam); } });
  return [...set];
}
function openItem(datum, row) {
  const r = row ? (D().Itinerar || []).find(x => x._row === row) : null;
  const d = r ? r.datum : datum || todayISO();
  const keys = placesOn(d).map(p => placeKey(p) || norm(p));
  const tips = d ? (D().Tipy || []).filter(t => !t.den && keys.includes(placeKey(t.miesto) || norm(t.miesto))).slice(0, 30) : [];
  const box = document.createElement('div'); box.className = 'viewer';
  box.innerHTML = `<div class="vhead"><b>${r ? 'Upraviť bod' : 'Pridať do itinerára'}</b><button class="mini" id="vClose">✕</button></div>
    <div class="vbody" style="align-items:stretch;max-width:640px;margin:0 auto;width:100%">
      <div class="card"><div class="form">
        <label class="muted">Dátum</label><label class="muted">Čas (nepovinné)</label>
        <input id="iD" type="date" value="${esc(d)}"><input id="iC" type="time" value="${esc(r ? String(r.cas).slice(0, 5) : '')}">
        <label class="muted full">Typ</label>
        <select id="iT" class="full">${ITYPES.map(([v, l]) => `<option value="${v}" ${r && norm(r.typ) === norm(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input id="iO" class="full" placeholder="Miesto / odkiaľ (napr. Bratislava – AS Nivy)" value="${esc(r ? r.odkial : '')}">
        <input id="iK" class="full" placeholder="Kam (nepovinné, pri presune)" value="${esc(r ? r.kam : '')}">
        <input id="iP" class="full" placeholder="Názov (napr. FlixBus 901, Výlet do Tigre)" value="${esc(r ? r.popis : '')}">
        <textarea id="iN" class="full" rows="3" placeholder="Poznámka (adresa, rezervácia, čo nezabudnúť…)">${esc(r ? r.pozn : '')}</textarea>
        <button class="btn pri full" id="iSave">${r ? 'Uložiť zmeny' : 'Pridať do itinerára'}</button>
        ${r ? '<button class="btn full" id="iDel">🗑 Vymazať tento bod</button>' : ''}</div></div>
      ${!r && tips.length ? `<div class="card"><h3>⭐ Alebo vyberte z tipov pre ${fmtD(d, true)}</h3><p class="muted">Ťuknutím pridáte tip do plánu dňa.</p>
        ${tips.map(t => `<div class="packrow"><div><b>${nb(t.tip)}</b><div class="muted">${esc(String(t.miesto).replace(/\s*\(.*\)/, ''))}${t.cas ? ' · ⏱ ' + esc(t.cas) : ''}${t.deti ? ' · ' + stars(t.deti) : ''}</div></div>
          <button class="btn" data-tipadd="${(D().Tipy || []).indexOf(t)}" ${t._row ? '' : 'disabled'}>＋</button></div>`).join('')}</div>` : ''}
    </div>`;
  document.body.appendChild(box); document.body.style.overflow = 'hidden';
  const close = () => { box.remove(); document.body.style.overflow = ''; render(); };
  box.querySelector('#vClose').onclick = close;
  box.addEventListener('click', e => {
    const ta = e.target.closest('[data-tipadd]');
    if (ta) { const t = D().Tipy[Number(ta.dataset.tipadd)]; const dd = box.querySelector('#iD').value || d; setPlan(t, dd, planned(dd).length + 1); toast('Pridané do plánu · ' + fmtD(dd, true)); ta.closest('.packrow').remove(); return; }
    if (e.target.id === 'iSave') {
      const v = { datum: box.querySelector('#iD').value, cas: box.querySelector('#iC').value, typ: box.querySelector('#iT').value, odkial: box.querySelector('#iO').value.trim(), kam: box.querySelector('#iK').value.trim(), popis: box.querySelector('#iP').value.trim(), pozn: box.querySelector('#iN').value.trim() };
      if (!v.datum || !(v.popis || v.odkial)) return toast('Vyplňte dátum a názov alebo miesto');
      const vals = [[v.datum, v.cas, v.typ, v.odkial, v.kam, v.popis, v.pozn]];
      if (r) { Object.assign(r, v); queue({ m: 'update', range: `Itinerar!A${r._row}:G${r._row}`, values: vals }); toast('Uložené'); }
      else { (S.data.Itinerar = S.data.Itinerar || []).push(Object.assign({ _row: S.demo ? 7000 + S.data.Itinerar.length : null }, v)); queue({ m: 'append', sheet: 'Itinerar', values: vals }); toast('Pridané do itinerára'); }
      close(); return;
    }
    if (e.target.id === 'iDel' && r) {
      if (!confirm(`Vymazať „${r.popis || r.odkial}“ (${fmtD(r.datum)}) z itinerára?`)) return;
      S.data.Itinerar = D().Itinerar.filter(x => x !== r); queue({ m: 'clear', range: `Itinerar!A${r._row}:G${r._row}` }); toast('Vymazané'); close();
    }
  });
}

/* --- Viac --- */
function vViac() {
  const subs = { kviz: vKviz, vlajky: vVlajky, balenie: vBalenie, bingo: vBingo, frazy: vFrazy, nudzove: vNudzove, krajiny: vKrajiny, doklady: vDoklady, pocasie: vPocasie, tipy: vTipy, vydavky: vVydavky, kontakty: vKontakty, meny: vMeny, nastavenia: vNastavenia };
  if (S.sub && subs[S.sub]) return `<button class="btn" data-sub="" style="margin-top:8px">← Späť</button>` + subs[S.sub]();
  return `<h2>Viac</h2><div class="menu m3">
    <button data-sub="doklady"><span>📄</span>Potvrdenia</button><button data-sub="tipy"><span>⭐</span>Tipy a výlety</button><button data-sub="balenie"><span>🧳</span>Zoznam vecí</button>
    <button data-sub="bingo"><span>🎯</span>Bingo</button><button data-sub="kviz"><span>🧠</span>Kvíz</button><button data-sub="vlajky"><span>🏁</span>Vlajky</button>
    <button data-sub="frazy"><span>🗣️</span>Frázy</button><button data-sub="pocasie"><span>🌤️</span>Počasie</button>
    <button data-sub="vydavky"><span>💳</span>Výdavky</button><button data-sub="meny"><span>💱</span>Kalkulačka</button><button data-sub="krajiny"><span>🌎</span>Krajiny</button>
    <button data-sub="nudzove"><span>🆘</span>Núdzové</button><button data-sub="kontakty"><span>📞</span>Kontakty</button><button data-sub="nastavenia"><span>⚙️</span>Nastavenia</button></div>
    <div class="card j" style="margin-top:16px"><b>Praktické:</b> Argentína, Uruguaj aj Brazília majú čas UTC−3, teda o&nbsp;4&nbsp;hodiny menej ako Slovensko. Tiesňové čísla: Argentína 911 (polícia) a&nbsp;107 (záchranka), Uruguaj 911, Brazília 190 (polícia) a&nbsp;192 (záchranka).</div>`;
}
function vPocasie() {
  const ps = weatherPlaces();
  return '<h2>Počasie</h2>' + (ps.length ? ps.map(p => `<div class="card" style="margin-bottom:12px"><div class="row"><h3>${nb(p.name)}</h3><span class="tag">${fmtD(p.od)}${diffDays(p.od, p.do) > 1 ? ' – ' + fmtD(addDays(p.do, -1)) : ''}</span></div>
    <div data-wx='${esc(JSON.stringify(p))}'><p class="muted center">Načítavam…</p></div></div>`).join('') : emptyState()) +
    '<p class="muted center">Zdroj: Open-Meteo · predpoveď max. 16 dní dopredu</p>';
}
/* --- Tipy a výlety: fotky, plán po dňoch --- */
const TIP_HDR = ['Miesto','Tip','Kategória','Hotovo (áno/nie)','Popis','Pre deti (1-3)','Čas','Cena','Adresa','Foto (Wikipédia)','Deň v pláne','Poradie'];
function tipPlaces() {
  const seen = new Map();
  (D().Tipy || []).forEach(t => { const k = placeKey(t.miesto) || norm(t.miesto); if (!seen.has(k)) seen.set(k, t.miesto); });
  return [...seen.values()];
}
function daysFor(miesto) {
  const k = placeKey(miesto) || norm(miesto); const days = new Set(); const same = x => (placeKey(x) || norm(x)) === k;
  (D().Ubytovanie || []).forEach(u => { if (same(u.miesto) && u.od && u.do) for (let d = u.od; d <= u.do; d = addDays(d, 1)) days.add(d); });
  (D().Plavba || []).forEach(p => { if (same(p.pristav)) days.add(p.datum); });
  (D().Itinerar || []).forEach(r => { if (same(r.odkial) || same(r.kam)) days.add(r.datum); });
  return [...days].filter(Boolean).sort();
}
const stars = n => '⭐'.repeat(Math.max(0, Math.min(3, Number(n) || 0)));
const planned = d => (D().Tipy || []).filter(t => t.den === d).sort((a, b) => (Number(a.poradie) || 0) - (Number(b.poradie) || 0));
function tipPhoto(t, cls = 'ph') { return t.foto ? `<div class="${cls}" data-wiki="${esc(t.foto)}"><span>${ICON_KAT[norm(t.kat)] || '📍'}</span></div>` : `<div class="${cls}"><span>${ICON_KAT[norm(t.kat)] || '📍'}</span></div>`; }
const ICON_KAT = { 'pamiatka':'🏛️','štvrť':'🏘️','stvrt':'🏘️','prechádzka':'🚶','prechadzka':'🚶','múzeum':'🖼️','muzeum':'🖼️','príroda':'🌿','priroda':'🌿','zvieratá':'🦁','zvierata':'🦁','výlet':'🚆','vylet':'🚆','jedlo':'🍦','zážitok':'✨','zazitok':'✨','pláž':'🏖️','plaz':'🏖️','voda':'🛶','výhľad':'🌅','vyhlad':'🌅','nákupy':'🛍️','nakupy':'🛍️','podujatie':'🎆','loď':'🚢','lod':'🚢' };

function tipCard(t) {
  const days = daysFor(t.miesto); const done = norm(t.hotovo) === 'ano'; const r = t._row || '';
  const plan = t.den
    ? `<div class="planbar"><span>📅 ${fmtD(t.den, true)} · č. ${Number(t.poradie) || 1}</span>
        <span><button class="mini" data-mv="${r}" data-d="-1" ${r ? '' : 'disabled'}>↑</button><button class="mini" data-mv="${r}" data-d="1" ${r ? '' : 'disabled'}>↓</button><button class="mini" data-unplan="${r}" ${r ? '' : 'disabled'}>✕</button></span></div>`
    : `<select class="dayPick" data-plan-tip="${r}" ${r ? '' : 'disabled'}><option value="">📅 Pridať do dňa…</option>${days.map(d => `<option value="${d}">${fmtD(d, true)}</option>`).join('')}</select>`;
  const ti = (D().Tipy || []).indexOf(t);
  return `<div class="card tip ${done ? 'isdone' : ''}"><div class="tipopen" data-tipi="${ti}">${tipPhoto(t)}</div>
    <div class="tipbody"><div class="row"><h3 class="tipopen" data-tipi="${ti}">${nb(t.tip)} <span class="more">›</span></h3><label class="check"><input type="checkbox" data-tip="${r}" ${done ? 'checked' : ''} ${r ? '' : 'disabled'} title="Hotovo"></label></div>
    <div class="tags"><span class="tag">${esc(t.kat || 'tip')}</span>${t.deti ? `<span class="tag kid">${stars(t.deti)} pre deti</span>` : ''}${t.cas ? `<span class="tag">⏱ ${esc(t.cas)}</span>` : ''}${t.cena ? `<span class="tag">💶 ${esc(t.cena)}</span>` : ''}</div>
    ${t.popis ? `<p class="j">${nb(t.popis)}</p>` : ''}
    <div class="tipact">${plan}${t.adresa ? `<a class="btn" href="${mapsUrl(t.adresa)}" target="_blank">📍 Mapa</a>` : ''}</div>
    ${t.foto ? `<a class="credit" href="https://${esc(t.foto.split(':')[0])}.wikipedia.org/wiki/${encodeURIComponent(t.foto.split(':').slice(1).join(':'))}" target="_blank">Foto: Wikipédia</a>` : ''}</div></div>`;
}

function vTipy() {
  const T = D().Tipy || []; const places = tipPlaces(); const f = S.tipFilter || 'vsetko';
  const real = T.filter(t => !/^príklad/i.test(t.tip || ''));
  const list = T.filter(t => f === 'vsetko' ? true : f === 'deti' ? Number(t.deti) >= 3 : f === 'plan' ? !!t.den : (placeKey(t.miesto) || norm(t.miesto)) === f);
  if (!S.seedRows && !S.seedLoading) { S.seedLoading = true; fetch('tipy.json').then(r => r.json()).then(r => { S.seedRows = r; render(); }).catch(() => {}); }
  const have = new Set(T.map(t => norm(t.tip)));
  const fresh = (S.seedRows || []).filter(r => !have.has(norm(r[1]))).length;
  const imp = real.length < 10 ? `<div class="card hl" style="margin-bottom:14px"><h3>✨ Odporúčané tipy na výlety</h3>
      <p class="j">Pripravil som ${S.seedRows ? S.seedRows.length : 'vyše 100'} tipov pre všetky miesta cesty vrátane dní na lodi – vybrané tak, aby bavili aj 11-ročné dievča. Po načítaní sa uložia do tabuľky a&nbsp;uvidia ich všetci.</p>
      <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="tSeed">Načítať odporúčané tipy</button></div></div>`
    : fresh ? `<div class="card hl" style="margin-bottom:14px"><h3>✨ Pribudlo ${fresh} nových tipov</h3>
      <p class="j">Vaše doterajšie tipy, plán aj odškrtnuté zostanú nezmenené – nové sa iba pridajú.</p>
      <div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="tSeed">Pridať nové tipy</button></div></div>` : '';
  return `<h2>Tipy a výlety</h2>${imp}
    <div class="chips"><button class="chip ${f === 'vsetko' ? 'on' : ''}" data-tf="vsetko">Všetko</button><button class="chip ${f === 'deti' ? 'on' : ''}" data-tf="deti">⭐⭐⭐ Pre deti</button><button class="chip ${f === 'plan' ? 'on' : ''}" data-tf="plan">📅 V pláne</button>
      ${places.map(p => { const k = placeKey(p) || norm(p); return `<button class="chip ${f === k ? 'on' : ''}" data-tf="${esc(k)}">${esc(p.replace(/\s*\(.*\)/, ''))}</button>`; }).join('')}</div>
    <div class="grid two">${list.map(tipCard).join('') || '<div class="empty">Žiadne tipy v tomto výbere</div>'}</div>
    <div class="card" style="margin-top:14px"><h3>Pridať vlastný tip</h3><div class="form">
      <select id="tMiesto">${[...new Set(places.concat((D().Ubytovanie || []).map(u => u.miesto)))].map(p => `<option>${esc(p)}</option>`).join('')}</select>
      <input id="tKat" placeholder="Kategória (pláž, jedlo…)">
      <input id="tTip" class="full" placeholder="Názov tipu"><input id="tPopis" class="full" placeholder="Popis (nepovinné)">
      <button class="btn pri full" id="tAdd">Pridať</button></div></div>
    <div class="card" style="margin-top:14px"><h3>Fotky a popisy offline</h3><p class="muted j">Pred cestou stiahnite fotky a popisy z Wikipédie do telefónu, aby sa zobrazovali aj bez signálu (napríklad na lodi).</p>
      <div class="btns" style="grid-template-columns:1fr"><button class="btn" id="tPhotos">⬇️ Stiahnuť fotky a popisy do telefónu</button></div></div>`;
}

/* fotky z Wikipédie (posiela sa iba názov článku / miesta)
   Hromadne: 1 požiadavka na ~40 článkov (Wikipédia neblokuje), chýbajúce sa dohľadajú vyhľadávaním po jednom. */
const WIKI_API = l => `https://${l}.wikipedia.org/w/api.php?format=json&origin=*&formatversion=2`;
function thumbOf(w) { const c = LS.get('img4.' + w, null); return c ? c.u : null; }
function thumbFresh(w) { const c = LS.get('img4.' + w, null); return c && (c.u || Date.now() - c.t < 864e5); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function wikiSearch(lang, q) {
  const j = await (await fetch(`${WIKI_API(lang)}&action=query&generator=search&gsrlimit=1&gsrsearch=${encodeURIComponent(q)}&prop=pageimages&piprop=thumbnail&pithumbsize=640`)).json();
  const p = j.query && j.query.pages && j.query.pages[0]; return (p && p.thumbnail && p.thumbnail.source) || '';
}
async function loadThumbs(items) {          // items: [{w, q}]
  if (!navigator.onLine) return;
  const todo = items.filter((x, i, a) => x.w && !thumbFresh(x.w) && a.findIndex(y => y.w === x.w) === i);
  if (!todo.length) return;
  const byLang = {}; todo.forEach(x => (byLang[x.w.split(':')[0]] = byLang[x.w.split(':')[0]] || []).push(x));
  const found = {};
  for (const [lang, xs] of Object.entries(byLang)) {
    for (let i = 0; i < xs.length; i += 40) {
      const part = xs.slice(i, i + 40); const titles = part.map(x => x.w.split(':').slice(1).join(':').replace(/_/g, ' '));
      try {
        const j = await (await fetch(`${WIKI_API(lang)}&action=query&redirects=1&prop=pageimages&piprop=thumbnail&pithumbsize=640&titles=${encodeURIComponent(titles.join('|'))}`)).json();
        const map = {}; (j.query.normalized || []).concat(j.query.redirects || []).forEach(n => { map[n.from] = n.to; });
        const thumbs = {}; (j.query.pages || []).forEach(p => { if (p.thumbnail) thumbs[p.title] = p.thumbnail.source; });
        part.forEach((x, k) => { let t = titles[k]; for (let n = 0; n < 3 && map[t]; n++) t = map[t]; if (thumbs[t]) found[x.w] = thumbs[t]; });
      } catch (e) {}
    }
  }
  for (const x of todo) {
    let u = found[x.w] || '', ok = true;
    if (!u) {   // náhradné hľadanie podľa miestneho názvu / adresy a názvu článku, vo viacerých jazykoch
      const lang = x.w.split(':')[0]; const langs = [...new Set([lang, x.loc, 'en'].filter(Boolean))];
      const qs = [...new Set(x.qs.filter(Boolean))];
      search: for (const q of qs) for (const l of langs) {
        try { u = await wikiSearch(l, q); } catch (e) { ok = false; break search; }
        await sleep(100); if (u) break search;
      }
    }
    if (ok) LS.set('img4.' + x.w, { u, t: Date.now() });
  }
}
const LOC_LANG = { 'buenos aires': 'es', montevideo: 'es', 'punta del este': 'es', brasilia: 'pt', buzios: 'pt', salvador: 'pt', maceio: 'pt', 'rio de janeiro': 'pt' };
function tipThumbItems() {
  return (D().Tipy || []).filter(t => t.foto).map(t => {
    const place = String(t.miesto).replace(/\s*\(.*\)/, ''); const title = t.foto.split(':').slice(1).join(':').replace(/_/g, ' ').replace(/\s*\(.*\)/, '');
    return { w: t.foto, loc: LOC_LANG[placeKey(t.miesto)], qs: [t.adresa, `${title} ${place}`, title] };
  });
}
function setImg(el, u) {
  if (!u || el.querySelector('img')) return;
  const icon = el.innerHTML; const img = document.createElement('img');
  img.alt = ''; img.decoding = 'async'; img.loading = 'lazy'; img.onerror = () => { el.innerHTML = icon; };
  el.innerHTML = ''; el.appendChild(img); img.src = u;      // obrázok je hneď v stránke, „lazy“ sa tak naozaj načíta
}
async function fillPhotos() {
  const els = [...document.querySelectorAll('[data-wiki]')]; if (!els.length) return;
  els.forEach(el => setImg(el, thumbOf(el.dataset.wiki)));
  if (!S.thumbJob) S.thumbJob = loadThumbs(tipThumbItems()).finally(() => { S.thumbJob = null; });
  await S.thumbJob;
  document.querySelectorAll('[data-wiki]').forEach(el => setImg(el, thumbOf(el.dataset.wiki)));
}
async function cachePhotos() {
  if (!navigator.onLine) return toast('Fotky sa dajú stiahnuť iba s pripojením');
  toast('Hľadám fotky…');
  await loadThumbs(tipThumbItems());
  const urls = [...new Set(tipThumbItems().map(x => thumbOf(x.w)).filter(Boolean))]; let n = 0;
  toast('Sťahujem fotky…');
  for (const u of urls) { try { await fetch(u, { mode: 'no-cors' }); n++; } catch (e) {} }
  toast('Sťahujem popisy…'); for (const t of (D().Tipy || []).filter(t => t.foto)) { await wikiInfo(t); await sleep(80); }
  const miss = new Set(tipThumbItems().filter(x => !thumbOf(x.w)).map(x => x.w)).size;
  toast(`Uložených ${n} fotiek${miss ? ` · bez fotky ${miss}` : ''}`); render();
}


/* --- detail tipu s textom z Wikipédie (sk → cs → pôvodný jazyk → en) --- */
async function wjson(lang, params) { return (await fetch(`${WIKI_API(lang)}&${params}`)).json(); }
async function wikiInfo(t) {
  const key = 'info1.' + t.foto; const c = LS.get(key, null);
  if (c && (c.text || Date.now() - c.t < 864e5)) return c;
  if (!navigator.onLine) return c;
  const lang = t.foto.split(':')[0]; let title = t.foto.split(':').slice(1).join(':').replace(/_/g, ' ');
  try {
    // 1) overiť článok, prípadne ho dohľadať podľa adresy / názvu
    let j = await wjson(lang, `action=query&redirects=1&titles=${encodeURIComponent(title)}&prop=langlinks&lllimit=500`);
    let p = j.query.pages[0]; let srcLang = lang;
    if (!p || p.missing) {
      const it = tipThumbItems().find(x => x.w === t.foto) || { qs: [t.adresa, title], loc: null };
      p = null;
      for (const q of it.qs.filter(Boolean)) for (const l of [...new Set([lang, it.loc, 'en'].filter(Boolean))]) {
        if (p) break;
        const r = await wjson(l, `action=query&generator=search&gsrlimit=1&gsrsearch=${encodeURIComponent(q)}&prop=langlinks&lllimit=500`);
        if (r.query && r.query.pages && r.query.pages[0]) { p = r.query.pages[0]; srcLang = l; }
      }
    }
    if (!p) { const v = { text: '', t: Date.now() }; LS.set(key, v); return v; }
    // 2) zvoliť jazyk: slovenčina, čeština, inak pôvodný článok
    const links = p.langlinks || []; let L = srcLang, T = p.title;
    for (const want of ['sk', 'cs']) { const ll = links.find(x => x.lang === want); if (ll && srcLang !== want) { L = want; T = ll.title; break; } }
    const e = await wjson(L, `action=query&redirects=1&prop=extracts&exintro=1&explaintext=1&titles=${encodeURIComponent(T)}`);
    const pg = e.query.pages[0]; const text = (pg && pg.extract || '').trim();
    const v = { text, lang: L, title: pg ? pg.title : T, t: Date.now() }; LS.set(key, v); return v;
  } catch (err) { return c; }
}
const LANG_NAME = { sk: 'slovenčina', cs: 'čeština', en: 'angličtina', pt: 'portugalčina', es: 'španielčina' };
async function openTip(i) {
  const t = (D().Tipy || [])[i]; if (!t) return;
  const box = document.createElement('div'); box.className = 'viewer';
  const days = daysFor(t.miesto); const r = t._row || '';
  box.innerHTML = `<div class="vhead"><b>${esc(t.tip)}</b><button class="mini" id="vClose">✕</button></div>
    <div class="vbody tipdetail">${tipPhoto(t)}
      <div class="tags">${t.miesto ? `<span class="tag">📍 ${esc(String(t.miesto).replace(/\s*\(.*\)/, ''))}</span>` : ''}<span class="tag">${esc(t.kat || 'tip')}</span>${t.deti ? `<span class="tag kid">${stars(t.deti)} pre deti</span>` : ''}${t.cas ? `<span class="tag">⏱ ${esc(t.cas)}</span>` : ''}${t.cena ? `<span class="tag">💶 ${esc(t.cena)}</span>` : ''}</div>
      ${t.popis ? `<p class="j">${nb(t.popis)}</p>` : ''}
      <div class="card wikibox"><h3>📖 Viac o mieste</h3><div id="wikiText"><p class="muted">Načítavam z Wikipédie…</p></div></div>
      <div class="btns" style="width:100%">${t.adresa ? `<a class="btn pri" href="${mapsUrl(t.adresa)}" target="_blank">📍 Navigovať</a>` : '<span></span>'}
        ${t.den ? `<span class="btn">📅 ${fmtD(t.den, true)}</span>` : `<select class="dayPick" data-plan-tip="${r}" ${r ? '' : 'disabled'}><option value="">📅 Pridať do dňa…</option>${days.map(d => `<option value="${d}">${fmtD(d, true)}</option>`).join('')}</select>`}</div>
    </div>`;
  document.body.appendChild(box); document.body.style.overflow = 'hidden';
  const close = () => { box.remove(); document.body.style.overflow = ''; render(); };
  box.querySelector('#vClose').onclick = close;
  box.addEventListener('change', e => { if (e.target.dataset.planTip) setTimeout(close, 50); });
  fillPhotos();
  const el = box.querySelector('#wikiText');
  if (!t.foto) { el.innerHTML = '<p class="muted">K tomuto tipu nie je priradený článok.</p>'; return; }
  const w = await wikiInfo(t);
  if (!w || !w.text) { el.innerHTML = `<p class="muted">${navigator.onLine ? 'Na Wikipédii sa k tomuto miestu nenašiel popis.' : 'Popis nie je uložený v telefóne. Stiahnete ho s pripojením cez Tipy → Stiahnuť fotky a popisy.'}</p>`; return; }
  const paras = w.text.split(/\n+/).filter(x => x.trim()).slice(0, 4);
  el.innerHTML = paras.map(p => `<p class="j">${nb(p)}</p>`).join('') +
    `<p class="muted" style="margin-top:8px">Zdroj: Wikipédia (${LANG_NAME[w.lang] || w.lang}) · <a href="https://${w.lang}.wikipedia.org/wiki/${encodeURIComponent(w.title)}" target="_blank">celý článok ↗</a>${w.lang !== 'sk' && w.lang !== 'cs' ? ' · Chrome vie stránku preložiť do slovenčiny' : ''}</p>`;
}

/* načítanie odporúčaných tipov do tabuľky */
const PLAVBA_CASY = { buzios: 'cca 9:00 – 19:00', salvador: 'cca 8:00 – 17:00', maceio: 'cca 9:00 – 17:00' };
async function seedTips() {
  let rows; try { rows = await (await fetch('tipy.json')).json(); } catch (e) { return toast('Tipy sa nepodarilo načítať'); }
  const have = new Set((D().Tipy || []).map(t => norm(t.tip)));
  rows = rows.filter(r => !have.has(norm(r[1])));
  const ex = (D().Tipy || []).filter(t => /^príklad/i.test(t.tip || '') && t._row);
  const keys = SHEETS.Tipy.keys;
  S.data.Tipy = (D().Tipy || []).filter(t => !/^príklad/i.test(t.tip || '')).concat(rows.map(r => Object.fromEntries(keys.map((k, i) => [k, r[i]]))));
  (D().Plavba || []).forEach(p => { const c = PLAVBA_CASY[placeKey(p.pristav)]; if (c && !p.casy) { p.casy = c + ' (orientačne)'; if (p._row) queue({ m: 'update', range: `Plavba!D${p._row}`, values: [[p.casy]] }); } });
  if (S.demo) { S.data.Tipy.forEach((t, i) => { t._row = t._row || 1000 + i; }); render(); return toast(`Načítaných ${rows.length} tipov`); }
  queue({ m: 'update', range: 'Tipy!A1:L1', values: [TIP_HDR] });
  ex.forEach(t => queue({ m: 'clear', range: `Tipy!A${t._row}:L${t._row}` }));
  if (rows.length) queue({ m: 'append', sheet: 'Tipy', values: rows });
  render(); toast(`Načítaných ${rows.length} tipov – ukladám do tabuľky`);
}
function setPlan(t, den, poradie) {
  t.den = den; t.poradie = poradie;
  queue({ m: 'update', range: `Tipy!K${t._row}:L${t._row}`, values: [[den || '', den ? poradie : '']] });
}
function renumber(d) { planned(d).forEach((t, i) => { if (Number(t.poradie) !== i + 1) setPlan(t, d, i + 1); }); }

function vVydavky() {
  const V = D().Vydavky || []; const t = todayISO(); const sums = {};
  V.forEach(v => { const m = v.mena || 'EUR'; sums[m] = (sums[m] || 0) + (Number(v.suma) || 0); });
  const R = LS.get('rates2', null); let eur = 0, ok = true;
  Object.entries(sums).forEach(([m, s]) => { if (m === 'EUR') eur += s; else if (R && R.r[m]) eur += s / R.r[m]; else ok = false; });
  return `<h2>Výdavky</h2>
    <div class="card hero"><div class="big">${money(eur)} €</div><div class="muted">${ok ? 'spolu prepočítané na eurá' : 'spolu (niektoré meny bez kurzu)'}</div>
      <div class="stats">${Object.entries(sums).map(([m, s]) => `<div><b>${money(s)}</b><span>${m}</span></div>`).join('')}</div></div>
    <div class="card" style="margin-top:12px"><h3>Nový výdavok</h3><div class="form">
      <input id="vDatum" type="date" value="${t}"><input id="vKto" placeholder="Kto platil" value="${esc(LS.get('kto', ''))}">
      <input id="vPopis" class="full" placeholder="Popis">
      <input id="vSuma" type="number" step="0.01" inputmode="decimal" placeholder="Suma">
      <select id="vMena">${CUR.map(c => `<option ${c === LS.get('mena', 'USD') ? 'selected' : ''}>${c}</option>`).join('')}</select>
      <button class="btn pri full" id="vAdd">Uložiť</button></div></div>
    <div class="card" style="margin-top:12px"><table><tr><th>Dátum</th><th>Popis</th><th class="n">Suma</th><th></th></tr>
      ${V.slice().reverse().map(v => `<tr><td>${fmtD(v.datum)}</td><td>${nb(v.popis)}<br><span class="muted">${esc(v.kto)}</span></td><td class="n">${money(v.suma)} ${esc(v.mena)}</td>
      <td class="n">${v._row ? `<button data-del="${v._row}" title="Zmazať">✕</button>` : '⏳'}</td></tr>`).join('')}</table></div>`;
}
function vKontakty() {
  const K = (D().Kontakty || []).concat((D().Ubytovanie || []).filter(u => u.tel).map(u => ({ nazov: u.hotel, tel: u.tel, pozn: u.miesto })));
  const seen = new Set(); const uniq = K.filter(k => { const key = String(k.tel).replace(/\D/g, '') || k.nazov; if (seen.has(key)) return false; seen.add(key); return true; });
  return '<h2>Kontakty</h2><div class="grid two">' + uniq.map(k => `<div class="card"><h3>${nb(k.nazov)}</h3>${k.pozn ? `<div class="muted">${nb(k.pozn)}</div>` : ''}
    <div class="btns">${k.tel ? `<a class="btn pri" href="${telUrl(k.tel)}">📞 ${esc(k.tel)}</a>` : ''}${/@/.test(k.pozn) ? `<a class="btn" href="mailto:${esc(k.pozn.match(/\S+@\S+/)[0])}">✉️ E-mail</a>` : ''}</div></div>`).join('') + '</div>';
}
/* --- Menová kalkulačka (referenčné kurzy ECB / NBS) --- */
function vMeny() {
  return `<h2>Kalkulačka mien</h2>
  <div class="card"><div class="form">
    <input id="mSuma" type="number" step="0.01" inputmode="decimal" value="${esc(LS.get('mSuma', 100))}">
    <select id="mZ">${CUR.map(x => `<option ${x === LS.get('mZ', 'BRL') ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
    <table id="mOut" style="margin-top:12px"></table></div>
  <div class="card" style="margin-top:12px"><h3>Použité kurzy (1 € =)</h3><table id="mKurzy"></table>
    <p class="muted j" style="margin-top:10px">USD a&nbsp;BRL: denný referenčný kurz ECB, ktorý zverejňuje aj NBS. ARS a&nbsp;UYU: mesačný kurz NBS (ECB ich nevyhlasuje); ak nie je dostupný, appka dočasne použije trhový kurz a&nbsp;označí ho. Ide o&nbsp;oficiálne referenčné kurzy – banka alebo zmenáreň pri výmene pripočíta svoju maržu.</p></div>`;
}
async function calcMeny() {
  const out = $('#mOut'); if (!out) return; const R = await rates();
  const v = Number($('#mSuma').value) || 0, z = $('#mZ').value; LS.set('mSuma', v); LS.set('mZ', z);
  if (!R.r[z]) { out.innerHTML = '<tr><td class="muted">Kurz pre túto menu sa načíta po synchronizácii.</td></tr>'; }
  else {
    const eur = v / R.r[z];
    out.innerHTML = (z !== 'EUR' ? `<tr><td colspan="2" class="center" style="padding:10px 0"><span class="muted">${money(v)} ${z} =</span><br><b style="font-size:26px;color:var(--acc)">${money(eur)} €</b></td></tr>` : '') +
      CUR.filter(x => x !== z && x !== 'EUR').map(x => `<tr><td>${x}</td><td class="n"><b>${R.r[x] ? money(eur * R.r[x]) : '–'}</b></td></tr>`).join('');
  }
  $('#mKurzy').innerHTML = CUR.filter(x => x !== 'EUR').map(x => `<tr><td>${x}</td><td class="n">${R.r[x] ? R.r[x].toLocaleString('sk-SK', { maximumFractionDigits: 4 }) : '–'}</td>
    <td class="muted">${R.m[x] ? esc(R.m[x].src) + (R.m[x].date ? ' · ' + fmtD(R.m[x].date) + ' ' + R.m[x].date.slice(0, 4) : '') : 'načíta sa'}</td></tr>`).join('');
}
function vNastavenia() {
  const share = S.cfg.clientId && S.cfg.sheetId ? location.origin + location.pathname + '#c=' + encodeURIComponent(S.cfg.clientId) + '&s=' + encodeURIComponent(S.cfg.sheetId) : '';
  return `<h2>Nastavenia</h2><div class="card"><div class="form">
    <label class="full muted">Client ID z Google Cloud</label><input id="cfgC" class="full" value="${esc(S.cfg.clientId || '')}">
    <label class="full muted">Odkaz na Google tabuľku Cesta-data</label><input id="cfgS" class="full" value="${S.cfg.sheetId ? 'https://docs.google.com/spreadsheets/d/' + esc(S.cfg.sheetId) : ''}">
    <button class="btn pri" id="cfgSave">Uložiť</button><button class="btn" id="cfgLogin">Prihlásiť sa</button></div></div>
    ${share ? `<div class="card" style="margin-top:12px"><h3>Odkaz pre rodinu</h3><p class="j muted">Pošlite ho iba spolucestujúcim (napríklad cez WhatsApp). Appka si nastavenia uloží a&nbsp;odkaz z&nbsp;adresy odstráni. Bez prístupu k&nbsp;tabuľke nikto údaje neuvidí.</p>
      <div class="btns"><button class="btn pri" id="cfgCopy" data-link="${esc(share)}">📋 Kopírovať odkaz</button><button class="btn" id="cfgSync">🔄 Synchronizovať</button></div></div>` : ''}
    <p class="muted center" style="margin-top:12px">Verzia appky ${APP_VER}</p>
    <div class="card" style="margin-top:12px"><div class="row"><h3>Vzhľad</h3><button class="btn" id="themeBtn2">☀️ / 🌙 Prepnúť</button></div><p class="muted j">Prepínač je aj vpravo hore. Pri prvom spustení appka použije nastavenie telefónu.</p></div>
    <div class="card" style="margin-top:12px"><h3>Inštalácia</h3><p class="j">Android (Chrome): menu ⋮ → <b>Pridať na plochu</b> / Inštalovať aplikáciu. iPhone (Safari): tlačidlo Zdieľať → <b>Pridať na plochu</b>. PC (Chrome/Edge): ikona inštalácie v&nbsp;paneli adresy.</p></div>
    <div class="card" style="margin-top:12px"><h3>Súkromie</h3><p class="j muted">Údaje sú uložené v&nbsp;tabuľke vo vašom Google Disku a&nbsp;kópia pre offline režim je iba v&nbsp;tomto zariadení. Počasie sa sťahuje z&nbsp;Open-Meteo (odosiela sa iba poloha mesta), kurzy ECB z&nbsp;frankfurter.dev a&nbsp;kurzy NBS sťahuje priamo vaša Google tabuľka z&nbsp;nbs.sk.</p>
      <div class="btns"><button class="btn" id="cfgWipe">🗑️ Vymazať údaje z tohto zariadenia</button></div></div>`;
}
function emptyState() {
  if (!S.cfg.sheetId || !S.cfg.clientId) return `<div class="card empty"><p>Appka ešte nie je nastavená.</p><div class="btns" style="grid-template-columns:1fr"><button class="btn pri" data-go="nastavenia">⚙️ Nastaviť</button></div></div>`;
  if (!S.data) return `<div class="card empty"><p>Údaje sa ešte nenačítali.</p><div class="btns" style="grid-template-columns:1fr"><button class="btn pri" id="emptyLogin">Prihlásiť sa cez Google</button></div></div>`;
  return '<div class="empty">Žiadne údaje</div>';
}

/* ---------- svetlý / tmavý režim ---------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const btn = $('#themeBtn'); if (btn) btn.textContent = t === 'light' ? '🌙' : '☀️';
  const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = t === 'light' ? '#f3f6fb' : '#0f1b2d';
}
function toggleTheme() { const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; LS.set('theme', t); applyTheme(t); }

/* ---------- vykreslenie a udalosti ---------- */
function render() {
  const v = { prehlad: vPrehlad, itinerar: vItinerar, presuny: vPresuny, ubytovanie: vUbytovanie, viac: vViac }[S.tab];
  $('#view').innerHTML = (S.data || S.tab === 'viac') ? v() : emptyState();
  const [a, b] = tripRange(); if (a) $('#subtitle').textContent = fmtD(a) + ' ' + a.slice(0, 4) + ' – ' + fmtD(b) + ' ' + b.slice(0, 4);
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === S.tab));
  fillWeather(); fillPhotos(); fillDocMarks();
  if (S.tab === 'viac' && S.sub === 'meny') calcMeny();
  if (S.tab === 'itinerar') {
    const t = $('#today'), j = $('#jumpToday');
    if (t) { t.scrollIntoView({ block: 'start' });
      if (j && 'IntersectionObserver' in window) { const io = new IntersectionObserver(es => es.forEach(x => j.classList.toggle('show', !x.isIntersecting))); io.observe(t); } }
  }
}

document.addEventListener('click', e => {
  const tab = e.target.closest('[data-tab]'); if (tab) { S.tab = tab.dataset.tab; S.sub = null; render(); scrollTo(0, 0); return; }
  const sub = e.target.closest('[data-sub]'); if (sub) { S.sub = sub.dataset.sub || null; render(); scrollTo(0, 0); return; }
  const go = e.target.closest('[data-go]'); if (go) { S.tab = 'viac'; S.sub = go.dataset.go; render(); return; }
  const id = e.target.id;
  if (e.target.closest('#themeBtn') || e.target.closest('#themeBtn2')) return toggleTheme();
  const ad = e.target.closest('[data-addday]'); if (ad) return openItem(ad.dataset.addday || '', null);
  const ed = e.target.closest('[data-edit]'); if (ed && ed.dataset.edit) return openItem('', Number(ed.dataset.edit));
  if (e.target.closest('#jumpToday')) { const t = $('#today'); if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
  const op = e.target.closest('[data-open]'); if (op) return openDoc(op.dataset.open);
  const tio = e.target.closest('.tipopen'); if (tio && !e.target.closest('.mini, a, button, select, input')) return openTip(Number(tio.dataset.tipi));
  const dd = e.target.closest('[data-kind="doc"]'); if (dd) return deleteDoc(dd.dataset.del);
  const ui = e.target.closest('[data-unitem]');
  if (ui) { const d = S.docs.find(x => x.id === ui.dataset.unitem); if (confirm(`Odobrať „${d ? d.name : 'potvrdenie'}“ z tohto bodu?\n\nSúbor ostane v Potvrdeniach aj na Google Disku.`)) { unlinkItem(ui.dataset.unitem, ui.dataset.d, ui.dataset.p); render(); toast('Odobraté z bodu'); } return; }
  const ul = e.target.closest('[data-unlink]');
  if (ul && ul.dataset.unlink) { const r = Number(ul.dataset.unlink); S.data.Dokumenty = D().Dokumenty.filter(x => x._row !== r); queue({ m: 'clear', range: `Dokumenty!A${r}:E${r}` }); render(); return; }
  if (e.target.id === 'docAuto') return autoLink();
  if (e.target.id === 'pAdd') { const v = $('#pVec').value.trim(); if (!v) return toast('Napíšte, čo pribaliť'); queue({ m: 'append', sheet: 'Balenie', values: [packNew(v, $('#pKat').value, packTarget())] }); render(); toast('Pridané'); return; }
  const at = e.target.closest('[data-addtip]'); if (at) { queue({ m: 'append', sheet: 'Balenie', values: [packNew(at.dataset.addtip, at.dataset.kat, packTarget())] }); render(); return; }
  if (e.target.id === 'pTpl' || e.target.id === 'pEmpty') { const me = LS.get('packMe', ''); if (e.target.id === 'pTpl') { const T = (D().Balenie || []).filter(x => !ownerOf(x)); const src = T.length ? T.map(x => [x.vec, x.kat]) : PACK_SEED.map(x => [x[0], x[1]]); queue({ m: 'append', sheet: 'Balenie', values: src.map(([v, k]) => packNew(v, k, me)) }); toast('Zoznam pripravený – po synchronizácii sa dá odklikávať'); } else S.packFresh = true; render(); return; }
  const pe = e.target.closest('[data-pedit]'); if (pe && pe.dataset.pedit) { S.packEdit = Number(pe.dataset.pedit); render(); return; }
  if (e.target.closest('[data-pecancel]')) { S.packEdit = null; render(); return; }
  const ps = e.target.closest('[data-pesave]'); if (ps) { const r = Number(ps.dataset.pesave), it = S.data.Balenie.find(x => x._row === r), v = $('#peVec').value.trim(); if (!it || !v) return toast('Napíšte názov'); it.vec = v; it.kat = $('#peKat').value; S.packEdit = null; queue({ m: 'update', range: `Balenie!A${r}:B${r}`, values: [[it.vec, it.kat]] }); render(); toast('Uložené'); return; }
  const pv = e.target.closest('[data-packview]'); if (pv) { LS.set('packView', pv.dataset.packview); S.packEdit = null; render(); return; }
  const pm = e.target.closest('[data-packme]'); if (pm) { if (!pm.dataset.packme && !confirm('Prepnúť na iného človeka?')) return; LS.set('packMe', pm.dataset.packme); S.packEdit = null; render(); scrollTo(0, 0); return; }
  const up = e.target.closest('[data-unpack]'); if (up && up.dataset.unpack) { const r = Number(up.dataset.unpack); const it = S.data.Balenie.find(x => x._row === r); if (!it || !confirm(`Vymazať „${it.vec}“ zo zoznamu?`)) return; S.data.Balenie = S.data.Balenie.filter(x => x._row !== r); queue({ m: 'clear', range: `Balenie!A${r}:G${r}` }); render(); return; }
  const bg = e.target.closest('[data-bingo]'); if (bg && bg.dataset.bingo !== 'FREE') { const id = bg.dataset.bingo; const ex = (D().Bingo || []).find(x => x.id === id);
    if (ex) { if (!confirm('Zrušiť splnenú úlohu?')) return; S.data.Bingo = D().Bingo.filter(x => x !== ex); if (ex._row) queue({ m: 'clear', range: `Bingo!A${ex._row}:B${ex._row}` }); }
    else { (S.data.Bingo = S.data.Bingo || []).push({ id, datum: todayISO(), _row: null }); queue({ m: 'append', sheet: 'Bingo', values: [[id, todayISO()]] }); toast('🎉 Splnené! +10 bodov'); }
    render(); return; }
  const an = e.target.closest('[data-ans]'); if (an && S.kq && S.kq.ans === null) { S.kq.ans = Number(an.dataset.ans); if (S.kq.ans === KVIZ[S.kq.list[S.kq.i]][2]) S.kq.ok++; render(); return; }
  if (e.target.id === 'kNext') { S.kq.i++; S.kq.ans = null; S.kq.order = null; render(); scrollTo(0, 0); return; }
  if (e.target.id === 'kNew') { newKviz(); render(); return; }
  const vm = e.target.closest('[data-vmode]'); if (vm) { newVlajky(vm.dataset.vmode); render(); return; }
  if (e.target.id === 'vBack') { S.vq = null; render(); return; }
  const fl = e.target.closest('[data-flag]'); if (fl && S.vq && S.vq.ans === null) { const q = S.vq; q.ans = fl.dataset.flag; if (q.ans === q.list[q.i][0]) { q.streak++; q.ok += 1 + (q.streak >= 3 ? 1 : 0); } else q.streak = 0; render(); return; }
  if (e.target.id === 'vNext') { S.vq.i++; S.vq.ans = null; S.vq.opts = null; render(); scrollTo(0, 0); return; }
  const fr = e.target.closest('[data-fr]'); if (fr) { S.frLang = fr.dataset.fr; render(); return; }
  const say = e.target.closest('[data-say]'); if (say) return speak(say.dataset.say, say.dataset.lang);
  if (e.target.id === 'insSave') { LS.set('poistenie', { nazov: $('#insN').value.trim(), tel: $('#insT').value.trim(), cislo: $('#insC').value.trim() }); render(); toast('Uložené v tomto telefóne'); return; }
  if (e.target.id === 'docAll') { (async () => { if (!S.docs.length) return; toast('Ukladám potvrdenia do telefónu…'); let n = 0; for (const d of S.docs) { try { await docBlob(d); n++; } catch (x) {} } fillDocMarks(); toast(`V telefóne je ${n} z ${S.docs.length} potvrdení`); })(); return; }
  if (e.target.closest('#syncBtn')) { if (!S.cfg.clientId || !S.cfg.sheetId) { S.tab = 'viac'; S.sub = 'nastavenia'; render(); } else sync(); return; }
  if (id === 'emptyLogin' || id === 'cfgLogin') return login(!LS.get('authed', false));
  if (id === 'cfgSync') return sync();
  if (id === 'cfgSave') {
    S.cfg = { clientId: $('#cfgC').value.trim(), sheetId: sheetIdFrom($('#cfgS').value) }; LS.set('cfg', S.cfg);
    toast('Uložené'); if (window.google) gisReady(); render(); return;
  }
  if (id === 'cfgCopy') { navigator.clipboard.writeText(e.target.dataset.link).then(() => toast('Odkaz skopírovaný')); return; }
  if (id === 'cfgWipe') {
    if (!confirm('Vymazať všetky údaje appky z tohto zariadenia? Tabuľka na Disku zostane nezmenená.')) return;
    Object.keys(localStorage).filter(k => k.startsWith('cesta.')).forEach(k => localStorage.removeItem(k));
    if (S.token && window.google) google.accounts.oauth2.revoke(S.token, () => {});
    location.reload(); return;
  }
  if (id === 'tAdd') {
    const tip = $('#tTip').value.trim(); if (!tip) return toast('Napíšte tip');
    const row = [$('#tMiesto').value, tip, $('#tKat').value.trim(), 'nie', $('#tPopis').value.trim(), '', '', '', '', '', '', ''];
    (S.data.Tipy = S.data.Tipy || []).push(Object.fromEntries(SHEETS.Tipy.keys.map((k, i) => [k, row[i]])));
    queue({ m: 'append', sheet: 'Tipy', values: [row] }); render(); toast('Tip pridaný'); return;
  }
  if (id === 'tSeed') return seedTips();
  if (id === 'tPhotos') return cachePhotos();
  const tf = e.target.closest('[data-tf]'); if (tf) { S.tipFilter = tf.dataset.tf; render(); return; }
  const mv = e.target.closest('[data-mv]');
  if (mv && mv.dataset.mv) {
    const t = S.data.Tipy.find(x => x._row === Number(mv.dataset.mv)); if (!t) return;
    const P = planned(t.den); const i = P.indexOf(t), j = i + Number(mv.dataset.d); if (j < 0 || j >= P.length) return;
    [P[i], P[j]] = [P[j], P[i]]; P.forEach((x, k) => { if (Number(x.poradie) !== k + 1) setPlan(x, t.den, k + 1); }); render(); return;
  }
  const un = e.target.closest('[data-unplan]');
  if (un && un.dataset.unplan) { const t = S.data.Tipy.find(x => x._row === Number(un.dataset.unplan)); if (!t) return; const d = t.den; setPlan(t, '', ''); renumber(d); render(); toast('Odobraté z plánu'); return; }
  if (id === 'vAdd') {
    const suma = Number($('#vSuma').value), popis = $('#vPopis').value.trim(); if (!suma || !popis) return toast('Doplňte popis a sumu');
    const v = { datum: $('#vDatum').value, popis, suma, mena: $('#vMena').value, kto: $('#vKto').value.trim() };
    LS.set('kto', v.kto); LS.set('mena', v.mena);
    (S.data.Vydavky = S.data.Vydavky || []).push(v);
    queue({ m: 'append', sheet: 'Vydavky', values: [[v.datum, v.popis, v.suma, v.mena, v.kto]] }); render(); toast('Výdavok uložený'); return;
  }
  const del = e.target.closest('[data-del]:not([data-kind])');
  if (del) {
    if (!confirm('Zmazať tento výdavok?')) return; const r = Number(del.dataset.del);
    S.data.Vydavky = S.data.Vydavky.filter(v => v._row !== r);
    queue({ m: 'clear', range: `Vydavky!A${r}:E${r}` }); render(); return;
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'docUp' && t.files.length) { uploadDocs([...t.files]); return; }
  if (t.dataset.packp && t.type === 'checkbox') { togglePack(Number(t.dataset.packp), t.checked); return; }
  if (t.dataset.pack) { const r = Number(t.dataset.pack), v = t.checked ? 'áno' : 'nie'; const it = S.data.Balenie.find(x => x._row === r); if (it) it.zbalene = v; queue({ m: 'update', range: `Balenie!C${r}`, values: [[v]] }); render(); return; }
  if (t.dataset.link && t.value) { const [d, ...p] = t.value.split('|'); linkDoc(t.dataset.link, d, p.join('|')); render(); toast('Priradené k ' + fmtD(d)); return; }
  if (t.dataset.planTip && t.value) {
    const tip = S.data.Tipy.find(x => x._row === Number(t.dataset.planTip)); if (!tip) return;
    setPlan(tip, t.value, planned(t.value).length + 1); render(); toast('Pridané do plánu · ' + fmtD(t.value, true)); return;
  }
  if (t.dataset.tip) {
    const r = Number(t.dataset.tip), val = t.checked ? 'áno' : 'nie'; const tip = S.data.Tipy.find(x => x._row === r); if (tip) tip.hotovo = val;
    queue({ m: 'update', range: `Tipy!D${r}`, values: [[val]] }); render();
  }
  if (t.dataset.plan) {
    const r = Number(t.dataset.plan); const c = S.data.Plavba.find(x => x._row === r); if (c) c.plan = t.value;
    queue({ m: 'update', range: `Plavba!E${r}`, values: [[t.value]] }); toast('Plán uložený');
  }
  if (t.id === 'mZ') calcMeny();
});
document.addEventListener('input', e => { if (e.target.id === 'mSuma') calcMeny(); });
addEventListener('online', () => { status(); sync(); });
addEventListener('offline', status);

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js');
applyTheme(document.documentElement.dataset.theme || 'dark');
status(); render();
if (S.demo) loadDemo();
rates().then(() => { if (S.tab === 'viac' && S.sub === 'vydavky') render(); });
