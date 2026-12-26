// backend/services/gridfsService.js
// v4.6 — serverless-safe file persistence for product images.
// ------------------------------------------------------------
// Vercel Lambdas have an ephemeral, read-only filesystem (only /tmp is
// writable) — files written to /uploads vanish between invocations. In
// serverless mode the upload middleware stores image buffers in MongoDB
// GridFS and GET /uploads/:filename (routes/uploads.js) streams them back,
// so image URLs (/uploads/<name>) stay IDENTICAL for the frontend.
// Locally (no process.env.VERCEL) the disk-storage behaviour is unchanged.
const mongoose = require('mongoose');
const { Readable } = require('stream');
const path = require('path');
const crypto = require('crypto');

const BUCKET_NAME = 'dzpos_uploads';
let bucket = null;
let bucketDb = null; // v4.6.1 — invalidate the cache if the native Db handle changes (reconnect to another URI)

function getBucket() {
    const db = mongoose.connection.db;
    if (!bucket || bucketDb !== db) {
        bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET_NAME });
        bucketDb = db;
    }
    return bucket;
}

function isAvailable() {
    return mongoose.connection.readyState === 1;
}

function newName(originalname) {
    const ext = path.extname(originalname || '').toLowerCase();
    return `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
}

// Store one buffer; resolves with a Multer-like shape so controllers that
// map req.files → '/uploads/' + f.filename keep working untouched.
function putBuffer(file) {
    return new Promise((resolve, reject) => {
        const filename = newName(file.originalname);
        const stream = getBucket().openUploadStream(filename, {
            metadata: {
                contentType: file.mimetype || 'application/octet-stream',
                originalName: file.originalname || filename,
                uploadedAt: new Date().toISOString()
            }
        });
        stream.on('error', reject);
        stream.on('finish', () => {
            resolve({
                filename,
                originalname: file.originalname,
                size: file.size,
                mimetype: file.mimetype
            });
        });
        Readable.from(file.buffer).pipe(stream);
    });
}

function findInfo(filename) {
    return getBucket().find({ filename }).limit(1).next();
}

function downloadStream(filename) {
    return getBucket().openDownloadStreamByName(filename);
}

// Best-effort delete (used by product delete/update image cleanup).
// NOTE: mongodb driver 6 removed callback APIs — delete() returns a Promise.
function deleteByName(filename) {
    return findInfo(filename)
        .then((info) => {
            if (!info) return false;
            return getBucket().delete(info._id).then(() => true);
        })
        .catch(() => false);
}

module.exports = { putBuffer, findInfo, downloadStream, deleteByName, isAvailable };
