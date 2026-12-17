const express = require('express');
const multer = require('multer');
const logger = require('../startup/logger');
const { hasPermission } = require('../utilities/permissions');

const IMGUR_POSTING_PERMISSION = 'postImgurContent';
const BYTES_PER_KIBIBYTE = 1024;
const MAX_FILE_SIZE_MB = 5;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * BYTES_PER_KIBIBYTE * BYTES_PER_KIBIBYTE;
const MAX_FILES_PER_POST = 10;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// Accept both 'images' (plural) and 'image' (singular, sent by frontend PR #5664)
const IMAGE_UPLOAD_FIELDS = [
  { name: 'images', maxCount: MAX_FILES_PER_POST },
  { name: 'image', maxCount: MAX_FILES_PER_POST },
];

const getAuthenticatedRequestor = (req) => {
  if (req.user?.requestorId) {
    return req.user;
  }
  if (req.body?.requestor?.requestorId) {
    return req.body.requestor;
  }
  return null;
};

/**
 * Verifies the caller has the dedicated 'postImgurContent' permission using only
 * the JWT-verified requestor identity attached by auth middleware.
 * Must run BEFORE multer so unauthorized callers cannot buffer files in memory.
 */
async function requireImgurPostingPermission(req, res, next) {
  try {
    const requestor = getAuthenticatedRequestor(req);
    if (!requestor) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required.',
      });
    }

    if (await hasPermission(requestor, IMGUR_POSTING_PERMISSION)) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: 'You are not authorized to post to Imgur.',
    });
  } catch (err) {
    logger.logException(err, 'Imgur permission check failed');
    return res.status(500).json({
      success: false,
      error: 'Failed to check permissions.',
    });
  }
}

function fileFilter(_req, file, cb) {
  if (ALLOWED_IMAGE_MIMES.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error(`Invalid file type: ${file.mimetype}. Only images are allowed.`));
  }
}

function handleMulterErrors(err, _req, res, next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: 'File size exceeds the limit of 5MB',
      });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({
        success: false,
        message: 'Too many files. Maximum 10 files allowed.',
      });
    }
  }
  if (err) {
    return res.status(400).json({
      success: false,
      message: err.message,
    });
  }
  return next();
}

const routes = () => {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: MAX_FILES_PER_POST,
    },
    fileFilter,
  });

  const controller = require('../controllers/imgurPostController')();
  const imgurRouter = express.Router();

  imgurRouter.post(
    '/imgur/post',
    requireImgurPostingPermission,
    upload.fields(IMAGE_UPLOAD_FIELDS),
    handleMulterErrors,
    controller.postToImgur,
  );

  imgurRouter.get('/imgur/posts', requireImgurPostingPermission, controller.getScheduledPosts);

  imgurRouter.delete(
    '/imgur/posts/:postId',
    requireImgurPostingPermission,
    controller.deleteScheduledPost,
  );

  imgurRouter.put(
    '/imgur/posts/:postId',
    requireImgurPostingPermission,
    upload.fields(IMAGE_UPLOAD_FIELDS),
    handleMulterErrors,
    controller.updateScheduledPost,
  );

  return imgurRouter;
};

routes.requireImgurPostingPermission = requireImgurPostingPermission;
routes.handleMulterErrors = handleMulterErrors;
routes.fileFilter = fileFilter;
routes.IMGUR_POSTING_PERMISSION = IMGUR_POSTING_PERMISSION;
routes.IMAGE_UPLOAD_FIELDS = IMAGE_UPLOAD_FIELDS;

module.exports = routes;
