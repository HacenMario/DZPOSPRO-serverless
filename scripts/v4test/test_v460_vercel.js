/* ============================================================
 * scripts/v4test/test_v460_vercel.js
 * ------------------------------------------------------------
 * v4.6 — Vercel Serverless migration test suite.
 *
 * A) SERVERLESS mode (process.env.VERCEL=1, in-process):
 *    • requiring backend/server.js must NOT listen / attach socket.io / start crons
 *    • api/index.js-style handler: app.dzposDbReady awaited then app(req,res)
 *    • HTTP: /api/health, auth, product create WITH image upload (multipart)
 *      → GridFS persistence → GET /uploads/<file> streams identical bytes
 *    • product delete cleans GridFS
 *    • logger writes NO log files in serverless mode
 * B) STANDALONE mode (spawn node backend/server.js, no VERCEL):
 *    • boots + listens on PORT (socket.io + crons path) — local behaviour intact
 * C) Static deployment checks: vercel.json, api/index.js, analytics tags ×3
 *    html, config.js Railway-free same-origin, socket.js reconnect cap,
 *    nixpacks.toml gone, versions = 4.6.0
 * ============================================================ */
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..', '..');
const req2 = (m) => require(path.join(ROOT, 'node_modules', m));

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
    if (cond) { PASS++; console.log(`  ✓ ${name}`); }
    else { FAIL++; console.log(`  ✗ FAIL: ${name}${extra !== undefined ? ' — ' + String(extra).slice(0, 300) : ''}`); }
}

(async () => {
    console.log('════ v4.6.0 Vercel Serverless — test suite ════');

    // ---------- C) static checks first (no DB needed) ----------
    console.log('\n— فحوصات النشر الثابتة —');
    const vjson = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    ok('vercel.json صالح ويعرّف دالة api/index.js', vjson.builds.some(b => b.src === 'api/index.js' && b.use === '@vercel/node'));
    ok('vercel.json يقدم frontend/** كملفات ثابتة', vjson.builds.some(b => b.src === 'frontend/**' && b.use === '@vercel/static'));
    const routes = JSON.stringify(vjson.routes);
    ok('routes تغطي /api و /uploads', routes.includes('/api/(.*)') && routes.includes('/uploads/(.*)'));
    ok('api/index.js موجود ويستدعي backend/server', fs.existsSync(path.join(ROOT, 'api', 'index.js')) && fs.readFileSync(path.join(ROOT, 'api', 'index.js'), 'utf8').includes("require('../backend/server')"));
    for (const h of ['index.html', 'dashboard.html', 'register.html']) {
        const html = fs.readFileSync(path.join(ROOT, 'frontend', h), 'utf8');
        ok(`التحليلات في ${h} (insights + speed-insights)`, html.includes('/_vercel/insights/script.js') && html.includes('/_vercel/speed-insights/script.js'));
    }
    const cfg = fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'config.js'), 'utf8');
    ok('config.js بلا مرشحين Railway', !cfg.includes('railway.app') || cfg.split("var CANDIDATES = [")[1].split(']')[0].trim() === '');
    ok('config.js يعتمد same-origin أولاً', cfg.includes("list.push('')") && cfg.includes("return stripSlash(location.origin || '')"));
    ok('socket.js سقف إعادة المحاولة', fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'socket.js'), 'utf8').includes('reconnectionAttempts: 10'));
    ok('nixpacks.toml (Railway) محذوف', !fs.existsSync(path.join(ROOT, 'nixpacks.toml')));
    ok('VERCEL_DEPLOYMENT.md موجود', fs.existsSync(path.join(ROOT, 'VERCEL_DEPLOYMENT.md')));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const bpkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'backend', 'package.json'), 'utf8'));
    ok('الإصدار 4.6.0 (package.json ×2 + sw + config)', pkg.version === '4.6.1' && bpkg.version === '4.6.1'
        && fs.readFileSync(path.join(ROOT, 'frontend', 'sw.js'), 'utf8').includes("VERSION = 'v4.6.1'")
        && fs.readFileSync(path.join(ROOT, 'frontend', 'js', 'config.js'), 'utf8').includes("DZPOS_VERSION = '4.6.1'"));

    // ---------- A) serverless mode ----------
    console.log('\n— الوضع السيرفرلِس (VERCEL=1) —');
    const logsDir = path.join(ROOT, 'logs');
    const logsExistedBefore = fs.existsSync(logsDir);

    const { MongoMemoryServer } = req2('mongodb-memory-server');
    process.env.VERCEL = '1';
    process.env.JWT_SECRET = 'v460-test-secret';
    process.env.NODE_ENV = 'production';
    const mongod = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongod.getUri('dzpos_test');

    const app = require(path.join(ROOT, 'backend', 'server'));
    ok('الاستيراد لا يشغّل listen (dzposServerless=true)', app.dzposServerless === true);
    await app.dzposDbReady;

    const mongoose = req2('mongoose');
    const User = require(path.join(ROOT, 'backend', 'models', 'User'));
    const jwt = req2('jsonwebtoken');
    const superU = await User.create({ name: 'Platform', email: 'platform@dz.test', password: 'Secret123!', role: 'superadmin' });
    const token = jwt.sign({ id: superU._id }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (p, opts = {}) => fetch(base + p, opts);

    let r = await get('/api/health');
    let j = await r.json();
    ok('GET /api/health يعمل في الوضع السيرفرلِس', j.success === true && j.data.db === 'connected', JSON.stringify(j));

    r = await get('/api/products', { headers: { Authorization: 'Bearer ' + token } });
    j = await r.json();
    ok('قائمة المنتجات (مصادقة JWT) تعمل', j.success === true, JSON.stringify(j).slice(0, 120));

    // --- multipart upload → GridFS ---
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'); // 1×1 PNG
    const fd = new FormData();
    fd.append('name', 'إطار 195/65 R15');
    fd.append('price', '7500');
    fd.append('stock', '8');
    fd.append('images', new Blob([png], { type: 'image/png' }), 'tire.png');
    r = await get('/api/products', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    j = await r.json();
    const created = j && j.data && j.data.product;
    ok('POST /api/products (multipart + صورة) → 201', r.status === 201 && !!created, JSON.stringify(j).slice(0, 200));
    const imgUrl = created && created.images && created.images[0];
    ok('رابط الصورة بالشكل /uploads/<name>', !!imgUrl && imgUrl.startsWith('/uploads/'), imgUrl);

    r = await get(imgUrl);
    const buf = Buffer.from(await r.arrayBuffer());
    ok('GET /uploads/<name> يبث الصورة من GridFS بنفس البايتات', r.status === 200 && r.headers.get('content-type') === 'image/png' && buf.equals(png), `status=${r.status} ct=${r.headers.get('content-type')} len=${buf.length}`);

    const db = mongoose.connection.db;
    const gridCount = await db.collection('dzpos_uploads.files').countDocuments();
    ok('الملف محفوظ فعلياً في GridFS (dzpos_uploads)', gridCount === 1, gridCount);

    // --- delete product → GridFS cleaned ---
    r = await get('/api/products/' + created._id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    ok('حذف المنتج → 200', r.status === 200, r.status);
    const gridCountAfter = await db.collection('dzpos_uploads.files').countDocuments();
    ok('حذف المنتج ينظف صورة GridFS', gridCountAfter === 0, gridCountAfter);

    ok('لا مجلد logs في وضع السيرفرلِس', logsExistedBefore || !fs.existsSync(logsDir));
    server.close();

    // ---------- B) standalone mode ----------
    console.log('\n— الوضع المستقل (standalone spawn) —');
    const child = spawn(process.execPath, ['backend/server.js'], {
        cwd: ROOT,
        env: { ...process.env, VERCEL: '', MONGO_URI: mongod.getUri('dzpos_standalone'), PORT: '4123', JWT_SECRET: 'v460-test-secret' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let standaloneLog = '';
    child.stdout.on('data', (d) => { standaloneLog += d; });
    child.stderr.on('data', (d) => { standaloneLog += d; });

    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
        await new Promise(res => setTimeout(res, 500));
        try {
            const rr = await fetch('http://127.0.0.1:4123/api/health');
            const jj = await rr.json();
            up = jj.success === true;
        } catch (_) { /* not up yet */ }
    }
    ok('standalone: node backend/server.js يستمع ويجيب /api/health', up, standaloneLog.slice(-200));
    ok('standalone: لا dzposServerless (وضع HTTP كامل)', !standaloneLog.includes('dzposServerless') && standaloneLog.includes('listening on port 4123'), standaloneLog.slice(-200));
    child.kill('SIGTERM');
    await new Promise(res => setTimeout(res, 800));
    try { child.kill('SIGKILL'); } catch (_) {}

    // cleanup artifacts created by the standalone run
    for (const d of [path.join(ROOT, 'logs'), path.join(ROOT, 'backups')]) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }

    console.log(`\n════ النتيجة: ${PASS} نجح / ${FAIL} فشل ════`);
    await mongoose.disconnect();
    await mongod.stop();
    process.exit(FAIL ? 1 : 0);
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
