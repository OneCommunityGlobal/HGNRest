const express = require('express');
const { requireListingAndBiddingAdvancedAccess } = require('../../middleware/requirePermission');
const villagesController = require('../../controllers/lbdashboard/villages');

const villageRouter = express.Router();

const controller = villagesController();

// Get all villages
villageRouter.get('/', controller.getAllVillages);

// Get village by region ID
villageRouter.get('/region/:regionId', controller.getVillageByRegion);

// Create a new village
villageRouter.post(
  '/',
  requireListingAndBiddingAdvancedAccess,
  controller.validateVillage,
  controller.createVillage,
);

// Get a single village by ID
villageRouter.get('/:id', controller.getVillageById);

// Update a village
villageRouter.put(
  '/:id',
  requireListingAndBiddingAdvancedAccess,
  controller.validateVillage,
  controller.updateVillage,
);

// Delete a village
villageRouter.delete('/:id', requireListingAndBiddingAdvancedAccess, controller.deleteVillage);

module.exports = villageRouter;
