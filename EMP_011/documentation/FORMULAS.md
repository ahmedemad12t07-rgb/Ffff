# EMP-011 Deterministic Financial Formulas (`FORMULAS.md`)

All 28 formulas (`F-001`..`F-028`) execute strictly in `EMP_011/core/formulas/index.ts` using `Decimal.js` (precision=28, `ROUND_DOWN`).

- **F-001**: `Risk_Amount = Risk_Base * (Risk_Percentage / 100)`
- **F-002**: `Normalized_Capital = Raw_Account_Amount / Money_Scale`
- **F-003**: `Base_Currency_Equiv = Normalized_Capital` (scaled via `Currency_Rate` if cross-currency)
- **F-004**: `Stop_Distance_Price = |Entry_Price - Stop_Loss_Price|`
- **F-005**: `Tick_Count = Stop_Distance_Price / Tick_Size`
- **F-006**: `Loss_Per_Lot = Tick_Count * Tick_Value_Account_Currency`
- **F-007**: `Raw_Position_Volume = Risk_Budget / (Stop_Loss_Per_Lot + Effective_Spread_Cost + Slippage_Cost + Commission_Per_Lot + Swap_Cost)`
- **F-008**: `Final_Volume = floor(Raw_Volume / Volume_Step) * Volume_Step` (clamped by `Max_Volume`, rejected if `< Min_Volume`; discrete solver used for `FIXED_PER_TRADE`/`TIERED`)
- **F-009**: `Recalculated_Risk = Final_Volume * Total_Loss_Per_Lot`
- **F-010**: `Target_Distance = |Take_Profit_Price - Entry_Price|`
- **F-011**: `RR_Ratio = Net_Target_Reward / Net_Stop_Loss`
- **F-012**: `Daily_Drawdown_Pct = ((Daily_Starting_Equity - Current_Equity) / Daily_Starting_Equity) * 100` (clamped `[0, 100]`)
- **F-013**: `Total_Drawdown_Pct = ((Peak_Equity - Current_Equity) / Peak_Equity) * 100`
- **F-014**: `Required_Margin = (Contract_Size * Entry_Price * Volume) / Leverage` (or `FIXED_PER_LOT` / `PERCENTAGE`)
- **F-015**: `Post_Trade_Used_Margin = Current_Used_Margin + New_Position_Required_Margin`
- **F-016**: `Post_Trade_Free_Margin = Equity - Post_Trade_Used_Margin`
- **F-017**: `Margin_Level_Pct = (Equity / Used_Margin) * 100` (`Infinity` if `Used_Margin == 0`)
- **F-018**: `Margin_Utilization_Pct = (Used_Margin / Equity) * 100`
- **F-019**: `Total_Trading_Cost = Effective_Spread_Cost + Commission_Cost + Slippage_Cost + Swap_Cost` (zero double-counting flag enforced)
- **F-020**: `Converted_Amount = Amount * Rate` (`DIRECT_MULTIPLY`) or `Amount / Rate` (`INVERSE_DIVIDE`)
- **F-021**: `Total_Open_Risk = Open_Positions_Risk + Pending_Orders_Risk + Proposed_Trade_Risk`
- **F-022**: `Expectancy_R = (Win_Rate * Avg_Win_R) - (Loss_Rate * Avg_Loss_R) - Avg_Cost_R`
- **F-023**: `Ruin_Probability_Pct = (Ruined_Paths / Total_Paths) * 100`
- **F-024**: `Gross_Exposure_Base = sum(Volume * Contract_Size * Price)`
- **F-025**: `Portfolio_Concentration_Pct = (Instrument_Risk / Max_Open_Risk_Budget) * 100`
- **F-026**: `Effective_Correlated_Risk = Primary_Risk + (Secondary_Risk * Correlation_Amplifier)`
- **F-027**: `Net_Reward_After_Costs = Gross_Reward - Total_Trading_Cost`
- **F-028**: `Post_Shock_Equity = Current_Equity - Shock_Loss`
