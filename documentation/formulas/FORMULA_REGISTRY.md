# EMP-004 Formula Registry Specification (`FML-1.0.0`)

All production TypeScript implementations reside in `/emp004/src/quant-core/indicators/mathCore.ts` and are parity-checked against `/emp004/python-reference/formulas/indicators.py`.

| Formula ID | Name | Warmup | Initialization & Edge Case Policy |
|---|---|---|---|
| `FML-SMA` | Simple Moving Average (`n=20`) | `n` | Arithmetic mean over latest `n` closed bars; `null` on warmup or non-finite inputs. |
| `FML-EMA` | Exponential Moving Average (`n=20`) | `n` | `alpha = 2/(n+1)`; seeded at index `n-1` with `SMA(n)`. |
| `FML-WMA` | Weighted Moving Average (`n=20`) | `n` | Weights `1..n` normalized by `n*(n+1)/2`. |
| `FML-HMA` | Hull Moving Average (`n=16`) | `n + roundHalfUp(sqrt(n)) - 1` | `halfPeriod = max(1, floor(n/2))`; `sqrtPeriod = max(1, floor(sqrt(n)+0.5))`. |
| `FML-RSI` | Wilder RSI (`n=14`) | `n+1` closes | Initial avg gain/loss = SMA of first `n` diffs; `avgLoss=0 & avgGain>0 -> 100`; `both=0 -> UNDEFINED_FLAT (null)`. |
| `FML-MACD` | MACD (`12/26/9`) | `slow + signal - 1` | `EMA(12) - EMA(26)`; Signal = `EMA(MACD, 9)` seeded on 9th valid MACD value. |
| `FML-STOCH` | Stochastic (`14,3`) | `kPeriod` | `%K = 100*(C-LL)/(HH-LL)`; `HH == LL -> state=RANGE_ZERO, k=null`. |
| `FML-STOCHRSI` | Stochastic RSI (`14,14`) | `28` | Stochastic over completed Wilder RSI14 values; zero range returns `RANGE_ZERO`. |
| `FML-ROC` / `FML-MOM` | ROC (`10`) & Momentum (`10`) | `n+1` | `ROC = 100*(C_t/C_{t-n} - 1)`; `MOM = C_t - C_{t-n}`. |
| `FML-ADX` | DMI / ADX (`14`) | `2*n` closes (`idx 2n-1 = 27`) | `+DM/-DM/TR` from index 1; Wilder sums smoothed at `n`; `ADX` initialized as `SMA(DX[n..2n-1])` at `2n-1`. |
| `FML-TR` / `FML-ATR` | True Range & Wilder ATR (`14`) | `1` / `14` | `TR[0]=H-L`; `ATR[n-1]=SMA(TR[0..n-1])`; recursive Wilder thereafter. |
| `FML-HV` | Historical Volatility (`20`) | `21` | `std(logReturns, ddof=1) * sqrt(252 * barsPerDay)`: `M15=24192`, `H1=6048`, `H4=1512`. |
| `FML-RV` | Realized Volatility (`20`) | `21` | `sqrt(sum(r_i^2))` over rolling window. |
| `FML-BB` | Bollinger Bands (`20,2`) | `20` | `Middle=SMA(20)`, `StdDev(ddof=0)` population standard deviation convention. |
| `FML-KC` | Keltner Channels (`20,14,1.5`) | `20` | `Middle=EMA(20)`, bands `EMA(20) +/- 1.5*ATR(14)`. |
| `FML-DC` | Donchian Prior (`20`) | `21` | Max High / Min Low over strictly prior `[t-n..t-1]`; never includes current candle `t`. |
| `FML-STATS` | Statistical Features (`20`) | `20` | Explicit `ddof=0|1`; `Z-Score = UNDEFINED` when `std == 0`; median, MAD, quantiles, skew, excess kurtosis, lag-1 autocorr. |
