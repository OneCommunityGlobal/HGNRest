jest.mock('../../../services/bmdashboard/materialRegistrationService', () => {
  class RegistrationError extends Error {
    constructor(status, code, message) {
      super(message);
      Object.assign(this, { status, code });
    }
  }
  return { RegistrationError, register: jest.fn(), editSku: jest.fn(), readAssociation: jest.fn() };
});
jest.mock('../../../startup/logger', () => ({ logException: jest.fn() }));

const service = require('../../../services/bmdashboard/materialRegistrationService');
const router = require('../bmMaterialRegistrationRouter')();

const actorId = '507f1f77bcf86cd799439011';
const projectId = '507f1f77bcf86cd799439012';

async function invoke(path, request = {}) {
  const handler = router.stack.find((layer) => layer.route.path === path).route.stack[0].handle;
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await handler(
    {
      user: { requestorId: actorId },
      get: () => 'registration-1',
      params: { projectId, id: projectId },
      body: { material: { id: projectId }, supplier: { name: '  Lumber Co.  ' } },
      ...request,
    },
    response,
  );
  return response;
}

beforeEach(() => jest.clearAllMocks());

test('requires authentication and an idempotency key', async () => {
  const route = '/projects/:projectId/materials';
  const unauthenticated = await invoke(route, { user: undefined });
  const missingKey = await invoke(route, { get: () => undefined });
  expect(unauthenticated.status).toHaveBeenCalledWith(401);
  expect(missingKey.status).toHaveBeenCalledWith(400);
  expect(service.register).not.toHaveBeenCalled();
});

test('uses only caller identity from middleware and normalizes registration input', async () => {
  service.register.mockResolvedValue({
    status: 201,
    result: { projectInventory: { id: projectId } },
  });
  const result = await invoke('/projects/:projectId/materials', {
    body: {
      material: { id: projectId },
      supplier: { name: '  Lumber Co.  ' },
      role: 'Manager',
      requestor: { requestorId: projectId, role: 'Manager' },
    },
  });
  expect(service.register).toHaveBeenCalledWith({
    actorId,
    projectId,
    key: 'registration-1',
    material: { id: projectId },
    supplier: { name: 'Lumber Co.' },
    generateSku: false,
  });
  expect(result.status).toHaveBeenCalledWith(201);
});

test.each(['', '   ', ' A ', ' AB ', 'A'.repeat(151)])(
  'rejects invalid new material name %p',
  async (name) => {
    const result = await invoke('/projects/:projectId/materials', {
      body: { material: { name, description: 'Mix', unit: 'kg' }, supplier: { name: 'X' } },
    });
    expect(result.status).toHaveBeenCalledWith(400);
    expect(result.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'INVALID_INPUT',
        message: expect.stringContaining('material.name'),
      }),
    );
    expect(service.register).not.toHaveBeenCalled();
  },
);

test.each(['ABC', 'A'.repeat(150)])('accepts trimmed new material name %p', async (name) => {
  service.register.mockResolvedValue({ status: 201, result: {} });
  const result = await invoke('/projects/:projectId/materials', {
    body: {
      material: { name: ` ${name} `, description: 'Mix', unit: 'kg' },
      supplier: { name: 'X' },
    },
  });
  expect(result.status).toHaveBeenCalledWith(201);
  expect(service.register).toHaveBeenCalledWith(
    expect.objectContaining({
      material: { name, description: 'Mix', unit: 'kg' },
      supplier: { name: 'X' },
    }),
  );
});

test('canonicalizes SKU edits and maps a duplicate SKU to a conflict', async () => {
  service.editSku.mockRejectedValue({ code: 11000, keyPattern: { sku: 1 } });
  const result = await invoke('/material-suppliers/:id/sku', {
    body: { sku: ' cedar-01 ', expectedVersion: 1 },
  });
  expect(service.editSku).toHaveBeenCalledWith(projectId, {
    actorId,
    sku: 'CEDAR-01',
    expectedVersion: 1,
  });
  expect(result.status).toHaveBeenCalledWith(409);
  expect(result.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SKU_CONFLICT' }));
});

test('returns manager denial, version conflict and readiness errors from the service', async () => {
  const route = '/material-suppliers/:id/sku';
  service.editSku
    .mockRejectedValueOnce(new service.RegistrationError(403, 'MANAGER_REQUIRED', 'Denied'))
    .mockRejectedValueOnce(new service.RegistrationError(409, 'SKU_VERSION_CONFLICT', 'Stale'))
    .mockRejectedValueOnce(
      new service.RegistrationError(503, 'REGISTRATION_UNAVAILABLE', 'Not ready'),
    );
  const request = { body: { generate: true, expectedVersion: 1 } };
  expect((await invoke(route, request)).status).toHaveBeenCalledWith(403);
  expect((await invoke(route, request)).status).toHaveBeenCalledWith(409);
  expect((await invoke(route, request)).status).toHaveBeenCalledWith(503);
});

test('exposes the association through the authenticated scan lookup', async () => {
  const payload = { id: projectId, qrPath: `/bmdashboard/material-suppliers/${projectId}` };
  service.readAssociation.mockResolvedValue(payload);
  const result = await invoke('/material-suppliers/:id');
  expect(service.readAssociation).toHaveBeenCalledWith(projectId, actorId);
  expect(result.json).toHaveBeenCalledWith(payload);
});
