jest.mock('../../models/role');
jest.mock('../../models/rolePreset');
jest.mock('../../models/userProfile');

const Role = require('../../models/role');
const RolePreset = require('../../models/rolePreset');
const User = require('../../models/userProfile');
const createInitialPermissions = require('../createInitialPermissions');

const OWNER_EMAIL = 'jae@onecommunityglobal.org';
const OWNER_PERMISSION = 'resendBlueSquareAndSummaryEmails';
const DEFAULT_PRESET = 'hard-coded default';

const ROLE_NAMES = ['Administrator', 'Volunteer', 'Core Team', 'Manager', 'Mentor', 'Owner'];

const createRoleRecord = (roleName, permissions = []) => ({
  _id: `role-${roleName}`,
  roleName,
  permissions: [...permissions],
  save: jest.fn().mockResolvedValue(true),
});

const createPresetRecord = (roleName, permissions = [], presetName = DEFAULT_PRESET) => ({
  _id: `preset-${roleName}-${presetName}`,
  roleName,
  presetName,
  permissions: [...permissions],
  save: jest.fn().mockResolvedValue(true),
});

describe('createInitialPermissions', () => {
  let savedRoles;
  let savedPresets;

  beforeEach(() => {
    jest.resetAllMocks();

    savedRoles = [];
    savedPresets = [];

    User.findOneAndUpdate.mockResolvedValue(null);
    User.findOne.mockResolvedValue(null);

    Role.find.mockResolvedValue([]);
    RolePreset.find.mockResolvedValue([]);

    Role.findById.mockResolvedValue(null);
    RolePreset.findById.mockResolvedValue(null);

    Role.mockImplementation(function MockRole() {
      this.save = jest.fn(async () => {
        savedRoles.push({
          roleName: this.roleName,
          permissions: [...this.permissions],
        });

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

  describe('initial Owner setup', () => {
    it('assigns the Owner role to the designated user', async () => {
      await createInitialPermissions();

      expect(User.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(User.findOneAndUpdate).toHaveBeenCalledWith({ email: OWNER_EMAIL }, { role: 'Owner' });

      expect(User.findOne).toHaveBeenCalledTimes(1);
      expect(User.findOne).toHaveBeenCalledWith({
        email: OWNER_EMAIL,
      });
    });

    it('adds the missing Owner permission and preserves existing permissions', async () => {
      const profile = {
        permissions: {
          frontPermissions: ['getReports'],
        },
        save: jest.fn().mockResolvedValue(true),
      };

      User.findOne.mockResolvedValue(profile);

      await createInitialPermissions();

      expect(profile.permissions.frontPermissions).toEqual(['getReports', OWNER_PERMISSION]);

      expect(profile.save).toHaveBeenCalledTimes(1);
    });

    it('does not duplicate an existing Owner permission', async () => {
      const profile = {
        permissions: {
          frontPermissions: ['getReports', OWNER_PERMISSION],
        },
        save: jest.fn().mockResolvedValue(true),
      };

      User.findOne.mockResolvedValue(profile);

      await createInitialPermissions();

      expect(profile.permissions.frontPermissions).toEqual(['getReports', OWNER_PERMISSION]);

      expect(profile.save).not.toHaveBeenCalled();
    });

    it('continues initializing roles and presets when the Owner profile is missing', async () => {
      User.findOne.mockResolvedValue(null);

      await expect(createInitialPermissions()).resolves.toBeUndefined();

      expect(Role.find).toHaveBeenCalledTimes(1);
      expect(RolePreset.find).toHaveBeenCalledTimes(1);

      expect(savedRoles).toHaveLength(ROLE_NAMES.length);
      expect(savedPresets).toHaveLength(ROLE_NAMES.length);
    });
  });

  describe('role initialization and updates', () => {
    it('creates and saves all six roles when the database is empty', async () => {
      await createInitialPermissions();

      expect(Role).toHaveBeenCalledTimes(ROLE_NAMES.length);

      expect(savedRoles.map(({ roleName }) => roleName).sort()).toEqual([...ROLE_NAMES].sort());

      savedRoles.forEach(({ permissions }) => {
        expect(Array.isArray(permissions)).toBe(true);
        expect(permissions.length).toBeGreaterThan(0);
      });

      const volunteer = savedRoles.find(({ roleName }) => roleName === 'Volunteer');

      expect(volunteer.permissions).toEqual(['suggestTask']);

      const owner = savedRoles.find(({ roleName }) => roleName === 'Owner');

      expect(owner.permissions).toEqual(
        expect.arrayContaining(['postRole', 'deleteRole', 'putRole', OWNER_PERMISSION]),
      );

      const manager = savedRoles.find(({ roleName }) => roleName === 'Manager');

      expect(manager.permissions).toEqual(
        expect.arrayContaining(['postTask', 'updateTask', 'suggestTask']),
      );

      expect(Role.findById).not.toHaveBeenCalled();
    });

    it('adds missing permissions to an existing role without replacing custom permissions', async () => {
      const volunteer = createRoleRecord('Volunteer', ['customPermission']);

      Role.find.mockResolvedValue([volunteer]);
      Role.findById.mockResolvedValue(volunteer);

      await createInitialPermissions();

      expect(Role.findById).toHaveBeenCalledTimes(1);
      expect(Role.findById).toHaveBeenCalledWith(volunteer._id);

      expect(volunteer.permissions).toEqual(['customPermission', 'suggestTask']);

      expect(volunteer.save).toHaveBeenCalledTimes(1);
      expect(Role).toHaveBeenCalledTimes(ROLE_NAMES.length - 1);
    });

    it('preserves existing permissions while adding missing Administrator permissions', async () => {
      const administrator = createRoleRecord('Administrator', ['getReports', 'customPermission']);

      Role.find.mockResolvedValue([administrator]);
      Role.findById.mockResolvedValue(administrator);

      await createInitialPermissions();

      expect(administrator.permissions).toEqual(
        expect.arrayContaining([
          'getReports',
          'customPermission',
          'getWeeklySummaries',
          'manageJobForms',
        ]),
      );

      expect(
        administrator.permissions.filter((permission) => permission === 'getReports'),
      ).toHaveLength(1);

      expect(administrator.save).toHaveBeenCalledTimes(1);
    });

    it('does not update a role that already has all required permissions', async () => {
      const volunteer = createRoleRecord('Volunteer', ['suggestTask', 'customPermission']);

      Role.find.mockResolvedValue([volunteer]);

      await createInitialPermissions();

      expect(Role.findById).not.toHaveBeenCalled();
      expect(volunteer.save).not.toHaveBeenCalled();

      expect(volunteer.permissions).toEqual(['suggestTask', 'customPermission']);
    });

    it('rejects when an existing role cannot be found during an update', async () => {
      const volunteer = createRoleRecord('Volunteer');

      Role.find.mockResolvedValue([volunteer]);
      Role.findById.mockResolvedValue(null);

      await expect(createInitialPermissions()).rejects.toThrow(
        'Role Volunteer was not found while updating permissions.',
      );

      expect(Role.findById).toHaveBeenCalledWith(volunteer._id);
      expect(volunteer.save).not.toHaveBeenCalled();
    });
  });

  describe('default preset initialization and updates', () => {
    it('creates a default preset for every role with matching permissions', async () => {
      await createInitialPermissions();

      expect(RolePreset).toHaveBeenCalledTimes(ROLE_NAMES.length);

      expect(savedPresets.map(({ roleName }) => roleName).sort()).toEqual([...ROLE_NAMES].sort());

      savedPresets.forEach((preset) => {
        const matchingRole = savedRoles.find(({ roleName }) => roleName === preset.roleName);

        expect(preset.presetName).toBe(DEFAULT_PRESET);
        expect(matchingRole).toBeDefined();
        expect(preset.permissions).toEqual(matchingRole.permissions);
      });

      const volunteerPreset = savedPresets.find(({ roleName }) => roleName === 'Volunteer');

      expect(volunteerPreset.permissions).toEqual(['suggestTask']);

      expect(RolePreset.findById).not.toHaveBeenCalled();
    });

    it('adds missing permissions to an existing default preset', async () => {
      const preset = createPresetRecord('Volunteer');

      RolePreset.find.mockResolvedValue([preset]);
      RolePreset.findById.mockResolvedValue(preset);

      await createInitialPermissions();

      expect(RolePreset.findById).toHaveBeenCalledTimes(1);
      expect(RolePreset.findById).toHaveBeenCalledWith(preset._id);

      expect(preset.permissions).toEqual(['suggestTask']);
      expect(preset.save).toHaveBeenCalledTimes(1);
      expect(RolePreset).toHaveBeenCalledTimes(ROLE_NAMES.length - 1);
    });

    it('removes outdated permissions from an existing default preset', async () => {
      const preset = createPresetRecord('Volunteer', ['suggestTask', 'outdatedPermission']);

      RolePreset.find.mockResolvedValue([preset]);
      RolePreset.findById.mockResolvedValue(preset);

      await createInitialPermissions();

      expect(preset.permissions).toEqual(['suggestTask']);
      expect(preset.permissions).not.toContain('outdatedPermission');
      expect(preset.save).toHaveBeenCalledTimes(1);
    });

    it('replaces outdated permissions with the required default permissions', async () => {
      const preset = createPresetRecord('Volunteer', ['outdatedPermission']);

      RolePreset.find.mockResolvedValue([preset]);
      RolePreset.findById.mockResolvedValue(preset);

      await createInitialPermissions();

      expect(preset.permissions).toEqual(['suggestTask']);
      expect(preset.save).toHaveBeenCalledTimes(1);
    });

    it('does not update a default preset with matching permissions', async () => {
      const preset = createPresetRecord('Volunteer', ['suggestTask']);

      RolePreset.find.mockResolvedValue([preset]);

      await createInitialPermissions();

      expect(RolePreset.findById).not.toHaveBeenCalled();
      expect(preset.save).not.toHaveBeenCalled();
      expect(preset.permissions).toEqual(['suggestTask']);

      expect(RolePreset).toHaveBeenCalledTimes(ROLE_NAMES.length - 1);
    });

    it('preserves custom presets and creates a separate default preset', async () => {
      const customPreset = createPresetRecord('Volunteer', ['customPermission'], 'custom preset');

      RolePreset.find.mockResolvedValue([customPreset]);

      await createInitialPermissions();

      expect(customPreset.save).not.toHaveBeenCalled();
      expect(customPreset.permissions).toEqual(['customPermission']);

      expect(RolePreset.findById).not.toHaveBeenCalled();

      expect(savedPresets).toContainEqual({
        roleName: 'Volunteer',
        presetName: DEFAULT_PRESET,
        permissions: ['suggestTask'],
      });
    });

    it('rejects when a default preset cannot be found during an update', async () => {
      const preset = createPresetRecord('Volunteer');

      RolePreset.find.mockResolvedValue([preset]);
      RolePreset.findById.mockResolvedValue(null);

      await expect(createInitialPermissions()).rejects.toThrow(
        'Default preset for role Volunteer was not found while updating permissions.',
      );

      expect(RolePreset.findById).toHaveBeenCalledWith(preset._id);
      expect(preset.save).not.toHaveBeenCalled();
    });
  });

  describe('repeated initialization', () => {
    it('does not recreate or update roles and presets that are already initialized', async () => {
      await createInitialPermissions();

      const existingRoles = savedRoles.map(({ roleName, permissions }) =>
        createRoleRecord(roleName, permissions),
      );

      const existingPresets = savedPresets.map(({ roleName, permissions, presetName }) =>
        createPresetRecord(roleName, permissions, presetName),
      );

      Role.find.mockResolvedValue(existingRoles);
      RolePreset.find.mockResolvedValue(existingPresets);

      jest.clearAllMocks();

      await createInitialPermissions();

      expect(Role).not.toHaveBeenCalled();
      expect(RolePreset).not.toHaveBeenCalled();

      expect(Role.findById).not.toHaveBeenCalled();
      expect(RolePreset.findById).not.toHaveBeenCalled();

      existingRoles.forEach((role) => {
        expect(role.save).not.toHaveBeenCalled();
      });

      existingPresets.forEach((preset) => {
        expect(preset.save).not.toHaveBeenCalled();
      });
    });
  });

  describe('database error handling', () => {
    it('propagates an error when the initial Owner update fails', async () => {
      const error = new Error('Owner update failed');

      User.findOneAndUpdate.mockRejectedValue(error);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(User.findOne).not.toHaveBeenCalled();
      expect(Role.find).not.toHaveBeenCalled();
      expect(RolePreset.find).not.toHaveBeenCalled();
    });

    it('propagates an error when the Owner profile lookup fails', async () => {
      const error = new Error('Owner lookup failed');

      User.findOne.mockRejectedValue(error);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(Role.find).not.toHaveBeenCalled();
      expect(RolePreset.find).not.toHaveBeenCalled();
    });

    it('propagates an error when saving the Owner permission fails', async () => {
      const error = new Error('Owner permission save failed');

      User.findOne.mockResolvedValue({
        permissions: {
          frontPermissions: [],
        },
        save: jest.fn().mockRejectedValue(error),
      });

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(Role.find).not.toHaveBeenCalled();
      expect(RolePreset.find).not.toHaveBeenCalled();
    });

    it('propagates an error when retrieving roles fails', async () => {
      const error = new Error('Role lookup failed');

      Role.find.mockRejectedValue(error);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(RolePreset.find).not.toHaveBeenCalled();
      expect(Role).not.toHaveBeenCalled();
      expect(RolePreset).not.toHaveBeenCalled();
    });

    it('propagates an error when retrieving presets fails', async () => {
      const error = new Error('Preset lookup failed');

      RolePreset.find.mockRejectedValue(error);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(Role).not.toHaveBeenCalled();
      expect(RolePreset).not.toHaveBeenCalled();
    });

    it('propagates an error when saving a new role fails', async () => {
      const error = new Error('Role creation failed');

      Role.mockImplementationOnce(function MockFailedRole() {
        this.save = jest.fn().mockRejectedValue(error);
      });

      await expect(createInitialPermissions()).rejects.toBe(error);
    });

    it('propagates an error when saving an updated role fails', async () => {
      const error = new Error('Role update failed');
      const volunteer = createRoleRecord('Volunteer');

      volunteer.save.mockRejectedValue(error);

      Role.find.mockResolvedValue([volunteer]);
      Role.findById.mockResolvedValue(volunteer);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(volunteer.save).toHaveBeenCalledTimes(1);
    });

    it('propagates an error when saving a new default preset fails', async () => {
      const error = new Error('Preset creation failed');

      RolePreset.mockImplementationOnce(function MockFailedPreset() {
        this.save = jest.fn().mockRejectedValue(error);
      });

      await expect(createInitialPermissions()).rejects.toBe(error);
    });

    it('propagates an error when saving an updated default preset fails', async () => {
      const error = new Error('Preset update failed');
      const preset = createPresetRecord('Volunteer');

      preset.save.mockRejectedValue(error);

      RolePreset.find.mockResolvedValue([preset]);
      RolePreset.findById.mockResolvedValue(preset);

      await expect(createInitialPermissions()).rejects.toBe(error);

      expect(preset.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('asynchronous initialization', () => {
    it('waits for pending database saves before completing initialization', async () => {
      let resolveSave;
      let notifySaveStarted;

      const pendingSave = new Promise((resolve) => {
        resolveSave = resolve;
      });

      const saveStarted = new Promise((resolve) => {
        notifySaveStarted = resolve;
      });

      Role.mockImplementationOnce(function MockPendingRole() {
        this.save = jest.fn(() => {
          notifySaveStarted();
          return pendingSave;
        });
      });

      const onComplete = jest.fn();
      const initialization = createInitialPermissions().then(onComplete);

      await saveStarted;

      try {
        await new Promise((resolve) => {
          setImmediate(resolve);
        });

        expect(onComplete).not.toHaveBeenCalled();
      } finally {
        resolveSave(true);
        await initialization;
      }

      expect(onComplete).toHaveBeenCalledTimes(1);
    });
  });
});
