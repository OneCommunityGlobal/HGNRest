// jest.mock is not hoisted in this repo, so the mock sits above the require
const mockController = {
  createNewRole: jest.fn(),
  getAllRoles: jest.fn(),
  getRoleById: jest.fn(),
  updateRoleById: jest.fn(),
  deleteRoleById: jest.fn(),
};
jest.mock('../controllers/rolesController', () => jest.fn(() => mockController));

const roleRouter = require('./roleRouter');

describe('roleRouter', () => {
  it('runs only updateRoleById on PATCH /roles/:roleId, so nothing is logged before the checks', () => {
    const router = roleRouter({});
    const layer = router.stack.find((entry) => entry.route?.path === '/roles/:roleId');
    const patchHandlers = layer.route.stack.filter((entry) => entry.method === 'patch');

    expect(patchHandlers.map((entry) => entry.handle)).toEqual([mockController.updateRoleById]);
  });
});
