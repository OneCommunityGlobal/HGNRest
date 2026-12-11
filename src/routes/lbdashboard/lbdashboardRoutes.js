const express = require('express');
const jwt = require('jsonwebtoken');
const moment = require('moment');
const config = require('../../config');

const routes = function () {
  const registerRouter = express.Router();
  const controller = require('../../controllers/lbdashboard/lbdashboardController');

  const requireAdmin = async (req, res, next) => {
    const token = req.headers.authorization;

    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const decoded = jwt.verify(token, config.JWT_SECRET);

      if (!decoded.expiryTimestamp || moment().isAfter(decoded.expiryTimestamp)) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }

      if (!['Owner', 'Administrator'].includes(decoded.role)) {
        return res.status(403).json({ error: 'Access denied' });
      }

      req.user = decoded;
      return next();
    } catch (error) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  };

  registerRouter.route('/register').post(controller.registerUser);
  registerRouter.route('/admin/users').get(requireAdmin, controller.getRegisteredUsers);

  return registerRouter;
};

module.exports = routes;
