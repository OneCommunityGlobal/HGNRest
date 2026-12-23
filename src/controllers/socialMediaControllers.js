const { randomBytes } = require('node:crypto');
const notifyFailure = require('../utilities/pinterestFailure');
const tokens = require('../utilities/pinterestTokens');

const sandbox = process.env.PINTEREST_SANDBOX_API === 'true';
let pendingAuth;
let refreshing;
const axios = require('axios');
const pinterestSchedule = require('../models/pinterestSchedule');

const OAUTH_URL = 'https://api.pinterest.com/v5/oauth';

const PINTEREST_ENDPOINT = sandbox
  ? 'https://api-sandbox.pinterest.com/v5'
  : 'https://api.pinterest.com/v5';
const ONE_COMMUNITY_BOARD_NAME = 'OneCommunity';

// get access token from pinterest and store it
async function getPinterestAccessToken(authorizationCode) {
  const auth = `${process.env.PINTEREST_APP_ID}:${process.env.PINTEREST_APP_SECRET}`;
  const b64auth = Buffer.from(auth).toString('base64');

  const authHeaders = {
    Authorization: `Basic ${b64auth}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  const postData = new URLSearchParams({
    grant_type: 'authorization_code',
    code: authorizationCode,
    redirect_uri: process.env.PINTEREST_REDIRECT_URI,
  });

  const response = await axios.post(`${OAUTH_URL}/token`, postData.toString(), {
    headers: authHeaders,
  });

  const { access_token, refresh_token, expires_in } = response.data;
  if (!access_token || !(Number(expires_in) > 0))
    throw new Error('Invalid Pinterest token response');
  const expireTime = Date.now() + expires_in * 1000;

  const jsonToken = { accessToken: access_token, refreshToken: refresh_token, expireTime };
  await tokens.save(jsonToken);
  return jsonToken;
}
async function refreshPinterestAccessToken(tokenData) {
  const auth = `${process.env.PINTEREST_APP_ID}:${process.env.PINTEREST_APP_SECRET}`;
  const b64auth = Buffer.from(auth).toString('base64');

  const postData = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tokenData.refreshToken,
  });

  const response = await axios.post(`${OAUTH_URL}/token`, postData.toString(), {
    headers: {
      Authorization: `Basic ${b64auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
  });

  const { access_token, expires_in } = response.data;
  if (!access_token || !(Number(expires_in) > 0))
    throw new Error('Invalid Pinterest token response');
  const expireTime = Date.now() + expires_in * 1000;

  const updated = {
    ...tokenData,
    refreshToken: response.data.refresh_token || tokenData.refreshToken,
    accessToken: access_token,
    expireTime,
  };
  await tokens.save(updated);
  return updated;
}
async function fetchAccessToken() {
  if (sandbox) {
    if (!process.env.PINTEREST_SANDBOX_API_TOKEN) throw new Error('Sandbox token missing');
    return process.env.PINTEREST_SANDBOX_API_TOKEN;
  }
  const current = await tokens.read();
  if (current.accessToken && current.expireTime > Date.now() + 30000) return current.accessToken;
  if (!current.refreshToken) throw new Error('Reconnect Pinterest');
  if (!refreshing)
    refreshing = refreshPinterestAccessToken(current).finally(() => {
      refreshing = null;
    });
  return (await refreshing).accessToken;
}

async function getPinterestRequestHeaders() {
  const accessToken = await fetchAccessToken().catch(() => {
    throw new Error('Please re-authenticate Pinterest');
  });
  return { Authorization: `Bearer ${accessToken}` };
}

async function fetchBoardList() {
  const requestUrl = `${PINTEREST_ENDPOINT}/boards`;
  const headers = await getPinterestRequestHeaders();
  const response = await axios.get(requestUrl, {
    headers,
    responseType: 'json',
  });
  const boards = [...response.data.items];
  let { bookmark } = response.data;
  while (bookmark) {
    // eslint-disable-next-line no-await-in-loop
    const page = await axios.get(requestUrl, { headers, params: { bookmark } });
    boards.push(...page.data.items);
    bookmark = page.data.bookmark;
  }
  return boards;
}
function initiatePinterestAuth(_req, res) {
  if (
    sandbox ||
    (process.env.NODE_ENV === 'production' && !process.env.PINTEREST_TOKEN_SECRET_ID) ||
    !process.env.PINTEREST_APP_ID ||
    !process.env.PINTEREST_APP_SECRET ||
    !process.env.PINTEREST_REDIRECT_URI
  )
    return res.sendStatus(503);
  const scopes = ['pins:write', 'boards:read', 'boards:write'];
  const authUrl = new URL('https://www.pinterest.com/oauth/');
  authUrl.searchParams.set('client_id', process.env.PINTEREST_APP_ID);
  authUrl.searchParams.set('redirect_uri', process.env.PINTEREST_REDIRECT_URI);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', scopes.join(','));
  pendingAuth = { state: randomBytes(32).toString('hex'), expires: Date.now() + 600000 };
  authUrl.searchParams.set('state', pendingAuth.state);
  return res.json({ url: authUrl.toString() });
}

async function handlePinterestCallback(req, res) {
  const { code } = req.query;
  if (
    typeof code !== 'string' ||
    !code ||
    !pendingAuth ||
    pendingAuth.expires <= Date.now() ||
    req.query.state !== pendingAuth.state
  )
    return res.status(400).json({ error: 'Invalid or expired Pinterest authorization.' });
  try {
    pendingAuth = null;
    await getPinterestAccessToken(code);
    res.status(200).json({ message: 'Pinterest authenticated successfully.' });
  } catch (err) {
    res.status(500).json({ error: 'Pinterest authorization failed.' });
  }
}

async function createBoard(title, details) {
  const requestUrl = `${PINTEREST_ENDPOINT}/boards`;
  const postData = { name: title, description: details, privacy: 'PUBLIC' };
  const createPinHeaders = await getPinterestRequestHeaders();

  const response = await axios.post(requestUrl, postData, {
    headers: createPinHeaders,
    responseType: 'json',
  });

  return response.data;
}

async function getPostData(requestBody) {
  const boardList = await fetchBoardList();

  const name = requestBody.boardName?.trim() || ONE_COMMUNITY_BOARD_NAME;
  let board = boardList.find((item) => item.name.toLowerCase() === name.toLowerCase());
  if (!board && name === ONE_COMMUNITY_BOARD_NAME)
    board = await createBoard(name, 'Updates from One Community');
  if (!board) throw new RangeError('Choose an existing Pinterest board.');
  const boardId = board.id;

  // Process content
  let sourceType;
  const { imgType } = requestBody;
  let mediaSourceItems;
  const { mediaItems } = requestBody;
  let mediaSource;

  if (imgType === 'FILE') {
    // Process upload image file
    const contentType = mediaItems.split(';')[0].split(':')[1].trim();
    const data = mediaItems.split(',')[1].trim();

    mediaSourceItems = { content_type: contentType, data };
    sourceType = 'image_base64';
    mediaSource = { source_type: sourceType, ...mediaSourceItems };
  } else {
    // Process url image source
    mediaSourceItems = { url: mediaItems.url };
    sourceType = 'image_url';
    mediaSource = { source_type: sourceType, ...mediaSourceItems };
  }
  const { description } = requestBody;
  const { title } = requestBody;

  const postData = { board_id: boardId, description, title, media_source: mediaSource };

  if (requestBody.destinationLink) postData.link = requestBody.destinationLink;
  if (requestBody.altCaption) postData.alt_text = requestBody.altCaption;
  if (requestBody.pinTag)
    postData.description = [description, requestBody.pinTag].filter(Boolean).join(' ');
  return postData;
}

// Send post pin request to Pinterest API
async function postPinImmediately(postData) {
  const requestUrl = `${PINTEREST_ENDPOINT}/pins`;
  return axios.post(requestUrl, postData, {
    timeout: 30000,
    headers: await getPinterestRequestHeaders(),
    responseType: 'json',
  });
}

function validUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function validPin(body) {
  const {
    title,
    description = '',
    boardName = 'OneCommunity',
    destinationLink = '',
    altCaption = '',
    pinTag = '',
    mediaItems,
    imgType,
  } = body;
  if (
    ![title, description, boardName, destinationLink, altCaption, pinTag].every(
      (v) => typeof v === 'string',
    )
  )
    return false;
  if (
    title.trim().length < 2 ||
    title.length > 100 ||
    !boardName.trim() ||
    boardName.length > 50 ||
    [description, pinTag].filter(Boolean).join(' ').length > 500 ||
    altCaption.length > 500 ||
    (destinationLink && !validUrl(destinationLink))
  )
    return false;
  if (imgType === 'FILE') {
    const maxBytes = 5 * 1024 * 1024;
    if (typeof mediaItems !== 'string' || mediaItems.length > Math.ceil(maxBytes / 3) * 4 + 32)
      return false;
    const match = /^data:image[/](png|jpeg);base64,([a-zA-Z0-9+/]+=*)$/.exec(mediaItems);
    if (!match) return false;
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > maxBytes || bytes.toString('base64') !== match[2]) return false;
    const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    const jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    if (match[1] === 'png' ? !png : !jpeg) return false;
    try {
      const sharp = require('sharp');
      await sharp(bytes, { limitInputPixels: 25000000, failOn: 'warning' }).resize(1, 1).toBuffer();
      return true;
    } catch {
      return false;
    }
  }
  return imgType === 'URL' && typeof mediaItems?.url === 'string' && validUrl(mediaItems.url);
}

function pinError(res, error) {
  if (error instanceof RangeError)
    return res.status(400).json({ error: 'Choose an existing Pinterest board.' });
  const status = error.response?.status || 500;
  console.error('Pinterest request failed:', status);
  return res
    .status(status)
    .json({ error: 'Pinterest request failed. Check the connection and pin details.' });
}

async function createPin(req, res) {
  if (!(await validPin(req.body))) return res.status(400).json({ error: 'Invalid pin details.' });
  try {
    const response = await postPinImmediately(await getPostData(req.body));
    return res.status(200).json(response.data);
  } catch (error) {
    if (!(error instanceof RangeError)) await notifyFailure(req.body.title, true);
    return pinError(res, error);
  }
}

const editable = (id) => ({ _id: id, status: { $in: [null, 'pending', 'failed'] } });
async function schedulePin(req, res) {
  const { scheduledTime, boardName = 'OneCommunity', pinTag = '' } = req.body;
  if (
    !(await validPin(req.body)) ||
    typeof scheduledTime !== 'string' ||
    !/(Z|[+-][0-9]{2}:[0-9]{2})$/.test(scheduledTime) ||
    !(Date.parse(scheduledTime) > Date.now())
  )
    return res.status(400).json({ error: 'Provide valid pin details and a future time.' });
  try {
    const postData = JSON.stringify(await getPostData(req.body));
    const fields = { postData, scheduledTime, boardName, pinTag, status: 'pending', attempts: 0 };
    if (req.params?.id) {
      const changed = await pinterestSchedule.findOneAndUpdate(editable(req.params.id), {
        $set: fields,
        $unset: { retryAt: 1, lastError: 1, processingStartedAt: 1 },
      });
      if (!changed) return res.sendStatus(409);
    } else {
      await new pinterestSchedule(fields).save();
    }
    return res.status(200).send();
  } catch (error) {
    return pinError(res, error);
  }
}

async function publishScheduledPin(req, res) {
  let pin;
  const claim = { _id: req.params.id, status: 'processing', processingStartedAt: new Date() };
  try {
    pin = await pinterestSchedule.findOneAndUpdate(editable(req.params.id), {
      $set: { status: claim.status, processingStartedAt: claim.processingStartedAt },
    });
    if (!pin) return res.sendStatus(409);
    await postPinImmediately(JSON.parse(pin.postData));
  } catch (error) {
    if (pin) {
      const result = await pinterestSchedule
        .updateOne(claim, {
          $set: { status: 'failed', lastError: 'Check Pinterest before retrying' },
        })
        .catch(() => console.error('Pinterest queue update failed'));
      if (result?.modifiedCount) await notifyFailure('Scheduled pin ' + pin._id, true);
    }
    return pinError(res, error);
  }
  await pinterestSchedule
    .deleteOne(claim)
    .catch(() => console.error('Published pin cleanup failed'));
  return res.sendStatus(204);
}

async function fetchScheduledPin(_req, res) {
  try {
    return res.status(200).json(await pinterestSchedule.find());
  } catch {
    return res.status(500).send('Failed to fetch scheduled pins');
  }
}
async function deletedScheduledPin(req, res) {
  try {
    const result = await pinterestSchedule.deleteOne(editable(req.params.id));
    if (!result.deletedCount) return res.sendStatus(409);
    return res.status(200).send('Scheduled pin post deleted successfully!');
  } catch {
    return res.status(500).send('Failed to delete scheduled pin post!');
  }
}

module.exports = {
  publishScheduledPin,
  createPin,
  fetchBoardList,
  createBoard,
  schedulePin,
  fetchScheduledPin,
  deletedScheduledPin,
  postPinImmediately,
  initiatePinterestAuth,
  handlePinterestCallback,
};
