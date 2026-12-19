const express = require('express');
const { requireReportAccess } = require('../services/educationPortal/reportScopeService');

const routes = function () {
  const controller = require('../controllers/studentReportController')();
  const studentReportRouter = express.Router();

  studentReportRouter
    .route('/student/:studentId')
    .get(requireReportAccess, controller.getStudentReport);
  studentReportRouter
    .route('/student/:studentId/export')
    .get(requireReportAccess, controller.getStudentReportExport);

  return studentReportRouter;
};

module.exports = routes;
