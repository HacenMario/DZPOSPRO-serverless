// backend/routes/uploads.js
// v4.6 — serve uploaded product images from MongoDB GridFS (serverless mode).
// ------------------------------------------------------------
// Registered in server.js BEFORE the disk express.static('/uploads') mount:
// a GridFS hit streams the stored bytes with their original content type;
// a miss calls next() so the local /uploads directory keeps serving files
// created by the standalone (disk) mode — both modes coexist safely.
const express = require('express');
const router = express.Router();
const gridfsService = require('../services/gridfsService');
const logger = require('../utils/logger');

router.get('/:filename', async (req, res, next) => {
    try {
        const { filename } = req.params;
        if (!gridfsService.isAvailable()) return next(); // DB down → disk fallback
        const info = await gridfsService.findInfo(filename);
        if (!info) return next(); // not in GridFS → local disk (express.static)

        res.set('Content-Type', (info.metadata && info.metadata.contentType) || 'application/octet-stream');
        res.set('Cache-Control', 'public, max-age=31536000, immutable'); // filenames are unique
        const stream = gridfsService.downloadStream(filename);
        stream.on('error', () => {
            if (!res.headersSent) return next();
            try { res.end(); } catch (_) { /* socket already gone */ }
        });
        stream.pipe(res);
    } catch (e) {
        logger.warn(`uploads route error: ${e.message}`);
        next();
    }
});

module.exports = router;
