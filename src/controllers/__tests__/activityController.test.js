jest.mock('../../models/activity', () => {
  const Activity = jest.fn();

  Activity.find = jest.fn();
  Activity.findById = jest.fn();
  Activity.findByIdAndUpdate = jest.fn();
  Activity.findByIdAndDelete = jest.fn();

  return Activity;
});

jest.mock('../../models/lessonPlan', () => ({
  findById: jest.fn(),
}));

jest.mock('../../models/subject', () => ({
  findById: jest.fn(),
}));

jest.mock('../../models/atom', () => ({
  findById: jest.fn(),
}));

const Activity = require('../../models/activity');
const LessonPlan = require('../../models/lessonPlan');
const Subject = require('../../models/subject');
const Atom = require('../../models/atom');
const activityController = require('../activityController');

const makeQuery = (result) => {
  const query = Promise.resolve(result);
  query.populate = jest.fn().mockReturnValue(query);
  query.sort = jest.fn().mockReturnValue(query);
  return query;
};

const makeResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const makeActivity = (overrides = {}) => ({
  _id: 'activity-1',
  lessonPlanId: 'lesson-plan-1',
  atomTaskTemplates: [],
  save: jest.fn().mockResolvedValue(undefined),
  ...overrides,
});

describe('activityController', () => {
  let controller;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = activityController();

    Activity.mockImplementation(function ActivityModel(data) {
      Object.assign(this, data);
      this._id = 'activity-created';
      this.save = jest.fn().mockResolvedValue(this);
    });
  });

  describe('getActivities', () => {
    it('returns all activities with the expected query chain', async () => {
      const activities = [makeActivity()];
      const query = makeQuery(activities);
      Activity.find.mockReturnValue(query);
      const res = makeResponse();

      await controller.getActivities({}, res);

      expect(Activity.find).toHaveBeenCalledWith({});
      expect(query.populate).toHaveBeenNthCalledWith(1, 'lessonPlanId', 'title theme');
      expect(query.populate).toHaveBeenNthCalledWith(
        2,
        'atomTaskTemplates.subjectId',
        'name iconUrl',
      );
      expect(query.populate).toHaveBeenNthCalledWith(
        3,
        'atomTaskTemplates.atomId',
        'name description difficulty',
      );
      expect(query.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(activities);
    });

    it('returns 500 when loading activities fails', async () => {
      Activity.find.mockImplementation(() => {
        throw new Error('database unavailable');
      });
      const res = makeResponse();

      await controller.getActivities({}, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'database unavailable' });
    });
  });

  describe('getActivitiesByLessonPlan', () => {
    it('returns activities filtered by lesson plan', async () => {
      const activities = [makeActivity()];
      Activity.find.mockReturnValue(makeQuery(activities));
      const res = makeResponse();

      await controller.getActivitiesByLessonPlan(
        { params: { lessonPlanId: 'lesson-plan-1' } },
        res,
      );

      expect(Activity.find).toHaveBeenCalledWith({ lessonPlanId: 'lesson-plan-1' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(activities);
    });

    it('returns 500 when filtering activities fails', async () => {
      Activity.find.mockImplementation(() => {
        throw new Error('filter failed');
      });
      const res = makeResponse();

      await controller.getActivitiesByLessonPlan(
        { params: { lessonPlanId: 'lesson-plan-1' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'filter failed' });
    });
  });

  describe('getActivityById', () => {
    it('returns the requested activity', async () => {
      const activity = makeActivity();
      Activity.findById.mockReturnValue(makeQuery(activity));
      const res = makeResponse();

      await controller.getActivityById({ params: { id: activity._id } }, res);

      expect(Activity.findById).toHaveBeenCalledWith(activity._id);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(activity);
    });

    it('returns 404 when the activity does not exist', async () => {
      Activity.findById.mockReturnValue(makeQuery(null));
      const res = makeResponse();

      await controller.getActivityById({ params: { id: 'missing-activity' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Activity not found' });
    });

    it('returns 500 when loading an activity fails', async () => {
      Activity.findById.mockImplementation(() => {
        throw new Error('lookup failed');
      });
      const res = makeResponse();

      await controller.getActivityById({ params: { id: 'activity-1' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'lookup failed' });
    });
  });

  describe('createActivity', () => {
    const body = {
      lessonPlanId: 'lesson-plan-1',
      title: 'Read about ecosystems',
      description: 'Read the assigned chapter.',
      atomTaskTemplates: [
        {
          subjectId: 'subject-1',
          atomId: 'atom-1',
          taskType: 'read',
        },
      ],
    };

    const configureValidCreate = () => {
      LessonPlan.findById.mockResolvedValue({
        _id: body.lessonPlanId,
        activities: [],
        save: jest.fn().mockResolvedValue(undefined),
      });
      Subject.findById.mockResolvedValue({ _id: 'subject-1' });
      Atom.findById.mockResolvedValue({ _id: 'atom-1' });
      Activity.findById.mockReturnValue(makeQuery(makeActivity({ _id: 'activity-created' })));
    };

    it('validates dependencies, saves the activity, updates the lesson plan, and returns 201', async () => {
      configureValidCreate();
      const res = makeResponse();

      await controller.createActivity({ body }, res);

      expect(Activity).toHaveBeenCalledWith({
        lessonPlanId: body.lessonPlanId,
        title: body.title,
        description: body.description,
        atomTaskTemplates: body.atomTaskTemplates,
      });
      const lessonPlan = await LessonPlan.findById.mock.results[0].value;
      expect(lessonPlan.activities).toEqual(['activity-created']);
      expect(lessonPlan.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ _id: 'activity-created' }));
    });

    it('returns 404 when the lesson plan does not exist', async () => {
      LessonPlan.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.createActivity({ body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Lesson plan not found' });
      expect(Activity).not.toHaveBeenCalled();
    });

    it('returns 404 when a subject does not exist', async () => {
      LessonPlan.findById.mockResolvedValue({ activities: [], save: jest.fn() });
      Subject.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.createActivity({ body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject subject-1 not found' });
    });

    it('returns 404 when an atom does not exist', async () => {
      LessonPlan.findById.mockResolvedValue({ activities: [], save: jest.fn() });
      Subject.findById.mockResolvedValue({ _id: 'subject-1' });
      Atom.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.createActivity({ body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Atom atom-1 not found' });
    });

    it('returns 400 for an invalid task type', async () => {
      configureValidCreate();
      const res = makeResponse();

      await controller.createActivity(
        {
          body: {
            ...body,
            atomTaskTemplates: [{ ...body.atomTaskTemplates[0], taskType: 'watch' }],
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid task type. Must be one of: read, write, practice, quiz, project',
      });
      expect(Activity).not.toHaveBeenCalled();
    });

    it('returns 500 when creation fails unexpectedly', async () => {
      LessonPlan.findById.mockRejectedValue(new Error('creation failed'));
      const res = makeResponse();

      await controller.createActivity({ body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'creation failed' });
    });
  });

  describe('updateActivity', () => {
    const body = {
      title: 'Updated activity',
      description: 'Updated description',
      atomTaskTemplates: [
        {
          subjectId: 'subject-1',
          atomId: 'atom-1',
          taskType: 'practice',
        },
      ],
    };

    it('validates dependencies and returns the updated activity', async () => {
      const existingActivity = makeActivity();
      const updatedActivity = makeActivity({ title: body.title });
      Activity.findById.mockResolvedValue(existingActivity);
      Subject.findById.mockResolvedValue({ _id: 'subject-1' });
      Atom.findById.mockResolvedValue({ _id: 'atom-1' });
      Activity.findByIdAndUpdate.mockReturnValue(makeQuery(updatedActivity));
      const res = makeResponse();

      await controller.updateActivity({ params: { id: existingActivity._id }, body }, res);

      expect(Activity.findByIdAndUpdate).toHaveBeenCalledWith(existingActivity._id, body, {
        new: true,
        runValidators: true,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(updatedActivity);
    });

    it('returns 404 when the activity does not exist', async () => {
      Activity.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateActivity({ params: { id: 'missing-activity' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Activity not found' });
    });

    it('returns 404 when an update subject does not exist', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateActivity({ params: { id: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject subject-1 not found' });
    });

    it('returns 404 when an update atom does not exist', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue({ _id: 'subject-1' });
      Atom.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.updateActivity({ params: { id: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Atom atom-1 not found' });
    });

    it('returns 400 for an invalid update task type', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue({ _id: 'subject-1' });
      Atom.findById.mockResolvedValue({ _id: 'atom-1' });
      const res = makeResponse();

      await controller.updateActivity(
        {
          params: { id: 'activity-1' },
          body: {
            ...body,
            atomTaskTemplates: [{ ...body.atomTaskTemplates[0], taskType: 'watch' }],
          },
        },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(Activity.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 500 when updating fails unexpectedly', async () => {
      Activity.findById.mockRejectedValue(new Error('update failed'));
      const res = makeResponse();

      await controller.updateActivity({ params: { id: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'update failed' });
    });
  });

  describe('deleteActivity', () => {
    it('removes the activity from its lesson plan and deletes it', async () => {
      const activity = makeActivity({
        lessonPlanId: 'lesson-plan-1',
      });
      const activityId = { equals: jest.fn().mockReturnValue(false) };
      const lessonPlan = {
        activities: [activityId, { equals: jest.fn().mockReturnValue(true) }],
        save: jest.fn().mockResolvedValue(undefined),
      };
      Activity.findById.mockResolvedValue(activity);
      LessonPlan.findById.mockResolvedValue(lessonPlan);
      Activity.findByIdAndDelete.mockResolvedValue(activity);
      const res = makeResponse();

      await controller.deleteActivity({ params: { id: activity._id } }, res);

      expect(LessonPlan.findById).toHaveBeenCalledWith(activity.lessonPlanId);
      expect(lessonPlan.activities).toEqual([activityId]);
      expect(lessonPlan.save).toHaveBeenCalled();
      expect(Activity.findByIdAndDelete).toHaveBeenCalledWith(activity._id);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ message: 'Activity deleted successfully' });
    });

    it('returns 404 when the activity does not exist', async () => {
      Activity.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.deleteActivity({ params: { id: 'missing-activity' } }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Activity not found' });
      expect(Activity.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('deletes the activity even when its lesson plan is missing', async () => {
      const activity = makeActivity();
      Activity.findById.mockResolvedValue(activity);
      LessonPlan.findById.mockResolvedValue(null);
      Activity.findByIdAndDelete.mockResolvedValue(activity);
      const res = makeResponse();

      await controller.deleteActivity({ params: { id: activity._id } }, res);

      expect(Activity.findByIdAndDelete).toHaveBeenCalledWith(activity._id);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 500 when deletion fails unexpectedly', async () => {
      Activity.findById.mockRejectedValue(new Error('delete failed'));
      const res = makeResponse();

      await controller.deleteActivity({ params: { id: 'activity-1' } }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'delete failed' });
    });
  });

  describe('addAtomTaskTemplate', () => {
    const body = {
      subjectId: 'subject-1',
      atomId: 'atom-1',
      taskType: 'quiz',
      instructions: 'Complete the quiz.',
      resources: ['https://example.com/resource'],
    };

    const configureValidAdd = () => {
      const activity = makeActivity({ atomTaskTemplates: [] });
      Activity.findById.mockResolvedValue(activity);
      Subject.findById.mockResolvedValue({ _id: body.subjectId });
      Atom.findById.mockResolvedValue({ _id: body.atomId });
      Activity.findById
        .mockResolvedValueOnce(activity)
        .mockReturnValueOnce(makeQuery(makeActivity({ atomTaskTemplates: [body] })));
      return activity;
    };

    it('validates and appends a task template', async () => {
      const activity = configureValidAdd();
      const res = makeResponse();

      await controller.addAtomTaskTemplate({ params: { activityId: activity._id }, body }, res);

      expect(activity.atomTaskTemplates).toEqual([body]);
      expect(activity.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ atomTaskTemplates: [body] }));
    });

    it('returns 404 when the activity does not exist', async () => {
      Activity.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.addAtomTaskTemplate(
        { params: { activityId: 'missing-activity' }, body },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Activity not found' });
    });

    it('returns 404 when the subject does not exist', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.addAtomTaskTemplate({ params: { activityId: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Subject not found' });
    });

    it('returns 404 when the atom does not exist', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue({ _id: body.subjectId });
      Atom.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.addAtomTaskTemplate({ params: { activityId: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Atom not found' });
    });

    it('returns 400 for an invalid task type', async () => {
      Activity.findById.mockResolvedValue(makeActivity());
      Subject.findById.mockResolvedValue({ _id: body.subjectId });
      Atom.findById.mockResolvedValue({ _id: body.atomId });
      const res = makeResponse();

      await controller.addAtomTaskTemplate(
        { params: { activityId: 'activity-1' }, body: { ...body, taskType: 'watch' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'Invalid task type. Must be one of: read, write, practice, quiz, project',
      });
    });

    it('returns 500 when adding a template fails unexpectedly', async () => {
      Activity.findById.mockRejectedValue(new Error('template add failed'));
      const res = makeResponse();

      await controller.addAtomTaskTemplate({ params: { activityId: 'activity-1' }, body }, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'template add failed' });
    });
  });

  describe('removeAtomTaskTemplate', () => {
    it('removes the template at the requested index', async () => {
      const activity = makeActivity({ atomTaskTemplates: ['first', 'second'] });
      Activity.findById
        .mockResolvedValueOnce(activity)
        .mockReturnValueOnce(makeQuery(makeActivity({ atomTaskTemplates: ['second'] })));
      const res = makeResponse();

      await controller.removeAtomTaskTemplate(
        { params: { activityId: activity._id, templateIndex: '0' } },
        res,
      );

      expect(activity.atomTaskTemplates).toEqual(['second']);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ atomTaskTemplates: ['second'] }),
      );
    });

    it('returns 404 when the activity does not exist', async () => {
      Activity.findById.mockResolvedValue(null);
      const res = makeResponse();

      await controller.removeAtomTaskTemplate(
        { params: { activityId: 'missing-activity', templateIndex: '0' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Activity not found' });
    });

    it('returns 404 when the template index is outside the activity', async () => {
      Activity.findById.mockResolvedValue(makeActivity({ atomTaskTemplates: ['only-template'] }));
      const res = makeResponse();

      await controller.removeAtomTaskTemplate(
        { params: { activityId: 'activity-1', templateIndex: '2' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Template index not found' });
    });

    it('returns 500 when removing a template fails unexpectedly', async () => {
      Activity.findById.mockRejectedValue(new Error('template removal failed'));
      const res = makeResponse();

      await controller.removeAtomTaskTemplate(
        { params: { activityId: 'activity-1', templateIndex: '0' } },
        res,
      );

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: 'template removal failed' });
    });
  });
});
