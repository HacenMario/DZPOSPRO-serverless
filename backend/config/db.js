// backend/config/db.js
// MongoDB connection helper (Mongoose 7 — no deprecated options needed).
// ------------------------------------------------------------
// v4.6.1 — serverless-resilient connection layer.
// The v4.6.0 deployment on Vercel failed logins with
// "Operation `users.findOne()` buffering timed out after 2000ms":
//   1. bufferTimeoutMS=2000 killed queries while a cold Lambda was still
//      opening its first TLS+auth connection to Atlas (typically 1–4s),
//   2. the boot-time connect was fire-once: a single failed attempt left
//      the Lambda dead forever (readyState was never re-checked).
// Fix:
//   • per-mode timeouts — serverless buffers up to 25s (requests WAIT for
//     the cold connection instead of failing), standalone keeps 2s,
//   • ensureDBConnected() — idempotent, re-checked on EVERY invocation:
//     connected → instant; connecting → awaited; disconnected/failed →
//     fresh connect attempt with one retry (transient DNS/TLS failures).
//   • low maxPoolSize (5) on serverless — each Lambda instance owns a pool;
//     small pools prevent Atlas connection exhaustion at M0/M10 tiers.
const mongoose = require('mongoose');
const logger = require('../utils/logger');

const SERVERLESS = !!process.env.VERCEL || !!process.env.VERCEL_ENV;

mongoose.set('strictQuery', true);
mongoose.set('bufferCommands', true);
// Serverless: a cold Lambda needs seconds to reach Atlas — buffered operations
// WAIT for the connection (max 25s, far below the 60s function limit).
// Standalone: keep the historical fail-fast (2s) so a dead local DB errors
// immediately instead of hanging requests.
mongoose.set('bufferTimeoutMS', SERVERLESS ? 25000 : 2000);

// v4.6.1 — tunable server-selection timeout (test suites set it low).
const SERVER_SELECTION_MS = parseInt(process.env.MONGO_SERVER_SELECTION_MS, 10)
    || (SERVERLESS ? 10000 : 30000);

// Serverless-tuned driver options. Standalone keeps driver defaults so local
// behaviour is byte-for-byte unchanged.
const CONNECT_OPTS = SERVERLESS
    ? {
        serverSelectionTimeoutMS: SERVER_SELECTION_MS,
        connectTimeoutMS: 10000,
        maxPoolSize: 5,
        minPoolSize: 0
    }
    : {};

let isConnected = false;
let connectingPromise = null;
let warnedNoUri = false;

// Register the connection listeners ONCE (per-process), not per attempt.
mongoose.connection.on('connected', () => {
    isConnected = true;
    logger.info(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
});

mongoose.connection.on('error', (err) => {
    isConnected = false;
    logger.error('MongoDB connection error:', err.message);
});

mongoose.connection.on('disconnected', () => {
    isConnected = false;
    logger.warn('MongoDB disconnected');
});

// One mongoose.connect attempt. Non-fatal by design: in standalone mode the
// HTTP server must still start so the frontend can be served; in serverless
// mode ensureDBConnected() retries on the next invocation.
async function attemptConnect() {
    if (!process.env.MONGO_URI) {
        if (!warnedNoUri) {
            warnedNoUri = true;
            logger.warn('MONGO_URI is not set. Running without a database connection.');
        }
        return null;
    }
    try {
        await mongoose.connect(process.env.MONGO_URI, CONNECT_OPTS);
        return mongoose.connection;
    } catch (error) {
        logger.error(`Failed to connect to MongoDB: ${error.message}`);
        return null;
    }
}

// Resolve once the connection reaches readyState 1 (or the timeout expires).
function waitForConnected(timeoutMs) {
    return new Promise((resolve) => {
        const conn = mongoose.connection;
        if (conn.readyState === 1) return resolve(true);
        let done = false;
        const finish = (result) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            conn.off('connected', onConnected);
            conn.off('disconnected', onDown);
            resolve(result);
        };
        const onConnected = () => finish(true);
        const onDown = () => finish(conn.readyState === 1);
        const timer = setTimeout(() => finish(conn.readyState === 1), timeoutMs);
        conn.once('connected', onConnected);
        conn.once('disconnected', onDown);
    });
}

// Standalone boot (node backend/server.js): single attempt, fail-soft.
const connectDB = attemptConnect;

// v4.6.1 — serverless: await on EVERY invocation (cheap when connected:
// a single readyState read). Recovers from failed cold-start boots and from
// idle connections that Atlas/Vercel killed between invocations.
async function ensureDBConnected() {
    if (!process.env.MONGO_URI) return null;

    const readyState = mongoose.connection.readyState;
    if (readyState === 1) return mongoose.connection;      // connected → instant

    if (readyState === 2) {
        // connecting: our own in-flight attempt → await it.
        if (connectingPromise) return connectingPromise;
        // driver-initiated connect (e.g. auto-reconnect) → wait for it.
        if (await waitForConnected(SERVER_SELECTION_MS)) return mongoose.connection;
    }

    if (connectingPromise) return connectingPromise;       // another request is already retrying

    connectingPromise = (async () => {
        let conn = await attemptConnect();
        if (mongoose.connection.readyState !== 1) {
            // one quick retry — covers transient DNS/TLS failures on cold starts
            await new Promise((r) => setTimeout(r, 500));
            conn = await attemptConnect();
        }
        connectingPromise = null;
        return conn;
    })();
    return connectingPromise;
}

const getConnectionState = () => {
    return mongoose.connection.readyState === 1;
};

module.exports = { connectDB, ensureDBConnected, getConnectionState, mongoose };
