const mongoose = require('mongoose');

const mockCache = {
  getCache: jest.fn(),
  setCache: jest.fn(),
  removeCache: jest.fn(),
  hasCache: jest.fn(),
  clearByPrefix: jest.fn(),
};

const mockHasPermission = jest.fn();
const mockCanRequestorUpdateUser = jest.fn();

const mockUserHelper = {
  getEmailRecipientsForStatusChange: jest.fn(),
  checkTeamCodeMismatch: jest.fn(),
  sendUserResumedEmail: jest.fn(),
  sendUserReactivatedAfterSeparation: jest.fn(),
  sendUserCancelledSeparationEmail: jest.fn(),
  sendUserActivatedEmail: jest.fn(),
  sendUserPausedEmail: jest.fn(),
  sendUserSeparatedEmail: jest.fn(),
  sendUserScheduledSeparationEmail: jest.fn(),
  notifyInfringements: jest.fn(),
};

const mockVerifyToken = jest.fn();
const mockVerifyProdCredentials = jest.fn();
const mockIsProdIdentityEnforced = jest.fn();
const mockLogVerificationAttempt = jest.fn();
const mockEmitProductionUserStatusChange = jest.fn();

const mockLogger = {
  logInfo: jest.fn(),
  logError: jest.fn(),
  logException: jest.fn(),
};

jest.mock('../../utilities/nodeCache', () => () => mockCache);
jest.mock('../../helpers/userHelper', () => () => mockUserHelper);
jest.mock('../../utilities/permissions', () => ({
  hasPermission: (...args) => mockHasPermission(...args),
  canRequestorUpdateUser: (...args) => mockCanRequestorUpdateUser(...args),
}));
jest.mock('../../config/productionIdentityConfig', () => ({
  isProductionIdentityEnforcementActive: (...args) => mockIsProdIdentityEnforced(...args),
}));
jest.mock('../../services/productionIdentityService', () => ({
  verifyVerificationToken: (...args) => mockVerifyToken(...args),
  verifyProductionCredentials: (...args) => mockVerifyProdCredentials(...args),
}));
jest.mock('../productionIdentityController', () => ({
  logVerificationAttempt: (...args) => mockLogVerificationAttempt(...args),
}));
jest.mock('../../services/productionWebhookEmitter', () => ({
  emitProductionUserStatusChange: (...args) => mockEmitProductionUserStatusChange(...args),
}));
jest.mock('../../startup/logger', () => mockLogger);
const mockEmailSender = jest.fn();

jest.mock('../../utilities/emailSender', () => mockEmailSender);
jest.mock('../reportsController', () => () => ({
  invalidateWeeklySummariesCache: jest.fn(),
}));

const MockUserProfile = jest.fn(function MockUserProfile() {
  this._id = '507f191e810c19729de860ea';
  this.save = jest.fn().mockResolvedValue(this);
});

MockUserProfile.findOne = jest.fn();
MockUserProfile.findById = jest.fn();
MockUserProfile.find = jest.fn();
MockUserProfile.updateMany = jest.fn();
MockUserProfile.bulkWrite = jest.fn();
MockUserProfile.aggregate = jest.fn();

const userProfileController = require('../userProfileController');

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn(),
  json: jest.fn(),
});

describe('userProfileController targeted coverage tests', () => {
  const validUserId = '507f191e810c19729de860ea';
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();

    mockCache.getCache.mockReturnValue(null);
    mockCache.hasCache.mockReturnValue(false);

    mockCanRequestorUpdateUser.mockResolvedValue(true);
    mockHasPermission.mockResolvedValue(true);

    mockIsProdIdentityEnforced.mockReturnValue(false);
    mockVerifyToken.mockReturnValue({ ok: false });
    mockVerifyProdCredentials.mockResolvedValue({ ok: true });
    mockLogVerificationAttempt.mockResolvedValue();
    mockEmitProductionUserStatusChange.mockResolvedValue();

    mockUserHelper.getEmailRecipientsForStatusChange.mockResolvedValue(['admin@example.com']);
    mockUserHelper.checkTeamCodeMismatch.mockResolvedValue(false);

    controller = userProfileController(MockUserProfile, {});
  });

  test('putUserProfile returns 400 when locked identity fields are changed', async () => {
    const req = {
      params: { userId: validUserId },
      body: {
        requestor: {
          requestorId: validUserId,
          role: 'Owner',
          permissions: { frontPermissions: ['editTeamCode'] },
        },
        firstName: 'Changed',
      },
    };
    const res = makeRes();

    MockUserProfile.findById.mockResolvedValue({
      _id: validUserId,
      firstName: 'Original',
      lastName: 'User',
      email: 'locked@example.com',
      identityLocked: true,
      teamCode: 'A1',
      infringements: [],
      save: jest.fn(),
    });

    await controller.putUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(
      'The firstName field is locked and cannot be changed for Production-linked accounts.',
    );
  });

  test('updating a report row recalculates and returns its team-code warning', async () => {
    const req = {
      body: {
        requestor: { requestorId: validUserId },
        userIds: [validUserId],
        replaceCode: 'HaHUS',
      },
    };
    const res = makeRes();
    const user = { _id: { toString: () => validUserId }, isActive: true, teamCode: 'HaHUS' };
    MockUserProfile.updateMany.mockResolvedValue({ modifiedCount: 1 });
    MockUserProfile.find.mockResolvedValue([user]);
    MockUserProfile.bulkWrite.mockResolvedValue({});
    mockUserHelper.checkTeamCodeMismatch.mockResolvedValue(true);

    await controller.updateAllMembersTeamCode(req, res);

    expect(MockUserProfile.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [expect.any(mongoose.Types.ObjectId)] } },
      { $set: { teamCode: 'HaHUS' } },
    );
    expect(MockUserProfile.find).toHaveBeenCalledWith({
      _id: { $in: [expect.any(mongoose.Types.ObjectId)] },
    });
    expect(mockUserHelper.checkTeamCodeMismatch).toHaveBeenCalledWith(user);
    expect(MockUserProfile.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: validUserId },
          update: { $set: { teamCodeWarning: true } },
        },
      },
    ]);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({
      isUpdated: true,
      updatedUsers: [{ userId: validUserId, teamCodeWarning: true }],
    });
  });

  test.each([undefined, [], [{ $ne: null }], ['not-an-object-id'], [123]])(
    'rejects invalid team-code user IDs: %p',
    async (userIds) => {
      const req = { body: { requestor: {}, userIds, replaceCode: 'HaHUS' } };
      const res = makeRes();

      await controller.updateAllMembersTeamCode(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(MockUserProfile.updateMany).not.toHaveBeenCalled();
      expect(MockUserProfile.find).not.toHaveBeenCalled();
    },
  );

  test('does not recalculate a warning for an inactive user', async () => {
    const req = {
      body: { requestor: {}, userIds: [validUserId], replaceCode: 'HaHUS' },
    };
    const res = makeRes();
    MockUserProfile.updateMany.mockResolvedValue({ modifiedCount: 1 });
    MockUserProfile.find.mockResolvedValue([
      { _id: { toString: () => validUserId }, isActive: false },
    ]);
    MockUserProfile.bulkWrite.mockResolvedValue({});

    await controller.updateAllMembersTeamCode(req, res);

    expect(mockUserHelper.checkTeamCodeMismatch).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith({
      isUpdated: true,
      updatedUsers: [{ userId: validUserId, teamCodeWarning: false }],
    });
  });

  test('returns an empty update result without writing warnings when no users match', async () => {
    const req = {
      body: { requestor: {}, userIds: [validUserId], replaceCode: 'HaHUS' },
    };
    const res = makeRes();
    MockUserProfile.updateMany.mockResolvedValue({ modifiedCount: 0 });
    MockUserProfile.find.mockResolvedValue([]);

    await controller.updateAllMembersTeamCode(req, res);

    expect(MockUserProfile.bulkWrite).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledWith({ isUpdated: false, updatedUsers: [] });
  });

  test('does not update team codes without edit permission', async () => {
    mockHasPermission.mockResolvedValue(false);
    const req = {
      body: { requestor: {}, userIds: [validUserId], replaceCode: 'HaHUS' },
    };
    const res = makeRes();

    await controller.updateAllMembersTeamCode(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(MockUserProfile.updateMany).not.toHaveBeenCalled();
  });

  test('returns a server error if the team-code update fails', async () => {
    const req = {
      body: { requestor: {}, userIds: [validUserId], replaceCode: 'HaHUS' },
    };
    const res = makeRes();
    const error = new Error('database unavailable');
    MockUserProfile.updateMany.mockRejectedValue(error);

    await controller.updateAllMembersTeamCode(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith(error);
  });

  test('getUserProfiles executes aggregate projection with production identity fields', async () => {
    const req = {
      body: { requestor: { requestorId: validUserId } },
    };
    const res = makeRes();

    MockUserProfile.aggregate.mockResolvedValue([
      { _id: validUserId, firstName: 'A', lastName: 'B', productionUserId: 'prod-1' },
    ]);

    await controller.getUserProfiles(req, res);

    expect(MockUserProfile.aggregate).toHaveBeenCalled();
    const aggregatePipeline = MockUserProfile.aggregate.mock.calls[0][0];
    expect(aggregatePipeline[0].$project.productionUserId).toBe(1);
    expect(aggregatePipeline[0].$project.linkedProdEmail).toBe(1);
    expect(aggregatePipeline[0].$project.identityLocked).toBe(1);
    expect(aggregatePipeline[0].$project.deactivatedByProductionSync).toBe(1);
    expect(aggregatePipeline[0].$project.productionDeactivatedAt).toBe(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('postUserProfile returns production_verification error for invalid or missing token', async () => {
    mockIsProdIdentityEnforced.mockReturnValue(true);
    mockVerifyToken.mockReturnValue({ ok: false });

    const req = {
      ip: '127.0.0.1',
      body: {
        requestor: { requestorId: validUserId },
        role: 'Volunteer',
        firstName: 'Dev',
        lastName: 'User',
        email: 'dev@example.com',
      },
    };
    const res = makeRes();

    MockUserProfile.findOne.mockResolvedValueOnce(null);

    await controller.postUserProfile(req, res);

    expect(mockLogVerificationAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'token_invalid',
        attemptedEmail: 'dev@example.com',
        action: 'create_user',
      }),
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'production_verification',
        retryable: true,
      }),
    );
  });

  test('postUserProfile blocks duplicate production identity linkage', async () => {
    mockIsProdIdentityEnforced.mockReturnValue(true);
    mockVerifyToken.mockReturnValue({
      ok: true,
      identity: {
        productionUserId: 'prod-1',
        email: 'person@example.com',
        firstName: 'Prod',
        lastName: 'User',
      },
    });

    const req = {
      body: {
        requestor: { requestorId: validUserId },
        role: 'Volunteer',
        firstName: 'Dev',
        lastName: 'User',
        email: 'person@example.com',
        productionVerificationToken: 'token',
      },
    };
    const res = makeRes();

    MockUserProfile.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: 'already-linked' });

    await controller.postUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'production_linkage',
      }),
    );
  });

  test('postUserProfile applies verified production identity on successful creation', async () => {
    mockIsProdIdentityEnforced.mockReturnValue(true);
    mockVerifyToken.mockReturnValue({
      ok: true,
      identity: {
        productionUserId: '98765',
        email: 'verified@example.com',
        firstName: 'Verified',
        lastName: 'Identity',
      },
    });

    const requestor = {
      firstName: 'Req',
      lastName: 'Uestor',
      email: 'req@example.com',
      role: 'Owner',
    };

    const req = {
      body: {
        requestor: { requestorId: validUserId },
        role: 'Volunteer',
        firstName: 'DevName',
        lastName: 'BeforeVerify',
        email: 'verified@example.com',
        password: 'Password@123',
        productionVerificationToken: 'token',
      },
    };
    const res = makeRes();

    MockUserProfile.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);

    MockUserProfile.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(requestor) }),
    });

    await controller.postUserProfile(req, res);

    const createdUser = MockUserProfile.mock.instances[0];
    expect(createdUser.identityLocked).toBe(true);
    expect(createdUser.firstName).toBe('Verified');
    expect(createdUser.lastName).toBe('Identity');
    expect(createdUser.email).toBe('verified@example.com');
    expect(createdUser.linkedProdEmail).toBe('verified@example.com');
    expect(createdUser.productionUserId).toBe('98765');
    expect(createdUser.actualEmail).toBe('verified@example.com');

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({ _id: '507f191e810c19729de860ea' }),
    );
  });

  test('changeUserStatus blocks activation when user was deactivated by production sync', async () => {
    mockIsProdIdentityEnforced.mockReturnValue(true);

    const req = {
      params: { userId: validUserId },
      body: {
        action: 'ACTIVATE',
        requestor: {
          requestorId: validUserId,
          email: 'requestor@example.com',
        },
      },
    };
    const res = makeRes();

    MockUserProfile.findById.mockResolvedValue({
      _id: validUserId,
      isActive: false,
      email: 'dev@example.com',
      inactiveReason: 'separated',
      endDate: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      deactivatedByProductionSync: true,
      save: jest.fn().mockResolvedValue(),
    });

    await controller.changeUserStatus(req, res);

    expect(MockUserProfile.findById).toHaveBeenCalledWith(
      validUserId,
      expect.stringContaining('deactivatedByProductionSync'),
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.stringContaining(
          'deactivated because the linked Production account is inactive',
        ),
      }),
    );
  });

  test('changeUserStatus emits production webhook for deactivation and returns success', async () => {
    mockIsProdIdentityEnforced.mockReturnValue(false);
    mockEmitProductionUserStatusChange.mockImplementation(() =>
      Promise.reject(new Error('emit failed')),
    );

    const user = {
      _id: validUserId,
      isActive: true,
      email: 'member@example.com',
      firstName: 'Team',
      lastName: 'Member',
      inactiveReason: undefined,
      endDate: null,
      isSet: false,
      reactivationDate: null,
      save: jest.fn().mockResolvedValue(),
    };

    const req = {
      params: { userId: validUserId },
      body: {
        action: 'DEACTIVATE',
        endDate: '2026-07-30',
        requestor: {
          requestorId: validUserId,
          email: 'requestor@example.com',
        },
      },
    };
    const res = makeRes();

    MockUserProfile.findById.mockResolvedValue(user);

    await controller.changeUserStatus(req, res);
    await new Promise((resolve) => {
      setImmediate(() => {
        resolve();
      });
    });

    expect(mockEmitProductionUserStatusChange).toHaveBeenCalledWith(
      expect.objectContaining({
        productionUserId: validUserId,
        email: 'member@example.com',
        status: 'inactive',
      }),
    );
    expect(mockLogger.logException).toHaveBeenCalledWith(
      expect.any(Error),
      'Failed to emit production identity webhook',
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({ message: 'status updated' });
  });

  test('putUserProfile returns 403 when requestor cannot edit a protected account', async () => {
    mockCanRequestorUpdateUser.mockResolvedValue(false);
    const req = {
      params: { userId: validUserId },
      body: { requestor: { requestorId: 'other-id' } },
    };
    const res = makeRes();

    await controller.putUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith('You are not authorized to update this user');
    expect(MockUserProfile.findById).not.toHaveBeenCalled();
    expect(mockEmailSender).not.toHaveBeenCalled();
  });
  test('does not send an email when a protected account has no actual changes', async () => {
    const protectedEmail = 'devadmin@hgn.net';

    const user = {
      _id: validUserId,
      email: protectedEmail,
      firstName: 'Test',
      lastName: 'User',
      infringements: [],
      summarySubmissionDates: [],
      lastModifiedDate: new Date('2026-01-01'),
      toObject() {
        return {
          _id: this._id,
          email: this.email,
          firstName: this.firstName,
          lastName: this.lastName,
          lastModifiedDate: this.lastModifiedDate,
        };
      },
      modifiedPaths: jest.fn().mockReturnValue(['lastModifiedDate']),
      save: jest.fn(),
    };

    user.save.mockResolvedValue(user);
    MockUserProfile.findById.mockResolvedValue(user);

    const req = {
      params: { userId: validUserId },
      body: {
        requestor: {
          requestorId: validUserId,
          role: 'Owner',
          permissions: { frontPermissions: ['editTeamCode'] },
        },
        firstName: 'Test',
      },
    };

    const res = makeRes();

    await controller.putUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(user.save).toHaveBeenCalled();
    expect(mockEmailSender).not.toHaveBeenCalled();
  });
  test('sends an email identifying actual protected account changes', async () => {
    const userService = require('../../services/userService');
    const profileSpy = jest.spyOn(userService, 'getUserFullNameAndEmailById').mockResolvedValue({
      firstName: 'Test',
      lastName: 'Admin',
      email: 'test-admin@example.com',
    });

    try {
      const user = {
        _id: validUserId,
        email: 'devadmin@hgn.net',
        firstName: 'Original',
        lastName: 'User',
        infringements: [],
        summarySubmissionDates: [],
        password: 'fake-test-password',
        privacySettings: { isPrivate: true },

        lastModifiedDate: new Date('2026-01-01'),
        toObject() {
          return {
            _id: this._id,
            email: this.email,
            firstName: this.firstName,
            lastName: this.lastName,
            password: this.password,
            privacySettings: this.privacySettings,
            lastModifiedDate: this.lastModifiedDate,
          };
        },
        modifiedPaths: jest
          .fn()
          .mockReturnValue(['firstName', 'password', 'privacySettings', 'lastModifiedDate']),
        save: jest.fn(),
      };

      user.save.mockResolvedValue(user);
      MockUserProfile.findById.mockResolvedValue(user);

      const req = {
        params: { userId: validUserId },
        body: {
          requestor: {
            requestorId: validUserId,
            role: 'Owner',
            permissions: { frontPermissions: ['editTeamCode'] },
          },
          firstName: 'Changed',
        },
      };

      const res = makeRes();

      await controller.putUserProfile(req, res);

      // The notification audit runs asynchronously.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockEmailSender).toHaveBeenCalledTimes(1);

      const [recipient, subject, emailBody] = mockEmailSender.mock.calls[0];

      expect(recipient).toBe('devadmin@hgn.net');
      expect(subject).toBe('One Community: Protected Account Has Been Updated');
      expect(emailBody).toContain('What was changed?');
      expect(emailBody).toContain('<li>firstName</li>');
      expect(emailBody).not.toContain('<li>lastModifiedDate</li>');
      expect(emailBody).not.toContain('<li>password</li>');
      expect(emailBody).not.toContain('<li>privacySettings</li>');
      expect(emailBody).not.toContain('Original');
    } finally {
      profileSpy.mockRestore();
    }
  });
  test('toggleUserBioPosted returns 403 when target account is protected', async () => {
    mockCanRequestorUpdateUser.mockResolvedValue(false);
    const req = {
      params: { userId: validUserId },
      body: { bioPosted: 'posted', requestor: { requestorId: 'other-id' } },
    };
    const res = makeRes();

    await controller.toggleUserBioPosted(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Permission denied to toggle bio.' });
  });

  test('toggleUserBioPosted returns 403 when requestor lacks requestBio permission', async () => {
    mockHasPermission.mockResolvedValue(false);
    const req = {
      params: { userId: validUserId },
      body: { bioPosted: 'posted', requestor: { requestorId: 'other-id' } },
    };
    const res = makeRes();

    await controller.toggleUserBioPosted(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'Permission denied to toggle bio.' });
  });

  test('deleteUserProfile blocks deleting your own account', async () => {
    const req = {
      body: { userId: validUserId, option: 'delete', requestor: { requestorId: validUserId } },
    };
    const res = makeRes();

    await controller.deleteUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith({ error: 'You cannot delete your own account' });
  });

  test('deleteUserProfile returns 400 when user does not exist', async () => {
    MockUserProfile.findById.mockResolvedValue(null);
    const req = {
      body: { userId: validUserId, option: 'delete', requestor: { requestorId: 'other-id' } },
    };
    const res = makeRes();

    await controller.deleteUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith({ error: 'Invalid user' });
  });

  test('deleteUserProfile returns 403 when target account is protected', async () => {
    mockCanRequestorUpdateUser.mockResolvedValue(false);
    MockUserProfile.findById.mockResolvedValue({ _id: validUserId, email: 'jae@example.com' });
    const req = {
      body: { userId: validUserId, option: 'delete', requestor: { requestorId: 'other-id' } },
    };
    const res = makeRes();

    await controller.deleteUserProfile(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith({
      error: 'Only authorized users can delete protected accounts',
    });
    expect(mockLogger.logInfo).toHaveBeenCalled();
  });
  test('updateOneProperty blocks unauthorized protected account updates', async () => {
    mockCanRequestorUpdateUser.mockResolvedValue(false);

    const req = {
      params: { userId: validUserId },
      body: {
        key: 'firstName',
        value: 'Unauthorized Change',
        requestor: { requestorId: 'unauthorized-user-id' },
      },
    };

    const res = makeRes();
    const save = jest.fn();

    MockUserProfile.findById.mockResolvedValue({
      _id: validUserId,
      email: 'devadmin@hgn.net',
      save,
    });

    await controller.updateOneProperty(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockCanRequestorUpdateUser).toHaveBeenCalledWith('unauthorized-user-id', validUserId);
    expect(save).not.toHaveBeenCalled();
  });
  test('sends a notification when a protected account password is updated', async () => {
    const bcrypt = require('bcryptjs');
    const userService = require('../../services/userService');

    const compareSpy = jest.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const profileSpy = jest.spyOn(userService, 'getUserFullNameAndEmailById').mockResolvedValue({
      firstName: 'Test',
      lastName: 'Admin',
      email: 'test-admin@example.com',
    });

    try {
      const user = {
        _id: validUserId,
        email: 'devadmin@hgn.net',
        password: 'old-hashed-password',
        set: jest.fn(),
        save: jest.fn().mockResolvedValue(),
      };

      MockUserProfile.findById.mockResolvedValue(user);

      const req = {
        params: { userId: validUserId },
        body: {
          requestor: { requestorId: validUserId },
          currentpassword: 'old-password',
          newpassword: 'new-password',
          confirmnewpassword: 'new-password',
        },
      };

      const res = makeRes();

      await controller.updatepassword(req, res);

      // Allow the asynchronous notification audit to complete.
      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      expect(MockUserProfile.findById).toHaveBeenCalledWith(validUserId, 'password email');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockEmailSender).toHaveBeenCalledTimes(1);

      const [recipient, subject, emailBody] = mockEmailSender.mock.calls[0];

      expect(recipient).toBe('devadmin@hgn.net');
      expect(subject).toBe('One Community: Protected Account Has Been Updated');
      expect(emailBody).toContain('PasswordUpdate');
    } finally {
      compareSpy.mockRestore();
      profileSpy.mockRestore();
    }
  });
  test('does not send a notification when the current password is incorrect', async () => {
    const bcrypt = require('bcryptjs');
    const compareSpy = jest.spyOn(bcrypt, 'compare').mockResolvedValue(false);

    try {
      const user = {
        _id: validUserId,
        email: 'devadmin@hgn.net',
        password: 'old-hashed-password',
        set: jest.fn(),
        save: jest.fn(),
      };

      MockUserProfile.findById.mockResolvedValue(user);

      const req = {
        params: { userId: validUserId },
        body: {
          requestor: { requestorId: validUserId },
          currentpassword: 'incorrect-password',
          newpassword: 'new-password',
          confirmnewpassword: 'new-password',
        },
      };

      const res = makeRes();

      await controller.updatepassword(req, res);

      await new Promise((resolve) => {
        setImmediate(resolve);
      });

      expect(res.status).toHaveBeenCalledWith(400);
      expect(user.save).not.toHaveBeenCalled();
      expect(mockEmailSender).not.toHaveBeenCalled();
    } finally {
      compareSpy.mockRestore();
    }
  });
});
