const mongoose = require('mongoose');
const AttendanceLog = require('../models/attendanceLog');
const Event = require('../models/event');
const UserProfile = require('../models/userProfile');
const logger = require('../startup/logger');
const {
  SUBJECT_TYPES,
  CHECK_IN_METHODS,
  createCheckInCode,
  parseCheckInCode,
  getCheckInWindow,
} = require('../utilities/attendanceCheckIn');

const IN_PERSON_LOCATION = 'In person';
const CHECKABLE_STATUSES = ['pending', 'no_show'];
const DUPLICATE_KEY_ERROR = 11000;
const HTTP = Object.freeze({ BAD_REQUEST: 400, NOT_FOUND: 404, CONFLICT: 409, GONE: 410 });

// Scanner-created logs get a stable external ID per user. The
// (eventId, participantExternalId) index is sparse, but on a compound index
// that only skips a document when every key is missing, so logs without an
// external ID all collide as (eventId, null).
const scannerExternalId = (userId) => `hgn-user:${userId}`;

// A duplicate on either per-person index means this person already has a
// log (another scan won the race). Any other duplicate is a real error.
const isSamePersonDuplicate = (error) =>
  error?.code === DUPLICATE_KEY_ERROR &&
  (error.keyPattern
    ? Boolean(error.keyPattern.participantId || error.keyPattern.participantExternalId)
    : /participant(Id|ExternalId)/.test(error.message));

const isObjectId = (value) => typeof value === 'string' && mongoose.Types.ObjectId.isValid(value);

const rejection = (status, result, error, extra = {}) => ({
  status,
  body: { result, error, ...extra },
});

const findRegistration = (event, userId) =>
  (event.resources || []).find((resource) => resource.userID?.toString() === userId);

const getParticipantName = async (event, userId) => {
  const registration = findRegistration(event, userId);
  if (registration?.name) return registration.name;

  const profile = await UserProfile.findById(userId).select('firstName lastName email').lean();
  if (!profile) return null;
  return `${profile.firstName || ''} ${profile.lastName || ''}`.trim() || profile.email || null;
};

// Checks the code and the event before anything is written. Returns either
// { rejected } or { event, parsed }.
const validateScan = async (eventId, code) => {
  if (!isObjectId(eventId)) {
    return { rejected: rejection(HTTP.BAD_REQUEST, 'invalid', 'Invalid eventId') };
  }

  const parsed = parseCheckInCode(code);
  if (!parsed) {
    return {
      rejected: rejection(HTTP.BAD_REQUEST, 'invalid', 'This code is not a valid check-in code.'),
    };
  }
  if (parsed.eventId !== eventId.toLowerCase()) {
    return {
      rejected: rejection(HTTP.CONFLICT, 'wrong_event', 'This code belongs to a different event.'),
    };
  }

  const event = await Event.findById(eventId);
  if (!event) {
    return { rejected: rejection(HTTP.NOT_FOUND, 'invalid', 'Event not found.') };
  }
  if (event.isActive === false) {
    return {
      rejected: rejection(HTTP.CONFLICT, 'event_inactive', 'This event is no longer active.'),
    };
  }
  if (event.location !== IN_PERSON_LOCATION) {
    return {
      rejected: rejection(
        HTTP.CONFLICT,
        'not_in_person',
        'On-site check-in is only for in-person events.',
      ),
    };
  }

  const checkInWindow = getCheckInWindow(event);
  const now = new Date();
  if (!checkInWindow) {
    return {
      rejected: rejection(HTTP.CONFLICT, 'not_open', 'This event has no valid start and end time.'),
    };
  }
  if (now < checkInWindow.opensAt) {
    return {
      rejected: rejection(HTTP.CONFLICT, 'not_open', 'Check-in has not opened yet.', checkInWindow),
    };
  }
  if (now > checkInWindow.closesAt) {
    return {
      rejected: rejection(
        HTTP.GONE,
        'expired',
        'Check-in for this event has closed.',
        checkInWindow,
      ),
    };
  }

  return { event, parsed };
};

// Resolves the attendee a valid code points at. Returns the existing log (if
// any) and the filter that identifies it, or null if the person isn't
// registered for this event.
const resolveAttendee = async (event, parsed) => {
  if (parsed.subjectType === SUBJECT_TYPES.ATTENDANCE) {
    const log = await AttendanceLog.findOne({ _id: parsed.subjectId, eventId: event._id });
    return log ? { log, filter: { _id: log._id, eventId: event._id } } : null;
  }

  const filter = { eventId: event._id, participantId: parsed.subjectId };
  const log = await AttendanceLog.findOne(filter);
  if (log) return { log, filter };

  if (!findRegistration(event, parsed.subjectId)) return null;
  return { log: null, filter };
};

// First scan for a registered user with no log yet. The unique per-person
// indexes make a concurrent duplicate for the same person fail, in which
// case the caller falls through to the conditional update.
const createCheckedInLog = async (event, parsed, checkInFields) => {
  const participantName = await getParticipantName(event, parsed.subjectId);
  try {
    return await AttendanceLog.create({
      eventId: event._id,
      participantId: parsed.subjectId,
      participantExternalId: scannerExternalId(parsed.subjectId),
      participantName: participantName || 'Registered participant',
      ...checkInFields,
    });
  } catch (error) {
    if (!isSamePersonDuplicate(error)) throw error;
    return null;
  }
};

const recordCheckIn = async ({ event, parsed, attendee, method, scannerId }) => {
  const checkInFields = {
    status: 'checked_in',
    checkInTime: new Date(),
    checkInMethod: method,
    checkedInBy: scannerId,
  };

  let record = attendee.log ? null : await createCheckedInLog(event, parsed, checkInFields);

  if (!record) {
    // Only one request can move a pending/no-show record to checked_in.
    record = await AttendanceLog.findOneAndUpdate(
      { ...attendee.filter, status: { $in: CHECKABLE_STATUSES } },
      { $set: checkInFields },
      { new: true },
    );
  }
  if (record) return { status: 200, body: { result: 'checked_in', record } };

  const current = await AttendanceLog.findOne(attendee.filter);
  if (current?.status === 'checked_in') {
    return { status: 200, body: { result: 'already_checked_in', record: current } };
  }
  if (current?.status === 'cancelled') {
    return rejection(HTTP.CONFLICT, 'cancelled', 'This registration was cancelled.');
  }
  return rejection(HTTP.CONFLICT, 'retry', 'Check-in could not be saved. Please scan again.');
};

const attendanceCheckInController = () => {
  const checkInByCode = async (req, res) => {
    try {
      const { eventId } = req.params;
      const { code, method } = req.body || {};

      const { rejected, event, parsed } = await validateScan(eventId, code);
      if (rejected) return res.status(rejected.status).json(rejected.body);

      const attendee = await resolveAttendee(event, parsed);
      if (!attendee) {
        const notRegistered = rejection(
          HTTP.NOT_FOUND,
          'not_registered',
          'This person is not registered for the event.',
        );
        return res.status(notRegistered.status).json(notRegistered.body);
      }

      const outcome = await recordCheckIn({
        event,
        parsed,
        attendee,
        method: CHECK_IN_METHODS.includes(method) ? method : 'qr',
        scannerId: req.user?.requestorId,
      });
      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      logger.logException(error);
      return res.status(500).json({ result: 'error', error: 'Check-in could not be saved.' });
    }
  };

  const getCheckInCodes = async (req, res) => {
    try {
      const { eventId } = req.params;
      if (!isObjectId(eventId)) {
        return res.status(400).json({ error: 'Invalid eventId' });
      }

      const event = await Event.findById(eventId);
      if (!event) {
        return res.status(404).json({ error: 'Event not found' });
      }

      const logs = await AttendanceLog.find({ eventId: event._id }).lean();
      const logByUser = new Map(
        logs.filter((log) => log.participantId).map((log) => [log.participantId.toString(), log]),
      );

      const registrants = (event.resources || [])
        .filter((resource) => resource.userID)
        .map((resource) => {
          const userId = resource.userID.toString();
          const log = logByUser.get(userId);
          logByUser.delete(userId);
          return {
            participantName: resource.name,
            participantId: userId,
            status: log?.status || 'pending',
            code: createCheckInCode({
              eventId,
              subjectType: SUBJECT_TYPES.USER,
              subjectId: userId,
            }),
          };
        });

      const loggedUsers = [...logByUser.values()].map((log) => ({
        participantName: log.participantName,
        participantId: log.participantId.toString(),
        status: log.status,
        code: createCheckInCode({
          eventId,
          subjectType: SUBJECT_TYPES.USER,
          subjectId: log.participantId.toString(),
        }),
      }));

      const externalAttendees = logs
        .filter((log) => !log.participantId)
        .map((log) => ({
          participantName: log.participantName,
          participantExternalId: log.participantExternalId,
          status: log.status,
          code: createCheckInCode({
            eventId,
            subjectType: SUBJECT_TYPES.ATTENDANCE,
            subjectId: log._id.toString(),
          }),
        }));

      return res.status(200).json([...registrants, ...loggedUsers, ...externalAttendees]);
    } catch (error) {
      logger.logException(error);
      return res.status(500).json({ error: 'Failed to load check-in codes' });
    }
  };

  const getMyCheckInCode = async (req, res) => {
    try {
      const { eventId } = req.params;
      const userId = req.user?.requestorId?.toString();

      if (!isObjectId(eventId) || !isObjectId(userId)) {
        return res.status(400).json({ error: 'Invalid request' });
      }

      const event = await Event.findById(eventId);
      if (!event) {
        return res.status(404).json({ error: 'Event not found' });
      }

      const hasLog = await AttendanceLog.findOne({ eventId: event._id, participantId: userId });
      if (!findRegistration(event, userId) && !hasLog) {
        return res.status(404).json({ error: 'You are not registered for this event' });
      }

      return res.status(200).json({
        code: createCheckInCode({ eventId, subjectType: SUBJECT_TYPES.USER, subjectId: userId }),
        window: getCheckInWindow(event),
      });
    } catch (error) {
      logger.logException(error);
      return res.status(500).json({ error: 'Failed to load check-in code' });
    }
  };

  return { checkInByCode, getCheckInCodes, getMyCheckInCode };
};

module.exports = attendanceCheckInController;
