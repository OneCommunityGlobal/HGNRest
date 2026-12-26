// The service destructures startSession when it loads, so it is replaced in the mongoose mock,
// which Jest applies before any require below. Everything else in mongoose stays real.
jest.mock('mongoose', () => {
  const actual = jest.requireActual('mongoose');
  actual.startSession = jest.fn();
  return actual;
});

jest.mock('../../models/notification', () => ({
  insertMany: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findByIdAndDelete: jest.fn(),
}));

jest.mock('../../utilities/htmlContentSanitizer', () => ({
  cleanHtml: jest.fn((html) => `clean:${html}`),
}));

const mongoose = require('mongoose');
const NotificationModel = require('../../models/notification');
const { cleanHtml } = require('../../utilities/htmlContentSanitizer');
const notificationService = require('../notificationService');

const startSessionSpy = mongoose.startSession;

const SENDER_ID = '507f1f77bcf86cd799439011';
const RECIPIENT_A = '507f1f77bcf86cd799439012';
const RECIPIENT_B = '507f1f77bcf86cd799439013';
const NOTIFICATION_ID = '507f1f77bcf86cd799439014';
const INVALID_ID = 'not-an-object-id';

const mockFindChain = (sortImpl) => {
  const sort = jest.fn(sortImpl);
  const populate = jest.fn(() => ({ sort }));
  NotificationModel.find.mockReturnValue({ populate });
  return { populate, sort };
};

describe('notificationService', () => {
  let session;

  beforeEach(() => {
    jest.clearAllMocks();
    session = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn().mockResolvedValue(),
      abortTransaction: jest.fn().mockResolvedValue(),
      endSession: jest.fn(),
    };
    startSessionSpy.mockResolvedValue(session);
  });

  describe('createNotification', () => {
    it('inserts one sanitized notification per recipient inside a committed transaction', async () => {
      const inserted = [{ _id: 'n1' }, { _id: 'n2' }];
      NotificationModel.insertMany.mockResolvedValue(inserted);

      const result = await notificationService.createNotification(
        SENDER_ID,
        [RECIPIENT_A, RECIPIENT_B],
        '  <b>Hello</b>  ',
      );

      expect(result).toBe(inserted);
      expect(cleanHtml).toHaveBeenCalledWith('<b>Hello</b>');
      expect(session.startTransaction).toHaveBeenCalledTimes(1);

      const [models, options] = NotificationModel.insertMany.mock.calls[0];
      expect(options).toEqual({ session });
      expect(models).toHaveLength(2);
      expect(models.map((m) => m.recipient)).toEqual([RECIPIENT_A, RECIPIENT_B]);
      models.forEach((model) => {
        expect(model).toEqual({
          message: 'clean:<b>Hello</b>',
          sender: SENDER_ID,
          recipient: expect.any(String),
          isSystemGenerated: false,
          isRead: false,
          createdTimeStamps: expect.any(Date),
        });
      });

      expect(session.commitTransaction).toHaveBeenCalledTimes(1);
      expect(session.abortTransaction).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('passes isSystemGenerated and isRead through when given', async () => {
      NotificationModel.insertMany.mockResolvedValue([]);

      await notificationService.createNotification(SENDER_ID, [RECIPIENT_A], 'Hi', true, true);

      const [[model]] = NotificationModel.insertMany.mock.calls[0];
      expect(model.isSystemGenerated).toBe(true);
      expect(model.isRead).toBe(true);
    });

    it('accepts ObjectId instances as sender and recipients', async () => {
      NotificationModel.insertMany.mockResolvedValue([]);
      const sender = new mongoose.Types.ObjectId();
      const recipient = new mongoose.Types.ObjectId();

      await expect(
        notificationService.createNotification(sender, [recipient], 'Hi'),
      ).resolves.toEqual([]);
    });

    it('throws for an invalid sender ID without starting a session', async () => {
      await expect(
        notificationService.createNotification(INVALID_ID, [RECIPIENT_A], 'Hi'),
      ).rejects.toThrow(`Invalid sender ID ${INVALID_ID}`);
      expect(startSessionSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['an empty array', [], 'Invalid recipient ID '],
      ['a non-array value', RECIPIENT_A, `Invalid recipient ID ${RECIPIENT_A}`],
      [
        'an array with an invalid ID',
        [RECIPIENT_A, INVALID_ID],
        `Invalid recipient ID ${RECIPIENT_A},${INVALID_ID}`,
      ],
    ])('throws for %s as recipients', async (_label, recipients, message) => {
      await expect(
        notificationService.createNotification(SENDER_ID, recipients, 'Hi'),
      ).rejects.toThrow(message);
      expect(startSessionSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['undefined', undefined],
      ['null', null],
    ])(
      'throws a TypeError instead of the recipient message when recipients is %s',
      async (_label, recipients) => {
        // The error message calls recipientIds.toString(), which fails on a missing value.
        await expect(
          notificationService.createNotification(SENDER_ID, recipients, 'Hi'),
        ).rejects.toThrow(TypeError);
        expect(startSessionSpy).not.toHaveBeenCalled();
      },
    );

    it('aborts the transaction and wraps the error when the insert fails', async () => {
      NotificationModel.insertMany.mockRejectedValue(new Error('write conflict'));

      await expect(
        notificationService.createNotification(SENDER_ID, [RECIPIENT_A], 'Hi'),
      ).rejects.toThrow('Could not create notification: write conflict');

      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.commitTransaction).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('aborts the transaction when the commit fails', async () => {
      NotificationModel.insertMany.mockResolvedValue([]);
      session.commitTransaction.mockRejectedValue(new Error('commit failed'));

      await expect(
        notificationService.createNotification(SENDER_ID, [RECIPIENT_A], 'Hi'),
      ).rejects.toThrow('Could not create notification: commit failed');

      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('aborts the transaction when the message is missing', async () => {
      await expect(
        notificationService.createNotification(SENDER_ID, [RECIPIENT_A], undefined),
      ).rejects.toThrow('Could not create notification:');

      expect(NotificationModel.insertMany).not.toHaveBeenCalled();
      expect(session.abortTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe.each([
    [
      'getNotifications',
      { recipient: RECIPIENT_A },
      'recipientInfo',
      'Invalid user ID',
      'Could not fetch notifications: db down',
    ],
    [
      'getUnreadUserNotifications',
      { recipient: RECIPIENT_A, isRead: false },
      'recipientInfo',
      'Invalid user ID',
      `Could not fetch notifications user ${RECIPIENT_A}: db down`,
    ],
    [
      'getSentNotifications',
      { sender: RECIPIENT_A },
      'senderInfo',
      'Invalid sender ID',
      `Could not fetch notifications for user ${RECIPIENT_A}: db down`,
    ],
  ])('%s', (fnName, expectedFilter, populateField, invalidMessage, failureMessage) => {
    it('returns notifications newest first with user info populated', async () => {
      const notifications = [{ _id: 'n2' }, { _id: 'n1' }];
      const { populate, sort } = mockFindChain(() => Promise.resolve(notifications));

      const result = await notificationService[fnName](RECIPIENT_A);

      expect(result).toBe(notifications);
      expect(NotificationModel.find).toHaveBeenCalledWith(expectedFilter);
      expect(populate).toHaveBeenCalledWith('userInfo', populateField);
      expect(sort).toHaveBeenCalledWith({ createdTimeStamps: -1 });
    });

    it('throws for an invalid ID without querying', async () => {
      await expect(notificationService[fnName](INVALID_ID)).rejects.toThrow(
        `${invalidMessage} ${INVALID_ID}`,
      );
      expect(NotificationModel.find).not.toHaveBeenCalled();
    });

    it('wraps query errors', async () => {
      mockFindChain(() => Promise.reject(new Error('db down')));

      await expect(notificationService[fnName](RECIPIENT_A)).rejects.toThrow(failureMessage);
    });
  });

  describe('markNotificationAsRead', () => {
    it('marks only the recipient’s notification as read and returns the updated document', async () => {
      const updated = { _id: NOTIFICATION_ID, isRead: true };
      NotificationModel.findOneAndUpdate.mockResolvedValue(updated);

      const result = await notificationService.markNotificationAsRead(NOTIFICATION_ID, RECIPIENT_A);

      expect(result).toBe(updated);
      expect(NotificationModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: NOTIFICATION_ID, recipient: RECIPIENT_A },
        { isRead: true },
        { new: true },
      );
    });

    it('returns null when no notification matches the recipient', async () => {
      NotificationModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        notificationService.markNotificationAsRead(NOTIFICATION_ID, RECIPIENT_B),
      ).resolves.toBeNull();
    });

    it('throws for an invalid notification ID without updating', async () => {
      await expect(
        notificationService.markNotificationAsRead(INVALID_ID, RECIPIENT_A),
      ).rejects.toThrow(`Invalid notification ID: ${INVALID_ID}`);
      expect(NotificationModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('wraps update errors', async () => {
      NotificationModel.findOneAndUpdate.mockRejectedValue(new Error('db down'));

      await expect(
        notificationService.markNotificationAsRead(NOTIFICATION_ID, RECIPIENT_A),
      ).rejects.toThrow('Could not mark notification as read: db down');
    });
  });

  describe('deleteNotification', () => {
    it('deletes the notification by ID and returns it', async () => {
      const deleted = { _id: NOTIFICATION_ID };
      NotificationModel.findByIdAndDelete.mockResolvedValue(deleted);

      await expect(notificationService.deleteNotification(NOTIFICATION_ID)).resolves.toBe(deleted);
      expect(NotificationModel.findByIdAndDelete).toHaveBeenCalledWith(NOTIFICATION_ID);
    });

    it('throws for an invalid notification ID without deleting', async () => {
      await expect(notificationService.deleteNotification(INVALID_ID)).rejects.toThrow(
        `Invalid notification ID: ${INVALID_ID}`,
      );
      expect(NotificationModel.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('wraps delete errors', async () => {
      NotificationModel.findByIdAndDelete.mockRejectedValue(new Error('db down'));

      await expect(notificationService.deleteNotification(NOTIFICATION_ID)).rejects.toThrow(
        `Could not delete notification ${NOTIFICATION_ID}: db down`,
      );
    });
  });
});
