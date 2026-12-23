# Pinterest auto-poster

Use Announcements > Pinterest with the existing sendEmails permission. Only an Owner can connect the shared account. All authorized publishers share the queue.

## Backend configuration

- For sandbox testing set PINTEREST_SANDBOX_API=true and PINTEREST_SANDBOX_API_TOKEN on the server. Use an isolated database and sandbox board. Never share a queue between environments.
- For OAuth set PINTEREST_APP_ID, PINTEREST_APP_SECRET and PINTEREST_REDIRECT_URI on the server. Register the exact backend URL ending in /api/social/pinterest/auth/callback. Inject the app credentials from your deployment secret manager. Do not put them in the frontend or commit them.
- In production set PINTEREST_TOKEN_SECRET_ID to a separate, pre-created AWS Secrets Manager secret for the rotating token JSON. Set AWS_REGION and grant the backend role GetSecretValue and PutSecretValue on that secret only. Without a secret ID, local development uses the gitignored access_token.txt in the backend working directory. Restrict access to that file.
- Select Connect Pinterest and authorize within ten minutes. The newest authorization replaces the previous attempt. The callback must reach the same running backend process. Return to Announcements after authorization.

## Verification

1. Use an existing sandbox board and a publicly accessible image URL. Check title, link, description, keyword and alt text on a test pin. The keyword is appended to the description. The special OneCommunity board is created publicly if missing, including during scheduling.
2. Schedule a pin a few minutes ahead. Refresh the queue and confirm local time. Edit and save again. Only one entry should remain. Check removal and immediate publication separately.
3. The worker checks every minute and retries eligible failures up to three total attempts. A lost response or server error stops automatic retries. Check Pinterest before resubmitting a failed pin, especially after network errors. Each minute the worker marks up to 50 pins stuck in processing for at least 15 minutes as failed and alerts active Owners. Check Pinterest before publishing again. If the pin already exists, remove its queue entry. Interrupted posts are never automatically replayed.

## Phase 1 acceptance checks

- Use a separate test account and isolated sandbox database. Do not connect the organization's account for testing.
- An Owner can edit the shared posting guidance. Verify it persists after refresh and a publisher without the Owner role can only read it.
- Test a public image URL and a JPEG or PNG upload (5 MB and 25 megapixels maximum). Uploads are stored with the scheduled pin. Edit a pin six calendar months ahead and verify its local time and image. Remove the test pin afterwards.
- Verify an immediate failure alerts the publisher and creates dashboard notifications for active Owners. A scheduled failure alerts Owners after retries end or publication becomes uncertain. The Pinterest page checks for failures every minute. Verify no duplicate alert during intermediate retries.
- Keyword suggestions use local rules. No external AI service receives pin content.
