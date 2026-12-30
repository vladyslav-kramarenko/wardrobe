# Wardrobe

An AI-native private wardrobe for individuals and families. This DEV iteration uses Cloudflare Workers, D1, R2 and OAuth KV, with a browser catalog and remote MCP tools. No personal wardrobe records or photographs are in this repository.

## Run locally and verify

Node 24 and npm are required.

```sh
npm ci
npm test
npm run build
npm run test:runtime
```

The build command is a dry run. It does **not** deploy. The unit tests use real SQLite in memory and the runtime test uses local workerd via Miniflare, with synthetic credentials only.

## Project status

- D1 schema: users distinguished by verified Google subject, owner-owned wardrobes, explicit viewer/editor grants, items, idempotency and insertion audit.
- Browser routes: Google authorization code + PKCE, one-time state bound to browser, server-side sessions, responsive catalog, rail/grid view, search, category filter, sorting, pagination, add/edit/archive/restore, private image upload, wardrobe creation/rename and owner-managed grants for existing accounts.
- MCP: official SDK, OAuth provider with dynamic registration and explicit read vs read/write consent. Tools: list_wardrobes, list_items, search_items, get_item, add_item (write scope only).
- Access checks happen against current database grants, including in the write SQL. Preview is invitation-only by configured email allowlist.
- R2 stores one private image per item, served only after authorization. JPEG/PNG/WebP up to 4 MiB; content-type and signature checks, not full image sanitization or EXIF removal. Preview only; do not use real photos. Owner sharing supports existing signed-in accounts; invitation delivery/acceptance, security audit for grant changes, account deletion, token revocation UI, imports, advanced media processing, abuse protection, and public registration are not implemented. Production remains disabled by design.
- AI-assisted add: optional photo, explicit scan, Cloudflare-hosted Gemma 4 26B, bounded JPEG input and completion, validated draft suggestions (brand and size unknown unless visible), no automatic item insertion. The browser fills only empty fields. Private photo saved with item; scan does not store photo or prompts. Atomic D1 quotas: 10 attempts per user and 30 per DEV project per UTC day, including failures. Provider usage recorded when supplied. This limits calls, not a guaranteed account-wide spend cap. No Google fallback or paid AI service is enabled. Synthetic images only; actual inference and browser scan need DEV verification.
- Google sign-in was verified in live DEV before this iteration; external MCP client flow still requires live verification. AI recognition in DEV requires the additive migration 0002; the preview script attempts it using the existing DEV-only build token, never production.

See [preview setup](docs/preview-setup.md) for provisioning. Do not merge into main or enable a production deployment before approval.
