const User = require('../../models/userProfile');
const Project = require('../../models/bmdashboard/buildingProject');
const Material = require('../../models/bmdashboard/buildingMaterial');
const {
  materialType: Catalog,
  invTypeBase,
} = require('../../models/bmdashboard/buildingInventoryType');
const Supplier = require('../../models/bmdashboard/buildingSupplier');
const Association = require('../../models/bmdashboard/buildingMaterialSupplier');
const Registration = require('../../models/bmdashboard/buildingMaterialRegistration');
const { normalizeName, hash, skuCandidates } = require('../../utilities/materialIdentity');
const {
  MATERIAL_NOT_FOUND,
  isTransactionUnsupported,
  lockCatalogMaterial,
  withMaterialTransaction,
} = require('./materialCatalogReferences');

const conflictStatus = 409;
const unavailableStatus = 503;
const missingCollection = 26;
const duplicateKey = 11000;

class RegistrationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const conflict = (code, message) => new RegistrationError(conflictStatus, code, message);
const missing = (message) => new RegistrationError(404, 'NOT_FOUND', message);
const unavailable = () =>
  new RegistrationError(
    unavailableStatus,
    'REGISTRATION_UNAVAILABLE',
    'Material registration requires a transaction-capable database and initialized indexes.',
  );

const create = async (Model, payload, session) => {
  const [document] = await Model.create([payload], { session });
  return document;
};

const catalogIndex = 'bm_material_name_unique';
const associationIndexes = [
  Association,
  ['bm_material_supplier_pair_unique', 'bm_material_sku_unique'],
];
const indexRequirements = [
  [invTypeBase, [catalogIndex]],
  [Material, ['bm_project_material_unique']],
  [Supplier, ['bm_supplier_name_unique']],
  associationIndexes,
  [Registration, ['bm_registration_key_unique']],
];

async function requireIndexes(requirements) {
  await Promise.all(
    requirements.map(async ([Model, names]) => {
      const indexes = await Model.listIndexes().catch((error) => {
        if (error.code === missingCollection) throw unavailable(); // Collection has not been initialized.
        throw error;
      });
      if (!names.every((name) => indexes.some((index) => index.name === name && index.unique))) {
        throw unavailable();
      }
    }),
  );
}

async function inTransaction(operation, { retryDuplicates = false } = {}) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await withMaterialTransaction(operation);
    } catch (error) {
      if (isTransactionUnsupported(error)) throw unavailable();
      if (error.code === MATERIAL_NOT_FOUND) throw missing(error.message);
      if (error.code !== duplicateKey || !retryDuplicates || attempt === maxAttempts) throw error;
      // The competing transaction won a unique key. Resolve again in a new transaction.
    }
  }
  throw unavailable();
}

async function requireActor(actorId, managerOnly, session) {
  const actor = await User.findById(actorId).select('role isActive').session(session).lean();
  if (!actor || actor.isActive === false || (managerOnly && actor.role !== 'Manager')) {
    throw new RegistrationError(
      403,
      managerOnly ? 'MANAGER_REQUIRED' : 'ACCESS_DENIED',
      managerOnly ? 'Only a Manager can generate or edit a SKU.' : 'Material access denied.',
    );
  }
}

async function requireProject(projectId, actorId, session) {
  const project = await Project.findOne({ _id: projectId, isActive: true })
    .select('buildingManager members.user')
    .session(session)
    .lean();
  if (!project) throw missing('Active project not found.');
  if (
    String(project.buildingManager) !== actorId &&
    !(project.members || []).some((member) => String(member.user) === actorId)
  ) {
    throw new RegistrationError(
      403,
      'PROJECT_ACCESS_DENIED',
      'You are not assigned to this project.',
    );
  }
}

async function resolveCatalog(input, actorId, session) {
  if (input.id) {
    const material = await Catalog.findById(input.id).session(session);
    if (!material) throw missing('Material type not found.');
    return material;
  }

  // Even with the partial index, an unbackfilled document could represent the same material.
  const unbackfilled = await Catalog.findOne({ normalizedName: { $not: { $type: 'string' } } })
    .select('_id')
    .session(session)
    .lean();
  if (unbackfilled) throw unavailable();

  const existing = await Catalog.findOne({ normalizedName: normalizeName(input.name) }).session(
    session,
  );
  if (existing) {
    if (normalizeName(existing.unit) !== normalizeName(input.unit)) {
      throw conflict(
        'MATERIAL_UNIT_CONFLICT',
        'The matching material uses a different unit. Select the existing type.',
      );
    }
    return existing;
  }
  return create(Catalog, { ...input, category: 'Material', createdBy: actorId }, session);
}

async function resolveSupplier(input, actorId, session) {
  if (input.id) {
    const supplier = await Supplier.findById(input.id).session(session);
    if (!supplier) throw missing('Supplier not found.');
    return supplier;
  }

  const normalizedName = normalizeName(input.name);
  const existing = await Supplier.findOne({ normalizedName }).session(session);
  return (
    existing || create(Supplier, { name: input.name, normalizedName, createdBy: actorId }, session)
  );
}

async function chooseSku(material, supplier, session) {
  const candidates = skuCandidates(material, supplier);
  const occupied = await Association.find({ sku: { $in: candidates } })
    .select('sku')
    .session(session)
    .lean();
  const sku = candidates.find((candidate) => !occupied.some((entry) => entry.sku === candidate));
  if (!sku)
    throw conflict('SKU_CONFLICT', 'Could not issue a unique SKU for this material and supplier.');
  return sku;
}

const summarize = (association, material, supplier) => ({
  id: String(association._id),
  material: { id: String(material._id), name: material.name, unit: material.unit },
  supplier: { id: String(supplier._id), name: supplier.name },
  sku: association.sku || null,
  version: association.version,
  qrPath: `/bmdashboard/material-suppliers/${association._id}`,
});

async function changeSku(association, sku, actorId, session) {
  if (association.sku === sku) return association;
  const updated = await Association.findOneAndUpdate(
    { _id: association._id, version: association.version },
    {
      $set: { sku, updatedBy: actorId },
      $inc: { version: 1 },
      $push: { skuHistory: { from: association.sku, to: sku, actor: actorId, at: new Date() } },
    },
    { new: true, runValidators: true, session },
  );
  if (!updated) throw conflict('SKU_VERSION_CONFLICT', 'The SKU changed. Reload before editing.');
  return updated;
}

async function resolveAssociation(material, supplier, input, session) {
  const keys = { materialTypeId: material._id, supplierId: supplier._id };
  const association = await Association.findOne(keys).session(session);
  if (association && (!input.generateSku || association.sku)) return association;

  const sku = input.generateSku ? await chooseSku(material, supplier, session) : null;
  if (association) return changeSku(association, sku, input.actorId, session);
  return create(
    Association,
    {
      ...keys,
      sku,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      skuHistory: sku ? [{ from: null, to: sku, actor: input.actorId, at: new Date() }] : [],
    },
    session,
  );
}

async function register(input) {
  const {
    actorId,
    projectId,
    key,
    material: materialInput,
    supplier: supplierInput,
    generateSku,
  } = input;
  const fingerprint = hash(
    JSON.stringify({
      projectId,
      material: materialInput.id
        ? materialInput
        : { ...materialInput, name: normalizeName(materialInput.name) },
      supplier: supplierInput.id ? supplierInput : { name: normalizeName(supplierInput.name) },
      generateSku,
    }),
  );
  // Check authorization before revealing deployment readiness.
  await requireActor(actorId, generateSku, null);
  await requireProject(projectId, actorId, null);
  await requireIndexes(indexRequirements);

  return inTransaction(
    async (session) => {
      await requireActor(actorId, generateSku, session);
      await requireProject(projectId, actorId, session);
      const previous = await Registration.findOne({ actor: actorId, key }).session(session);
      if (previous) {
        if (fingerprint !== previous.fingerprint) {
          throw conflict(
            'IDEMPOTENCY_CONFLICT',
            'This idempotency key was used for a different request.',
          );
        }
        return { status: previous.status, result: previous.result };
      }

      const material = await resolveCatalog(materialInput, actorId, session);
      await lockCatalogMaterial(material._id, session);
      const supplier = await resolveSupplier(supplierInput, actorId, session);
      const association = await resolveAssociation(material, supplier, input, session);
      const keys = { project: projectId, itemType: material._id };
      const existingInventory = await Material.findOne(keys).session(session);
      const inventory = existingInventory || (await create(Material, keys, session));
      const created = !existingInventory;
      const status = created ? 201 : 200;
      const result = {
        materialSupplier: summarize(association, material, supplier),
        projectInventory: {
          id: String(inventory._id),
          projectId,
          created,
          stockBought: inventory.stockBought,
          stockAvailable: inventory.stockAvailable,
          stockUsed: inventory.stockUsed,
          stockWasted: inventory.stockWasted,
        },
      };

      await create(Registration, { actor: actorId, key, fingerprint, status, result }, session);
      return { status, result };
    },
    { retryDuplicates: true },
  );
}

async function loadAssociation(id, session) {
  const association = await Association.findById(id).session(session);
  if (!association) throw missing('Material supplier association not found.');
  const material = await Catalog.findById(association.materialTypeId).session(session);
  const supplier = await Supplier.findById(association.supplierId).session(session);
  if (!material || !supplier) throw missing('Associated material or supplier not found.');
  return { association, material, supplier };
}

async function readAssociation(id, actorId) {
  await requireActor(actorId, false, null);
  const { association, material, supplier } = await loadAssociation(id, null);
  return summarize(association, material, supplier);
}

async function editSku(id, input) {
  await requireActor(input.actorId, true, null);
  await requireIndexes([associationIndexes]);
  return inTransaction(
    async (session) => {
      await requireActor(input.actorId, true, session);
      const { association, material, supplier } = await loadAssociation(id, session);
      if (association.version !== input.expectedVersion) {
        throw conflict('SKU_VERSION_CONFLICT', 'The SKU changed. Reload before editing.');
      }
      if (input.generate && association.sku) {
        throw conflict('SKU_ALREADY_ASSIGNED', 'This material and supplier already have a SKU.');
      }
      if (!input.generate && !association.sku) {
        throw conflict('SKU_NOT_ASSIGNED', 'Generate a SKU before editing it.');
      }
      const sku = input.generate ? await chooseSku(material, supplier, session) : input.sku;
      const updated = await changeSku(association, sku, input.actorId, session);
      return summarize(updated, material, supplier);
    },
    { retryDuplicates: input.generate },
  );
}

module.exports = { register, editSku, readAssociation, RegistrationError };
