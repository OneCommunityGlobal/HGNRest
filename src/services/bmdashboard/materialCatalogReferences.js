const mongoose = require('mongoose');
const { materialType: Catalog } = require('../../models/bmdashboard/buildingInventoryType');
const Material = require('../../models/bmdashboard/buildingMaterial');
const Association = require('../../models/bmdashboard/buildingMaterialSupplier');

const MATERIAL_IN_USE = 'MATERIAL_IN_USE';
const MATERIAL_NOT_FOUND = 'MATERIAL_NOT_FOUND';

const transactionUnsupportedCodes = new Set([20, 263]);
const isTransactionUnsupported = (error) => transactionUnsupportedCodes.has(error.code);

async function withMaterialTransaction(operation) {
  const session = await mongoose.startSession();
  let result;
  try {
    // The MongoDB 3.x driver does not return the callback's result.
    await session.withTransaction(
      async () => {
        result = await operation(session);
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    );
  } catch (transactionError) {
    try {
      // Passing options without a callback selects the driver's Promise overload.
      await session.endSession({});
    } catch {
      // Keep the original transaction error if cleanup also fails.
    }
    throw transactionError;
  }
  await session.endSession({});
  return result;
}

async function lockCatalogMaterial(id, session) {
  // A real write to the catalog row conflicts with a concurrent deletion.
  const result = await Catalog.updateOne(
    { _id: id },
    { $inc: { materialReferenceVersion: 1 } },
    { session },
  );
  if (!result.n) {
    throw Object.assign(new Error('Material type not found.'), { code: MATERIAL_NOT_FOUND });
  }
}

async function deleteUnreferencedMaterial(id) {
  if (!(await Catalog.exists({ _id: id }))) return null;
  return withMaterialTransaction(async (session) => {
    // Delete first to contend with reference writers. Throwing rolls the delete back.
    const material = await Catalog.findByIdAndDelete(id, { session });
    if (!material) return null;
    const hasInventory = Boolean(await Material.exists({ itemType: id }, { session }));
    const hasAssociation = Boolean(await Association.exists({ materialTypeId: id }, { session }));
    if (hasInventory || hasAssociation) {
      throw Object.assign(
        new Error(
          'This material is linked to project inventory or a supplier and cannot be deleted.',
        ),
        { code: MATERIAL_IN_USE },
      );
    }
    return material;
  });
}

module.exports = {
  MATERIAL_IN_USE,
  MATERIAL_NOT_FOUND,
  isTransactionUnsupported,
  withMaterialTransaction,
  lockCatalogMaterial,
  deleteUnreferencedMaterial,
};
