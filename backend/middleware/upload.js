// backend/middleware/upload.js
// Multer storage for product images. Files land in /uploads at project root.
// ------------------------------------------------------------
// v4.6 — dual-mode (Vercel Serverless):
//   • standalone (process.env.VERCEL unset): multer disk storage → /uploads,
//     exactly like before. Nothing changes locally.
//   • serverless (process.env.VERCEL set): Lambda disks are ephemeral and
//     read-only (only /tmp is writable), so multer uses memory storage and
//     the buffers are persisted to MongoDB GridFS right after parsing.
//     req.files / req.file keep the SAME shape (f.filename, f.originalname,
//     f.size, f.mimetype) so controllers do not change at all, and
//     GET /uploads/:filename (routes/uploads.js) streams the images back.
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const gridfsService = require('../services/gridfsService');

const SERVERLESS = !!process.env.VERCEL || !!process.env.VERCEL_ENV;

const uploadDir = path.join(__dirname, '../../uploads');
if (!SERVERLESS && !fs.existsSync(uploadDir)) {
    try { fs.mkdirSync(uploadDir, { recursive: true }); } catch (e) { /* ignore */ }
}

const diskStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
        cb(null, unique);
    }
});

const fileFilter = (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/jpg', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Unsupported file type. Use JPEG, PNG, GIF, or WEBP.'), false);
    }
};

const limits = { fileSize: 5 * 1024 * 1024 }; // 5MB

// Persist parsed memory-storage files into GridFS, then rewrite req.files
// with the disk-like shape. Used by the array() wrapper only — single()
// stays transient (the AI OCR route reads the buffer and discards it).
function persistGridFs(req, res, next) {
    const files = (req.files && req.files.length) ? req.files : [];
    if (!files.length) return next();
    Promise.all(files.map((f) => gridfsService.putBuffer(f)))
        .then((saved) => {
            req.files = saved;
            next();
        })
        .catch(next);
}

let uploadMiddleware;
if (SERVERLESS) {
    const mem = multer({ storage: multer.memoryStorage(), limits, fileFilter });
    uploadMiddleware = {
        array: (name, max) => (req, res, next) =>
            mem.array(name, max)(req, res, (err) => (err ? next(err) : persistGridFs(req, res, next))),
        single: (name) => mem.single(name)
    };
} else {
    const disk = multer({ storage: diskStorage, limits, fileFilter });
    uploadMiddleware = {
        array: (name, max) => disk.array(name, max),
        single: (name) => disk.single(name)
    };
}

module.exports = uploadMiddleware;
