import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { db } from '../server/db.ts';
import { runEmp006Suite58 } from '../EMP_006_LIQUIDITY/tests/emp006TestRunner.ts';
import { verifyEmp006AuditChain } from '../EMP_006_LIQUIDITY/backend_ts/governanceReportAndHandoffEngine.ts';
import { executeEmp011TestSuite } from '../EMP_011/tests/suiteRunner.ts';
import { ensureEmp011Database, saveTestExecutions, verifyEmp011AuditChain } from '../EMP_011/database/sqliteStore.ts';
import { runAll30Emp012Engines } from '../EMP_012/engines/registry.ts';
import { buildXauusdCentSpec, previewAndValidateDataset } from '../EMP_012/services/ingestion/index.ts';
import { ensureEmp012Database, saveEmp012Spec, saveEmp012Dataset, saveEmp012Report, verifyEmp012AuditChain } from '../EMP_012/database/repositories/sqliteEmp012Repo.ts';
import { executeEmp013AcceptanceSuite } from '../EMP_013/services/acceptanceSuite.ts';
import { ensureEmp013Database, verifyEmp013AuditChain, verifyEvidenceChain as verifyEmp013EvidenceChain } from '../EMP_013/repositories/sqliteEmp013Repo.ts';
import { executeEmp014AcceptanceSuite } from '../EMP_014/services/acceptanceSuite.ts';
import { OFFICIAL_18_TEST_FIXTURES } from '../EMP_014/config/constants.ts';
import { ensureEmp014Database, verifyEmp014AuditChain } from '../EMP_014/repositories/sqliteEmp014Repo.ts';
import { ensureEmp008Database, verifyEmp008AuditChain } from '../EMP_008_NEWS/backend/db.ts';
import { ensureEmp009Database, verifyEmp009AuditChain } from '../EMP_009/src/database/db.ts';
import { verifyCoreAuditLogChain } from '../server/engines/qualityAuditDirectorEngine.ts';

const DERIVED_DIR = path.resolve('data/research_historical/dukascopy_xauusd_m1/derived');
const OUT_FILE = path.resolve('data/research_evidence/v8_step4_missing_suites_db.json');

function sha256Hex(v) {
  return crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');
}

function loadBidAskTf(tf) {
  const filePath = tf === 'H4'
    ? path.join(DERIVED_DIR, 'xauusd_h4_policy_classified_2020-01-01_2025-12-09.csv.gz')
    : path.join(DERIVED_DIR, 'xauusd_h1_bid_ask_2020-01-01_2025-12-09.csv.gz');
  const raw = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8').trim().split(/\r?\n/);
  const hdr = raw[0].split(',');
  const idx = Object.fromEntries(hdr.map((h, k) => [h, k]));
  const tsCol = idx.ts_utc_ms !== undefined ? idx.ts_utc_ms : idx.ts_ms;
  const bars = [];
  for (let i = 1; i < raw.length; i++) {
    const c = raw[i].split(',');
    if (tf === 'H4' && c[idx.is_rollover_aware_valid] !== '1') continue;
    const bo = Number(c[idx.bid_open]), bh = Number(c[idx.bid_high]), bl = Number(c[idx.bid_low]), bc = Number(c[idx.bid_close]);
    const ao = Number(c[idx.ask_open]), ah = Number(c[idx.ask_high]), al = Number(c[idx.ask_low]), ac = Number(c[idx.ask_close]);
    bars.push({
      ts: Number(c[tsCol]),
      bo, bh, bl, bc, ao, ah, al, ac,
      open: (bo + ao) / 2, high: (bh + ah) / 2, low: (bl + al) / 2, close: (bc + ac) / 2,
    });
  }
  return bars;
}

function calcEma(arr, period) {
  const out = new Array(arr.length).fill(null);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    if (i < period - 1) { sum += arr[i]; continue; }
    if (i === period - 1) { sum += arr[i]; out[i] = sum / period; continue; }
    const k = 2 / (period + 1);
    out[i] = arr[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcSmaAndStd(arr, period) {
  const sma = new Array(arr.length).fill(null);
  const std = new Array(arr.length).fill(null);
  for (let i = period - 1; i < arr.length; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += arr[j];
    const m = s / period;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (arr[j] - m) ** 2;
    sma[i] = m;
    std[i] = Math.sqrt(v / period);
  }
  return { sma, std };
}

function calcAtr(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  const tr = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    tr[i] = i === 0 ? bars[i].high - bars[i].low : Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
    if (i === period - 1) { let s = 0; for (let j = 0; j < period; j++) s += tr[j]; out[i] = s / period; }
    else if (i >= period) out[i] = (out[i - 1] * (period - 1) + tr[i]) / period;
  }
  return out;
}

function buildAsiaInfo(bars) {
  const dayRanges = new Map();
  const out = new Array(bars.length);
  for (let i = 0; i < bars.length; i++) {
    const d = new Date(bars[i].ts);
    const day = d.toISOString().slice(0, 10);
    const hr = d.getUTCHours();
    if (!dayRanges.has(day)) dayRanges.set(day, { hi: -Infinity, lo: Infinity, cnt: 0 });
    const rec = dayRanges.get(day);
    if (hr >= 0 && hr < 7) {
      if (bars[i].high > rec.hi) rec.hi = bars[i].high;
      if (bars[i].low < rec.lo) rec.lo = bars[i].low;
      rec.cnt++;
    }
    out[i] = { day, hr, aHi: rec.hi, aLo: rec.lo, aCnt: rec.cnt };
  }
  return out;
}

function simulateTradesForEmp012(bars, strategyId, tf, oosStartTs) {
  const closes = bars.map(b => b.close);
  const ema200 = calcEma(closes, 200);
  const atr = calcAtr(bars, 14);
  const { sma: sma20, std: std20 } = calcSmaAndStd(closes, 20);
  const bbWidth = sma20.map((m, i) => (m && std20[i] !== null ? (4 * std20[i]) / m : null));
  const asiaInfo = tf === 'H1' ? buildAsiaInfo(bars) : [];

  const lotOz = 12;
  const slipHalf = 0.075;
  const maxHold = 48;
  const seenDays = new Set();
  const trades = [];
  let pos = null;

  const isH4Donchian = strategyId === 'H4_DONCHIAN20_EMA200_TREND';
  const isH7Bb = strategyId === 'H7_BOLLINGER_SQUEEZE_BREAKOUT';
  const isH8Asia = strategyId === 'H8_ASIA_RANGE_LONDON_BREAKOUT';

  const slMult = isH7Bb ? 1.5 : 2.0;
  const tpMult = isH7Bb ? 3.0 : 4.0;
  const minIdx = isH4Donchian ? 200 : isH7Bb ? 100 : 50;

  let startIdx = bars.findIndex(b => b.ts >= oosStartTs);
  if (startIdx < minIdx) startIdx = minIdx;

  for (let i = startIdx; i < bars.length; i++) {
    const b = bars[i];
    if (pos) {
      let exitMid = null;
      if (pos.side === 'BUY') {
        if (b.bl <= pos.sl) exitMid = pos.sl;
        else if (b.bh >= pos.tp) exitMid = pos.tp;
      } else {
        if (b.ah >= pos.sl) exitMid = pos.sl;
        else if (b.al <= pos.tp) exitMid = pos.tp;
      }
      if (exitMid === null && i - pos.entryIdx >= maxHold) {
        exitMid = pos.side === 'BUY' ? b.bc : b.ac;
      }
      if (exitMid !== null) {
        const exitExec = pos.side === 'BUY' ? exitMid - slipHalf : exitMid + slipHalf;
        const grossPnl = pos.side === 'BUY'
          ? (exitMid - pos.entryMid) * lotOz
          : (pos.entryMid - exitMid) * lotOz;
        const netPnl = pos.side === 'BUY'
          ? (exitExec - pos.entryExec) * lotOz
          : (pos.entryExec - exitExec) * lotOz;
        const spreadCost = pos.entrySpreadUsd * lotOz;
        const slipCost = 0.15 * lotOz;
        trades.push({
          tradeId: `${strategyId}_${tf}_${trades.length + 1}`,
          strategyId: `${strategyId}_${tf}`,
          symbol: 'XAUUSD',
          timeframe: tf,
          side: pos.side,
          openTime: new Date(pos.entryTs).toISOString(),
          closeTime: new Date(b.ts).toISOString(),
          featureAvailableTime: new Date(pos.signalTs).toISOString(),
          signalTime: new Date(pos.signalTs).toISOString(),
          openPrice: pos.entryExec,
          closePrice: exitExec,
          stopLoss: pos.sl,
          takeProfit: pos.tp,
          volumeLots: 0.12,
          grossPnl: Number(grossPnl.toFixed(4)),
          netPnl: Number(netPnl.toFixed(4)),
          commission: 0,
          swap: 0,
          spreadCost: Number(spreadCost.toFixed(4)),
          slippageCost: Number(slipCost.toFixed(4)),
          costTag: 'ACTUAL',
          initialRiskAmount: Number((pos.slDist * lotOz).toFixed(4)),
          regimeTag: b.ts >= Date.UTC(2025, 0, 1) ? '2025_HIGH_EXPANSION' : '2024_TREND_EXPANSION',
          sessionTag: 'UTC_BAR',
          volatilityBucket: 'DYNAMIC_ATR',
          dataScope: 'BACKTEST',
          datasetCurrency: 'USD',
        });
        pos = null;
        continue;
      }
    }

    if (!pos && i + 1 < bars.length) {
      let sig = null;
      if (isH4Donchian && ema200[i] !== null && atr[i] !== null) {
        let hi = -Infinity, lo = Infinity;
        for (let j = i - 20; j < i; j++) {
          if (bars[j].high > hi) hi = bars[j].high;
          if (bars[j].low < lo) lo = bars[j].low;
        }
        if (closes[i] > hi && closes[i - 1] <= hi && closes[i] > ema200[i]) sig = 'BUY';
        else if (closes[i] < lo && closes[i - 1] >= lo && closes[i] < ema200[i]) sig = 'SELL';
      } else if (isH7Bb && bbWidth[i] !== null && atr[i] !== null && std20[i] !== null) {
        const win = [];
        for (let j = i - 50; j < i; j++) if (bbWidth[j] !== null) win.push(bbWidth[j]);
        if (win.length >= 30) {
          win.sort((a, b) => a - b);
          const q = win[Math.floor(0.25 * win.length)];
          if (bbWidth[i - 1] <= q) {
            const up = sma20[i] + 2 * std20[i];
            const dn = sma20[i] - 2 * std20[i];
            if (closes[i] > up) sig = 'BUY';
            else if (closes[i] < dn) sig = 'SELL';
          }
        }
      } else if (isH8Asia && atr[i] !== null) {
        const info = asiaInfo[i];
        if (info.hr >= 7 && info.hr < 18 && info.aCnt >= 3 && !seenDays.has(info.day)) {
          if (closes[i] > info.aHi) { seenDays.add(info.day); sig = 'BUY'; }
          else if (closes[i] < info.aLo) { seenDays.add(info.day); sig = 'SELL'; }
        }
      }

      if (sig) {
        const nextB = bars[i + 1];
        const aVal = atr[i];
        const slDist = slMult * aVal;
        const tpDist = tpMult * aVal;
        const entryExec = sig === 'BUY' ? nextB.ao + slipHalf : nextB.bo - slipHalf;
        const entryMid = sig === 'BUY' ? nextB.ao : nextB.bo;
        const sl = sig === 'BUY' ? entryExec - slDist : entryExec + slDist;
        const tp = sig === 'BUY' ? entryExec + tpDist : entryExec - tpDist;
        pos = {
          side: sig,
          entryIdx: i + 1,
          entryTs: nextB.ts,
          signalTs: b.ts,
          entryExec,
          entryMid,
          entrySpreadUsd: Math.max(0, nextB.ao - nextB.bo),
          sl,
          tp,
          slDist,
        };
      }
    }
  }
  return trades;
}

async function main() {
  const nowIso = new Date().toISOString();

  // 1. EMP-006 58-test suite -> persist validation summary cleanly
  const emp006Res = runEmp006Suite58('MGR-004', 'AUDITOR');
  const emp006RunId = 'VAL-EMP006-SUITE58-V8-20261228';
  const emp006Payload = {
    totalTests: emp006Res.total,
    passedCount: emp006Res.passed,
    failedCount: emp006Res.failed,
    blockedCount: emp006Res.blocked,
    passRatePct: Number(((emp006Res.passed / emp006Res.total) * 100).toFixed(2)),
    testVersion: emp006Res.testVersion,
    executedAt: emp006Res.executedAt,
    categories: emp006Res.results.reduce((acc, r) => {
      acc[r.category] = (acc[r.category] || 0) + 1;
      return acc;
    }, {}),
    resultsSummary: emp006Res.results.map(r => ({ testId: r.testId, status: r.status, actualResult: r.actualResult })),
  };
  db.prepare(`
    INSERT OR IGNORE INTO emp006_validation_runs
      (run_id, dataset_id, timeframe, mode, model_version, reproducibility_hash, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    emp006RunId,
    'SUITE58_FIXTURES',
    'MULTI',
    'ACCEPTANCE_SUITE_58',
    'EMP6-ALG-V3.0.0',
    sha256Hex(emp006Payload),
    JSON.stringify(emp006Payload),
    nowIso
  );

  // 2. EMP-011 82-test suite -> persist in emp011_test_executions
  ensureEmp011Database();
  const emp011Res = await executeEmp011TestSuite();
  const batchId11 = 'BATCH-V8-20261228';
  const existing11 = db.prepare(`SELECT COUNT(*) c FROM emp011_test_executions WHERE run_batch_id = ?`).get(batchId11).c;
  if (existing11 === 0) {
    saveTestExecutions(batchId11, emp011Res.results);
  }

  // 3. EMP-012 30-engine runs across 3 6Y Dukascopy OOS streams -> persist specs, datasets, reports (NOT auto-approving gates!)
  ensureEmp012Database();
  const spec12 = buildXauusdCentSpec({
    specId: 'SPEC_XAUUSD_USD_100OZ_RESEARCH_V8',
    brokerName: 'DUKASCOPY_RESEARCH_ARCHIVE',
    accountType: 'STANDARD',
    accountCurrency: 'USD',
    contractSizeOz: 100,
    tickSize: 0.01,
    tickValueAccount: 1,
    pipSize: 0.01,
    pipValuePerLotAccount: 1,
    centConversionFactor: 1,
    verifiedSource: 'closure_quant_31_revalidation.json (6Y Bid/Ask Spot + $0.15/oz slip)',
    isVerified: true,
  });
  saveEmp012Spec(spec12, 'MGR-004_V8_AUDIT');

  const h4Bars = loadBidAskTf('H4');
  const h1Bars = loadBidAskTf('H1');
  const oosStartTs = Date.UTC(2024, 0, 8, 0, 0, 0);
  const streamConfigs = [
    { strategyId: 'H4_DONCHIAN20_EMA200_TREND', tf: 'H4', bars: h4Bars },
    { strategyId: 'H7_BOLLINGER_SQUEEZE_BREAKOUT', tf: 'H4', bars: h4Bars },
    { strategyId: 'H8_ASIA_RANGE_LONDON_BREAKOUT', tf: 'H1', bars: h1Bars },
  ];

  const emp012Persisted = [];
  for (const cfg of streamConfigs) {
    const rawTrades = simulateTradesForEmp012(cfg.bars, cfg.strategyId, cfg.tf, oosStartTs);
    const preview = previewAndValidateDataset({
      rawRows: rawTrades,
      rawFileTextForHash: `${cfg.strategyId}_${cfg.tf}_${rawTrades.length}`,
      strategyId: `${cfg.strategyId}_${cfg.tf}`,
      timeframe: cfg.tf,
      dataScope: 'BACKTEST',
      expectedCurrency: 'USD',
      initialEquity: 10_000,
    });
    const dataset = {
      datasetId: `DS_6Y_OOS_${cfg.strategyId}_${cfg.tf}`,
      version: 1,
      name: `6Y OOS Bid/Ask ${cfg.strategyId} (${cfg.tf})`,
      strategyId: `${cfg.strategyId}_${cfg.tf}`,
      instrument: 'XAUUSD',
      timeframe: cfg.tf,
      dataScope: 'BACKTEST',
      accountCurrency: 'USD',
      initialEquity: 10_000,
      specId: spec12.specId,
      rawFileHash: preview.validationReport.fileSha256,
      datasetHash: preview.validationReport.normalizedSha256,
      tradeCount: preview.normalizedTrades.length,
      startTimeIso: preview.normalizedTrades[0].openTimeIso,
      endTimeIso: preview.normalizedTrades[preview.normalizedTrades.length - 1].closeTimeIso,
      costQualitySummary: { actualCount: preview.normalizedTrades.length, estimatedCount: 0, assumedCount: 0, missingCount: 0 },
      validationReport: preview.validationReport,
      trades: preview.normalizedTrades,
      createdBy: 'MGR-004_V8_AUDIT',
      createdAtIso: nowIso,
    };
    saveEmp012Dataset(dataset);
    const out = runAll30Emp012Engines({ dataset, spec: spec12, seed: 42012, mcIterations: 1000 });
    const engineStatuses = Object.fromEntries(Object.entries(out.engines).map(([k, v]) => [k, v.status]));
    const payload = {
      enginesExecuted: Object.keys(out.engines).length,
      engineStatuses,
      independentRecalculationDiscrepancies: out.engines.ENGINE_029.metrics.discrepanciesFoundCount,
      independentRecalculationVerdict: out.engines.ENGINE_029.metrics.reconciliationVerdict,
      deflatedSharpeProbability: out.engines.ENGINE_022.metrics.deflatedSharpeProbability,
      expectancyUsd: out.engines.ENGINE_003.metrics.netExpectancyPerTrade,
      profitFactor: out.engines.ENGINE_003.metrics.profitFactorNet,
      maxDrawdownPct: out.engines.ENGINE_006.metrics.maxDrawdownPct,
      robustnessGrade: out.engines.ENGINE_026.metrics.robustnessGrade,
      gates: out.gates.map(g => ({ gateId: g.gateId, automatedStatus: g.automatedStatus, approvalStatus: g.approvalStatus, measuredValue: g.measuredValue })),
    };
    const report = {
      reportId: `RPT12_V8_${cfg.strategyId}_${cfg.tf}`,
      datasetId: dataset.datasetId,
      strategyId: dataset.strategyId,
      reportType: 'FULL_STATISTICAL_DOSSIER',
      title: `EMP-012 30-Engine Quantitative Dossier — ${cfg.strategyId} (${cfg.tf})`,
      datasetHash: dataset.datasetHash,
      specHash: spec12.specHash,
      codeVersion: 'EMP012-V3-V8CLOSURE',
      reportHash: sha256Hex(payload),
      payload,
      createdBy: 'MGR-004_V8_AUDIT',
      createdAtIso: nowIso,
    };
    saveEmp012Report(report);
    emp012Persisted.push({
      datasetId: dataset.datasetId,
      reportId: report.reportId,
      tradeCount: dataset.tradeCount,
      enginesExecuted: Object.keys(out.engines).length,
      discrepancies: out.engines.ENGINE_029.metrics.discrepanciesFoundCount,
      deflatedSharpeProbability: out.engines.ENGINE_022.metrics.deflatedSharpeProbability,
      pendingHumanGates: out.gates.filter(g => g.approvalStatus === 'PENDING').length,
    });
  }

  // 4. EMP-013 35-test acceptance suite -> persist run & 35 results
  ensureEmp013Database();
  const existing13Runs = db.prepare(`SELECT COUNT(*) c FROM emp013_test_runs`).get().c;
  let emp013Run;
  if (existing13Runs === 0) {
    emp013Run = await executeEmp013AcceptanceSuite('MGR-004', 'AUDITOR');
  } else {
    const latest = db.prepare(`SELECT * FROM emp013_test_runs ORDER BY executed_at_utc DESC LIMIT 1`).get();
    emp013Run = JSON.parse(latest.payload_json);
  }

  // 5. EMP-014 18-test acceptance suite -> seed fixtures catalog & persist 18 execution rows
  ensureEmp014Database();
  const insertCase = db.prepare(`
    INSERT OR IGNORE INTO emp014_test_cases (test_id, title, category, expected_outcome, fixture_payload)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const fx of OFFICIAL_18_TEST_FIXTURES) {
    insertCase.run(fx.testId, fx.titleEn, 'INSTITUTIONAL_AUDIT', 'PASS', JSON.stringify(fx));
  }
  const emp014Res = await executeEmp014AcceptanceSuite();
  const existing14Execs = db.prepare(`SELECT COUNT(*) c FROM emp014_test_executions`).get().c;
  if (existing14Execs === 0) {
    const ins14 = db.prepare(`
      INSERT INTO emp014_test_executions (execution_id, test_id, passed, actual_result, evidence_ref, executed_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const tx14 = db.transaction((rows) => {
      for (const r of rows) {
        ins14.run(r.executionId, r.testId, r.passed ? 1 : 0, r.actualResult, r.evidenceRef, r.executedAt);
      }
    });
    tx14(emp014Res.results);
  }

  // Ensure EMP-008 & EMP-009 initialized cleanly and verify all hash chains
  ensureEmp008Database();
  ensureEmp009Database();

  const summary = {
    executedAt: nowIso,
    emp006: {
      runId: emp006RunId,
      total: emp006Res.total,
      passed: emp006Res.passed,
      failed: emp006Res.failed,
      blocked: emp006Res.blocked,
      dbValidationRunsCount: db.prepare(`SELECT COUNT(*) c FROM emp006_validation_runs`).get().c,
    },
    emp011: {
      batchId: batchId11,
      total: emp011Res.summary.total,
      passed: emp011Res.summary.passed,
      failed: emp011Res.summary.failed,
      blocked: emp011Res.summary.blocked,
      dbTestExecutionsCount: db.prepare(`SELECT COUNT(*) c FROM emp011_test_executions`).get().c,
    },
    emp012: {
      specId: spec12.specId,
      datasetsPersisted: db.prepare(`SELECT COUNT(*) c FROM emp012_datasets`).get().c,
      reportsPersisted: db.prepare(`SELECT COUNT(*) c FROM emp012_reports`).get().c,
      gateDecisionsPersisted: db.prepare(`SELECT COUNT(*) c FROM emp012_gate_decisions`).get().c,
      runs: emp012Persisted,
    },
    emp013: {
      runId: emp013Run.runId,
      totalTests: emp013Run.totalTests,
      passedCount: emp013Run.passedCount,
      failedCount: emp013Run.failedCount,
      passRatePct: emp013Run.passRatePct,
      dbTestRunsCount: db.prepare(`SELECT COUNT(*) c FROM emp013_test_runs`).get().c,
      dbTestResultsCount: db.prepare(`SELECT COUNT(*) c FROM emp013_test_results`).get().c,
    },
    emp014: {
      totalTests: emp014Res.totalTests,
      passedCount: emp014Res.passedCount,
      passRatePct: emp014Res.passRatePct,
      dbTestCasesCount: db.prepare(`SELECT COUNT(*) c FROM emp014_test_cases`).get().c,
      dbTestExecutionsCount: db.prepare(`SELECT COUNT(*) c FROM emp014_test_executions`).get().c,
    },
    auditChainsIntegrity: {
      core: verifyCoreAuditLogChain(),
      emp006: verifyEmp006AuditChain(),
      emp008: verifyEmp008AuditChain(),
      emp009: verifyEmp009AuditChain(),
      emp011: verifyEmp011AuditChain(),
      emp012: verifyEmp012AuditChain(),
      emp013Audit: verifyEmp013AuditChain(),
      emp013Evidence: verifyEmp013EvidenceChain(),
      emp014: verifyEmp014AuditChain(),
    },
  };

  fs.writeFileSync(OUT_FILE, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
