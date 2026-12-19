# Instagram publishing

The dashboard uses the Facebook Graph API flow. Use the same app, Instagram professional account, and database on every worker. Configure INSTAGRAM_ACCOUNT_ID, META_APP_ID, META_APP_SECRET, CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET. META_GRAPH_API_VERSION overrides the default v23.0 for both posting and refresh.

## Token setup

Before starting a token refresh or bootstrap, set INSTAGRAM_TOKEN_KEY to a secret containing 32 random bytes encoded as base64. Keep the same key on all workers and back it up in the deployment secret manager. Never commit it. Losing or changing the key requires reseeding with a valid Meta token.

For first-time setup only, supply INSTAGRAM_ACCESS_TOKEN and INSTAGRAM_TOKEN_TTL_SECONDS (the actual remaining lifetime, default 60 days). Verify the target database before running `node src/scripts/bootstrapInstagramToken.js`. This replaces its Instagram token. Remove the bootstrap token from the runtime environment afterwards. Legacy plaintext tokens are readable and are encrypted on the next successful refresh. Existing records are not automatically migrated on startup.

## Queue behavior

PATCH /api/instagram/schedule/:id updates an owned scheduled or failed post in place. Omit new media to retain the stored asset. The server ignores client-supplied media URLs. A saved edit starts a new attempt count. Retry is limited to failed posts with fewer than three attempts.

A worker moves interrupted publishing jobs older than 30 minutes and ambiguous publish outcomes to review. Check the target Instagram account and the recorded creation ID before any manual repost. These entries cannot be automatically retried. A missing permalink or history entry does not imply publication failed.
