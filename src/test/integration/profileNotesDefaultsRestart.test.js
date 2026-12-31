const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Role = require('../../models/role');
const createInitialPermissions = require('../../utilities/createInitialPermissions');
const {
  NOTES_PERMISSION,
  DELETE_NOTES_PERMISSION,
} = require('../../utilities/profileNotesPermission');

let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

test('restarting against the same database does not restore a revoked Notes role default', async () => {
  const uri = mongo.getUri('notes_defaults_restart');
  const connect = () => mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });
  const readManager = () =>
    Role.findOne({ roleName: 'Manager' }).select('+profileNotesDefaultsInitialized').lean();

  await connect();
  await Role.create({ roleName: 'Manager', permissions: [] });
  await createInitialPermissions();

  const manager = await readManager();
  expect(manager.permissions).toContain(NOTES_PERMISSION);
  expect(manager.profileNotesDefaultsInitialized).toBe(true);
  const otherDefault = manager.permissions.find((permission) => permission !== NOTES_PERMISSION);
  expect(otherDefault).toBeDefined();

  await Role.updateOne(
    { _id: manager._id },
    { $pull: { permissions: { $in: [NOTES_PERMISSION, otherDefault] } } },
  );
  expect((await readManager()).permissions).not.toContain(NOTES_PERMISSION);
  expect(await Role.countDocuments({ permissions: DELETE_NOTES_PERMISSION })).toBe(1);
  await Role.updateOne(
    { roleName: 'Owner', permissions: DELETE_NOTES_PERMISSION },
    { $pull: { permissions: DELETE_NOTES_PERMISSION } },
  );
  await mongoose.disconnect();
  await connect();
  await createInitialPermissions();

  expect(await Role.countDocuments({ permissions: DELETE_NOTES_PERMISSION })).toBe(0);
  const restartedManager = await readManager();
  expect(restartedManager.permissions).not.toContain(NOTES_PERMISSION);
  expect(restartedManager.permissions).toContain(otherDefault);
  expect(restartedManager.profileNotesDefaultsInitialized).toBe(true);

  const otherDefaultRoles = await Role.find({
    roleName: { $in: ['Owner', 'Administrator'] },
    permissions: NOTES_PERMISSION,
  }).lean();
  expect(otherDefaultRoles.map(({ roleName }) => roleName).sort()).toEqual([
    'Administrator',
    'Owner',
  ]);
});
