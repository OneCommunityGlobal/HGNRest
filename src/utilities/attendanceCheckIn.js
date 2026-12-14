const crypto = require('crypto');
const config = require('../config');

// On-site check-in codes are signed, event-bound tokens printed as a QR code
// or on a bracelet. The signature stops anyone from editing a code to point at
// another person or event, so the scanner can trust the IDs inside it.
const CODE_VERSION = 'HGNATT1';
const SIGNATURE_LENGTH = 16; // base64url chars (96 bits)
const SUBJECT_TYPES = Object.freeze({ USER: 'u', ATTENDANCE: 'a' });
const CHECK_IN_METHODS = ['qr', 'bracelet'];

// Check-in opens before the event starts and closes shortly after it ends.
const CHECK_IN_OPENS_MINUTES_BEFORE_START = 60;
const CHECK_IN_CLOSES_MINUTES_AFTER_END = 30;
const MS_PER_MINUTE = 60 * 1000;

const CODE_PATTERN = new RegExp(
  `^${CODE_VERSION}\\.([a-f0-9]{24})\\.([ua])([a-f0-9]{24})\\.([A-Za-z0-9_-]{${SIGNATURE_LENGTH}})$`,
);

const getSigningKey = () =>
  crypto
    .createHmac('sha256', process.env.ATTENDANCE_CHECKIN_SECRET || config.JWT_SECRET)
    .update('hgn-attendance-checkin-v1')
    .digest();

const sign = (payload) =>
  crypto
    .createHmac('sha256', getSigningKey())
    .update(payload)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
    .slice(0, SIGNATURE_LENGTH);

const buildPayload = (eventId, subjectType, subjectId) =>
  `${CODE_VERSION}.${eventId}.${subjectType}${subjectId}`;

const createCheckInCode = ({ eventId, subjectType, subjectId }) => {
  const safeEventId = String(eventId).toLowerCase();
  const safeSubjectId = String(subjectId).toLowerCase();
  const payload = buildPayload(safeEventId, subjectType, safeSubjectId);
  return `${payload}.${sign(payload)}`;
};

const parseCheckInCode = (rawCode) => {
  if (typeof rawCode !== 'string') return null;

  const match = CODE_PATTERN.exec(rawCode.trim());
  if (!match) return null;

  const [, eventId, subjectType, subjectId, signature] = match;
  const expected = Buffer.from(sign(buildPayload(eventId, subjectType, subjectId)));
  const received = Buffer.from(signature);

  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return null;
  }

  return { eventId, subjectType, subjectId };
};

const toDate = (value) => {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const getCheckInWindow = (event) => {
  const start = toDate(event?.startTime) || toDate(event?.date);
  const end = toDate(event?.endTime) || start;

  if (!start || !end) return null;

  return {
    opensAt: new Date(start.getTime() - CHECK_IN_OPENS_MINUTES_BEFORE_START * MS_PER_MINUTE),
    closesAt: new Date(end.getTime() + CHECK_IN_CLOSES_MINUTES_AFTER_END * MS_PER_MINUTE),
  };
};

module.exports = {
  CODE_VERSION,
  SUBJECT_TYPES,
  CHECK_IN_METHODS,
  CHECK_IN_OPENS_MINUTES_BEFORE_START,
  CHECK_IN_CLOSES_MINUTES_AFTER_END,
  createCheckInCode,
  parseCheckInCode,
  getCheckInWindow,
};
