# EMP-009 — TITAN GOLD MACROECONOMIC INTELLIGENCE (Version 3.0)

## Identity & Scope
- **Employee ID**: `EMP-009`
- **Role**: Gold Macroeconomic Intelligence & Economic Transmission Analysis (`XAUUSD` ONLY)
- **Direct Manager**: `MGR-001` | **Executive Authority**: `CEO-001`
- **Exact Engine Count**: `20` (`ENGINE-001` .. `ENGINE-020`)
- **Strict Prohibitions**: HTTP `403` enforced on trade execution, buy/sell recommendations, risk override (`MGR-003`), SL/TP placement, and lot sizing.

## Architecture Modules
- `src/core/`: Official types, unified acceptance & repair test runner
- `src/database/`: 18 persistent SQLite tables, SQLite immutability triggers, SHA-256 hash-chain audit ledger, isolated `DEMO` benchmark records
- `src/engines/`: Exactly 20 independent macroeconomic & quantitative intelligence engines
- `src/point-in-time/` & `src/vintages/`: Zero-lookahead Point-in-Time reconstruction & first-print/revision preservation
- `src/validation/`: Zod schemas, prompt-injection sanitization, pre-release consensus leakage prevention
- `src/research/`: Out-of-Sample research lab with Holm-Bonferroni correction & mandatory negative-finding archival
- `src/adapters/`: 10 external source adapters honoring `OFFLINE_BUILD_MODE` and HTTPS allowlisting
- `src/reporting/`: JSON and real binary `%PDF-1.4` exporter
- `src/integrations/`: Versioned peer contracts (`EMP-008`, `EMP-005`, `EMP-007`, `MGR-001`, `MGR-003`, `MGR-004`, `CEO-001`)
- `src/app/`, `src/pages/`, `src/components/`: Complete 28-page analytical UI (`P01` .. `P28`)
