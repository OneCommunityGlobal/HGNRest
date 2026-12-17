const mongoose = require('mongoose');
const Village = require('../../models/lbdashboard/villages');

const buildVillageQuery = async (id) => {
  const village = new mongoose.Types.ObjectId(id);
  const entry = await Village.findById(village).select('name').lean();
  const name = entry?.name?.trim().replace(/(?:\s+village)+$/i, '');
  if (!name) return { village };

  // Older listings store a name in this field. Use the selected village's catalog name
  // so both storage formats can be matched in the same count and page queries.
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    $or: [
      { village },
      {
        $expr: {
          $regexMatch: {
            input: { $cond: [{ $eq: [{ $type: '$village' }, 'string'] }, '$village', ''] },
            regex: `^\\s*${escapedName}(?:\\s+village)*\\s*$`,
            options: 'i',
          },
        },
      },
    ],
  };
};

module.exports = buildVillageQuery;
