/* ============================================================
 * scripts/v4test/test_v451_products_visibility.js
 * ------------------------------------------------------------
 * v4.5.1 — Products visibility test matrix (mongodb-memory-server).
 *
 * Verifies, against REAL controllers + REAL tenant plugin + REAL DB:
 *   1. Store accounts see: their store's products + shared (storeId:null)
 *  2. Store accounts NEVER see other stores' products
 *   3. Super admin sees everything; ?storeId=<id> (focus) → one store;
 *      ?storeId=none → shared only
 *   4. POS-critical lookups (barcode / findById / sale-flow findById)
 *      find shared products from store accounts
 *   5. Writes: store-created products are stamped with the store;
 *      platform-created stay shared; focus-created get the focused store
 *   6. Dup-guards are visibility-aware (barcode colliding with a shared
 *      product is rejected from a store account)
 *   7. Categories follow the same shared-catalog semantics
 *   8. Inventory summary (tenantScope(true)) includes the shared catalog
 * ============================================================ */
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const { MongoMemoryServer } = require(path.join(ROOT, 'node_modules', 'mongodb-memory-server'));
const mongoose = require(path.join(ROOT, 'node_modules', 'mongoose'));

const { runWithTenant } = require('../../backend/services/tenantContext');
const productController = require('../../backend/controllers/productController');
const categoryController = require('../../backend/controllers/categoryController');
const inventoryController = require('../../backend/controllers/inventoryController');
const { tenantScope } = require('../../backend/utils/tenantPlugin');
const Store = require('../../backend/models/Store');
const User = require('../../backend/models/User');
const Category = require('../../backend/models/Category');
const Product = require('../../backend/models/Product');

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
    if (cond) { PASS++; console.log(`  ✓ ${name}`); }
    else { FAIL++; console.log(`  ✗ FAIL: ${name}${extra !== undefined ? ' — ' + JSON.stringify(extra) : ''}`); }
}

// ---- req/res stubs mimicking auth+tenant middleware output ----
function makeReq({ user = null, isSuper = false, storeId = null, storeFocus = null, query = {}, body = {}, params = {} } = {}) {
    return {
        lang: 'ar', query, body, params,
        user, userId: user ? user._id : null, userRole: user ? user.role : null,
        isSuper, storeId, storeFocus, files: undefined, get: () => ''
    };
}
function makeRes() {
    const out = { statusCode: 200, body: null, headers: {} };
    out.status = (c) => { out.statusCode = c; return out; };
    out.json = (d) => { out.body = d; return out; };
    out.setHeader = (k, v) => { out.headers[k] = v; return out; };
    out.send = (s) => { out.raw = s; return out; };
    return out;
}
const call = (ctrl, req) => new Promise((resolve) => ctrl(req, makeResLinked(resolve), (e) => resolve({ error: e && e.message })));
function makeResLinked(resolve) {
    const r = makeRes();
    const j = r.json; r.json = (d) => { r.body = d; resolve(r); return r; };
    return r;
}
const names = (res) => ((res.body && res.body.data) || []).map(p => p.name.ar);

(async () => {
    console.log('════ v4.5.1 Products visibility — test matrix ════');
    const mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('dzpos_test'));
    console.log('✓ in-memory MongoDB up');

    // ---------- seed (outside any tenant context) ----------
    const storeA = await Store.create({ name: 'متجر العين', plan: 'trial' });
    const storeB = await Store.create({ name: 'متجر باب الزوار', plan: 'trial' });
    const superU = await User.create({ name: 'Platform', email: 'platform@dz.test', password: 'Secret123!', role: 'superadmin' });
    const ownerA = await User.create({ name: 'Owner A', email: 'ownerA@dz.test', password: 'Secret123!', role: 'admin', storeId: storeA._id });
    const cashierB = await User.create({ name: 'Cashier B', email: 'cashB@dz.test', password: 'Secret123!', role: 'cashier', storeId: storeB._id });

    const catShared = await runWithTenant({ storeId: null, isSuper: true }, () =>
        Category.create({ name: { ar: 'مشتركة', en: 'Shared', fr: 'Shared' }, createdBy: superU._id }));
    const catA = await runWithTenant({ storeId: storeA._id, isSuper: false }, () =>
        Category.create({ name: { ar: 'فئة العين', en: 'Cat A', fr: 'Cat A' }, createdBy: ownerA._id }));

    const pShared = await runWithTenant({ storeId: null, isSuper: true }, () =>
        Product.create({ name: { ar: 'منتج المنصة', en: 'Platform product', fr: 'P' }, price: 1000, stock: 10, barcode: '9999', category: catShared._id, createdBy: superU._id }));
    const pA = await runWithTenant({ storeId: storeA._id, isSuper: false }, () =>
        Product.create({ name: { ar: 'منتج العين', en: 'Product A', fr: 'A' }, price: 500, stock: 3, minStock: 5, barcode: '1111', category: catA._id, createdBy: ownerA._id }));
    const pB = await runWithTenant({ storeId: storeB._id, isSuper: false }, () =>
        Product.create({ name: { ar: 'منتج الزوار', en: 'Product B', fr: 'B' }, price: 700, stock: 8, barcode: '2222', createdBy: cashierB._id }));
    console.log('✓ seeded: 2 stores, 3 users, 2 categories, 3 products (shared/A/B)');

    const ctxA = { storeId: storeA._id, isSuper: false };
    const ctxB = { storeId: storeB._id, isSuper: false };
    const ctxSuper = { storeId: null, isSuper: true };
    const ctxSuperFocusA = { storeId: storeA._id, isSuper: true };
    const reqOwnerA = { user: ownerA, isSuper: false, storeId: storeA._id };
    const reqCashB = { user: cashierB, isSuper: false, storeId: storeB._id };
    const reqSuper = { user: superU, isSuper: true, storeId: null };

    // ---------- 1) store accounts: own + shared, never others ----------
    console.log('\n— رؤية حسابات المتجر —');
    let r = await runWithTenant(ctxA, () => call(productController.getProducts, makeReq(reqOwnerA)));
    ok('مالك متجر A يرى منتج متجره', names(r).includes('منتج العين'), names(r));
    ok('مالك متجر A يرى المنتج المشترك (المنصة)', names(r).includes('منتج المنصة'), names(r));
    ok('مالك متجر A لا يرى منتج متجر B', !names(r).includes('منتج الزوار'), names(r));
    ok('العدد = 2', r.body.total === 2, r.body.total);

    r = await runWithTenant(ctxB, () => call(productController.getProducts, makeReq(reqCashB)));
    ok('كاشير متجر B يرى منتج متجره + المشترك فقط', names(r).sort().join() === ['منتج المنصة', 'منتج الزوار'].sort().join(), names(r));

    // ---------- 2) super admin: all / focus / none ----------
    console.log('\n— رؤية super admin والفلترة —');
    r = await runWithTenant(ctxSuper, () => call(productController.getProducts, makeReq(reqSuper)));
    ok('super admin يرى جميع المنتجات (3)', r.body.total === 3, r.body.total);

    r = await runWithTenant(ctxSuperFocusA, () => call(productController.getProducts, makeReq({ ...reqSuper, storeFocus: storeA._id })));
    ok('super admin + تركيز متجر A → منتجات A حصراً', names(r).join() === 'منتج العين', names(r));

    r = await runWithTenant(ctxSuper, () => call(productController.getProducts, makeReq({ ...reqSuper, query: { storeId: 'none' } })));
    ok('super admin + فلتر «غير مُسند» → المشترك حصراً', names(r).join() === 'منتج المنصة', names(r));

    // ---------- 3) POS-critical lookups ----------
    console.log('\n— مسارات نقاط البيع —');
    r = await runWithTenant(ctxA, () => call(productController.getProductByBarcode, makeReq({ ...reqOwnerA, params: { barcode: '9999' } })));
    ok('باركود المنتج المشترك من متجر A', !!(r.body && r.body.data && r.body.data.product), r.body);

    r = await runWithTenant(ctxA, () => call(productController.getProductById, makeReq({ ...reqOwnerA, params: { id: String(pShared._id) } })));
    ok('getById للمنتج المشترك من متجر A', !!(r.body && r.body.data && r.body.data.product), r.body);

    let found = null;
    await runWithTenant(ctxA, async () => { found = await Product.findById(pShared._id); }); // saleController:191 query shape
    ok('بحث إنشاء البيع (findById) يجد المشترك', !!found && String(found._id) === String(pShared._id));

    r = await runWithTenant(ctxA, () => call(productController.updateStock, makeReq({ ...reqOwnerA, params: { id: String(pShared._id) }, body: { adjustment: 5 } })));
    ok('خصم/إضافة مخزون المنتج المشترك من متجر A', !!(r.body && r.body.success) && r.body.data.product.stock === 15, r.body && r.body.data);

    // ---------- 4) writes: stamping semantics ----------
    console.log('\n— إنشاء المنتجات والإسناد —');
    r = await runWithTenant(ctxA, () => call(productController.createProduct, makeReq({ ...reqOwnerA, body: { name: 'منتج جديد من A', price: '250', stock: '4' } })));
    ok('منتج أُنشئ من حساب متجر A يُسند إلى A', !!(r.body && r.body.success) && String(r.body.data.product.storeId) === String(storeA._id), r.body && r.body.data && r.body.data.storeId);

    r = await runWithTenant(ctxSuper, () => call(productController.createProduct, makeReq({ ...reqSuper, body: { name: 'منتج منصة جديد', price: '100' } })));
    ok('منتج أُنشئ من المنصة (بلا تركيز) يبقى مشتركاً (null)', !!(r.body && r.body.success) && r.body.data.product.storeId === null, r.body && r.body.data && r.body.data.storeId);

    r = await runWithTenant(ctxSuperFocusA, () => call(productController.createProduct, makeReq({ ...reqSuper, storeFocus: storeA._id, body: { name: 'منتج بتركيز A', price: '120' } })));
    ok('منتج أُنشئ بتركيز متجر A يُسند إلى A', !!(r.body && r.body.success) && String(r.body.data.product.storeId) === String(storeA._id), r.body && r.body.data && r.body.data.storeId);

    // ---------- 5) dup guards are visibility-aware ----------
    console.log('\n— حراس التكرار —');
    r = await runWithTenant(ctxA, () => call(productController.createProduct, makeReq({ ...reqOwnerA, body: { name: 'سعر باركود مشترك', price: '10', barcode: '9999' } })));
    ok('رفض باركود يتعارض مع منتج مشترك (من حساب متجر)', r.body && r.body.success === false, r.body && r.body.message);

    r = await runWithTenant(ctxSuper, () => call(productController.createProduct, makeReq({ ...reqSuper, body: { name: 'سعر باركود A', price: '10', barcode: '1111' } })));
    ok('رفض باركود يتعارض مع منتج متجر A (من المنصة)', r.body && r.body.success === false, r.body && r.body.message);

    // ---------- 6) categories + inventory summary ----------
    console.log('\n— الفئات وملخص المخزون —');
    r = await runWithTenant(ctxA, () => call(categoryController.getCategories, makeReq(reqOwnerA)));
    const catNames = (((r.body || {}).data || {}).categories || []).map(c => c.name.ar);
    ok('متجر A يرى فئته + الفئة المشتركة', catNames.sort().join() === ['فئة العين', 'مشتركة'].sort().join(), catNames);

    r = await runWithTenant(ctxA, () => call(inventoryController.getInventorySummary, makeReq(reqOwnerA)));
    // متجر A: pA(3) + المشترك الآن 15 + منتجان أُنشئا في الاختبار (4 + بتركيز A)
    ok('ملخص المخزون يشمل المشترك (totalItems ≥ 5)', r.body && r.body.success && r.body.data.totalItems >= 5, r.body && r.body.data);

    // ---------- 7) tenantScope(true) shape ----------
    const sc = await runWithTenant(ctxA, () => tenantScope(true));
    ok('tenantScope(true) → $or [متجر، مشترك]', !!sc.$or && String(sc.$or[0].storeId) === String(storeA._id) && sc.$or[1].storeId === null, sc);

    // ---------- wrap up ----------
    console.log(`\n════ النتيجة: ${PASS} نجح / ${FAIL} فشل ════`);
    await mongoose.disconnect();
    await mongod.stop();
    process.exit(FAIL ? 1 : 0);
})().catch((e) => { console.error('FATAL:', e); process.exit(1); });
