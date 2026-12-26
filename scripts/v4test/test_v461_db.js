/* ============================================================
 * scripts/v4test/test_v461_db.js
 * ------------------------------------------------------------
 * v4.6.1 — DB resilience regression test for the exact production
 * failure: "Operation users.findOne() buffering timed out after 2000ms"
 * on Vercel (failed cold-start connect left the Lambda dead).
 *
 * Scenario (serverless mode, VERCEL=1):
 *   1. Boot with a DEAD MONGO_URI  → fail-soft (no crash), not connected
 *   2. Missing URI call            → graceful null
 *   3. URI repaired + NEXT REQUEST → ensureDBConnected() recovers and
 *      the app serves authenticated requests (login flow works)
 *   4. bufferTimeoutMS is 25000 in serverless mode
 *   5. connection listeners registered ONCE (no per-attempt accumulation)
 * ============================================================ */
const path = require('path');
const ROOT = __dirname.replace(/[\\/]scripts[\\/]v4test$/, '');
const req2 = (m) => require(path.join(ROOT, 'node_modules', m));

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
    if (cond) { PASS++; console.log(`  ✓ ${name}`); }
    else { FAIL++; console.log(`  ✗ FAIL: ${name}${extra !== undefined ? ' — ' + String(extra).slice(0, 300) : ''}`); }
}

(async () => {
    console.log('════ v4.6.1 — اختبار صمود طبقة الاتصال (سيناريو العطل الفعلي) ════');

    const { MongoMemoryServer } = req2('mongodb-memory-server');
    const mongod = await MongoMemoryServer.create();
    const GOOD_URI = mongod.getUri('dzpos_recovery');

    // ---- 1) cold-start with a dead URI (connection refused, fast selection) ----
    process.env.VERCEL = '1';
    process.env.JWT_SECRET = 'v461-test-secret';
    process.env.NODE_ENV = 'production';
    process.env.MONGO_SERVER_SELECTION_MS = '800'; // fast failure for the test
    process.env.MONGO_URI = 'mongodb://127.0.0.1:1/dead'; // nothing listens on port 1

    const mongoose = req2('mongoose');
    const app = require(path.join(ROOT, 'backend', 'server'));
    const { ensureDBConnected } = require(path.join(ROOT, 'backend', 'config', 'db'));

    ok('الوضع السيرفرلِس مُكتشف (dzposServerless)', app.dzposServerless === true);
    await app.dzposDbReady; // v4.6.0 bug: after this resolved dead, the Lambda stayed dead
    ok('الإقلاع بفشل الاتصال لا يُسقط العملية (fail-soft)', true);
    ok('ليس متصلاً بعد الإقلاع الفاشل', mongoose.connection.readyState !== 1, mongoose.connection.readyState);

    const bt = mongoose.get('bufferTimeoutMS');
    ok('bufferTimeoutMS = 25000 في وضع السيرفرلِس', bt === 25000, bt);

    // ---- 2) missing URI → graceful null ----
    const savedUri = process.env.MONGO_URI;
    delete process.env.MONGO_URI;
    const none = await ensureDBConnected();
    process.env.MONGO_URI = savedUri;
    ok('غياب MONGO_URI → null بأدب (بدون انهيار)', none === null);

    // ---- 3) recovery on the next request (THE fix) ----
    process.env.MONGO_URI = GOOD_URI;
    const conn = await ensureDBConnected();
    ok('الطلب التالي بعد إصلاح URI يعيد الاتصال بنجاح', !!conn && mongoose.connection.readyState === 1, mongoose.connection.readyState);

    // ---- 5) listener accumulation guard ----
    const connectedListeners = mongoose.connection.listenerCount('connected');
    ok('مستمعو أحداث الاتصال مسجلون مرة واحدة', connectedListeners === 1, connectedListeners);

    // ---- 4) the login flow over HTTP works after recovery ----
    const User = require(path.join(ROOT, 'backend', 'models', 'User'));
    const jwt = req2('jsonwebtoken');
    const u = await User.create({ name: 'Platform', email: 'platform@dz.test', password: 'Secret123!', role: 'superadmin' });
    const token = jwt.sign({ id: u._id }, process.env.JWT_SECRET, { expiresIn: '1h' });

    const server = app.listen(0);
    const base = `http://127.0.0.1:${server.address().port}`;
    const r1 = await fetch(base + '/api/health');
    const j1 = await r1.json();
    ok('GET /api/health متصل بعد الاسترجاع', j1.success === true && j1.data.db === 'connected', JSON.stringify(j1));
    const r2 = await fetch(base + '/api/products', { headers: { Authorization: 'Bearer ' + token } });
    const j2 = await r2.json();
    ok('مصادقة + استعلام يعمل بعد الاسترجاع (محاكاة تسجيل الدخول)', r2.status === 200 && j2.success === true, JSON.stringify(j2).slice(0, 120));
    server.close();

    console.log(`\n════ النتيجة: ${PASS} نجح / ${FAIL} فشل ════`);
    await mongoose.disconnect();
    await mongod.stop();
    process.exit(FAIL ? 1 : 0);
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
