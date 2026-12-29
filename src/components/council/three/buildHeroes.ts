import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HERO_CATALOG, PALACE_COLORS, type HeroDefinition } from './councilHeroCatalog';
import type { ProceduralTextureBundle } from './proceduralTextures';

export interface HeroRig {
  def: HeroDefinition;
  root: THREE.Group;
  pelvis: THREE.Group;
  spine: THREE.Group;
  head: THREE.Group;
  leftShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightShoulder: THREE.Group;
  rightElbow: THREE.Group;
  leftHip: THREE.Group;
  leftKnee: THREE.Group;
  rightHip: THREE.Group;
  rightKnee: THREE.Group;
  cape: THREE.Group;
  auraRing: THREE.Mesh;
  auraMat: THREE.MeshBasicMaterial;
  auraGlow: THREE.Sprite;
  auraGlowMat: THREE.SpriteMaterial;
  propGroup?: THREE.Group;
  falcon?: {
    group: THREE.Group;
    leftWing: THREE.Group;
    rightWing: THREE.Group;
    tail: THREE.Group;
    flareMat: THREE.MeshBasicMaterial;
  };
  hitbox: THREE.Mesh;
  headAnchor: THREE.Object3D;
  contactShadow: THREE.Mesh;
  customGlbContainer: THREE.Group;
}

export interface HeroesBundle {
  group: THREE.Group;
  rigs: Map<string, HeroRig>;
  hitboxes: THREE.Mesh[];
  attachOptionalGlb: (heroId: string, url: string) => Promise<boolean>;
  dispose: () => void;
}

function buildHairGroup(
  style: HeroDefinition['hairStyle'],
  hairMat: THREE.Material,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T
): THREE.Group {
  const hair = new THREE.Group();

  // Base cap
  const cap = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.185, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62)), hairMat);
  cap.position.y = 0.03;
  hair.add(cap);

  const spikeGeo = trackGeo(new THREE.ConeGeometry(0.068, 0.28, 5));

  if (style === 'CROWN_SPIKE') {
    // Iconic swept-back white anime locks for صقر العرش
    const specs: Array<[number, number, number, number, number, number, number]> = [
      [0, 0.16, -0.06, -0.55, 0, 0, 1.3],
      [-0.1, 0.13, -0.05, -0.5, 0, 0.45, 1.15],
      [0.1, 0.13, -0.05, -0.5, 0, -0.45, 1.15],
      [-0.14, 0.06, -0.08, -0.7, 0.3, 0.72, 1.05],
      [0.14, 0.06, -0.08, -0.7, -0.3, -0.72, 1.05],
      [-0.08, 0.08, 0.12, 0.65, 0, 0.35, 0.8],
      [0.08, 0.08, 0.12, 0.65, 0, -0.35, 0.8],
    ];
    specs.forEach(([x, y, z, rx, ry, rz, s]) => {
      const m = new THREE.Mesh(spikeGeo, hairMat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.scale.setScalar(s);
      hair.add(m);
    });
  } else if (style === 'ICE_SWEEP') {
    for (let i = -2; i <= 2; i++) {
      const m = new THREE.Mesh(spikeGeo, hairMat);
      m.position.set(i * 0.06, 0.12 - Math.abs(i) * 0.02, -0.07);
      m.rotation.set(-0.62, i * 0.18, i * -0.25);
      m.scale.set(0.85, 1.15, 0.85);
      hair.add(m);
    }
    const bang = new THREE.Mesh(spikeGeo, hairMat);
    bang.position.set(0.06, 0.04, 0.14);
    bang.rotation.set(1.1, 0, -0.22);
    bang.scale.set(0.75, 0.8, 0.75);
    hair.add(bang);
  } else if (style === 'REGAL_LONG') {
    const longBack = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.16, 0.24, 0.62, 10, 1, false, Math.PI * 0.15, Math.PI * 0.7)), hairMat);
    longBack.position.set(0, -0.2, -0.08);
    longBack.rotation.y = Math.PI;
    hair.add(longBack);
    [-0.14, 0.14].forEach((sx) => {
      const sideLock = new THREE.Mesh(spikeGeo, hairMat);
      sideLock.position.set(sx, -0.06, 0.06);
      sideLock.rotation.set(0.15, 0, Math.PI + (sx < 0 ? -0.15 : 0.15));
      sideLock.scale.set(0.7, 1.35, 0.65);
      hair.add(sideLock);
    });
  } else if (style === 'HOODED_SAGE') {
    const hood = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.24, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.72)), hairMat);
    hood.position.set(0, 0.02, -0.04);
    hood.rotation.x = -0.15;
    hair.add(hood);
    const point = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.18, 0.36, 8)), hairMat);
    point.position.set(0, 0.12, -0.24);
    point.rotation.x = -1.2;
    hair.add(point);
  } else if (style === 'SHORT_GUARD') {
    for (let i = -1; i <= 1; i++) {
      const m = new THREE.Mesh(spikeGeo, hairMat);
      m.position.set(i * 0.08, 0.15, 0.02);
      m.rotation.set(-0.25, 0, i * -0.2);
      m.scale.set(0.95, 0.7, 0.9);
      hair.add(m);
    }
  } else {
    const offset = style === 'KNIGHT_A' ? 1 : -1;
    for (let i = -2; i <= 2; i++) {
      const m = new THREE.Mesh(spikeGeo, hairMat);
      m.position.set(i * 0.055, 0.13, -0.02);
      m.rotation.set(-0.35 + Math.abs(i) * 0.08, 0, (i * -0.28 + offset * 0.14));
      m.scale.set(0.8, 0.9, 0.8);
      hair.add(m);
    }
  }

  return hair;
}

function buildFieryFalcon(
  textures: ProceduralTextureBundle,
  trackGeo: <T extends THREE.BufferGeometry>(g: T) => T,
  trackMat: <T extends THREE.Material>(m: T) => T
) {
  const group = new THREE.Group();
  group.name = 'FieryGoldenFalcon';

  const coreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd76a,
      emissive: 0xff7a1a,
      emissiveIntensity: 1.55,
      roughness: 0.25,
      metalness: 0.75,
    })
  );
  const flareMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xff9b2f,
      transparent: true,
      opacity: 0.84,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const tipMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: PALACE_COLORS.goldBright,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );

  // Body + chest crest
  const body = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.46, 1.8, 8)), coreMat);
  body.rotation.x = 0.25;
  group.add(body);

  const head = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.32, 12, 10)), coreMat);
  head.position.set(0, 0.96, 0.26);
  group.add(head);

  const beak = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.11, 0.36, 5)), tipMat);
  beak.position.set(0, 0.92, 0.62);
  beak.rotation.x = Math.PI * 0.56;
  group.add(beak);

  // Articulated swept flame wings
  const buildWing = (side: 1 | -1) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.32, 0.38, -0.05);

    for (let f = 0; f < 5; f++) {
      const featherLen = 2.6 - f * 0.3;
      const featherW = 0.42 - f * 0.04;
      const geo = trackGeo(new THREE.ConeGeometry(featherW, featherLen, 4));
      geo.translate(0, featherLen * 0.48, 0);
      geo.rotateZ(side * -(Math.PI * 0.46 - f * 0.14));
      const mesh = new THREE.Mesh(geo, f % 2 === 0 ? tipMat : flareMat);
      mesh.position.set(side * (f * 0.2), 0.15 - f * 0.16, -f * 0.14);
      mesh.rotation.y = side * -0.18;
      pivot.add(mesh);
    }
    return pivot;
  };

  const leftWing = buildWing(-1);
  const rightWing = buildWing(1);
  group.add(leftWing, rightWing);

  // Fanned tail feathers
  const tail = new THREE.Group();
  tail.position.set(0, -0.82, -0.2);
  for (let t = -2; t <= 2; t++) {
    const tGeo = trackGeo(new THREE.ConeGeometry(0.18, 1.35, 4));
    tGeo.translate(0, -0.68, 0);
    const fm = new THREE.Mesh(tGeo, t === 0 ? tipMat : flareMat);
    fm.rotation.z = t * 0.22;
    fm.rotation.x = -0.35;
    tail.add(fm);
  }
  group.add(tail);

  // Halo sprite behind falcon
  const halo = new THREE.Sprite(
    trackMat(
      new THREE.SpriteMaterial({
        map: textures.radialGlow,
        color: 0xffa838,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    )
  );
  halo.scale.set(7.4, 6.2, 1);
  halo.position.set(0, 0.3, -0.3);
  group.add(halo);

  return { group, leftWing, rightWing, tail, flareMat };
}

export function buildHeroes(textures: ProceduralTextureBundle, liteMode: boolean): HeroesBundle {
  const group = new THREE.Group();
  group.name = 'CouncilHeroesGroup';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Shared armor / skin / trim PBR materials
  const armorDarkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0b0e19,
      roughness: 0.36,
      metalness: 0.62,
    })
  );
  const goldTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.gold,
      roughness: 0.2,
      metalness: 0.94,
    })
  );
  const skinMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf1d5c2,
      roughness: 0.62,
      metalness: 0.02,
    })
  );
  const shadowGeo = trackGeo(new THREE.PlaneGeometry(1.15, 1.15));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    })
  );
  const hitboxGeo = trackGeo(new THREE.CapsuleGeometry(0.45, 1.25, 4, 8));
  const hitboxMat = trackMat(
    new THREE.MeshBasicMaterial({
      visible: false,
    })
  );

  // Shared limb geometries
  const thighGeo = trackGeo(new THREE.CylinderGeometry(0.095, 0.072, 0.44, 10));
  const shinGeo = trackGeo(new THREE.CylinderGeometry(0.072, 0.064, 0.44, 10));
  const bootGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.11, 0.26));
  const upperArmGeo = trackGeo(new THREE.CylinderGeometry(0.068, 0.056, 0.32, 10));
  const forearmGeo = trackGeo(new THREE.CylinderGeometry(0.056, 0.048, 0.3, 10));
  const handGeo = trackGeo(new THREE.SphereGeometry(0.056, 8, 8));
  const headGeo = trackGeo(new THREE.SphereGeometry(0.17, 16, 14));
  const eyeGeo = trackGeo(new THREE.SphereGeometry(0.026, 8, 8));

  const rigs = new Map<string, HeroRig>();
  const hitboxes: THREE.Mesh[] = [];

  for (const def of HERO_CATALOG) {
    const heroRoot = new THREE.Group();
    heroRoot.name = `Hero_${def.id}`;
    heroRoot.scale.setScalar(def.scale);
    heroRoot.position.set(def.deskPos[0], def.deskPos[1], def.deskPos[2]);
    heroRoot.rotation.y = def.deskFacingY;

    const accentColor = new THREE.Color(def.accentHex);
    const auraColor = new THREE.Color(def.auraHex);

    const accentMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: accentColor,
        emissive: accentColor,
        emissiveIntensity: def.tier === 'CEO' ? 1.5 : 0.9,
        roughness: 0.2,
        metalness: 0.5,
      })
    );
    const capeMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(def.capeHex),
        roughness: 0.68,
        metalness: 0.15,
        side: THREE.DoubleSide,
      })
    );
    const hairMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(def.hairHex),
        emissive: def.tier === 'CEO' ? 0x3b3522 : 0x000000,
        emissiveIntensity: def.tier === 'CEO' ? 0.35 : 0,
        roughness: 0.48,
        metalness: 0.12,
      })
    );

    // Contact shadow grounding
    const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    contactShadow.position.y = 0.02;
    heroRoot.add(contactShadow);

    // Ground aura ring
    const auraMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: auraColor,
        transparent: true,
        opacity: def.tier === 'CEO' ? 0.62 : def.tier === 'DIRECTOR' ? 0.45 : 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const auraRing = new THREE.Mesh(
      trackGeo(new THREE.RingGeometry(def.tier === 'CEO' ? 0.68 : 0.5, def.tier === 'CEO' ? 0.86 : 0.6, 36)),
      auraMat
    );
    auraRing.rotation.x = -Math.PI / 2;
    auraRing.position.y = 0.032;
    heroRoot.add(auraRing);

    const auraGlowMat = trackMat(
      new THREE.SpriteMaterial({
        map: textures.radialGlow,
        color: auraColor,
        transparent: true,
        opacity: def.tier === 'CEO' ? 0.48 : def.tier === 'DIRECTOR' ? 0.3 : 0.12,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    const auraGlow = new THREE.Sprite(auraGlowMat);
    auraGlow.position.set(0, 1.15, -0.05);
    auraGlow.scale.set(def.tier === 'CEO' ? 3.4 : 2.1, def.tier === 'CEO' ? 3.6 : 2.2, 1);
    heroRoot.add(auraGlow);

    // Pelvis (root of articulated hierarchy)
    const pelvis = new THREE.Group();
    pelvis.position.y = 0.94;
    heroRoot.add(pelvis);

    const waist = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.16, 0.18, 0.2, 10)), armorDarkMat);
    waist.scale.set(def.shoulderWidth, 1, 0.8);
    pelvis.add(waist);

    const belt = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.17, 0.028, 8, 20)), goldTrimMat);
    belt.rotation.x = Math.PI / 2;
    belt.scale.set(def.shoulderWidth, 0.85, 1);
    belt.position.y = 0.06;
    pelvis.add(belt);

    // Spine & sculpted chest armor
    const spine = new THREE.Group();
    spine.position.y = 0.1;
    pelvis.add(spine);

    const chest = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.22 * def.shoulderWidth, 0.155, 0.46, 12)), armorDarkMat);
    chest.position.y = 0.24;
    chest.scale.set(1, 1, 0.72);
    chest.castShadow = !liteMode;
    spine.add(chest);

    const chestTrim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.32 * def.shoulderWidth, 0.08, 0.24)), goldTrimMat);
    chestTrim.position.set(0, 0.36, 0.06);
    spine.add(chestTrim);

    const coreEmblem = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.062, 0)), accentMat);
    coreEmblem.position.set(0, 0.31, 0.17);
    spine.add(coreEmblem);

    // Shoulder Pauldrons
    const pauldronGeo = trackGeo(new THREE.SphereGeometry(def.tier === 'CEO' || def.id === 'MGR-003' ? 0.145 : 0.115, 10, 8));
    [-1, 1].forEach((side) => {
      const p = new THREE.Mesh(pauldronGeo, def.tier === 'KNIGHT' ? armorDarkMat : goldTrimMat);
      p.position.set(side * (0.26 * def.shoulderWidth), 0.44, 0);
      p.scale.set(1.2, 0.72, 1.0);
      spine.add(p);
      const pRim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.095, 0.016, 6, 16)), accentMat);
      pRim.position.set(side * (0.26 * def.shoulderWidth), 0.41, 0);
      pRim.rotation.y = Math.PI / 2;
      spine.add(pRim);
    });

    // Head + Anime Hair + Glowing Eyes
    const head = new THREE.Group();
    head.position.set(0, 0.56, 0);
    spine.add(head);

    const neck = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.06, 0.072, 0.12, 8)), skinMat);
    neck.position.y = -0.04;
    head.add(neck);

    const headMesh = new THREE.Mesh(headGeo, skinMat);
    headMesh.position.y = 0.11;
    headMesh.scale.set(0.92, 1.04, 0.96);
    headMesh.castShadow = !liteMode;
    head.add(headMesh);

    const eyeMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: def.tier === 'CEO' ? PALACE_COLORS.goldBright : accentColor,
      })
    );
    [-0.056, 0.056].forEach((ex) => {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(ex, 0.1, 0.148);
      eye.scale.set(1.15, 0.65, 0.4);
      head.add(eye);
    });

    const hairGroup = buildHairGroup(def.hairStyle, def.hairStyle === 'HOODED_SAGE' ? capeMat : hairMat, trackGeo);
    hairGroup.position.y = 0.12;
    head.add(hairGroup);

    // Subtle royal crown / visor accent for CEO & Directors
    if (def.tier === 'CEO') {
      const circlet = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.165, 0.02, 6, 20)), goldTrimMat);
      circlet.rotation.x = Math.PI / 2 + 0.12;
      circlet.position.y = 0.2;
      head.add(circlet);
    }

    // Floating signature props for Directors
    let propGroup: THREE.Group | undefined;
    if (def.id === 'MGR-001') {
      propGroup = new THREE.Group();
      const visor = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.45, 0.018, 6, 32)), accentMat);
      visor.rotation.x = Math.PI / 2;
      visor.position.y = 0.26;
      propGroup.add(visor);
      spine.add(propGroup);
    } else if (def.id === 'MGR-002') {
      propGroup = new THREE.Group();
      const grid = new THREE.Mesh(
        trackGeo(new THREE.RingGeometry(0.42, 0.56, 4)),
        trackMat(new THREE.MeshBasicMaterial({ color: PALACE_COLORS.goldBright, wireframe: true, side: THREE.DoubleSide }))
      );
      grid.position.set(0, 0.35, -0.35);
      propGroup.add(grid);
      spine.add(propGroup);
    } else if (def.id === 'MGR-003') {
      propGroup = new THREE.Group();
      const shield = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 6)), goldTrimMat);
      shield.rotation.x = Math.PI / 2;
      shield.position.set(0.48, 0.24, 0.12);
      propGroup.add(shield);
      spine.add(propGroup);
    } else if (def.id === 'MGR-004') {
      propGroup = new THREE.Group();
      for (let s = 0; s < 3; s++) {
        const scrollRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.48 + s * 0.12, 0.014, 6, 24)), accentMat);
        scrollRing.rotation.set(Math.PI / 2 + s * 0.35, s * 0.6, 0);
        scrollRing.position.y = 0.25 + s * 0.08;
        propGroup.add(scrollRing);
      }
      spine.add(propGroup);
    }

    // Layered flowing cape (pivoted at upper back)
    const cape = new THREE.Group();
    cape.position.set(0, 0.45, -0.14);
    const capeW = def.tier === 'CEO' ? 0.86 : def.tier === 'DIRECTOR' ? 0.68 : 0.46;
    const capeL = def.tier === 'CEO' ? 1.38 : def.tier === 'DIRECTOR' ? 1.15 : 0.88;
    const capeMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(capeW, capeL, 2, 4)), capeMat);
    capeMesh.position.set(0, -capeL * 0.5, -0.06);
    capeMesh.rotation.x = 0.12;
    cape.add(capeMesh);
    if (def.tier !== 'KNIGHT') {
      const capeEdge = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(capeW * 1.02, 0.04, 0.02)), goldTrimMat);
      capeEdge.position.set(0, -capeL, -0.12);
      cape.add(capeEdge);
    }
    spine.add(cape);

    // Articulated Arms
    const buildArm = (side: -1 | 1) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * (0.26 * def.shoulderWidth), 0.4, 0);
      const upper = new THREE.Mesh(upperArmGeo, armorDarkMat);
      upper.position.y = -0.16;
      upper.castShadow = !liteMode;
      shoulder.add(upper);

      const elbow = new THREE.Group();
      elbow.position.y = -0.32;
      const lower = new THREE.Mesh(forearmGeo, side === 1 && def.tier !== 'KNIGHT' ? goldTrimMat : armorDarkMat);
      lower.position.y = -0.15;
      elbow.add(lower);

      const hand = new THREE.Mesh(handGeo, skinMat);
      hand.position.y = -0.32;
      elbow.add(hand);

      shoulder.add(elbow);
      spine.add(shoulder);
      return { shoulder, elbow };
    };
    const leftArm = buildArm(-1);
    const rightArm = buildArm(1);

    // Articulated Legs
    const buildLeg = (side: -1 | 1) => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.115, -0.04, 0);
      const thigh = new THREE.Mesh(thighGeo, armorDarkMat);
      thigh.position.y = -0.22;
      thigh.castShadow = !liteMode;
      hip.add(thigh);

      const knee = new THREE.Group();
      knee.position.y = -0.44;
      const shin = new THREE.Mesh(shinGeo, def.tier === 'CEO' ? goldTrimMat : armorDarkMat);
      shin.position.y = -0.22;
      knee.add(shin);

      const boot = new THREE.Mesh(bootGeo, goldTrimMat);
      boot.position.set(0, -0.44, 0.05);
      knee.add(boot);

      hip.add(knee);
      pelvis.add(hip);
      return { hip, knee };
    };
    const leftLeg = buildLeg(-1);
    const rightLeg = buildLeg(1);

    // CEO Fiery Golden Falcon floating behind him
    let falcon: HeroRig['falcon'];
    if (def.tier === 'CEO') {
      const builtFalcon = buildFieryFalcon(textures, trackGeo, trackMat);
      builtFalcon.group.position.set(0, 2.75, -1.25);
      builtFalcon.group.scale.setScalar(0.88);
      heroRoot.add(builtFalcon.group);
      falcon = builtFalcon;
    }

    // Optional drop-in container for future external GLB models
    const customGlbContainer = new THREE.Group();
    customGlbContainer.visible = false;
    heroRoot.add(customGlbContainer);

    // Dedicated raycasting proxy hitbox on layer 1
    const hitbox = new THREE.Mesh(hitboxGeo, hitboxMat);
    hitbox.position.set(0, 1.05, 0);
    hitbox.userData.heroId = def.id;
    hitbox.layers.set(1);
    heroRoot.add(hitbox);
    hitboxes.push(hitbox);

    // Head label anchor for HTML overlay projection
    const headAnchor = new THREE.Object3D();
    headAnchor.position.set(0, 2.15, 0);
    heroRoot.add(headAnchor);

    group.add(heroRoot);

    rigs.set(def.id, {
      def,
      root: heroRoot,
      pelvis,
      spine,
      head,
      leftShoulder: leftArm.shoulder,
      leftElbow: leftArm.elbow,
      rightShoulder: rightArm.shoulder,
      rightElbow: rightArm.elbow,
      leftHip: leftLeg.hip,
      leftKnee: leftLeg.knee,
      rightHip: rightLeg.hip,
      rightKnee: rightLeg.knee,
      cape,
      auraRing,
      auraMat,
      auraGlow,
      auraGlowMat,
      propGroup,
      falcon,
      hitbox,
      headAnchor,
      contactShadow,
      customGlbContainer,
    });
  }

  // Clean hook ready for external rigged .glb anime hero assets when provided later
  const gltfLoader = new GLTFLoader();
  const attachOptionalGlb = async (heroId: string, url: string): Promise<boolean> => {
    const rig = rigs.get(heroId);
    if (!rig || !url.trim()) return false;
    try {
      const gltf = await gltfLoader.loadAsync(url);
      rig.customGlbContainer.clear();
      rig.customGlbContainer.add(gltf.scene);
      rig.customGlbContainer.visible = true;
      rig.pelvis.visible = false;
      return true;
    } catch {
      return false;
    }
  };

  return {
    group,
    rigs,
    hitboxes,
    attachOptionalGlb,
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
