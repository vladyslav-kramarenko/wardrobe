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
- Browser routes: Google authorization code + PKCE, one-time state bound to browser, server-side sessions, simple accessible catalog/add form.
- MCP: official SDK, OAuth provider with dynamic registration and explicit read vs read/write consent. Tools: list_wardrobes, list_items, search_items, add_item (write scope only).
- Access checks happen against current database grants, including in the write SQL. Preview is invitation-only by configured email allowlist.
- R2 is reserved for later image workflow. Household membership UI, grant/invite workflow, account deletion, token revocation UI, imports, media uploads, abuse protection, and public registration are not implemented. Production remains disabled by design.
- Google callback and real external MCP client flow require live DEV verification, not just isolated tests.

See [preview setup](docs/preview-setup.md) for provisioning. Do not merge into main or enable a production deployment before approval.
