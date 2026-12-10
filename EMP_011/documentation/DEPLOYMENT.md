# EMP-011 Deployment & Persistence Runbook (`DEPLOYMENT.md`)

1. **Environment Variables** (see `.env.example`):
   - `DATABASE_URL` (Optional PostgreSQL connection string for Prisma / `pg.Pool`)
   - `MT5_BRIDGE_URL` (Optional Read-Only MT5 Bridge URL)
   - `GEMINI_API_KEY` (Optional server-side key for grounded report/decision explanations)
2. **Database Provisioning**:
   - **PostgreSQL**: Prisma schema at `EMP_011/database/schema/schema.prisma` and DDL migrations at `EMP_011/database/migrations/001_emp011_initial.sql` + `EMP_011/database/seeds/001_emp011_seed.sql`.
     - If `DATABASE_URL` is absent or Cloud SQL provisioning is ineligible in the current project (`NO_VALID_PROJECT`), `postgresAdapter.ts` honestly reports `BLOCKED`.
   - **SQLite Institutional Store**: Automatically initialized by `ensureEmp011Database()` at startup with all EMP-011 operational, audit, policy, decision, simulation, historical dataset, and test execution tables + immutability triggers.
3. **Verification Commands**:
   - TypeScript & Build: `npm run lint` (`tsc --noEmit`) & `npm run build`
   - Automated Suite: `npx vitest run EMP_011/tests/emp011.test.ts`
