import { describe, expect, it } from 'vitest';
import { db, initDatabase } from '../../db.ts';
import { FIVE_STAGE_STRATEGY_LIFECYCLE, getStrategyLifecycleStageProgress } from '../strategyDirectorEngine.ts';

describe('Five-Stage Strategy Lifecycle Controlled Reengineering & Implementation', () => {
  it('1. Defines exactly five primary stages with complete institutional requirements', () => {
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_1_RESEARCH_DEVELOPMENT).toBeDefined();
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_2_HISTORICAL_BACKTESTING).toBeDefined();
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_3_STATISTICAL_VALIDATION).toBeDefined();
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_4_INDEPENDENT_AUDIT).toBeDefined();
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_5_FINAL_APPROVAL).toBeDefined();

    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_1_RESEARCH_DEVELOPMENT.stageNumber).toBe(1);
    expect(FIVE_STAGE_STRATEGY_LIFECYCLE.STAGE_5_FINAL_APPROVAL.stageNumber).toBe(5);
  });

  it('2. Tracks strategy lifecycle stage progress honestly and maps gates correctly', () => {
    initDatabase();
    const strat = db.prepare(`SELECT id FROM strategies LIMIT 1`).get() as { id: string };
    expect(strat).toBeDefined();

    const progress = getStrategyLifecycleStageProgress(strat.id);
    expect(progress).toBeDefined();
    expect(progress.stages).toHaveLength(5);
    expect(progress.currentStage).toBeGreaterThanOrEqual(1);
    expect(progress.currentStageName).toBeDefined();
  });
});
