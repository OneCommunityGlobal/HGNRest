const express = require('express');
const upload = require('../middleware/multerMiddleware');

const routes = function () {
  const controller = require('../controllers/studentTaskController')();
  const studentTaskRouter = express.Router();

  studentTaskRouter.route('/student/tasks').get(controller.getStudentTasks);

  studentTaskRouter.route('/student/tasks/:taskId/uploads').get(controller.getTaskUploads);
  studentTaskRouter
    .route('/student/tasks/:taskId/uploads/:fileId')
    .get(controller.downloadLocalFile);
  studentTaskRouter.route('/student/tasks/:taskId').get(controller.getStudentTaskById);

  studentTaskRouter.route('/student/tasks/:taskId/log-hours').post(controller.logHours);

  studentTaskRouter
    .route('/student/tasks/:taskId/upload')
    .post(upload.single('file'), controller.uploadFile);

  return studentTaskRouter;
};

module.exports = routes;
