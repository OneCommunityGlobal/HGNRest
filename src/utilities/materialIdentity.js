const { createHash } = require('node:crypto');

const normalizeName = (name) => name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const hash = (value) => createHash('sha256').update(value).digest('hex');
const skuPattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const maxSkuLength = 56;
const minMaterialNameLength = 3;
const maxSlugLength = 12;
const suffixLengths = [16, 22, 30];

const slug = (name) =>
  normalizeName(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxSlugLength)
    .replace(/-$/, '') || 'ITEM';

function skuCandidates(material, supplier) {
  const suffix = hash(`${material._id}:${supplier._id}`).toUpperCase();
  const prefix = `${slug(material.name)}-${slug(supplier.name)}`;
  return suffixLengths.map((length) => `${prefix}-${suffix.slice(0, length)}`);
}

module.exports = {
  normalizeName,
  hash,
  skuPattern,
  maxSkuLength,
  minMaterialNameLength,
  skuCandidates,
};
