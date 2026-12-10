# EMP-006 Data Dictionary

- **XAUUSD Candle**: `index`, `tsMs`, `utcIso`, `nyDate`, `nyHour`, `nyIsDst`, `session` (`ASIA|LONDON|NY_AM|NY_PM|ROLLOVER`), `open`, `high`, `low`, `close`, `volume` (non-exchange tick count), `bid`, `ask`, `spread = ask - bid`, `atr`, `sourceId`, `feedDomain` (`SPOT_XAUUSD|COMEX_FUTURES`), `priceBasis` (`BID_ASK_MID|OHLC_PROXY`).
- **Liquidity Level**: `levelId`, `levelType`, `side`, `scope`, `price`, `epsilonUsed`, `originReferenceIds`, `creationBarIndex`, `confirmationBarIndex`, `availabilityBarIndex`, `expiryBarIndex`, `status`.
- **Liquidity Event**: `eventId`, `eventCategory` (`SWEEP|BREAKOUT|FAILED_BREAKOUT|RECLAIM|REJECTION|REPEATED_SWEEP|OVERLAP|INTRABAR_AMBIGUOUS`), `state` (`OBSERVED|CANDIDATE|CONFIRMED|INVALIDATED|EXPIRED|UNVERIFIABLE`), `bslDepth`, `sslDepth`, `normalizedDepth`, `intrabarAmbiguous`.
