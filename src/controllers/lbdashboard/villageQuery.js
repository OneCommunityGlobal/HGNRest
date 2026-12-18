const mongoose = require('mongoose');
const Village = require('../../models/lbdashboard/villages');

const VILLAGE_SUFFIX = 'village';

const stripVillageSuffix = (value) => {
  const name = value?.trim() ?? '';
  let end = name.length;

  while (end > VILLAGE_SUFFIX.length) {
    const suffixStart = end - VILLAGE_SUFFIX.length;
    if (
      name[suffixStart - 1].trim() !== '' ||
      name.slice(suffixStart, end).toLowerCase() !== VILLAGE_SUFFIX
    ) {
      break;
    }

    end = suffixStart - 1;
    while (end > 0 && name[end - 1].trim() === '') {
      end -= 1;
    }
  }

  return name.slice(0, end);
};

const buildVillageQuery = async (id) => {
  const village = new mongoose.Types.ObjectId(id);
  const entry = await Village.findById(village).select('name').lean();
  const name = stripVillageSuffix(entry?.name);
  if (!name) return { village };

  // Older listings store a name in this field. Use the selected village's catalog name
  // so both storage formats can be matched in the same count and page queries.
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return {
    $or: [
      { village },
      {
        $expr: {
          $regexMatch: {
            input: { $cond: [{ $eq: [{ $type: '$village' }, 'string'] }, '$village', ''] },
            regex: String.raw`^\s*${escapedName}(?:\s+village)*\s*$`,
            options: 'i',
          },
        },
      },
    ],
  };
};

module.exports = buildVillageQuery;
