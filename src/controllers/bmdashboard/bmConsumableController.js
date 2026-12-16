const mongoose = require('mongoose');
const UpdateHistory = require('../../models/bmdashboard/updateHistory');

const AVAILABLE_DECIMALS = 4;

// Available is always Bought - Used - Wasted (can be negative if Used exceeds Bought)
const calculateAvailable = (stockBought, stockUsed, stockWasted) =>
  Number.parseFloat(
    ((stockBought || 0) - (stockUsed || 0) - (stockWasted || 0)).toFixed(AVAILABLE_DECIMALS),
  );

const bmConsumableController = function (BuildingConsumable) {
  const fetchBMConsumables = async (req, res) => {
    try {
      BuildingConsumable.find()
        .populate([
          {
            path: 'project',
            select: '_id name',
          },
          {
            path: 'itemType',
            select: '_id name unit',
          },
          {
            path: 'updateRecord',
            populate: {
              path: 'createdBy',
              select: '_id firstName lastName',
            },
          },
          {
            path: 'purchaseRecord',
            populate: {
              path: 'requestedBy',
              select: '_id firstName lastName',
            },
          },
        ])
        .exec()
        .then((result) => {
          // Calculate Available from the totals instead of trusting the stored value,
          // which could drift (e.g. approved purchases only increased stockBought)
          const consumables = result.map((doc) => {
            const consumable = typeof doc.toObject === 'function' ? doc.toObject() : doc;
            const { stockBought, stockUsed, stockWasted } = consumable;
            return {
              ...consumable,
              stockAvailable: calculateAvailable(stockBought, stockUsed, stockWasted),
            };
          });
          res.status(200).send(consumables);
        })
        .catch((error) => res.status(500).send(error));
    } catch (err) {
      res.json(err);
    }
  };

  const bmPurchaseConsumables = async function (req, res) {
    const {
      projectId,
      consumableId,
      quantity,
      priority,
      brand: brandPref,
      requestor: { requestorId },
    } = req.body;
    const newPurchaseRecord = {
      quantity,
      priority,
      brandPref,
      requestedBy: requestorId,
    };
    try {
      const doc = await BuildingConsumable.findOne({ project: projectId, itemType: consumableId });
      if (!doc) {
        const newDoc = {
          itemType: consumableId,
          project: projectId,
          purchaseRecord: [newPurchaseRecord],
        };
        BuildingConsumable.create(newDoc)
          .then(() => res.status(201).send())
          .catch((error) => res.status(500).send(error));
        return;
      }
      BuildingConsumable.findOneAndUpdate(
        { _id: mongoose.Types.ObjectId(doc._id) },
        { $push: { purchaseRecord: newPurchaseRecord } },
      )
        .exec()
        .then(() => res.status(201).send())
        .catch((error) => res.status(500).send(error));
    } catch (error) {
      res.status(500).send(error);
    }
  };

  const bmPostConsumableUpdateRecord = function (req, res) {
    const {
      quantityUsed,
      quantityWasted,
      qtyUsedLogUnit,
      qtyWastedLogUnit,
      reasonWastage,
      usedBy,
      stockAvailable,
      consumable,
    } = req.body;
    let unitsUsed = quantityUsed;
    let unitsWasted = quantityWasted;

    if (quantityUsed >= 0 && qtyUsedLogUnit === 'percent') {
      unitsUsed = (stockAvailable / 100) * quantityUsed;
    }
    if (quantityWasted >= 0 && qtyWastedLogUnit === 'percent') {
      unitsWasted = (stockAvailable / 100) * quantityWasted;
    }
    if (
      unitsUsed > stockAvailable ||
      unitsWasted > stockAvailable ||
      unitsUsed + unitsWasted > stockAvailable
    ) {
      return res.status(500).send({
        message:
          'Please check the used and wasted stock values. Either individual values or their sum exceeds the total stock available.',
      });
    }
    if (unitsUsed < 0 || unitsWasted < 0) {
      return res.status(500).send({
        message: 'Please check the used and wasted stock values. Negative numbers are invalid.',
      });
    }

    const newStockUsed = parseFloat((consumable.stockUsed + unitsUsed).toFixed(4));
    const newStockWasted = parseFloat((consumable.stockWasted + unitsWasted).toFixed(4));
    const newAvailable = calculateAvailable(consumable.stockBought, newStockUsed, newStockWasted);

    BuildingConsumable.updateOne(
      { _id: consumable._id },
      {
        $set: {
          stockUsed: newStockUsed,
          stockWasted: newStockWasted,
          stockAvailable: newAvailable,
        },
        $push: {
          updateRecord: {
            date: req.body.date,
            createdBy: req.body.requestor.requestorId,
            quantityUsed: unitsUsed,
            quantityWasted: unitsWasted,
            reasonWastage, // New field
            usedBy, // New field
          },
        },
      },
    )
      .then(async (results) => {
        // Log update history - 1 entry per update action
        try {
          const itemName = consumable.itemType?.name || 'Unknown Consumable';
          const projectName = consumable.project?.name || 'Unknown Project';
          const changes = {};

          if (consumable.stockUsed !== newStockUsed) {
            changes.stockUsed = { old: consumable.stockUsed, new: newStockUsed };
          }
          if (consumable.stockWasted !== newStockWasted) {
            changes.stockWasted = { old: consumable.stockWasted, new: newStockWasted };
          }
          if (stockAvailable !== newAvailable) {
            changes.stockAvailable = { old: stockAvailable, new: newAvailable };
          }

          if (Object.keys(changes).length > 0) {
            console.log(
              '=== CREATING UPDATE HISTORY ===',
              new Date().toISOString(),
              itemName,
              projectName,
            );
            await UpdateHistory.create({
              itemType: 'consumable',
              itemId: consumable._id,
              itemName,
              projectId: consumable.project?._id || consumable.project,
              projectName,
              changes,
              modifiedBy: req.body.requestor.requestorId,
              date: new Date(),
            });
            console.log('=== UPDATE HISTORY CREATED ===');
          }
        } catch (historyError) {
          console.log('Error logging update history:', historyError);
        }

        res.status(200).send(results);
      })
      .catch((error) => {
        res.status(500).send({ message: error });
      });
  };

  const bmUpdateConsumablePurchaseStatus = async function (req, res) {
    const { purchaseId, status, quantity } = req.body;

    if (!purchaseId || !status || !['Approved', 'Rejected'].includes(status)) {
      return res
        .status(400)
        .send('Invalid request. purchaseId and a valid status (Approved/Rejected) are required.');
    }

    if (status === 'Approved' && (quantity == null || quantity <= 0)) {
      return res.status(400).send('A positive quantity is required when approving a purchase.');
    }

    const requestorRole = req.body.requestor && req.body.requestor.role;
    if (requestorRole !== 'Owner' && requestorRole !== 'Administrator') {
      return res.status(403).send('You are not authorized to approve or reject purchases.');
    }

    try {
      const consumable = await BuildingConsumable.findOne({ 'purchaseRecord._id': purchaseId });

      if (!consumable) {
        return res.status(404).send('Purchase not found');
      }

      const purchaseRecord = consumable.purchaseRecord.find(
        (record) => record._id.toString() === purchaseId,
      );

      if (!purchaseRecord) {
        return res.status(404).send('Purchase record not found');
      }

      if (purchaseRecord.status !== 'Pending') {
        return res
          .status(400)
          .send(
            `Purchase status can only be updated from 'Pending'. Current status is '${purchaseRecord.status}'.`,
          );
      }

      const updateObject = {
        $set: { 'purchaseRecord.$.status': status },
      };
      if (status === 'Approved') {
        // An approved purchase adds to both Bought and Available, keeping
        // Available = Bought - Used - Wasted
        updateObject.$inc = { stockBought: quantity, stockAvailable: quantity };
      }

      const updatedConsumable = await BuildingConsumable.findOneAndUpdate(
        { 'purchaseRecord._id': purchaseId },
        updateObject,
        { new: true },
      );

      if (!updatedConsumable) {
        return res.status(500).send('Failed to apply purchase status update to consumable.');
      }

      res.status(200).send(`Purchase ${status.toLowerCase()} successfully`);
    } catch (error) {
      res.status(500).send(error);
    }
  };

  return {
    fetchBMConsumables,
    bmPurchaseConsumables,
    bmPostConsumableUpdateRecord,
    bmUpdateConsumablePurchaseStatus,
  };
};

module.exports = bmConsumableController;
