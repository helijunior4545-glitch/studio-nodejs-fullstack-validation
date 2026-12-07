# Studio Node.js full-stack validation / TaskDesk

An independent Node.js + TypeScript + Express + React + PostgreSQL acceptance application for LojasNova Studio. A small authenticated task workspace; not a production SaaS.

## Publish in Studio
- Project type: Aplicação web, root scope, main branch.
- Runtime: Imagem OCI. Use the command in the image; do not enable Django migrations.
- Port: 8000. Health check: /health/ready.
- Add the managed PostgreSQL primary resource (DATABASE_URL). No additional environment variables required.
- Wait until the Studio OCI web workflow passes and publishes the current commit status lojasnova/studio-web and its digest. The GHCR package must be readable by the Studio agent.
- Open the public HTTPS URL, create a test account with a unique password (at least 12 characters), create tasks, update their status, delete a task and sign out. Use no real personal or business data.
- Publish again and verify your account, session and saved tasks persist. A compatible second version is needed to validate rollback.

The application has no default credentials, no external identity provider and no domain-specific configuration. Registration is open for this disposable demo, capped at 30 accounts; tasks are capped at 100 per account. Authentication uses scrypt passwords and hashed random database-backed session tokens, with Secure/HttpOnly/SameSite cookies; write APIs require JSON and an explicit same-origin client header, with no CORS enabled. A small global auth rate limiter is intentional for this demo, not a production abuse-control solution. The runtime starts versioned PostgreSQL migrations under a transaction-level advisory lock before listening on port 8000. No SQLite fallback or writable persistent volume.

CI builds on AMD64 and ARM64, runs the compiled image with read-only filesystem and PostgreSQL, tests actual HTTP authentication, input validation, cross-user access, persistence after container replacement, static assets and readiness. Only the tested ARM64 image is published to GHCR. Studio network isolation and public HTTPS must be validated separately. This tests the OCI path, not the ordinary Django/source builder.

Dependencies are pinned directly in package.json. The initial workflow resolves transitive npm dependencies at build time; a lockfile is not yet committed.
