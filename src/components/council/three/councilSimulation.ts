import * as THREE from 'three';
import type { HeroRig, HeroesBundle } from './buildHeroes';
import type { PalaceHandles } from './buildPalace';
import { HALL_LAYOUT, HERO_BY_ID, PALACE_COLORS } from './councilHeroCatalog';

export type CouncilSceneMode =
  | 'employee-to-director'
  | 'overview'
  | 'opportunity-council'
  | 'profit-celebrate'
  | 'loss-review';

export type SimSoundEvent = 'slam' | 'aura-burst';

export interface MarketAtmosphere {
  priceDirection: 'up' | 'down' | 'flat';
  volatilityPct: number;
  alertActive: boolean;
  halted: boolean;
}

export interface CameraCue {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

export interface SimCaption {
  titleAr: string;
  phaseAr: string;
  isPreview: boolean;
  accentHex: string;
}

type PoseName =
  | 'sit-type'
  | 'sit-throne'
  | 'stand-idle'
  | 'walk'
  | 'talk-gesture'
  | 'object-reject'
  | 'slam-decision'
  | 'celebrate'
  | 'review-solemn';

interface HeroState {
  x: number;
  y: number;
  z: number;
  facingY: number;
  walkPhase: number;
  seedOffset: number;
  poseBlend: number;
  auraColor: THREE.Color;
  baseAuraColor: THREE.Color;
  auraIntensity: number;
}

// Pre-allocated scratch helpers (zero allocations in render loop)
const _colorGold = new THREE.Color(PALACE_COLORS.goldBright);
const _colorSunBase = new THREE.Color(PALACE_COLORS.gold);
const _colorBlue = new THREE.Color(PALACE_COLORS.blue);
const _colorProfit = new THREE.Color(PALACE_COLORS.profit);
const _colorDanger = new THREE.Color(PALACE_COLORS.danger);
const _colorTarget = new THREE.Color();

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * (1 - Math.exp(-lambda * dt));
}

function sideStepPoint(pos: [number, number, number], facingY: number, sideDist: number, backDist = 0): [number, number] {
  // facingY points from chair toward desk (+sin, +cos); step sideways/back to avoid desk clipping
  const fx = Math.sin(facingY);
  const fz = Math.cos(facingY);
  const sx = -fz;
  const sz = fx;
  return [pos[0] + sx * sideDist - fx * backDist, pos[2] + sz * sideDist - fz * backDist];
}

export interface CouncilSimulation {
  setMode: (mode: CouncilSceneMode) => void;
  getMode: () => CouncilSceneMode;
  setAtmosphere: (atmo: MarketAtmosphere) => void;
  setSelectedHero: (heroId: string | null) => void;
  update: (rawDt: number) => { shakeIntensity: number; caption: SimCaption; focusHeroIds: string[] };
  getCameraCue: (mode: CouncilSceneMode) => CameraCue;
  getHeroWorldPosition: (heroId: string, out: THREE.Vector3) => boolean;
}

export function createCouncilSimulation(
  palace: PalaceHandles,
  heroes: HeroesBundle,
  onSoundEvent: (evt: SimSoundEvent) => void
): CouncilSimulation {
  let mode: CouncilSceneMode = 'employee-to-director';
  let modeTime = 0;
  let globalTime = 0;
  let timeScale = 1;
  let selectedHeroId: string | null = null;
  let shockwaveTimer = -1;
  let auraBurstTimer = -1;
  let burstFiredForCycle = false;
  let slamFiredForCycle = false;
  let shakeIntensity = 0;

  let atmo: MarketAtmosphere = {
    priceDirection: 'flat',
    volatilityPct: 0.45,
    alertActive: false,
    halted: false,
  };

  const heroStates = new Map<string, HeroState>();
  const dustAttr = palace.dust.geometry.getAttribute('position') as THREE.BufferAttribute;

  // Precompute clear meeting offset beside MGR-001 so EMP-001 faces him with zero desk clipping
  const mgr1Def = HERO_BY_ID['MGR-001'];
  const emp1Def = HERO_BY_ID['EMP-001'];
  const mgr1StandSpot = sideStepPoint(mgr1Def.deskPos, mgr1Def.deskFacingY, -1.25, 0.35);
  const emp1BriefSpot: [number, number] = [mgr1StandSpot[0] + 0.15, mgr1StandSpot[1] + 1.55];
  const emp1OutSpot = sideStepPoint(emp1Def.deskPos, emp1Def.deskFacingY, 1.05, 0.3);

  let idx = 0;
  heroes.rigs.forEach((rig, id) => {
    const base = new THREE.Color(rig.def.auraHex);
    heroStates.set(id, {
      x: rig.def.deskPos[0],
      y: rig.def.deskPos[1],
      z: rig.def.deskPos[2],
      facingY: rig.def.deskFacingY,
      walkPhase: idx * 0.7,
      seedOffset: idx * 1.37,
      poseBlend: 0,
      auraColor: base.clone(),
      baseAuraColor: base,
      auraIntensity: rig.def.tier === 'CEO' ? 0.6 : rig.def.tier === 'DIRECTOR' ? 0.42 : 0.2,
    });
    idx++;
  });

  const applyPose = (
    rig: HeroRig,
    st: HeroState,
    pose: PoseName,
    t: number,
    dt: number,
    isSpeakingHighlight: boolean
  ) => {
    let pelvisY = 0.94;
    let spineX = 0;
    let spineY = 0;
    let headX = 0;
    let headY = 0;
    let lsX = -0.05;
    let lsZ = 0.12;
    let leX = -0.18;
    let rsX = -0.05;
    let rsZ = -0.12;
    let reX = -0.18;
    let lhX = 0;
    let lkX = 0;
    let rhX = 0;
    let rkX = 0;
    let capeX = 0.1;

    const breathe = Math.sin(t * 2.1 + st.seedOffset);

    if (pose === 'sit-type') {
      pelvisY = 0.56 + breathe * 0.008;
      spineX = 0.14 + breathe * 0.015;
      headX = 0.08;
      headY = Math.sin(t * 0.8 + st.seedOffset) * 0.22;
      lsX = -0.62 + Math.sin(t * 7.4 + st.seedOffset) * 0.08;
      lsZ = 0.16;
      leX = -1.05 + Math.cos(t * 8.2 + st.seedOffset) * 0.07;
      rsX = -0.62 + Math.cos(t * 7.9 + st.seedOffset) * 0.08;
      rsZ = -0.16;
      reX = -1.05 + Math.sin(t * 8.7 + st.seedOffset) * 0.07;
      lhX = -1.48;
      lkX = 1.48;
      rhX = -1.48;
      rkX = 1.48;
      capeX = 0.04;
    } else if (pose === 'sit-throne') {
      pelvisY = 0.58 + breathe * 0.008;
      spineX = -0.06;
      headY = Math.sin(t * 0.45) * 0.28;
      lsX = -0.45;
      lsZ = 0.22;
      leX = -0.95;
      rsX = -0.45;
      rsZ = -0.22;
      reX = -0.95;
      lhX = -1.42;
      lkX = 1.42;
      rhX = -1.42;
      rkX = 1.42;
      capeX = 0.05;
    } else if (pose === 'walk') {
      const s = Math.sin(st.walkPhase);
      const c = Math.cos(st.walkPhase);
      pelvisY = 0.94 + Math.abs(s) * 0.045;
      spineX = 0.12;
      spineY = -s * 0.08;
      lsX = -s * 0.58;
      leX = -0.22 - Math.max(0, s) * 0.3;
      rsX = s * 0.58;
      reX = -0.22 - Math.max(0, -s) * 0.3;
      lhX = s * 0.62;
      lkX = Math.max(0, -c) * 0.72;
      rhX = -s * 0.62;
      rkX = Math.max(0, c) * 0.72;
      capeX = 0.38 + Math.abs(s) * 0.14;
    } else if (pose === 'talk-gesture') {
      pelvisY = 0.94 + breathe * 0.012;
      spineX = 0.06;
      spineY = Math.sin(t * 1.6 + st.seedOffset) * 0.1;
      headX = Math.sin(t * 2.4 + st.seedOffset) * 0.08;
      headY = Math.sin(t * 1.3 + st.seedOffset) * 0.16;
      lsX = -0.22 + Math.sin(t * 2.6 + st.seedOffset) * 0.12;
      lsZ = 0.2;
      leX = -0.62;
      rsX = -0.95 + Math.sin(t * 4.2 + st.seedOffset) * 0.22;
      rsZ = -0.18 + Math.cos(t * 3.1) * 0.12;
      reX = -0.82 + Math.cos(t * 3.6) * 0.18;
      capeX = 0.14 + Math.sin(t * 1.8) * 0.04;
    } else if (pose === 'object-reject') {
      pelvisY = 0.96;
      spineX = 0.12;
      spineY = -0.12;
      headX = -0.05;
      lsX = -0.25;
      lsZ = 0.25;
      leX = -0.5;
      // Sharp raised objection arm
      rsX = -2.05 + Math.sin(t * 5.0) * 0.08;
      rsZ = -0.15;
      reX = -0.18;
      capeX = 0.32;
    } else if (pose === 'slam-decision') {
      const localSlam = clamp01((modeTime - 16.0) / 1.1);
      if (localSlam < 0.35) {
        // Wind up high
        pelvisY = 1.02;
        spineX = -0.24;
        rsX = -2.75;
        reX = -0.25;
        lsX = -0.85;
        capeX = 0.55;
      } else {
        // Powerful ground impact crouch
        pelvisY = 0.68;
        spineX = 0.42;
        headX = -0.12;
        rsX = -0.92;
        reX = -0.1;
        lsX = -0.35;
        lsZ = 0.45;
        lhX = -0.75;
        lkX = 0.88;
        rhX = -0.52;
        rkX = 0.72;
        capeX = 0.78;
      }
    } else if (pose === 'celebrate') {
      const cheer = Math.sin(t * 5.2 + st.seedOffset);
      pelvisY = 0.94 + Math.abs(cheer) * 0.07;
      spineX = -0.08;
      headX = -0.14;
      lsX = -2.45 + cheer * 0.22;
      lsZ = 0.35;
      leX = -0.28;
      rsX = -2.45 - cheer * 0.22;
      rsZ = -0.35;
      reX = -0.28;
      capeX = 0.28 + Math.abs(cheer) * 0.14;
    } else if (pose === 'review-solemn') {
      pelvisY = 0.93 + breathe * 0.01;
      spineX = 0.18;
      headX = 0.24;
      lsX = -0.4;
      leX = -0.8;
      rsX = -0.4;
      reX = -0.8;
      capeX = 0.12;
    } else {
      // stand-idle
      pelvisY = 0.94 + breathe * 0.014;
      lsX = -0.06;
      rsX = -0.06;
      capeX = 0.12 + breathe * 0.03;
    }

    const rate = pose === 'walk' || pose === 'slam-decision' ? 11 : 7.5;
    rig.pelvis.position.y = damp(rig.pelvis.position.y, pelvisY, rate, dt);
    rig.spine.rotation.x = damp(rig.spine.rotation.x, spineX, rate, dt);
    rig.spine.rotation.y = damp(rig.spine.rotation.y, spineY, rate, dt);
    rig.head.rotation.x = damp(rig.head.rotation.x, headX, rate, dt);
    rig.head.rotation.y = damp(rig.head.rotation.y, headY, rate, dt);
    rig.leftShoulder.rotation.x = damp(rig.leftShoulder.rotation.x, lsX, rate, dt);
    rig.leftShoulder.rotation.z = damp(rig.leftShoulder.rotation.z, lsZ, rate, dt);
    rig.leftElbow.rotation.x = damp(rig.leftElbow.rotation.x, leX, rate, dt);
    rig.rightShoulder.rotation.x = damp(rig.rightShoulder.rotation.x, rsX, rate, dt);
    rig.rightShoulder.rotation.z = damp(rig.rightShoulder.rotation.z, rsZ, rate, dt);
    rig.rightElbow.rotation.x = damp(rig.rightElbow.rotation.x, reX, rate, dt);
    rig.leftHip.rotation.x = damp(rig.leftHip.rotation.x, lhX, rate, dt);
    rig.leftKnee.rotation.x = damp(rig.leftKnee.rotation.x, lkX, rate, dt);
    rig.rightHip.rotation.x = damp(rig.rightHip.rotation.x, rhX, rate, dt);
    rig.rightKnee.rotation.x = damp(rig.rightKnee.rotation.x, rkX, rate, dt);
    rig.cape.rotation.x = damp(rig.cape.rotation.x, capeX, 6, dt);

    // Director floating props rotation
    if (rig.propGroup) {
      rig.propGroup.rotation.y += dt * (isSpeakingHighlight ? 1.8 : 0.65);
    }

    // Fiery Falcon dynamic wing flap behind CEO-001
    if (rig.falcon) {
      const intense = mode === 'opportunity-council' && modeTime >= 12.4;
      const flapSpeed = intense ? 5.2 : 2.1;
      const flapAmp = intense ? 0.36 : 0.14;
      const flap = Math.sin(t * flapSpeed) * flapAmp;
      rig.falcon.leftWing.rotation.y = 0.25 + flap;
      rig.falcon.rightWing.rotation.y = -0.25 - flap;
      rig.falcon.group.position.y = (intense ? 3.1 : 2.75) + Math.sin(t * 2.2) * 0.12;
      rig.falcon.tail.rotation.x = Math.sin(t * 2.6) * 0.1;
      rig.falcon.flareMat.opacity = damp(rig.falcon.flareMat.opacity, intense ? 0.98 : 0.78, 5, dt);
    }

    // Apply position & grounded Y
    rig.root.position.set(st.x, st.y, st.z);
    rig.root.rotation.y = st.facingY;

    // Aura visuals
    const selectedBoost = selectedHeroId === rig.def.id ? 0.38 : 0;
    const highlightBoost = isSpeakingHighlight ? 0.32 : 0;
    rig.auraMat.color.copy(st.auraColor);
    rig.auraMat.opacity = clamp01(st.auraIntensity + selectedBoost + highlightBoost);
    const ringPulse = 1 + Math.sin(t * 2.8 + st.seedOffset) * 0.05 + (isSpeakingHighlight ? 0.2 : 0);
    rig.auraRing.scale.setScalar(ringPulse);
    rig.auraGlowMat.color.copy(st.auraColor);
    rig.auraGlowMat.opacity = clamp01((st.auraIntensity + selectedBoost + highlightBoost) * 0.65);
  };

  const moveToward = (
    st: HeroState,
    tx: number,
    tz: number,
    speed: number,
    dt: number,
    lookOverride?: [number, number]
  ): boolean => {
    const dx = tx - st.x;
    const dz = tz - st.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 0.12) {
      st.x = tx;
      st.z = tz;
      st.y = damp(st.y, palace.groundYAt(st.x, st.z), 10, dt);
      if (lookOverride) {
        const ang = Math.atan2(lookOverride[0] - st.x, lookOverride[1] - st.z);
        st.facingY = dampAngle(st.facingY, ang, 8, dt);
      }
      return true;
    }
    const step = Math.min(dist, speed * dt);
    st.x += (dx / dist) * step;
    st.z += (dz / dist) * step;
    st.y = damp(st.y, palace.groundYAt(st.x, st.z), 10, dt);
    st.walkPhase += dt * (speed * 2.9);
    const walkAng = Math.atan2(dx, dz);
    st.facingY = dampAngle(st.facingY, walkAng, 9, dt);
    return false;
  };

  const snapHome = (rig: HeroRig, st: HeroState, dt: number): PoseName => {
    st.x = damp(st.x, rig.def.deskPos[0], 5, dt);
    st.z = damp(st.z, rig.def.deskPos[2], 5, dt);
    st.y = damp(st.y, rig.def.deskPos[1], 7, dt);
    st.facingY = dampAngle(st.facingY, rig.def.deskFacingY, 6, dt);
    return rig.def.tier === 'CEO' ? 'sit-throne' : 'sit-type';
  };

  const setMode = (nextMode: CouncilSceneMode) => {
    mode = nextMode;
    modeTime = 0;
    timeScale = 1;
    burstFiredForCycle = false;
    slamFiredForCycle = false;
    shockwaveTimer = -1;
    auraBurstTimer = -1;
    palace.shockwaveRing.visible = false;
    palace.auraBurstRing.visible = false;
  };

  const getCameraCue = (cueMode: CouncilSceneMode): CameraCue => {
    if (cueMode === 'employee-to-director') {
      // Heroic 3/4 view showcasing EMP-001 rising from his desk and walking to MGR-001, with Gold Sun & throne room behind
      return {
        position: new THREE.Vector3(-12.2, 4.3, 14.5),
        target: new THREE.Vector3(-4.2, 1.3, 5.2),
      };
    }
    if (cueMode === 'opportunity-council') {
      return {
        position: new THREE.Vector3(-8.8, 5.4, 11.2),
        target: new THREE.Vector3(0, 1.6, -2.5),
      };
    }
    if (cueMode === 'profit-celebrate') {
      return {
        position: new THREE.Vector3(0, 6.8, 17.5),
        target: new THREE.Vector3(0, 2.2, -1.0),
      };
    }
    if (cueMode === 'loss-review') {
      return {
        position: new THREE.Vector3(6.8, 4.6, 8.6),
        target: new THREE.Vector3(0, 1.2, -0.8),
      };
    }
    // overview
    return {
      position: new THREE.Vector3(0, 9.6, 20.4),
      target: new THREE.Vector3(0, 1.6, -2.2),
    };
  };

  const update = (rawDt: number): { shakeIntensity: number; caption: SimCaption; focusHeroIds: string[] } => {
    const dtClamped = Math.min(rawDt, 0.05);

    // Smooth slow-motion window during opportunity burst
    const wantSlowMo = mode === 'opportunity-council' && modeTime >= 3.2 && modeTime <= 5.3;
    timeScale = damp(timeScale, wantSlowMo ? 0.28 : 1.0, 5.5, dtClamped);
    const dt = dtClamped * timeScale;
    globalTime += dt;
    modeTime += dt;

    let caption: SimCaption = {
      titleAr: 'نبض القصر الحي',
      phaseAr: 'يعمل 20 عقلاً في مكاتبهم — انقر على أي بطل لقراءة تقريره الحقيقي',
      isPreview: false,
      accentHex: '#D4AF37',
    };
    const focusHeroIds: string[] = [];

    // 1. Update Mode Choreography & Hero States
    if (mode === 'employee-to-director') {
      const cycle = modeTime % 16.0;
      const empSt = heroStates.get('EMP-001')!;
      const mgrSt = heroStates.get('MGR-001')!;
      focusHeroIds.push('EMP-001', 'MGR-001');

      if (cycle < 2.2) {
        caption = {
          titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
          phaseAr: 'الموظف جالس يكتب ويراقب الشاشات قبل رصد إشارة بنية سعرية (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#5CE1FF',
        };
      } else if (cycle < 3.6) {
        caption = {
          titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
          phaseAr: 'يقف الفارس من مكتبه مستعداً للتوجّه إلى مدير التحليل (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#5CE1FF',
        };
      } else if (cycle < 7.6) {
        caption = {
          titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
          phaseAr: 'يمشي عبر قاعة الرخام إلى مكتب «عين الصقيع» حاملاً التقرير (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#D4AF37',
        };
      } else if (cycle < 11.4) {
        caption = {
          titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
          phaseAr: 'نقاش حيّ وإشارات باليد بين الموظف ومدير التحليل (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#5CE1FF',
        };
      } else {
        caption = {
          titleAr: 'عرض حي: فارس البنية السعرية ← عين الصقيع',
          phaseAr: 'يعود الموظف إلى مقعده لمتابعة الرصد بينما يوثق المدير الملاحظة (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#D4AF37',
        };
      }

      heroes.rigs.forEach((rig, id) => {
        const st = heroStates.get(id)!;
        let pose: PoseName = rig.def.tier === 'CEO' ? 'sit-throne' : 'sit-type';
        let highlight = false;
        st.auraColor.lerp(st.baseAuraColor, dt * 4);

        if (id === 'EMP-001') {
          highlight = cycle >= 2.0 && cycle < 11.8;
          if (cycle < 2.2) {
            pose = snapHome(rig, st, dt);
          } else if (cycle < 3.5) {
            const arrived = moveToward(st, emp1OutSpot[0], emp1OutSpot[1], 2.1, dt);
            pose = arrived ? 'stand-idle' : 'walk';
          } else if (cycle < 7.6) {
            const arrived = moveToward(st, emp1BriefSpot[0], emp1BriefSpot[1], 2.55, dt, [mgr1StandSpot[0], mgr1StandSpot[1]]);
            pose = arrived ? 'stand-idle' : 'walk';
          } else if (cycle < 11.4) {
            moveToward(st, emp1BriefSpot[0], emp1BriefSpot[1], 2.2, dt, [mgr1StandSpot[0], mgr1StandSpot[1]]);
            pose = 'talk-gesture';
          } else if (cycle < 14.5) {
            const arrived = moveToward(st, emp1OutSpot[0], emp1OutSpot[1], 2.5, dt);
            pose = arrived ? 'stand-idle' : 'walk';
          } else {
            pose = snapHome(rig, st, dt);
          }
          st.auraIntensity = damp(st.auraIntensity, highlight ? 0.65 : 0.2, 5, dt);
        } else if (id === 'MGR-001') {
          highlight = cycle >= 6.8 && cycle < 11.8;
          if (cycle < 6.4) {
            pose = snapHome(rig, st, dt);
          } else if (cycle < 7.8) {
            const arrived = moveToward(st, mgr1StandSpot[0], mgr1StandSpot[1], 1.85, dt, [empSt.x, empSt.z]);
            pose = arrived ? 'stand-idle' : 'walk';
          } else if (cycle < 11.4) {
            moveToward(st, mgr1StandSpot[0], mgr1StandSpot[1], 1.6, dt, [empSt.x, empSt.z]);
            pose = Math.sin(cycle * 1.4) > 0 ? 'talk-gesture' : 'stand-idle';
          } else {
            pose = snapHome(rig, st, dt);
          }
          st.auraIntensity = damp(st.auraIntensity, highlight ? 0.72 : 0.42, 5, dt);
        } else {
          // Subtle living background motion for the remaining 18 heroes
          pose = snapHome(rig, st, dt);
          if (id === 'MGR-003' && cycle > 8.5 && cycle < 12.0) {
            pose = 'stand-idle';
            st.facingY = dampAngle(st.facingY, Math.atan2(mgrSt.x - st.x, mgrSt.z - st.z), 4, dt);
          }
          st.auraIntensity = damp(st.auraIntensity, rig.def.tier === 'CEO' ? 0.6 : rig.def.tier === 'DIRECTOR' ? 0.36 : 0.16, 4, dt);
        }

        applyPose(rig, st, pose, globalTime, dt, highlight);
      });
    } else if (mode === 'opportunity-council') {
      const cycle = modeTime % 20.5;
      if (cycle < 0.2) {
        burstFiredForCycle = false;
        slamFiredForCycle = false;
      }

      if (cycle >= 3.2 && !burstFiredForCycle) {
        burstFiredForCycle = true;
        auraBurstTimer = 0;
        palace.auraBurstRing.position.set(emp1BriefSpot[0], 1.25, emp1BriefSpot[1]);
        palace.auraBurstRing.visible = true;
        onSoundEvent('aura-burst');
      }

      if (cycle >= 16.45 && !slamFiredForCycle) {
        slamFiredForCycle = true;
        shockwaveTimer = 0;
        shakeIntensity = 0.42;
        palace.shockwaveRing.position.set(HALL_LAYOUT.groundSlamPos[0], 0.08, HALL_LAYOUT.groundSlamPos[2]);
        palace.shockwaveRing.visible = true;
        onSoundEvent('slam');
      }

      if (cycle < 3.2) {
        caption = {
          titleAr: 'فرصة قوية والختم الملكي',
          phaseAr: 'رصد فرصة: يتجه الفارس إلى مدير التحليل (محاكاة بصرية — لا تنشئ صفقة)',
          isPreview: true,
          accentHex: '#5CE1FF',
        };
        focusHeroIds.push('EMP-001', 'MGR-001');
      } else if (cycle < 5.4) {
        caption = {
          titleAr: 'تباطؤ الزمن وانفجار الهالة',
          phaseAr: 'فرصة عالية القوة — انفجار هالة المجلس (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#5CE1FF',
        };
        focusHeroIds.push('EMP-001', 'MGR-001');
      } else if (cycle < 9.8) {
        caption = {
          titleAr: 'اجتماع المديرين الأربعة',
          phaseAr: 'يتجمع قادة الأقسام حول طاولة المجلس (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#D4AF37',
        };
        focusHeroIds.push('MGR-001', 'MGR-002', 'MGR-003', 'MGR-004');
      } else if (cycle < 12.4) {
        caption = {
          titleAr: 'اعتراض حارس المخطوطات',
          phaseAr: 'يقف المراجع ويعترض لحين التحقق من الدليل (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#FF3B5C',
        };
        focusHeroIds.push('MGR-004');
      } else if (cycle < 16.0) {
        caption = {
          titleAr: 'نزول صقر العرش',
          phaseAr: 'ينزل الرئيس من منصته نحو الطاولة والصقر الناري خلفه (محاكاة بصرية)',
          isPreview: true,
          accentHex: '#D4AF37',
        };
        focusHeroIds.push('CEO-001');
      } else {
        caption = {
          titleAr: 'ختم القرار وموجة الصدمة',
          phaseAr: 'يختم الرئيس قراره بموجة ذهبية تهز القصر (محاكاة بصرية — لا تنشئ صفقة)',
          isPreview: true,
          accentHex: '#F4D675',
        };
        focusHeroIds.push('CEO-001');
      }

      heroes.rigs.forEach((rig, id) => {
        const st = heroStates.get(id)!;
        let pose: PoseName = rig.def.tier === 'CEO' ? 'sit-throne' : 'sit-type';
        let highlight = false;
        _colorTarget.copy(st.baseAuraColor);

        if (id === 'CEO-001') {
          if (cycle < 12.4) {
            pose = snapHome(rig, st, dt);
          } else if (cycle < 16.0) {
            const arrived = moveToward(st, HALL_LAYOUT.ceoDescendPos[0], HALL_LAYOUT.ceoDescendPos[2], 2.9, dt, [0, 0]);
            pose = arrived ? 'stand-idle' : 'walk';
            highlight = true;
            _colorTarget.copy(_colorGold);
          } else if (cycle < 18.6) {
            moveToward(st, HALL_LAYOUT.groundSlamPos[0], HALL_LAYOUT.groundSlamPos[2], 3.0, dt, [0, 0]);
            pose = 'slam-decision';
            highlight = true;
            _colorTarget.copy(_colorGold);
          } else {
            pose = 'stand-idle';
            highlight = true;
            _colorTarget.copy(_colorGold);
          }
          st.auraIntensity = damp(st.auraIntensity, highlight ? 0.92 : 0.62, 5, dt);
        } else if (rig.def.tier === 'DIRECTOR') {
          if (cycle < 5.0) {
            pose = snapHome(rig, st, dt);
          } else if (cycle < 19.2) {
            const arrived = moveToward(st, rig.def.meetingSpot[0], rig.def.meetingSpot[2], 2.6, dt, [0, -1.2]);
            if (!arrived) {
              pose = 'walk';
            } else if (id === 'MGR-004' && cycle >= 9.6 && cycle < 13.0) {
              pose = 'object-reject';
              highlight = true;
              _colorTarget.copy(_colorDanger);
            } else if (cycle >= 9.6 && cycle < 12.4 && id === 'MGR-001') {
              pose = 'talk-gesture';
              highlight = true;
            } else {
              pose = 'stand-idle';
              highlight = cycle >= 16.4;
            }
          } else {
            pose = snapHome(rig, st, dt);
          }
          st.auraIntensity = damp(st.auraIntensity, highlight ? 0.88 : 0.45, 5, dt);
        } else if (id === 'EMP-001') {
          if (cycle < 5.6) {
            const arrived = moveToward(st, emp1BriefSpot[0], emp1BriefSpot[1], 3.1, dt, [mgr1StandSpot[0], mgr1StandSpot[1]]);
            pose = arrived ? 'talk-gesture' : 'walk';
            highlight = true;
            _colorTarget.copy(_colorBlue);
          } else {
            pose = snapHome(rig, st, dt);
          }
          st.auraIntensity = damp(st.auraIntensity, highlight ? 0.85 : 0.2, 5, dt);
        } else {
          pose = snapHome(rig, st, dt);
          if (cycle >= 16.4 && cycle < 19.5) pose = 'stand-idle';
          st.auraIntensity = damp(st.auraIntensity, cycle >= 16.4 ? 0.35 : 0.16, 4, dt);
        }

        st.auraColor.lerp(_colorTarget, dt * 6);
        applyPose(rig, st, pose, globalTime, dt, highlight);
      });
    } else if (mode === 'profit-celebrate') {
      caption = {
        titleAr: 'احتفال ربح (محاكاة بصرية)',
        phaseAr: 'تتألق شمس الذهب بالأخضر الزمردي مع احتفاء الأبطال — معاينة بصرية وليست صفقة حية',
        isPreview: true,
        accentHex: '#2EE6A6',
      };
      heroes.rigs.forEach((rig, id) => {
        const st = heroStates.get(id)!;
        if (rig.def.tier === 'CEO') {
          moveToward(st, 0, HALL_LAYOUT.throneSeatZ + 1.4, 2.2, dt, [0, 0]);
        } else {
          st.x = damp(st.x, rig.def.deskPos[0], 4, dt);
          st.z = damp(st.z, rig.def.deskPos[2], 4, dt);
          st.y = damp(st.y, rig.def.deskPos[1], 5, dt);
          st.facingY = dampAngle(st.facingY, rig.def.deskFacingY, 5, dt);
        }
        st.auraColor.lerp(_colorProfit, dt * 5);
        st.auraIntensity = damp(st.auraIntensity, 0.72, 4, dt);
        applyPose(rig, st, 'celebrate', globalTime, dt, true);
      });
    } else if (mode === 'loss-review') {
      caption = {
        titleAr: 'مراجعة خسارة (محاكاة بصرية)',
        phaseAr: 'يجتمع المديرون الأربعة حول الطاولة لمراجعة السبب وضبط المخاطر — معاينة بصرية',
        isPreview: true,
        accentHex: '#FF3B5C',
      };
      focusHeroIds.push('MGR-001', 'MGR-002', 'MGR-003', 'MGR-004');
      heroes.rigs.forEach((rig, id) => {
        const st = heroStates.get(id)!;
        let pose: PoseName = 'sit-type';
        if (rig.def.tier === 'CEO') {
          moveToward(st, 0, HALL_LAYOUT.throneSeatZ + 1.5, 1.8, dt, [0, 0]);
          pose = 'review-solemn';
          st.auraColor.lerp(_colorDanger, dt * 4);
        } else if (rig.def.tier === 'DIRECTOR') {
          const arrived = moveToward(st, rig.def.meetingSpot[0], rig.def.meetingSpot[2], 2.1, dt, [0, 0]);
          pose = arrived ? 'review-solemn' : 'walk';
          st.auraColor.lerp(_colorDanger, dt * 5);
        } else {
          pose = snapHome(rig, st, dt);
          st.auraColor.lerp(st.baseAuraColor, dt * 4);
        }
        st.auraIntensity = damp(st.auraIntensity, rig.def.tier === 'DIRECTOR' ? 0.65 : 0.25, 4, dt);
        applyPose(rig, st, pose, globalTime, dt, rig.def.tier === 'DIRECTOR');
      });
    } else {
      // overview: everyone alive at their consoles; occasional subtle consulting rhythm
      const tSlow = globalTime;
      heroes.rigs.forEach((rig, id) => {
        const st = heroStates.get(id)!;
        let pose: PoseName = snapHome(rig, st, dt);
        if (rig.def.tier === 'KNIGHT' && Math.sin(tSlow * 0.28 + st.seedOffset * 2.1) > 0.92) {
          pose = 'stand-idle';
        }
        st.auraColor.lerp(atmo.alertActive ? _colorDanger : st.baseAuraColor, dt * 3);
        st.auraIntensity = damp(st.auraIntensity, rig.def.tier === 'CEO' ? 0.62 : rig.def.tier === 'DIRECTOR' ? 0.38 : 0.18, 4, dt);
        applyPose(rig, st, pose, globalTime, dt, selectedHeroId === id);
      });
    }

    // 2. Animate Palace Centerpiece ("شمس الذهب" reacts to real market direction + mode)
    const speedFactor = 1 + clamp01(atmo.volatilityPct / 2.0) * 1.4;
    palace.sunCore.rotation.y += dt * 0.42 * speedFactor;
    palace.sunCore.rotation.x += dt * 0.16 * speedFactor;
    palace.sunRingA.rotation.z += dt * 0.55 * speedFactor;
    palace.sunRingB.rotation.y -= dt * 0.42 * speedFactor;
    palace.sunRingC.rotation.z += dt * 0.28 * speedFactor;
    palace.sunGroup.position.y = HALL_LAYOUT.sunPos[1] + Math.sin(globalTime * 1.3) * 0.16;

    // Color mood for Sun & Table ring
    let moodColor = _colorSunBase;
    let ringColor = _colorBlue;
    if (atmo.alertActive || atmo.halted || mode === 'loss-review') {
      moodColor = _colorDanger;
      ringColor = _colorDanger;
    } else if (mode === 'profit-celebrate' || atmo.priceDirection === 'up') {
      moodColor = _colorProfit;
      ringColor = _colorProfit;
    } else if (atmo.priceDirection === 'down') {
      ringColor = _colorDanger;
    }

    palace.sunCoreMat.emissive.lerp(moodColor, dtClamped * 3.5);
    palace.sunGlowMat.color.lerp(mode === 'profit-celebrate' ? _colorProfit : _colorGold, dtClamped * 3.5);
    palace.tableRingMat.color.lerp(ringColor, dtClamped * 4);
    palace.tableRingMat.emissive.lerp(ringColor, dtClamped * 4);
    palace.sunLight.intensity = 3.5 + Math.sin(globalTime * 2.2) * 0.35 + (atmo.alertActive ? 0.6 : 0);
    palace.sunLight.color.lerp(atmo.alertActive || atmo.halted ? _colorDanger : _colorGold, dtClamped * 3);

    // 3. Stars move with market pulse & Golden dust floats softly
    palace.stars.rotation.y += dt * 0.015 * speedFactor;
    const dustArr = dustAttr.array as Float32Array;
    const dCount = dustArr.length / 3;
    for (let i = 0; i < dCount; i++) {
      const ix = i * 3;
      dustArr[ix + 1] = palace.dustBasePos[ix + 1] + Math.sin(globalTime * 0.9 + i * 0.7) * 0.42;
      dustArr[ix] = palace.dustBasePos[ix] + Math.cos(globalTime * 0.35 + i * 0.45) * 0.28;
    }
    dustAttr.needsUpdate = true;

    // 4. Brazier flame flicker
    palace.brazierFlames.forEach((f, i) => {
      const flick = 0.88 + Math.sin(globalTime * 9.5 + i * 2.2) * 0.14;
      f.scale.set(1, flick, 1);
    });

    // 5. Shockwave & Aura Burst FX
    if (shockwaveTimer >= 0) {
      shockwaveTimer += dtClamped;
      const p = shockwaveTimer / 1.45;
      if (p >= 1) {
        shockwaveTimer = -1;
        palace.shockwaveRing.visible = false;
      } else {
        const s = 1 + smoothstep(p) * 16.5;
        palace.shockwaveRing.scale.set(s, s, 1);
        palace.shockwaveMat.opacity = (1 - p) * 0.92;
      }
    }

    if (auraBurstTimer >= 0) {
      auraBurstTimer += dtClamped;
      const p = auraBurstTimer / 1.15;
      if (p >= 1) {
        auraBurstTimer = -1;
        palace.auraBurstRing.visible = false;
      } else {
        const s = 0.8 + smoothstep(p) * 9.2;
        palace.auraBurstRing.scale.set(s, s, s);
        palace.auraBurstMat.opacity = (1 - p) * 0.85;
      }
    }

    // Decay camera shake smoothly
    shakeIntensity = damp(shakeIntensity, 0, 5.2, dtClamped);

    return { shakeIntensity, caption, focusHeroIds };
  };

  const getHeroWorldPosition = (heroId: string, out: THREE.Vector3): boolean => {
    const st = heroStates.get(heroId);
    if (!st) return false;
    out.set(st.x, st.y, st.z);
    return true;
  };

  return {
    setMode,
    getMode: () => mode,
    setAtmosphere: (next) => {
      atmo = next;
    },
    setSelectedHero: (heroId) => {
      selectedHeroId = heroId;
    },
    update,
    getCameraCue,
    getHeroWorldPosition,
  };
}
