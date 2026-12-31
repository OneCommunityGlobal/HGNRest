const KIInventoryItem = require('../../models/kitchenandinventory/KIInventoryItems');
const { getStockStatus, summarizeIngredients } = require('../../services/kiInventorySummary');

const KIInventoryController = () => {
  const addItem = async (req, res) => {
    const {
      name,
      storedQuantity,
      presentQuantity = storedQuantity,
      foodCategory,
      unit,
      type,
      monthlyUsage,
      category,
      expiryDate,
      location,
      onsite,
      reorderAt,
      lastHarvestDate,
      nextHarvestDate,
      nextHarvestQuantity,
    } = req.body;
    const newItem = new KIInventoryItem({
      name,
      storedQuantity,
      presentQuantity,
      foodCategory: foodCategory === '' || foodCategory === null ? undefined : foodCategory,
      unit,
      type,
      monthlyUsage,
      category,
      expiryDate,
      location,
      onsite,
      reorderAt,
      lastHarvestDate,
      nextHarvestDate,
      nextHarvestQuantity,
    });
    try {
      if (newItem.presentQuantity > newItem.storedQuantity || newItem.presentQuantity < 0) {
        return res.status(400).json({
          message: 'Current stock must be between zero and stored quantity.',
        });
      }
      const savedItem = await newItem.save();
      res.status(201).json({
        message: 'Inventory item added successfully',
        data: savedItem,
      });
    } catch (error) {
      res.status(400).json({ message: error.message });
    }
  };
  const getItems = async (req, res) => {
    try {
      const items = await KIInventoryItem.find(null, { __v: 0 }).lean().sort({ createdAt: -1 });
      res.status(200).json({ message: 'All Items fetched successfully.', data: items });
    } catch (err) {
      console.error(err);
      res.status(400).json({ message: 'Something went wrong while fetching items.' });
    }
  };
  const getItemsByCategory = async (req, res) => {
    const { category } = req.params;
    try {
      const items = await KIInventoryItem.find({ category }, { __v: 0 })
        .lean()
        .sort({ createdAt: -1 });
      res.status(200).json({ message: 'Items fetched successfully.', data: items });
    } catch (err) {
      console.error(err);
      res.status(400).json({ message: 'Something went wrong while fetching items.' });
    }
  };
  const getPreservedStock = async (req, res) => {
    const oneyearFromNow = new Date();
    oneyearFromNow.setFullYear(oneyearFromNow.getFullYear() + 1);
    try {
      const items = await KIInventoryItem.find(
        { category: 'INGREDIENT', expiryDate: { $gte: oneyearFromNow } },
        { __v: 0 },
      )
        .lean()
        .sort({ presentQuantity: -1 });
      res.status(200).json({ message: 'Preserved stock items fetched successfully.', data: items });
    } catch (err) {
      console.error(err);
      res
        .status(400)
        .json({ message: 'Something went wrong while fetching preserved stock items.' });
    }
  };
  const updateOnUsage = async (req, res) => {
    const { itemId, usedQuantity } = req.body;
    if (usedQuantity <= 0) {
      return res.status(400).json({ message: 'Used quantity must be greater than zero.' });
    }
    try {
      const item = await KIInventoryItem.findById(itemId);
      if (!item) {
        return res.status(404).json({ message: 'Item not found.' });
      }
      if (item.expiryDate < new Date()) {
        return res.status(400).json({ message: `This item was expired on ${item.expiryDate}` });
      }
      let present = item.presentQuantity;
      present -= usedQuantity;
      if (present < 0) {
        present = 0;
      }
      item.presentQuantity = present;
      item.updatedAt = new Date();
      await item.save();
      res.status(200).json({ message: 'Item usage updated successfully.', data: item });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  };
  const updateStoredQuantity = async (req, res) => {
    const { itemId, addedQuantity, newExpiry } = req.body;
    if (addedQuantity <= 0) {
      return res.status(400).json({ message: 'Added quantity must be greater than zero.' });
    }
    if (newExpiry && new Date(newExpiry) < new Date()) {
      return res.status(400).json({ message: 'New expiry date must be a future date.' });
    }
    try {
      const item = await KIInventoryItem.findById(itemId);
      if (!item) {
        return res.status(404).json({ message: 'Item not found.' });
      }
      if (item.presentQuantity === 0 || item.expiryDate < new Date()) {
        item.storedQuantity = addedQuantity;
        item.presentQuantity = 0;
      } else {
        item.storedQuantity += addedQuantity;
      }
      item.presentQuantity += addedQuantity;
      if (newExpiry) {
        item.expiryDate = newExpiry;
      }
      item.updatedAt = new Date();
      await item.save();
      res.status(200).json({ message: 'Stored quantity updated successfully.', data: item });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  };
  const updateNextHarvest = async (req, res) => {
    const { itemId, lastHarvestSuccess, nextHarvestDate, nextHarvestQuantity } = req.body;
    try {
      const item = await KIInventoryItem.findById(itemId);
      if (!item) {
        return res.status(404).json({ message: 'Item not found.' });
      }
      if (lastHarvestSuccess) {
        item.lastHarvestDate = item.nextHarvestDate;
      }
      item.nextHarvestDate = nextHarvestDate;
      item.nextHarvestQuantity = nextHarvestQuantity;
      item.updatedAt = new Date();
      await item.save();
      res.status(200).json({ message: 'Next harvest details updated successfully.', data: item });
    } catch (err) {
      res.status(400).json({ message: err.message });
    }
  };
  const updateItem = async (req, res) => {
    try {
      const { itemId } = req.params;
      const item = await KIInventoryItem.findById(itemId);

      if (!item) {
        return res.status(404).json({ message: 'Item not found.' });
      }

      const allowedFields = [
        'name',
        'type',
        'unit',
        'location',
        'category',
        'foodCategory',
        'onsite',
        'presentQuantity',
        'storedQuantity',
        'reorderAt',
        'monthlyUsage',
        'expiryDate',
        'lastHarvestDate',
        'nextHarvestDate',
        'nextHarvestQuantity',
      ];

      allowedFields.forEach((field) => {
        if (Object.prototype.hasOwnProperty.call(req.body, field)) {
          item[field] = req.body[field] === '' ? undefined : req.body[field];
        }
      });

      if (
        req.body.foodCategory === null ||
        (item.category !== 'INGREDIENT' && req.body.foodCategory === undefined)
      ) {
        item.foodCategory = undefined;
      }

      if (item.storedQuantity < item.presentQuantity) {
        return res.status(400).json({
          message: 'Stored quantity must be greater than or equal to current stock.',
        });
      }

      item.updatedAt = new Date();

      const savedItem = await item.save();

      return res.status(200).json({
        message: 'Inventory item updated successfully.',
        data: savedItem,
      });
    } catch (err) {
      return res.status(400).json({ message: err.message });
    }
  };
  const deleteItem = async (req, res) => {
    try {
      const { itemId } = req.params;
      const deletedItem = await KIInventoryItem.findByIdAndDelete(itemId);

      if (!deletedItem) {
        return res.status(404).json({ message: 'Item not found.' });
      }

      return res.status(200).json({
        message: 'Inventory item deleted successfully.',
        data: deletedItem,
      });
    } catch (err) {
      return res.status(400).json({ message: err.message });
    }
  };
  const getFoodSummary = async (req, res) => {
    try {
      const items = await KIInventoryItem.find(
        { category: 'INGREDIENT' },
        { _id: 0, foodCategory: 1, presentQuantity: 1, storedQuantity: 1, reorderAt: 1, unit: 1 },
      ).lean();
      return res.status(200).json({ data: summarizeIngredients(items) });
    } catch (err) {
      return res.status(500).json({ message: 'Unable to load food inventory summary.' });
    }
  };

  const getInventoryStats = async (req, res) => {
    try {
      // Only fetch the fields needed for stats — avoids sending full item payloads
      const items = await KIInventoryItem.find(
        {},
        { presentQuantity: 1, reorderAt: 1, category: 1, expiryDate: 1 },
      ).lean();
      const totalItems = items.length;
      const statuses = items.map(getStockStatus);
      const criticalStock = statuses.filter((status) => status === 'critical').length;
      const lowStock = statuses.filter((status) => status === 'warning').length;

      const oneYearFromNow = new Date();
      oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);
      const preserved = items.filter(
        (i) => i.category === 'INGREDIENT' && new Date(i.expiryDate) >= oneYearFromNow,
      ).length;

      res.status(200).json({
        message: 'Inventory stats fetched successfully.',
        data: {
          totalItems,
          criticalStock,
          lowStock,
          preserved,
        },
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: 'Something went wrong while fetching inventory stats.' });
    }
  };
  return {
    addItem,
    getItems,
    getItemsByCategory,
    getPreservedStock,
    updateOnUsage,
    updateStoredQuantity,
    updateNextHarvest,
    updateItem,
    deleteItem,
    getInventoryStats,
    getFoodSummary,
  };
};
module.exports = KIInventoryController;
