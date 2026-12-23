const express = require('express');
const router = require("../middleware/objectIdParams")(express.Router());
const multer = require('multer');
const { CloudinaryStorage } = require('../utils/cloudinaryStorage'); // chore/env-flags-deps: our own engine (cloudinary 2.x)
const { cloudinary, hasCloudinary } = require('../config/cloudinary');
const auth = require('../middleware/auth.middleware');

// Dedicated storage just for chat media — built here rather than in
// config/cloudinary.js so the shared config file stays untouched.
// resource_type: 'auto' lets one config handle images, video, and raw
// docs, instead of needing separate storage configs per file type.
const chatStorage = hasCloudinary
  ? new CloudinaryStorage({
      cloudinary,
      params: {
        folder: 'TDC_Chat',
        resource_type: 'auto',
        public_id: (req, file) => {
          const timestamp = Date.now();
          const random = Math.round(Math.random() * 1e9);
          const originalName = file.originalname
            .split('.')[0]
            .replace(/[^a-zA-Z0-9]/g, '_')
            .toLowerCase()
            .substring(0, 30);
          return `TDC_Chat/chat_${originalName}_${timestamp}_${random}`;
        },
      },
    })
  : multer.memoryStorage();

// fix/api-hardening: only these types (the MIME type and the file's extension must both be on the list), at most
// CHAT_UPLOAD_MAX_MB (default 25) MB and one file. Never HTML, SVG, scripts or programs: anything else → 400.
const CHAT_TYPES = {
  image: { mimes: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"], exts: ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"] },
  video: { mimes: ["video/mp4", "video/quicktime", "video/3gpp", "video/webm"], exts: ["mp4", "mov", "3gp", "webm", "m4v"] },
  audio: { mimes: ["audio/mpeg", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/wav", "audio/x-wav", "audio/webm", "audio/3gpp"], exts: ["mp3", "m4a", "aac", "ogg", "wav", "webm", "3gp", "mp4"] },
  document: {
    mimes: ["application/pdf", "text/plain", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    exts: ["pdf", "txt", "doc", "docx", "xls", "xlsx", "ppt", "pptx"],
  },
};
const extOf = (name) => { const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; };
const kindOf = (file) => {
  const mime = String(file?.mimetype || "").toLowerCase();
  const ext = extOf(file?.originalname);
  for (const [kind, t] of Object.entries(CHAT_TYPES)) if (t.mimes.includes(mime) && t.exts.includes(ext)) return kind;
  return null;
};
const maxBytes = () => { const n = Number(process.env.CHAT_UPLOAD_MAX_MB); return Math.round((Number.isFinite(n) && n > 0 ? Math.min(n, 25) : 25) * 1024 * 1024); };
const NOT_ALLOWED = "this file type can't be sent in chat. send a photo, video, voice note, PDF or Office document.";

const uploader = () => multer({
  storage: chatStorage,
  limits: { fileSize: maxBytes(), files: 1 },
  fileFilter: (req, file, cb) => (kindOf(file) ? cb(null, true) : cb(Object.assign(new Error(NOT_ALLOWED), { code: "CHAT_FILE_TYPE" }))),
});
// multer's errors as 400s (too big, wrong type, more than one file), never a 500
const receive = (req, res, next) => uploader().single("file")(req, res, (err) => {
  if (!err) return next();
  if (err.code === "CHAT_FILE_TYPE") return res.status(400).json({ success: false, code: "CHAT_FILE_TYPE", error: NOT_ALLOWED, message: NOT_ALLOWED });
  if (err.code === "LIMIT_FILE_SIZE") { const m = `files can be at most ${Math.round(maxBytes() / 1048576)} MB.`; return res.status(400).json({ success: false, code: "CHAT_FILE_TOO_BIG", error: m, message: m }); }
  if (err instanceof multer.MulterError) return res.status(400).json({ success: false, code: "CHAT_UPLOAD_BAD", error: "send one file.", message: "send one file." });
  return next(err);
});
const signedIn = (req, res, next) => (req.isGuest || req.userId === "guest-user"
  ? res.status(401).json({ success: false, code: "SIGN_IN_REQUIRED", error: "Sign in to send files.", message: "Sign in to send files." })
  : next());

const getMessageType = (file) => kindOf(file) || 'document';

router.post('/', auth, signedIn, receive, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file provided' });
    }

    const mediaUrl = req.file.path || req.file.secure_url;
    const messageType = getMessageType(req.file);

    res.json({
      success: true,
      mediaUrl,
      messageType,
      mediaMetadata: {
        fileName: req.file.originalname,
        fileSize: req.file.size,
        fileType: req.file.mimetype,
      },
    });
  } catch (err) {
    console.error('[chat upload] failed:', (err && err.name) || 'Error');
    res.status(500).json({ error: 'Failed to upload file' });
  }
});

module.exports = router;
module.exports.kindOf = kindOf;
module.exports.CHAT_TYPES = CHAT_TYPES;