import { EMP007_MODEL_VERSION } from '../db.ts';
import type { CostAccountingBasis, Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult } from './engineHelpers.ts';

export interface BidAskSpreadInput {
  bidPrice: number;
  spreadPrice: number;
  direction: TradeDirection;
  action: 'ENTRY' | 'EXIT';
  lots: number;
  contractSize: number;
  costBasis: CostAccountingBasis;
}

export interface BidAskSpreadOutput {
  askPrice: number;
  bidPrice: number;
  executionPrice: number;
  sideUsed: 'ASK' | 'BID';
  spreadCostUsd: number;
  explicitSpreadChargedUsd: number;
  doubleCountPrevented: boolean;
}

export const E23BidAskSpreadEngine: Emp007EngineDescriptor<BidAskSpreadInput, BidAskSpreadOutput> = {
  engineId: 'E23_BID_ASK_SPREAD',
  engineCode: '23',
  unit: 'UNIT_D_EXECUTION_SIM',
  engineName: '23 Bid/Ask & Spread Pricing Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Enforces LONG Entry=Ask/Exit=Bid and SHORT Entry=Bid/Exit=Ask with strict zero-double-counting ledger accounting.',
  inputSchema: { bidPrice: 'number', spreadPrice: 'number', direction: 'LONG|SHORT', action: 'ENTRY|EXIT', lots: 'number', contractSize: 'number', costBasis: 'EMBEDDED_IN_BID_ASK|SEPARATE_CHARGE' },
  validationRules: ['bidPrice > 0', 'spreadPrice >= 0', 'lots > 0', 'contractSize > 0'],
  outputSchema: { askPrice: 'number', bidPrice: 'number', executionPrice: 'number', sideUsed: 'ASK|BID', spreadCostUsd: 'number', explicitSpreadChargedUsd: 'number', doubleCountPrevented: 'boolean' },
  errorStates: ['ERR_INVALID_QUOTE_PRICING'],
  testCoverage: ['T23', 'T26'],
  dependencies: ['InstrumentSpecification'],
  validateInput(input) {
    if (!Number.isFinite(input.bidPrice) || input.bidPrice <= 0 || input.spreadPrice < 0 || input.lots <= 0 || input.contractSize <= 0) {
      return [{ code: 'ERR_INVALID_QUOTE_PRICING', field: 'bidPrice', message: 'Require valid bidPrice > 0, spread >= 0, lots > 0.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const askPrice = Number((input.bidPrice + input.spreadPrice).toFixed(3));
    const useAsk =
      (input.direction === 'LONG' && input.action === 'ENTRY') ||
      (input.direction === 'SHORT' && input.action === 'EXIT');
    const executionPrice = useAsk ? askPrice : Number(input.bidPrice.toFixed(3));
    const spreadCostUsd = Number((input.spreadPrice * input.lots * input.contractSize).toFixed(2));
    const explicitSpreadChargedUsd = input.costBasis === 'EMBEDDED_IN_BID_ASK' ? 0 : spreadCostUsd;
    return buildEngineResult(this, 'EXECUTED', {
      askPrice,
      bidPrice: Number(input.bidPrice.toFixed(3)),
      executionPrice,
      sideUsed: useAsk ? 'ASK' : 'BID',
      spreadCostUsd,
      explicitSpreadChargedUsd,
      doubleCountPrevented: true,
    });
  },
};
