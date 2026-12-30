# Preview runbook (DEV only)

Current Worker: wardrobe. The anticipated stable DEV hostname is dev-wardrobe.kramarenko-vladyslav-92.workers.dev; confirm it in Cloudflare before setting OAuth redirects. Main has no deployable application and must not be connected to an automatic production release until approved.

1. In Cloudflare Workers Builds connect only this repo, set the non-production Preview command to `npm run preview`. Keep automatic production deploy disabled. The preview command uses Wrangler 4.135.0 and targets name dev.
2. Set two **build-only variables** WARDROBE_DEV_D1_ID and WARDROBE_DEV_KV_ID to the pre-created DEV resource IDs. They are non-secret identifiers; kept outside the public source repo. R2 bucket name wardrobe-dev-media is in the config, and its public access must be disabled. Check the build/Preview does not point to production resources. The preview script writes an ignored wrangler.local.jsonc config.
3. Apply migrations explicitly to the DEV database, and never to PROD. For example, with an authorized Wrangler session in a private local working copy, verify the exact DEV database UUID and run `npx wrangler d1 migrations apply wardrobe-dev-db --remote` (if the CLI requires a top-level binding, use a separate ignored config with only the DEV D1 binding). Do not use the account read-only token for deploy or migrations.
4. Google Cloud console: create external OAuth web application (Testing with explicitly added test users). Authorized redirect URI: stable preview URL + /auth/google/callback. Verify exact host. Obtain Google Client ID and secret, configure the following **runtime Preview secrets** (not build values): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, DEV_ALLOWED_EMAILS (comma-separated exact test user emails). Never commit or paste secrets in chat. No Google Drive/Gmail scopes needed, only openid email profile.
5. Verify /health, unauthenticated /mcp 401 and OAuth metadata. Sign in as two test users; each must see only its own wardrobe. No real data.
6. Add the stable /mcp URL to Composio custom MCP / Claude. Complete OAuth and explicit consent with a test account, verify read and add, duplicate prevention, wrong-user denial and viewer/editor roles. Test client scopes and DCR compatibility.
7. Do not expose R2 or real data; production remains disabled. Public release requires actual auth review, invite/share management, revocation/recovery, abuse and privacy controls.

The public Wrangler template intentionally has placeholder resource IDs. Do not replace them in Git. A git-integrated build token can deploy the Worker but is not equivalent to the existing read-only Cloudflare account token in master.

After changing Preview build variables or enabling Preview URLs, retry the failed Preview build or push a new commit to `dev`. A successful GitHub CI run alone does not prove that Cloudflare created a working Preview URL.
