import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(import.meta.dirname, '../../..');
const RULES_PATH = path.join(ROOT_DIR, 'firestore.rules');
const BLUEPRINT_PATH = path.join(ROOT_DIR, 'firebase-blueprint.json');
const SECURITY_SPEC_PATH = path.join(ROOT_DIR, 'EMP_009/src/security/security_spec.md');

const EMP009_COLLECTIONS = [
  'emp009_roles',
  'emp009_sources',
  'emp009_source_retrieval_logs',
  'emp009_indicators',
  'emp009_macro_observations',
  'emp009_data_vintages',
  'emp009_consensus_snapshots',
  'emp009_economic_events',
  'emp009_surprise_results',
  'emp009_regime_records',
  'emp009_scenario_records',
  'emp009_transmission_studies',
  'emp009_research_experiments',
  'emp009_test_registry',
  'emp009_test_executions',
  'emp009_audit_evidence',
  'emp009_reports',
  'emp009_integration_messages',
  'emp009_system_versions',
];

const IMMUTABLE_COLLECTIONS = [
  'emp009_source_retrieval_logs',
  'emp009_indicators',
  'emp009_macro_observations',
  'emp009_data_vintages',
  'emp009_consensus_snapshots',
  'emp009_surprise_results',
  'emp009_scenario_records',
  'emp009_transmission_studies',
  'emp009_test_executions',
  'emp009_audit_evidence',
  'emp009_reports',
  'emp009_integration_messages',
];

function extractMatchBlock(rules: string, collectionName: string): string {
  const anchor = `match /${collectionName}/`;
  const idx = rules.indexOf(anchor);
  if (idx === -1) return '';
  const pathParamEnd = rules.indexOf('}', idx);
  const bodyStart = rules.indexOf('{', pathParamEnd + 1);
  if (bodyStart === -1) return '';
  let depth = 0;
  for (let i = bodyStart; i < rules.length; i++) {
    if (rules[i] === '{') {
      depth++;
    } else if (rules[i] === '}') {
      depth--;
      if (depth === 0) {
        return rules.slice(idx, i + 1);
      }
    }
  }
  return '';
}

describe('EMP-009 Firestore Security Rules & Phase 0 Dirty Dozen Audit', () => {
  const rulesText = fs.readFileSync(RULES_PATH, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, 'utf8')) as {
    entities: Record<string, unknown>;
    firestore: Record<string, unknown>;
  };

  it('includes Phase 0 security_spec.md with Dirty Dozen payloads', () => {
    expect(fs.existsSync(SECURITY_SPEC_PATH)).toBe(true);
    const spec = fs.readFileSync(SECURITY_SPEC_PATH, 'utf8');
    expect(spec).toContain('DD-01');
    expect(spec).toContain('DD-12');
  });

  it('maps all 18 EMP-009 collections plus emp009_roles in firebase-blueprint.json and firestore.rules', () => {
    for (const col of EMP009_COLLECTIONS) {
      const hasBlueprint = Object.keys(blueprint.firestore).some((p) => p.startsWith(`/${col}/`));
      expect(hasBlueprint, `Blueprint missing ${col}`).toBe(true);
      const block = extractMatchBlock(rulesText, col);
      expect(block.length, `firestore.rules missing ${col}`).toBeGreaterThan(20);
    }
  });

  it('enforces default-deny global net, verified email gate, and zero blanket list reads (DD-02 / DD-08)', () => {
    expect(rulesText).toContain('match /{document=**} {\n      allow read, write: if false;');
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    for (const col of EMP009_COLLECTIONS) {
      const block = extractMatchBlock(rulesText, col);
      expect(block).not.toMatch(/allow\s+list:\s*if\s+isSignedIn\(\)\s*;/);
      expect(block).toMatch(/allow\s+(update,\s*)?delete:\s*if\s+false;/);
    }
  });

  it('enforces strict path ID validation, timestamp request.time lock, and identity matching (DD-01 / DD-04 / DD-09)', () => {
    for (const col of EMP009_COLLECTIONS) {
      const block = extractMatchBlock(rulesText, col);
      const usesVersionId = col === 'emp009_system_versions';
      expect(block).toContain(usesVersionId ? 'isValidVersionId(' : 'isValidId(');
      expect(block).toContain('incoming().createdAt == request.time');
    }
  });

  it('enforces immutability on historical observations, vintages, consensus, audit evidence, and reports (DD-05 / DD-06 / DD-11)', () => {
    for (const col of IMMUTABLE_COLLECTIONS) {
      const block = extractMatchBlock(rulesText, col);
      expect(block, `${col} must forbid updates/deletes`).toContain('allow update, delete: if false;');
    }
  });

  it('enforces pre-release consensus timestamp constraint and auditor separation of duties (DD-07)', () => {
    expect(rulesText).toContain('data.capturedAtIso < data.releaseAtIso');
    for (const col of ['emp009_regime_records', 'emp009_research_experiments', 'emp009_system_versions']) {
      const block = extractMatchBlock(rulesText, col);
      expect(block).toContain('incoming().ownerUid != request.auth.uid');
      expect(block).toContain('affectedKeys().hasOnly(');
    }
  });

  it('blocks shadow/ghost fields via hasAll + hasOnly across all EMP-009 validator blueprints (DD-03 / DD-10)', () => {
    const emp009Validators = [
      'isValidEmp009RoleAssignment',
      'isValidEmp009Source',
      'isValidEmp009SourceRetrievalLog',
      'isValidEmp009Indicator',
      'isValidEmp009MacroObservation',
      'isValidEmp009DataVintage',
      'isValidEmp009ConsensusSnapshot',
      'isValidEmp009EconomicEvent',
      'isValidEmp009SurpriseResult',
      'isValidEmp009RegimeRecord',
      'isValidEmp009ScenarioRecord',
      'isValidEmp009TransmissionStudy',
      'isValidEmp009ResearchExperiment',
      'isValidEmp009TestRegistryItem',
      'isValidEmp009TestExecution',
      'isValidEmp009AuditEvidence',
      'isValidEmp009Report',
      'isValidEmp009IntegrationMessage',
      'isValidEmp009SystemVersion',
    ];
    for (const fnName of emp009Validators) {
      const idx = rulesText.indexOf(`function ${fnName}(data)`);
      expect(idx, `Missing ${fnName}`).toBeGreaterThan(-1);
      const snippet = rulesText.slice(idx, idx + 900);
      expect(snippet).toContain('data.keys().hasAll(');
      expect(snippet).toContain('data.keys().hasOnly(');
    }
  });
});
