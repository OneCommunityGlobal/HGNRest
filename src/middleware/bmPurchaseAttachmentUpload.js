const multer = require('multer');

// eslint-disable-next-line no-magic-numbers
const MAX_ATTACHMENT_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_ATTACHMENT_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
const INVALID_ATTACHMENT_ERROR = 'Invalid attachment. Use PDF, PNG, JPG, or JPEG under 5MB.';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ATTACHMENT_SIZE_BYTES }, // NOSONAR S5693 - 5 MB is intentional for quotes/spec sheets
  fileFilter: (req, file, cb) => {
    if (ALLOWED_ATTACHMENT_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(INVALID_ATTACHMENT_ERROR), false);
    }
  },
});

/**
 * Applies multer only to multipart/form-data requests, so JSON purchase requests
 * (no attachment) keep working unchanged. Multer replaces req.body, which drops the
 * requestor the auth middleware attached, so it is restored from req.user.
 */
const bmPurchaseAttachmentUpload = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  return upload.single('attachment')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ message: INVALID_ATTACHMENT_ERROR, field: 'attachment' });
    }
    if (req.body && !req.body.requestor && req.user) {
      req.body.requestor = req.user;
    }
    return next();
  });
};

module.exports = {
  bmPurchaseAttachmentUpload,
  MAX_ATTACHMENT_SIZE_BYTES,
  ALLOWED_ATTACHMENT_MIME_TYPES,
  INVALID_ATTACHMENT_ERROR,
};
