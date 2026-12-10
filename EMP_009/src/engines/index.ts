/**
 * EMP-009 Official 20-Engine Registry & Execution Orchestrator
 * HARD GOVERNANCE RULE: Official Engine Count MUST equal EXACTLY 20 (ENGINE-001 .. ENGINE-020).
 */
import type { Emp009EngineId, EngineExecutionResult } from '../core/types.ts';
import { createEngineContext } from './engineHelpers.ts';
import { runEngine001 } from './engine-001/index.ts';
import { runEngine002 } from './engine-002/index.ts';
import { runEngine003 } from './engine-003/index.ts';
import { runEngine004 } from './engine-004/index.ts';
import { runEngine005 } from './engine-005/index.ts';
import { runEngine006 } from './engine-006/index.ts';
import { runEngine007 } from './engine-007/index.ts';
import { runEngine008 } from './engine-008/index.ts';
import { runEngine009 } from './engine-009/index.ts';
import { runEngine010 } from './engine-010/index.ts';
import { runEngine011 } from './engine-011/index.ts';
import { runEngine012 } from './engine-012/index.ts';
import { runEngine013 } from './engine-013/index.ts';
import { runEngine014 } from './engine-014/index.ts';
import { runEngine015 } from './engine-015/index.ts';
import { runEngine016 } from './engine-016/index.ts';
import { runEngine017 } from './engine-017/index.ts';
import { runEngine018 } from './engine-018/index.ts';
import { runEngine019 } from './engine-019/index.ts';
import { runEngine020 } from './engine-020/index.ts';

export interface Emp009EngineDescriptor {
  engineId: Emp009EngineId;
  name: string;
  domain: string;
  run: (ctx: ReturnType<typeof createEngineContext>) => EngineExecutionResult;
}

export const EMP009_ENGINE_CATALOG: ReadonlyArray<Emp009EngineDescriptor> = [
  { engineId: 'ENGINE-001', name: 'Federal Reserve Intelligence', domain: 'MONETARY_POLICY_US', run: runEngine001 },
  { engineId: 'ENGINE-002', name: 'Interest Rate Intelligence', domain: 'TREASURY_YIELD_CURVE', run: runEngine002 },
  { engineId: 'ENGINE-003', name: 'Real Yield Intelligence', domain: 'REAL_YIELDS_TIPS', run: runEngine003 },
  { engineId: 'ENGINE-004', name: 'US Dollar Intelligence', domain: 'US_DOLLAR_FX', run: runEngine004 },
  { engineId: 'ENGINE-005', name: 'Inflation Intelligence', domain: 'INFLATION_DYNAMICS', run: runEngine005 },
  { engineId: 'ENGINE-006', name: 'Employment Intelligence', domain: 'US_LABOR_MARKET', run: runEngine006 },
  { engineId: 'ENGINE-007', name: 'Economic Growth Intelligence', domain: 'MACRO_GROWTH_CYCLE', run: runEngine007 },
  { engineId: 'ENGINE-008', name: 'Financial Conditions Intelligence', domain: 'FINANCIAL_CONDITIONS', run: runEngine008 },
  { engineId: 'ENGINE-009', name: 'Central Bank Gold Demand Intelligence', domain: 'SOVEREIGN_RESERVES_GOLD', run: runEngine009 },
  { engineId: 'ENGINE-010', name: 'Investment Flow Intelligence', domain: 'GOLD_ETF_FLOWS', run: runEngine010 },
  { engineId: 'ENGINE-011', name: 'COT Positioning Intelligence', domain: 'CFTC_FUTURES_POSITIONING', run: runEngine011 },
  { engineId: 'ENGINE-012', name: 'Gold Supply & Demand Intelligence', domain: 'STRUCTURAL_FUNDAMENTALS', run: runEngine012 },
  { engineId: 'ENGINE-013', name: 'Global Monetary Policy Intelligence', domain: 'GLOBAL_CENTRAL_BANKS', run: runEngine013 },
  { engineId: 'ENGINE-014', name: 'Geopolitical Transmission Intelligence', domain: 'GEOPOLITICAL_RISK', run: runEngine014 },
  { engineId: 'ENGINE-015', name: 'Cross-Asset Intelligence', domain: 'CROSS_ASSET_CORRELATION', run: runEngine015 },
  { engineId: 'ENGINE-016', name: 'Economic Surprise Intelligence', domain: 'SURPRISE_NORMALIZATION', run: runEngine016 },
  { engineId: 'ENGINE-017', name: 'Quantitative Macro Regime Intelligence', domain: 'QUANT_MACRO_REGIME', run: runEngine017 },
  { engineId: 'ENGINE-018', name: 'Macro Scenario Intelligence', domain: 'SCENARIO_ANALYSIS', run: runEngine018 },
  { engineId: 'ENGINE-019', name: 'Macro-to-Gold Transmission & Event Attribution', domain: 'CAUSAL_TRANSMISSION_XAUUSD', run: runEngine019 },
  { engineId: 'ENGINE-020', name: 'Macroeconomic Audit & Intelligence Reporting', domain: 'GOVERNANCE_AUDIT_REPORTING', run: runEngine020 },
];

if (EMP009_ENGINE_CATALOG.length !== 20) {
  throw new Error(`GOVERNANCE_FATAL: EMP-009 requires EXACTLY 20 engines, found ${EMP009_ENGINE_CATALOG.length}`);
}

export function listEmp009EngineCatalog() {
  return EMP009_ENGINE_CATALOG.map(({ engineId, name, domain }) => ({ engineId, name, domain }));
}

export function runEmp009EngineById(engineId: Emp009EngineId, asOfIso?: string): EngineExecutionResult {
  const entry = EMP009_ENGINE_CATALOG.find((e) => e.engineId === engineId);
  if (!entry) {
    throw new Error(`Unknown EMP-009 engineId: ${engineId}`);
  }
  const ctx = createEngineContext(asOfIso);
  return entry.run(ctx);
}

export function runAll20Emp009Engines(asOfIso?: string): EngineExecutionResult[] {
  const ctx = createEngineContext(asOfIso);
  return EMP009_ENGINE_CATALOG.map((e) => e.run(ctx));
}
