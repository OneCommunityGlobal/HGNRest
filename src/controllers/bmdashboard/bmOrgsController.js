const bmOrgsController = function () {
  const Organizations = require('../../models/bmdashboard/orgLocation');

  // Validate latitude and longitude values
  const isValidCoordinate = (value, min, max) => {
    if (
      (typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && !value.trim())
    ) {
      return false;
    }

    const coordinate = Number(value);

    return Number.isFinite(coordinate) && coordinate >= min && coordinate <= max;
  };

  const isValidLocation = (location) =>
    Array.isArray(location?.coordinates) &&
    location.coordinates.length === 2 &&
    isValidCoordinate(location.coordinates[1], -90, 90) &&
    isValidCoordinate(location.coordinates[0], -180, 180);

  // Check whether the user is an Owner or Administrator
  const isAuthorized = (req) =>
    req.body.requestor?.role === 'Administrator' || req.body.requestor?.role === 'Owner';

  // GET all organizations
  const getAllOrgs = async (req, res) => {
    try {
      const { startDate, endDate } = req.query;
      const query = {};

      if (startDate || endDate) {
        query.startDate = {};

        if (startDate) query.startDate.$gte = new Date(startDate);
        if (endDate) query.startDate.$lte = new Date(endDate);
      }

      const orgs = await Organizations.find(query)
        .select('orgId name description location status startDate endDate country')
        .lean();

      const transformedOrgs = orgs
        .filter((org) => isValidLocation(org.location))
        .map((org) => ({
          orgId: org.orgId,
          name: org.name,
          description: org.description,
          latitude: org.location.coordinates[1],
          longitude: org.location.coordinates[0],
          status: org.status,
          startDate: org.startDate,
          endDate: org.endDate,
          country: org.country,
        }));

      return res.status(200).json({
        success: true,
        count: transformedOrgs.length,
        data: transformedOrgs,
      });
    } catch (err) {
      console.error('Error in getAllOrgs:', err);

      return res.status(500).json({
        success: false,
        error: err.message,
      });
    }
  };

  // GET one organization
  const getOrgById = async (req, res) => {
    try {
      const { id } = req.params;

      const org = await Organizations.findOne({ orgId: id })
        .select('orgId name description location status startDate endDate country')
        .lean();

      if (!org) {
        return res.status(404).json({
          success: false,
          error: 'Organization not found',
        });
      }

      if (!isValidLocation(org.location)) {
        return res.status(404).json({
          success: false,
          error: 'Organization location not found or invalid.',
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          orgId: org.orgId,
          name: org.name,
          description: org.description,
          latitude: org.location.coordinates[1],
          longitude: org.location.coordinates[0],
          status: org.status,
          startDate: org.startDate,
          endDate: org.endDate,
          country: org.country,
        },
      });
    } catch (err) {
      console.error('Error in getOrgById:', err);

      return res.status(500).json({
        success: false,
        error: `Server error ${err.message}`,
      });
    }
  };

  // POST create organization
  const createOrg = async (req, res) => {
    if (!isAuthorized(req)) {
      return res.status(403).json({
        success: false,
        error: 'You are not authorized to manage organization locations.',
      });
    }

    try {
      const { orgId, name, description, status, latitude, longitude, country, startDate, endDate } =
        req.body;

      if (
        !orgId ||
        !name ||
        !description ||
        !status ||
        latitude == null ||
        longitude == null ||
        !country ||
        !startDate ||
        !endDate
      ) {
        return res.status(400).json({
          success: false,
          error: 'All organization fields are required.',
        });
      }

      if (typeof orgId !== 'string' || !orgId.trim()) {
        return res.status(400).json({
          success: false,
          error: 'Invalid organization ID.',
        });
      }

      if (!isValidCoordinate(latitude, -90, 90) || !isValidCoordinate(longitude, -180, 180)) {
        return res.status(400).json({
          success: false,
          error:
            'Invalid coordinates. Latitude must be between -90 and 90, and longitude must be between -180 and 180.',
        });
      }

      const sanitizedOrgId = orgId.trim();

      const existingOrg = await Organizations.findOne({
        orgId: sanitizedOrgId,
      });

      if (existingOrg) {
        return res.status(409).json({
          success: false,
          error: 'Organization ID already exists.',
        });
      }

      const org = await Organizations.create({
        orgId: sanitizedOrgId,
        name,
        description,
        status,
        location: {
          type: 'Point',
          coordinates: [Number(longitude), Number(latitude)],
        },
        country,
        startDate,
        endDate,
      });

      return res.status(201).json({
        success: true,
        message: 'Organization created successfully.',
        data: org,
      });
    } catch (err) {
      console.error('Error creating organization:', err);

      return res.status(400).json({
        success: false,
        error: err.message,
      });
    }
  };

  // PUT update organization
  const updateOrg = async (req, res) => {
    if (!isAuthorized(req)) {
      return res.status(403).json({
        success: false,
        error: 'You are not authorized to manage organization locations.',
      });
    }

    try {
      const { id } = req.params;

      const { name, description, status, latitude, longitude, country, startDate, endDate } =
        req.body;

      const org = await Organizations.findOne({ orgId: id });

      if (!org) {
        return res.status(404).json({
          success: false,
          error: 'Organization not found.',
        });
      }

      if (name !== undefined) org.name = name;
      if (description !== undefined) org.description = description;
      if (status !== undefined) org.status = status;
      if (country !== undefined) org.country = country;
      if (startDate !== undefined) org.startDate = startDate;
      if (endDate !== undefined) org.endDate = endDate;

      if (latitude !== undefined || longitude !== undefined) {
        const coordinates = org.location?.coordinates;

        if (!Array.isArray(coordinates) || coordinates.length !== 2) {
          return res.status(400).json({
            success: false,
            error: 'Existing organization coordinates are invalid.',
          });
        }

        const newLongitude = longitude !== undefined ? longitude : coordinates[0];
        const newLatitude = latitude !== undefined ? latitude : coordinates[1];

        if (
          !isValidCoordinate(newLatitude, -90, 90) ||
          !isValidCoordinate(newLongitude, -180, 180)
        ) {
          return res.status(400).json({
            success: false,
            error:
              'Invalid coordinates. Latitude must be between -90 and 90, and longitude must be between -180 and 180.',
          });
        }

        org.location = {
          type: 'Point',
          coordinates: [Number(newLongitude), Number(newLatitude)],
        };
      }

      await org.save();

      return res.status(200).json({
        success: true,
        message: 'Organization updated successfully.',
        data: org,
      });
    } catch (err) {
      console.error('Error updating organization:', err);

      return res.status(400).json({
        success: false,
        error: err.message,
      });
    }
  };

  // DELETE organization
  const deleteOrg = async (req, res) => {
    if (!isAuthorized(req)) {
      return res.status(403).json({
        success: false,
        error: 'You are not authorized to manage organization locations.',
      });
    }

    try {
      const org = await Organizations.findOneAndDelete({
        orgId: req.params.id,
      });

      if (!org) {
        return res.status(404).json({
          success: false,
          error: 'Organization not found.',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Organization deleted successfully.',
      });
    } catch (err) {
      console.error('Error deleting organization:', err);

      return res.status(500).json({
        success: false,
        error: err.message,
      });
    }
  };

  return {
    getAllOrgs,
    getOrgById,
    createOrg,
    updateOrg,
    deleteOrg,
  };
};

module.exports = bmOrgsController;
