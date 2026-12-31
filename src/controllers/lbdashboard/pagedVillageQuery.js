const buildVillageQuery = require('./villageQuery');

const parsePaginationValue = (input, max) => {
  const value = Number(input);
  if (typeof input !== 'string' || !Number.isInteger(value) || value < 1 || value > max) {
    return null;
  }
  return value;
};

const buildPagedVillageQuery = async (req) => {
  const queryParams = req.query ?? {};
  const { headers } = req;
  const page = queryParams.page ?? headers.page ?? '1';
  const size = queryParams.size ?? headers.size ?? '10';
  const village = queryParams.village ?? headers.village;
  const pageNum = parsePaginationValue(page, Number.MAX_SAFE_INTEGER);
  const sizeNum = parsePaginationValue(size, 100);

  if (pageNum === null) {
    return { error: 'Invalid page number' };
  }
  if (sizeNum === null) {
    return { error: 'Invalid page size (1-100)' };
  }

  let query = {};
  if (village !== undefined) {
    if (typeof village !== 'string' || !/^[a-f\d]{24}$/i.test(village)) {
      return { error: 'Invalid village id' };
    }
    query = await buildVillageQuery(village);
  }

  return { pageNum, sizeNum, skip: (pageNum - 1) * sizeNum, query };
};

module.exports = buildPagedVillageQuery;
