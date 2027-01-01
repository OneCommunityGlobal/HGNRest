/* eslint-disable no-unused-vars */
const mongoose = require('mongoose');
const logger = require('../../startup/logger');
const {
  parseLessonListQuery,
  buildTagFrequencyPipeline,
  LessonListQueryError,
} = require('../../helpers/bmLessonListQuery');

const DEFAULT_TAG_LIMIT = 8;
const MAX_TAG_LIMIT = 50;

/** Clamps the requested tag limit to 1–50; a missing or non-numeric limit uses the default. */
const getTagLimit = (limit) => {
  const parsed = Number.parseInt(limit, 10);
  if (Number.isNaN(parsed)) return DEFAULT_TAG_LIMIT;
  return Math.max(1, Math.min(MAX_TAG_LIMIT, parsed));
};

/** Returns an error message for an unparseable startDate/endDate, or null when both are valid. */
const getInvalidDateError = (startDate, endDate) => {
  if (startDate && Number.isNaN(Date.parse(startDate))) return 'Invalid startDate';
  if (endDate && Number.isNaN(Date.parse(endDate))) return 'Invalid endDate';
  return null;
};

/** Builds a MongoDB filter fragment for projectId. Returns {} for 'ALL' or absent value. */
const buildProjectIdFilter = (projectId) => {
  if (!projectId || projectId === 'ALL') return {};
  return { relatedProject: new mongoose.Types.ObjectId(projectId) };
};

/** Returns month-over-month change as a signed percentage string (e.g. '+50.0%', '-25.0%'). */
const calculateChangePercentage = (thisMonth, lastMonth) => {
  if (lastMonth === 0 && thisMonth > 0) return '+100%';
  if (lastMonth > 0) {
    const change = ((thisMonth - lastMonth) / lastMonth) * 100;
    return `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`;
  }
  return '0%';
};

// Named constants for end-of-day time components used in month boundary Date construction
const END_HOUR = 23;
const END_MINUTE = 59;
const END_SECOND = 59;
const TAG_STORAGE_PROJECT_ID = new mongoose.Types.ObjectId('000000000000000000000000');

// eslint-disable-next-line max-lines-per-function
const bmNewLessonController = function (BuildingNewLesson) {
  const buildingProject = require('../../models/bmdashboard/buildingProject');
  const Like = require('../../models/bmdashboard/buldingLessonLike');
  const bmGetLessonList = async (req, res) => {
    try {
      const options = parseLessonListQuery(req.query);
      const { filter, sort, sortFields, pagination } = options;
      let query;
      if (sort === 'tagFrequency') {
        query = BuildingNewLesson.aggregate(
          buildTagFrequencyPipeline(options, BuildingNewLesson.collection.name),
        )
          .collation({ locale: 'simple' })
          .allowDiskUse(true);
      } else {
        query = BuildingNewLesson.find(filter, null, { collation: { locale: 'simple' } });
        if (sortFields) query = query.sort(sortFields);
        if (pagination) query = query.skip(pagination.offset).limit(pagination.limit);
      }
      const [results, total] = await Promise.all([
        query,
        pagination
          ? BuildingNewLesson.countDocuments(filter).collation({ locale: 'simple' })
          : Promise.resolve(null),
      ]);
      // Aggregations bypass Mongoose document casting/defaults (notably embedded file buffers).
      // Hydrate locally to preserve the same serialization/reference shapes as find(), without queries.
      const lessons =
        sort === 'tagFrequency'
          ? results.map((lesson) => BuildingNewLesson.hydrate(lesson))
          : results;
      // Like IDs in lesson.likes identify records, not users. Query only this response's lessons.
      const requestorId = req.user && req.user.requestorId;
      const likes =
        requestorId && lessons.length
          ? await Like.find({
              user: requestorId,
              lesson: { $in: lessons.map((lesson) => lesson._id) },
            })
              .select('lesson -_id')
              .lean()
          : [];
      const likedLessonIds = new Set(likes.map((like) => String(like.lesson)));
      const data = lessons.map((lesson) => ({
        ...(typeof lesson.toJSON === 'function' ? lesson.toJSON() : lesson),
        isLiked: likedLessonIds.has(String(lesson._id)),
      }));
      if (!pagination) return res.status(200).send(data);
      const { page, limit } = pagination;
      const totalPages = Math.ceil(total / limit);
      return res.status(200).send({
        data,
        pagination: { page, limit, total, totalPages, hasNextPage: page < totalPages },
      });
    } catch (error) {
      if (error instanceof LessonListQueryError)
        return res.status(400).send({ error: error.message });
      logger.logException(error, 'bmGetLessonList');
      return res.status(500).send({ error: 'Failed to fetch lessons.' });
    }
  };
  const bmPostLessonList = async (req, res) => {
    try {
      const { title, content, tags, author, relatedProject, allowedRoles, files } = req.body;
      const newLesson = await BuildingNewLesson.create({
        title,
        content,
        tags,
        author,
        relatedProject,
        allowedRoles,
        files,
      });
      return res.status(201).send(newLesson);
    } catch (error) {
      if (error?.name === 'ValidationError') {
        const message = Object.values(error.errors || {})
          .map((fieldError) => fieldError.message)
          .join(' ');
        return res.status(400).json({ error: message || 'Invalid lesson data' });
      }
      logger.logException(error, 'bmPostLessonList');
      return res.status(500).json({ error: 'Internal Server Error' });
    }
  };
  const bmGetSingleLesson = async (req, res) => {
    const { lessonId } = req.params;
    try {
      const lesson = await BuildingNewLesson.findById(lessonId);

      if (!lesson) {
        return res.status(404).json({ error: 'Lesson not found' });
      }

      res.json(lesson);
    } catch (error) {
      logger.logException(error, 'bmGetSingleLesson', { lessonId });
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
  const bmEditSingleLesson = async (req, res) => {
    // eslint-disable-next-line no-unused-vars
    const { requestorId } = req.body.requestor;
    // eslint-disable-next-line no-unused-vars
    const requestorRole = req.body.requestor.role;
    const { lessonId } = req.params;
    const updateData = req.body;
    // eslint-disable-next-line no-unused-vars
    const lesson = await BuildingNewLesson.findById(lessonId);
    // Extract only allowed fields (content, tag, relatedProject and title)
    const allowedFields = ['content', 'tags', 'relatedProject', 'title', 'allowedRoles', 'files'];
    const filteredUpdateData = Object.keys(updateData)
      .filter((key) => allowedFields.includes(key))
      .reduce((obj, key) => {
        obj[key] = updateData[key];
        return obj;
      }, {});
    // uncomment below for auth

    // conditional that checks if user is lesson author or admin or exits
    // if(requestorId != lesson.author && requestorRole != "Administrator"){
    //   res.status(403).send({ message: 'You are not authorized to edit this record.' });
    //   return;
    // }
    try {
      const updatedLesson = await BuildingNewLesson.findByIdAndUpdate(
        lessonId,
        filteredUpdateData,
        { new: true },
      );
      if (!updatedLesson) {
        return res.status(404).json({ error: 'Lesson not found' });
      }

      res.json(updatedLesson);
    } catch (error) {
      logger.logException(error, 'bmEditSingleLesson', { lessonId });
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
  const bmDeleteSingleLesson = async (req, res) => {
    // eslint-disable-next-line no-unused-vars
    const { requestorId } = req.body.requestor;
    // eslint-disable-next-line no-unused-vars
    const requestorRole = req.body.requestor.role;
    const { lessonId } = req.params;
    const lesson = await BuildingNewLesson.findById(lessonId);
    const projectId = lesson.relatedProject;
    const project = await buildingProject.findById(projectId);
    // eslint-disable-next-line no-unused-vars
    const bmId = project.buildingManager;
    // uncomment below for auth
    // logic for auth. If the user who is trying to delete is not the buildingManager or is not an Admin then return

    // if (bmId !== requestorId && requestorRole != "Administrator") {
    //   res.status(403).send({ message: 'You are not authorized to edit this record.' });
    //   return;
    // }

    try {
      const deletedLesson = await BuildingNewLesson.findByIdAndDelete(lessonId);

      if (!deletedLesson) {
        return res.status(404).json({ error: 'Lesson not found' });
      }

      res.json({ message: 'Lesson deleted successfully', deletedLesson });
    } catch (error) {
      logger.logException(error, 'bmDeleteSingleLesson', { lessonId });
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };

  const addNewTag = async (req, res) => {
    try {
      const { tag } = req.body;

      if (!tag || typeof tag !== 'string') {
        return res.status(400).json({ error: 'Invalid tag format' });
      }

      // Check if tag already exists
      const existingLesson = await BuildingNewLesson.findOne({ tags: tag });

      if (!existingLesson) {
        await BuildingNewLesson.create({
          title: 'Tag Storage',
          content: 'Tag Storage Entry',
          tags: [tag],
          author: '000000000000000000000000',
          relatedProject: '000000000000000000000000',
          allowedRoles: 'All',
        });
      }
      const tags = await BuildingNewLesson.getAllTags();
      return res.status(201).json(tags);
    } catch (error) {
      logger.logException(error, 'addNewTag', { tag: req.body.tag });
      return res.status(500).json({
        error: 'Error adding new tag',
        details: error.message,
      });
    }
  };

  const deleteTag = async (req, res) => {
    try {
      const tagToDelete = req.params.tag;

      if (!tagToDelete) {
        return res.status(400).json({ error: 'Tag parameter is required' });
      }

      // Update all lessons that contain the tag using updateMany
      await BuildingNewLesson.updateMany({ tags: tagToDelete }, { $pull: { tags: tagToDelete } });

      // Delete any empty tag storage documents
      await BuildingNewLesson.deleteMany({
        title: 'Tag Storage',
        tags: { $size: 0 },
      });

      const remainingTags = await BuildingNewLesson.getAllTags();
      return res.status(200).json(remainingTags);
    } catch (error) {
      logger.logException(error, 'deleteTag', { tag: req.params.tag });
      return res.status(500).json({
        error: 'Error deleting tag',
        details: error.message,
      });
    }
  };

  const likeLesson = async (req, res) => {
    const { lessonId } = req.params;
    const { userId } = req.body;

    try {
      const existingLike = await Like.findOne({ user: userId, lesson: lessonId });

      if (existingLike) {
        // User has already liked the lesson, handle unlike
        await Like.findByIdAndDelete(existingLike._id);
        await BuildingNewLesson.findByIdAndUpdate(lessonId, { $pull: { likes: existingLike._id } });

        // Decrement total likes count
        await BuildingNewLesson.findByIdAndUpdate(lessonId, { $inc: { totalLikes: -1 } });

        return res.status(200).json({ status: 'success', message: 'Lesson unliked successfully' });
      }

      // User has not liked the lesson, handle like
      const newLike = new Like({ user: userId, lesson: lessonId });
      await newLike.save();

      await BuildingNewLesson.findByIdAndUpdate(lessonId, { $push: { likes: newLike._id } });

      // Increment total likes count
      await BuildingNewLesson.findByIdAndUpdate(lessonId, { $inc: { totalLikes: 1 } });

      return res.status(200).json({ status: 'success', message: 'Lesson liked successfully' });
    } catch (error) {
      logger.logException(error, 'likeLesson', { lessonId, userId });
      return res.status(500).json({ status: 'error', message: 'Error liking/unliking lesson' });
    }
  };
  const getLessonTags = async (req, res) => {
    try {
      const lessons = await BuildingNewLesson.find({}, 'tags');
      const allTags = lessons.reduce((acc, lesson) => [...acc, ...lesson.tags], []);
      const uniqueTags = [...new Set(allTags)].sort();
      res.status(200).json(uniqueTags);
    } catch (error) {
      res.status(500).json({ error: 'Error fetching tags' });
    }
  };

  // Most frequent lesson tags for one BM project (used by the Most Frequent Keywords chart)
  const getFrequentLessonTags = async (req, res) => {
    const { projectId, startDate, endDate, limit } = req.query;
    if (!projectId || !mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).json({ error: 'A valid projectId is required' });
    }
    const dateError = getInvalidDateError(startDate, endDate);
    if (dateError) {
      return res.status(400).json({ error: dateError });
    }
    const limitNumber = getTagLimit(limit);
    const match = { relatedProject: new mongoose.Types.ObjectId(projectId) };
    if (startDate || endDate) {
      match.date = {};
      if (startDate) match.date.$gte = new Date(startDate);
      if (endDate) match.date.$lte = new Date(endDate);
    }
    try {
      const tags = await BuildingNewLesson.aggregate([
        { $match: match },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', count: { $sum: 1 }, date: { $max: '$date' } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: limitNumber },
        { $project: { _id: 0, tag: '$_id', count: 1, date: 1 } },
      ]);
      return res.status(200).json({ data: tags });
    } catch (error) {
      logger.logException(error);
      return res.status(500).json({ error: 'Error fetching frequent lesson tags' });
    }
  };

  // Global tag occurrences only: no lesson documents/files leave MongoDB.
  const getLessonTagCounts = async (req, res) => {
    try {
      const counts = await BuildingNewLesson.aggregate([
        { $project: { tags: 1, _id: 0 } },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', count: { $sum: 1 } } },
        { $project: { _id: 0, tag: '$_id', count: 1 } },
        { $sort: { count: -1, tag: 1 } },
      ])
        .collation({ locale: 'simple' })
        .allowDiskUse(true);
      return res.status(200).json(counts);
    } catch (error) {
      logger.logException(error, 'getLessonTagCounts');
      return res.status(500).json({ error: 'Failed to fetch lesson tag counts.' });
    }
  };
  const getLessonsLearnt = async (req, res) => {
    try {
      const { projectId, startDate, endDate } = req.query;

      if (projectId && projectId !== 'ALL' && !mongoose.Types.ObjectId.isValid(projectId)) {
        return res.status(400).json({ error: 'Invalid projectId' });
      }
      if (startDate && Number.isNaN(Date.parse(startDate))) {
        return res.status(400).json({ error: 'Invalid startDate' });
      }
      if (endDate && Number.isNaN(Date.parse(endDate))) {
        return res.status(400).json({ error: 'Invalid endDate' });
      }

      const projectFilter =
        projectId && projectId !== 'ALL'
          ? buildProjectIdFilter(projectId)
          : { relatedProject: { $ne: TAG_STORAGE_PROJECT_ID } };

      const filter = { ...projectFilter };
      if (startDate || endDate) {
        filter.date = {};
        if (startDate) filter.date.$gte = new Date(startDate);
        if (endDate) filter.date.$lte = new Date(endDate);
      }

      const lessonsInRange = await BuildingNewLesson.aggregate([
        { $match: filter },
        { $group: { _id: '$relatedProject', lessonsCount: { $sum: 1 } } },
        {
          $lookup: {
            from: 'buildingProjects',
            localField: '_id',
            foreignField: '_id',
            as: 'projectInfo',
          },
        },
        {
          $project: {
            _id: 0,
            project: { $arrayElemAt: ['$projectInfo.name', 0] },
            projectId: '$_id',
            lessonsCount: 1,
          },
        },
      ]);

      const now = endDate ? new Date(endDate) : new Date();
      const year = now.getFullYear();
      const month = now.getMonth();

      const thisMonthLessons = await BuildingNewLesson.aggregate([
        {
          $match: {
            ...projectFilter,
            date: {
              $gte: new Date(year, month, 1),
              $lte: new Date(year, month + 1, 0, END_HOUR, END_MINUTE, END_SECOND),
            },
          },
        },
        { $group: { _id: '$relatedProject', thisMonthCount: { $sum: 1 } } },
      ]);

      const lastMonthLessons = await BuildingNewLesson.aggregate([
        {
          $match: {
            ...projectFilter,
            date: {
              $gte: new Date(year, month - 1, 1),
              $lte: new Date(year, month, 0, END_HOUR, END_MINUTE, END_SECOND),
            },
          },
        },
        { $group: { _id: '$relatedProject', lastMonthCount: { $sum: 1 } } },
      ]);

      const thisMonthMap = Object.fromEntries(
        thisMonthLessons.map((e) => [e._id.toString(), e.thisMonthCount]),
      );
      const lastMonthMap = Object.fromEntries(
        lastMonthLessons.map((e) => [e._id.toString(), e.lastMonthCount]),
      );

      const result = lessonsInRange.map((entry) => {
        const id = entry.projectId.toString();
        return {
          project: entry.project || `Missing Project (${id})`,
          projectId: entry.projectId,
          lessonsCount: entry.lessonsCount,
          changePercentage: calculateChangePercentage(thisMonthMap[id] || 0, lastMonthMap[id] || 0),
        };
      });

      res.status(200).json({ data: result });
    } catch (err) {
      logger.logException(err, 'getLessonsLearnt', { query: req.query });
      res.status(500).json({ error: 'Internal Server Error' });
    }
  };
  return {
    bmPostLessonList,
    bmGetLessonList,
    bmGetSingleLesson,
    bmDeleteSingleLesson,
    bmEditSingleLesson,
    likeLesson,
    getLessonTags,
    getFrequentLessonTags,
    getLessonTagCounts,
    addNewTag,
    deleteTag,
    getLessonsLearnt,
  };
};

module.exports = bmNewLessonController;
