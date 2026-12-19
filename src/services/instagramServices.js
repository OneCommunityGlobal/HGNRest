const axios = require('axios');

const GRAPH_API_VERSION = process.env.META_GRAPH_API_VERSION || 'v23.0';

const GRAPH_API_URL = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

const GRAPH_ID_PATTERN = /^\w{1,64}$/;

function assertValidGraphId(id, label) {
  if (typeof id !== 'string' || !GRAPH_ID_PATTERN.test(id)) {
    const safeId = typeof id === 'string' ? id.replace(/[\r\n\t]/g, ' ') : String(id);

    throw new Error(`Invalid ${label}: ${safeId}`);
  }

  return id;
}

function assertValidMediaUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid mediaUrl: ${JSON.stringify(url)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`mediaUrl must be https: ${JSON.stringify(url)}`);
  }
  return url;
}

const createMediaContainer = async ({
  instagramAccountId,
  accessToken,
  caption,
  mediaUrl,
  mediaType,
}) => {
  const safeAccountId = assertValidGraphId(instagramAccountId, 'instagramAccountId');
  const safeMediaUrl = assertValidMediaUrl(mediaUrl);
  const endpoint = `${GRAPH_API_URL}/${safeAccountId}/media`;

  const body = {
    caption,
    access_token: accessToken,
  };

  if (mediaType === 'VIDEO') {
    body.media_type = 'REELS';
    body.video_url = safeMediaUrl;
  } else {
    body.image_url = safeMediaUrl;
  }

  const response = await axios.post(endpoint, null, {
    params: body,
    timeout: 30000,
  });

  return response.data;
};

const waitForContainerReady = async ({
  creationId,
  accessToken,
  maxAttempts = 10,
  delayMs = 2000,
}) => {
  const safeCreationId = assertValidGraphId(creationId, 'creationId');
  const endpoint = `${GRAPH_API_URL}/${safeCreationId}`;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await axios.get(endpoint, {
      params: {
        fields: 'status_code',
        access_token: accessToken,
      },
      timeout: 15000,
    });

    const { status_code: statusCode } = response.data;

    if (statusCode === 'FINISHED') {
      return true;
    }

    if (statusCode === 'ERROR') {
      throw new Error('Instagram media processing failed.');
    }

    // statusCode is likely 'IN_PROGRESS' — wait and retry
    await new Promise((resolve) => {
      setTimeout(resolve, delayMs);
    });
  }

  throw new Error('Instagram media was not ready in time.');
};

const publishMediaContainer = async ({ instagramAccountId, accessToken, creationId }) => {
  const safeAccountId = assertValidGraphId(instagramAccountId, 'instagramAccountId');
  const safeCreationId = assertValidGraphId(creationId, 'creationId');
  const endpoint = `${GRAPH_API_URL}/${safeAccountId}/media_publish`;

  const response = await axios.post(endpoint, null, {
    params: {
      creation_id: safeCreationId,
      access_token: accessToken,
    },
    timeout: 30000,
  });

  return response.data;
};

const getMediaDetails = async ({ mediaId, accessToken }) => {
  const safeMediaId = assertValidGraphId(mediaId, 'mediaId');
  const endpoint = `${GRAPH_API_URL}/${safeMediaId}`;

  const response = await axios.get(endpoint, {
    params: {
      fields: 'id,permalink,media_type,timestamp',
      access_token: accessToken,
    },
    timeout: 15000,
  });

  return response.data;
};

const publishInstagramPost = async ({
  instagramAccountId,
  accessToken,
  caption,
  mediaUrl,
  mediaType,
}) => {
  const container = await createMediaContainer({
    instagramAccountId,
    accessToken,
    caption,
    mediaUrl,
    mediaType,
  });

  const creationId = container.id;

  if (!creationId) {
    throw new Error('Instagram did not return a creation ID.');
  }
  await waitForContainerReady({
    creationId,
    accessToken,
    maxAttempts: mediaType === 'VIDEO' ? 60 : 10,
  });
  let instagramMediaId;
  try {
    const published = await publishMediaContainer({ instagramAccountId, accessToken, creationId });
    instagramMediaId = published?.id;
    if (!instagramMediaId) throw new Error('Instagram did not return a media ID.');
  } catch (error) {
    // A network interruption or server error can happen after Meta has accepted the post.
    if (!error.response || error.response.status >= 500 || error.response.status === 408) {
      error.uncertainCreationId = creationId;
    }
    throw error;
  }

  // The media ID confirms publication. Missing metadata must never trigger another publish.
  const mediaDetails = await getMediaDetails({
    mediaId: instagramMediaId,
    accessToken,
  }).catch(() => ({}));

  return {
    creationId,
    instagramMediaId,
    permalink: mediaDetails?.permalink || null,
    mediaType: mediaDetails?.media_type || mediaType,
  };
};

module.exports = {
  createMediaContainer,
  waitForContainerReady,
  publishMediaContainer,
  getMediaDetails,
  publishInstagramPost,
};
