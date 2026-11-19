# Production build and artifact verification

Run `npm run build` in `backend`. The build runner cleans only that backend's generated `dist` directory, rejects a symlink or non-directory at that path, and compiles with `tsconfig.build.json`. Compiler errors prevent emission. Tests/specs, fixture directories and the test-only message sink are excluded, including their source maps. Runtime modules and their source maps remain available.

Developer workflows continue to use the original `tsconfig.json`: `npm run typecheck` checks tests as well as application code, and `npm test` runs source tests. No source tests are removed.

Run `npm run test:production-build` in `backend` after installing both backend and frontend dependencies. This gate rebuilds both applications, plants stale backend output to verify cleanup, scans the actual deployable files, and imports the compiled application to exercise the health route without database access. It also verifies that a symlinked output directory cannot delete files outside the build directory. Do not run another build concurrently against the same output directories.

The artifact scan rejects test/spec files and maps, fixtures, test utilities, QA output, environment/key files and database dumps. It checks bundle bytes against likely synthetic password/secret/token literals extracted from source tests, and checks for private-key and PostgreSQL-dump signatures. Only counts are reported; credential values are never printed. This regression gate detects the known test-credential leak; it is not a comprehensive arbitrary-secret detector.

The deployable application outputs are `backend/dist` and `frontend/dist`. Backend startup additionally requires the reviewed original `database/migrations` directory for schema compatibility checks and production dependencies installed from the lockfile. Do not package the whole working checkout, test sources, scripts for QA, seed data, evidence directories or local environment files. Migration application and first-owner provisioning remain separate, explicitly controlled procedures.
