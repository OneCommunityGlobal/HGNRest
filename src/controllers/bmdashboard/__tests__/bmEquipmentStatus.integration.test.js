const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const LegacyEquipment = require('../../../models/bmdashboard/buildingEquipment');
const { buildingEquipment } = require('../../../models/bmdashboard/buildingInventoryItem');
const equipmentUpdateRecordFields = require('../../../models/bmdashboard/equipmentUpdateRecordFields');
const equipmentRouter = require('../../../routes/bmdashboard/bmEquipmentRouter');

describe('equipment status with the active discriminator schema', () => {
  let mongo;
  let connection;
  let Equipment;
  let app;
  let equipment;
  const userId = new mongoose.Types.ObjectId();
  const spoofedId = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({
      binary: { version: '8.0.4' },
      instance: {
        ip: '127.0.0.1',
        dbName: 'equipment_status_disposable',
        storageEngine: 'wiredTiger',
      },
    });
    const uri = mongo.getUri('equipment_status_disposable');
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    connection = mongoose.createConnection(uri, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
      useFindAndModify: false,
      autoIndex: false,
    });
    await new Promise((resolve, reject) => {
      connection.once('open', resolve);
      connection.once('error', reject);
    });
    connection.model('userProfile', new mongoose.Schema({ firstName: String, lastName: String }));
    connection.model('invTypeBase', new mongoose.Schema({ name: String }));
    connection.model('buildingProject', new mongoose.Schema({ name: String }));
    Equipment = connection.model(
      'equipment_item',
      buildingEquipment.schema,
      'buildingInventoryItems',
    );
    await connection.model('userProfile').create({ _id: userId, firstName: 'Actual' });
    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { requestorId: userId.toString() };
      next();
    });
    app.use('/api/bm', equipmentRouter(Equipment));
  }, 60000);

  beforeEach(async () => {
    await Equipment.deleteMany({});
    equipment = await Equipment.create({
      updateRecord: [{ condition: 'Good', date: new Date('2024-01-01T00:00:00Z') }],
    });
  });

  afterAll(async () => {
    if (connection) await connection.close();
    if (mongo) await mongo.stop();
  });

  const path = () => `/api/bm/equipment/${equipment._id}`;
  const body = {
    condition: 'Out of Order',
    statusLabel: 'End of life',
    lastUsedBy: 'Volunteer 2',
    lastUsedFor: 'Garden',
    replacementRequired: 'yes',
    replacementReason: '  Worn out  ',
    description: 'Broken housing',
    notes: 'Keep for inspection',
  };

  it('persists and retrieves exact status and all history fields without trusting createdBy', async () => {
    const response = await request(app)
      .put(`${path()}/status`)
      .send({ ...body, createdBy: spoofedId.toString() });
    expect(response.status).toBe(200);
    expect(response.body.updateRecord[1]).toMatchObject({
      ...body,
      replacementReason: 'Worn out',
      createdBy: { _id: userId.toString() },
    });
    const reloaded = await request(app).get(path());
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.updateRecord[0]).not.toHaveProperty('statusLabel');
    expect(reloaded.body.updateRecord[1]).toMatchObject(response.body.updateRecord[1]);
    const raw = await Equipment.findById(equipment._id).lean();
    expect(raw.updateRecord[1].createdBy.toString()).toBe(userId.toString());
    expect(raw.updateRecord[1].statusLabel).toBe('End of life');
  });

  it.each([
    ['Working well', 'Good'],
    ['Broken/Needs repair', 'Needs Repair'],
    ['Stolen/Lost', 'Out of Order'],
    ['End of life', 'Out of Order'],
    ['Returned', 'Good'],
  ])('persists %s separately from %s', async (statusLabel, condition) => {
    const response = await request(app).put(`${path()}/status`).send({
      condition,
      statusLabel,
      replacementRequired: 'no',
      replacementReason: 'should be cleared',
    });
    expect(response.status).toBe(200);
    const reloaded = await Equipment.findById(equipment._id).lean();
    expect(reloaded.updateRecord[1]).toMatchObject({
      condition,
      statusLabel,
      replacementRequired: 'no',
      replacementReason: '',
    });
  });

  it.each([
    { condition: 'Good', statusLabel: 'End of life' },
    { condition: 'Good', statusLabel: 'Unknown' },
    { condition: 'Returned', statusLabel: 'Working well' },
    { ...body, replacementReason: '' },
    { ...body, replacementReason: '   ' },
  ])('rejects invalid input without adding history: %p', async (invalid) => {
    const response = await request(app).put(`${path()}/status`).send(invalid);
    expect(response.status).toBe(400);
    const reloaded = await Equipment.findById(equipment._id).lean();
    expect(reloaded.updateRecord).toHaveLength(1);
  });

  it('supports legacy labels and canonical clients without inventing labels', async () => {
    const legacy = await request(app)
      .put(`${path()}/status`)
      .send({ condition: 'Returned', replacementRequired: 'no' });
    expect(legacy.status).toBe(200);
    expect(legacy.body.updateRecord[1]).toMatchObject({
      condition: 'Good',
      statusLabel: 'Returned',
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const canonical = await request(app)
      .put(`${path()}/status`)
      .send({ condition: 'Good', replacementRequired: 'no' });
    expect(canonical.status).toBe(200);
    expect(canonical.body.updateRecord[2]).not.toHaveProperty('statusLabel');
    expect(new Date(canonical.body.updateRecord[2].date).getTime()).toBeGreaterThan(
      new Date(canonical.body.updateRecord[1].date).getTime(),
    );
  });

  it('creates independent default dates for history records', async () => {
    const first = new Equipment({ updateRecord: [{ condition: 'Good' }] });
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    const second = new Equipment({ updateRecord: [{ condition: 'Good' }] });
    expect(second.updateRecord[0].date.getTime()).toBeGreaterThan(
      first.updateRecord[0].date.getTime(),
    );
  });

  it('keeps update history compatible across both models while preserving subdocument ids', () => {
    const history = { ...body, createdBy: userId, imageUrl: 'https://example.test/tool.png' };
    const legacy = new LegacyEquipment({ updateRecord: [history, { condition: 'Good' }] });
    const active = new Equipment({ updateRecord: [history, { condition: 'Good' }] });

    [legacy, active].forEach((model) => {
      expect(model.validateSync()).toBeUndefined();
      expect(model.updateRecord[0].toObject()).toMatchObject(history);
      expect(model.updateRecord[0].date).toBeInstanceOf(Date);
      expect(model.updateRecord[1].statusLabel).toBeUndefined();
      expect(model.schema.path('updateRecord').schema.path('createdBy').options.ref).toBe(
        'userProfile',
      );
      model.updateRecord[0].statusLabel = 'Unknown';
      expect(model.validateSync().errors['updateRecord.0.statusLabel']).toBeDefined();
    });

    expect(legacy.updateRecord[0]._id).toBeUndefined();
    expect(active.updateRecord[0]._id).toBeDefined();
  });

  it('creates independent update field definitions for each schema', () => {
    const first = equipmentUpdateRecordFields();
    const second = equipmentUpdateRecordFields();
    first.statusLabel.enum.push('Temporary');
    first.createdBy.ref = 'OtherModel';

    expect(second.statusLabel.enum).not.toContain('Temporary');
    expect(second.createdBy.ref).toBe('userProfile');
  });
});
