// Локальний сервер для тестів: віддає index.html і виконує Code.gs з імітацією Google Apps Script.
const http = require('http'), fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const BOT = 'TEST:TOKEN';
const toSigned = buf => Array.from(buf, b => (b > 127 ? b - 256 : b));
const toBuf = arr => Buffer.from(arr.map(b => (b + 256) % 256));

function makeSheet(name) {
  const data = [];
  const sh = {
    name, data,
    appendRow: r => { data.push(r.slice()); },
    getDataRange: () => ({getValues: () => data.map(r => r.slice())}),
    getRange: (a, b, nr, nc) => typeof a === 'string' ? {setNumberFormat: () => {}} : {
      setValues: vals => { vals.forEach((row, i) => row.forEach((v, j) => { data[a - 1 + i][b - 1 + j] = v; })); },
      setValue(v) { data[a - 1][b - 1] = v; return this; },
      setFontWeight: () => {},
    },
    deleteRow: r => { data.splice(r - 1, 1); },
    setFrozenRows: () => {},
  };
  return sh;
}
const book = {sheets: {}, getSheetByName: n => book.sheets[n] || null, insertSheet: n => (book.sheets[n] = makeSheet(n)), getUrl: () => 'https://docs.google.com/spreadsheets/d/test'};
const ctx = {
  SpreadsheetApp: {getActive: () => book},
  Utilities: {
    newBlob: (s, type, name) => (Array.isArray(s) ? {bytes: s, type, name, getBytes: () => s, getContentType: () => type} : {getBytes: () => toSigned(Buffer.from(String(s), 'utf8'))}),
    base64Decode: b => toSigned(Buffer.from(b, 'base64')),
    base64Encode: a => toBuf(a).toString('base64'),
    computeHmacSha256Signature: (value, key) => toSigned(crypto.createHmac('sha256', toBuf(key)).update(toBuf(value)).digest()),
    formatDate: (d, tz, f) => f === 'H' ? String(global.FAKE_HOUR != null ? global.FAKE_HOUR : +new Intl.DateTimeFormat('en-GB', {timeZone: tz, hour: 'numeric', hourCycle: 'h23'}).format(d)) : new Intl.DateTimeFormat('en-CA', {timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit'}).format(d),
    getUuid: () => crypto.randomUUID(),
  },
  ContentService: {createTextOutput: s => ({s, setMimeType() { return this; }}), MimeType: {JSON: 'json'}},
  LockService: {getScriptLock: () => ({waitLock() {}, releaseLock() {}})},
  console, JSON, Date: global.Date,
  PropertiesService: {getScriptProperties: () => ({getProperty: k => (k in PROPS ? PROPS[k] : null), setProperty: (k, v) => { PROPS[k] = String(v); }, getProperties: () => ({...PROPS}), deleteProperty: k => { delete PROPS[k]; }})},
  UrlFetchApp: {fetch: (url, o) => { SENT.push(JSON.parse(o.payload)); return {getResponseCode: () => 200}; }},
  DriveApp: {
    createFolder: n => ({getId: () => 'folder1', createFile: blob => { const id = 'f' + (++FILES.n); FILES[id] = blob; return {getId: () => id}; }}),
    getFolderById: () => ctx.DriveApp.createFolder(),
    getFileById: id => { if (!FILES[id]) throw new Error('nf'); return {getBlob: () => FILES[id], setTrashed: () => { FILES[id].trashed = true; }}; },
  },
  ScriptApp: {getProjectTriggers: () => TRIG.slice(), deleteTrigger: t => { TRIG.splice(TRIG.indexOf(t), 1); }, newTrigger: fn => ({timeBased: () => ({everyHours: () => ({create: () => TRIG.push({getHandlerFunction: () => fn})})})})},
};
const PROPS = {}, SENT = [], FILES = {n: 0}, TRIG = [];
let code = fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8')
  .replace("const BOT_TOKEN = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN') || '';", `const BOT_TOKEN = '${BOT}';`)
  .replace(/const OWNER_IDS = \[[^\]]*\];/, "const OWNER_IDS = ['111', '5186267799'];");
vm.createContext(ctx);
vm.runInContext(code + '\nthis.doPost = doPost; this.doGet = doGet; this.tick = tick; this.setup = setup;', ctx);

// Фальшивий «сьогодні» для тестів: X-Today змінює Date у контексті
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/exec')) {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const out = ctx.doPost({postData: {contents: body}});
      res.writeHead(200, {'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'});
      res.end(out.s);
    });
    return;
  }
  if (req.url.startsWith('/tick')) { const u = new URL(req.url, 'http://x'); global.FAKE_HOUR = +u.searchParams.get('h'); SENT.length = 0; ctx.tick(); global.FAKE_HOUR = null; res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(SENT)); return; }
  if (req.url.startsWith('/setup')) { SENT.length = 0; ctx.setup(); res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify({sent: SENT, trig: TRIG.length})); return; }
  if (req.url.startsWith('/sent')) { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(SENT)); return; }
  if (req.url.startsWith('/dump')) { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(Object.fromEntries(Object.entries(book.sheets).map(([k, v]) => [k, v.data])))); return; }
  const f = path.join(ROOT, req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain'});
  res.end(fs.readFileSync(f));
}).listen(8790, () => console.log('ready'));
