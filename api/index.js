// api/index.js — DZ POS PRO on Vercel (v4.6 serverless entry).
// ------------------------------------------------------------
// backend/server.js detects the serverless import (require.main !== module)
// and prepares the Express app WITHOUT http.listen / Socket.io / node-cron
// (all of which cannot live inside a Lambda). This file is mapped by
// vercel.json to handle /api/* and /uploads/*.
//
// v4.6.1 — DB readiness is re-checked on EVERY invocation
// (backend/config/db.js → ensureDBConnected):
//   • connected (warm instance)   → instant, zero cost
//   • connecting (cold start)     → the request awaits the connection
//   • failed / dropped (bad cold start, idle socket killed by Atlas or
//     Vercel between invocations) → a fresh connect attempt with retry,
//     instead of failing every query with a buffering timeout.
const app = require('../backend/server');
const { ensureDBConnected } = require('../backend/config/db');

module.exports = async (req, res) => {
    try { await ensureDBConnected(); } catch (_) { /* fail-soft: routes respond with a clear error */ }
    return app(req, res);
};
