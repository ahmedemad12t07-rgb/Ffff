import { EMP007_MODEL_VERSION } from '../db.ts';
import type { Emp007EngineDescriptor, TradeDirection } from '../types.ts';
import { buildEngineResult, getDirectionSign } from './engineHelpers.ts';

export interface BreakEvenInput {
  direction: TradeDirection;
  entryPrice: number;
  currentStopPrice: number;
  favorablePrice: number;
  r0: number;
  triggerAtR: number;
  mode: 'PRICE_BE' | 'COMMISSION_ADJUSTED_BE' | 'NET_BE';
  commissionPerLotUsd: number;
  estimatedSlippagePrice: number;
  contractSize: number;
  lots: number;
}

export interface BreakEvenOutput {
  triggered: boolean;
  mode: 'PRICE_BE' | 'COMMISSION_ADJUSTED_BE' | 'NET_BE';
  priceBreakEven: number;
  commissionAdjustedBreakEven: number;
  netBreakEven: number;
  selectedStopPrice: number;
}

export const E18BreakEvenEngine: Emp007EngineDescriptor<BreakEvenInput, BreakEvenOutput> = {
  engineId: 'E18_BREAK_EVEN',
  engineCode: '18',
  unit: 'UNIT_C_TRADE_MGMT',
  engineName: '18 Break-Even Engine',
  version: EMP007_MODEL_VERSION,
  description: 'Distinguishes Price BE, Commission-Adjusted BE, and Net BE (with slippage buffer), activating only after triggerAtR.',
  inputSchema: { direction: 'LONG|SHORT', entryPrice: 'number', currentStopPrice: 'number', favorablePrice: 'number', r0: 'number', triggerAtR: 'number', mode: 'PRICE_BE|COMMISSION_ADJUSTED_BE|NET_BE', commissionPerLotUsd: 'number', estimatedSlippagePrice: 'number', contractSize: 'number', lots: 'number' },
  validationRules: ['r0 > 0', 'contractSize > 0', 'lots > 0'],
  outputSchema: { triggered: 'boolean', mode: 'string', priceBreakEven: 'number', commissionAdjustedBreakEven: 'number', netBreakEven: 'number', selectedStopPrice: 'number' },
  errorStates: ['ERR_INVALID_BE_INPUT'],
  testCoverage: ['T18'],
  dependencies: ['InstrumentSpecification'],
  validateInput(input) {
    if (input.r0 <= 0 || input.contractSize <= 0 || input.lots <= 0) {
      return [{ code: 'ERR_INVALID_BE_INPUT', field: 'contractSize', message: 'Require positive r0, contractSize, lots.', severity: 'ERROR' }];
    }
    return [];
  },
  process(input) {
    const issues = this.validateInput(input);
    if (issues.length > 0) return buildEngineResult(this, 'REJECTED', null, issues);
    const d = getDirectionSign(input.direction);
    const commOffsetPrice = input.commissionPerLotUsd / input.contractSize;
    const priceBreakEven = Number(input.entryPrice.toFixed(3));
    const commissionAdjustedBreakEven = Number((input.entryPrice + d * commOffsetPrice).toFixed(3));
    const netBreakEven = Number((input.entryPrice + d * (commOffsetPrice + input.estimatedSlippagePrice)).toFixed(3));

    const favR = (d * (input.favorablePrice - input.entryPrice)) / input.r0;
    const triggered = favR >= input.triggerAtR;
    const targetLevel =
      input.mode === 'PRICE_BE'
        ? priceBreakEven
        : input.mode === 'COMMISSION_ADJUSTED_BE'
        ? commissionAdjustedBreakEven
        : netBreakEven;

    const betterThanCurrent =
      input.direction === 'LONG' ? targetLevel > input.currentStopPrice : targetLevel < input.currentStopPrice;
    const selectedStopPrice = triggered && betterThanCurrent ? targetLevel : input.currentStopPrice;

    return buildEngineResult(this, 'EXECUTED', {
      triggered,
      mode: input.mode,
      priceBreakEven,
      commissionAdjustedBreakEven,
      netBreakEven,
      selectedStopPrice,
    });
  },
};
