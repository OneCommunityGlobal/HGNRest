const fs = require('fs').promises;
const path = require('path');
const { randomUUID } = require('crypto');

const directory = path.resolve(__dirname, '../../.local-task-files');
const enabled = () =>
  process.env.LOCAL_TASK_FILES === 'true' &&
  (!process.env.NODE_ENV || process.env.NODE_ENV === 'development');

const useLocalStorage = () =>
  enabled() &&
  !process.env.AZURE_STORAGE_CONNECTION_STRING &&
  !process.env.AZURE_STORAGE_CONTAINER_NAME;

const write = async (buffer) => {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const filename = path.join(directory, id);
  await fs.writeFile(filename, buffer, { mode: 0o600, flag: 'wx' });
  return { url: `local-task:${id}`, remove: () => fs.unlink(filename) };
};

const read = async (id) => {
  if (!enabled() || !/^[a-f0-9-]{36}$/.test(id)) return null;
  try {
    return await fs.readFile(path.join(directory, id));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

module.exports = { enabled, useLocalStorage, write, read };
