const { setImmediate: nextTurn } = require('node:timers/promises');
const mongoose = require('mongoose');
const { materialType: Catalog } = require('../../models/bmdashboard/buildingInventoryType');
const Material = require('../../models/bmdashboard/buildingMaterial');
const Association = require('../../models/bmdashboard/buildingMaterialSupplier');
const {
  MATERIAL_IN_USE,
  MATERIAL_NOT_FOUND,
  deleteUnreferencedMaterial,
  isTransactionUnsupported,
  lockCatalogMaterial,
  withMaterialTransaction,
} = require('./materialCatalogReferences');

const materialId = new mongoose.Types.ObjectId();
const catalogDocument = { _id: materialId, name: 'Cedar' };
const session = {
  withTransaction: jest.fn(),
  endSession: jest.fn(),
};

beforeEach(() => {
  jest.clearAllMocks();
  session.withTransaction.mockImplementation((callback) => callback(session));
  session.endSession.mockResolvedValue(undefined);
  jest.spyOn(mongoose, 'startSession').mockResolvedValue(session);
  jest.spyOn(Catalog, 'exists').mockResolvedValue(true);
  jest.spyOn(Catalog, 'findByIdAndDelete').mockResolvedValue(catalogDocument);
  jest.spyOn(Catalog, 'updateOne').mockResolvedValue({ n: 1 });
  jest.spyOn(Material, 'exists').mockResolvedValue(false);
  jest.spyOn(Association, 'exists').mockResolvedValue(false);
});

afterEach(() => jest.restoreAllMocks());

function deferSessionCleanup() {
  let resolveCleanup;
  let rejectCleanup;
  const cleanup = new Promise((resolve, reject) => {
    resolveCleanup = resolve;
    rejectCleanup = reject;
  });
  const cleanupStarted = new Promise((resolve) => {
    session.endSession.mockImplementationOnce(() => {
      resolve();
      return cleanup;
    });
  });
  return { cleanupStarted, resolveCleanup, rejectCleanup };
}

test('ends the session after a transaction succeeds or rejects', async () => {
  await expect(withMaterialTransaction(async () => 'committed')).resolves.toBe('committed');
  expect(session.endSession).toHaveBeenCalledTimes(1);

  session.withTransaction.mockRejectedValueOnce(new Error('transaction failed'));
  await expect(withMaterialTransaction(async () => 'aborted')).rejects.toThrow(
    'transaction failed',
  );
  expect(session.endSession).toHaveBeenCalledTimes(2);
});

test('does not resolve a successful transaction until session cleanup completes', async () => {
  const { cleanupStarted, resolveCleanup } = deferSessionCleanup();
  const settled = jest.fn();
  const transaction = withMaterialTransaction(async () => 'committed');
  const observed = transaction.then(settled, settled);

  await cleanupStarted;
  try {
    await nextTurn();
    expect(settled).not.toHaveBeenCalled();
  } finally {
    resolveCleanup();
  }

  await observed;
  await expect(transaction).resolves.toBe('committed');
});

test('propagates rejected session cleanup after a successful transaction', async () => {
  const cleanupError = new Error('session cleanup failed');
  const { cleanupStarted, rejectCleanup } = deferSessionCleanup();
  const transaction = withMaterialTransaction(async () => 'committed');
  const rejection = expect(transaction).rejects.toBe(cleanupError);

  await cleanupStarted;
  rejectCleanup(cleanupError);
  await rejection;
});

test('awaits rejected session cleanup and preserves the original transaction error', async () => {
  const transactionError = new Error('transaction failed');
  const { cleanupStarted, rejectCleanup } = deferSessionCleanup();
  const settled = jest.fn();
  const transaction = withMaterialTransaction(async () => {
    throw transactionError;
  });
  const observed = transaction.then(settled, settled);

  await cleanupStarted;
  try {
    await nextTurn();
    expect(settled).not.toHaveBeenCalled();
  } finally {
    rejectCleanup(new Error('session cleanup failed'));
  }

  await observed;
  await expect(transaction).rejects.toBe(transactionError);
});

test('serializes reference creation by updating the catalog document', async () => {
  await lockCatalogMaterial(materialId, session);
  expect(Catalog.updateOne).toHaveBeenCalledWith(
    { _id: materialId },
    { $inc: { materialReferenceVersion: 1 } },
    { session },
  );

  Catalog.updateOne.mockResolvedValueOnce({ n: 0 });
  await expect(lockCatalogMaterial(materialId, session)).rejects.toMatchObject({
    code: MATERIAL_NOT_FOUND,
  });
});

test('returns null if the catalog material is absent or concurrently removed', async () => {
  Catalog.exists.mockResolvedValueOnce(false);
  await expect(deleteUnreferencedMaterial(materialId)).resolves.toBeNull();
  expect(mongoose.startSession).not.toHaveBeenCalled();

  Catalog.findByIdAndDelete.mockResolvedValueOnce(null);
  await expect(deleteUnreferencedMaterial(materialId)).resolves.toBeNull();
  expect(Material.exists).not.toHaveBeenCalled();
  expect(Association.exists).not.toHaveBeenCalled();
});

test.each([
  ['project inventory', Material, { itemType: materialId }],
  ['supplier association', Association, { materialTypeId: materialId }],
])('rejects deletion while a %s reference exists', async (_label, Model, query) => {
  Model.exists.mockResolvedValueOnce(true);

  await expect(deleteUnreferencedMaterial(materialId)).rejects.toMatchObject({
    code: MATERIAL_IN_USE,
  });
  expect(Catalog.findByIdAndDelete).toHaveBeenCalledWith(materialId, { session });
  expect(Material.exists).toHaveBeenCalledWith({ itemType: materialId }, { session });
  expect(Association.exists).toHaveBeenCalledWith({ materialTypeId: materialId }, { session });
  expect(Model.exists).toHaveBeenCalledWith(query, { session });
});

test('deletes a material after both reference lookups return no record', async () => {
  await expect(deleteUnreferencedMaterial(materialId)).resolves.toBe(catalogDocument);
  expect(Material.exists).toHaveBeenCalledWith({ itemType: materialId }, { session });
  expect(Association.exists).toHaveBeenCalledWith({ materialTypeId: materialId }, { session });
});

test.each([20, 263])('recognizes MongoDB transaction unsupported code %s', (code) => {
  expect(isTransactionUnsupported({ code })).toBe(true);
});
