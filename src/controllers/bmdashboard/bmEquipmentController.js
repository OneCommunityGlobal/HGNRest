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

// Canonical status values match the buildingEquipment updateRecord.condition enum.
const CANONICAL_STATUSES = ['Good', 'Needs Repair', 'Out of Order'];
// These compatibility mappings require product approval; they do not imply equivalent meanings.
const LEGACY_STATUS_LABELS = {
  'Working well': 'Good',
  'Broken/Needs repair': 'Needs Repair',
  'Stolen/Lost': 'Out of Order',
  'End of life': 'Out of Order',
  Returned: 'Good',
};

const normalizeStatus = (value) => {
  if (typeof value !== 'string') return null;
  if (CANONICAL_STATUSES.includes(value)) return value;
  return Object.prototype.hasOwnProperty.call(LEGACY_STATUS_LABELS, value)
    ? LEGACY_STATUS_LABELS[value]
    : null;
};

const isValidStatusLabel = (label, condition, normalizedCondition) => {
  if (label === undefined) return true;
  if (
    typeof label !== 'string' ||
    !Object.prototype.hasOwnProperty.call(LEGACY_STATUS_LABELS, label)
  ) {
    return false;
  }
  if (LEGACY_STATUS_LABELS[label] !== normalizedCondition) return false;
  return (
    !Object.prototype.hasOwnProperty.call(LEGACY_STATUS_LABELS, condition) || condition === label
  );
};

const validateEquipmentStatusUpdate = ({
  condition,
  statusLabel,
  createdBy,
  replacementRequired,
  replacementReason,
}) => {
  if (!createdBy) {
    return { status: 401, body: { error: 'Authentication required.' } };
  }

  if (!condition) {
    return { status: 400, body: { error: 'Condition is a required field.' } };
  }

  const normalizedCondition = normalizeStatus(condition);
  if (!normalizedCondition) {
    return {
      status: 400,
      body: { error: `Condition must be one of: ${CANONICAL_STATUSES.join(', ')}.` },
    };
  }

  if (!isValidStatusLabel(statusLabel, condition, normalizedCondition)) {
    return {
      status: 400,
      body: { error: 'statusLabel must be a supported label matching the condition.' },
    };
  }

  if (!mongoose.Types.ObjectId.isValid(createdBy)) {
    console.error('Invalid createdBy ID');
    return {
      status: 400,
      body: {
        error: 'Invalid user ID format. Please log in again.',
        details: `Expected a valid MongoDB ObjectId, got: ${createdBy}`,
      },
    };
  }

  if (replacementRequired && !['yes', 'no'].includes(replacementRequired)) {
    return {
      status: 400,
      body: { error: 'replacementRequired must be either "yes" or "no".' },
    };
  }

  if (
    replacementRequired === 'yes' &&
    (typeof replacementReason !== 'string' || !replacementReason.trim())
  ) {
    return {
      status: 400,
      body: { error: 'A replacement reason is required when replacement is requested.' },
    };
  }

  return {
    normalizedCondition,
    statusLabel:
      statusLabel ||
      (Object.prototype.hasOwnProperty.call(LEGACY_STATUS_LABELS, condition)
        ? condition
        : undefined),
  };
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
  ...(fields.statusLabel && { statusLabel: fields.statusLabel }),
  lastUsedBy: fields.lastUsedBy || '',
  lastUsedFor: fields.lastUsedFor || '',
  replacementRequired: fields.replacementRequired || '',
  replacementReason: fields.replacementRequired === 'yes' ? fields.replacementReason.trim() : '',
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

  const fetchSingleEquipment = async (req, res) => {
    const { equipmentId } = req.params;
    try {
      BuildingEquipment.findById(equipmentId)
        .populate(equipmentPopulateConfig)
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

      await BuildingEquipment.updateOne({ _id: equipmentId }, { $set: updateFields });

      const updatedEquipment = await BuildingEquipment.findById(equipmentId)
        .populate(equipmentPopulateConfig)
        .exec();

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

    const { condition, statusLabel, replacementRequired, replacementReason } = req.body;
    const createdBy = req.user?.requestorId;

    try {
      // Validate equipment ID
      if (!mongoose.Types.ObjectId.isValid(equipmentId)) {
        return res.status(400).send({ error: 'Invalid equipment ID.' });
      }

      // Validate authentication, status, and replacement reason
      const validation = validateEquipmentStatusUpdate({
        condition,
        statusLabel,
        createdBy,
        replacementRequired,
        replacementReason,
      });

      if (validation.status) {
        return res.status(validation.status).send(validation.body);
      }

      // Upload image to Azure if one was provided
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

      // Build the status update record with validated values
      const updateRecord = buildUpdateRecord(
        {
          ...req.body,
          createdBy,
          condition: validation.normalizedCondition,
          statusLabel: validation.statusLabel,
        },
        imageUrl,
      );

      // Append update history and save image URL when provided
      const dbUpdate = { $push: { updateRecord } };

      if (imageUrl) {
        dbUpdate.$set = { imageUrl };
      }

      let updatedEquipment;

      try {
        updatedEquipment = await BuildingEquipment.findByIdAndUpdate(equipmentId, dbUpdate, {
          new: true,
        }).populate(equipmentPopulateConfig);
      } catch (dbError) {
        // Remove uploaded image if database update fails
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
