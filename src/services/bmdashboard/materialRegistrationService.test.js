const mongoose = require('mongoose');
const User = require('../../models/userProfile');
const Project = require('../../models/bmdashboard/buildingProject');
const Material = require('../../models/bmdashboard/buildingMaterial');
const {
  invTypeBase,
  materialType: Catalog,
} = require('../../models/bmdashboard/buildingInventoryType');
const Supplier = require('../../models/bmdashboard/buildingSupplier');
const Association = require('../../models/bmdashboard/buildingMaterialSupplier');
const Registration = require('../../models/bmdashboard/buildingMaterialRegistration');
const { skuCandidates } = require('../../utilities/materialIdentity');
const { register, editSku } = require('./materialRegistrationService');

const actorId = '507f1f77bcf86cd799439011';
const otherId = '507f1f77bcf86cd799439012';
const projectId = '507f1f77bcf86cd799439013';
const materialId = '507f1f77bcf86cd799439014';
const supplierId = '507f1f77bcf86cd799439015';
const associationId = '507f1f77bcf86cd799439016';
const inventoryId = '507f1f77bcf86cd799439017';
const registeredAt = { stockBought: 0, stockAvailable: 0, stockUsed: 0, stockWasted: 0 };

const input = {
  actorId,
  projectId,
  key: 'register-1',
  material: { id: materialId },
  supplier: { id: supplierId },
  generateSku: false,
};

const query = (value) => ({
  select: jest.fn().mockReturnThis(),
  session: jest.fn().mockReturnThis(),
  lean: jest.fn().mockReturnThis(),
  then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
});

const indexes = {
  bm_material_name_unique: true,
  bm_project_material_unique: true,
  bm_supplier_name_unique: true,
  bm_material_supplier_pair_unique: true,
  bm_material_sku_unique: true,
  bm_registration_key_unique: true,
};

const fakeSession = {
  withTransaction: jest.fn(),
  endSession: jest.fn(),
};

beforeEach(() => {
  jest.clearAllMocks();
  fakeSession.withTransaction.mockImplementation((work) => work());
  jest.spyOn(mongoose, 'startSession').mockResolvedValue(fakeSession);
  jest.spyOn(User, 'findById').mockReturnValue(query({ role: 'Volunteer', isActive: true }));
  jest
    .spyOn(Project, 'findOne')
    .mockReturnValue(query({ buildingManager: otherId, members: [{ user: actorId }] }));
  [invTypeBase, Material, Supplier, Association, Registration].forEach((Model) =>
    jest
      .spyOn(Model, 'listIndexes')
      .mockResolvedValue(Object.keys(indexes).map((name) => ({ name, unique: true }))),
  );
  jest.spyOn(Registration, 'findOne').mockReturnValue(query(null));
  jest.spyOn(Registration, 'create').mockResolvedValue([]);
  jest
    .spyOn(Catalog, 'findById')
    .mockReturnValue(query({ _id: materialId, name: 'Cedar', unit: 'kg' }));
  jest.spyOn(Catalog, 'updateOne').mockResolvedValue({ n: 1 });
  jest.spyOn(Supplier, 'findById').mockReturnValue(query({ _id: supplierId, name: 'Acme' }));
  jest.spyOn(Association, 'findOne').mockReturnValue(query(null));
  jest.spyOn(Association, 'create').mockResolvedValue([{ _id: associationId, version: 1 }]);
  jest.spyOn(Material, 'findOne').mockReturnValue(query(null));
  jest.spyOn(Material, 'create').mockResolvedValue([{ _id: inventoryId, ...registeredAt }]);
});

afterEach(() => jest.restoreAllMocks());

test('uses one session for association, inventory, and idempotency writes', async () => {
  const result = await register(input);
  expect(result).toMatchObject({
    status: 201,
    result: {
      projectInventory: { id: inventoryId, created: true, ...registeredAt },
      materialSupplier: { id: associationId, sku: null },
    },
  });
  expect(Association.create).toHaveBeenCalledWith(
    [expect.objectContaining({ materialTypeId: materialId, supplierId, sku: null })],
    { session: fakeSession },
  );
  expect(Material.create).toHaveBeenCalledWith([{ project: projectId, itemType: materialId }], {
    session: fakeSession,
  });
  expect(Registration.create).toHaveBeenCalledWith(
    [expect.objectContaining({ actor: actorId, key: input.key })],
    { session: fakeSession },
  );
  expect(fakeSession.endSession).toHaveBeenCalledTimes(1);
});

test('returns the original result on replay and rejects a changed request under the same key', async () => {
  const original = await register(input);
  Registration.findOne.mockReturnValue(query(Registration.create.mock.calls[0][0][0]));
  expect(await register(input)).toEqual(original);
  await expect(register({ ...input, supplier: { name: 'Different' } })).rejects.toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
  });
  expect(Material.create).toHaveBeenCalledTimes(1);
});

test('rejects a missing index and fails closed if transactions are unsupported', async () => {
  Material.listIndexes.mockResolvedValueOnce([]);
  await expect(register(input)).rejects.toMatchObject({ status: 503 });
  expect(mongoose.startSession).not.toHaveBeenCalled();
  fakeSession.withTransaction.mockRejectedValueOnce(
    Object.assign(new Error('Standalone'), { code: 20 }),
  );
  await expect(register(input)).rejects.toMatchObject({ status: 503 });
  expect(Material.create).not.toHaveBeenCalled();
});

test.each(['Volunteer', 'Administrator', 'Owner'])(
  'checks the current %s role on SKU writes',
  async (role) => {
    User.findById.mockReturnValue(query({ role, isActive: true }));
    await expect(register({ ...input, generateSku: true, role: 'Manager' })).rejects.toMatchObject({
      status: 403,
      code: 'MANAGER_REQUIRED',
    });
    await expect(
      editSku(associationId, { actorId, sku: 'NEW', expectedVersion: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    expect(Association.create).not.toHaveBeenCalled();
  },
);

test('requires direct project assignment and does not start a transaction when denied', async () => {
  Project.findOne.mockReturnValue(query({ buildingManager: otherId, members: [] }));
  await expect(register(input)).rejects.toMatchObject({
    status: 403,
    code: 'PROJECT_ACCESS_DENIED',
  });
  expect(mongoose.startSession).not.toHaveBeenCalled();
});

test('resolves an existing row after losing a unique-key race', async () => {
  fakeSession.withTransaction.mockRejectedValueOnce(
    Object.assign(new Error('Race'), { code: 11000 }),
  );
  Association.findOne.mockReturnValue(query({ _id: associationId, version: 1 }));
  Material.findOne.mockReturnValue(query({ _id: inventoryId, ...registeredAt, stockBought: 12 }));
  expect(await register(input)).toMatchObject({
    status: 200,
    result: { projectInventory: { id: inventoryId, created: false, stockBought: 12 } },
  });
  expect(fakeSession.withTransaction).toHaveBeenCalledTimes(2);
  expect(Material.create).not.toHaveBeenCalled();
});

test('uses the next deterministic SKU when the first is occupied and records issuance', async () => {
  User.findById.mockReturnValue(query({ role: 'Manager', isActive: true }));
  const [occupied, available] = skuCandidates(
    { _id: materialId, name: 'Cedar' },
    { _id: supplierId, name: 'Acme' },
  );
  jest.spyOn(Association, 'find').mockReturnValue(query([{ sku: occupied }]));
  Association.create.mockResolvedValue([{ _id: associationId, sku: available, version: 1 }]);
  const result = await register({ ...input, generateSku: true });
  expect(result.result.materialSupplier.sku).toBe(available);
  expect(Association.create).toHaveBeenCalledWith(
    [
      expect.objectContaining({
        sku: available,
        skuHistory: [{ from: null, to: available, actor: actorId, at: expect.any(Date) }],
      }),
    ],
    { session: fakeSession },
  );
});

test('rejects stale versions and writes SKU edits and audit history with a version filter', async () => {
  User.findById.mockReturnValue(query({ role: 'Manager', isActive: true }));
  jest.spyOn(Association, 'findById').mockReturnValue(
    query({
      _id: associationId,
      materialTypeId: materialId,
      supplierId,
      sku: 'OLD-SKU',
      version: 2,
    }),
  );
  const update = jest.spyOn(Association, 'findOneAndUpdate').mockResolvedValue({
    _id: associationId,
    sku: 'NEW-SKU',
    version: 3,
  });
  await expect(
    editSku(associationId, { actorId, sku: 'NEW-SKU', expectedVersion: 1 }),
  ).rejects.toMatchObject({ code: 'SKU_VERSION_CONFLICT' });
  expect(update).not.toHaveBeenCalled();
  await expect(
    editSku(associationId, { actorId, sku: 'NEW-SKU', expectedVersion: 2 }),
  ).resolves.toMatchObject({
    id: associationId,
    sku: 'NEW-SKU',
    version: 3,
    qrPath: `/bmdashboard/material-suppliers/${associationId}`,
  });
  expect(update).toHaveBeenCalledWith(
    { _id: associationId, version: 2 },
    {
      $set: { sku: 'NEW-SKU', updatedBy: actorId },
      $inc: { version: 1 },
      $push: {
        skuHistory: { from: 'OLD-SKU', to: 'NEW-SKU', actor: actorId, at: expect.any(Date) },
      },
    },
    expect.objectContaining({ session: fakeSession }),
  );
});
