const mongoose = require('mongoose');
const {
  uploadFileToAzureBlobStorage,
  deleteBlobFromAzureBlobStorage,
} = require('../../utilities/AzureBlobImages');
const { logException } = require('../../startup/logger');
const {
  ALLOWED_IMAGE_MIME_TYPES,
  INVALID_IMAGE_ERROR,
  IMAGE_NOT_SAVED_ERROR,
} = require('../../middleware/bmEquipmentStatusUpload');

const AZURE_NOT_CONFIGURED_ERROR = 'Image storage is not configured on this server.';

function auditEquipmentChanges(previous, fields, actor) {
  const timestamp = new Date();
  return Object.entries(fields)
    .map(([field, newValue]) => ({
      timestamp,
      actor,
      field,
      oldValue: previous[field] == null ? null : String(previous[field]),
      newValue,
    }))
    .filter(({ oldValue, newValue }) => oldValue !== newValue);
}

/**
 * Validates the uploaded file's MIME type and uploads it to Azure Blob Storage.
 * Returns { imageUrl } on success, or { error, status } on validation/upload failure.
 *
 * Returns 503 if Azure env vars are not set, so a missing configuration is clearly
 * distinguishable from a runtime upload failure (500).
 */
const validateAndUploadImage = async (file, equipmentId) => {
  if (!ALLOWED_IMAGE_MIME_TYPES.includes(file.mimetype)) {
    return { error: INVALID_IMAGE_ERROR, status: 400 };
  }
  if (!process.env.AZURE_STORAGE_CONNECTION_STRING || !process.env.AZURE_STORAGE_CONTAINER_NAME) {
    logException(new Error('Azure Blob Storage env vars are not set'), 'validateAndUploadImage');
    return { error: AZURE_NOT_CONFIGURED_ERROR, status: 503 };
  }
  // Map extension from validated MIME type rather than trusting the
  // client-supplied filename, to avoid extension spoofing.
  const MIME_TO_EXTENSION = { 'image/png': 'png', 'image/jpeg': 'jpg' };
  const ext = MIME_TO_EXTENSION[file.mimetype] || 'png';
  const safeName = file.originalname
    ? file.originalname.replaceAll(/[^a-zA-Z0-9]/g, '_').toLowerCase()
    : 'image';
  const blobName = `equipment/${equipmentId}/status/${Date.now()}_${safeName}.${ext}`;
  try {
    const imageUrl = await uploadFileToAzureBlobStorage(file, blobName);
    return { imageUrl, blobName };
  } catch (err) {
    logException(err, 'validateAndUploadImage');
    return { error: IMAGE_NOT_SAVED_ERROR, status: 500 };
  }
};

/**
 * Builds the updateRecord subdocument for a status update.
 * Defaults all optional string fields to '' so they are always present in the schema.
 * If imageUrl is provided it is included; otherwise it is omitted entirely so the field
 * does not appear in this subdocument entry.
 */
const buildUpdateRecord = (fields, imageUrl) => ({
  date: new Date(),
  createdBy: new mongoose.Types.ObjectId(fields.createdBy),
  condition: fields.condition,
  lastUsedBy: fields.lastUsedBy || '',
  lastUsedFor: fields.lastUsedFor || '',
  replacementRequired: fields.replacementRequired || '',
  description: fields.description || '',
  notes: fields.notes || '',
  ...(imageUrl && { imageUrl }),
});

// eslint-disable-next-line max-lines-per-function
const bmEquipmentController = (BuildingEquipment) => {
  const equipmentPopulateConfig = [
    { path: 'itemType', select: '_id name description unit imageUrl category' },
    { path: 'project', select: 'name' },
    { path: 'userResponsible', select: '_id firstName lastName' },
    {
      path: 'purchaseRecord',
      populate: { path: 'requestedBy', select: '_id firstName lastName' },
    },
    {
      path: 'updateRecord',
      populate: { path: 'createdBy', select: '_id firstName lastName' },
    },
    {
      path: 'logRecord',
      populate: [
        { path: 'createdBy', select: '_id firstName lastName' },
        { path: 'responsibleUser', select: '_id firstName lastName' },
      ],
    },
  ];
  const withAuditHistory = (query) =>
    query
      .select('+auditHistory')
      .populate([
        ...equipmentPopulateConfig,
        { path: 'auditHistory.actor', select: '_id firstName lastName' },
      ]);

  const fetchSingleEquipment = async (req, res) => {
    const { equipmentId } = req.params;
    try {
      const query = BuildingEquipment.findById(equipmentId);
      const detail = req.user?.access?.canAccessBMPortal
        ? withAuditHistory(query)
        : query.populate(equipmentPopulateConfig);
      detail
        .exec()
        .then((equipment) => res.status(200).send(equipment))
        .catch((error) => res.status(500).send(error));
    } catch (err) {
      res.json(err);
    }
  };

  const fetchBMEquipments = async (req, res) => {
    try {
      const { project: projectId } = req.query;

      const mongoFilter = projectId ? { project: projectId } : {};
      BuildingEquipment.find(mongoFilter)
        .populate([
          {
            path: 'project',
            select: '_id name',
          },
          {
            path: 'itemType',
            select: '_id name',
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
          res.status(200).send(result);
        })
        .catch((error) => res.status(500).send(error));
    } catch (err) {
      res.json(err);
    }
  };

  const bmPurchaseEquipments = async function (req, res) {
    const {
      projectId,
      equipmentId,
      quantity,
      priority,
      estTime: estUsageTime,
      desc: usageDesc,
      makeModel: makeModelPref,
      requestor: { requestorId },
    } = req.body;
    try {
      const newPurchaseRecord = {
        quantity,
        priority,
        estUsageTime,
        usageDesc,
        makeModelPref,
        requestedBy: requestorId,
      };
      const doc = await BuildingEquipment.findOne({ project: projectId, itemType: equipmentId });
      if (!doc) {
        const newDoc = {
          itemType: equipmentId,
          project: projectId,
          purchaseRecord: [newPurchaseRecord],
        };

        BuildingEquipment.create(newDoc)
          .then(() => res.status(201).send())
          .catch((error) => res.status(500).send(error));
        return;
      }

      BuildingEquipment.findOneAndUpdate(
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

  const validateEnumField = (value, allowedValues, fieldName) => {
    if (value && !allowedValues.includes(value)) {
      return `Invalid ${fieldName}. Allowed values: ${allowedValues.join(', ')}`;
    }
    return null;
  };

  const updateEquipmentById = async (req, res) => {
    const { equipmentId } = req.params;
    const { projectId, purchaseStatus, currentUsage, condition } = req.body;

    if (!mongoose.Types.ObjectId.isValid(equipmentId)) {
      return res.status(400).send({ message: 'Invalid equipment ID.' });
    }

    if (projectId && !mongoose.Types.ObjectId.isValid(projectId)) {
      return res.status(400).send({ message: 'Invalid project ID.' });
    }

    const enumChecks = [
      [purchaseStatus, ['Rental', 'Purchase', 'Needed', 'Purchased', 'Rented'], 'purchaseStatus'],
      [currentUsage, ['Operational', 'Under Maintenance', 'Out of Service'], 'currentUsage'],
      [
        condition,
        [
          'Like New',
          'Good',
          'Worn',
          'Lost',
          'Needs Repair',
          'Needs Replacing',
          'New',
          'Used',
          'Refurbished',
        ],
        'condition',
      ],
    ];
    const validationError = enumChecks.reduce(
      (err, [value, allowed, name]) => err || validateEnumField(value, allowed, name),
      null,
    );
    if (validationError) {
      return res.status(400).send({ message: validationError });
    }

    try {
      const updateFields = {};
      const fieldMap = {
        projectId: 'project',
        equipmentClass: 'equipmentClass',
        purchaseStatus: 'purchaseStatus',
        currentUsage: 'currentUsage',
        condition: 'condition',
      };
      Object.entries(fieldMap).forEach(([bodyKey, schemaKey]) => {
        const val = req.body[bodyKey];
        if (val !== undefined && val !== null) {
          updateFields[schemaKey] = val;
        }
      });

      if (Object.keys(updateFields).length === 0) {
        return res.status(400).send({ message: 'No valid fields provided to update.' });
      }
      if (Object.values(updateFields).some((value) => typeof value !== 'string')) {
        return res.status(400).send({ message: 'Equipment fields must be text values.' });
      }

      const { original } = req.body;
      const submittedFields = Object.entries(fieldMap).filter(([, key]) =>
        Object.hasOwn(updateFields, key),
      );
      if (
        original !== undefined &&
        (!original ||
          typeof original !== 'object' ||
          Array.isArray(original) ||
          submittedFields.some(
            ([key]) =>
              !Object.hasOwn(original, key) ||
              (original[key] !== null && typeof original[key] !== 'string'),
          ))
      ) {
        return res.status(400).send({ message: 'Original equipment values are invalid.' });
      }

      const previous = await BuildingEquipment.findById(equipmentId)
        .select(Object.keys(updateFields).join(' '))
        .lean();
      if (!previous) {
        return res.status(404).send({ message: 'Equipment not found.' });
      }
      if (
        original &&
        submittedFields.some(([bodyKey, schemaKey]) => {
          const stored = previous[schemaKey];
          return original[bodyKey] !== (stored == null ? null : String(stored));
        })
      ) {
        return res
          .status(409)
          .send({ message: 'Equipment changed. Reload it before saving again.' });
      }

      const audit = auditEquipmentChanges(previous, updateFields, req.user.requestorId);
      if (audit.length) {
        // Match the values used to build the audit rows so concurrent edits cannot make them stale.
        const filter = { _id: equipmentId };
        Object.keys(updateFields).forEach((field) => {
          filter[field] = previous[field] ?? null;
        });
        const result = await BuildingEquipment.updateOne(filter, {
          $set: updateFields,
          $push: { auditHistory: { $each: audit } },
        });
        if (!result.n) {
          return res
            .status(409)
            .send({ message: 'Equipment changed. Reload it before saving again.' });
        }
      }

      const updatedEquipment = await withAuditHistory(
        BuildingEquipment.findById(equipmentId),
      ).exec();

      if (!updatedEquipment) {
        return res.status(404).send({ message: 'Equipment not found.' });
      }

      return res.status(200).send(updatedEquipment);
    } catch (error) {
      return res.status(500).send({ message: error.message || 'Internal server error.' });
    }
  };

  const updateLogRecords = async (req, res) => {
    const { project: projectId } = req.query;
    const updates = req.body;

    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).send({ error: 'Request body must be a non-empty array.' });
    }

    const invalid = updates.some((item) => {
      if (!item.equipmentId || !mongoose.Types.ObjectId.isValid(item.equipmentId)) {
        res.status(400).send({ error: 'Invalid or missing equipmentId.' });
        return true;
      }
      const { createdBy, type } = item.logEntry || {};
      if (!createdBy || !type) {
        res.status(400).send({
          error: 'Each logEntry must include "createdBy" and "type".',
        });
        return true;
      }
      return false;
    });

    if (invalid) return;

    try {
      await Promise.all(
        updates.map(({ equipmentId, logEntry }) => {
          const logDocument = {
            date: logEntry.date || Date.now(),
            createdBy: logEntry.createdBy,
            responsibleUser: logEntry.responsibleUser || null,
            type: logEntry.type,
            quantity: logEntry.quantity || 1,
          };

          return BuildingEquipment.findByIdAndUpdate(
            equipmentId,
            { $push: { logRecord: logDocument } },
            { new: false },
          ).exec();
        }),
      );

      const queryFilter = projectId ? { project: projectId } : {};

      const equipmentList = await BuildingEquipment.find(queryFilter)
        .populate([
          { path: 'project', select: '_id name' },
          { path: 'itemType', select: '_id name' },
          {
            path: 'logRecord',
            populate: [
              { path: 'createdBy', select: '_id firstName lastName' },
              { path: 'responsibleUser', select: '_id firstName lastName' },
            ],
          },
          {
            path: 'purchaseRecord',
            populate: {
              path: 'requestedBy',
              select: '_id firstName lastName',
            },
          },
        ])
        .exec();

      return res.status(200).send(equipmentList);
    } catch (error) {
      logException(error, 'updateMultipleLogRecords');
      return res.status(500).send(error);
    }
  };

  /**
   * PUT /equipment/:equipmentId/status
   *
   * Appends a new entry to updateRecord[].
   * If a file is included (multipart/form-data), it is uploaded to Azure and its URL is stored
   * in both the new updateRecord entry AND the root imageUrl field (which always reflects the
   * most recently uploaded equipment photo).
   * JSON-only requests (no file) leave root imageUrl unchanged — it continues to show the last
   * photo ever uploaded for this equipment.
   */
  const updateEquipmentStatus = async (req, res) => {
    const { equipmentId } = req.params;
    const { condition, createdBy } = req.body;

    try {
      if (!mongoose.Types.ObjectId.isValid(equipmentId)) {
        return res.status(400).send({ error: 'Invalid equipment ID.' });
      }

      if (!condition || !createdBy) {
        return res.status(400).send({
          error: 'Condition and createdBy are required fields.',
        });
      }

      if (!mongoose.Types.ObjectId.isValid(createdBy)) {
        logException(new Error('Invalid createdBy ID'), 'updateEquipmentStatus', { createdBy });
        return res.status(400).send({
          error: 'Invalid user ID format. Please log in again.',
          details: `Expected a valid MongoDB ObjectId, got: ${createdBy}`,
        });
      }

      let imageUrl;
      let uploadedBlobName;
      if (req.file) {
        const result = await validateAndUploadImage(req.file, equipmentId);
        if (result.error) {
          return res.status(result.status).send({ error: result.error });
        }
        imageUrl = result.imageUrl;
        uploadedBlobName = result.blobName;
      }

      const updateRecord = buildUpdateRecord(req.body, imageUrl);

      const dbUpdate = { $push: { updateRecord } };
      if (imageUrl) {
        dbUpdate.$set = { imageUrl };
      }

      let updatedEquipment;
      try {
        updatedEquipment = await BuildingEquipment.findByIdAndUpdate(equipmentId, dbUpdate, {
          new: true,
        }).populate([
          {
            path: 'itemType',
            select: '_id name description unit imageUrl category',
          },
          {
            path: 'project',
            select: 'name',
          },
          {
            path: 'updateRecord.createdBy',
            select: '_id firstName lastName',
          },
        ]);
      } catch (dbError) {
        // Image already uploaded to Azure but the DB write failed - clean up
        // the now-orphaned blob before surfacing the error.
        if (uploadedBlobName) {
          await deleteBlobFromAzureBlobStorage(uploadedBlobName);
        }
        throw dbError;
      }

      if (!updatedEquipment) {
        if (uploadedBlobName) {
          await deleteBlobFromAzureBlobStorage(uploadedBlobName);
        }
        return res.status(404).send({ error: 'Equipment not found.' });
      }

      return res.status(200).send(updatedEquipment);
    } catch (error) {
      logException(error, 'updateEquipmentStatus');
      return res.status(500).send({ error: IMAGE_NOT_SAVED_ERROR });
    }
  };

  return {
    fetchSingleEquipment,
    bmPurchaseEquipments,
    fetchBMEquipments,
    updateEquipmentById,
    updateLogRecords,
    updateEquipmentStatus,
  };
};

module.exports = bmEquipmentController;
