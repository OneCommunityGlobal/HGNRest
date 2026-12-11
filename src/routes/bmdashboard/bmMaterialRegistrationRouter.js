const express = require('express');
const logger = require('../../startup/logger');
const service = require('../../services/bmdashboard/materialRegistrationService');
const {
  maxSkuLength,
  minMaterialNameLength,
  skuPattern,
} = require('../../utilities/materialIdentity');

const { RegistrationError } = service;
const nameLimit = 150;
const descriptionLimit = 150;
const unitLimit = 50;
const duplicateKey = 11000;
const conflictStatus = 409;

function invalid(field, message) {
  return new RegistrationError(400, 'INVALID_INPUT', `${field}: ${message}`);
}

function id(value, field) {
  if (typeof value !== 'string' || !/^[0-9a-f]{24}$/i.test(value)) {
    throw invalid(field, 'must be a valid ID.');
  }
  return value.toLowerCase();
}

function text(value, field, limit, minimum = 1) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length < minimum || trimmed.length > limit) {
    throw invalid(field, `must contain ${minimum} to ${limit} characters.`);
  }
  return trimmed;
}

function reference(input, field) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw invalid(field, 'must be an object.');
  }
  if (input.id !== undefined) {
    if (Object.keys(input).length !== 1)
      throw invalid(field, 'provide either an ID or new record details.');
    return { id: id(input.id, `${field}.id`) };
  }
  const minimum = field === 'material' ? minMaterialNameLength : 1;
  const name = text(input.name, `${field}.name`, nameLimit, minimum);
  if (field === 'supplier') return { name };
  return {
    name,
    unit: text(input.unit, 'material.unit', unitLimit),
    description: text(input.description, 'material.description', descriptionLimit),
  };
}

function registrationInput(req, actorId) {
  const { material, supplier, generateSku = false } = req.body || {};
  if (typeof generateSku !== 'boolean') throw invalid('generateSku', 'must be a boolean.');
  const key = req.get('Idempotency-Key');
  if (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) {
    throw invalid('Idempotency-Key', 'provide 1 to 128 letters, digits or . _ : - characters.');
  }
  return {
    actorId,
    projectId: id(req.params.projectId, 'projectId'),
    key,
    material: reference(material, 'material'),
    supplier: reference(supplier, 'supplier'),
    generateSku,
  };
}

function skuInput(body, actorId) {
  const { expectedVersion, generate, sku } = body || {};
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw invalid('expectedVersion', 'must be a positive integer.');
  }
  if (generate === true && sku === undefined) return { actorId, expectedVersion, generate: true };
  if (generate !== undefined || typeof sku !== 'string') {
    throw invalid('sku', 'provide either a SKU or generate: true.');
  }
  const canonicalSku = sku.trim().toUpperCase();
  if (canonicalSku.length > maxSkuLength || !skuPattern.test(canonicalSku)) {
    throw invalid('sku', `use up to ${maxSkuLength} letters, digits and single hyphen separators.`);
  }
  return { actorId, expectedVersion, sku: canonicalSku };
}

const handle = (operation) => async (req, res) => {
  try {
    const actorId = req.user?.requestorId;
    if (typeof actorId !== 'string' || !/^[0-9a-f]{24}$/i.test(actorId)) {
      return res.status(401).json({ code: 'AUTH_REQUIRED', message: 'Authentication required.' });
    }
    const { status, result } = await operation(req, actorId.toLowerCase());
    return res.status(status).json(result);
  } catch (error) {
    if (error instanceof RegistrationError) {
      return res.status(error.status).json({ code: error.code, message: error.message });
    }
    if (error.code === duplicateKey) {
      return res.status(conflictStatus).json({
        code:
          error.keyPattern?.sku || error.message?.includes('bm_material_sku_unique')
            ? 'SKU_CONFLICT'
            : 'IDENTITY_CONFLICT',
        message: 'A conflicting material, registration, or SKU already exists.',
      });
    }
    logger.logException(error, 'Material registration request failed', { method: req.method });
    return res
      .status(500)
      .json({ code: 'INTERNAL_ERROR', message: 'Unable to process the material request.' });
  }
};

module.exports = function materialRegistrationRouter() {
  const router = express.Router();
  router.post(
    '/projects/:projectId/materials',
    handle((req, actorId) => service.register(registrationInput(req, actorId))),
  );
  router.patch(
    '/material-suppliers/:id/sku',
    handle(async (req, actorId) => ({
      status: 200,
      result: await service.editSku(id(req.params.id, 'id'), skuInput(req.body, actorId)),
    })),
  );
  router.get(
    '/material-suppliers/:id',
    handle(async (req, actorId) => ({
      status: 200,
      result: await service.readAssociation(id(req.params.id, 'id'), actorId),
    })),
  );
  return router;
};
