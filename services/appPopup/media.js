// services/appPopup/media.js — the popup's video (and optional cover image) on Cloudinary (feat/video-popup).
// The admin's upload is kept as is (videoUrl); the app plays a lighter copy Cloudinary makes on first request:
// at most 720 px wide, H.264, quality auto (playUrl). Without a cover image, the video's first frame is the poster.
//   saveVideo(file) / savePoster(file)   file = multer's memory file → the fields for AppPopup
//   destroy(publicId)                    removes a replaced video (best effort)
// deps.uploader is replaced in tests (no Cloudinary there).
const MAX_VIDEO_MB = 60;
const MAX_POSTER_MB = 5;
const VIDEO = { mimes: ["video/mp4", "video/quicktime", "video/webm"], exts: ["mp4", "mov", "m4v", "webm"] };
const IMAGE = { mimes: ["image/jpeg", "image/png", "image/webp"], exts: ["jpg", "jpeg", "png", "webp"] };
const FOLDER = "TDC_App_Popups";

const extOf = (name) => { const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; };
const isKind = (file, kind) => !!file && kind.mimes.includes(String(file.mimetype || "").toLowerCase()) && kind.exts.includes(extOf(file.originalname));

const deps = {
  cloud() { return require("../../config/cloudinary"); },
  upload(buffer, opts) {
    const { cloudinary } = deps.cloud();
    return new Promise((resolve, reject) => {
      const s = cloudinary.uploader.upload_stream(opts, (err, res) => (err ? reject(err) : resolve(res)));
      s.end(buffer);
    });
  },
  url(publicId, opts) { return deps.cloud().cloudinary.url(publicId, { secure: true, ...opts }); },
  destroy(publicId) { return deps.cloud().cloudinary.uploader.destroy(publicId, { resource_type: "video" }); },
};

class MediaError extends Error {
  constructor(code, message) { super(message); this.status = 400; this.code = code; }
}

/** a bad file is refused before anything is uploaded */
function checkFiles({ video, poster } = {}) {
  if (video && !isKind(video, VIDEO)) throw new MediaError("VIDEO_TYPE", "the video must be an MP4, MOV or WebM file");
  if (poster && !isKind(poster, IMAGE)) throw new MediaError("POSTER_TYPE", "the cover image must be a JPG, PNG or WebP file");
  if (poster && poster.size > MAX_POSTER_MB * 1048576) throw new MediaError("POSTER_TOO_BIG", `the cover image can be at most ${MAX_POSTER_MB} MB`);
}

// the same transformation for the eager copy and the URL the app plays, so the app gets the copy already made
const PLAY = Object.freeze({ format: "mp4", transformation: [{ width: 720, crop: "limit" }, { quality: "auto", video_codec: "h264" }] });
const FRAME = Object.freeze({ format: "jpg", transformation: [{ start_offset: "0" }, { width: 720, crop: "limit" }] });

async function saveVideo(file) {
  if (!file) return null;
  if (!isKind(file, VIDEO)) throw new MediaError("VIDEO_TYPE", "the video must be an MP4, MOV or WebM file");
  if (!deps.cloud().hasCloudinary) throw Object.assign(new MediaError("NO_STORAGE", "video storage isn't set up on the server"), { status: 503 });
  // fix/video-popup-device: the phone copy and the first frame are made right after the upload (eager, in the
  // background), not on the first phone's request. Made on the fly, a big video takes longer than the app's
  // 20 s wait, and at 00:00 on 1 January many phones ask at once.
  const r = await deps.upload(file.buffer, { resource_type: "video", folder: FOLDER, overwrite: false, eager: [PLAY, FRAME], eager_async: true });
  const play = deps.url(r.public_id, { resource_type: "video", ...PLAY });
  const frame = deps.url(r.public_id, { resource_type: "video", ...FRAME });
  return { videoPublicId: r.public_id, videoUrl: r.secure_url, playUrl: play, posterUrl: frame, durationSec: Math.round(Number(r.duration) || 0), sizeBytes: Number(r.bytes) || file.size || 0 };
}

async function savePoster(file) {
  if (!file) return null;
  if (!isKind(file, IMAGE)) throw new MediaError("POSTER_TYPE", "the cover image must be a JPG, PNG or WebP file");
  if (file.size > MAX_POSTER_MB * 1048576) throw new MediaError("POSTER_TOO_BIG", `the cover image can be at most ${MAX_POSTER_MB} MB`);
  if (!deps.cloud().hasCloudinary) throw Object.assign(new MediaError("NO_STORAGE", "image storage isn't set up on the server"), { status: 503 });
  const r = await deps.upload(file.buffer, { resource_type: "image", folder: FOLDER, overwrite: false });
  return { posterUrl: r.secure_url };
}

async function destroy(publicId) {
  if (!publicId) return;
  try { await deps.destroy(publicId); } catch (e) { console.warn("[app-popup] old video not removed:", e.message); }
}

module.exports = {
  PLAY, FRAME, checkFiles, saveVideo, savePoster, destroy, deps, MediaError, MAX_VIDEO_MB, MAX_POSTER_MB, VIDEO, IMAGE };
