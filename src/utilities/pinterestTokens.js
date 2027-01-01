const fs = require('node:fs').promises;

const file = 'access_token.txt';
const SecretId = process.env.PINTEREST_TOKEN_SECRET_ID;
let client;
function secrets() {
  if (!client) {
    const SecretsManager = require('aws-sdk/clients/secretsmanager');
    client = new SecretsManager();
  }
  return client;
}
async function read() {
  if (SecretId) {
    const result = await secrets().getSecretValue({ SecretId }).promise();
    return JSON.parse(result.SecretString);
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Configure Pinterest token storage');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
async function save(tokens) {
  const value = JSON.stringify(tokens);
  if (SecretId) {
    await secrets().putSecretValue({ SecretId, SecretString: value }).promise();
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Configure Pinterest token storage');
  await fs.writeFile(`${file}.tmp`, value, { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}
module.exports = { read, save };
