/* eslint-disable prefer-destructuring */
/* eslint-disable no-await-in-loop */
/* eslint-disable no-continue */
/* eslint-disable object-shorthand */
/* eslint-disable no-restricted-syntax */
/* eslint-disable no-else-return */
const mongoose = require('mongoose');

const bmToolController = (BuildingTool, ToolType) => {
  // Condition chosen in Add Tool for this tool type, if it's a valid tool item condition.
  // A failed lookup never blocks the purchase; the item then keeps the model default.
  const getToolTypeCondition = async (toolId) => {
    try {
      const toolType = await ToolType.findById(toolId);
      const allowed = BuildingTool.schema?.path('condition')?.enumValues || [];
      // The Add Tool form sends lowercase values (new, used); save the model's spelling (New, Used)
      const saved =
        typeof toolType?.condition === 'string' ? toolType.condition.toLowerCase() : undefined;
      return allowed.find((value) => value.toLowerCase() === saved);
    } catch {
      return undefined;
    }
  };

  const fetchAllTools = (req, res) => {
    const populateFields = [
      {
        path: 'project',
        select: '_id name',
      },
      {
        path: 'itemType',
        select: '_id name description unit imageUrl category available using',
      },
      {
        path: 'countHistory',
        populate: { path: 'createdBy', select: '_id firstName lastName' },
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
      {
        path: 'logRecord',
        populate: [
          {
            path: 'createdBy',
            select: '_id firstName lastName',
          },
          {
            path: 'responsibleUser',
            select: '_id firstName lastName',
          },
        ],
      },
    ];

    BuildingTool.find()
      .populate(populateFields)
      .exec()
      .then((results) => {
        res.status(200).send(results);
      })
      .catch((error) => {
        const errorMessage = `Error occurred while fetching tools: ${error.message}`;
        console.error(errorMessage);
        res.status(500).send({ message: errorMessage });
      });
  };

  const fetchSingleTool = async (req, res) => {
    const { toolId } = req.params;
    try {
      BuildingTool.findById(toolId)
        .populate([
          {
            path: 'itemType',
            select: '_id name description unit imageUrl category',
          },
          {
            path: 'project',
            select: 'name',
          },
          {
            path: 'userResponsible',
            select: '_id firstName lastName',
          },
          {
            path: 'purchaseRecord',
            populate: {
              path: 'requestedBy',
              select: '_id firstName lastName',
            },
          },
          {
            path: 'updateRecord',
            populate: {
              path: 'createdBy',
              select: '_id firstName lastName',
            },
          },
          {
            path: 'logRecord',
            populate: [
              {
                path: 'createdBy',
                select: '_id firstName lastName',
              },
              {
                path: 'responsibleUser',
                select: '_id firstName lastName',
              },
            ],
          },
        ])
        .exec()
        .then((tool) => res.status(200).send(tool))
        .catch((error) => res.status(500).send(error));
    } catch (err) {
      res.json(err);
    }
  };

  const bmPurchaseTools = async function (req, res) {
    const {
      projectId,
      toolId,
      quantity,
      priority,
      estTime: estUsageTime,
      desc: usageDesc,
      makeModel: makeModelPref,
      requestor: { requestorId },
    } = req.body;
    try {
      const newPurchaseRecord = {
        // Record when the request was submitted (not the schema's default).
        date: new Date(),
        quantity,
        priority,
        estUsageTime,
        usageDesc,
        makeModelPref,
        requestedBy: requestorId,
      };
      const doc = await BuildingTool.findOne({ project: projectId, itemType: toolId });
      if (!doc) {
        const newDoc = {
          itemType: toolId,
          project: projectId,
          purchaseRecord: [newPurchaseRecord],
        };
        // Keep the condition chosen in Add Tool (it was saved on the tool type but not
        // copied, so every new tool item got the model default "Like New").
        const condition = await getToolTypeCondition(toolId);
        if (condition) newDoc.condition = condition;

        // eslint-disable-next-line no-await-in-loop
        BuildingTool.create(newDoc)
          .then(() => res.status(201).send())
          .catch((error) => res.status(500).send(error));
        return;
      }

      // eslint-disable-next-line no-await-in-loop
      BuildingTool.findOneAndUpdate(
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

  const bmUpdateToolPurchaseStatus = async function (req, res) {
    const { purchaseId, status, quantity } = req.body;

    if (!purchaseId || !mongoose.Types.ObjectId.isValid(purchaseId)) {
      return res.status(400).send('Invalid purchase ID format.');
    }

    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).send('A valid status (Approved/Rejected) is required.');
    }

    if (status === 'Approved' && (quantity === null || quantity === undefined || quantity <= 0)) {
      return res.status(400).send('A positive quantity is required when approving a purchase.');
    }

    const requestorRole = req.user?.role;
    if (!['Owner', 'Administrator'].includes(requestorRole)) {
      return res.status(403).send('You are not authorized to approve or reject purchases.');
    }

    try {
      const purchaseObjectId = new mongoose.Types.ObjectId(purchaseId);
      const tool = await BuildingTool.findOne({ 'purchaseRecord._id': purchaseObjectId });

      if (!tool) {
        return res.status(404).send('Purchase not found.');
      }

      const purchaseRecord = tool.purchaseRecord.find(
        (record) => record._id.toString() === purchaseId,
      );

      if (!purchaseRecord) {
        return res.status(404).send('Purchase record not found.');
      }

      if (purchaseRecord.status !== 'Pending') {
        return res
          .status(400)
          .send(
            `Purchase status can only be updated from 'Pending'. Current status is '${purchaseRecord.status}'.`,
          );
      }

      const setUpdates = { 'purchaseRecord.$.status': status };
      if (status === 'Approved') {
        setUpdates.purchaseStatus = 'Purchased';
      }

      const updatedTool = await BuildingTool.findOneAndUpdate(
        {
          purchaseRecord: {
            $elemMatch: {
              _id: purchaseObjectId,
              status: 'Pending',
            },
          },
        },
        { $set: setUpdates },
        { new: true },
      );

      if (!updatedTool) {
        return res
          .status(400)
          .send(
            "Purchase status can only be updated from 'Pending'. The record may have already been updated.",
          );
      }

      return res.status(200).send(`Purchase ${status.toLowerCase()} successfully`);
    } catch (error) {
      return res.status(500).send(error);
    }
  };

  const bmLogTools = async function (req, res) {
    const requestor = req.body.requestor.requestorId;
    const { typesArray, action, date } = req.body;
    const results = [];
    const errors = [];

    if (typesArray.length === 0 || typesArray === undefined) {
      errors.push({ message: 'Invalid request. No tools selected' });
      return res.status(500).send({ errors, results });
    }

    await Promise.all(
      typesArray.map(async (type) => {
        const { toolName } = type;
        const { toolCodes } = type;
        const codeMap = {};
        toolCodes.forEach((obj) => {
          codeMap[obj.value] = obj.label;
        });

        try {
          const toolTypeDoc = await ToolType.findOne({
            _id: mongoose.Types.ObjectId(type.toolType),
          });
          if (!toolTypeDoc) {
            errors.push({
              message: `Tool type ${toolName} with id ${type.toolType} was not found.`,
            });
            return;
          }
          const availableItems = toolTypeDoc.available;
          const usingItems = toolTypeDoc.using;

          await Promise.all(
            type.toolItems.map(async (toolItem) => {
              const buildingToolDoc = await BuildingTool.findOne({
                _id: mongoose.Types.ObjectId(toolItem),
              });
              if (!buildingToolDoc) {
                errors.push({ message: `${toolName} with id ${toolItem} was not found.` });
                return;
              }

              if (action === 'Check Out' && availableItems.length > 0) {
                const foundIndex = availableItems.indexOf(toolItem);
                if (foundIndex >= 0) {
                  availableItems.splice(foundIndex, 1);
                  usingItems.push(toolItem);
                } else {
                  errors.push({
                    message: `${toolName} with code ${codeMap[toolItem]} is not available for ${action}`,
                  });
                  return;
                }
              }

              if (action === 'Check In' && usingItems.length > 0) {
                const foundIndex = usingItems.indexOf(toolItem);
                if (foundIndex >= 0) {
                  usingItems.splice(foundIndex, 1);
                  availableItems.push(toolItem);
                } else {
                  errors.push({
                    message: `${toolName} ${codeMap[toolItem]} is not available for ${action}`,
                  });
                  return;
                }
              }

              const newRecord = {
                date,
                createdBy: requestor,
                responsibleUser: buildingToolDoc.userResponsible,
                type: action,
              };

              buildingToolDoc.logRecord.push(newRecord);
              buildingToolDoc.save();
              results.push({
                message: `${action} successful for ${toolName} ${codeMap[toolItem]}`,
              });
            }),
          );

          await toolTypeDoc.save();
        } catch (error) {
          errors.push({ message: `Error for tool type ${type}: ${error.message}` });
        }
      }),
    );

    if (errors.length > 0) {
      return res.status(404).send({ errors, results });
    }
    return res.status(200).send({ errors, results });
  };

  // --- UPDATED FIX FOR EDIT TOOL FEATURE ---
  const updateToolById = async (req, res) => {
    const { toolId } = req.params;
    const { name, status, condition } = req.body;
    const requestorId = req.body.requestor?.requestorId || '6868351899da83323cc7a695';

    try {
      // 1. Update the Tool Item (Condition + Log)
      const newUpdateEntry = {
        date: new Date(),
        createdBy: requestorId,
        condition,
      };

      const tool = await BuildingTool.findByIdAndUpdate(
        toolId,
        {
          $set: { condition },
          $push: { updateRecord: newUpdateEntry },
        },
        { new: true },
      );

      if (!tool) return res.status(404).send({ message: 'Tool not found.' });

      // 2. Update the Parent Tool Type in 'buildinginventorytypes'
      if (tool.itemType) {
        // Resolve the parent ID
        const typeId = tool.itemType._id ? tool.itemType._id : tool.itemType;
        const typeObjectId = mongoose.Types.ObjectId(typeId);
        const toolObjectId = mongoose.Types.ObjectId(toolId);

        // ACCESS RAW COLLECTION DIRECTLY to bypass Model naming mismatch
        // (Fixes the bug where updating ToolType updated 0 documents)
        // Get the collection name dynamically from the model if possible, or fallback
        const collectionName = ToolType.collection.name || 'buildingInventoryTypes';
        const collection = mongoose.connection.collection(collectionName);

        // A. Update Name if provided
        if (name) {
          await collection.updateOne({ _id: typeObjectId }, { $set: { name } });
        }

        // B. Atomic Swap: Remove from BOTH arrays
        await collection.updateOne(
          { _id: typeObjectId },
          { $pull: { using: toolObjectId, available: toolObjectId } },
        );

        // C. Add to the CORRECT array
        if (status === 'Using') {
          await collection.updateOne({ _id: typeObjectId }, { $addToSet: { using: toolObjectId } });
        } else if (status === 'Available') {
          await collection.updateOne(
            { _id: typeObjectId },
            { $addToSet: { available: toolObjectId } },
          );
        }
      }

      res.status(200).send({ message: 'Tool updated successfully', tool });
    } catch (error) {
      console.error('Backend Error:', error);
      res.status(500).send({ message: 'Internal Error', error: error.message });
    }
  };

  return {
    fetchAllTools,
    fetchSingleTool,
    bmPurchaseTools,
    bmUpdateToolPurchaseStatus,
    bmLogTools,
    updateToolById,
  };
};

module.exports = bmToolController;
