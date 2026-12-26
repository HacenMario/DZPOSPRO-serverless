// api/index.js — DZ POS PRO on Vercel (v4.6 serverless entry).
// ------------------------------------------------------------
// backend/server.js detects the serverless import (require.main !== module)
// and prepares the Express app WITHOUT http.listen / Socket.io / node-cron
// (all of which cannot live inside a Lambda). This file is mapped by
// vercel.json to handle /api/* and /uploads/*.
//
// Cold-start: the first request awaits the DB bootstrap promise — mongoose
// bufferTimeoutMS is 2s, too short for a fresh connection from a cold Lambda.
const app = require('../backend/server');

module.exports = async (req, res) => {
    try { await app.dzposDbReady; } catch (_) { /* connectDB never rejects */ }
    return app(req, res);
};
