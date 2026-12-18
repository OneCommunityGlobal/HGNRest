jest.mock('../../models/role');
jest.mock('../../models/rolePreset');
jest.mock('../../models/userProfile');

const Role = require('../../models/role');
const RolePreset = require('../../models/rolePreset');
const UserProfile = require('../../models/userProfile');
const createInitialPermissions = require('../createInitialPermissions');
const { hasPermission } = require('../permissions');

describe('createInitialPermissions YouTube default role permissions', () => {
  let savedRoles;
  let savedPresets;

  beforeEach(() => {
    jest.clearAllMocks();
    savedRoles = [];
    savedPresets = [];

    UserProfile.findOneAndUpdate.mockResolvedValue(null);
    UserProfile.findOne.mockResolvedValue(null);
    UserProfile.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          permissions: { frontPermissions: [], removedDefaultPermissions: [] },
        }),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
    });

    Role.mockImplementation(function MockRole() {
      this.save = jest.fn(async () => {
        savedRoles.push({ roleName: this.roleName, permissions: [...this.permissions] });
        return this;
      });
    });

    RolePreset.mockImplementation(function MockRolePreset() {
      this.save = jest.fn(async () => {
        savedPresets.push({
          roleName: this.roleName,
          presetName: this.presetName,
          permissions: [...this.permissions],
        });
        return this;
      });
    });
  });

  it('seeds postYoutubeContent on Owner and Administrator roles and default presets on fresh startup', async () => {
    Role.find.mockResolvedValue([]);
    RolePreset.find.mockResolvedValue([]);

    await createInitialPermissions();

    const adminRole = savedRoles.find((role) => role.roleName === 'Administrator');
    const ownerRole = savedRoles.find((role) => role.roleName === 'Owner');
    const volunteerRole = savedRoles.find((role) => role.roleName === 'Volunteer');
    const managerRole = savedRoles.find((role) => role.roleName === 'Manager');

    expect(adminRole.permissions).toContain('postYoutubeContent');
    expect(ownerRole.permissions).toContain('postYoutubeContent');
    expect(volunteerRole.permissions).not.toContain('postYoutubeContent');
    expect(managerRole.permissions).not.toContain('postYoutubeContent');

    const adminPreset = savedPresets.find((preset) => preset.roleName === 'Administrator');
    const ownerPreset = savedPresets.find((preset) => preset.roleName === 'Owner');
    expect(adminPreset.permissions).toContain('postYoutubeContent');
    expect(ownerPreset.permissions).toContain('postYoutubeContent');
  });

  it('backfills postYoutubeContent into existing Owner and Administrator roles so hasPermission grants access', async () => {
    const existingRoles = {
      Administrator: {
        _id: 'role-admin',
        roleName: 'Administrator',
        permissions: ['getWeeklySummaries'],
        save: jest.fn().mockResolvedValue(true),
      },
      Owner: {
        _id: 'role-owner',
        roleName: 'Owner',
        permissions: ['postRole'],
        save: jest.fn().mockResolvedValue(true),
      },
      Volunteer: {
        _id: 'role-volunteer',
        roleName: 'Volunteer',
        permissions: ['suggestTask'],
        save: jest.fn().mockResolvedValue(true),
      },
    };

    Role.find.mockResolvedValue(Object.values(existingRoles));
    Role.findById.mockImplementation(async (id) =>
      Object.values(existingRoles).find((role) => role._id === id),
    );
    RolePreset.find.mockResolvedValue([]);

    await createInitialPermissions();

    expect(existingRoles.Administrator.permissions).toContain('postYoutubeContent');
    expect(existingRoles.Administrator.save).toHaveBeenCalledTimes(1);
    expect(existingRoles.Owner.permissions).toContain('postYoutubeContent');
    expect(existingRoles.Owner.save).toHaveBeenCalledTimes(1);
    expect(existingRoles.Volunteer.permissions).not.toContain('postYoutubeContent');

    Role.findOne.mockImplementation(({ roleName }) => ({
      exec: jest.fn().mockResolvedValue(existingRoles[roleName] || null),
    }));

    await expect(
      hasPermission({ requestorId: 'owner-1', role: 'Owner' }, 'postYoutubeContent'),
    ).resolves.toBe(true);
    await expect(
      hasPermission({ requestorId: 'admin-1', role: 'Administrator' }, 'postYoutubeContent'),
    ).resolves.toBe(true);
    await expect(
      hasPermission({ requestorId: 'vol-1', role: 'Volunteer' }, 'postYoutubeContent'),
    ).resolves.toBe(false);
  });
});
