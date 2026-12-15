const crypto = require('node:crypto');
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { google } = require('googleapis');
const { z } = require('zod');
const logger = require('../startup/logger');

const TITLE_MAX_LENGTH = 100;
const DESCRIPTION_MAX_LENGTH = 5000;
const TAGS_MAX_LENGTH = 500;
const HTTP_STATUS_UPPER_BOUND = 600;
const YOUTUBE_WATCH_URL = 'https://www.youtube.com/watch?v=';
const YOUTUBE_UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
const YOUTUBE_READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const SECONDS_PER_MINUTE = 60;
const MILLISECONDS_PER_SECOND = 1000;
const OAUTH_STATE_TTL_MINUTES = 10;
const OAUTH_STATE_BYTES = 32;
const OAUTH_STATE_TTL_MS = OAUTH_STATE_TTL_MINUTES * SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND;

const preprocessMultipartBoolean = (value) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

const multipartBoolean = (fieldName, defaultValue, required = false) => {
  const booleanSchema = z.boolean({
    error: (issue) =>
      issue.input === undefined ? `${fieldName} is required` : `${fieldName} must be true or false`,
  });
  const optionalBooleanSchema = required ? booleanSchema : booleanSchema.optional();
  return z.preprocess(
    preprocessMultipartBoolean,
    defaultValue === undefined
      ? optionalBooleanSchema
      : optionalBooleanSchema.default(defaultValue),
  );
};

const preprocessTags = (value, context) => {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return value;

  const trimmed = value.trim();
  if (!trimmed.startsWith('[')) return trimmed.split(',');
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    context.addIssue({
      code: 'custom',
      message: `tags must be a JSON array or comma-separated text: ${error.message}`,
    });
    return z.NEVER;
  }
};

const tagsSchema = z
  .preprocess(
    preprocessTags,
    z.array(z.string(), {
      error: 'tags must be a JSON array or comma-separated text',
    }),
  )
  .transform((tags) => tags.map((tag) => tag.trim()).filter(Boolean))
  .refine(
    (tags) => {
      const textLength = tags.reduce((length, tag) => length + tag.length, 0);
      return textLength + Math.max(tags.length - 1, 0) <= TAGS_MAX_LENGTH;
    },
    { message: `tags must not exceed ${TAGS_MAX_LENGTH} characters` },
  );

const optionalText = z.preprocess(
  (value) => (value === '' || value === null ? undefined : value),
  z.string().trim().min(1).optional(),
);

const youtubeMetadataSchema = z
  .object({
    title: z
      .string({ error: 'title is required' })
      .trim()
      .min(1, 'title is required')
      .max(TITLE_MAX_LENGTH, `title must not exceed ${TITLE_MAX_LENGTH} characters`),
    description: z
      .string({ error: 'description must be text' })
      .trim()
      .max(
        DESCRIPTION_MAX_LENGTH,
        `description must not exceed ${DESCRIPTION_MAX_LENGTH} characters`,
      )
      .default(''),
    categoryId: z.preprocess(
      (value) => (typeof value === 'number' ? String(value) : value),
      z
        .string({ error: 'categoryId is required' })
        .trim()
        .regex(/^\d+$/, 'categoryId must be a numeric YouTube category ID'),
    ),
    tags: tagsSchema,
    privacyStatus: z
      .enum(['private', 'unlisted', 'public'], {
        error: 'privacyStatus must be private, unlisted, or public',
      })
      .default('private'),
    madeForKids: multipartBoolean('madeForKids', undefined, true),
    publishAt: z.preprocess(
      (value) => (value === '' || value === null ? undefined : value),
      z.coerce.date({ error: 'publishAt must be a valid future date' }).optional(),
    ),
    notifySubscribers: multipartBoolean('notifySubscribers', false),
    embeddable: multipartBoolean('embeddable', true),
    publicStatsViewable: multipartBoolean('publicStatsViewable', true),
    containsSyntheticMedia: multipartBoolean('containsSyntheticMedia'),
    license: z
      .enum(['youtube', 'creativeCommon'], {
        error: 'license must be youtube or creativeCommon',
      })
      .default('youtube'),
    defaultLanguage: optionalText,
    defaultAudioLanguage: optionalText,
  })
  .superRefine((metadata, context) => {
    if (metadata.publishAt && metadata.publishAt <= new Date()) {
      context.addIssue({
        code: 'custom',
        path: ['publishAt'],
        message: 'publishAt must be a valid future date',
      });
    }
    if (metadata.publishAt && metadata.privacyStatus !== 'private') {
      context.addIssue({
        code: 'custom',
        path: ['publishAt'],
        message: 'privacyStatus must be private when publishAt is provided',
      });
    }
  })
  .transform((metadata) => ({
    ...metadata,
    publishAt: metadata.publishAt?.toISOString(),
  }));

const metadataJsonSchema = z.string().transform((value, context) => {
  try {
    const metadata = JSON.parse(value);

    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new Error('Metadata must be a valid non-array object');
    }
    return metadata;
  } catch (error) {
    context.addIssue({
      code: 'custom',
      message: `metadata must be valid JSON: ${error.message}`,
    });
    return z.NEVER;
  }
});

const parseMetadata = (body = {}) => {
  if (!body.metadata) return { ...body };

  const { metadata, ...individualFields } = body;
  const parsedMetadata =
    typeof metadata === 'object' && !Array.isArray(metadata)
      ? metadata
      : z.object({ metadata: metadataJsonSchema }).parse({ metadata }).metadata;

  return { ...parsedMetadata, ...individualFields };
};

const normalizeUploadMetadata = (body) => youtubeMetadataSchema.parse(parseMetadata(body));

const videoFileSchema = z.unknown().superRefine((file, context) => {
  if (!file || typeof file !== 'object') {
    context.addIssue({ code: 'custom', path: ['video'], message: 'video is required' });
    return;
  }
  if (!file.mimetype || !file.mimetype.startsWith('video/')) {
    context.addIssue({
      code: 'custom',
      path: ['video'],
      message: 'video must be a supported video file',
    });
  }
  if ((typeof file.size === 'number' && file.size <= 0) || file.buffer?.length === 0) {
    context.addIssue({ code: 'custom', path: ['video'], message: 'video must not be empty' });
  }
  if (!file.buffer && !file.path && !file.stream) {
    context.addIssue({ code: 'custom', path: ['video'], message: 'video content is missing' });
  }
});

const validateVideoFile = (file) => videoFileSchema.parse(file);

const formatZodErrors = (error) =>
  error.issues.map((issue) => ({
    field: issue.path.join('.') || 'request',
    message: issue.message,
  }));

const createVideoStream = (file) => {
  if (file.stream) return file.stream;
  if (file.path) return fs.createReadStream(file.path);
  return Readable.from([file.buffer]);
};

const getYoutubeOAuthConfig = () => {
  const {
    YOUTUBE_CLIENT_ID: clientId,
    YOUTUBE_CLIENT_SECRET: clientSecret,
    YOUTUBE_REDIRECT_URI: redirectUri,
  } = process.env;

  const missingVariables = [
    ['YOUTUBE_CLIENT_ID', clientId],
    ['YOUTUBE_CLIENT_SECRET', clientSecret],
    ['YOUTUBE_REDIRECT_URI', redirectUri],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missingVariables.length > 0) {
    throw new Error(`Missing YouTube OAuth configuration: ${missingVariables.join(', ')}`);
  }

  return { clientId, clientSecret, redirectUri };
};

const createOAuthClient = () => {
  const { clientId, clientSecret, redirectUri } = getYoutubeOAuthConfig();
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
};

const getRequestorId = (req) => req.requestor?.requestorId || req.body?.requestor?.requestorId;

const clearYoutubeSession = (req) => {
  if (!req.session) return;
  delete req.session.youtubeCredentials;
  delete req.session.youtubeConnectedUserId;
  delete req.session.youtubeOAuth;
};

const hasMismatchedConnectedUser = (req) => {
  const requestorId = getRequestorId(req);
  const connectedUserId = req.session?.youtubeConnectedUserId;
  return Boolean(requestorId && connectedUserId && String(requestorId) !== String(connectedUserId));
};

const createYoutubeClient = (req) => {
  const oauthClient = createOAuthClient();
  const sessionCredentials = req.session?.youtubeCredentials?.refresh_token
    ? req.session.youtubeCredentials
    : undefined;

  if (!sessionCredentials) {
    throw new Error(
      'No connected YouTube account found. Please connect your YouTube account first.',
    );
  }

  if (hasMismatchedConnectedUser(req)) {
    clearYoutubeSession(req);
    throw new Error(
      'Connected YouTube account belongs to a different session user. Please reconnect.',
    );
  }

  oauthClient.setCredentials(sessionCredentials);
  return google.youtube({ version: 'v3', auth: oauthClient });
};

const oauthConnectionSchema = z.object({
  code: z.string({ error: 'code is required' }).trim().min(1, 'code is required'),
  state: z.string({ error: 'state is required' }).trim().min(1, 'state is required'),
});

const statesMatch = (expectedState, receivedState) => {
  if (typeof expectedState !== 'string' || expectedState.length !== receivedState.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(expectedState), Buffer.from(receivedState));
};

const buildYoutubeRequestBody = (metadata) => {
  const snippet = {
    title: metadata.title,
    description: metadata.description,
    categoryId: metadata.categoryId,
  };
  if (metadata.tags.length > 0) snippet.tags = metadata.tags;
  if (metadata.defaultLanguage) snippet.defaultLanguage = metadata.defaultLanguage;
  if (metadata.defaultAudioLanguage) {
    snippet.defaultAudioLanguage = metadata.defaultAudioLanguage;
  }

  const status = {
    privacyStatus: metadata.privacyStatus,
    selfDeclaredMadeForKids: metadata.madeForKids,
    embeddable: metadata.embeddable,
    license: metadata.license,
    publicStatsViewable: metadata.publicStatsViewable,
  };
  if (metadata.publishAt) status.publishAt = metadata.publishAt;
  if (metadata.containsSyntheticMedia !== undefined) {
    status.containsSyntheticMedia = metadata.containsSyntheticMedia;
  }

  return { snippet, status };
};

const getYoutubeErrorMessage = (error) =>
  error.response?.data?.error?.message ||
  error.errors?.[0]?.message ||
  error.message ||
  'Failed to upload video to YouTube';

const handleControllerError = (res, error) => {
  if (error instanceof z.ZodError) {
    const errors = formatZodErrors(error);
    return res.status(400).json({
      success: false,
      message: errors[0].message,
      errors,
    });
  }

  const rawStatus = Number(error.response?.status || error.statusCode);
  const safeStatusCode =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < HTTP_STATUS_UPPER_BOUND
      ? rawStatus
      : 500;
  return res.status(safeStatusCode).json({
    success: false,
    message: getYoutubeErrorMessage(error),
  });
};

const getYoutubeAuthorizationUrl = (req, res) => {
  try {
    if (!req.session) {
      const sessionError = new Error('Session support is required to connect a YouTube account');
      sessionError.statusCode = 500;
      throw sessionError;
    }

    const oauthClient = createOAuthClient();
    const state = crypto.randomBytes(OAUTH_STATE_BYTES).toString('hex');
    req.session.youtubeOAuth = {
      state,
      userId: getRequestorId(req),
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    };

    const authUrl = oauthClient.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: [YOUTUBE_UPLOAD_SCOPE, YOUTUBE_READ_SCOPE],
      state,
    });

    return res.status(200).json({ success: true, authUrl });
  } catch (error) {
    return handleControllerError(res, error);
  }
};

const getFrontendYoutubeUrl = (status) => {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
  const baseUrl = `${frontendUrl}/announcements/youtube`;
  return status ? `${baseUrl}?youtube=${encodeURIComponent(status)}` : baseUrl;
};

// Google redirects the browser here, so every outcome must be a redirect to the frontend, never JSON.
const connectYoutubeAccount = async (req, res) => {
  const redirectWithError = () => res.redirect(getFrontendYoutubeUrl('error'));

  try {
    if (req.query?.error) return redirectWithError();

    const parsed = oauthConnectionSchema.safeParse({
      code: req.query?.code,
      state: req.query?.state,
    });
    if (!parsed.success) return redirectWithError();
    const { code, state } = parsed.data;

    const pendingOAuth = req.session?.youtubeOAuth;
    if (
      !pendingOAuth ||
      pendingOAuth.expiresAt <= Date.now() ||
      !statesMatch(pendingOAuth.state, state)
    ) {
      return redirectWithError();
    }

    // The requestor was stored in the session by /auth-url; this request carries no JWT.
    const requestorId = pendingOAuth.userId;

    delete req.session.youtubeOAuth;
    const oauthClient = createOAuthClient();
    const { tokens } = await oauthClient.getToken(code);

    if (!tokens?.refresh_token) return redirectWithError();

    // Intentional trade-off: store OAuth credentials in req.session to avoid persisting
    // refresh tokens in MongoDB in this iteration. Multi-instance deployments or
    // restart durability require configuring a persistent express-session store.
    req.session.youtubeCredentials = tokens;
    req.session.youtubeConnectedUserId = requestorId;

    return res.redirect(getFrontendYoutubeUrl('connected'));
  } catch (error) {
    logger.logException(error, 'connectYoutubeAccount: OAuth token exchange failed');
    return redirectWithError();
  }
};

const disconnectYoutubeAccount = async (req, res) => {
  const credentials = req.session?.youtubeCredentials;
  const tokenToRevoke = credentials?.refresh_token || credentials?.access_token;

  if (tokenToRevoke && !hasMismatchedConnectedUser(req)) {
    try {
      const oauthClient = createOAuthClient();
      await oauthClient.revokeToken(tokenToRevoke);
    } catch (error) {
      logger.logException(error, 'disconnectYoutubeAccount: failed to revoke Google token');
    }
  }

  clearYoutubeSession(req);
  return res.status(200).json({ success: true, connected: false });
};

const getYoutubeCategories = async (req, res) => {
  try {
    const youtube = createYoutubeClient(req);
    const response = await youtube.videoCategories.list({
      part: ['snippet'],
      regionCode: req.query?.regionCode || 'US',
    });

    const categories = (response.data.items || [])
      .filter((category) => category.snippet?.assignable !== false)
      .map((category) => ({ id: category.id, title: category.snippet?.title }));

    return res.status(200).json({ success: true, categories });
  } catch (error) {
    return handleControllerError(res, error);
  }
};

const getYoutubeConnectionStatus = async (req, res) => {
  try {
    const connected = Boolean(req.session?.youtubeCredentials?.refresh_token);

    if (!connected) {
      return res.status(200).json({ success: true, connected: false });
    }

    if (hasMismatchedConnectedUser(req)) {
      clearYoutubeSession(req);
      return res.status(200).json({ success: true, connected: false });
    }

    const youtube = createYoutubeClient(req);
    const response = await youtube.channels.list({
      part: ['snippet'],
      mine: true,
    });
    const channel = response.data.items?.[0];

    return res.status(200).json({
      success: true,
      connected: true,
      account: channel
        ? {
            channelId: channel.id,
            channelName: channel.snippet?.title || null,
            thumbnail: channel.snippet?.thumbnails?.default?.url || null,
            customUrl: channel.snippet?.customUrl || null,
          }
        : null,
    });
  } catch (error) {
    return handleControllerError(res, error);
  }
};

const uploadVideo = async (req, res) => {
  try {
    validateVideoFile(req.file);
    const metadata = normalizeUploadMetadata(req.body || {});
    const youtube = createYoutubeClient(req);

    const response = await youtube.videos.insert({
      part: ['snippet', 'status'],
      notifySubscribers: metadata.notifySubscribers,
      requestBody: buildYoutubeRequestBody(metadata),
      media: {
        mimeType: req.file.mimetype,
        body: createVideoStream(req.file),
      },
    });

    const videoId = response?.data?.id;
    if (!videoId) {
      const uploadError = new Error('YouTube did not return a video ID');
      uploadError.statusCode = 502;
      throw uploadError;
    }

    return res.status(201).json({
      success: true,
      message: 'Video uploaded to YouTube successfully',
      video: {
        id: videoId,
        url: `${YOUTUBE_WATCH_URL}${videoId}`,
        title: response.data.snippet?.title || metadata.title,
        privacyStatus: response.data.status?.privacyStatus || metadata.privacyStatus,
      },
    });
  } catch (error) {
    return handleControllerError(res, error);
  }
};

module.exports = {
  getYoutubeAuthorizationUrl,
  connectYoutubeAccount,
  disconnectYoutubeAccount,
  getYoutubeCategories,
  getYoutubeConnectionStatus,
  uploadVideo,
  normalizeUploadMetadata,
  buildYoutubeRequestBody,
  youtubeMetadataSchema,
  videoFileSchema,
};
