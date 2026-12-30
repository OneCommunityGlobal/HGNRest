const express = require('express');
const { bmPurchaseAttachmentUpload } = require('../../middleware/bmPurchaseAttachmentUpload');

const routes = function (buildingMaterial) {
  const materialsRouter = express.Router();
  const controller = require('../../controllers/bmdashboard/bmMaterialsController')(
    buildingMaterial,
  );
  materialsRouter
    .route('/materials')
    .get(controller.bmMaterialsList)
    .post(bmPurchaseAttachmentUpload, controller.bmPurchaseMaterials);

  materialsRouter.route('/updateMaterialRecord').post(controller.bmPostMaterialUpdateRecord);

  materialsRouter.route('/updateMaterialRecordBulk').post(controller.bmPostMaterialUpdateBulk);

  materialsRouter.route('/updateMaterialStatus').post(controller.bmupdatePurchaseStatus);

  materialsRouter
    .route('/materials/cost-estimate/:matTypeId')
    .get(controller.bmGetMaterialCostEstimate);

  materialsRouter.route('/materials/stock-out-risk').get(controller.bmGetMaterialStockOutRisk);
  materialsRouter.route('/materials/cost-correlation').get(controller.bmGetMaterialCostCorrelation);

  materialsRouter.route('/materials/most-wasted').get(controller.bmGetMostWastedMaterials);
  materialsRouter.route('/materials/:projectId').get(controller.bmGetMaterialSummaryByProject);

  return materialsRouter;
};

module.exports = routes;
