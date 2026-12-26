const lbUserPrefController = require('./lbuserPrefController');

const USER_ID = '507f1f77bcf86cd799439011';
const SELECTED_USER_ID = '507f1f77bcf86cd799439012';
const NOTIFICATION_ID = '507f1f77bcf86cd799439013';

const makeRes = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('lbUserPrefController', () => {
  let UserPreferences;
  let Notification;
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    UserPreferences = jest.fn();
    UserPreferences.findOne = jest.fn();
    Notification = jest.fn();
    Notification.find = jest.fn();
    Notification.updateMany = jest.fn();
    controller = lbUserPrefController(UserPreferences, Notification);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getPreferences', () => {
    it('returns preferences with a masked phone number', async () => {
      const preferences = {
        smsPhone: '+1 (555) 123-4567',
        toObject: () => ({ user: USER_ID, smsPhone: '+1 (555) 123-4567' }),
      };
      const populate = jest.fn().mockResolvedValue(preferences);
      UserPreferences.findOne.mockReturnValue({ populate });
      const res = makeRes();

      await controller.getPreferences({ body: { userId: USER_ID } }, res);

      expect(UserPreferences.findOne).toHaveBeenCalledWith({ user: USER_ID });
      expect(populate).toHaveBeenCalledWith('users.userNotifyingFor');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        user: USER_ID,
        smsPhone: '+1 (555) 123-4567',
        smsPhoneMasked: '***-***-4567',
      });
    });

    it('returns preferences for a selected user', async () => {
      const selectedPreference = {
        userNotifyingFor: { _id: SELECTED_USER_ID },
        notifyInApp: true,
        notifyEmail: false,
      };
      const preferences = {
        users: [selectedPreference],
      };
      UserPreferences.findOne.mockReturnValue({
        populate: jest.fn().mockResolvedValue(preferences),
      });
      const res = makeRes();

      await controller.getPreferences(
        { body: { userId: USER_ID, selectedUserId: SELECTED_USER_ID } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(selectedPreference);
    });

    it('rejects invalid IDs and returns 404 when preferences are missing', async () => {
      const invalidRes = makeRes();
      await controller.getPreferences({ body: { userId: 'invalid' } }, invalidRes);
      expect(invalidRes.status).toHaveBeenCalledWith(400);
      expect(UserPreferences.findOne).not.toHaveBeenCalled();

      UserPreferences.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(null) });
      const missingRes = makeRes();
      await controller.getPreferences({ body: { userId: USER_ID } }, missingRes);
      expect(missingRes.status).toHaveBeenCalledWith(404);
      expect(missingRes.json).toHaveBeenCalledWith({
        message: 'Preferences not found for the user.',
      });
    });
  });

  describe('updatePreferences', () => {
    it('creates preferences and adds selected-user notification settings', async () => {
      const preferences = {
        users: [],
        save: jest.fn().mockResolvedValue({ users: [] }),
      };
      UserPreferences.findOne.mockResolvedValue(null);
      UserPreferences.mockImplementationOnce(() => preferences);
      const res = makeRes();

      await controller.updatePreferences(
        {
          body: {
            userId: USER_ID,
            selectedUserId: SELECTED_USER_ID,
            notifyInApp: true,
            notifyEmail: false,
          },
        },
        res,
      );

      expect(UserPreferences).toHaveBeenCalledWith({ user: USER_ID, users: [] });
      expect(preferences.users).toEqual([
        {
          userNotifyingFor: SELECTED_USER_ID,
          notifyInApp: true,
          notifyEmail: false,
        },
      ]);
      expect(preferences.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('updates existing global notification settings', async () => {
      const preferences = {
        users: [],
        notifyInApp: false,
        save: jest.fn().mockResolvedValue({ notifyInApp: true }),
      };
      UserPreferences.findOne.mockResolvedValue(preferences);
      const res = makeRes();

      await controller.updatePreferences({ body: { userId: USER_ID, notifyInApp: true } }, res);

      expect(preferences.notifyInApp).toBe(true);
      expect(preferences.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ notifyInApp: true });
    });

    it('requires a phone number when SMS notifications are enabled', async () => {
      const preferences = {
        users: [],
        smsPhone: '',
        save: jest.fn(),
      };
      UserPreferences.findOne.mockResolvedValue(preferences);
      const res = makeRes();

      await controller.updatePreferences({ body: { userId: USER_ID, notifySms: true } }, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'SMS phone number is required.' });
      expect(preferences.save).not.toHaveBeenCalled();
    });

    it('normalizes and stores valid SMS numbers and their last four digits', async () => {
      const preferences = {
        users: [],
        save: jest.fn().mockResolvedValue({ notifySms: true }),
      };
      UserPreferences.findOne.mockResolvedValue(preferences);
      const res = makeRes();

      await controller.updatePreferences(
        {
          body: {
            userId: USER_ID,
            notifySms: true,
            smsPhone: '+1 (555) 123-4567',
          },
        },
        res,
      );

      expect(preferences.notifySms).toBe(true);
      expect(preferences.smsPhone).toBe('+15551234567');
      expect(preferences.smsPhoneLast4).toBe('4567');
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('rejects invalid phone numbers and invalid selected-user IDs', async () => {
      const invalidPhoneRes = makeRes();
      UserPreferences.findOne.mockResolvedValue({ users: [], smsPhone: '', save: jest.fn() });
      await controller.updatePreferences(
        { body: { userId: USER_ID, smsPhone: '12345' } },
        invalidPhoneRes,
      );
      expect(invalidPhoneRes.status).toHaveBeenCalledWith(400);
      expect(invalidPhoneRes.json).toHaveBeenCalledWith({
        message: 'Invalid phone number format.',
      });

      const invalidSelectedUserRes = makeRes();
      await controller.updatePreferences(
        { body: { userId: USER_ID, selectedUserId: 'invalid' } },
        invalidSelectedUserRes,
      );
      expect(invalidSelectedUserRes.status).toHaveBeenCalledWith(400);
      expect(UserPreferences.findOne).toHaveBeenCalledTimes(1);
    });
  });

  describe('storeNotification', () => {
    it('stores a notification with normalized sender and recipient IDs', async () => {
      const save = jest.fn().mockResolvedValue(undefined);
      const notification = { _id: NOTIFICATION_ID, message: 'Hello', save };
      Notification.mockImplementationOnce(() => notification);
      const res = makeRes();

      await controller.storeNotification(
        { body: { userId: USER_ID, senderId: SELECTED_USER_ID, message: 'Hello' } },
        res,
      );

      expect(Notification).toHaveBeenCalledWith({
        message: 'Hello',
        sender: SELECTED_USER_ID,
        recipient: USER_ID,
        isSystemGenerated: false,
      });
      expect(save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Notification stored successfully.',
        notification,
      });
    });

    it('rejects missing notification fields', async () => {
      const res = makeRes();

      await controller.storeNotification(
        { body: { userId: USER_ID, senderId: 'invalid', message: '' } },
        res,
      );

      expect(Notification).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        message: 'User ID, Sender ID, and Message are required.',
      });
    });
  });

  describe('getUnreadNotifications', () => {
    it('returns unread notifications sorted by creation time with sender details', async () => {
      const notifications = [{ _id: NOTIFICATION_ID }];
      const query = {
        sort: jest.fn().mockReturnThis(),
        populate: jest.fn().mockResolvedValue(notifications),
      };
      Notification.find.mockReturnValue(query);
      const res = makeRes();

      await controller.getUnreadNotifications({ params: { userId: USER_ID } }, res);

      expect(Notification.find).toHaveBeenCalledWith({ recipient: USER_ID, isRead: false });
      expect(query.sort).toHaveBeenCalledWith({ createdTimeStamps: -1 });
      expect(query.populate).toHaveBeenCalledWith('sender', 'firstName lastName');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(notifications);
    });

    it('rejects an invalid user ID', async () => {
      const res = makeRes();

      await controller.getUnreadNotifications({ params: { userId: 'invalid' } }, res);

      expect(Notification.find).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'A valid user ID is required.' });
    });
  });

  describe('markNotificationsAsRead', () => {
    it('marks a list of valid notification IDs as read', async () => {
      const result = { modifiedCount: 2 };
      Notification.updateMany.mockResolvedValue(result);
      const res = makeRes();

      await controller.markNotificationsAsRead(
        { body: { notificationIds: [NOTIFICATION_ID, SELECTED_USER_ID] } },
        res,
      );

      expect(Notification.updateMany).toHaveBeenCalledWith(
        { _id: { $in: [NOTIFICATION_ID, SELECTED_USER_ID] } },
        { isRead: true },
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        message: 'Notifications marked as read.',
        result,
      });
    });

    it('rejects invalid notification ID lists', async () => {
      const res = makeRes();

      await controller.markNotificationsAsRead(
        { body: { notificationIds: [NOTIFICATION_ID, 'invalid'] } },
        res,
      );

      expect(Notification.updateMany).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid notification IDs.' });
    });
  });
});
