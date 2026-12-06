// End-to-end test: pravi Chromium + lažni Supabase (u memoriji) + statički server sa Vercel CSP zaglavljima.
// Pokretanje:  npm run build && npm run e2e   (traži: npm i --no-save playwright && npx playwright install chromium)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const os = require('os');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const FIX = fs.mkdtempSync(path.join(os.tmpdir(), 'geolock-e2e-'));

// Minimalni PNG enkoder (bez zavisnosti): testne slike se generišu u hodu
function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (w * 3 + 1) + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
fs.writeFileSync(path.join(FIX, 'photo1.png'), makePng(1200, 800, (x) => [x % 255, 120, 255 - (x % 255)]));
fs.writeFileSync(path.join(FIX, 'photo2.png'), makePng(640, 960, () => [200, 50, 50]));
fs.writeFileSync(path.join(FIX, 'izvjestaj.pdf'), '%PDF-1.4 TAJNI-SADRZAJ-DOKUMENTA');
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const SECURITY_HEADERS = Object.fromEntries(vercel.headers[0].headers.map((h) => [h.key, h.value]));
delete SECURITY_HEADERS['Strict-Transport-Security']; // http://localhost

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json' };

function serve(port, withCsp) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const file = path.join(DIST, p);
      if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('nf'); return;
      }
      const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
      if (withCsp) Object.assign(headers, SECURITY_HEADERS);
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    }).listen(port, () => resolve(server));
  });
}

// ---------- Lažni Supabase ----------
const SB = {
  users: new Map(), // email -> {id, password}
  keys: new Map(), // user_id -> row
  locations: new Map(), // id -> row
  objects: new Map(), // path -> Buffer
  log: []
};
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function fakeJwt(user) {
  return `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}
function userObj(u) {
  return { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: new Date().toISOString(),
    app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
}
function parseMultipartFile(buf, contentType) {
  const boundary = '--' + /boundary=(.+)$/.exec(contentType)[1];
  const parts = buf.toString('binary').split(boundary);
  for (const part of parts) {
    if (part.includes('filename=')) {
      const start = part.indexOf('\r\n\r\n') + 4;
      const body = part.slice(start, part.length - 2); // skini završni CRLF
      return Buffer.from(body, 'binary');
    }
  }
  return null;
}

async function installFakeSupabase(context) {
  await context.route('**/*.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': '*' };
    const json = (status, body) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const bytes = (status, buf) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/octet-stream' }, body: buf });

    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const p = url.pathname;
    SB.log.push(`${req.method()} ${p}${url.search}`.slice(0, 160));

    // ----- Auth -----
    if (p === '/auth/v1/token') {
      const body = JSON.parse(req.postData() || '{}');
      if (url.searchParams.get('grant_type') === 'password') {
        const u = SB.users.get(String(body.email).toLowerCase());
        if (!u || u.password !== body.password) return json(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return json(200, { access_token: fakeJwt(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r-' + u.id, user: userObj(u) });
      }
      const u = [...SB.users.values()].find((x) => 'r-' + x.id === body.refresh_token);
      if (!u) return json(400, { msg: 'bad refresh' });
      return json(200, { access_token: fakeJwt(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r-' + u.id, user: userObj(u) });
    }
    if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (p === '/auth/v1/user') {
      const auth = (req.headers().authorization || '').replace('Bearer ', '');
      const sub = JSON.parse(Buffer.from(auth.split('.')[1] || 'e30', 'base64url').toString()).sub;
      const u = [...SB.users.values()].find((x) => x.id === sub);
      return u ? json(200, userObj(u)) : json(401, { msg: 'no' });
    }

    // ----- REST -----
    const table = /^\/rest\/v1\/(\w+)/.exec(p)?.[1];
    if (table) {
      const store = table === 'user_keys' ? SB.keys : SB.locations;
      const keyField = table === 'user_keys' ? 'user_id' : 'id';
      const eq = (name) => { const v = url.searchParams.get(name); return v?.startsWith('eq.') ? v.slice(3) : null; };
      if (req.method() === 'GET') {
        let rows = [...store.values()];
        if (eq('user_id')) rows = rows.filter((r) => r.user_id === eq('user_id'));
        rows.sort((a, b) => String(a[keyField]).localeCompare(String(b[keyField])));
        const off = Number(url.searchParams.get('offset') || 0);
        const lim = url.searchParams.get('limit');
        if (lim) rows = rows.slice(off, off + Number(lim));
        return json(200, rows);
      }
      if (req.method() === 'POST') {
        const body = JSON.parse(req.postData());
        for (const row of Array.isArray(body) ? body : [body]) store.set(String(row[keyField]), { ...row });
        return route.fulfill({ status: 201, headers: cors, body: '' });
      }
      if (req.method() === 'DELETE') {
        for (const [k, r] of [...store]) {
          if ((eq('id') === null || r.id === eq('id')) && (eq('user_id') === null || r.user_id === eq('user_id')) && (eq('id') !== null || eq('user_id') !== null)) store.delete(k);
        }
        return route.fulfill({ status: 204, headers: cors });
      }
    }

    // ----- Storage -----
    const m = /^\/storage\/v1\/object\/(?:authenticated\/|list\/)?location-images\/?(.*)$/.exec(p);
    if (p.startsWith('/storage/v1/object/list/')) {
      const { prefix } = JSON.parse(req.postData() || '{}');
      const seen = new Map();
      for (const key of SB.objects.keys()) {
        if (!key.startsWith(prefix + '/')) continue;
        const rest = key.slice(prefix.length + 1).split('/');
        seen.set(rest[0], rest.length > 1 ? null : key);
      }
      return json(200, [...seen].map(([name, id]) => ({ name, id })));
    }
    if (m) {
      const objPath = decodeURIComponent(m[1]);
      if (req.method() === 'POST' || req.method() === 'PUT') {
        const file = parseMultipartFile(req.postDataBuffer(), req.headers()['content-type']);
        SB.objects.set(objPath, file);
        return json(200, { Key: `location-images/${objPath}`, Id: 'x' });
      }
      if (req.method() === 'GET') return SB.objects.has(objPath) ? bytes(200, SB.objects.get(objPath)) : json(404, { error: 'not_found' });
      if (req.method() === 'DELETE') {
        const { prefixes } = JSON.parse(req.postData() || '{}');
        for (const x of prefixes || []) SB.objects.delete(x);
        return json(200, []);
      }
    }
    SB.log.push('!! NEPOZNAT ZAHTJEV ' + req.method() + ' ' + p);
    return json(404, { error: 'unhandled', path: p });
  });

  // Tile serveri nisu dostupni iz sandboxa: vrati 1x1 PNG
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await context.route(/tile\.openstreetmap\.org|arcgisonline\.com/, (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' }, body: PNG }));
  await context.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '[]' }));
}

// ---------- Pomoćno ----------
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗ FAIL'} ${name}${!ok && detail ? '  →  ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 12000, step = 100) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return true; await sleep(step); }
  return false;
}

async function newDevice(browser, baseUrl, { geolocation } = {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block', permissions: geolocation ? ['geolocation'] : [], geolocation, viewport: { width: 1280, height: 900 }, acceptDownloads: true
  });
  await installFakeSupabase(context);
  const page = await context.newPage();
  const problems = { console: [], csp: [], pageerrors: [] };
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on('console', (m) => { if (m.type() === 'error') problems.console.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => problems.pageerrors.push(String(e).slice(0, 200)));
  await page.goto(baseUrl);
  return { context, page, problems };
}

const toastText = (page) => page.locator('#toastNotification').innerText();
const isLocked = (page) => page.evaluate(() => document.getElementById('appMain').classList.contains('locked'));
async function loginFlow(page, email, password, { expectRecoveryKey = false } = {}) {
  await page.waitForSelector('#authModal.open');
  await page.fill('#authEmail', email);
  await page.fill('#authPassword', password);
  await page.click('#authSubmitBtn');
  let recovery = null;
  if (expectRecoveryKey) {
    await page.waitForSelector('#dialogModal.open', { timeout: 15000 });
    recovery = await page.inputValue('#dialogReadonly');
    await page.check('#dialogCheck');
    await page.click('#dialogOk');
  }
  const okUnlocked = await until(async () => !(await isLocked(page)), 15000);
  if (!okUnlocked) {
    console.log('   [DIJAGNOSTIKA] loginFlow nije otključao. toast=', JSON.stringify(await toastText(page)),
      ' dialogOpen=', await page.evaluate(() => document.getElementById('dialogModal').classList.contains('open')),
      ' dialogTitle=', await page.innerText('#dialogTitle').catch(() => ''));
  }
  return recovery;
}
async function unlockFlow(page, password) {
  await page.waitForSelector('#authModal.open');
  await page.fill('#authPassword', password);
  await page.click('#authSubmitBtn');
  return until(async () => !(await isLocked(page)), 15000);
}

(async () => {
  const csp = await serve(4173, true);
  const nocsp = await serve(4174, false);
  const browser = await chromium.launch();
  const EMAIL = 'teren@primjer.ba';
  const PASS = 'Jaka-Lozinka-2026';
  SB.users.set(EMAIL, { id: '11111111-1111-4111-8111-111111111111', email: EMAIL, password: PASS });
  const UID = SB.users.get(EMAIL).id;

  console.log('\n[1] Pokretanje i zaključano stanje');
  const A = await newDevice(browser, 'http://localhost:4173/', { geolocation: { latitude: 43.8563, longitude: 18.4131, accuracy: 5 } });
  let page = A.page;
  await page.waitForSelector('#authModal.open');
  check('modal za prijavu je otvoren pri prvom pokretanju', true);
  check('sadržaj je zaključan (inert + blur)', await isLocked(page) && await page.evaluate(() => document.getElementById('appMain').inert));
  check('modal se ne može zatvoriti Escapeom dok je zaključano', await (async () => { await page.keyboard.press('Escape'); return page.evaluate(() => document.getElementById('authModal').classList.contains('open')); })());

  console.log('\n[2] Pogrešna lozinka');
  await page.fill('#authEmail', EMAIL);
  await page.fill('#authPassword', 'pogresna');
  await page.click('#authSubmitBtn');
  await until(async () => /Pogrešan/.test(await toastText(page)), 5000);
  check('pogrešna lozinka prikazuje poruku', /Pogrešan email ili lozinka/.test(await toastText(page)), await toastText(page));
  check('i dalje zaključano', await isLocked(page));
  check('u localStorage nema ključa nakon neuspjele prijave (bug 1.2)', await page.evaluate(() => !localStorage.getItem('terenska_secret_key') && !localStorage.getItem('geolock_keyring_v1')));

  console.log('\n[3] Prva prijava: kreiranje ključa + recovery ključ');
  const recovery = await loginFlow(page, EMAIL, PASS, { expectRecoveryKey: true });
  check('recovery ključ je prikazan u formatu XXXX-XXXX-…', /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/.test(recovery || ''), String(recovery));
  check('aplikacija je otključana', !(await isLocked(page)));
  const keyRow = SB.keys.get(UID);
  check('server ima wrapped_dek (v1:) i recovery_wrapped_dek', keyRow && keyRow.wrapped_dek.startsWith('v1:') && keyRow.recovery_wrapped_dek.startsWith('v1:'));
  check('PBKDF2 iteracije na serveru ≥ 600000', keyRow && keyRow.iterations >= 600000, keyRow && String(keyRow.iterations));
  const ls = await page.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage))));
  check('localStorage ne sadrži nezaštićen ključ (terenska_secret_key / bio_vault_key)', !/terenska_secret_key|bio_vault_key/.test(ls));
  check('lozinka nije nigdje u localStorage', !ls.includes(PASS));

  console.log('\n[4] GPS (watchPosition, preciznost)');
  await page.click('#gpsBtn');
  await until(async () => (await page.inputValue('#lat')) !== '', 8000);
  check('GPS popunjava Lat/Lng', (await page.inputValue('#lat')).startsWith('43.8563'), await page.inputValue('#lat'));
  check('MGRS se popunjava iz GPS-a', /^34T/.test(await page.inputValue('#mgrsInput')), await page.inputValue('#mgrsInput'));
  check('status prikazuje preciznost', /preciznost|5 m/i.test(await page.innerText('#gpsStatus')), await page.innerText('#gpsStatus'));

  console.log('\n[5] Dodavanje lokacije sa slikom i dokumentom');
  await page.fill('#title', 'Tajni naslov terena');
  await page.fill('#description', 'Tajni opis lokacije');
  await page.setInputFiles('#imageInput', path.join(FIX, 'photo1.png'));
  await page.setInputFiles('#documentInput', path.join(FIX, 'izvjestaj.pdf'));
  await page.click('#locationForm button[type=submit]');
  await until(async () => /sačuvana/.test(await toastText(page)), 8000);
  check('toast potvrđuje spremanje', /sačuvana/.test(await toastText(page)), await toastText(page));
  check('broj u tabu = 1', (await page.innerText('#tab-count')) === '1');
  check('forma je resetovana', (await page.inputValue('#title')) === '');

  console.log('\n[6] Sinhronizacija: šta server stvarno vidi');
  const synced = await until(() => SB.locations.size === 1 && SB.objects.size === 2, 15000);
  check('lokacija i 2 fajla su na serveru', synced, `rows=${SB.locations.size} objects=${SB.objects.size}`);
  const row = [...SB.locations.values()][0];
  const rowDump = JSON.stringify(row);
  check('server NE vidi naslov u plain tekstu', !rowDump.includes('Tajni naslov'));
  check('server NE vidi opis u plain tekstu', !rowDump.includes('Tajni opis'));
  check('server NE vidi koordinate (43.85)', !rowDump.includes('43.85'));
  check('polja su AES-GCM šifrati (v1:)', ['title', 'description', 'lat', 'lng', 'meta'].every((k) => String(row[k]).startsWith('v1:')), rowDump.slice(0, 200));
  check('id je UUID', /^[0-9a-f-]{36}$/.test(row.id), row.id);
  check('putanje u storage-u su stabilne <uid>/<lokacija>/<medij>.enc', row.images_urls.every((u) => new RegExp(`^${UID}/${row.id}/[0-9a-f-]{36}\\.enc$`).test(u)), JSON.stringify(row.images_urls));
  const objs = [...SB.objects.values()];
  check('fajlovi u storage-u NE sadrže PNG zaglavlje', objs.every((b) => !b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))));
  check('dokument u storage-u ne sadrži izvorni tekst', objs.every((b) => !b.toString('latin1').includes('TAJNI-SADRZAJ')));
  check('zapis lokalno označen kao sinhronizovan (☁️)', await until(async () => (await page.evaluate(() => document.getElementById('syncStatus').textContent)).includes('Sinhronizovano'), 8000), await page.innerText('#syncStatus'));
  const uploadsBefore = SB.log.filter((l) => l.startsWith('POST /storage')).length;

  console.log('\n[7] Lista, detalji, slike');
  await page.click('#tabListBtn');
  await page.waitForSelector('#gridContainer .card');
  check('kartica je prikazana', (await page.locator('#gridContainer .card').count()) === 1);
  check('kartica prikazuje naslov', (await page.innerText('#gridContainer .card-title')).includes('Tajni naslov terena'));
  check('thumbnail se učitava (dešifrovan Blob)', await until(() => page.evaluate(() => { const i = document.querySelector('.card-thumb'); return i && i.naturalWidth > 0; }), 8000));
  await page.click('#gridContainer .card');
  await page.waitForSelector('#detailsModal.open');
  check('detalji prikazuju MGRS', /MGRS: 34T/.test(await page.innerText('#modalCoords')), await page.innerText('#modalCoords'));
  check('detalji prikazuju preciznost GPS-a', /±5 m/.test(await page.innerText('#modalCoords')), await page.innerText('#modalCoords'));
  check('slika u galeriji se učitava', await until(() => page.evaluate(() => { const i = document.querySelector('#modalGallery img'); return i && i.naturalWidth > 0; }), 8000));
  const imgSize = await page.evaluate(() => { const i = document.querySelector('#modalGallery img'); return [i.naturalWidth, i.naturalHeight]; });
  check('slika je kompresovana na ≤1600 px širine uz očuvan omjer', imgSize[0] === 1200 && imgSize[1] === 800, JSON.stringify(imgSize));
  check('dokument je naveden', (await page.locator('.doc-card').count()) === 1);

  console.log('\n[8] Lightbox');
  await page.click('#modalGallery img');
  check('lightbox se otvara (bez document.write)', await page.evaluate(() => document.getElementById('lightboxModal').classList.contains('open') && !!document.getElementById('lightboxImg').src));
  await page.keyboard.press('Escape');
  check('Esc zatvara lightbox', await page.evaluate(() => !document.getElementById('lightboxModal').classList.contains('open')));

  console.log('\n[9] REGRESIJA bug 1.1: izmjena ne smije obrisati priloge');
  await page.click('#modalEditBtn');
  await page.waitForSelector('#editModal.open');
  check('edit modal prikazuje postojeću sliku', await until(async () => (await page.locator('#editExistingGallery img').count()) === 1, 3000));
  check('edit modal prikazuje postojeći dokument', (await page.locator('.edit-doc-row').count()) === 1);
  await page.fill('#editTitle', 'Izmijenjen naslov');
  await page.setInputFiles('#editNewImages', path.join(FIX, 'photo2.png'));
  await page.click('#editForm button[type=submit]');
  await until(async () => /Izmjena sačuvana/.test(await toastText(page)), 8000);
  check('izmjena je sačuvana', /Izmjena sačuvana/.test(await toastText(page)), await toastText(page));
  await until(async () => (await page.locator('#gridContainer .card-title').innerText()).includes('Izmijenjen'), 5000);
  await page.click('#gridContainer .card');
  await page.waitForSelector('#detailsModal.open');
  check('nakon izmjene: 2 slike (stara + nova)', await until(async () => (await page.locator('#modalGallery img').count()) === 2, 4000), String(await page.locator('#modalGallery img').count()));
  check('nakon izmjene: dokument je ZADRŽAN', (await page.locator('.doc-card').count()) === 1);
  check('nakon izmjene: obje slike se učitavaju', await until(() => page.evaluate(() => [...document.querySelectorAll('#modalGallery img')].every((i) => i.naturalWidth > 0)), 6000));
  await until(() => SB.locations.size === 1 && String([...SB.locations.values()][0].images_urls.length) === '2', 12000);
  check('izmjena je poslana na server sa 2 slike', [...SB.locations.values()][0].images_urls.length === 2);
  const postsAfter = SB.log.filter((l) => l.startsWith('POST /storage')).length;
  check('izmjena je poslala SAMO novi medij (ne ponovo sve)', postsAfter - uploadsBefore === 1, `novi uploadi: ${postsAfter - uploadsBefore}`);

  console.log('\n[10] Izvoz: DOCX i CSV');
  const [docx] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('#modalDocxBtn')]);
  const docxPath = path.join(FIX, 'out.docx');
  await docx.saveAs(docxPath);
  const docxBuf = fs.readFileSync(docxPath);
  check('DOCX je generisan (ZIP "PK" zaglavlje)', docxBuf.length > 1000 && docxBuf.subarray(0, 2).toString() === 'PK', `size=${docxBuf.length}`);
  check('DOCX ime fajla je sigurno', /^Izvjestaj_[\w.-]+\.docx$/.test(docx.suggestedFilename()), docx.suggestedFilename());
  await page.keyboard.press('Escape');

  console.log('\n[11] Zaključavanje i otključavanje');
  await page.click('#lockBtn');
  await page.waitForSelector('#authModal.open');
  check('zaključano: lista je prazna', (await page.locator('#gridContainer .card').count()) === 0 && (await page.innerText('#tab-count')) === '0');
  check('zaključano: modal pokazuje email računa', /teren@primjer\.ba/.test(await page.innerText('#authHint')));
  await page.fill('#authPassword', 'kriva-lozinka-123');
  await page.click('#authSubmitBtn');
  await until(async () => /Pogrešna lozinka/.test(await toastText(page)), 6000);
  check('pogrešna lozinka pri otključavanju ostaje zaključano', await isLocked(page) && /Pogrešna lozinka/.test(await toastText(page)), await toastText(page));
  check('otključavanje ispravnom lozinkom', await unlockFlow(page, PASS));
  await page.click('#tabListBtn');
  check('podaci su ponovo vidljivi', await until(async () => (await page.locator('#gridContainer .card').count()) === 1, 5000));

  console.log('\n[12] Osvježavanje stranice (ključ je samo u memoriji)');
  await page.reload();
  await page.waitForSelector('#authModal.open');
  check('nakon reloada je zaključano (ključ nije u storage-u)', await isLocked(page));
  check('sesija je zapamćena (traži samo lozinku)', await page.locator('#authEmailGroup').isHidden());
  check('otključavanje nakon reloada', await unlockFlow(page, PASS));
  await page.click('#tabListBtn');
  check('podaci iz IndexedDB-a su sačuvani', await until(async () => (await page.locator('#gridContainer .card').count()) === 1, 5000));

  console.log('\n[13] Drugi uređaj: isti račun, cloud ključ, lazy preuzimanje medija');
  const B = await newDevice(browser, 'http://localhost:4173/');
  await loginFlow(B.page, EMAIL, PASS); // bez recovery dijaloga: ključ već postoji u cloudu
  await B.page.click('#tabListBtn');
  check('uređaj B dešifruje podatke sa clouda', await until(async () => (await B.page.locator('#gridContainer .card').count()) === 1, 15000));
  check('uređaj B vidi ispravan (dešifrovan) naslov', (await B.page.innerText('#gridContainer .card-title')).includes('Izmijenjen naslov'));
  check('uređaj B učitava sliku preuzetu sa clouda', await until(() => B.page.evaluate(() => { const i = document.querySelector('.card-thumb'); return i && i.naturalWidth > 0; }), 12000));
  await B.page.click('#gridContainer .card');
  await B.page.waitForSelector('#detailsModal.open');
  check('uređaj B: obje slike dostupne', await until(() => B.page.evaluate(() => { const a = [...document.querySelectorAll('#modalGallery img')]; return a.length === 2 && a.every((i) => i.naturalWidth > 0); }), 12000));
  await B.page.keyboard.press('Escape');

  console.log('\n[14] Brisanje propagira u storage i na drugi uređaj');
  await page.click('#gridContainer .card');
  await page.waitForSelector('#detailsModal.open');
  await page.click('#modalDeleteBtn');
  await page.waitForSelector('#dialogModal.open');
  await page.click('#dialogOk');
  await until(() => SB.locations.size === 0, 12000);
  check('red je obrisan na serveru', SB.locations.size === 0);
  check('fajlovi su obrisani iz storage-a (nema siročadi)', await until(() => SB.objects.size === 0, 12000), `preostalo: ${SB.objects.size}`);
  await B.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await B.page.evaluate(async () => { /* sync se pokreće na 'online' sa 30 s ograničenjem; forsiraj reload */ });
  await B.page.reload();
  await unlockFlow(B.page, PASS);
  await B.page.click('#tabListBtn');
  check('uređaj B više ne prikazuje obrisanu lokaciju', await until(async () => (await B.page.locator('#gridContainer .card').count()) === 0, 12000));

  console.log('\n[15] Promjena lozinke zadržava čitljivost podataka');
  // nova lokacija prije promjene lozinke
  await page.click('#tabMapBtn');
  await page.fill('#lat', '44.1'); await page.fill('#lng', '17.9'); await page.fill('#title', 'Prije promjene lozinke');
  await page.click('#locationForm button[type=submit]');
  await until(() => SB.locations.size === 1, 10000);
  await page.click('#securityBtn');
  await page.waitForSelector('#securityModal.open');
  await page.click('#changePasswordBtn');
  await page.waitForSelector('#dialogModal.open');
  await page.fill('#dialogInput', PASS); await page.click('#dialogOk');
  await sleep(300);
  await page.waitForSelector('#dialogModal.open');
  const NEWPASS = 'Nova-Lozinka-2027!';
  await page.fill('#dialogInput', NEWPASS);
  SB.users.get(EMAIL).password = NEWPASS; // lažni server prihvata novu lozinku (updateUser je mrežni poziv)
  await page.route('**/auth/v1/user', async (r) => {
    if (r.request().method() === 'PUT') return r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ id: UID, email: EMAIL, aud: 'authenticated' }) });
    return r.fallback();
  });
  await page.click('#dialogOk');
  await until(async () => /Lozinka je promijenjena/.test(await toastText(page)), 10000);
  check('lozinka promijenjena', /Lozinka je promijenjena/.test(await toastText(page)), await toastText(page));
  check('server ima novi wrapped_dek', SB.keys.get(UID).wrapped_dek !== keyRow.wrapped_dek);
  await page.keyboard.press('Escape');
  const C = await newDevice(browser, 'http://localhost:4173/');
  await loginFlow(C.page, EMAIL, NEWPASS);
  await C.page.click('#tabListBtn');
  check('uređaj C: novom lozinkom čita podatke šifrovane PRIJE promjene', await until(async () => (await C.page.locator('#gridContainer .card-title').allInnerTexts()).some((t) => t.includes('Prije promjene lozinke')), 15000));

  console.log('\n[16] Recovery ključ (zaboravljena lozinka)');
  const D = await newDevice(browser, 'http://localhost:4173/');
  // simuliraj reset lozinke: server ima novu lozinku, ali keyring je omotan starom -> recovery tok
  const rec = SB.keys.get(UID);
  const CORRUPTED = 'v1:' + Buffer.alloc(60).toString('base64');
  SB.keys.set(UID, { ...rec, wrapped_dek: CORRUPTED }); // pokvari password-wrap
  await D.page.waitForSelector('#authModal.open');
  await D.page.fill('#authEmail', EMAIL); await D.page.fill('#authPassword', NEWPASS); await D.page.click('#authSubmitBtn');
  await D.page.waitForSelector('#dialogModal.open', { timeout: 15000 });
  check('traži se recovery ključ', /recovery ključ/i.test(await D.page.innerText('#dialogTitle')), await D.page.innerText('#dialogTitle'));
  await D.page.fill('#dialogInput', recovery.toLowerCase());
  await D.page.click('#dialogOk');
  check('recovery ključ otključava podatke', await until(async () => !(await isLocked(D.page)), 15000));
  await D.page.click('#tabListBtn');
  check('podaci su čitljivi nakon recovery-ja', await until(async () => (await D.page.locator('#gridContainer .card').count()) === 1, 12000));
  check('keyring ponovo omotan (server ima ispravan wrapped_dek)', SB.keys.get(UID).wrapped_dek.startsWith('v1:') && SB.keys.get(UID).wrapped_dek !== CORRUPTED);

  console.log('\n[17] CSV izvoz: escaping i formula injection');
  await page.click('#tabMapBtn');
  await page.fill('#lat', '44'); await page.fill('#lng', '18'); await page.fill('#title', '=HYPERLINK("http://zlo.ba","klik")');
  await page.fill('#description', 'sa "navodnicima", zarezom');
  await page.click('#locationForm button[type=submit]');
  await until(async () => (await page.innerText('#tab-count')) === '2', 6000);
  await page.click('#tabListBtn');
  const [csvDl] = await Promise.all([page.waitForEvent('download'), page.click('#exportCsvBtn')]);
  const csvPath = path.join(FIX, 'out.csv'); await csvDl.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  check('CSV ima BOM za Excel', csv.charCodeAt(0) === 0xFEFF);
  check('formula u naslovu je neutralizirana', csv.includes(`"'=HYPERLINK(`) && !/,"=HYPERLINK/.test(csv), csv.slice(0, 300));
  check('navodnici su udvostručeni', csv.includes('sa ""navodnicima"", zarezom'));

  console.log('\n[18] Odjava: lokalni podaci ostaju šifrovani, ključ nestaje');
  await page.click('#authBtn');
  await page.waitForSelector('#dialogModal.open');
  await page.click('#dialogOk');
  await page.waitForSelector('#authModal.open');
  check('nakon odjave je zaključano', await isLocked(page));
  const keyringLeft = await page.evaluate(() => localStorage.getItem('geolock_keyring_v1'));
  check('lokalni keyring je omotan (nema sirovog ključa)', keyringLeft && !/"dek"|rawKey/.test(keyringLeft) && JSON.parse(keyringLeft).wrappedPassword.startsWith('v1:'));
  const dbDump = await page.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open('GeoLockDB');
    open.onsuccess = () => {
      const tx = open.result.transaction('locations');
      tx.objectStore('locations').getAll().onsuccess = (e) => resolve(JSON.stringify(e.target.result));
    };
  }));
  check('IndexedDB nakon odjave ne sadrži čitljive podatke', !dbDump.includes('HYPERLINK') && !dbDump.includes('Prije promjene') && dbDump.includes('v1:'));

  console.log('\n[19] CSP i greške u konzoli');
  for (const [name, dev] of [['A', A], ['B', B], ['C', C], ['D', D]]) {
    const v = await dev.page.evaluate(() => window.__csp).catch(() => []);
    check(`uređaj ${name}: nema CSP povreda`, v.length === 0, JSON.stringify(v));
  }
  const allConsole = [...A.problems.console, ...B.problems.console, ...C.problems.console, ...D.problems.console]
    .filter((t) => !/status of 400/.test(t)); // 400 = namjerno pogrešne lozinke u testu
  check('nema grešaka u konzoli', allConsole.length === 0, allConsole.slice(0, 4).join(' | '));
  const pe = [...A.problems.pageerrors, ...B.problems.pageerrors, ...C.problems.pageerrors, ...D.problems.pageerrors];
  check('nema neuhvaćenih izuzetaka', pe.length === 0, pe.slice(0, 3).join(' | '));
  check('nema nepoznatih zahtjeva prema lažnom backendu', !SB.log.some((l) => l.startsWith('!!')), SB.log.filter((l) => l.startsWith('!!')).join(' | '));

  console.log('\n[20] XSS (server BEZ CSP, da se testira sam kod)');
  const X = await newDevice(browser, 'http://localhost:4174/', { geolocation: { latitude: 44, longitude: 18, accuracy: 5 } });
  await unlockFlow(X.page, NEWPASS).catch(() => {});
  if (await isLocked(X.page)) { await X.page.fill('#authEmail', EMAIL).catch(() => {}); await loginFlow(X.page, EMAIL, NEWPASS); }
  await X.page.fill('#lat', '44.2'); await X.page.fill('#lng', '17.8');
  await X.page.fill('#title', '<img src=x onerror="window.__xss=1">');
  await X.page.fill('#description', '<svg onload="window.__xss=2">');
  await X.page.click('#locationForm button[type=submit]');
  await until(async () => (await X.page.innerText('#tab-count')) !== '0', 6000);
  await X.page.click('#tabListBtn');
  await sleep(500);
  await X.page.click('#tabMapBtn');
  await sleep(400);
  await X.page.locator('.leaflet-marker-icon').first().click({ force: true }).catch(() => {});
  await sleep(600);
  check('XSS u naslovu/opisu (popup mape, lista) se NE izvršava', (await X.page.evaluate(() => window.__xss)) === undefined);
  check('naslov se prikazuje kao tekst', await X.page.evaluate(() => document.getElementById('gridContainer').textContent.includes('<img src=x')));

  await browser.close(); csp.close(); nocsp.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== ${results.length - failed.length}/${results.length} provjera prošlo ====`);
  if (failed.length) { console.log('PALO:'); failed.forEach((f) => console.log(' -', f.name, '|', f.detail)); }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('E2E pad:', e); process.exit(2); });
