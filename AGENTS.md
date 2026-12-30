# Wardrobe agent instructions
- Project control plane: vladyslav-kramarenko/master, issue #17. Read the registry, state and backlog before substantive work.
- Main is reserved for approved releases. Work in dev or feature branches. Use Cloudflare Worker Previews; no real data on previews.
- Keep D1/KV/R2 independent of production. No credentials, personal records, account IDs, database IDs or private photos in Git.
- All reads and changes must verify the authenticated user and wardrobe grants on the server. Never trust IDs from an AI client as identity.
- MCP actions go through the same store as the web API. Require write scope, check grants in mutation SQL, use idempotency keys, record insert audit.
- Run npm ci, npm test, npm run build (dry run), npm run test:runtime. Do not claim deployed or end-to-end tested without actual evidence.
