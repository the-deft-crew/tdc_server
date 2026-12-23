// utils/cloudinaryStorage.js — chore/env-flags-deps: a multer storage engine that streams an upload to Cloudinary.
// Replaces the multer-storage-cloudinary package (it only works with cloudinary 1.x, and the Cloudinary SDK's fix for
// GHSA-g4mf-96x5-5m2c is in 2.7+). Same options and the same result, so callers didn't change:
//   new CloudinaryStorage({ cloudinary, params })   params: an object (each value a value or (req, file) => value,
//                                                   public_id included) or (req, file) => the whole options object
//   req.file: { path: secure_url, size: bytes, filename: public_id }
class CloudinaryStorage {
  constructor(opts) {
    if (!opts || !opts.cloudinary) throw new Error("`cloudinary` option required");
    this.cloudinary = opts.cloudinary;
    this.params = opts.params ?? {};
  }

  async options(req, file) {
    if (typeof this.params === "function") return (await this.params(req, file)) || {};
    const out = {};
    for (const [key, v] of Object.entries(this.params)) out[key] = typeof v === "function" ? await v(req, file) : v;
    return out;
  }

  upload(opts, file) {
    return new Promise((resolve, reject) => {
      const stream = this.cloudinary.uploader.upload_stream(opts, (err, res) => (err ? reject(err) : resolve(res)));
      file.stream.on("error", reject);
      file.stream.pipe(stream);
    });
  }

  _handleFile(req, file, cb) {
    this.options(req, file)
      .then((opts) => this.upload(opts, file))
      .then((res) => cb(null, { path: res.secure_url, size: res.bytes, filename: res.public_id }))
      .catch((err) => cb(err));
  }

  _removeFile(req, file, cb) {
    this.cloudinary.uploader.destroy(file.filename, { invalidate: true }, cb);
  }
}

module.exports = { CloudinaryStorage, createCloudinaryStorage: (opts) => new CloudinaryStorage(opts) };
