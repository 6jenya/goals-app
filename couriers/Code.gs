/**
 * Команда курʼєрів — сервер у Google Таблиці (таблиця створюється сама).
 * 1) Токен бота — у властивостях скрипта (BOT_TOKEN), ID власників — нижче.
 * 2) Розгорнути → Нове розгортання → Вебзастосунок → Виконувати від: Мене, Доступ: Усі.
 */
// Токен бота зберігається в «Налаштування проєкту → Властивості скрипта» під назвою BOT_TOKEN,
// тому код можна оновлювати копіюванням без жодних правок.
const BOT_TOKEN = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN') || '';
const OWNER_IDS = ['7190012846', '5186267799']; // Женя, Гоша — бачать усю команду

const RATE = 30;          // % курʼєр віддає власнику
const RATE_HIGH = 25;     // % якщо за місяць заробив від порогу
const THRESHOLD = 20000;  // поріг, грн за місяць
const TZ = 'Europe/Kiev';
const HISTORY_DAYS = 125;
const APP_URL = 'https://6jenya.github.io/goals-app/couriers/';
// Налаштування за замовчуванням (змінюються в застосунку, вкладка «Ще»)
const DEFAULTS = {flow: 'team', proofRequired: false, weekBonus: 0, remind: true, remindHour: 21, summary: true};

const SHEETS = {
  Couriers: ['tg_id', 'name', 'username', 'days', 'hours', 'joined', 'active', 'phone', 'source', 'ref', 'ref_name', 'ref_paid', 'note', 'acc_name', 'acc_phone', 'card'],
  Entries: ['tg_id', 'name', 'date', 'hours', 'earned', 'orders', 'updated', 'proof'],
  Payments: ['pid', 'tg_id', 'name', 'date', 'amount', 'note'],
  Candidates: ['cid', 'name', 'contact', 'source', 'status', 'created', 'updated', 'note'],
  Gear: ['gid', 'kind', 'num', 'holder', 'since', 'note'],
  Expenses: ['eid', 'date', 'cat', 'amount', 'note', 'by'],
};
const TEXT_COLS = {Couriers: ['A', 'D', 'F', 'H', 'J', 'L', 'O', 'P'], Entries: ['A', 'C', 'H'], Payments: ['A', 'B', 'D'], Candidates: ['A', 'C', 'F', 'G'], Gear: ['A', 'C', 'D', 'E'], Expenses: ['A', 'B', 'F']};
const STATUSES = ['new', 'interview', 'trial', 'working', 'dropped'];
const GEAR_KINDS = ['bike', 'bag', 'other'];
const EXP_CATS = ['ads', 'referral', 'bike', 'other'];
const SOURCES = ['friend', 'olx', 'telegram', 'tiktok', 'other'];

function doGet() { return out({ok: true, msg: 'Сервер працює'}); }

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ok: false, error: 'bad_json'}); }
  const user = verify(req.initData);
  if (!user) return out({ok: false, error: 'auth'});
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    ensure();
    return out(handle(user, req || {}));
  } catch (err) {
    return out({ok: false, error: String((err && err.message) || err)});
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- перевірка, що запит справді з Telegram ---------- */
function verify(initData) {
  if (!initData || typeof initData !== 'string') return null;
  const p = {};
  initData.split('&').forEach(function (part) {
    const i = part.indexOf('=');
    if (i < 0) return;
    const dec = function (s) { return decodeURIComponent(s.replace(/\+/g, '%20')); };
    p[dec(part.slice(0, i))] = dec(part.slice(i + 1));
  });
  if (!p.hash) return null;
  const secret = Utilities.computeHmacSha256Signature(Utilities.newBlob(BOT_TOKEN).getBytes(), Utilities.newBlob('WebAppData').getBytes());
  const check = function (skip) {
    const s = Object.keys(p).filter(function (k) { return skip.indexOf(k) < 0; }).sort().map(function (k) { return k + '=' + p[k]; }).join('\n');
    return hex(Utilities.computeHmacSha256Signature(Utilities.newBlob(s).getBytes(), secret)) === p.hash;
  };
  if (!check(['hash']) && !check(['hash', 'signature'])) return null;
  if (Date.now() / 1000 - Number(p.auth_date || 0) > 86400 * 30) return null;
  let u;
  try { u = JSON.parse(p.user); } catch (e) { return null; }
  return u && u.id ? u : null;
}
function hex(bytes) { return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join(''); }

/* ---------- таблиця ---------- */
let _ss = null;
// Працює і з таблиці, і як окремий проєкт: тоді таблиця створюється сама
function ss() {
  if (_ss) return _ss;
  _ss = SpreadsheetApp.getActive();
  if (_ss) return _ss;
  const props = PropertiesService.getScriptProperties(), id = props.getProperty('SHEET_ID');
  if (id) return (_ss = SpreadsheetApp.openById(id));
  _ss = SpreadsheetApp.create('Команда курʼєрів');
  props.setProperty('SHEET_ID', _ss.getId());
  return _ss;
}
function sheet(n) { return ss().getSheetByName(n); }
function ensure() {
  Object.keys(SHEETS).forEach(function (n) {
    let sh = sheet(n);
    if (!sh) {
      sh = ss().insertSheet(n);
      TEXT_COLS[n].forEach(function (c) { sh.getRange(c + ':' + c).setNumberFormat('@'); });
      sh.appendRow(SHEETS[n]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, SHEETS[n].length).setFontWeight('bold');
      return;
    }
    // нові колонки в старій таблиці
    const head = sh.getDataRange().getValues()[0];
    SHEETS[n].forEach(function (h, i) {
      if (head.indexOf(h) >= 0) return;
      const col = head.length + 1;
      const letter = String.fromCharCode(64 + col);
      if (TEXT_COLS[n].indexOf(String.fromCharCode(65 + i)) >= 0) sh.getRange(letter + ':' + letter).setNumberFormat('@');
      sh.getRange(1, col).setValue(h).setFontWeight('bold');
      head.push(h);
    });
  });
}
function setCol(n, row, name, value) {
  const head = sheet(n).getDataRange().getValues()[0], i = head.indexOf(name);
  if (i >= 0) sheet(n).getRange(row, i + 1).setValue(value);
}
function rows(n) {
  const v = sheet(n).getDataRange().getValues(), head = v.shift();
  return v.map(function (r, i) { const o = {_row: i + 2}; head.forEach(function (h, j) { o[h] = r[j]; }); return o; });
}
function dstr(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || ''); }
function today() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function shift(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function clean(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max); }
function num(v, min, max) { const n = Number(String(v == null ? '' : v).replace(',', '.')); if (!isFinite(n)) return min; return Math.max(min, Math.min(max, Math.round(n * 10) / 10)); }
function days(v) {
  const a = Array.isArray(v) ? v : String(v || '').split(',');
  return a.map(Number).filter(function (d, i, s) { return d >= 1 && d <= 7 && s.indexOf(d) === i; }).sort();
}
function isTrue(v) { return v === true || String(v).toUpperCase() === 'TRUE' || v === 1; }
function courierOut(r) { return {id: String(r.tg_id), name: String(r.name), username: String(r.username || ''), days: days(r.days), hours: Number(r.hours) || 0, joined: dstr(r.joined), active: isTrue(r.active), phone: String(r.phone || ''), source: String(r.source || ''), ref: String(r.ref || ''), refName: String(r.ref_name || ''), refPaid: dstr(r.ref_paid), note: String(r.note || ''), accName: String(r.acc_name || ''), accPhone: String(r.acc_phone || ''), card: String(r.card || '')}; }
function cleanCard(v) { return String(v || '').replace(/\D/g, '').slice(0, 19); }
function setAcc(row, req) {
  if (req.accName !== undefined) setCol('Couriers', row, 'acc_name', clean(req.accName, 60));
  if (req.accPhone !== undefined) setCol('Couriers', row, 'acc_phone', cleanPhone(req.accPhone));
  if (req.card !== undefined) setCol('Couriers', row, 'card', cleanCard(req.card));
}
function cleanPhone(v) { return String(v || '').replace(/[^\d+]/g, '').slice(0, 16); }
function entryOut(r) { return {id: String(r.tg_id), date: dstr(r.date), hours: Number(r.hours) || 0, earned: Number(r.earned) || 0, orders: Number(r.orders) || 0, proof: !!r.proof}; }
function candOut(r) { return {cid: String(r.cid), name: String(r.name), contact: String(r.contact || ''), source: String(r.source || ''), status: String(r.status || 'new'), created: dstr(r.created), updated: dstr(r.updated), note: String(r.note || '')}; }
function gearOut(r) { return {gid: String(r.gid), kind: String(r.kind || 'other'), num: String(r.num || ''), holder: String(r.holder || ''), since: dstr(r.since), note: String(r.note || '')}; }
function expOut(r) { return {eid: String(r.eid), date: dstr(r.date), cat: String(r.cat || 'other'), amount: Number(r.amount) || 0, note: String(r.note || ''), by: String(r.by || '')}; }
function byId(n, key, id) { return rows(n).filter(function (r) { return String(r[key]) === String(id); })[0]; }
function newId() { return Utilities.getUuid().slice(0, 8); }
function isDate(d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && String(d) <= today(); }
function payOut(r) { return {pid: String(r.pid), id: String(r.tg_id), date: dstr(r.date), amount: Number(r.amount) || 0, note: String(r.note || '')}; }
function findCourier(id) { return rows('Couriers').filter(function (r) { return String(r.tg_id) === id; })[0]; }

/* ---------- налаштування ---------- */
function settings() {
  let s = {};
  try { s = JSON.parse(PropertiesService.getScriptProperties().getProperty('SETTINGS') || '{}'); } catch (e) {}
  const o = {};
  Object.keys(DEFAULTS).forEach(function (k) { o[k] = s[k] === undefined ? DEFAULTS[k] : s[k]; });
  return o;
}
function saveSettings(req) {
  const s = settings();
  if (req.flow === 'team' || req.flow === 'courier') s.flow = req.flow;
  if (req.proofRequired !== undefined) s.proofRequired = !!req.proofRequired;
  if (req.weekBonus !== undefined) s.weekBonus = num(req.weekBonus, 0, 10000);
  if (req.remind !== undefined) s.remind = !!req.remind;
  if (req.remindHour !== undefined) s.remindHour = num(req.remindHour, 17, 23);
  if (req.summary !== undefined) s.summary = !!req.summary;
  PropertiesService.getScriptProperties().setProperty('SETTINGS', JSON.stringify(s));
}

/* ---------- Telegram-повідомлення ---------- */
function tgSend(chat, text, btn) {
  if (!BOT_TOKEN || !chat) return false;
  const body = {chat_id: String(chat), text: text, parse_mode: 'HTML', disable_web_page_preview: true};
  if (btn !== false) body.reply_markup = {inline_keyboard: [[{text: btn || 'Відкрити застосунок', web_app: {url: APP_URL}}]]};
  try {
    const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/sendMessage', {method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true});
    return r.getResponseCode() === 200;
  } catch (e) { return false; }
}
function toOwners(text) { OWNER_IDS.forEach(function (id) { tgSend(id, text); }); }
function h(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function money(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' грн'; }
function wdOf(d) { return (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7 + 1; }
function kyivHour() { return Number(Utilities.formatDate(new Date(), TZ, 'H')); }
function once(key) {
  const p = PropertiesService.getScriptProperties();
  if (p.getProperty('SENT_' + key)) return false;
  p.setProperty('SENT_' + key, '1');
  return true;
}

// Запускається щогодини тригером (див. setup)
function tick() {
  ensure();
  const st = settings(), hr = kyivHour(), t = today();
  const cs = rows('Couriers').map(courierOut).filter(function (c) { return c.active; });
  const es = rows('Entries').map(entryOut);
  // 1) вечірнє нагадування курʼєрам, які працюють сьогодні за графіком і не вписали зміну
  if (st.remind && hr === st.remindHour && once('remind_' + t)) {
    cs.forEach(function (c) {
      if (c.days.indexOf(wdOf(t)) < 0) return;
      if (es.some(function (e) { return e.id === c.id && e.date === t; })) return;
      tgSend(c.id, '🚲 ' + h(c.name) + ', не забудь вписати сьогоднішню зміну: години і скільки заробив.' + (st.proofRequired ? ' І додай скрін з Bolt 📸' : ''), 'Вписати зміну');
    });
  }
  // 2) зранку: власникам про тих, хто мовчить рівно 3 дні
  if (hr === 10 && once('silent_' + t)) {
    const quiet = cs.filter(function (c) {
      const last = es.filter(function (e) { return e.id === c.id; }).map(function (e) { return e.date; }).sort().pop() || c.joined;
      return last && last === shift(t, -3);
    });
    if (quiet.length) toOwners('😶 Не вписують зміни вже 3 дні: ' + quiet.map(function (c) { return '<b>' + h(c.name) + '</b>'; }).join(', ') + '. Варто написати.');
  }
  // 3) понеділок 10:00: підсумки минулого тижня
  if (st.summary && hr === 10 && wdOf(t) === 1 && once('week_' + t)) toOwners(weekReport(shift(t, -7), cs, es, st));
  // прибираємо старі позначки «вже надіслано»
  if (hr === 3 && once('clean_' + t)) {
    const p = PropertiesService.getScriptProperties(), all = p.getProperties(), old = shift(t, -10);
    Object.keys(all).forEach(function (k) { const m = /^SENT_\w+_(\d{4}-\d{2}-\d{2})$/.exec(k); if (m && m[1] < old) p.deleteProperty(k); });
  }
}
function weekReport(mon, cs, es, st) {
  const end = shift(mon, 6), list = [];
  let gross = 0, cut = 0;
  cs.forEach(function (c) {
    const mine = es.filter(function (e) { return e.id === c.id && e.date >= mon && e.date <= end; });
    const g = mine.reduce(function (a, e) { return a + e.earned; }, 0);
    const monthG = es.filter(function (e) { return e.id === c.id && e.date.slice(0, 7) === end.slice(0, 7); }).reduce(function (a, e) { return a + e.earned; }, 0);
    const rate = monthG >= THRESHOLD ? RATE_HIGH : RATE;
    gross += g; cut += g * rate / 100;
    list.push({c: c, g: g, n: mine.length, keep: g - g * rate / 100});
  });
  list.sort(function (a, b) { return b.g - a.g; });
  const lines = ['📊 <b>Тиждень ' + mon.slice(8) + '.' + mon.slice(5, 7) + '–' + end.slice(8) + '.' + end.slice(5, 7) + '</b>', '',
    'Команда заробила: <b>' + money(gross) + '</b>', 'Ваша частка: <b>' + money(cut) + '</b>', ''];
  list.forEach(function (x, i) {
    lines.push((i === 0 && x.g ? '🏆 ' : '• ') + h(x.c.name) + ': ' + money(x.g) + ', ' + x.n + ' зм.' + (x.g ? ', курʼєру ' + money(x.keep) : '') + (x.g && !x.c.card ? ' ⚠️ без картки' : ''));
  });
  if (st.weekBonus && list[0] && list[0].g) lines.push('', '🎁 Бонус курʼєру тижня (' + h(list[0].c.name) + '): ' + money(st.weekBonus));
  const zero = list.filter(function (x) { return !x.g; });
  if (zero.length) lines.push('', '😶 Без змін: ' + zero.map(function (x) { return h(x.c.name); }).join(', '));
  return lines.join('\n');
}
// Запусти ОДИН раз вручну з редактора: «Виконати» → setup. Дасть дозволи й увімкне щогодинний тригер.
function setup() {
  ensure();
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'tick') ScriptApp.deleteTrigger(tr); });
  ScriptApp.newTrigger('tick').timeBased().everyHours(1).create();
  proofDir();
  toOwners('✅ Сповіщення команди курʼєрів увімкнено. Нагадування курʼєрам о ' + settings().remindHour + ':00, звіт щопонеділка о 10:00.');
  return 'ok';
}

/* ---------- скріни змін (Google Drive) ---------- */
function proofDir() {
  const p = PropertiesService.getScriptProperties(), id = p.getProperty('PROOF_DIR');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder('Команда курʼєрів — скріни змін');
  p.setProperty('PROOF_DIR', f.getId());
  return f;
}
function saveProof(dataUrl, name, oldId) {
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('bad_image');
  if (m[2].length > 2800000) throw new Error('image_big');
  const file = proofDir().createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], name + '.' + (m[1] === 'jpeg' ? 'jpg' : m[1])));
  if (oldId) { try { DriveApp.getFileById(String(oldId)).setTrashed(true); } catch (e) {} }
  return file.getId();
}

/* ---------- дії ---------- */
function handle(u, req) {
  const me = String(u.id), owner = OWNER_IDS.indexOf(me) >= 0, a = req.action;
  const tgName = clean([u.first_name, u.last_name].filter(Boolean).join(' '), 40) || 'Курʼєр';

  if (a === 'register') {
    if (!findCourier(me)) {
      const src = SOURCES.indexOf(req.source) >= 0 ? req.source : '';
      let ref = /^\d{3,15}$/.test(String(req.ref || '')) && String(req.ref) !== me ? String(req.ref) : '';
      let refName = clean(req.refName, 40);
      if (ref) { const rc = findCourier(ref); if (rc) refName = String(rc.name); else ref = ''; }
      sheet('Couriers').appendRow([me, clean(req.name, 40) || tgName, clean(u.username, 40), days(req.days).join(','), num(req.hours, 1, 16), today(), true,
        cleanPhone(req.phone), ref || refName ? 'friend' : src, ref, refName, '', '', clean(req.accName, 60), cleanPhone(req.accPhone), cleanCard(req.card)]);
      const srcName = {friend: 'від друга', olx: 'OLX', telegram: 'Telegram', tiktok: 'TikTok', other: 'інше'};
      toOwners('🆕 <b>Новий курʼєр:</b> ' + h(clean(req.name, 40) || tgName) + (u.username ? ' (@' + h(u.username) + ')' : '') + (req.phone ? '\n📞 ' + h(cleanPhone(req.phone)) : '') + '\nЗвідки: ' + (refName ? 'привів ' + h(refName) : srcName[src] || 'не вказано'));
    }
  } else if (a === 'schedule') {
    const c = findCourier(me);
    if (!c) throw new Error('not_registered');
    sheet('Couriers').getRange(c._row, 2, 1, 4).setValues([[clean(req.name, 40) || c.name, clean(u.username, 40), days(req.days).join(','), num(req.hours, 1, 16)]]);
    if (req.phone !== undefined) setCol('Couriers', c._row, 'phone', cleanPhone(req.phone));
  } else if (a === 'account') {
    const c = findCourier(me);
    if (!c) throw new Error('not_registered');
    setAcc(c._row, req);
  } else if (a === 'entry' || a === 'delEntry') {
    const target = owner && req.for ? String(req.for) : me;
    const c = findCourier(target);
    if (!c) throw new Error('not_registered');
    if (!owner && !isTrue(c.active)) throw new Error('inactive');
    const d = String(req.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today() || (!owner && d < shift(today(), -62))) throw new Error('bad_date');
    const ex = rows('Entries').filter(function (r) { return String(r.tg_id) === target && dstr(r.date) === d; })[0];
    if (a === 'delEntry') { if (ex) { if (ex.proof) { try { DriveApp.getFileById(String(ex.proof)).setTrashed(true); } catch (x) {} } sheet('Entries').deleteRow(ex._row); } }
    else {
      if (!owner && settings().proofRequired && !req.proof && !(ex && ex.proof)) throw new Error('need_proof');
      const row = [target, c.name, d, num(req.hours, 0, 24), num(req.earned, 0, 100000), num(req.orders, 0, 500), new Date().toISOString()];
      let rowN;
      if (ex) { sheet('Entries').getRange(ex._row, 1, 1, row.length).setValues([row]); rowN = ex._row; }
      else { sheet('Entries').appendRow(row); rowN = sheet('Entries').getDataRange().getValues().length; }
      if (req.proof) setCol('Entries', rowN, 'proof', saveProof(req.proof, target + '_' + d, ex && ex.proof));
    }
  } else if (owner && a === 'pay') {
    const c = findCourier(String(req.for));
    const amount = num(req.amount, 0, 1000000);
    if (!c || !amount) throw new Error('bad_payment');
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(req.date)) ? String(req.date) : today();
    sheet('Payments').appendRow([Utilities.getUuid().slice(0, 8), String(c.tg_id), c.name, d, amount, clean(req.note, 80)]);
    if (settings().flow === 'team' && req.notify) tgSend(String(c.tg_id), '💸 ' + h(c.name) + ', тобі виплачено <b>' + money(amount) + '</b>' + (c.card ? ' на картку •••• ' + String(c.card).slice(-4) : '') + '. Дякуємо за роботу!', false);
  } else if (owner && a === 'delPay') {
    const p = rows('Payments').filter(function (r) { return String(r.pid) === String(req.pid); })[0];
    if (p) sheet('Payments').deleteRow(p._row);
  } else if (owner && a === 'active') {
    const c = findCourier(String(req.for));
    if (c) sheet('Couriers').getRange(c._row, 7).setValue(!!req.active);
  } else if (owner && a === 'info') {
    const c = findCourier(String(req.for));
    if (!c) throw new Error('not_registered');
    if (req.note !== undefined) setCol('Couriers', c._row, 'note', clean(req.note, 300));
    setAcc(c._row, req);
    if (req.phone !== undefined) setCol('Couriers', c._row, 'phone', cleanPhone(req.phone));
    if (req.source !== undefined) setCol('Couriers', c._row, 'source', SOURCES.indexOf(req.source) >= 0 ? req.source : '');
    if (req.ref !== undefined) {
      const rc = req.ref ? findCourier(String(req.ref)) : null;
      setCol('Couriers', c._row, 'ref', rc && String(rc.tg_id) !== String(c.tg_id) ? String(rc.tg_id) : '');
      setCol('Couriers', c._row, 'ref_name', rc ? String(rc.name) : clean(req.refName, 40));
      if (rc || req.refName) setCol('Couriers', c._row, 'source', 'friend');
    }
  } else if (owner && a === 'refPaid') {
    const c = findCourier(String(req.for));
    if (c) setCol('Couriers', c._row, 'ref_paid', req.paid ? today() : '');
  } else if (a === 'proof') {
    // скрін зміни: бачать власники і сам курʼєр
    const target = owner && req.for ? String(req.for) : me;
    const ex = rows('Entries').filter(function (r) { return String(r.tg_id) === target && dstr(r.date) === String(req.date); })[0];
    if (!ex || !ex.proof) throw new Error('no_proof');
    const b = DriveApp.getFileById(String(ex.proof)).getBlob();
    return {ok: true, image: 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes())};
  } else if (owner && a === 'settings') {
    saveSettings(req);
  } else if (owner && a === 'testMsg') {
    if (!tgSend(me, '✅ Бот може надсилати тобі повідомлення.')) throw new Error('tg_fail');
  } else if (owner && a === 'cand') {
    const st = STATUSES.indexOf(req.status) >= 0 ? req.status : 'new', src = SOURCES.indexOf(req.source) >= 0 ? req.source : '';
    const ex = req.cid ? byId('Candidates', 'cid', req.cid) : null;
    if (req.del) { if (ex) sheet('Candidates').deleteRow(ex._row); }
    else if (ex) sheet('Candidates').getRange(ex._row, 2, 1, 7).setValues([[clean(req.name, 40) || ex.name, clean(req.contact, 60), src, st, dstr(ex.created), today(), clean(req.note, 300)]]);
    else { if (!clean(req.name, 40)) throw new Error('bad_name'); sheet('Candidates').appendRow([newId(), clean(req.name, 40), clean(req.contact, 60), src, st, today(), today(), clean(req.note, 300)]); }
  } else if (owner && a === 'gear') {
    const kind = GEAR_KINDS.indexOf(req.kind) >= 0 ? req.kind : 'other', ex = req.gid ? byId('Gear', 'gid', req.gid) : null;
    const holder = req.holder && findCourier(String(req.holder)) ? String(req.holder) : '';
    if (req.del) { if (ex) sheet('Gear').deleteRow(ex._row); }
    else if (ex) sheet('Gear').getRange(ex._row, 2, 1, 5).setValues([[kind, clean(req.num, 20), holder, holder !== String(ex.holder || '') ? (holder ? today() : '') : dstr(ex.since), clean(req.note, 120)]]);
    else sheet('Gear').appendRow([newId(), kind, clean(req.num, 20), holder, holder ? today() : '', clean(req.note, 120)]);
  } else if (owner && a === 'expense') {
    const ex = req.eid ? byId('Expenses', 'eid', req.eid) : null;
    if (req.del) { if (ex) sheet('Expenses').deleteRow(ex._row); }
    else {
      const amount = num(req.amount, 0, 1000000);
      if (!amount) throw new Error('bad_payment');
      sheet('Expenses').appendRow([newId(), isDate(req.date) ? String(req.date) : today(), EXP_CATS.indexOf(req.cat) >= 0 ? req.cat : 'other', amount, clean(req.note, 120), me]);
    }
  }

  return payload(u, owner);
}

function payload(u, owner) {
  const me = String(u.id), since = shift(today(), -HISTORY_DAYS);
  const cs = rows('Couriers').map(courierOut);
  const es = rows('Entries').map(entryOut).filter(function (e) { return e.date >= since; });
  const ps = rows('Payments').map(payOut).filter(function (p) { return p.date >= since; });
  const st = settings();
  const res = {ok: true, owner: owner, me: {id: me, name: u.first_name || ''}, today: today(), config: {rate: RATE, rateHigh: RATE_HIGH, threshold: THRESHOLD, flow: st.flow, proofRequired: st.proofRequired, weekBonus: st.weekBonus, remind: st.remind, remindHour: st.remindHour, summary: st.summary}};
  const gear = rows('Gear').map(gearOut);
  res.courier = cs.filter(function (c) { return c.id === me; })[0] || null;
  if (owner) {
    res.couriers = cs; res.entries = es; res.payments = ps; res.sheetUrl = ss().getUrl();
    res.candidates = rows('Candidates').map(candOut); res.gear = gear;
    res.expenses = rows('Expenses').map(expOut).filter(function (x) { return x.date >= since; });
    res.notify = (function () { try { return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'tick'; }); } catch (e) { return null; } })();
  } else {
    res.entries = es.filter(function (e) { return e.id === me; });
    res.payments = ps.filter(function (p) { return p.id === me; });
    if (res.courier) delete res.courier.note;
    res.gear = gear.filter(function (g) { return g.holder === me; });
    // місце в команді за тиждень і місяць (без чужих сум)
    const t = today(), mon = shift(t, -(wdOf(t) - 1)), pmon = shift(mon, -7);
    const act = cs.filter(function (c) { return c.active; });
    const place = function (from, to) {
      const sums = act.map(function (c) { return {id: c.id, name: c.name, g: es.filter(function (e) { return e.id === c.id && e.date >= from && e.date <= to; }).reduce(function (a, e) { return a + e.earned; }, 0)}; }).sort(function (a, b) { return b.g - a.g; });
      const i = sums.map(function (x) { return x.id; }).indexOf(me);
      return {pos: i >= 0 && sums[i].g ? i + 1 : 0, of: sums.filter(function (x) { return x.g; }).length, top: sums[0] && sums[0].g ? sums[0].name : ''};
    };
    res.rank = {week: place(mon, t), month: place(t.slice(0, 7) + '-01', t), lastWeek: place(pmon, shift(mon, -1))};
    // кого привів цей курʼєр: тільки імʼя, дата старту, кількість змін і статус бонусу
    res.myRefs = cs.filter(function (c) { return c.ref === me; }).map(function (c) {
      const mine = es.filter(function (e) { return e.id === c.id && e.earned > 0; }).map(function (e) { return e.date; }).sort();
      return {name: c.name, joined: c.joined, first: mine[0] || '', shifts: mine.length, active: c.active, paid: c.refPaid};
    });
  }
  return res;
}
