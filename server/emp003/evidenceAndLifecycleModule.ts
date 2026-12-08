import crypto from 'crypto';
import type {
  Emp003BreakoutRecord,
  Emp003Candle,
  Emp003EvidenceClass,
  Emp003EvidenceVector,
  Emp003ReactionRecord,
  Emp003ReactionState,
  Emp003RetestRecord,
  Emp003SystemConfig,
  Emp003ZoneLifecycle,
  Emp003ZoneRecord,
} from './types.ts';
import { computeZoneDistance } from './discoveryAndGeometryModule.ts';

function isSupplySide(z: Emp003ZoneRecord): boolean {
  return z.type === 'RESISTANCE' || z.type === 'SUPPLY_RBD' || z.type === 'SUPPLY_DBD';
}

function barTouchedZone(c: Emp003Candle, z: Emp003ZoneRecord): boolean {
  return c.low <= z.upper_boundary && c.high >= z.lower_boundary;
}

/**
 * Units 3, 4 & 5:
 * - Independent Reaction State Machine (OUTSIDE_ZONE -> APPROACH_DETECTED -> ZONE_ENTRY -> ACTIVE_EPISODE -> ZONE_EXIT -> SEPARATION_QUALIFICATION -> NEW_APPROACH_ELIGIBLE)
 * - Age, Freshness & Mitigation separation (touch != consumption)
 * - Breakout (2 consecutive closes beyond boundary + margin), Failed Breakout, Retest (must reference breakout_id), Invalidation (never deleted)
 * - Acceptance & Rejection metrics (Time Inside, Closes Inside, Penetration Depth, Return Speed, Rejection Distance, Follow-Through; wick alone never strong rejection)
 * - 8-Component Evidence Vector E(Z) = [R, D, F, A, P, V, S, Q] (no arbitrary manual weights)
 */
export function evaluateZonesLifecycleReactionsAndBreakouts(
  zones: Emp003ZoneRecord[],
  candles: Emp003Candle[],
  cfg: Emp003SystemConfig,
  options?: { analysisTimeMs?: number }
): {
  updatedZones: Emp003ZoneRecord[];
  reactions: Emp003ReactionRecord[];
  breakouts: Emp003BreakoutRecord[];
  retests: Emp003RetestRecord[];
} {
  const analysisTimeMs = options?.analysisTimeMs ?? Infinity;
  const eligible = candles.filter(
    (c) => c.data_status === 'FINAL' && Date.parse(c.candle_close_time) <= analysisTimeMs
  );
  if (eligible.length === 0) {
    return { updatedZones: zones, reactions: [], breakouts: [], retests: [] };
  }

  const reactions: Emp003ReactionRecord[] = [];
  const breakouts: Emp003BreakoutRecord[] = [];
  const retests: Emp003RetestRecord[] = [];
  const updatedZones: Emp003ZoneRecord[] = [];

  for (const zone of zones) {
    if (zone.lifecycle_state === 'REJECTED_CANDIDATE' || zone.lifecycle_state === 'MERGED_INTO_CLUSTER') {
      updatedZones.push(zone);
      continue;
    }

    const supplySide = isSupplySide(zone);
    const knownMs = Date.parse(zone.known_at_time);
    const startIdx = eligible.findIndex((c) => Date.parse(c.candle_close_time) > knownMs);

    if (startIdx < 0) {
      updatedZones.push({
        ...zone,
        age_bars: 0,
        evidence_classification: zone.contextual_only ? 'INSUFFICIENT DATA' : zone.evidence_classification,
      });
      continue;
    }

    const zReactions: Emp003ReactionRecord[] = [];
    const zBreakouts: Emp003BreakoutRecord[] = [];
    const zRetests: Emp003RetestRecord[] = [];

    // 7-State Independent Reaction FSM tracking
    let fsmState: Emp003ReactionState = 'OUTSIDE_ZONE';
    let outsideConsecutive = 0;
    let activeEpisode: {
      entryIdx: number;
      entryTime: string;
      entryPrice: number;
      approachDir: 'FROM_ABOVE' | 'FROM_BELOW';
      maxPenetration: number;
      candlesInside: number;
      closesInside: number;
      mfe: number;
      mae: number;
      candleIds: string[];
      path: Emp003ReactionState[];
      hitReaction: boolean;
      hitInvalidation: boolean;
    } | null = null;

    // Breakout / Retest / Invalidation tracking
    let invalidated = false;
    let consecutiveBeyond = 0;
    let activeBreakout: Emp003BreakoutRecord | null = null;
    let roleReversed = false;

    for (let i = startIdx; i < eligible.length; i++) {
      const c = eligible[i];
      const prev = i > 0 ? eligible[i - 1] : c;
      const atr = c.atr_14 ?? zone.atr_at_creation;
      const dist = computeZoneDistance(c.close, zone.lower_boundary, zone.upper_boundary, atr);
      const touched = barTouchedZone(c, zone);

      // 1. Check Invalidation Boundary strictly
      const breachedInvalidation = supplySide
        ? c.close > zone.invalidation_boundary
        : c.close < zone.invalidation_boundary;

      if (breachedInvalidation) {
        invalidated = true;
      }

      // 2. Breakout State Machine (2 consecutive completed closes beyond boundary + margin)
      const margin = cfg.breakoutMarginAtr * atr;
      const closedBeyond = supplySide
        ? c.close > zone.upper_boundary + margin
        : c.close < zone.lower_boundary - margin;

      if (closedBeyond) {
        consecutiveBeyond++;
        if (!activeBreakout) {
          activeBreakout = {
            breakout_id: `E3BRK-${zone.zone_id.slice(-8)}-${c.ts_ms}`,
            zone_id: zone.zone_id,
            dataset_id: zone.dataset_id,
            timeframe: zone.timeframe,
            direction: supplySide ? 'UPSIDE' : 'DOWNSIDE',
            state: consecutiveBeyond >= cfg.breakoutConsecutiveCloses ? 'CONFIRMED_BREAKOUT' : 'INITIAL_BREAKOUT',
            initial_breakout_time: c.candle_close_time,
            confirmation_time: consecutiveBeyond >= cfg.breakoutConsecutiveCloses ? c.candle_close_time : null,
            consecutive_closes_beyond: consecutiveBeyond,
            volatility_margin_atr: cfg.breakoutMarginAtr,
            failed_within_horizon: false,
            role_reversed: false,
            candle_ids: [c.candle_id],
            version: '1.0.0',
          };
          zBreakouts.push(activeBreakout);
        } else {
          activeBreakout.consecutive_closes_beyond = Math.max(activeBreakout.consecutive_closes_beyond, consecutiveBeyond);
          activeBreakout.candle_ids.push(c.candle_id);
          if (
            activeBreakout.state === 'INITIAL_BREAKOUT' &&
            consecutiveBeyond >= cfg.breakoutConsecutiveCloses
          ) {
            activeBreakout.state = 'CONFIRMED_BREAKOUT';
            activeBreakout.confirmation_time = c.candle_close_time;
          } else if (activeBreakout.state === 'CONFIRMED_BREAKOUT' && consecutiveBeyond >= cfg.breakoutConsecutiveCloses + 2) {
            activeBreakout.state = 'ACCEPTED_BEYOND_ZONE';
          }
        }
      } else {
        const returnedInside = supplySide
          ? c.close < zone.upper_boundary && c.close >= zone.lower_boundary
          : c.close > zone.lower_boundary && c.close <= zone.upper_boundary;

        if (activeBreakout && !activeBreakout.failed_within_horizon && activeBreakout.state === 'INITIAL_BREAKOUT' && returnedInside) {
          activeBreakout.state = 'FAILED_BREAKOUT';
          activeBreakout.failed_within_horizon = true;
          activeBreakout.candle_ids.push(c.candle_id);
        }
        consecutiveBeyond = 0;
      }

      // Check qualifying Retest on bars AFTER confirmation if price touches the broken zone
      if (
        activeBreakout &&
        !activeBreakout.failed_within_horizon &&
        (activeBreakout.state === 'CONFIRMED_BREAKOUT' || activeBreakout.state === 'ACCEPTED_BEYOND_ZONE') &&
        activeBreakout.confirmation_time !== c.candle_close_time &&
        touched
      ) {
        const retestDepth = supplySide
          ? Math.max(0, Math.min(100, ((zone.upper_boundary - c.low) / Math.max(0.01, zone.width)) * 100))
          : Math.max(0, Math.min(100, ((c.high - zone.lower_boundary) / Math.max(0.01, zone.width)) * 100));
        const clv = c.high > c.low ? (c.close - c.low) / (c.high - c.low) : 0.5;
        const heldBeyond = supplySide ? c.close >= zone.upper_boundary : c.close <= zone.lower_boundary;
        if (heldBeyond) {
          activeBreakout.state = 'ROLE_REVERSAL';
          activeBreakout.role_reversed = true;
          roleReversed = true;
        }
        const firstBrkIdx = eligible.findIndex((b) => b.candle_close_time === activeBreakout!.initial_breakout_time);
        zRetests.push({
          retest_id: `E3RET-${activeBreakout.breakout_id.slice(-8)}-${c.ts_ms}`,
          zone_id: zone.zone_id,
          breakout_id: activeBreakout.breakout_id,
          dataset_id: zone.dataset_id,
          timeframe: zone.timeframe,
          retest_time: c.candle_close_time,
          retest_delay_bars: firstBrkIdx >= 0 ? Math.max(1, i - firstBrkIdx) : 1,
          retest_depth_pct: Number(retestDepth.toFixed(2)),
          close_location: Number(clv.toFixed(4)),
          reaction_observed: heldBeyond,
          acceptance_beyond: heldBeyond,
          follow_through_atr: Number((Math.abs(c.close - zone.midpoint) / atr).toFixed(4)),
          candle_ids: [c.candle_id],
          version: '1.0.0',
        });
      }

      // 3. Independent Reaction Episode State Machine
      const approachZone = Math.abs(dist.signedDistance) <= atr * 0.5 && !touched;

      if (!activeEpisode) {
        if (touched) {
          const approachDir: 'FROM_ABOVE' | 'FROM_BELOW' =
            prev.close >= zone.midpoint ? 'FROM_ABOVE' : 'FROM_BELOW';
          const pen = supplySide
            ? Math.max(0, Math.min(zone.width, c.high - zone.lower_boundary))
            : Math.max(0, Math.min(zone.width, zone.upper_boundary - c.low));
          const penPct = zone.width > 0 ? Math.min(100, (pen / zone.width) * 100) : 0;

          const hitRxSameBar = supplySide
            ? c.low <= zone.lower_boundary - atr * 1.0
            : c.high >= zone.upper_boundary + atr * 1.0;
          const hitInvSameBar = supplySide
            ? c.high > zone.invalidation_boundary
            : c.low < zone.invalidation_boundary;

          fsmState = 'ACTIVE_EPISODE';
          outsideConsecutive = 0;
          activeEpisode = {
            entryIdx: i,
            entryTime: c.candle_close_time,
            entryPrice: supplySide ? zone.lower_boundary : zone.upper_boundary,
            approachDir,
            maxPenetration: pen,
            candlesInside: 1,
            closesInside: dist.signedDistance === 0 ? 1 : 0,
            mfe: supplySide ? Math.max(0, zone.lower_boundary - c.low) : Math.max(0, c.high - zone.upper_boundary),
            mae: supplySide ? Math.max(0, c.high - zone.lower_boundary) : Math.max(0, zone.upper_boundary - c.low),
            candleIds: [c.candle_id],
            path: ['OUTSIDE_ZONE', 'APPROACH_DETECTED', 'ZONE_ENTRY', 'ACTIVE_EPISODE'],
            hitReaction: hitRxSameBar,
            hitInvalidation: hitInvSameBar,
          };
        } else if (approachZone && fsmState === 'OUTSIDE_ZONE') {
          fsmState = 'APPROACH_DETECTED';
        }
      } else {
        // Episode currently active
        if (touched) {
          outsideConsecutive = 0;
          activeEpisode.candlesInside++;
          if (dist.signedDistance === 0) activeEpisode.closesInside++;
          activeEpisode.candleIds.push(c.candle_id);
          const pen = supplySide
            ? Math.max(0, Math.min(zone.width, c.high - zone.lower_boundary))
            : Math.max(0, Math.min(zone.width, zone.upper_boundary - c.low));
          activeEpisode.maxPenetration = Math.max(activeEpisode.maxPenetration, pen);
          const curFav = supplySide ? Math.max(0, zone.lower_boundary - c.low) : Math.max(0, c.high - zone.upper_boundary);
          const curAdv = supplySide ? Math.max(0, c.high - zone.lower_boundary) : Math.max(0, zone.upper_boundary - c.low);
          activeEpisode.mfe = Math.max(activeEpisode.mfe, curFav);
          activeEpisode.mae = Math.max(activeEpisode.mae, curAdv);
          if (supplySide ? c.high > zone.invalidation_boundary : c.low < zone.invalidation_boundary) {
            activeEpisode.hitInvalidation = true;
          }
          if (curFav >= atr * 1.0) activeEpisode.hitReaction = true;
        } else {
          // Outside zone: check separation qualification (1.0 ATR & 2 completed bars)
          outsideConsecutive++;
          const curFav = supplySide ? Math.max(0, zone.lower_boundary - c.low) : Math.max(0, c.high - zone.upper_boundary);
          const curAdv = supplySide ? Math.max(0, c.high - zone.lower_boundary) : Math.max(0, zone.upper_boundary - c.low);
          activeEpisode.mfe = Math.max(activeEpisode.mfe, curFav);
          activeEpisode.mae = Math.max(activeEpisode.mae, curAdv);
          if (curFav >= atr * 1.0) activeEpisode.hitReaction = true;
          if (supplySide ? c.high > zone.invalidation_boundary : c.low < zone.invalidation_boundary) {
            activeEpisode.hitInvalidation = true;
          }

          if (outsideConsecutive === 1) {
            activeEpisode.path.push('ZONE_EXIT');
          }

          const sepDistAtr = Math.abs(dist.signedDistance) / Math.max(0.01, atr);
          const qualifiedSeparation =
            outsideConsecutive >= cfg.reactionSeparationBars && sepDistAtr >= cfg.reactionSeparationAtr;

          if (qualifiedSeparation || i === eligible.length - 1) {
            activeEpisode.path.push('SEPARATION_QUALIFICATION');
            if (qualifiedSeparation) activeEpisode.path.push('NEW_APPROACH_ELIGIBLE');

            const dur = Math.max(1, i - activeEpisode.entryIdx);
            const penPct = zone.width > 0 ? Math.min(100, (activeEpisode.maxPenetration / zone.width) * 100) : 0;
            const outcome: Emp003ReactionRecord['outcome'] =
              activeEpisode.hitReaction && activeEpisode.hitInvalidation && dur === 1
                ? 'AMBIGUOUS_INTRABAR'
                : activeEpisode.hitInvalidation
                  ? 'INVALIDATION_BEFORE_REACTION'
                  : activeEpisode.hitReaction
                    ? 'REACTION_BEFORE_INVALIDATION'
                    : qualifiedSeparation
                      ? 'NEUTRAL_EXIT'
                      : 'ACTIVE_UNRESOLVED';

            const rejDistAtr = activeEpisode.mfe / Math.max(0.01, atr);
            const followThroughAtr =
              (supplySide ? Math.max(0, zone.lower_boundary - c.close) : Math.max(0, c.close - zone.upper_boundary)) /
              Math.max(0.01, atr);

            zReactions.push({
              reaction_id: `E3RX-${zone.zone_id.slice(-8)}-${zReactions.length + 1}-${eligible[activeEpisode.entryIdx].ts_ms}`,
              zone_id: zone.zone_id,
              dataset_id: zone.dataset_id,
              timeframe: zone.timeframe,
              entry_time: activeEpisode.entryTime,
              exit_time: qualifiedSeparation ? c.candle_close_time : null,
              entry_price: Number(activeEpisode.entryPrice.toFixed(c.price_precision)),
              approach_direction: activeEpisode.approachDir,
              max_penetration: Number(activeEpisode.maxPenetration.toFixed(c.price_precision)),
              max_penetration_pct: Number(penPct.toFixed(2)),
              mfe_points: Number(activeEpisode.mfe.toFixed(c.price_precision)),
              mae_points: Number(activeEpisode.mae.toFixed(c.price_precision)),
              duration_bars: dur,
              candles_inside: activeEpisode.candlesInside,
              closes_inside: activeEpisode.closesInside,
              return_speed_atr_per_bar: Number((rejDistAtr / dur).toFixed(4)),
              rejection_distance_atr: Number(rejDistAtr.toFixed(4)),
              follow_through_atr: Number(followThroughAtr.toFixed(4)),
              outcome,
              state_machine_path: activeEpisode.path,
              candle_ids: activeEpisode.candleIds,
              version: '1.0.0',
            });

            activeEpisode = null;
            fsmState = 'NEW_APPROACH_ELIGIBLE';
            outsideConsecutive = 0;
          }
        }
      }
    }

    // Flush any remaining activeEpisode on last bar
    if (activeEpisode) {
      const lastC = eligible[eligible.length - 1];
      const atr = lastC.atr_14 ?? zone.atr_at_creation;
      const dur = Math.max(1, eligible.length - activeEpisode.entryIdx);
      const penPct = zone.width > 0 ? Math.min(100, (activeEpisode.maxPenetration / zone.width) * 100) : 0;
      const rejDistAtr = activeEpisode.mfe / Math.max(0.01, atr);
      const outcome: Emp003ReactionRecord['outcome'] =
        activeEpisode.hitReaction && activeEpisode.hitInvalidation && dur === 1
          ? 'AMBIGUOUS_INTRABAR'
          : activeEpisode.hitInvalidation
            ? 'INVALIDATION_BEFORE_REACTION'
            : activeEpisode.hitReaction
              ? 'REACTION_BEFORE_INVALIDATION'
              : 'ACTIVE_UNRESOLVED';

      zReactions.push({
        reaction_id: `E3RX-${zone.zone_id.slice(-8)}-${zReactions.length + 1}-${eligible[activeEpisode.entryIdx].ts_ms}`,
        zone_id: zone.zone_id,
        dataset_id: zone.dataset_id,
        timeframe: zone.timeframe,
        entry_time: activeEpisode.entryTime,
        exit_time: null,
        entry_price: Number(activeEpisode.entryPrice.toFixed(lastC.price_precision)),
        approach_direction: activeEpisode.approachDir,
        max_penetration: Number(activeEpisode.maxPenetration.toFixed(lastC.price_precision)),
        max_penetration_pct: Number(penPct.toFixed(2)),
        mfe_points: Number(activeEpisode.mfe.toFixed(lastC.price_precision)),
        mae_points: Number(activeEpisode.mae.toFixed(lastC.price_precision)),
        duration_bars: dur,
        candles_inside: activeEpisode.candlesInside,
        closes_inside: activeEpisode.closesInside,
        return_speed_atr_per_bar: Number((rejDistAtr / dur).toFixed(4)),
        rejection_distance_atr: Number(rejDistAtr.toFixed(4)),
        follow_through_atr: 0,
        outcome,
        state_machine_path: activeEpisode.path,
        candle_ids: activeEpisode.candleIds,
        version: '1.0.0',
      });
    }

    reactions.push(...zReactions);
    breakouts.push(...zBreakouts);
    retests.push(...zRetests);

    const ageBars = Math.max(0, eligible.length - startIdx);
    const freshnessVisits = zReactions.length;
    const maxMitigationPct = zReactions.length > 0 ? Math.max(...zReactions.map((r) => r.max_penetration_pct)) : 0;

    // Lifecycle determination (never deletes invalidated zones!)
    let lifecycle: Emp003ZoneLifecycle = zone.lifecycle_state;
    if (invalidated) {
      lifecycle = 'INVALIDATED';
    } else if (roleReversed) {
      lifecycle = 'ROLE_REVERSED';
    } else if (zBreakouts.some((b) => b.state === 'CONFIRMED_BREAKOUT' || b.state === 'ACCEPTED_BEYOND_ZONE')) {
      lifecycle = 'BROKEN_CONFIRMED';
    } else if (zBreakouts.some((b) => b.state === 'INITIAL_BREAKOUT')) {
      lifecycle = 'BROKEN_INITIAL';
    } else if (maxMitigationPct >= 75) {
      lifecycle = 'MITIGATED';
    } else if (freshnessVisits > 0) {
      lifecycle = 'TESTED';
    } else if (!zone.contextual_only) {
      lifecycle = zone.detection_method.startsWith('PIVOT') ? 'CANDIDATE' : 'ACTIVE';
    }

    // 8-Component Evidence Vector E(Z) = [R, D, F, A, P, V, S, Q]
    // Remember: wick alone never creates strong rejection evidence (require followThroughAtr >= 0.40 or multi-bar move)
    const positiveRx = zReactions.filter(
      (r) => r.outcome === 'REACTION_BEFORE_INVALIDATION' && (r.follow_through_atr >= 0.4 || r.rejection_distance_atr >= 1.0)
    );
    const rMetric = zReactions.length > 0 ? Math.min(1, positiveRx.length / Math.max(1, zReactions.length)) : 0;
    const dMetric = zone.departure_atr ? Math.min(1, zone.departure_atr / 3.0) : zone.evidence_vector.D;
    const pMetric = Number((1 - Math.min(1, maxMitigationPct / 100)).toFixed(4));
    const vMetric = zone.normalized_width <= 1.2 ? 0.9 : 0.6;
    const sMetric =
      zone.parent_zone_ids.length > 1
        ? 0.85
        : zone.detection_method.startsWith('PIVOT') && positiveRx.length === 0
          ? 0.35
          : zone.evidence_vector.S;

    const evidenceVec: Emp003EvidenceVector = {
      R: Number(rMetric.toFixed(4)),
      D: Number(dMetric.toFixed(4)),
      F: freshnessVisits,
      A: ageBars,
      P: pMetric,
      V: vMetric,
      S: Number(sMetric.toFixed(4)),
      Q: zone.evidence_vector.Q,
    };

    let evClass: Emp003EvidenceClass = 'INSUFFICIENT DATA';
    if (lifecycle === 'INVALIDATED') {
      evClass = 'INVALIDATED';
    } else if (zone.contextual_only) {
      evClass = 'INSUFFICIENT DATA';
    } else if (zone.detection_method.startsWith('PIVOT') && positiveRx.length === 0 && zone.parent_zone_ids.length === 1) {
      // Single pivot alone never establishes strong institutional evidence (Section 7)
      evClass = 'LOW EVIDENCE';
    } else if (evidenceVec.R >= 0.6 && evidenceVec.D >= 0.5 && evidenceVec.S >= 0.6 && evidenceVec.Q >= 0.8) {
      evClass = 'HIGH EVIDENCE';
    } else if (evidenceVec.D >= 0.45 || positiveRx.length >= 1) {
      evClass = 'MODERATE EVIDENCE';
    } else {
      evClass = 'LOW EVIDENCE';
    }

    const latestClose = eligible[eligible.length - 1].close;
    const latestAtr = eligible[eligible.length - 1].atr_14 ?? zone.atr_at_creation;
    const latestDist = computeZoneDistance(latestClose, zone.lower_boundary, zone.upper_boundary, latestAtr);

    updatedZones.push({
      ...zone,
      lifecycle_state: lifecycle,
      reaction_ids: zReactions.map((r) => r.reaction_id),
      breakout_history: zBreakouts.map((b) => b.breakout_id),
      retest_history: zRetests.map((rt) => rt.retest_id),
      age_bars: ageBars,
      freshness_visits: freshnessVisits,
      max_mitigation_pct: Number(maxMitigationPct.toFixed(2)),
      evidence_vector: evidenceVec,
      evidence_classification: evClass,
      signed_distance_latest: latestDist.signedDistance,
      normalized_distance_latest: latestDist.normalizedDistance,
    });
  }

  return {
    updatedZones,
    reactions,
    breakouts,
    retests,
  };
}

/**
 * Helper to create an immutable version snapshot hash for a zone.
 */
export function buildZoneSnapshotHash(zone: Emp003ZoneRecord): string {
  return crypto.createHash('sha256').update(JSON.stringify(zone)).digest('hex');
}
