jest.mock('../../utilities/permissions', () => ({
  hasPermission: jest.fn().mockResolvedValue(true),
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const FormResponse = require('../../models/hgnFormResponse');
const UserProfile = require('../../models/userProfile');
const DashboardMetadata = require('../../models/HgnSkillsDashboardMetadata');
const TeamNotes = require('../../models/HgnSkillsTeamNotes');
const controller = require('../hgnSkillsDashboardController')();

const requestor = { requestorId: String(new mongoose.Types.ObjectId()), role: 'Administrator' };

const call = async (handler, req) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await handler({ params: {}, ...req, body: { ...req.body, requestor } }, res);
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

// Written straight to the collection: only the fields the dashboard reads matter here.
const addMember = async (name, teamCode) => {
  const _id = new mongoose.Types.ObjectId();
  const email = `${name.toLowerCase()}@example.com`;
  await UserProfile.collection.insertOne({
    _id,
    firstName: name,
    lastName: 'Test',
    email,
    teamCode,
    role: 'Volunteer',
    isActive: true,
  });
  await FormResponse.create({ user_id: _id, userInfo: { name, email }, general: {} });
  return String(_id);
};

const addOldNote = (userId, teamNotes, updatedAt) =>
  DashboardMetadata.collection.insertOne({
    userId: new mongoose.Types.ObjectId(userId),
    teamNotes,
    updatedAt: new Date(updatedAt),
    // Shape saved by the first version of the dashboard.
    callTime: { startTime: '', endTime: '', timezone: 'PT' },
  });

const saveNote = (userId, teamNotes) =>
  call(controller.updateSkillsSummary, { params: { userId }, body: { teamNotes } });

const notesByName = async () => {
  const { body } = await call(controller.getSkillsSummary, {});
  return Object.fromEntries(body.members.map((member) => [member.name, member.teamNotes]));
};

// Queries run against a private in-memory MongoDB, never a shared database.
describe('HGN Skills Summary team notes', () => {
  let mongoServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri(), {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useCreateIndex: true,
      useFindAndModify: false,
    });
  });

  afterEach(async () => {
    await Promise.all(
      [FormResponse, UserProfile, DashboardMetadata, TeamNotes].map((model) =>
        model.collection.deleteMany({}),
      ),
    );
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('shows a saved note to everyone on the same team and nobody else', async () => {
    const ann = await addMember('Ann', 'ABCDE');
    await addMember('Ben', 'ABCDE');
    await addMember('Cat', 'FGHIJ');

    const { status, body } = await saveNote(ann, 'Call on Mondays');

    expect(status).toBe(200);
    expect(body.teamNotes).toBe('Call on Mondays');
    expect(await notesByName()).toEqual({
      'Ann Test': 'Call on Mondays',
      'Ben Test': 'Call on Mondays',
      'Cat Test': '',
    });
  });

  it("shows the new team's note after a person's team code changes", async () => {
    const ann = await addMember('Ann', 'ABCDE');
    const cat = await addMember('Cat', 'FGHIJ');
    await saveNote(ann, 'Note for ABCDE');
    await saveNote(cat, 'Note for FGHIJ');

    await UserProfile.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(ann) },
      { $set: { teamCode: 'FGHIJ' } },
    );

    expect((await notesByName())['Ann Test']).toBe('Note for FGHIJ');
  });

  it('shows the newest old personal note to the team until a shared one is saved', async () => {
    const ann = await addMember('Ann', 'ABCDE');
    const ben = await addMember('Ben', 'ABCDE');
    await addOldNote(ann, 'Older', '2026-12-10T00:00:00Z');
    await addOldNote(ben, 'Newer', '2026-12-15T00:00:00Z');

    expect(await notesByName()).toEqual({ 'Ann Test': 'Newer', 'Ben Test': 'Newer' });

    await saveNote(ann, 'Shared');
    expect(await notesByName()).toEqual({ 'Ann Test': 'Shared', 'Ben Test': 'Shared' });
  });

  it('keeps a cleared note empty instead of bringing the old one back', async () => {
    const ann = await addMember('Ann', 'ABCDE');
    await addOldNote(ann, 'Old note', '2026-12-10T00:00:00Z');

    const { status } = await saveNote(ann, '');

    expect(status).toBe(200);
    expect(await notesByName()).toEqual({ 'Ann Test': '' });
  });
});
