const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../../config');
const authenticate = require('../../middleware/authenticateHelpRequest');
const Item = require('../../models/kitchenandinventory/KIInventoryItems');
const inventoryRouter = require('./KIInventoryRouter');

const app = express();
const items = '/api/kitchenandinventory/inventory/items';
const summary = `${items}/food-summary`;
const ingredient = {
  name: 'Carrots',
  category: 'INGREDIENT',
  foodCategory: 'Vegetables',
  type: 'Root',
  unit: 'kg',
  storedQuantity: 20,
  presentQuantity: 5,
  reorderAt: 10,
  monthlyUsage: 3,
  expiryDate: '2099-01-01',
};

app.use(express.json());
app.use('/api/kitchenandinventory/inventory', authenticate, inventoryRouter());

function token(role) {
  return jwt.sign(
    { userid: 'test-user', role, expiryTimestamp: Date.now() + 60000 },
    config.JWT_SECRET,
  );
}

function mockItems(records) {
  jest.spyOn(Item, 'find').mockReturnValue({ lean: jest.fn().mockResolvedValue(records) });
}

afterEach(() => jest.restoreAllMocks());

describe('food inventory summary', () => {
  test.each(['Administrator', 'Manager', 'Owner'])(
    'allows %s to view empty inventory',
    async (role) => {
      mockItems([]);
      const response = await request(app)
        .get(summary)
        .set('Authorization', token(role))
        .expect(200);
      expect(response.body.data).toEqual({ categories: [], uncategorizedCount: 0 });
    },
  );

  test('requires a verified role and ignores a forged requestor', async () => {
    const find = jest.spyOn(Item, 'find');
    await request(app).get(summary).expect(401);
    await request(app).get(summary).set('Authorization', 'invalid').expect(401);
    await request(app)
      .get(summary)
      .set('Authorization', token('Volunteer'))
      .send({ requestor: { role: 'Owner' } })
      .expect(403);
    await request(app)
      .post(items)
      .set('Authorization', token('Volunteer'))
      .send(ingredient)
      .expect(403);
    expect(find).not.toHaveBeenCalled();
  });

  test('averages item fill, keeps units separate and reports the worst reorder status', async () => {
    mockItems([
      ingredient,
      { ...ingredient, presentQuantity: 10, unit: ' kg ' },
      { ...ingredient, presentQuantity: 15, unit: 'L' },
      { ...ingredient, foodCategory: 'Dairy', presentQuantity: 10 },
      { ...ingredient, foodCategory: 'Preserved Foods', presentQuantity: 0, storedQuantity: 0 },
      { ...ingredient, foodCategory: 'Grains & Legumes', presentQuantity: 11 },
      { ...ingredient, foodCategory: 'Oils & Condiments', presentQuantity: undefined },
      { ...ingredient, foodCategory: undefined },
      { ...ingredient, foodCategory: 'Invalid' },
    ]);
    const response = await request(app)
      .get(summary)
      .set('Authorization', token('Owner'))
      .expect(200);
    expect(Item.find).toHaveBeenCalledWith({ category: 'INGREDIENT' }, expect.any(Object));
    expect(response.body.data.uncategorizedCount).toBe(2);
    expect(response.body.data.categories).toEqual([
      {
        name: 'Vegetables',
        itemCount: 3,
        inStock: 3,
        percentage: 50,
        status: 'critical',
        quantities: [
          { unit: 'kg', quantity: 15 },
          { unit: 'L', quantity: 15 },
        ],
      },
      expect.objectContaining({ name: 'Grains & Legumes', status: 'healthy', percentage: 55 }),
      expect.objectContaining({ name: 'Dairy', status: 'warning', percentage: 50 }),
      expect.objectContaining({
        name: 'Oils & Condiments',
        status: 'unknown',
        percentage: null,
        inStock: 0,
      }),
      expect.objectContaining({
        name: 'Preserved Foods',
        status: 'critical',
        percentage: 0,
        quantities: [],
      }),
    ]);
  });

  test('returns a server error when inventory cannot be read', async () => {
    jest
      .spyOn(Item, 'find')
      .mockReturnValue({ lean: jest.fn().mockRejectedValue(new Error('DB error')) });
    await request(app).get(summary).set('Authorization', token('Manager')).expect(500);
  });
});

describe('ingredient food category writes', () => {
  beforeEach(() => {
    jest.spyOn(Item.prototype, 'save').mockImplementation(async function save() {
      await this.validate();
      return this;
    });
  });

  test('creates a partially stocked ingredient and supports legacy add requests', async () => {
    const auth = token('Administrator');
    const created = await request(app)
      .post(items)
      .set('Authorization', auth)
      .send(ingredient)
      .expect(201);
    expect(created.body.data).toMatchObject({ foodCategory: 'Vegetables', presentQuantity: 5 });
    const legacy = await request(app)
      .post(items)
      .set('Authorization', auth)
      .send({ ...ingredient, foodCategory: undefined, presentQuantity: undefined })
      .expect(201);
    expect(legacy.body.data).not.toHaveProperty('foodCategory');
    expect(legacy.body.data.presentQuantity).toBe(20);
  });

  test.each([{ foodCategory: 'Unknown' }, { category: 'SEEDS' }])(
    'rejects invalid assignment %j',
    async (fields) => {
      await request(app)
        .post(items)
        .set('Authorization', token('Owner'))
        .send({ ...ingredient, ...fields })
        .expect(400);
    },
  );

  test('assigns, preserves, validates and clears food categories on update', async () => {
    const item = new Item({ ...ingredient, foodCategory: undefined });
    jest.spyOn(Item, 'findById').mockResolvedValue(item);
    const update = (body) =>
      request(app).put(`${items}/${item.id}`).set('Authorization', token('Manager')).send(body);
    await request(app)
      .put(`${items}/${item.id}`)
      .set('Authorization', token('Volunteer'))
      .send({ foodCategory: 'Dairy' })
      .expect(403);
    await update({ foodCategory: 'Dairy' }).expect(200);
    await update({ name: 'Milk' }).expect(200);
    expect(item.foodCategory).toBe('Dairy');
    await update({ foodCategory: null }).expect(200);
    expect(item.foodCategory).toBeUndefined();
    await update({ foodCategory: 'Preserved Foods' }).expect(200);
    await update({ category: 'SEEDS' }).expect(200);
    expect(item.foodCategory).toBeUndefined();
    await update({ foodCategory: 'Dairy' }).expect(400);
    await update({ category: 'INGREDIENT', foodCategory: 'Invalid' }).expect(400);
  });
});
