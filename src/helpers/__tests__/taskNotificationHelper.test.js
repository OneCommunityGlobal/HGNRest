// Mock external dependencies
jest.mock('../../models/taskNotification', () => {
  const MockTaskNotification = jest.fn(function (doc) {
    Object.assign(this, doc);
  });
  MockTaskNotification.prototype.save = jest.fn();
  MockTaskNotification.findOne = jest.fn();
  MockTaskNotification.findByIdAndDelete = jest.fn();
  return MockTaskNotification;
});
jest.mock('../../controllers/taskNotificationController', () => {
  const mockController = jest.fn();
  mockController.createOrUpdateTaskNotification = jest.fn();
  return mockController;
});

const TaskNotification = require('../../models/taskNotification');
const taskNotificationController = require('../../controllers/taskNotificationController');
const taskNotificationHelper = require('../taskNotificationHelper');

// Lets the per-user async callbacks finish
const flushPromises = () => new Promise(setImmediate);

const buildTask = (overrides = {}) => ({
  _id: 'task-1',
  resources: [{ userID: 'user-1' }],
  message: 'Task was updated',
  taskName: 'Build widget',
  num: '1.2',
  whyInfo: 'task why',
  intentInfo: 'task intent',
  endstateInfo: 'task endstate',
  ...overrides,
});

const buildNotification = (overrides = {}) => ({
  _id: 'notif-1',
  oldTaskInfos: { oldWhyInfo: '', oldIntentInfo: '', oldEndstateInfo: '' },
  newTaskInfos: { newWhyInfo: '', newIntentInfo: '', newEndstateInfo: '' },
  ...overrides,
});

const mockFindOneResult = (notification) => {
  TaskNotification.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(notification) });
};

// The instances that save() was called on, in call order
const savedNotifications = () => TaskNotification.prototype.save.mock.instances;

describe('taskNotificationHelper', () => {
  const realPromiseAll = Promise.all;
  let helper;
  let rejections;
  let promiseAllSpy;

  // The helper chains .then()/.catch() handlers that throw and never handles
  // the promises they return (see the source). jest-circus fails the running
  // test on any unhandled rejection, so wrap that one method to attach a
  // handler to the chained promise and record its rejection reason instead.
  const trackChained = (promise, method) => {
    const original = promise[method].bind(promise);
    promise[method] = (...args) => {
      const chained = original(...args);
      chained.catch((reason) => {
        rejections.push(reason);
      });
      return chained;
    };
    return promise;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    helper = taskNotificationHelper();
    rejections = [];

    TaskNotification.prototype.save.mockImplementation(function () {
      return Promise.resolve(this);
    });
    TaskNotification.findByIdAndDelete.mockImplementation(() =>
      trackChained(Promise.resolve({}), 'catch'),
    );
    mockFindOneResult(null);

    promiseAllSpy = jest
      .spyOn(Promise, 'all')
      .mockImplementation((iterable) =>
        trackChained(realPromiseAll.call(Promise, iterable), 'then'),
      );
  });

  afterEach(async () => {
    await flushPromises();
    promiseAllSpy.mockRestore();
  });

  describe('createOrUpdateTaskNotification', () => {
    it('delegates to the controller', () => {
      helper.createOrUpdateTaskNotification();

      expect(taskNotificationController.createOrUpdateTaskNotification).toHaveBeenCalledTimes(1);
      expect(taskNotificationController.createOrUpdateTaskNotification).toHaveBeenCalledWith();
    });

    it('returns undefined', () => {
      expect(helper.createOrUpdateTaskNotification()).toBeUndefined();
    });
  });

  describe('createNotificationsOnUpdate', () => {
    describe('when the user has no unread notification for the task', () => {
      it('looks up an unread notification for each resource', async () => {
        const task = buildTask({ resources: [{ userID: 'user-1' }, { userID: 'user-2' }] });

        await helper.createNotificationsOnUpdate(task, {});
        await flushPromises();

        expect(TaskNotification.findOne).toHaveBeenCalledTimes(2);
        expect(TaskNotification.findOne).toHaveBeenNthCalledWith(1, {
          recipient: 'user-1',
          taskId: 'task-1',
          isRead: false,
        });
        expect(TaskNotification.findOne).toHaveBeenNthCalledWith(2, {
          recipient: 'user-2',
          taskId: 'task-1',
          isRead: false,
        });
      });

      it('builds a notification from the task and saves it', async () => {
        const task = buildTask();
        const newInfo = {
          newWhyInfo: 'new why',
          newIntentInfo: 'new intent',
          newEndstateInfo: 'new endstate',
        };

        await helper.createNotificationsOnUpdate(task, newInfo);
        await flushPromises();

        expect(TaskNotification).toHaveBeenCalledTimes(1);
        expect(TaskNotification).toHaveBeenCalledWith({
          recipient: 'user-1',
          taskId: 'task-1',
          message: 'Task was updated',
          taskName: 'Build widget',
          taskNum: '1.2',
          oldTaskInfos: { oldWhyInfo: '', oldIntentInfo: '', oldEndstateInfo: '' },
          newTaskInfos: { newWhyInfo: '', newIntentInfo: '', newEndstateInfo: '' },
        });

        expect(TaskNotification.prototype.save).toHaveBeenCalledTimes(1);
        const [saved] = savedNotifications();
        expect(saved.oldTaskInfos).toEqual({
          oldWhyInfo: 'task why',
          oldIntentInfo: 'task intent',
          oldEndstateInfo: 'task endstate',
        });
        expect(saved.newTaskInfos).toBe(newInfo);
        expect(TaskNotification.findByIdAndDelete).not.toHaveBeenCalled();
      });

      it('copies the old task infos instead of sharing one object between users', async () => {
        const task = buildTask({ resources: [{ userID: 'user-1' }, { userID: 'user-2' }] });

        await helper.createNotificationsOnUpdate(task, {});
        await flushPromises();

        const [first, second] = savedNotifications();
        expect(first.recipient).toBe('user-1');
        expect(second.recipient).toBe('user-2');
        expect(first.oldTaskInfos).toEqual(second.oldTaskInfos);
        expect(first.oldTaskInfos).not.toBe(second.oldTaskInfos);
      });

      it('does nothing per user when the task has no resources', async () => {
        await helper.createNotificationsOnUpdate(buildTask({ resources: [] }), {});
        await flushPromises();

        expect(TaskNotification).not.toHaveBeenCalled();
        expect(TaskNotification.findOne).not.toHaveBeenCalled();
        expect(TaskNotification.prototype.save).not.toHaveBeenCalled();
      });
    });

    describe('when the user already has an unread notification for the task', () => {
      it('keeps the old infos and new infos from the existing notification', async () => {
        mockFindOneResult(
          buildNotification({
            oldTaskInfos: {
              oldWhyInfo: 'notif old why',
              oldIntentInfo: 'notif old intent',
              oldEndstateInfo: 'notif old endstate',
            },
            newTaskInfos: {
              newWhyInfo: 'notif new why',
              newIntentInfo: 'notif new intent',
              newEndstateInfo: 'notif new endstate',
            },
          }),
        );

        await helper.createNotificationsOnUpdate(buildTask(), {});
        await flushPromises();

        const [saved] = savedNotifications();
        expect(saved.oldTaskInfos).toEqual({
          oldWhyInfo: 'notif old why',
          oldIntentInfo: 'notif old intent',
          oldEndstateInfo: 'notif old endstate',
        });
        expect(saved.newTaskInfos).toEqual({
          newWhyInfo: 'notif new why',
          newIntentInfo: 'notif new intent',
          newEndstateInfo: 'notif new endstate',
        });
      });

      it('falls back to the task for old infos and uses newInfo for new infos', async () => {
        mockFindOneResult(
          buildNotification({
            newTaskInfos: {
              newWhyInfo: 'notif new why',
              newIntentInfo: 'notif new intent',
              newEndstateInfo: 'notif new endstate',
            },
          }),
        );

        await helper.createNotificationsOnUpdate(buildTask(), {
          newWhyInfo: 'new why',
          newIntentInfo: 'new intent',
          newEndstateInfo: 'new endstate',
        });
        await flushPromises();

        const [saved] = savedNotifications();
        expect(saved.oldTaskInfos).toEqual({
          oldWhyInfo: 'task why',
          oldIntentInfo: 'task intent',
          oldEndstateInfo: 'task endstate',
        });
        expect(saved.newTaskInfos).toEqual({
          newWhyInfo: 'new why',
          newIntentInfo: 'new intent',
          newEndstateInfo: 'new endstate',
        });
      });

      it('uses empty strings when no source has a value', async () => {
        mockFindOneResult(buildNotification());

        await helper.createNotificationsOnUpdate(
          buildTask({ whyInfo: '', intentInfo: undefined, endstateInfo: null }),
          {},
        );
        await flushPromises();

        const [saved] = savedNotifications();
        expect(saved.oldTaskInfos).toEqual({
          oldWhyInfo: '',
          oldIntentInfo: '',
          oldEndstateInfo: '',
        });
        expect(saved.newTaskInfos).toEqual({
          newWhyInfo: '',
          newIntentInfo: '',
          newEndstateInfo: '',
        });
      });

      it('picks each field on its own', async () => {
        mockFindOneResult(
          buildNotification({
            oldTaskInfos: { oldWhyInfo: 'notif old why', oldIntentInfo: '', oldEndstateInfo: '' },
            newTaskInfos: {
              newWhyInfo: '',
              newIntentInfo: 'notif new intent',
              newEndstateInfo: '',
            },
          }),
        );

        await helper.createNotificationsOnUpdate(buildTask({ endstateInfo: '' }), {
          newWhyInfo: 'new why',
        });
        await flushPromises();

        const [saved] = savedNotifications();
        expect(saved.oldTaskInfos).toEqual({
          oldWhyInfo: 'notif old why',
          oldIntentInfo: 'task intent',
          oldEndstateInfo: '',
        });
        expect(saved.newTaskInfos).toEqual({
          newWhyInfo: 'new why',
          newIntentInfo: 'notif new intent',
          newEndstateInfo: '',
        });
      });

      it('deletes the existing notification and saves the merged one', async () => {
        mockFindOneResult(buildNotification({ _id: 'notif-42' }));

        await helper.createNotificationsOnUpdate(buildTask(), {});
        await flushPromises();

        expect(TaskNotification.findByIdAndDelete).toHaveBeenCalledTimes(1);
        expect(TaskNotification.findByIdAndDelete).toHaveBeenCalledWith('notif-42');
        expect(TaskNotification.prototype.save).toHaveBeenCalledTimes(1);
        // Only the Promise.all(...).then rejection; the delete succeeded
        expect(rejections).toHaveLength(1);
      });

      it('rethrows a delete failure from .catch and still saves', async () => {
        mockFindOneResult(buildNotification());
        TaskNotification.findByIdAndDelete.mockImplementation(() =>
          trackChained(Promise.reject(new Error('delete failed')), 'catch'),
        );

        await helper.createNotificationsOnUpdate(buildTask(), {});
        await flushPromises();

        expect(TaskNotification.prototype.save).toHaveBeenCalledTimes(1);
        expect(rejections).toHaveLength(2);
        const messages = rejections.map((reason) => reason.message);
        expect(messages).toContain('Error: delete failed');
      });
    });

    describe('known source bugs (documented, not fixed)', () => {
      it('resolves before the per-user work finishes because of users.forEach(async ...)', async () => {
        let resolveFindOne;
        TaskNotification.findOne.mockReturnValue({
          exec: jest.fn(
            () =>
              new Promise((resolve) => {
                resolveFindOne = resolve;
              }),
          ),
        });

        await expect(helper.createNotificationsOnUpdate(buildTask(), {})).resolves.toBeUndefined();
        expect(TaskNotification.prototype.save).not.toHaveBeenCalled();

        resolveFindOne(null);
        await flushPromises();

        expect(TaskNotification.prototype.save).toHaveBeenCalledTimes(1);
      });

      it('always rejects the promise returned by Promise.all(...).then', async () => {
        let lengthWhenCalled;
        promiseAllSpy.mockImplementationOnce((iterable) => {
          lengthWhenCalled = iterable.length;
          return trackChained(realPromiseAll.call(Promise, iterable), 'then');
        });

        await helper.createNotificationsOnUpdate(buildTask(), {});
        await flushPromises();

        // notificationPromises is still empty when Promise.all runs (the save
        // is pushed later), so the thrown Error is built from [] and has an
        // empty message.
        expect(lengthWhenCalled).toBe(0);
        expect(TaskNotification.prototype.save).toHaveBeenCalledTimes(1);
        expect(rejections).toHaveLength(1);
        expect(rejections[0]).toBeInstanceOf(Error);
        expect(rejections[0].message).toBe('');
      });

      it('calls a method the real controller factory does not have', () => {
        const actualController = jest.requireActual('../../controllers/taskNotificationController');

        expect(typeof actualController).toBe('function');
        expect(actualController.createOrUpdateTaskNotification).toBeUndefined();
      });
    });
  });
});
