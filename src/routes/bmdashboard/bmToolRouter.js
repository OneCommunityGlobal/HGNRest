const express = require('express');

const routes = function (BuildingTool, ToolType) {
  const toolRouter = express.Router();
  const controller = require('../../controllers/bmdashboard/bmToolController')(
    BuildingTool,
    ToolType,
  );

  toolRouter.route('/tools').get(controller.fetchAllTools);

  toolRouter.route('/tools/:toolId').get(controller.fetchSingleTool).put(controller.updateToolById);

  toolRouter.route('/tools/purchase').post(controller.bmPurchaseTools);

  toolRouter.route('/updateToolStatus').post(controller.bmUpdateToolPurchaseStatus);

  toolRouter.route('/tools/log').post(controller.bmLogTools);

  toolRouter.put(
    '/tools/:toolId/count',
    require('../../controllers/bmdashboard/updateInventoryCount')(BuildingTool, 'toolId'),
  );

  return toolRouter;
};

module.exports = routes;
