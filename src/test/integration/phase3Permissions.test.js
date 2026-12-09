// HGN Phase 3 permissions, end to end: real global auth middleware, routers, controllers,
// models and role permissions against an in-memory MongoDB. Every request carries a signed
// JWT, exactly like a direct API call from a browser or curl.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase3-permissions-test-secret';

const express = require('express');
const mongoose = require('mongoose');
const moment = require('moment');
const jwt = require('jsonwebtoken');
const request = require('supertest');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const config = require('../../config');
const Role = require('../../models/role');
const UserProfile = require('../../models/userProfile');
const Event = require('../../models/event');
const FAQ = require('../../models/faqs');
const AttendanceLog = require('../../models/attendanceLog');
const RescheduleEvent = require('../../models/rescheduleEvent');
const createInitialPermissions = require('../../utilities/createInitialPermissions');
const rolesController = require('../../controllers/rolesController');
const {
  PHASE3_ROLES,
  COMMUNITY_PORTAL_PERMISSIONS: CP,
} = require('../../constants/communityPortalRoles');

const { permissionsRoles, assertUniqueRoleNames } = createInitialPermissions;

const buildApp = () => {
  const app = express();
  // eslint-disable-next-line global-require
  require('../../startup/middleware')(app);
  /* eslint-disable global-require */
  app.use('/api', require('../../routes/eventRouter'));
  app.use('/api', require('../../routes/attendanceRouter'));
  app.use('/api', require('../../routes/faqRouter'));
  app.use('/api/issues', require('../../routes/bmdashboard/IssuesRouter'));
  app.use('/api/communityportal/activities', require('../../routes/activityRouter'));
  /* eslint-enable global-require */
  return app;
};

const users = {};
const tokens = {};

const makeUser = async (key, role) => {
  const _id = new mongoose.Types.ObjectId();
  await UserProfile.collection.insertOne({
    _id,
    role,
    firstName: key,
    lastName: 'Tester',
    email: `${key.toLowerCase()}@example.com`,
    isActive: true,
    permissions: { frontPermissions: [], backPermissions: [], removedDefaultPermissions: [] },
  });
  users[key] = _id.toString();
  // Same claims as a Community Portal (secondary) login token.
  tokens[key] = jwt.sign(
    {
      userid: _id.toString(),
      role,
      permissions: { frontPermissions: [], backPermissions: [] },
      access: { canAccessBMPortal: true },
      expiryTimestamp: moment().add(1, 'day').toISOString(),
    },
    config.JWT_SECRET,
  );
};

const seedRoles = async () => {
  await Role.deleteMany({});
  await Role.insertMany(
    permissionsRoles.map(({ roleName, permissions }) => ({ roleName, permissions })),
  );
};

const baseEvent = (overrides = {}) => ({
  title: 'Garden build',
  type: 'Workshop',
  location: 'In person',
  description: 'Build raised beds',
  maxAttendees: 20,
  ...overrides,
});

let mongoServer;
let app;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongoose.connect(mongoServer.getUri(), { useNewUrlParser: true, useUnifiedTopology: true });
  await seedRoles();
  await makeUser('Owner', 'Owner');
  await makeUser('Admin', 'Administrator');
  await makeUser('OrganizerA', PHASE3_ROLES.ACTIVITY_ORGANIZER);
  await makeUser('OrganizerB', PHASE3_ROLES.ACTIVITY_ORGANIZER);
  await makeUser('Visitor', PHASE3_ROLES.VISITOR);
  await makeUser('ResourceA', PHASE3_ROLES.RESOURCE_MANAGER);
  await makeUser('ResourceB', PHASE3_ROLES.RESOURCE_MANAGER);
  await makeUser('Volunteer', 'Volunteer');
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

const as = (key) => ({ Authorization: tokens[key] });

const createEventAs = async (key, overrides) => {
  const res = await request(app).post('/api/events').set(as(key)).send(baseEvent(overrides));
  expect(res.status).toBe(201);
  return res.body;
};

describe('Phase 3 roles', () => {
  it('defines Visitor, Activity Organizer and Resource Manager exactly once', () => {
    const names = permissionsRoles.map((r) => r.roleName.toLowerCase());
    Object.values(PHASE3_ROLES).forEach((roleName) => {
      expect(names.filter((n) => n === roleName.toLowerCase())).toHaveLength(1);
    });
    expect(() => assertUniqueRoleNames(permissionsRoles)).not.toThrow();
    expect(() =>
      assertUniqueRoleNames([{ roleName: 'Visitor' }, { roleName: 'visitor ' }]),
    ).toThrow(/Duplicate role definition/);
  });

  it('gives each role only its Phase 3 permissions and keeps Owner/Administrator full access', () => {
    const perms = (name) => permissionsRoles.find((r) => r.roleName === name).permissions;
    expect(perms(PHASE3_ROLES.VISITOR)).toEqual([]);
    expect(perms(PHASE3_ROLES.ACTIVITY_ORGANIZER)).toEqual([
      CP.CREATE_EVENTS,
      CP.MANAGE_OWN_EVENTS,
    ]);
    expect(perms(PHASE3_ROLES.RESOURCE_MANAGER)).toEqual([CP.MANAGE_ASSIGNED_RESOURCES]);
    ['Owner', 'Administrator'].forEach((name) => {
      expect(perms(name)).toEqual(expect.arrayContaining(Object.values(CP)));
      // existing admin permissions are untouched
      expect(perms(name)).toEqual(expect.arrayContaining(['manageFAQs', 'putUserProfile']));
    });
  });

  it('does not create a Community Member role: members are HGN accounts with portal access', () => {
    expect(permissionsRoles.map((r) => r.roleName.toLowerCase())).not.toContain('community member');
  });

  it('seeding reuses an existing role with different casing instead of duplicating it', async () => {
    await Role.deleteMany({});
    await Role.create({ roleName: 'visitor', permissions: [] });
    await createInitialPermissions();
    expect(await Role.countDocuments({ roleName: /^visitor$/i })).toBe(1);
    expect(await Role.countDocuments({ roleName: PHASE3_ROLES.ACTIVITY_ORGANIZER })).toBe(1);
    // seeding twice stays idempotent
    await createInitialPermissions();
    expect(await Role.countDocuments({ roleName: PHASE3_ROLES.RESOURCE_MANAGER })).toBe(1);
    await seedRoles();
  });

  it('POST role rejects a duplicate role name (case-insensitive) with 409', async () => {
    const { createNewRole } = rolesController(Role);
    const res = { status: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
    await createNewRole(
      {
        body: {
          requestor: { requestorId: users.Owner, role: 'Owner' },
          roleName: '  activity organizer ',
          permissions: [],
        },
      },
      res,
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(await Role.countDocuments({ roleName: /activity organizer/i })).toBe(1);
  });
});

describe('Community Member account mapping', () => {
  it('lets an HGN account in only after the Community Portal login', async () => {
    const hgnOnlyToken = jwt.sign(
      {
        userid: users.Visitor,
        role: PHASE3_ROLES.VISITOR,
        access: { canAccessBMPortal: false },
        expiryTimestamp: moment().add(1, 'day').toISOString(),
      },
      config.JWT_SECRET,
    );
    expect(
      (await request(app).get('/api/events').set({ Authorization: hgnOnlyToken })).status,
    ).toBe(403);
    expect((await request(app).get('/api/events').set(as('Visitor'))).status).toBe(200);
  });

  it('rejects requests without a token', async () => {
    expect((await request(app).post('/api/events').send(baseEvent())).status).toBe(401);
  });
});

describe('Visitor permissions', () => {
  it('cannot create events', async () => {
    const res = await request(app).post('/api/events').set(as('Visitor')).send(baseEvent());
    expect(res.status).toBe(403);
  });

  it('can submit an issue', async () => {
    const res = await request(app)
      .post('/api/issues')
      .set(as('Visitor'))
      .send({ projectName: 'Garden', equipmentIssues: 1 });
    expect(res.status).toBe(201);
  });

  it('can check themselves in on site, once, and never someone else', async () => {
    const event = await createEventAs('OrganizerA');
    const first = await request(app)
      .post(`/api/attendance/event/${event._id}/check-in`)
      .set(as('Visitor'))
      .send({ participantId: users.Volunteer, status: 'no_show' });
    expect(first.status).toBe(201);
    expect(first.body.participantId).toBe(users.Visitor);
    expect(first.body.status).toBe('checked_in');

    const again = await request(app)
      .post(`/api/attendance/event/${event._id}/check-in`)
      .set(as('Visitor'));
    expect(again.status).toBe(200);
    expect(await AttendanceLog.countDocuments({ eventId: event._id })).toBe(1);

    const second = await request(app)
      .post(`/api/attendance/event/${event._id}/check-in`)
      .set(as('Volunteer'));
    expect(second.status).toBe(201);
    expect(await AttendanceLog.countDocuments({ eventId: event._id })).toBe(2);
  });
});

describe('Attendance correction', () => {
  let attendanceId;
  let eventId;

  beforeAll(async () => {
    const event = await Event.create({ ...baseEvent(), createdBy: users.OrganizerA });
    eventId = event._id.toString();
    const record = await AttendanceLog.create({
      eventId,
      participantId: users.Volunteer,
      participantName: 'Volunteer Tester',
      status: 'pending',
    });
    attendanceId = record._id.toString();
  });

  it.each(['Visitor', 'OrganizerA', 'ResourceA', 'Volunteer'])(
    '%s gets 403 for manual correction (update, create, delete)',
    async (key) => {
      const put = await request(app)
        .put(`/api/attendance/${attendanceId}`)
        .set(as(key))
        .send({ status: 'checked_in' });
      expect(put.status).toBe(403);
      const post = await request(app)
        .post('/api/attendance')
        .set(as(key))
        .send({ eventId, participantName: 'X' });
      expect(post.status).toBe(403);
      const del = await request(app).delete(`/api/attendance/${attendanceId}`).set(as(key));
      expect(del.status).toBe(403);
      expect((await AttendanceLog.findById(attendanceId)).status).toBe('pending');
    },
  );

  it.each([
    ['Owner', 'checked_in'],
    ['Admin', 'no_show'],
  ])('%s can correct attendance', async (key, status) => {
    const res = await request(app)
      .put(`/api/attendance/${attendanceId}`)
      .set(as(key))
      .send({ status });
    expect(res.status).toBe(200);
    expect((await AttendanceLog.findById(attendanceId)).status).toBe(status);
  });

  it('a Visitor cannot undo a finalized no-show by checking in', async () => {
    await AttendanceLog.create({
      eventId,
      participantId: users.Visitor,
      participantExternalId: users.Visitor,
      participantName: 'Visitor Tester',
      status: 'no_show',
    });
    const res = await request(app)
      .post(`/api/attendance/event/${eventId}/check-in`)
      .set(as('Visitor'));
    expect(res.status).toBe(409);
  });
});

describe('Activity Organizer permissions', () => {
  it('creates events owned by themselves, whatever createdBy the body claims', async () => {
    const event = await createEventAs('OrganizerA', { createdBy: users.OrganizerB });
    expect(event.createdBy).toBe(users.OrganizerA);
  });

  it('edits only their own events', async () => {
    const event = await createEventAs('OrganizerA');
    const own = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('OrganizerA'))
      .send({ title: 'Renamed', createdBy: users.OrganizerB, currentAttendees: 99 });
    expect(own.status).toBe(200);
    expect(own.body.title).toBe('Renamed');
    expect(own.body.createdBy).toBe(users.OrganizerA);
    expect(own.body.currentAttendees).toBe(0);

    for (const key of ['OrganizerB', 'Visitor', 'ResourceA']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app)
        .put(`/api/events/${event._id}`)
        .set(as(key))
        .send({ title: 'Hijack' });
      expect(res.status).toBe(403);
    }
    expect((await Event.findById(event._id)).title).toBe('Renamed');

    const admin = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('Admin'))
      .send({ title: 'By admin' });
    expect(admin.status).toBe(200);
  });

  it('cannot manage an event without createdBy (legacy) unless they manage all events', async () => {
    const legacy = await Event.create(baseEvent());
    expect(
      (
        await request(app)
          .put(`/api/events/${legacy._id}`)
          .set(as('OrganizerA'))
          .send({ title: 'x' })
      ).status,
    ).toBe(403);
    expect(
      (await request(app).put(`/api/events/${legacy._id}`).set(as('Owner')).send({ title: 'x' }))
        .status,
    ).toBe(200);
  });
});

describe('Event-scoped FAQs', () => {
  let eventA;
  let eventB;
  let faqA;

  beforeAll(async () => {
    eventA = await createEventAs('OrganizerA', { title: 'Event A' });
    eventB = await createEventAs('OrganizerB', { title: 'Event B' });
  });

  it('organizer creates FAQs for their own event', async () => {
    const res = await request(app)
      .post(`/api/events/${eventA._id}/faqs`)
      .set(as('OrganizerA'))
      .send({ question: 'Bring gloves?', answer: 'Yes', category: 'Logistics' });
    expect(res.status).toBe(201);
    expect(res.body.eventId).toBe(eventA._id);
    faqA = res.body;
  });

  it.each(['OrganizerB', 'Visitor', 'ResourceA', 'Volunteer'])(
    "%s cannot create FAQs on another organizer's event",
    async (key) => {
      const res = await request(app)
        .post(`/api/events/${eventA._id}/faqs`)
        .set(as(key))
        .send({ question: 'Q', answer: 'A' });
      expect(res.status).toBe(403);
    },
  );

  it("participants read the selected event's FAQs only, read-only", async () => {
    const res = await request(app).get(`/api/events/${eventA._id}/faqs`).set(as('Visitor'));
    expect(res.status).toBe(200);
    expect(res.body.canManage).toBe(false);
    expect(res.body.faqs.map((f) => f.question)).toEqual(['Bring gloves?']);

    const other = await request(app).get(`/api/events/${eventB._id}/faqs`).set(as('Visitor'));
    expect(other.body.faqs).toEqual([]);

    const owner = await request(app).get(`/api/events/${eventA._id}/faqs`).set(as('OrganizerA'));
    expect(owner.body.canManage).toBe(true);
  });

  it('organizer edits their own FAQ; others get 403', async () => {
    const own = await request(app)
      .put(`/api/events/${eventA._id}/faqs/${faqA._id}`)
      .set(as('OrganizerA'))
      .send({ answer: 'Yes, and water' });
    expect(own.status).toBe(200);
    expect(own.body.answer).toBe('Yes, and water');

    const other = await request(app)
      .put(`/api/events/${eventA._id}/faqs/${faqA._id}`)
      .set(as('OrganizerB'))
      .send({ answer: 'No' });
    expect(other.status).toBe(403);
    const del = await request(app)
      .delete(`/api/events/${eventA._id}/faqs/${faqA._id}`)
      .set(as('Visitor'));
    expect(del.status).toBe(403);
    expect((await FAQ.findById(faqA._id)).answer).toBe('Yes, and water');
  });

  it("blocks cross-event access: own event id + another event's FAQ id", async () => {
    const put = await request(app)
      .put(`/api/events/${eventB._id}/faqs/${faqA._id}`)
      .set(as('OrganizerB'))
      .send({ answer: 'Hijacked' });
    expect(put.status).toBe(404);
    const del = await request(app)
      .delete(`/api/events/${eventB._id}/faqs/${faqA._id}`)
      .set(as('OrganizerB'));
    expect(del.status).toBe(404);
    expect((await FAQ.findById(faqA._id)).answer).toBe('Yes, and water');
  });

  it('keeps event FAQs out of the site-wide FAQ list and its edit routes', async () => {
    const list = await request(app).get('/api/faqs');
    expect(list.status).toBe(200);
    expect(list.body.map((f) => f._id)).not.toContain(faqA._id);

    const sitePut = await request(app)
      .put(`/api/faqs/${faqA._id}`)
      .set(as('Owner'))
      .send({ question: 'x', answer: 'y' });
    // Owner has manageFAQs but must use the event route for event FAQs
    expect(sitePut.status).toBe(404);
  });

  it('Owner/Administrator can manage FAQs on any event', async () => {
    const res = await request(app)
      .post(`/api/events/${eventB._id}/faqs`)
      .set(as('Admin'))
      .send({ question: 'Parking?', answer: 'Lot B' });
    expect(res.status).toBe(201);
    const del = await request(app)
      .delete(`/api/events/${eventB._id}/faqs/${res.body._id}`)
      .set(as('Owner'));
    expect(del.status).toBe(200);
  });
});

describe('Resource Manager permissions', () => {
  let event;
  let resourceId;

  beforeAll(async () => {
    event = await createEventAs('OrganizerA', { title: 'Resource event' });
    const res = await request(app)
      .post(`/api/events/${event._id}/managed-resources`)
      .set(as('OrganizerA'))
      .send({ name: 'Projector', managedBy: users.ResourceA });
    expect(res.status).toBe(201);
    resourceId = res.body._id;
  });

  it('updates the state of a resource assigned to them, but cannot rename or reassign it', async () => {
    const res = await request(app)
      .put(`/api/events/${event._id}/managed-resources/${resourceId}`)
      .set(as('ResourceA'))
      .send({ status: 'reserved', quantity: 2, name: 'Mine now', managedBy: users.ResourceB });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('reserved');
    expect(res.body.quantity).toBe(2);
    expect(res.body.name).toBe('Projector');
    expect(res.body.managedBy).toBe(users.ResourceA);
  });

  it.each(['ResourceB', 'Visitor', 'OrganizerB'])(
    '%s cannot manage a resource not assigned to them',
    async (key) => {
      const res = await request(app)
        .put(`/api/events/${event._id}/managed-resources/${resourceId}`)
        .set(as(key))
        .send({ status: 'unavailable' });
      expect(res.status).toBe(403);
    },
  );

  it('cannot add or remove event resources', async () => {
    const add = await request(app)
      .post(`/api/events/${event._id}/managed-resources`)
      .set(as('ResourceA'))
      .send({ name: 'Chairs' });
    expect(add.status).toBe(403);
    const del = await request(app)
      .delete(`/api/events/${event._id}/managed-resources/${resourceId}`)
      .set(as('ResourceA'));
    expect(del.status).toBe(403);
  });

  it('the organizer and Owner can reassign and remove resources', async () => {
    const reassign = await request(app)
      .put(`/api/events/${event._id}/managed-resources/${resourceId}`)
      .set(as('OrganizerA'))
      .send({ managedBy: users.ResourceB });
    expect(reassign.status).toBe(200);
    // the previous assignee loses access immediately
    const old = await request(app)
      .put(`/api/events/${event._id}/managed-resources/${resourceId}`)
      .set(as('ResourceA'))
      .send({ status: 'available' });
    expect(old.status).toBe(403);
    const del = await request(app)
      .delete(`/api/events/${event._id}/managed-resources/${resourceId}`)
      .set(as('Owner'));
    expect(del.status).toBe(200);
  });

  it('event PUT cannot overwrite registrations or managed resources', async () => {
    const res = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('OrganizerA'))
      .send({ resources: [], managedResources: [{ name: 'x' }], waitlist: [] });
    expect(res.status).toBe(200);
    expect(res.body.managedResources).toHaveLength(0);
  });
});

describe('Event rescheduling authorization', () => {
  let activityId;
  const payload = {
    options: [{ dateISO: '2030-01-05', start: '10:00', end: '11:00' }],
    reason: 'Rain',
    timezone: 'UTC',
  };

  beforeAll(async () => {
    const activity = await RescheduleEvent.create({
      title: 'Picnic',
      date: new Date('2030-01-01T10:00:00Z'),
      organizer: users.OrganizerA,
      participants: [users.Volunteer],
    });
    activityId = activity._id.toString();
  });

  const notify = (key, id = activityId) =>
    request(app)
      .post(`/api/communityportal/activities/${id}/reschedule/notify`)
      .set(as(key))
      .send(payload);

  it.each(['OrganizerB', 'Visitor', 'ResourceA', 'Volunteer'])(
    '%s cannot reschedule or notify for an activity they do not organize',
    async (key) => {
      const res = await notify(key);
      expect(res.status).toBe(403);
      // no poll was created, so nothing was sent
      const poll = await request(app)
        .get(`/api/communityportal/activities/${activityId}/reschedule/poll`)
        .set(as('Owner'));
      expect(poll.status).toBe(404);
    },
  );

  it('blocks Community Portal events the requestor does not own', async () => {
    const event = await Event.create({ ...baseEvent(), createdBy: users.OrganizerA });
    expect((await notify('OrganizerB', event._id.toString())).status).toBe(403);
  });

  it('the organizer can reschedule their own activity', async () => {
    const res = await notify('OrganizerA');
    expect(res.status).toBe(200);
    expect(res.body.activityId).toBe(activityId);
  });

  it('Owner can reschedule any activity, including the local mock one', async () => {
    expect((await notify('Owner')).status).toBe(200);
    expect((await notify('OrganizerA', '1')).status).toBe(403);
    expect((await notify('Admin', '1')).status).toBe(200);
  });

  it('returns 404 for an unknown activity and 401 without a token', async () => {
    expect((await notify('OrganizerA', new mongoose.Types.ObjectId().toString())).status).toBe(404);
    const res = await request(app)
      .post(`/api/communityportal/activities/${activityId}/reschedule/notify`)
      .send(payload);
    expect(res.status).toBe(401);
  });
});

describe('Event creation ignores server-controlled fields', () => {
  it('drops ownership, counts, registrations and managed resources from the body', async () => {
    const res = await request(app)
      .post('/api/events')
      .set(as('OrganizerA'))
      .send(
        baseEvent({
          createdBy: users.OrganizerB,
          currentAttendees: 99,
          waitlist: [{ userId: users.Visitor }],
          resources: [{ name: 'Fake registrant', userID: users.Visitor }],
          managedResources: [{ name: 'Smuggled', managedBy: users.ResourceA }],
          attendeesThreshold: 1,
          status: 'Filling Fast',
        }),
      );
    expect(res.status).toBe(201);
    expect(res.body.createdBy).toBe(users.OrganizerA);
    expect(res.body.currentAttendees).toBe(0);
    expect(res.body.waitlist).toEqual([]);
    expect(res.body.resources).toEqual([]);
    expect(res.body.managedResources).toEqual([]);
    expect(res.body.attendeesThreshold).toBe(15);
    expect(res.body.status).toBe('Filling Fast');
  });
});

describe('Event and managed-resource input validation', () => {
  let event;
  let resourceId;
  const missingId = () => new mongoose.Types.ObjectId().toString();

  beforeAll(async () => {
    event = await createEventAs('OrganizerA', { title: 'Validation event' });
    const res = await request(app)
      .post(`/api/events/${event._id}/managed-resources`)
      .set(as('OrganizerA'))
      .send({ name: 'Tables', managedBy: '' });
    expect(res.status).toBe(201);
    expect(res.body.managedBy).toBeNull();
    resourceId = res.body._id;
  });

  afterEach(() => jest.restoreAllMocks());

  it('returns 400 for a bad event id and 404 for an unknown event', async () => {
    const bad = await request(app).put('/api/events/not-an-id').set(as('Owner')).send({});
    expect(bad.status).toBe(400);
    const missing = await request(app).put(`/api/events/${missingId()}`).set(as('Owner')).send({});
    expect(missing.status).toBe(404);
  });

  it('returns 400 when an event update fails validation', async () => {
    const res = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('OrganizerA'))
      .send({ type: 'Not a type' });
    expect(res.status).toBe(400);
  });

  it('returns 500 when saving the event fails unexpectedly', async () => {
    jest.spyOn(Event.prototype, 'save').mockRejectedValueOnce(new Error('db down'));
    const res = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('OrganizerA'))
      .send({ title: 'New title' });
    expect(res.status).toBe(500);
  });

  it('returns 500 when the event lookup fails in the access check', async () => {
    jest.spyOn(Event, 'findById').mockRejectedValueOnce(new Error('db down'));
    const res = await request(app)
      .put(`/api/events/${event._id}`)
      .set(as('OrganizerA'))
      .send({ title: 'x' });
    expect(res.status).toBe(500);
  });

  it('validates new managed resources', async () => {
    const post = (body) =>
      request(app)
        .post(`/api/events/${event._id}/managed-resources`)
        .set(as('OrganizerA'))
        .send(body);
    expect((await post({ name: '   ' })).status).toBe(400);
    expect((await post({ name: 'Chairs', managedBy: 'nobody' })).status).toBe(400);
    expect((await post({ name: 'Chairs', status: 'stolen' })).status).toBe(400);
    jest.spyOn(Event.prototype, 'save').mockRejectedValueOnce(new Error('db down'));
    expect((await post({ name: 'Chairs' })).status).toBe(500);
  });

  it('validates managed-resource updates', async () => {
    const put = (id, rid, body = {}) =>
      request(app)
        .put(`/api/events/${id}/managed-resources/${rid}`)
        .set(as('OrganizerA'))
        .send(body);
    expect((await put('bad', resourceId)).status).toBe(400);
    expect((await put(event._id, 'bad')).status).toBe(400);
    expect((await put(missingId(), resourceId)).status).toBe(404);
    expect((await put(event._id, missingId())).status).toBe(404);
    expect((await put(event._id, resourceId, { managedBy: 'nobody' })).status).toBe(400);
    expect((await put(event._id, resourceId, { status: 'stolen' })).status).toBe(400);

    const assigned = await put(event._id, resourceId, { managedBy: users.ResourceA });
    expect(assigned.body.managedBy).toBe(users.ResourceA);
    const cleared = await put(event._id, resourceId, { managedBy: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.managedBy).toBeNull();
  });

  it('returns 404 when removing a missing resource and 500 when the save fails', async () => {
    const del = (rid) =>
      request(app)
        .delete(`/api/events/${event._id}/managed-resources/${rid}`)
        .set(as('OrganizerA'));
    expect((await del('bad')).status).toBe(404);
    expect((await del(missingId())).status).toBe(404);
    jest.spyOn(Event.prototype, 'save').mockRejectedValueOnce(new Error('db down'));
    expect((await del(resourceId)).status).toBe(500);
  });
});

describe('Event FAQ input validation', () => {
  let event;
  let faq;
  const missingId = () => new mongoose.Types.ObjectId().toString();

  beforeAll(async () => {
    event = await createEventAs('OrganizerA', { title: 'FAQ validation event' });
    const res = await request(app)
      .post(`/api/events/${event._id}/faqs`)
      .set(as('OrganizerA'))
      .send({ question: 'Food?', answer: 'Snacks' });
    expect(res.status).toBe(201);
    expect(res.body.category).toBe('General');
    faq = res.body;
  });

  afterEach(() => jest.restoreAllMocks());

  it('returns 400 for a bad event id and 404 for an unknown event', async () => {
    expect((await request(app).get('/api/events/bad/faqs').set(as('Visitor'))).status).toBe(400);
    const missing = await request(app).get(`/api/events/${missingId()}/faqs`).set(as('Visitor'));
    expect(missing.status).toBe(404);
  });

  it('rejects missing or oversized fields on create', async () => {
    const post = (body) =>
      request(app).post(`/api/events/${event._id}/faqs`).set(as('OrganizerA')).send(body);
    expect((await post({ question: '', answer: 'A' })).status).toBe(400);
    expect((await post({ question: 'Q?', answer: ' ' })).status).toBe(400);
    expect((await post({ question: 'Q'.repeat(1001), answer: 'A' })).status).toBe(400);
    expect((await post({ question: 'Q?', answer: 'A'.repeat(10001) })).status).toBe(400);
    expect((await post({ question: 'Q?', answer: 'A', category: 'C'.repeat(201) })).status).toBe(
      400,
    );
  });

  it('validates updates and keeps unchanged fields', async () => {
    const put = (id, body) =>
      request(app).put(`/api/events/${event._id}/faqs/${id}`).set(as('OrganizerA')).send(body);
    expect((await put('bad', { answer: 'x' })).status).toBe(400);
    expect((await put(faq._id, { answer: '' })).status).toBe(400);

    const recategorized = await put(faq._id, { category: '' });
    expect(recategorized.status).toBe(200);
    expect(recategorized.body.category).toBe('General');
    expect(recategorized.body.question).toBe('Food?');

    const renamed = await put(faq._id, { question: 'Lunch?', category: 'Food' });
    expect(renamed.body.question).toBe('Lunch?');
    expect(renamed.body.answer).toBe('Snacks');
    expect(renamed.body.category).toBe('Food');
  });

  it('returns 500 when the database fails', async () => {
    jest.spyOn(FAQ, 'find').mockImplementationOnce(() => {
      throw new Error('db down');
    });
    expect(
      (await request(app).get(`/api/events/${event._id}/faqs`).set(as('Visitor'))).status,
    ).toBe(500);

    jest.spyOn(FAQ, 'create').mockRejectedValueOnce(new Error('db down'));
    const create = await request(app)
      .post(`/api/events/${event._id}/faqs`)
      .set(as('OrganizerA'))
      .send({ question: 'Q?', answer: 'A' });
    expect(create.status).toBe(500);

    jest.spyOn(FAQ.prototype, 'save').mockRejectedValueOnce(new Error('db down'));
    const update = await request(app)
      .put(`/api/events/${event._id}/faqs/${faq._id}`)
      .set(as('OrganizerA'))
      .send({ answer: 'More snacks' });
    expect(update.status).toBe(500);

    jest.spyOn(FAQ, 'deleteOne').mockRejectedValueOnce(new Error('db down'));
    const del = await request(app)
      .delete(`/api/events/${event._id}/faqs/${faq._id}`)
      .set(as('OrganizerA'));
    expect(del.status).toBe(500);
  });

  it('the site-wide routes still manage ordinary FAQs', async () => {
    const site = await FAQ.create({ question: 'Site FAQ?', answer: 'Yes', createdBy: users.Owner });
    const put = await request(app)
      .put(`/api/faqs/${site._id}`)
      .set(as('Owner'))
      .send({ question: 'Site FAQ?', answer: 'Still yes' });
    expect(put.status).toBe(200);
    const del = await request(app).delete(`/api/faqs/${site._id}`).set(as('Owner'));
    expect(del.status).toBe(200);
    const eventDel = await request(app).delete(`/api/faqs/${faq._id}`).set(as('Owner'));
    expect(eventDel.status).toBe(404);
  });
});

describe('Self check-in edge cases', () => {
  let eventId;

  beforeAll(async () => {
    const event = await Event.create({ ...baseEvent(), createdBy: users.OrganizerA });
    eventId = event._id.toString();
  });

  afterEach(() => jest.restoreAllMocks());

  const checkIn = (key, id = eventId) =>
    request(app).post(`/api/attendance/event/${id}/check-in`).set(as(key));

  it('returns 404 for an unknown event', async () => {
    expect((await checkIn('Visitor', new mongoose.Types.ObjectId().toString())).status).toBe(404);
  });

  it('checks in a participant who already has a pending record', async () => {
    await AttendanceLog.create({
      eventId,
      participantId: users.ResourceB,
      participantExternalId: users.ResourceB,
      participantName: 'ResourceB Tester',
      status: 'pending',
    });
    const res = await checkIn('ResourceB');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('checked_in');
    expect(res.body.checkInTime).toBeTruthy();
  });

  it('returns 404 when the signed-in account has no profile', async () => {
    jest.spyOn(UserProfile, 'findById').mockReturnValueOnce({
      select: () => ({ lean: async () => null }),
    });
    expect((await checkIn('Owner')).status).toBe(404);
  });

  it('returns 409 on a duplicate record and 500 on other database errors', async () => {
    jest
      .spyOn(AttendanceLog, 'create')
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    expect((await checkIn('Admin')).status).toBe(409);
    jest.spyOn(AttendanceLog, 'create').mockRejectedValueOnce(new Error('db down'));
    expect((await checkIn('Admin')).status).toBe(500);
  });
});

describe('Reschedule access edge cases', () => {
  afterEach(() => jest.restoreAllMocks());

  const notify = (id) =>
    request(app)
      .post(`/api/communityportal/activities/${id}/reschedule/notify`)
      .set(as('OrganizerA'))
      .send({ options: [], reason: 'x', timezone: 'UTC' });

  it('returns 400 for a malformed activity id', async () => {
    expect((await notify('not-an-id')).status).toBe(400);
  });

  it('returns 500 when the ownership lookup fails', async () => {
    jest.spyOn(RescheduleEvent, 'findById').mockImplementationOnce(() => {
      throw new Error('db down');
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
    expect((await notify(new mongoose.Types.ObjectId().toString())).status).toBe(500);
  });
});
