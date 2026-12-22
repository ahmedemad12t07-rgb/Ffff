import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { detectPlaceholderStubLines, runInstitutionalAuditScan } from '../scanner/institutionalScanner.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

describe('Context-aware PLACEHOLDER detection (audit-intelligence scanner)', () => {
  it('does NOT flag HTML/JSX placeholder attributes, CSV examples, or Arabic guidance hints', () => {
    const sample = `
      <input type="text" required placeholder="الهدف (Target e.g. STRAT-001)" />
      <input value={x} placeholder='Filter 28 pages...' />
      <input value={y} placeholder={t.navSearchPlaceholder} />
      <textarea placeholder={\`timestamp,open,high,low,close,volume\\n2026-12-01T10:00:00Z,2640.5\`} />
      <input placeholder="اتركه فارغاً لاستخدام السبريد المخزن" />
    `;
    expect(detectPlaceholderStubLines(sample)).toEqual([]);
  });

  it('does NOT flag CSS/Tailwind placeholder classes or pseudo-elements', () => {
    const sample = `
      <input className="w-full text-xs placeholder-[#9298A5] placeholder:text-slate-400" />
      input::placeholder { color: #9298A5; }
    `;
    expect(detectPlaceholderStubLines(sample)).toEqual([]);
  });

  it('does NOT flag comments (line, block, JSX, SQL)', () => {
    const sample = `
      // Aggregate final requirements list (with placeholder taskId replaced by store IDs)
      /* Multi-line comment mentioning
         placeholder values and stub examples
      */
      {/* JSX comment about placeholder text */}
      -- SQL comment about excluding placeholder rows
      const ok = true; // trailing comment mentioning placeholder
    `;
    expect(detectPlaceholderStubLines(sample)).toEqual([]);
  });

  it('does NOT flag defensive SQL filters or JS/TS validation guards', () => {
    const sample = `
      const rows = db.prepare(\`
        SELECT event_id, event_name FROM emp008_economic_calendar
        WHERE UPPER(COALESCE(event_name, '')) NOT LIKE '%PLACEHOLDER%'
          AND UPPER(status) != 'PLACEHOLDER'
      \`).all();
      const isBad = /placeholder/i.test(input);
      const flagged = check.isDefaultPlaceholder || raw.includes('PLACEHOLDER');
      const status = flagged ? 'PLACEHOLDER_VALUE' : 'MISSING';
    `;
    expect(detectPlaceholderStubLines(sample)).toEqual([]);
  });

  it('DOES flag genuine unfinished PLACEHOLDER stub code patterns', () => {
    expect(detectPlaceholderStubLines(`throw new Error('PLACEHOLDER implementation');`).length).toBe(1);
    expect(detectPlaceholderStubLines(`return { status: 'PLACEHOLDER', items: [] };`).length).toBe(1);
    expect(detectPlaceholderStubLines(`const data = 'PLACEHOLDER_DATA';`).length).toBe(1);
    expect(detectPlaceholderStubLines(`const mode = 'PLACEHOLDER_ONLY';`).length).toBe(1);
    expect(detectPlaceholderStubLines(`const result = 'PLACEHOLDER_STUB';`).length).toBe(1);
    expect(detectPlaceholderStubLines(`const fn = () => { return 'placeholder'; };`).length).toBe(1);
    expect(detectPlaceholderStubLines(`res.status(501).json({ error: 'placeholder endpoint' });`).length).toBe(1);
    expect(detectPlaceholderStubLines(`status: 'placeholder',`).length).toBe(1);
    expect(detectPlaceholderStubLines(`return { error: PLACEHOLDER_IMPLEMENTATION };`).length).toBe(1);
  });

  it('eliminates all 11 false positives and the intentional SQL filter alert in a real FULL scan without touching operational DB or preExecutionGate.ts', () => {
    const opDbPath = path.resolve(process.cwd(), 'data', 'supreme_gold.db');
    const preGatePath = path.resolve(process.cwd(), 'server', 'engines', 'preExecutionGate.ts');
    const dbHashBefore = sha256File(opDbPath);
    const gateContent = fs.readFileSync(preGatePath, 'utf8');
    expect(gateContent).toContain("AND UPPER(COALESCE(event_name, '')) NOT LIKE '%PLACEHOLDER%'");

    const snap = runInstitutionalAuditScan('FULL');
    const falsePositiveAndIntentionalPaths = [
      'src/pages/CeoPage.tsx',
      'src/pages/MarketPage.tsx',
      'src/pages/Mgr2Page.tsx',
      'server/engines/preExecutionGate.ts',
      'src/pages/AuditPage.tsx',
      'src/pages/Emp001Page.tsx',
      'EMP_009/src/app/Emp009Workbench.tsx',
      'src/pages/Emp010Page.tsx',
      'EMP_011/client/src/Emp011Workbench.tsx',
      'EMP_012/client/src/pages/IngestionAndOverviewPages.tsx',
      'EMP_013/client/src/pages/GovernanceAndReportsPages.tsx',
      'EMP_014/client/src/Emp014Workbench.tsx',
    ];

    for (const p of falsePositiveAndIntentionalPaths) {
      const hit = snap.engineeringReports.find((r) => r.fullPath === p);
      expect(hit, `Expected no false PLACEHOLDER report for ${p}`).toBeUndefined();
    }

    // Confirm operational DB untouched
    expect(sha256File(opDbPath)).toBe(dbHashBefore);
  });
});
