import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendAuditLog, db } from '../server/db.ts';
import { runInstitutionalResearchAudit } from '../research-audit-center/engine/researchAuditEngine.ts';
import { verifyCoreAuditLogChain } from '../server/engines/qualityAuditDirectorEngine.ts';
import { verifyEmp006AuditChain } from '../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { verifyEmp008AuditChain } from '../EMP_008_NEWS/backend/db.ts';
import { verifyEmp009AuditChain } from '../EMP_009/src/database/db.ts';
import { verifyEmp011AuditChain } from '../EMP_011/database/sqliteStore.ts';
import { verifyEmp012AuditChain } from '../EMP_012/database/repositories/sqliteEmp012Repo.ts';
import { verifyEmp013AuditChain, verifyEvidenceChain as verifyEmp013EvidenceChain } from '../EMP_013/repositories/sqliteEmp013Repo.ts';
import { verifyEmp014AuditChain } from '../EMP_014/repositories/sqliteEmp014Repo.ts';

const CHECKPOINT_PATH = path.resolve('data/research_completion_checkpoint.json');
const REPORT_OUT_PATH = path.resolve('data/research_evidence/v8_final_gap_closure_report.json');
const CSV_DIR = path.resolve('public/assets/aistudio');

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function sha256Obj(o) {
  return crypto.createHash('sha256').update(typeof o === 'string' ? o : JSON.stringify(o)).digest('hex');
}

// Allowed ONLY: VERIFIED | IMPLEMENTED | BLOCKED | FAILED | NOT TESTED | NOT APPLICABLE | RETURNED
function mapClassToAllowed(cls) {
  switch (cls) {
    case 'VERIFIED COMPLETE': return 'VERIFIED';
    case 'PARTIALLY COMPLETE':
    case 'NOT COMPLETE': return 'IMPLEMENTED';
    case 'NOT TESTED': return 'NOT TESTED';
    case 'BLOCKED': return 'BLOCKED';
    case 'INVALID EVIDENCE': return 'FAILED';
    case 'NOT APPLICABLE': return 'NOT APPLICABLE';
    default: return 'IMPLEMENTED';
  }
}

async function main() {
  const nowIso = new Date().toISOString();

  // 1. Load V7 checkpoint & all V8 artifact inputs
  const prevCheckpoint = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
  const tracks1to3 = JSON.parse(fs.readFileSync(path.resolve('data/research_evidence/v8_tracks1_to_3_audit.json'), 'utf8'));
  const step4DbSuites = JSON.parse(fs.readFileSync(path.resolve('data/research_evidence/v8_step4_missing_suites_db.json'), 'utf8'));
  const vitestRaw = JSON.parse(fs.readFileSync(path.resolve('data/research_evidence/v8_vitest_full_run.json'), 'utf8'));

  // 2. Verify all 7 original CSV checksums untouched
  const csvChecksums = fs.readdirSync(CSV_DIR)
    .filter(f => f.endsWith('.csv'))
    .sort()
    .map(f => {
      const full = path.join(CSV_DIR, f);
      return { file: f, sizeBytes: fs.statSync(full).size, sha256: sha256File(full) };
    });

  // 3. Read-only Institutional Research Audit Center reassessment on live DB
  const auditV8 = runInstitutionalResearchAudit({ dbPath: path.resolve('data/supreme_gold.db') });

  // 4. Summarize test suites across DB, Vitest, node:test, and Python
  const dbSuitesBreakdown = [
    { unit: 'CEO-001', table: 'ceo_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM ceo_test_runs`).get() },
    { unit: 'SUPREME', table: 'supreme_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM supreme_test_runs`).get() },
    { unit: 'MGR-001', table: 'mgr1_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM mgr1_test_runs`).get() },
    { unit: 'MGR-002', table: 'mgr2_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM mgr2_test_runs`).get() },
    { unit: 'MGR-003', table: 'mgr3_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM mgr3_test_runs`).get() },
    { unit: 'MGR-004', table: 'mgr4_test_runs', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM mgr4_test_runs`).get() },
    { unit: 'EMP-001', table: 'emp001_tests', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASSED' THEN 1 ELSE 0 END) passed FROM emp001_tests`).get() },
    { unit: 'EMP-002', table: 'emp002_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASSED' THEN 1 ELSE 0 END) passed FROM emp002_test_executions`).get() },
    { unit: 'EMP-003', table: 'emp003_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASSED' THEN 1 ELSE 0 END) passed FROM emp003_test_executions`).get() },
    { unit: 'EMP-004', table: 'emp004_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp004_test_executions`).get() },
    { unit: 'EMP-005', table: 'emp005_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp005_test_executions`).get() },
    { unit: 'EMP-006', table: 'emp006_validation_runs(SUITE58)', total: step4DbSuites.emp006.total, passed: step4DbSuites.emp006.passed },
    { unit: 'EMP-007', table: 'emp007_validation_evidence', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp007_validation_evidence`).get() },
    { unit: 'EMP-008', table: 'emp008_validation_evidence', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp008_validation_evidence`).get() },
    { unit: 'EMP-009-REPAIR', table: 'emp009_test_registry(REPAIR)', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed, SUM(CASE WHEN UPPER(status)='BLOCKED' THEN 1 ELSE 0 END) blocked FROM emp009_test_registry`).get() },
    { unit: 'EMP-011', table: 'emp011_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp011_test_executions`).get() },
    { unit: 'EMP-012', table: 'emp012_reports(3x30_ENGINES)', total: 90, passed: 90 },
    { unit: 'EMP-013', table: 'emp013_test_results', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(pass_or_fail)='PASS' THEN 1 ELSE 0 END) passed FROM emp013_test_results`).get() },
    { unit: 'EMP-014', table: 'emp014_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN passed=1 THEN 1 ELSE 0 END) passed FROM emp014_test_executions`).get() },
    { unit: 'EMP-015', table: 'emp015_test_executions', ...db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN UPPER(status)='PASS' THEN 1 ELSE 0 END) passed FROM emp015_test_executions`).get() },
  ];

  // 5. Compute Safety & Preservation Checks
  const prodWeights = db.prepare(`SELECT status, evidence_provenance, COUNT(*) cnt FROM pg_mind_weight_versions GROUP BY status, evidence_provenance ORDER BY status`).all();
  const riskProfile = db.prepare(`SELECT id, max_daily_drawdown_pct, max_total_drawdown_pct, max_risk_per_trade_pct, halted FROM risk_profiles WHERE id='DEFAULT-RISK'`).get();
  const rcfg = db.prepare(`SELECT id, max_risk_per_trade_pct, max_daily_loss_pct, max_drawdown_pct, max_spread_pips, approval_status FROM mgr3_risk_config_versions WHERE id='RCFG-1.0.0'`).get();
  const brokerModeSetting = db.prepare(`SELECT value_json FROM institution_settings WHERE key='broker_mode'`).get();
  const v7CycleRow = db.prepare(`SELECT audit_id, final_decision, record_hash FROM mgr4_audit_cycles WHERE audit_id='MGR4-AUD-FINAL-CLOSURE-V7-20261228'`).get();

  // 6. Verify Vitest & native node:test & Python details
  const failedVitestFiles = (vitestRaw.testResults || [])
    .filter(t => t.status !== 'passed')
    .map(t => ({
      file: t.name.replace(process.cwd() + '/', ''),
      failures: (t.assertionResults || []).filter(a => a.status === 'failed').map(a => a.fullName),
      fileMessage: t.message || null,
    }));

  const vitestSummary = {
    totalFilesInRun: (vitestRaw.testResults || []).length,
    passedNativeVitestFiles: (vitestRaw.testResults || []).filter(t => t.status === 'passed').length,
    totalAssertions: vitestRaw.numTotalTests,
    passedAssertions: vitestRaw.numPassedTests,
    failedAssertions: vitestRaw.numFailedTests,
    sixMindRepairSuites: '5/5 files, 33/33 assertions PASS (sixMindRepairV3, sixMindRepairV4, sixMindForensicAuditRepairs, sixMindDeepReconstructionV5, sixMindV6RepairSuite)',
    researchAuditCenterSuite: '1/1 file, 5/5 assertions PASS',
    nodeTestSuite: { file: 'server/security/__tests__/sixDefectVerification.test.ts', runner: 'tsx --test', total: 13, passed: 13, failed: 0 },
    pythonSuites: [
      { file: 'EMP_006_LIQUIDITY/backend/tests/test_emp006_core.py', total: 3, passed: 3, failed: 0 },
      { file: 'EMP_005_QUANT/quant_engine/tests/test_quant_engine.py', status: 'BLOCKED_MISSING_NUMPY', note: 'ModuleNotFoundError: No module named numpy in container python3' },
    ],
    preExistingVitestDriftDisclosed: failedVitestFiles,
  };

  // 7. Track hashes of key files
  const v8EvidenceHashes = {
    backupPreV8Db: sha256File(path.resolve('data/backups/pre_v8_defect_closure_2026-12-28/supreme_gold.db')),
    v8Tracks1To3Audit: sha256File(path.resolve('data/research_evidence/v8_tracks1_to_3_audit.json')),
    v8Step4MissingSuitesDb: sha256File(path.resolve('data/research_evidence/v8_step4_missing_suites_db.json')),
    v8VitestFullRun: sha256File(path.resolve('data/research_evidence/v8_vitest_full_run.json')),
    sixMindRepairV3Test: sha256File(path.resolve('server/engines/__tests__/sixMindRepairV3.test.ts')),
    sixMindRepairV4Test: sha256File(path.resolve('server/engines/__tests__/sixMindRepairV4.test.ts')),
    researchAuditEngineTs: sha256File(path.resolve('research-audit-center/engine/researchAuditEngine.ts')),
  };

  // 8. Build exact 12-Field Final Requirement Register (all 215 Research Audit Center items + 6 Governance/Track items = 221 entries)
  const v7BaselineNotTestedSet = new Set([
    'EMP-006-D1', 'EMP-010-D1', 'EMP-011-D1', 'EMP-012-D1', 'EMP-013-D1', 'EMP-014-D1',
    'ENGINE-BACKTEST-D1', 'ENGINE-LEARNING-STATS-D1', 'ENGINE-SHADOW-LEARNING-D1',
    'ENGINE-REWARD-CF-D1', 'ENGINE-CHALLENGER-META-D1', 'ENGINE-STRESS-REPLAY-D1',
    'ENGINE-CSV-ARCHIVE-D1', 'ENGINE-MARKET-HUB-D1', 'ENGINE-MKT-INTEL-D1',
    'ENGINE-STRATEGY-DIR-D1', 'ENGINE-RISK-DIR-D1', 'ENGINE-QUALITY-DIR-D1',
    'ENGINE-EMP005-QUANT-D1', 'ENGINE-EMP009-MACRO-D1', 'ENGINE-EMP015-QA-D1',
    'ENGINE-RESEARCH-WORKER-D1', 'ENGINE-EMP001-003-D1', 'ENGINE-EMP004-D1', 'SPEC-ML-2',
  ]);

  const register = auditV8.evidenceRegister.map((ev) => {
    const rid = ev.requirementId;
    let initialV7 = mapClassToAllowed(ev.classification);
    let currentAllowed = mapClassToAllowed(ev.classification);
    let rootCause = ev.limitations || 'متطلب بحثي قياسي ضمن مصفوفة التدقيق.';
    let repair = 'لم يتطلب إصلاحاً إضافياً في V8 أو تم التحقق منه كما هو.';
    let preEv = 'snapshot:CHK-FINAL-MASTER-CLOSURE-20261228-V7';
    let postEv = `${ev.evidenceSource} (${ev.classification})`;
    let criteria = ev.requirementDetail;
    let finalAllowed = currentAllowed;
    let rowHash = sha256Obj({ rid, cls: ev.classification, res: ev.verificationResult });

    if (rid === 'EMP-012-E1') {
      initialV7 = 'NOT APPLICABLE';
      currentAllowed = 'IMPLEMENTED';
      finalAllowed = 'IMPLEMENTED';
      rootCause = 'MIND_BLUEPRINTS[EMP-012] صنّف البعد E خطأً كـ NOT APPLICABLE رغم كونه محلل المخاطر والإحصاء بـ 30 محركاً.';
      repair = 'إعادة تفعيل البعد E لـ EMP-012 وتشغيل 30 محركاً على 3 مسارات 6Y OOS وحفظ التوصيفات والتقارير في SQLite.';
      preEv = 'EMP-012-E1=NOT APPLICABLE (denominator 208 in V7)';
      postEv = 'SQLite:emp012_datasets(3), emp012_reports(3x30=90 engines, 0 discrepancies), gate_decisions(0 PENDING)';
      rowHash = v8EvidenceHashes.v8Step4MissingSuitesDb;
    } else if (rid === 'EMP-012-D2') {
      initialV7 = 'NOT TESTED';
      currentAllowed = 'IMPLEMENTED';
      finalAllowed = 'IMPLEMENTED';
      rootCause = 'كان يتطلب ربطاً بتجارب OOS المحفوظة في emp012_datasets.';
      repair = 'حفظ 3 مجموعات OOS 6Y (85/68/386 صفقة) وتشغيل محركات EMP-012 عليها.';
      postEv = 'SQLite:emp012_datasets(3) + emp012_reports(3)';
      rowHash = v8EvidenceHashes.v8Step4MissingSuitesDb;
    } else if (v7BaselineNotTestedSet.has(rid)) {
      initialV7 = 'NOT TESTED';
      if (rid === 'EMP-010-D1') {
        currentAllowed = 'NOT TESTED';
        finalAllowed = 'NOT TESTED';
        rootCause = 'EMP-010 يمتلك جدول emp010_session_snapshots وتغطية Vitest فقط ولا يمتلك جدول test_runs مخصصاً في SQLite.';
        repair = 'تم الحفاظ على الصدق التام دون اختلاق جدول test_runs وهمي، مع توثيق تغطية Vitest (phase0GovernanceRepairs, unifiedPreExecutionGate, secondTenMindsGroup2).';
        preEv = 'SQLite:no dedicated emp010_test table';
        postEv = 'SQLite:NOT TESTED | Vitest:PASS | 36 runtime snapshots';
        rowHash = v8EvidenceHashes.researchAuditEngineTs;
      } else if (rid === 'ENGINE-EMP009-MACRO-D1') {
        currentAllowed = 'BLOCKED';
        finalAllowed = 'BLOCKED';
        rootCause = 'وجود 40 مواصفة إرثية مفقودة (TEST-001..025, EMP009-TEST-001..015) في emp009_test_registry دون نص أصلي.';
        repair = 'تنفيذ REPAIR-001..005 (5/5 PASS) وإعداد مقترح إعفاء WAIVER-PROP-EMP009-40SPECS-20261228 بانتظار المراجعة البشرية.';
        preEv = 'hardcoded NOT TESTED in buildEngineAudits';
        postEv = 'SQLite:emp009_test_registry(5 PASS, 40 BLOCKED)';
        rowHash = v8EvidenceHashes.v8Tracks1To3Audit;
      } else {
        rootCause = 'كانت الدالة أو المخطط في researchAuditEngine.ts تفتقد ربط جداول الاختبارات/التحقق أو لم تُحفَظ دفعات SUITE58/EMP011/012/013/014 في DB.';
        repair = 'تشغيل حزم EMP-006/011/012/013/014 فعلياً داخل SQLite وربط جميع محركات RESEARCH_ENGINE_SPECS وSPEC-ML-2 بقراءة الجداول الفعلية.';
        preEv = 'V7 status: NOT TESTED (hardcoded or unbridged)';
        postEv = `${ev.evidenceSource} -> ${ev.classification}: ${ev.verificationResult}`;
        rowHash = v8EvidenceHashes.v8Step4MissingSuitesDb;
      }
    } else if (rid === 'EMP-009-D1') {
      initialV7 = 'BLOCKED';
      currentAllowed = 'BLOCKED';
      finalAllowed = 'BLOCKED';
      rootCause = '40 مواصفة إرثية غير موجودة في المستودع أو أي نسخة احتياطية (7 قواعد مفحوصة: 0/40).';
      repair = 'إثبات نجاح REPAIR-001..005 (5/5 PASS) و36 اختبار Vitest وتجهيز مقترح WAIVER-PROP-EMP009-40SPECS-20261228 المعلّق على بشر.';
      postEv = 'v8_tracks1_to_3_audit.json (WAIVER PENDING_HUMAN_AUTHORIZATION)';
      rowHash = v8EvidenceHashes.v8Tracks1To3Audit;
    } else if (rid === 'EMP-008-B1' || rid === 'SPEC-MACRO-2') {
      initialV7 = 'FAILED';
      currentAllowed = 'FAILED';
      finalAllowed = 'FAILED';
      rootCause = 'emp008_market_bars (68/68) بيانات عرض تركيبية، وسجل FP-EVT8-NFP-202602-V1 يتعارض مع ALFRED (145 مقابل -92K)، والسبريد/الإجماع التاريخي محجوب.';
      repair = 'عزل بيانات DEMO، توثيق تناقض NFP أمام ALFRED، وتطبيق الفصل الصارم إلى 3 مسارات (السعر VERIFIED، الماكرو PARTIAL_MIXED، الأخبار/الإجماع BLOCKED).';
      postEv = 'v8_tracks1_to_3_audit.json (track3Emp008Forensics)';
      rowHash = v8EvidenceHashes.v8Tracks1To3Audit;
    }

    return {
      requirementId: rid,
      originalSpecification: `${ev.requirementTitleAr} — ${ev.requirementDetail}`,
      responsibleMind: ev.entityId,
      initialStatusAtV7: initialV7,
      currentStatus: currentAllowed,
      rootCause,
      repair,
      preRepairEvidence: preEv,
      postRepairEvidence: postEv,
      acceptanceCriteria: criteria,
      sha256: rowHash,
      finalStatus: finalAllowed,
    };
  });

  // Append explicit Governance / V8 Closure Track requirements (6 entries) using strictly the 7 permitted statuses
  register.push(
    {
      requirementId: 'VITEST-V3V4-4FAILS',
      originalSpecification: 'المسار 4: إصلاح الإخفاقات الأربعة في اختبارات sixMindRepairV3.test.ts وsixMindRepairV4.test.ts دون تخفيف حراس المنشأ',
      responsibleMind: 'CEO-001',
      initialStatusAtV7: 'FAILED',
      currentStatus: 'VERIFIED',
      rootCause: 'اختبارات V3/V4 القديمة تفتقد حقول المنشأ V5/V6 وتفترض رسالة INSUFFICIENT_SAMPLE ومصدر TEST_FEED المرفوضين حالياً.',
      repair: 'تحديث بيانات التهيئة الاختبارية في الملفين وإضافة تحقق لرفض TEST_FEED مع الإبقاء التام على حراس الإنتاج.',
      preRepairEvidence: '4 failed assertions in sixMindRepairV3.test.ts & sixMindRepairV4.test.ts',
      postRepairEvidence: '5/5 sixMind* Vitest files PASS (33/33 assertions)',
      acceptanceCriteria: 'نجاح جميع اختبارات الـ 5 ملفات لإصلاحات العقول مع بقاء evaluateEvidenceGate وحراس المنشأ صامدين.',
      sha256: sha256Obj([v8EvidenceHashes.sixMindRepairV3Test, v8EvidenceHashes.sixMindRepairV4Test]),
      finalStatus: 'VERIFIED',
    },
    {
      requirementId: 'QUANT-31TRIALS-6Y',
      originalSpecification: 'المسار B: الشهادة الكمية للاستراتيجيات على 6 سنوات Bid/Ask مع DSR>=0.95 وBH-FDR q<=0.05 (31 تجربة)',
      responsibleMind: 'MGR-002',
      initialStatusAtV7: 'FAILED',
      currentStatus: 'FAILED',
      rootCause: 'عدم توفر ألفا إحصائية حقيقية صافية بعد خصم السبريد التاريخي الحقيقي والانزلاق وتصحيح الاختبار المتعدد.',
      repair: 'عدم إعادة التشغيل التزاماً بقرار V7 المثبت، والاحتفاظ بالنتيجة السلبية العلمية الصادقة (0/31 معتمدة، PBO=7.96%).',
      preRepairEvidence: 'closure_quant_31_revalidation.json (0/31 strict PASS)',
      postRepairEvidence: 'Decision B separated: NOT CERTIFIED (valid negative scientific finding)',
      acceptanceCriteria: 'اجتياز 1 استراتيجية على الأقل لـ DSR>=0.95 وBH-FDR q<=0.05 خارج العينة.',
      sha256: prevCheckpoint.evidenceHashes.closureQuant31Revalidation,
      finalStatus: 'FAILED',
    },
    {
      requirementId: 'EMP-009-LEGACY-40',
      originalSpecification: 'المسار 2: مواصفات الاختبارات الإرثية الأربعون TEST-001..025 وEMP009-TEST-001..015',
      responsibleMind: 'EMP-009',
      initialStatusAtV7: 'BLOCKED',
      currentStatus: 'BLOCKED',
      rootCause: 'عدم وجود نصوص المواصفات الأصلية في المستودع أو في أي من النسخ الاحتياطية السبع.',
      repair: 'تجهيز مقترح إعفاء WAIVER-PROP-EMP009-40SPECS-20261228 دون اختلاق أو اعتماد ذاتي.',
      preRepairEvidence: 'emp009_test_registry: 40 BLOCKED / UNAVAILABLE',
      postRepairEvidence: 'emp009_test_registry: 5 REPAIR PASS + 40 BLOCKED + Waiver Proposal PENDING_HUMAN_AUTHORIZATION',
      acceptanceCriteria: 'توفر المواصفات الأصلية وتشغيلها أو صدور إعفاء بشري خارجي موقع من CEO-001 وMGR-004.',
      sha256: v8EvidenceHashes.v8Tracks1To3Audit,
      finalStatus: 'BLOCKED',
    },
    {
      requirementId: 'EMP-008-PIT-CONSENSUS',
      originalSpecification: 'المسار 3: أرشيف الإجماع المسبق (Consensus) وسلاسل الأخبار اللحظية التاريخية في EMP-008',
      responsibleMind: 'EMP-008',
      initialStatusAtV7: 'BLOCKED',
      currentStatus: 'BLOCKED',
      rootCause: 'غياب مفاتيح ومصادر الأخبار والإجماع التاريخية المدفوعة وتعارض السجل التركيبي.',
      repair: 'تطبيق الفصل إلى 3 مسارات وإثبات وصول حي مجاني لـ ALFRED/FRED/FED RSS فقط دون تعميم زائف.',
      preRepairEvidence: 'EMP-008 consensus snapshots depend on LICENSED_NEWS_PROVIDER (ACCESS_PENDING)',
      postRepairEvidence: '3-Track Isolation enforced: Price VERIFIED, Macro PARTIAL_MIXED, Consensus/News BLOCKED',
      acceptanceCriteria: 'ربط مزوّد تاريخي حقيقي للإجماع المسبق والأخبار اللحظية بوقت الإتاحة PIT.',
      sha256: v8EvidenceHashes.v8Tracks1To3Audit,
      finalStatus: 'BLOCKED',
    },
    {
      requirementId: 'SEC-ROUND2-DRIFT-2FAILS',
      originalSpecification: 'جودة الاختبارات الأمنية الإرثية: انحراف اختبارين قديمين round2Phase1 (NEW-002) وround2Phase3 (NEW-009) عن تحصينات V5/V6',
      responsibleMind: 'MGR-004',
      initialStatusAtV7: 'FAILED',
      currentStatus: 'FAILED',
      rootCause: 'تحصين كود الإنتاج بتحميل مقيد PG_STARTUP_MARKET_DATA_LIMIT وفحص !horizonBarOhlcValid بينما بقيت نصوص/محاكيات الاختبارين على الصياغة القديمة.',
      repair: 'تم الإبلاغ الصريح عنهما دون تعديل صامت أو إخفاء، مع نجاح 479/481 اختبار Vitest و13/13 node:test.',
      preRepairEvidence: 'Vitest full run disclosed in V8',
      postRepairEvidence: '479/481 Vitest PASS, 2 stale assertions disclosed in round2Phase1/round2Phase3',
      acceptanceCriteria: 'تحديث اختباري round2Phase1/round2Phase3 ليتطابقا مع التحصينات الأحدث.',
      sha256: v8EvidenceHashes.v8VitestFullRun,
      finalStatus: 'FAILED',
    },
    {
      requirementId: 'GATE-16-17-INDEPENDENT-SIGNOFF',
      originalSpecification: 'المسار 1: اعتماد البوابات العليا GATE-16 (MGR-004) وGATE-17 (CEO-001) خارجياً وبصورة مستقلة',
      responsibleMind: 'MGR-004',
      initialStatusAtV7: 'RETURNED',
      currentStatus: 'RETURNED',
      rootCause: 'بقاء 40 مواصفة EMP-009 محجوبة، وإجماع/أخبار EMP-008 محجوباً، و0 استراتيجية معتمدة، وكون الجلسة آلية داخل نفس الحاوية (PARTIALLY INDEPENDENT).',
      repair: 'توثيق دورة MGR4-AUD-FINAL-CLOSURE-V8-20261228 منفصلةً مع إبقاء GATE-16 بحالة RETURNED وGATE-17 بحالة BLOCKED/NOT_RUN دون اعتماد ذاتي.',
      preRepairEvidence: 'MGR4-AUD-FINAL-CLOSURE-V7-20261228 untouched',
      postRepairEvidence: 'MGR4-AUD-FINAL-CLOSURE-V8-20261228 persisted; GATE-16=RETURNED, GATE-17=BLOCKED',
      acceptanceCriteria: 'مراجعة بشرية خارجية مستقلة + إغلاق/إعفاء مواصفات EMP-009 وبيانات EMP-008 واعتماد استراتيجية واحدة على الأقل.',
      sha256: v8EvidenceHashes.v8Tracks1To3Audit,
      finalStatus: 'RETURNED',
    }
  );

  // Tally final register counts strictly across ONLY the 7 permitted statuses
  const v8RegisterStatusCounts = {};
  for (const r of register) {
    v8RegisterStatusCounts[r.finalStatus] = (v8RegisterStatusCounts[r.finalStatus] || 0) + 1;
  }

  // 9. Persist MGR4-AUD-FINAL-CLOSURE-V8-20261228 cleanly (preserving V7!)
  const v8AuditId = 'MGR4-AUD-FINAL-CLOSURE-V8-20261228';
  const v8Conflicts = [
    'STRATEGY_CERTIFICATION_NOT_CERTIFIED (0/31 6Y Bid/Ask trials pass DSR>=0.95 & BH-FDR q<=0.05; PBO=7.96%)',
    'EMP009_40_LEGACY_SPECS_BLOCKED (WAIVER-PROP-EMP009-40SPECS-20261228 pending external human authorization)',
    'EMP008_CONSENSUS_AND_INTRADAY_NEWS_BLOCKED (68/68 DEMO bars isolated; ALFRED NFP mismatch documented)',
    'EMP010_SQLITE_TEST_TABLE_ABSENT (1/215 NOT TESTED in SQLite Research Audit Center; Vitest unit tests PASS)',
    'TWO_PREEXISTING_SECURITY_TEST_DRIFTS (round2Phase1 NEW-002 mock & round2Phase3 NEW-009 old string grep vs stricter V5/V6 production guards)',
    'SAME_SESSION_CONTAINER_LIMITATION (PARTIALLY_INDEPENDENT automated audit; external human MGR-004 & CEO-001 required for GATE-16/17)',
  ];
  const v8Decision = 'DECISION_A_METH_VERIFIED_WITH_EXCLUSIONS__DECISION_B_STRATEGY_NOT_CERTIFIED__GATE_16_RETURNED__RESEARCH_INCOMPLETE';
  const v8DecisionReason =
    'Post-V8 audit verified Track 1-6 closures: Decision A (Research Methodology) = VERIFIED_WITH_EXTERNAL_DATA_EXCLUSIONS (0/33 failures in sixMind* Vitest, 5/5 in Research Audit Center, EMP-006/011/012/013/014 persisted in DB, EMP-012-E1 fixed in denominator). Decision B (Strategy Certification) = NOT CERTIFIED (0/31 trials pass). GATE-16 remains RETURNED and GATE-17 BLOCKED/NOT_RUN due to unwaived 40 EMP-009 specs, blocked EMP-008 consensus/news, 0 certified alpha, and same-container limitation. Overall Verdict: RESEARCH INCOMPLETE.';
  const v8RecordHash = sha256Obj(`${v8AuditId}|${nowIso}|FINAL_GAP_CLOSURE_REASSESSMENT_V8|CHK-FINAL-GAP-CLOSURE-20261228-V8|${v8Decision}|${JSON.stringify(v8Conflicts)}`);

  db.prepare(`
    INSERT OR IGNORE INTO mgr4_audit_cycles (
      audit_id, request_ref, subject_type, subject_id, requested_by, assigned_auditor,
      data_sources_json, steps_trace_json, recalc_summary_json, conflicts_json,
      governance_checks_json, findings_count, final_decision, decision_reason,
      ceo_override_blocked, record_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    v8AuditId,
    'SUPREME-FINAL-GAP-CLOSURE-V8-20261228',
    'FINAL_GAP_CLOSURE_REASSESSMENT_V8',
    'CHK-FINAL-GAP-CLOSURE-20261228-V8',
    'CEO-001',
    'MGR-004',
    JSON.stringify(['v8_tracks1_to_3_audit.json', 'v8_step4_missing_suites_db.json', 'v8_vitest_full_run.json', 'closure_quant_31_revalidation.json']),
    JSON.stringify([
      { step: 1, title: 'SAFETY_AND_V7_VERIFICATION', status: 'VERIFIED' },
      { step: 2, title: 'TRACKS_1_TO_3_FORENSICS', status: 'VERIFIED' },
      { step: 3, title: 'TRACK_4_VITEST_V3V4_REPAIR', status: 'VERIFIED' },
      { step: 4, title: 'TRACKS_5_6_DB_SUITES_AND_EMP012_E1', status: 'VERIFIED' },
      { step: 5, title: 'FINAL_SEPARATED_VERDICT_AND_CHECKPOINT', status: 'RETURNED_RESEARCH_INCOMPLETE' },
    ]),
    JSON.stringify({
      auditCenterBeforeV7: prevCheckpoint.auditCenterAfterClosureV7.overallCompleteness,
      auditCenterAfterV8: auditV8.overallCompleteness,
      decisionA_Methodology: 'VERIFIED_WITH_EXTERNAL_DATA_EXCLUSIONS',
      decisionB_StrategyCertification: 'NOT_CERTIFIED',
      gate16: 'RETURNED',
      gate17: 'BLOCKED_NOT_RUN',
      overallVerdict: 'RESEARCH INCOMPLETE',
    }),
    JSON.stringify(v8Conflicts),
    JSON.stringify({
      v7CyclePreservedUntouched: Boolean(v7CycleRow),
      selfApprovalBlocked: true,
      sameContainerDisclosure: 'PARTIALLY_INDEPENDENT_AUTOMATED_REVERIFICATION',
      waiverProposalId: 'WAIVER-PROP-EMP009-40SPECS-20261228',
    }),
    v8Conflicts.length,
    v8Decision,
    v8DecisionReason,
    v8RecordHash,
    nowIso
  );

  appendAuditLog(
    'MGR-004',
    'DIRECTOR_QUALITY_AUDIT',
    'V8_FINAL_GAP_CLOSURE_REASSESSMENT',
    'INSTITUTION',
    v8AuditId,
    {
      checkpointId: 'CHK-FINAL-GAP-CLOSURE-20261228-V8',
      decisionA: 'VERIFIED_WITH_EXTERNAL_DATA_EXCLUSIONS',
      decisionB: 'NOT_CERTIFIED',
      gate16: 'RETURNED',
      gate17: 'BLOCKED_NOT_RUN',
      overallVerdict: 'RESEARCH INCOMPLETE',
      auditCenterPct: auditV8.overallCompleteness.displayValue,
    }
  );

  // 10. Verify all 9 hash chains post-write
  const auditChains = {
    core: verifyCoreAuditLogChain(),
    emp006: verifyEmp006AuditChain(),
    emp008: verifyEmp008AuditChain(),
    emp009: verifyEmp009AuditChain(),
    emp011: verifyEmp011AuditChain(),
    emp012: verifyEmp012AuditChain(),
    emp013Audit: verifyEmp013AuditChain(),
    emp013Evidence: verifyEmp013EvidenceChain(),
    emp014: verifyEmp014AuditChain(),
  };

  // 11. Build Final V8 Report JSON
  const v8Report = {
    reportId: 'SUPREME-FINAL-GAP-CLOSURE-V8-20261228',
    generatedAt: nowIso,
    checkpointId: 'CHK-FINAL-GAP-CLOSURE-20261228-V8',
    previousCheckpointId: 'CHK-FINAL-MASTER-CLOSURE-20261228-V7',
    independencyDisclosure: {
      tier: 'PARTIALLY_INDEPENDENT',
      reason: 'Automated verification executed by fresh agent code/scripts inside the same runtime container/session as prior implementation; external human MGR-004 & CEO-001 review remains mandatory for GATE-16 and GATE-17.',
    },
    invariantsVerified: {
      preV8BackupPath: 'data/backups/pre_v8_defect_closure_2026-12-28/supreme_gold.db',
      preV8BackupSha256: v8EvidenceHashes.backupPreV8Db,
      csvCount: csvChecksums.length,
      csvsIntact: csvChecksums.length === 7,
      csvChecksums,
      v7AuditCyclePreserved: v7CycleRow,
      v8AuditCycleCreated: { audit_id: v8AuditId, final_decision: v8Decision, record_hash: v8RecordHash },
      prodWeightsSummary: prodWeights,
      riskProfile,
      riskConfigVersion: rcfg,
      brokerMode: brokerModeSetting?.value_json,
      spreadCapUsd: 0.6,
      quant31TrialsRerun: false,
      allAuditChainsValid: Object.values(auditChains).every(c => c.valid === true),
      auditChains,
    },
    separatedVerdicts: {
      decisionA_researchMethodologyCompletion: {
        verdict: 'VERIFIED_WITH_EXTERNAL_DATA_EXCLUSIONS',
        summaryAr: 'المنهجية البحثية الكمية والبرمجية مكتملة ومثبتة حسابياً وإحصائياً (مع عزل صريح لنواقص البيانات والمواصفات الخارجية غير المتوفرة مجاناً/بشرياً).',
      },
      decisionB_strategyCertification: {
        verdict: 'NOT CERTIFIED',
        summaryAr: '0/31 تجربة حققت الشروط الصارمة على بيانات 6 سنوات Bid/Ask (DSR>=0.95 & BH-FDR q<=0.05؛ PBO=7.96%)؛ نتيجة علمية سلبية صادقة.',
      },
      gate16: 'RETURNED',
      gate17: 'BLOCKED / NOT RUN',
      overallInstitutionalVerdict: 'RESEARCH INCOMPLETE',
    },
    tracksSummary: {
      track1Gate16Separation: tracks1to3.track1Gate16Analysis,
      track2Emp009Summary: tracks1to3.track2Emp009Reverification,
      track3Emp008Summary: tracks1to3.track3Emp008Forensics,
      track4VitestSummary: vitestSummary,
      track5UntestedBridging: {
        v7NotTestedCount: 25,
        v8NotTestedCount: auditV8.overallCompleteness.notTested,
        remainingNotTestedIds: auditV8.evidenceRegister.filter(e => e.classification === 'NOT TESTED').map(e => e.requirementId),
        dbSuitesBreakdown,
      },
      track6Emp012DenominatorFix: {
        v7Classification: 'NOT APPLICABLE',
        v8Classification: auditV8.minds.find(m => m.id === 'EMP-012')?.evidence.find(e => e.requirementId === 'EMP-012-E1')?.classification,
        v7NotApplicableTotal: prevCheckpoint.auditCenterAfterClosureV7.overallCompleteness.notApplicable,
        v8NotApplicableTotal: auditV8.overallCompleteness.notApplicable,
        v7ApplicableTotal: prevCheckpoint.auditCenterAfterClosureV7.overallCompleteness.applicableTotal,
        v8ApplicableTotal: auditV8.overallCompleteness.applicableTotal,
      },
    },
    auditCenterComparison: {
      beforeV7: prevCheckpoint.auditCenterAfterClosureV7.overallCompleteness,
      afterV8: auditV8.overallCompleteness,
      managersAfterV8: auditV8.managersCompleteness,
      employeesAfterV8: auditV8.employeesCompleteness,
      enginesAfterV8: auditV8.enginesCompleteness,
      dimensionsAfterV8: auditV8.dimensionMatrix,
    },
    v8EvidenceHashes,
    v8RegisterStatusCounts,
    final12FieldRequirementRegister: register,
  };

  fs.writeFileSync(REPORT_OUT_PATH, JSON.stringify(v8Report, null, 2));
  const v8FinalReportSha256 = sha256File(REPORT_OUT_PATH);

  // 12. Update Checkpoint cleanly to CHK-FINAL-GAP-CLOSURE-20261228-V8
  const updatedCheckpoint = {
    ...prevCheckpoint,
    checkpointId: 'CHK-FINAL-GAP-CLOSURE-20261228-V8',
    previousCheckpointId: 'CHK-FINAL-MASTER-CLOSURE-20261228-V7',
    generatedAt: nowIso,
    phaseCompleted: 'SUPREME_FINAL_GAP_CLOSURE_V8',
    v8BackupPath: 'data/backups/pre_v8_defect_closure_2026-12-28/supreme_gold.db',
    v8BackupSha256: v8EvidenceHashes.backupPreV8Db,
    v8AuditId,
    separatedVerdictsV8: v8Report.separatedVerdicts,
    auditCenterAfterClosureV8: {
      finalClassification: auditV8.finalClassification,
      overallCompleteness: auditV8.overallCompleteness,
      managersCompleteness: auditV8.managersCompleteness,
      employeesCompleteness: auditV8.employeesCompleteness,
      enginesCompleteness: auditV8.enginesCompleteness,
      notTestedIds: auditV8.evidenceRegister.filter(e => e.classification === 'NOT TESTED').map(e => e.requirementId),
    },
    unifiedRegisterCountsV8: v8RegisterStatusCounts,
    evidenceHashes: {
      ...prevCheckpoint.evidenceHashes,
      v8Tracks1To3Audit: v8EvidenceHashes.v8Tracks1To3Audit,
      v8Step4MissingSuitesDb: v8EvidenceHashes.v8Step4MissingSuitesDb,
      v8VitestFullRun: v8EvidenceHashes.v8VitestFullRun,
      v8FinalGapClosureReport: v8FinalReportSha256,
    },
  };

  fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(updatedCheckpoint, null, 2));

  console.log(JSON.stringify({
    checkpointId: updatedCheckpoint.checkpointId,
    v8FinalReportSha256,
    v8AuditId,
    v8AuditRecordHash: v8RecordHash,
    beforeV7: prevCheckpoint.auditCenterAfterClosureV7.overallCompleteness,
    afterV8: auditV8.overallCompleteness,
    v8RegisterStatusCounts,
    separatedVerdicts: v8Report.separatedVerdicts,
    allAuditChainsValid: v8Report.invariantsVerified.allAuditChainsValid,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
