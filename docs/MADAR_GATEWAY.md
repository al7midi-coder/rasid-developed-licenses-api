# RASID–MADAR gateway / staging 0.1
2026-12-26. Synthetic fixtures only. Disabled by default. No database access, no write routes, no production deployment.
Enable only in isolated test process: MADAR_GATEWAY_MODE=synthetic, MADAR_STAGING_TOKEN=64 random lowercase hex characters. Never commit tokens. GET /api/v1/madar-staging/health and /licenses use Bearer authentication. Per-process 30 authenticated requests/minute, not a distributed quota.
OBS: owner approves; Rasid API maintainer reviews; MADAR consumes; QA verifies.
WBS: branch created; synthetic route and tests authored; build/test pending; isolated deployment pending; scoped read-only DB account and authorized data review pending; live integration pending. Existing app authentication must be independently reviewed (global GET bypass and origin-based write bypass). Do not deploy this branch to production. Existing app startup runs migrations and background sync: use standalone Fastify test harness, not production credentials. Cloudflare migration separate; retain HTTP contract.

## 0.2 contract alignment
Synthetic lookup POST /api/v1/madar-staging/v1/rasid/permit/lookup accepts only permit_number, returns developed_rows_v1. This is a read operation despite POST. MADAR client must use this exact prefixed route for this host. No live data. Build and tests pending.

## 0.3 superseding isolation decision
The fixture route is removed from the normal index. Its own entrypoint, `npm run start:madar-fixture` after build, binds loopback:8766 only and does not import database/config/migrations or background sync. Configure independent TLS termination for a remote staging test only after approval. The original API is not used. Test uses actual prefixed path, valid/invalid/missing requests, unauthorized, quota and blocked writes. Rate limit is process-local, not production-grade. No deployment. CI pending.

## 0.4 isolated dependency build
CI run 51987480234 failed before compilation: legacy root package-lock lacks playwright-core. Do not update production dependencies as part of this integration. Run `node scripts/prepare-madar-fixture.mjs` then `npm install --prefix dist-madar-fixture --no-audit --no-fund`, `npm run --prefix dist-madar-fixture build`, `npm run --prefix dist-madar-fixture test`. Independent package includes only Fastify and pinned direct development dependencies, with an install-generated local lock; transitive lock is not yet committed. Run isolated start from that package; requires independent TLS for remote tests. No production deployment.
