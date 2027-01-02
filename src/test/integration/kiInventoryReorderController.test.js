const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
// eslint-disable-next-line import/no-extraneous-dependencies
const { MongoMemoryServer } = require('mongodb-memory-server');
const router = require('../../routes/kitchenandinventory/KIInventoryRouter');
const KIInventoryItem = require('../../models/kitchenandinventory/KIInventoryItems');

// Router, controller and the KIInventoryItem schema/validators are real; only
// MongoDB is swapped for an in-memory instance so full Mongoose validation runs.
const app = express();
app.use(express.json());
app.use('/api/kitchenandinventory', router());

let server;

const futureDate = (daysFromNow) => new Date(Date.now() + daysFromNow * 86400000);
const pastDate = (daysAgo) => new Date(Date.now() - daysAgo * 86400000);

// Inserted directly (bypassing Mongoose validation) to simulate a document that
// was created when nextHarvestDate was still in the future and has since gone
// stale — the scenario that broke reordering. Creating it via the model would
// re-run creation-time validation against today's date and defeat the point.
const createItem = async (overrides = {}) => {
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    name: 'Basil',
    storedQuantity: 2,
    presentQuantity: 2,
    unit: 'lbs',
    type: 'Plant',
    monthlyUsage: 1,
    reorderAt: 3,
    category: 'INGREDIENT',
    expiryDate: futureDate(5),
    location: 'Seattle',
    onsite: true,
    lastHarvestDate: pastDate(120),
    nextHarvestDate: pastDate(30),
    nextHarvestQuantity: 5,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  await KIInventoryItem.collection.insertOne(doc);
  return KIInventoryItem.findById(doc._id);
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('ki_inventory_reorder_tests'), {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useFindAndModify: false,
  });
  await KIInventoryItem.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
});

beforeEach(async () => {
  await KIInventoryItem.deleteMany({});
});

describe('KI inventory reorder with a historical nextHarvestDate', () => {
  test('reordering stock succeeds when nextHarvestDate is in the past and unchanged', async () => {
    const item = await createItem();

    const response = await request(app)
      .post('/api/kitchenandinventory/items/storedQuantity')
      .send({ itemId: item.id, addedQuantity: 1, newExpiry: futureDate(200).toISOString() })
      .expect(200);

    expect(response.body.data.storedQuantity).toBe(3);
    const reloaded = await KIInventoryItem.findById(item.id).lean();
    expect(reloaded.nextHarvestDate.getTime()).toBe(item.nextHarvestDate.getTime());
  });

  test('updating an item with an unrelated field still succeeds despite a past nextHarvestDate', async () => {
    const item = await createItem();

    const response = await request(app)
      .put(`/api/kitchenandinventory/items/${item.id}`)
      .send({ location: 'Garden Bed 1' })
      .expect(200);

    expect(response.body.data.location).toBe('Garden Bed 1');
  });

  test('explicitly setting nextHarvestDate to a past date is still rejected', async () => {
    const item = await createItem();

    const response = await request(app)
      .put(`/api/kitchenandinventory/items/${item.id}`)
      .send({ nextHarvestDate: pastDate(1).toISOString() })
      .expect(400);

    expect(response.body.message).toContain('nextHarvestDate must not be in the past');
  });

  test('explicitly setting nextHarvestDate to a future date succeeds', async () => {
    const item = await createItem();
    const newHarvest = futureDate(10);

    const response = await request(app)
      .put(`/api/kitchenandinventory/items/${item.id}`)
      .send({ nextHarvestDate: newHarvest.toISOString() })
      .expect(200);

    expect(new Date(response.body.data.nextHarvestDate).getTime()).toBe(newHarvest.getTime());
  });

  test('creating a new item with a past nextHarvestDate is rejected', async () => {
    const response = await request(app)
      .post('/api/kitchenandinventory/items')
      .send({
        name: 'New Item',
        storedQuantity: 1,
        unit: 'lbs',
        type: 'Plant',
        monthlyUsage: 1,
        reorderAt: 1,
        category: 'INGREDIENT',
        expiryDate: futureDate(30).toISOString(),
        nextHarvestDate: pastDate(1).toISOString(),
      })
      .expect(400);

    expect(response.body.message).toContain('nextHarvestDate must not be in the past');
  });
});
