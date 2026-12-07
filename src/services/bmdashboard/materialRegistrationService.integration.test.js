jest.mock('../../controllers/lbdashboard/webhookController', () => () => ({
  webhookTest: (_req, res) => res.sendStatus(404),
}));

const express = require('express');
const jwt = require('jsonwebtoken');
const httpRequest = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { JWT_SECRET } = require('../../config');
const configureMiddleware = require('../../startup/middleware');
const materialsRouter = require('../../routes/bmdashboard/bmMaterialsRouter');
const registrationRouter = require('../../routes/bmdashboard/bmMaterialRegistrationRouter');
const inventoryTypeRouter = require('../../routes/bmdashboard/bmInventoryTypeRouter');
const User = require('../../models/userProfile');
const Project = require('../../models/bmdashboard/buildingProject');
const Material = require('../../models/bmdashboard/buildingMaterial');
const Supplier = require('../../models/bmdashboard/buildingSupplier');
const Association = require('../../models/bmdashboard/buildingMaterialSupplier');
const Registration = require('../../models/bmdashboard/buildingMaterialRegistration');
const {
  invTypeBase,
  consumableType,
  materialType: Catalog,
} = require('../../models/bmdashboard/buildingInventoryType');
const materialCostCache = require('../../utilities/cache');
const costBreakdownCache = require('../../utilities/nodeCache')();
const { register, editSku, readAssociation } = require('./materialRegistrationService');
const { getMaterialPurchaseCostByProject } = require('./materialPurchaseCostService');

const describeReplicaSet = process.env.BM_TEST_MONGOD_BINARY ? describe : describe.skip;

describeReplicaSet('Material registration on a disposable replica set', () => {
  let replicaSet;
  let manager;
  let volunteer;
  let owner;
  let administrator;
  let app;
  let project;
  const fixtureUser = (role) => ({
    firstName: 'Materials',
    lastName: role,
    email: `materials-${role.toLowerCase()}@example.com`,
    password: 'Disposable9!',
    isActive: true,
    role,
  });
  const input = (key, overrides = {}) => ({
    actorId: String(manager._id),
    projectId: String(project._id),
    key,
    material: { name: 'Cedar', description: 'Fixture board', unit: 'board feet' },
    supplier: { name: 'Acme Timber' },
    generateSku: true,
    ...overrides,
  });

  beforeAll(async () => {
    replicaSet = await MongoMemoryReplSet.create({
      binary: { systemBinary: process.env.BM_TEST_MONGOD_BINARY },
      replSet: { count: 1, ip: '127.0.0.1', storageEngine: 'wiredTiger' },
    });
    const uri = replicaSet.getUri('bm_material_registration_disposable');
    if (!uri.startsWith('mongodb://127.0.0.1:'))
      throw new Error('Expected a disposable loopback URI.');
    await mongoose.connect(uri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      autoIndex: false,
      useFindAndModify: false,
    });
    await Promise.all(
      [User, Project, invTypeBase, Material, Supplier, Association, Registration].map((Model) =>
        Model.createCollection(),
      ),
    );
    await Promise.all(
      [invTypeBase, Material, Supplier, Association, Registration].map((Model) =>
        Model.createIndexes(),
      ),
    );
    [manager, volunteer, owner, administrator] = await User.create(
      ['Manager', 'Volunteer', 'Owner', 'Administrator'].map(fixtureUser),
    );
    project = await Project.create({
      name: 'Registration test project',
      isActive: true,
      buildingManager: manager._id,
      members: [{ user: volunteer._id }, { user: owner._id }],
    });
    app = express();
    configureMiddleware(app);
    app.use('/api/bm', materialsRouter(Material));
    app.use('/api/bm', registrationRouter());
    app.use('/api/bm', inventoryTypeRouter(invTypeBase, Catalog, consumableType));
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
  });

  test('registers zero stock, replays by key, and reuses a pair on concurrent requests', async () => {
    const results = await Promise.all([register(input('cedar-1')), register(input('cedar-2'))]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 201]);
    const [first, second] = results;
    const firstPair = first.result.materialSupplier;
    expect(firstPair.id).toBe(second.result.materialSupplier.id);
    expect(firstPair.sku).toBeTruthy();
    expect(await register(input('cedar-1'))).toEqual(first);
    await expect(
      register(input('cedar-1', { supplier: { name: 'Different' } })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await Catalog.countDocuments({ name: 'Cedar' })).toBe(1);
    const stock = await Material.findById(first.result.projectInventory.id).lean();
    expect(stock).toMatchObject({
      stockBought: 0,
      stockAvailable: 0,
      stockUsed: 0,
      stockWasted: 0,
      purchaseRecord: [],
      updateRecord: [],
    });
  });

  test('reuses a normalized catalog name, supports another supplier and preserves inventory', async () => {
    const original = await register(
      input('oak-1', {
        material: { name: 'Red Oak', description: 'Fixture board', unit: 'board feet' },
      }),
    );
    await Material.updateOne(
      { _id: original.result.projectInventory.id },
      {
        $set: { stockBought: 7, stockAvailable: 5, stockUsed: 2 },
        $push: {
          purchaseRecord: {
            quantity: 7,
            priority: 'Low',
            status: 'Approved',
            requestedBy: manager._id,
          },
        },
      },
    );
    const next = await register(
      input('oak-2', {
        material: { name: 'RED   OAK', description: 'Fixture board', unit: 'board feet' },
        supplier: { name: 'Second Supplier' },
      }),
    );
    expect(next.result.materialSupplier.material.id).toBe(
      original.result.materialSupplier.material.id,
    );
    expect(next.result.materialSupplier.sku).not.toBe(original.result.materialSupplier.sku);
    expect(next.result.projectInventory).toMatchObject({
      id: original.result.projectInventory.id,
      created: false,
      stockBought: 7,
      stockAvailable: 5,
      stockUsed: 2,
    });
    const stock = await Material.findById(next.result.projectInventory.id);
    expect(stock.purchaseRecord).toHaveLength(1);
  });

  test('keeps SKU optional for volunteers and denies non-managers and non-members', async () => {
    const material = await Catalog.create({
      name: 'AB',
      unit: 'kg',
      description: 'Legacy fixture',
    });
    const actorId = String(volunteer._id);
    const request = input('legacy', { actorId, material: { id: String(material._id) } });
    await expect(register(request)).rejects.toMatchObject({
      status: 403,
      code: 'MANAGER_REQUIRED',
    });
    await expect(register({ ...request, actorId: String(owner._id) })).rejects.toMatchObject({
      status: 403,
      code: 'MANAGER_REQUIRED',
    });
    const registered = await register({ ...request, generateSku: false });
    const { id, sku, version } = registered.result.materialSupplier;
    expect(sku).toBeNull();
    await expect(
      editSku(id, { actorId, generate: true, expectedVersion: version }),
    ).rejects.toMatchObject({ status: 403, code: 'MANAGER_REQUIRED' });
    const otherProject = await Project.create({ name: 'Unassigned', isActive: true });
    await expect(
      register({ ...request, projectId: String(otherProject._id), generateSku: false }),
    ).rejects.toMatchObject({ status: 403, code: 'PROJECT_ACCESS_DENIED' });
  });

  test('audits generation and edits, preserves QR identity and rejects stale or occupied SKUs', async () => {
    const request = input('edit', {
      material: { name: 'Copper', description: 'Fixture pipe', unit: 'kg' },
      generateSku: false,
    });
    const { result } = await register(request);
    const { id, qrPath, version } = result.materialSupplier;
    const { actorId } = request;
    const issued = await editSku(id, { actorId, expectedVersion: version, generate: true });
    const updated = await editSku(id, {
      actorId,
      expectedVersion: issued.version,
      sku: 'COPPER-MANUAL-001',
    });
    await expect(
      editSku(id, { actorId, expectedVersion: issued.version, sku: 'STALE' }),
    ).rejects.toMatchObject({ code: 'SKU_VERSION_CONFLICT' });
    const competitor = await register({
      ...request,
      key: 'edit-2',
      generateSku: true,
      supplier: { name: 'Other Supplier' },
    });
    await expect(
      editSku(id, {
        actorId,
        expectedVersion: updated.version,
        sku: competitor.result.materialSupplier.sku,
      }),
    ).rejects.toMatchObject({ code: 11000 });
    expect(await readAssociation(id, actorId)).toMatchObject({
      id,
      qrPath,
      sku: 'COPPER-MANUAL-001',
    });
    const association = await Association.findById(id).lean();
    expect(association.skuHistory.map((entry) => entry.to)).toEqual([issued.sku, updated.sku]);
    const { material } = result.materialSupplier;
    await invTypeBase.findByIdAndUpdate(material.id, { name: 'Renamed Copper' });
    expect(await Catalog.findOne({ normalizedName: 'renamed copper' })).not.toBeNull();
    expect(await readAssociation(id, actorId)).toMatchObject({
      qrPath,
      sku: updated.sku,
      material: { name: 'Renamed Copper' },
    });
  });

  function token(actor, role = actor.role) {
    return jwt.sign(
      {
        userid: String(actor._id),
        role,
        expiryTimestamp: new Date(Date.now() + 60_000).toISOString(),
      },
      JWT_SECRET,
    );
  }

  const catalogFixture = (name) => Catalog.create({ name, description: 'Fixture', unit: 'kg' });

  function purchaseRequest(materialId, quantity) {
    return httpRequest(app)
      .post('/api/bm/materials')
      .set('Authorization', token(manager))
      .send({
        primaryId: String(project._id),
        secondaryId: String(materialId),
        quantity,
        priority: 'Low',
      });
  }

  async function requestPurchase(materialId, quantity) {
    await purchaseRequest(materialId, quantity).expect(201);
    return Material.findOne({ project: project._id, itemType: materialId }).lean();
  }

  function statusRequest(purchaseId, status, extra = {}) {
    return httpRequest(app)
      .post('/api/bm/updateMaterialStatus')
      .send({
        purchaseId: String(purchaseId),
        status,
        ...extra,
      });
  }

  async function updatePurchase(purchaseId, status, quantity) {
    const result = await statusRequest(purchaseId, status, { quantity }).set(
      'Authorization',
      token(owner),
    );
    return result.status;
  }

  const deleteRequest = (materialId, typed) =>
    httpRequest(app)
      .delete(`/api/bm/invtypes/${typed ? 'materials/' : ''}${materialId}`)
      .set('Authorization', token(owner));

  test('costs an approved purchase at the catalog price and invalidates both caches only on approval', async () => {
    const { body: catalog } = await httpRequest(app)
      .post('/api/bm/invtypes/material')
      .set('Authorization', token(owner))
      .send({ name: 'Priced fixture board', description: 'Fixture', unit: 'kg', unitPrice: 12.5 })
      .expect(201);
    expect(catalog.unitPrice).toBe(12.5);

    await requestPurchase(catalog._id, 5);
    const pending = await requestPurchase(catalog._id, 4);
    const [approval, rejection] = pending.purchaseRecord;
    const projectIds = [String(project._id)];
    const before = await getMaterialPurchaseCostByProject({ projectIds });
    const beforeTotal = before[0]?.totalCost ?? 0;
    const materialKey = `materialCost${project._id}`;
    const breakdownKey = `cost_breakdown:${project._id}`;
    const warmCaches = (total) => {
      materialCostCache.set(materialKey, total);
      costBreakdownCache.setCache(breakdownKey, total);
    };
    const expectCached = (total) => {
      expect(materialCostCache.get(materialKey)).toBe(total);
      expect(costBreakdownCache.getCache(breakdownKey)).toBe(total);
    };

    try {
      warmCaches(beforeTotal);
      await statusRequest(approval._id, 'Approved')
        .set('Authorization', token(volunteer))
        .expect(403);
      expectCached(beforeTotal);
      expect(await updatePurchase(rejection._id, 'Rejected')).toBe(200);
      expectCached(beforeTotal);
      expect(await getMaterialPurchaseCostByProject({ projectIds })).toEqual(before);

      expect(await updatePurchase(approval._id, 'Approved', 100)).toBe(200);
      expect(materialCostCache.get(materialKey)).toBeUndefined();
      expect(costBreakdownCache.hasCache(breakdownKey)).toBe(false);
      const total = beforeTotal + 62.5;
      expect(await getMaterialPurchaseCostByProject({ projectIds })).toEqual([
        { project: project._id, totalCost: total },
      ]);
      expect(await Material.findById(pending._id).lean()).toMatchObject({
        stockBought: 5,
        stockAvailable: 0,
      });

      warmCaches(total);
      expect(await updatePurchase(approval._id, 'Approved')).toBe(400);
      expectCached(total);
    } finally {
      materialCostCache.delByPrefix(materialKey);
      costBreakdownCache.removeCache(breakdownKey);
    }
  });

  test.each(['Owner', 'Administrator'])('%s can approve and reject purchases', async (role) => {
    const actor = role === 'Owner' ? owner : administrator;
    const material = await catalogFixture(`${role} approval fixture`);
    await requestPurchase(material._id, 5);
    const pending = await requestPurchase(material._id, 4);
    await statusRequest(pending.purchaseRecord[0]._id, 'Approved', { quantity: 100 })
      .set('Authorization', token(actor))
      .expect(200, 'Purchase approved successfully');
    await statusRequest(pending.purchaseRecord[1]._id, 'Rejected')
      .set('Authorization', token(actor))
      .expect(200, 'Purchase rejected successfully');
    const stored = await Material.findById(pending._id).lean();
    expect(stored.stockBought).toBe(5);
    expect(stored.stockAvailable).toBe(0);
    expect(stored.purchaseRecord.map(({ status }) => status)).toEqual(['Approved', 'Rejected']);
  });

  test('authentication and current role checks protect purchase state and counters', async () => {
    const catalog = await catalogFixture('Approval permission fixture');
    const pending = await requestPurchase(catalog._id, 5);
    const [purchase] = pending.purchaseRecord;
    const globalManager = await User.create({
      ...fixtureUser('Manager'),
      email: 'materials.other-manager@example.com',
    });
    const inactiveOwner = await User.create({
      ...fixtureUser('Owner'),
      email: 'materials.inactive-owner@example.com',
      isActive: false,
    });
    const demoted = await User.create({
      ...fixtureUser('Owner'),
      email: 'materials.demoted-owner@example.com',
    });
    const staleToken = token(demoted);
    await User.updateOne({ _id: demoted._id }, { $set: { role: 'Volunteer' } });
    const spoof = { requestor: { role: 'Owner', requestorId: String(owner._id) }, role: 'Owner' };

    await statusRequest(purchase._id, 'Approved', spoof).expect(401);
    await statusRequest(purchase._id, 'Approved', spoof)
      .set('Authorization', 'bad-token')
      .expect(401);
    const invalidIdentity = jwt.sign(
      {
        userid: 'invalid-user-id',
        role: 'Owner',
        expiryTimestamp: new Date(Date.now() + 60_000).toISOString(),
      },
      JWT_SECRET,
    );
    await statusRequest(purchase._id, 'Approved', spoof)
      .set('Authorization', invalidIdentity)
      .expect(401);
    const denied = [
      token(volunteer),
      token(globalManager),
      token(manager),
      token(inactiveOwner),
      staleToken,
    ];
    await Promise.all(
      denied.flatMap((credential) =>
        ['Approved', 'Rejected'].map((status) =>
          statusRequest(purchase._id, status, spoof).set('Authorization', credential).expect(403),
        ),
      ),
    );
    await statusRequest(new mongoose.Types.ObjectId(), 'Approved')
      .set('Authorization', token(volunteer))
      .expect(403);
    expect(await Material.findById(pending._id).lean()).toEqual(pending);
  });

  test.each([false, true])(
    'both delete APIs protect inventory and associations (typed = %s)',
    async (typed) => {
      const referenced = await catalogFixture(`Inventory reference ${typed}`);
      const pending = await requestPurchase(referenced._id, 5);
      await updatePurchase(pending.purchaseRecord[0]._id, 'Approved');
      const history = await Material.findById(pending._id).lean();
      expect(history.stockBought).toBe(5);
      const message =
        'This material is linked to project inventory or a supplier and cannot be deleted.';
      await deleteRequest(referenced._id, typed).expect(409, { error: message });
      expect(await Material.findById(history._id).lean()).toEqual(history);
      expect(await Catalog.exists({ _id: referenced._id })).toBe(true);

      const supplier = await Supplier.create({
        name: `Delete test supplier ${typed}`,
        normalizedName: `delete test supplier ${typed}`,
        createdBy: owner._id,
      });
      const associated = await catalogFixture(`Association only ${typed}`);
      const association = await Association.create({
        materialTypeId: associated._id,
        supplierId: supplier._id,
        sku: typed ? 'DELETE-TEST-SKU' : null,
        createdBy: owner._id,
        updatedBy: owner._id,
      });
      expect(await Material.exists({ itemType: associated._id })).toBe(false);
      await deleteRequest(associated._id, typed).expect(409, { error: message });
      const scanned = await httpRequest(app)
        .get(`/api/bm/material-suppliers/${association._id}`)
        .set('Authorization', token(owner))
        .expect(200);
      expect(scanned.body).toMatchObject({
        material: { id: String(associated._id) },
        qrPath: `/bmdashboard/material-suppliers/${association._id}`,
        sku: association.sku,
      });

      const free = await catalogFixture(`Unreferenced material ${typed}`);
      const result = await deleteRequest(free._id, typed).expect(200);
      if (typed) {
        expect(Array.isArray(result.body)).toBe(true);
        expect(result.body.some(({ _id }) => _id === String(free._id))).toBe(false);
      } else {
        expect(result.body).toEqual({ message: 'Deleted successfully', id: String(free._id) });
      }
      expect(await Catalog.exists({ _id: free._id })).toBe(false);

      const other = await consumableType.create({
        name: `Fasteners ${typed}`,
        description: 'Fixture',
        unit: 'box',
      });
      if (typed) {
        await httpRequest(app)
          .delete(`/api/bm/invtypes/consumables/${other._id}`)
          .set('Authorization', token(owner))
          .expect(200);
      } else {
        await deleteRequest(other._id, false).expect(200);
      }
      expect(await consumableType.exists({ _id: other._id })).toBe(false);
    },
  );

  test.each([
    ['registration', true],
    ['registration', false],
    ['first purchase', true],
    ['first purchase', false],
  ])('serializes deletion vs %s (delete wins = %s)', async (writer, deleteFirst) => {
    const material = await catalogFixture(`Race ${writer}${deleteFirst}`);
    const remove = () =>
      deleteRequest(material._id, writer === 'registration').then((result) => result.status);
    const write = () =>
      (writer === 'registration'
        ? httpRequest(app)
            .post(`/api/bm/projects/${project._id}/materials`)
            .set('Authorization', token(manager))
            .set('Idempotency-Key', `race-${deleteFirst}`)
            .send({
              material: { id: String(material._id) },
              supplier: { name: `Race supplier ${deleteFirst}` },
            })
        : purchaseRequest(material._id, 5)
      ).then((result) => result.status);

    const leadingMethod = deleteFirst ? 'findByIdAndDelete' : 'updateOne';
    const trailingMethod = deleteFirst ? 'updateOne' : 'findByIdAndDelete';
    const lead = Catalog[leadingMethod].bind(Catalog);
    const trail = Catalog[trailingMethod].bind(Catalog);
    let signalLeadingWrite;
    let signalTrailingAttempt;
    const leadingWrite = new Promise((resolve) => {
      signalLeadingWrite = resolve;
    });
    const trailingAttempt = new Promise((resolve) => {
      signalTrailingAttempt = resolve;
    });
    const leadingSpy = jest
      .spyOn(Catalog, leadingMethod)
      .mockImplementationOnce(async (...args) => {
        const result = await lead(...args);
        signalLeadingWrite();
        await trailingAttempt;
        return result;
      });
    const trailingSpy = jest.spyOn(Catalog, trailingMethod).mockImplementationOnce((...args) => {
      signalTrailingAttempt();
      return trail(...args);
    });
    try {
      const first = deleteFirst ? remove() : write();
      // Surface a premature response instead of waiting for a write that never starts.
      expect(await Promise.race([leadingWrite.then(() => 'locked'), first])).toBe('locked');
      const second = deleteFirst ? write() : remove();
      expect(await Promise.all([first, second])).toEqual(deleteFirst ? [200, 404] : [201, 409]);
    } finally {
      signalTrailingAttempt();
      leadingSpy.mockRestore();
      trailingSpy.mockRestore();
    }
    expect(await Catalog.exists({ _id: material._id })).toBe(!deleteFirst);
    expect(await Material.exists({ itemType: material._id })).toBe(!deleteFirst);
    expect(await Association.exists({ materialTypeId: material._id })).toBe(
      !deleteFirst && writer === 'registration',
    );
  });

  test.each([false, true])(
    'counts the first purchase on approval with pre-registration = %s',
    async (preRegister) => {
      const details = {
        name: preRegister ? 'Registered mortar' : 'Catalog mortar',
        description: 'Fixture',
        unit: 'kg',
      };
      const catalog = await Catalog.create(details);
      if (preRegister) {
        await register(input('purchase', { material: { id: String(catalog._id) } }));
      } else {
        expect(await Material.exists({ project: project._id, itemType: catalog._id })).toBe(false);
      }

      const pending = await requestPurchase(catalog._id, 5);
      expect(pending).toMatchObject({
        stockBought: 0,
        stockAvailable: 0,
        purchaseRecord: [expect.objectContaining({ status: 'Pending', quantity: 5 })],
      });
      const [purchase] = pending.purchaseRecord;
      expect(await updatePurchase(purchase._id, 'Approved', 99)).toBe(200);
      expect(await updatePurchase(purchase._id, 'Approved', 99)).toBe(400);
      expect(await Material.findById(pending._id).lean()).toMatchObject({
        stockBought: 5,
        stockAvailable: 0,
        purchaseRecord: [{ ...purchase, status: 'Approved' }],
      });
    },
  );

  test('counts concurrent approvals once and preserves other purchases and stock', async () => {
    const catalog = await Catalog.create({
      name: 'Fixture plaster',
      description: 'Fixture',
      unit: 'kg',
    });
    const existing = await requestPurchase(catalog._id, 7);
    const [first] = existing.purchaseRecord;
    expect(await updatePurchase(first._id, 'Approved')).toBe(200);
    await Material.updateOne(
      { _id: existing._id },
      {
        $set: { stockAvailable: 3, stockUsed: 3, stockWasted: 1 },
        $push: {
          updateRecord: {
            date: new Date(),
            createdBy: manager._id,
            quantityUsed: 3,
            quantityWasted: 1,
          },
        },
      },
    );
    const before = await Material.findById(existing._id).lean();
    await requestPurchase(catalog._id, 5);
    await requestPurchase(catalog._id, 6);
    const pending = await requestPurchase(catalog._id, 4);
    const [, contested, rejected, last] = pending.purchaseRecord;
    expect(pending.stockBought).toBe(7);
    expect(pending.purchaseRecord.slice(1).map(({ status }) => status)).toEqual([
      'Pending',
      'Pending',
      'Pending',
    ]);

    const findOneAndUpdate = Material.findOneAndUpdate.bind(Material);
    let releaseUpdates;
    const bothReadPending = new Promise((resolve) => {
      releaseUpdates = resolve;
    });
    const updates = jest.spyOn(Material, 'findOneAndUpdate').mockImplementation(async (...args) => {
      if (updates.mock.calls.length === 2) releaseUpdates();
      await bothReadPending;
      return findOneAndUpdate(...args);
    });
    try {
      const outcomes = await Promise.all([
        updatePurchase(contested._id, 'Approved'),
        updatePurchase(contested._id, 'Approved'),
      ]);
      expect(outcomes.sort()).toEqual([200, 400]);
    } finally {
      updates.mockRestore();
    }

    expect(await updatePurchase(rejected._id, 'Rejected')).toBe(200);
    expect(await updatePurchase(rejected._id, 'Pending')).toBe(400);
    expect(await updatePurchase(rejected._id, 'Approved')).toBe(400);
    expect((await Material.findById(existing._id).lean()).stockBought).toBe(12);
    expect(await updatePurchase(last._id, 'Approved')).toBe(200);
    expect(await Material.findById(existing._id).lean()).toMatchObject({
      stockBought: 16,
      stockAvailable: before.stockAvailable,
      stockUsed: before.stockUsed,
      stockWasted: before.stockWasted,
      updateRecord: before.updateRecord,
      purchaseRecord: [
        ...before.purchaseRecord,
        { ...contested, status: 'Approved' },
        { ...rejected, status: 'Rejected' },
        { ...last, status: 'Approved' },
      ],
    });
  });

  test('rolls back all new records when the final idempotency write fails', async () => {
    const spy = jest
      .spyOn(Registration, 'create')
      .mockRejectedValueOnce(new Error('Injected write failure'));
    const request = input('rollback', {
      material: { name: 'Rollback material', description: 'Fixture', unit: 'kg' },
      supplier: { name: 'Rollback supplier' },
    });
    try {
      const countBefore = await Material.countDocuments();
      await expect(register(request)).rejects.toThrow('Injected write failure');
      expect(await Catalog.exists({ name: request.material.name })).toBe(false);
      expect(await Supplier.exists({ name: request.supplier.name })).toBe(false);
      expect(await Material.countDocuments()).toBe(countBefore);
      expect(await Registration.exists({ key: request.key })).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
