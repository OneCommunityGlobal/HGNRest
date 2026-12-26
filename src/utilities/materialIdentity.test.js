const {
  materialType: MaterialType,
  consumableType: ConsumableType,
} = require('../models/bmdashboard/buildingInventoryType');
const { normalizeName, maxSkuLength, skuCandidates, skuPattern } = require('./materialIdentity');

test('normalizes lookup names without stripping meaningful punctuation', () => {
  expect(normalizeName('  ＡCME  Lumber-Co.  ')).toBe('acme lumber-co.');
});

test('generates reproducible, safe SKUs and different suffixes for different supplier IDs', () => {
  const material = { _id: '1', name: '  Cédar 測試 / Board + Long Name ' };
  const supplier = { _id: '2', name: 'Long. Supplier (US)!' };
  const candidates = skuCandidates(material, supplier);
  expect(candidates).toHaveLength(new Set(candidates).size);
  expect(candidates.every((sku) => sku.length <= maxSkuLength && skuPattern.test(sku))).toBe(true);
  expect(candidates[0]).toMatch(/^CEDAR-BOARD-LONG-SUPPLIE-/);
  expect(skuCandidates({ ...material, name: material.name.toUpperCase() }, supplier)).toEqual(
    candidates,
  );
  expect(skuCandidates(material, { ...supplier, _id: '3' })[0]).not.toBe(candidates[0]);
  expect(skuCandidates({ _id: '1', name: '測試' }, supplier)[0]).toMatch(/^ITEM-/);
});

test('sets the material identity on validation without exposing it through legacy JSON', async () => {
  const material = new MaterialType({ name: ' The Material ', description: 'Fixture', unit: 'kg' });
  const consumable = new ConsumableType({
    name: ' A Consumable ',
    description: 'Fixture',
    unit: 'kg',
  });
  material.materialReferenceVersion = 3;
  await material.validate();
  await consumable.validate();
  expect(material.normalizedName).toBe('the material');
  expect(material.toJSON()).not.toHaveProperty('normalizedName');
  expect(material.toJSON()).not.toHaveProperty('materialReferenceVersion');
  expect(consumable.normalizedName).toBeUndefined();
});
