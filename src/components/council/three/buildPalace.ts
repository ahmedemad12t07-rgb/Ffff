import * as THREE from 'three';
import { HALL_LAYOUT, HERO_CATALOG, PALACE_COLORS } from './councilHeroCatalog';
import type { ProceduralTextureBundle } from './proceduralTextures';

export interface PalaceHandles {
  root: THREE.Group;
  sunGroup: THREE.Group;
  sunCore: THREE.Mesh;
  sunCoreMat: THREE.MeshStandardMaterial;
  sunRingA: THREE.Mesh;
  sunRingB: THREE.Mesh;
  sunRingC: THREE.Mesh;
  sunGlowSprite: THREE.Sprite;
  sunGlowMat: THREE.SpriteMaterial;
  sunLight: THREE.PointLight;
  tableRingMat: THREE.MeshStandardMaterial;
  stars: THREE.Points;
  starsMat: THREE.PointsMaterial;
  dust: THREE.Points;
  dustBasePos: Float32Array;
  shockwaveRing: THREE.Mesh;
  shockwaveMat: THREE.MeshBasicMaterial;
  auraBurstRing: THREE.Mesh;
  auraBurstMat: THREE.MeshBasicMaterial;
  throneLight: THREE.PointLight;
  brazierFlames: THREE.Mesh[];
  deskScreenMats: Map<string, THREE.MeshStandardMaterial>;
  groundYAt: (x: number, z: number) => number;
  dispose: () => void;
}

export function buildPalace(textures: ProceduralTextureBundle, liteMode: boolean): PalaceHandles {
  const root = new THREE.Group();
  root.name = 'SupremeGoldPalace';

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

  // Core shared PBR materials (distinct roughness & metalness contrast)
  const marbleMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.marbleColor,
      roughnessMap: textures.marbleRoughness,
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.18,
    })
  );

  const obsidianMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x070a14,
      roughness: 0.34,
      metalness: 0.32,
    })
  );

  const goldMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: textures.goldBrushed,
      color: PALACE_COLORS.gold,
      roughness: 0.2,
      metalness: 0.94,
    })
  );

  const goldMatteMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xb9922b,
      roughness: 0.44,
      metalness: 0.85,
    })
  );

  const emissiveGoldMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.goldBright,
      emissive: PALACE_COLORS.gold,
      emissiveIntensity: 1.4,
      roughness: 0.18,
      metalness: 0.6,
    })
  );

  const navyTrimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.navy,
      roughness: 0.55,
      metalness: 0.25,
    })
  );

  // 1. Grand Circular Black Marble Floor
  const floorGeo = trackGeo(new THREE.CylinderGeometry(HALL_LAYOUT.floorRadius, HALL_LAYOUT.floorRadius + 0.8, 0.4, 64));
  const floor = new THREE.Mesh(floorGeo, marbleMat);
  floor.position.y = -0.2;
  floor.receiveShadow = !liteMode;
  root.add(floor);

  // Inlaid golden floor rings (polygonOffset prevents Z-fighting)
  const floorRingMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.gold,
      emissive: 0x6b4e10,
      emissiveIntensity: 0.35,
      roughness: 0.24,
      metalness: 0.92,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  [3.9, 6.7, 9.6, 13.8, 18.6, 24.0].forEach((r, idx) => {
    const ringGeo = trackGeo(new THREE.RingGeometry(r - (idx === 1 ? 0.12 : 0.06), r + (idx === 1 ? 0.12 : 0.06), 96));
    ringGeo.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, floorRingMat);
    ring.position.y = 0.014 + idx * 0.001;
    root.add(ring);
  });

  // Outer perimeter low gold balustrade ring
  const wallBaseGeo = trackGeo(new THREE.TorusGeometry(24.8, 0.32, 12, 72));
  wallBaseGeo.rotateX(Math.PI / 2);
  const wallBase = new THREE.Mesh(wallBaseGeo, obsidianMat);
  wallBase.position.y = 0.28;
  root.add(wallBase);

  // Radial gold inlay paths from desks to meeting table & throne
  const pathGeo = trackGeo(new THREE.PlaneGeometry(0.14, 15.5));
  pathGeo.rotateX(-Math.PI / 2);
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    const pathMesh = new THREE.Mesh(pathGeo, floorRingMat);
    pathMesh.position.set(Math.sin(angle) * 10.6, 0.012, Math.cos(angle) * 10.6);
    pathMesh.rotation.y = angle;
    root.add(pathMesh);
  }

  // 2. Monumental Columns (12 composite pillars) & Starry Celestial Dome
  const colRadius = 21.8;
  const colCount = 12;
  const colShaftGeo = trackGeo(new THREE.CylinderGeometry(0.55, 0.72, 13.8, 16));
  const colBaseGeo = trackGeo(new THREE.CylinderGeometry(1.05, 1.25, 0.85, 12));
  const colCapGeo = trackGeo(new THREE.CylinderGeometry(1.18, 0.7, 0.9, 12));
  const colBandGeo = trackGeo(new THREE.TorusGeometry(0.66, 0.08, 8, 24));
  colBandGeo.rotateX(Math.PI / 2);

  for (let i = 0; i < colCount; i++) {
    const ang = (i / colCount) * Math.PI * 2;
    const pillar = new THREE.Group();
    pillar.position.set(Math.cos(ang) * colRadius, 0, Math.sin(ang) * colRadius);

    const base = new THREE.Mesh(colBaseGeo, goldMatteMat);
    base.position.y = 0.425;
    pillar.add(base);

    const shaft = new THREE.Mesh(colShaftGeo, obsidianMat);
    shaft.position.y = 7.4;
    shaft.castShadow = !liteMode;
    pillar.add(shaft);

    [2.8, 6.8, 10.8].forEach((by) => {
      const band = new THREE.Mesh(colBandGeo, goldMat);
      band.position.y = by;
      pillar.add(band);
    });

    const cap = new THREE.Mesh(colCapGeo, goldMat);
    cap.position.y = 14.3;
    pillar.add(cap);

    // Subtle vertical light strip facing center
    const stripGeo = trackGeo(new THREE.BoxGeometry(0.08, 11.2, 0.08));
    const strip = new THREE.Mesh(stripGeo, emissiveGoldMat);
    strip.position.set(-Math.cos(ang) * 0.62, 7.2, -Math.sin(ang) * 0.62);
    strip.rotation.y = -ang;
    pillar.add(strip);

    root.add(pillar);
  }

  // Upper circular architrave ring
  const archGeo = trackGeo(new THREE.TorusGeometry(colRadius, 0.68, 14, 72));
  archGeo.rotateX(Math.PI / 2);
  const arch = new THREE.Mesh(archGeo, obsidianMat);
  arch.position.y = 14.8;
  root.add(arch);

  const archGoldGeo = trackGeo(new THREE.TorusGeometry(colRadius - 0.55, 0.16, 10, 72));
  archGoldGeo.rotateX(Math.PI / 2);
  const archGold = new THREE.Mesh(archGoldGeo, goldMat);
  archGold.position.y = 14.55;
  root.add(archGold);

  // Starry Dome shell (navy interior sky dome)
  const domeGeo = trackGeo(new THREE.SphereGeometry(HALL_LAYOUT.domeRadius, 36, 20, 0, Math.PI * 2, 0, Math.PI * 0.56));
  const domeMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x050817,
      side: THREE.BackSide,
      depthWrite: false,
    })
  );
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.position.y = 1.5;
  root.add(dome);

  // Golden dome meridian ribs
  for (let i = 0; i < 6; i++) {
    const ribGeo = trackGeo(new THREE.TorusGeometry(colRadius, 0.09, 8, 48, Math.PI));
    const rib = new THREE.Mesh(ribGeo, goldMatteMat);
    rib.position.y = 14.5;
    rib.rotation.y = (i * Math.PI) / 6;
    root.add(rib);
  }

  // Starfield inside dome
  const starCount = liteMode ? 420 : 1200;
  const starPositions = new Float32Array(starCount * 3);
  const starColors = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.random() * (Math.PI * 0.48);
    const r = HALL_LAYOUT.domeRadius - 1.2 - Math.random() * 1.5;
    starPositions[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
    starPositions[i * 3 + 1] = Math.cos(phi) * r + 2.0;
    starPositions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;

    const c = new THREE.Color();
    const pick = Math.random();
    if (pick < 0.6) c.setHex(0xfff4d4);
    else if (pick < 0.85) c.setHex(PALACE_COLORS.blue);
    else c.setHex(PALACE_COLORS.goldBright);
    starColors[i * 3] = c.r;
    starColors[i * 3 + 1] = c.g;
    starColors[i * 3 + 2] = c.b;
  }
  const starGeo = trackGeo(new THREE.BufferGeometry());
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
  const starsMat = trackMat(
    new THREE.PointsMaterial({
      size: liteMode ? 0.24 : 0.22,
      vertexColors: true,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const stars = new THREE.Points(starGeo, starsMat);
  root.add(stars);

  // Floating Golden Dust Particles
  const dustCount = liteMode ? 120 : 340;
  const dustPos = new Float32Array(dustCount * 3);
  const dustBasePos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    const r = 2 + Math.random() * 18;
    const a = Math.random() * Math.PI * 2;
    const y = 0.6 + Math.random() * 11.5;
    dustPos[i * 3] = Math.cos(a) * r;
    dustPos[i * 3 + 1] = y;
    dustPos[i * 3 + 2] = Math.sin(a) * r;
    dustBasePos[i * 3] = dustPos[i * 3];
    dustBasePos[i * 3 + 1] = y;
    dustBasePos[i * 3 + 2] = dustPos[i * 3 + 2];
  }
  const dustGeo = trackGeo(new THREE.BufferGeometry());
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = trackMat(
    new THREE.PointsMaterial({
      size: 0.14,
      map: textures.radialGlow,
      color: PALACE_COLORS.goldBright,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const dust = new THREE.Points(dustGeo, dustMat);
  root.add(dust);

  // 3. Centerpiece: "شمس الذهب" (Gold Sun — XAUUSD)
  const sunGroup = new THREE.Group();
  sunGroup.position.set(...HALL_LAYOUT.sunPos);
  sunGroup.name = 'GoldSunXAUUSD';

  const sunCoreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.goldBright,
      emissive: PALACE_COLORS.gold,
      emissiveIntensity: 1.65,
      roughness: 0.12,
      metalness: 0.92,
    })
  );
  const sunCore = new THREE.Mesh(trackGeo(new THREE.IcosahedronGeometry(1.18, 2)), sunCoreMat);
  sunGroup.add(sunCore);

  const sunFacet = new THREE.Mesh(
    trackGeo(new THREE.OctahedronGeometry(1.52, 0)),
    trackMat(
      new THREE.MeshStandardMaterial({
        color: PALACE_COLORS.gold,
        wireframe: true,
        emissive: PALACE_COLORS.gold,
        emissiveIntensity: 0.5,
        transparent: true,
        opacity: 0.42,
      })
    )
  );
  sunGroup.add(sunFacet);

  const ringMatGold = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.goldBright,
      emissive: 0x705110,
      emissiveIntensity: 0.55,
      roughness: 0.16,
      metalness: 0.96,
    })
  );
  const ringMatBlue = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.blue,
      emissive: PALACE_COLORS.blue,
      emissiveIntensity: 0.9,
      roughness: 0.25,
      metalness: 0.5,
    })
  );

  const sunRingA = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(2.05, 0.065, 10, 64)), ringMatGold);
  const sunRingB = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(2.55, 0.045, 10, 64)), ringMatBlue);
  sunRingB.rotation.x = Math.PI * 0.36;
  const sunRingC = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(3.02, 0.038, 10, 72)), ringMatGold);
  sunRingC.rotation.y = Math.PI * 0.25;
  sunRingC.rotation.x = Math.PI * 0.5;
  sunGroup.add(sunRingA, sunRingB, sunRingC);

  const sunGlowMat = trackMat(
    new THREE.SpriteMaterial({
      map: textures.radialGlow,
      color: PALACE_COLORS.goldBright,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const sunGlowSprite = new THREE.Sprite(sunGlowMat);
  sunGlowSprite.scale.set(9.2, 9.2, 1);
  sunGroup.add(sunGlowSprite);

  const sunLight = new THREE.PointLight(0xffd36e, 3.8, 34, 1.45);
  sunGroup.add(sunLight);
  root.add(sunGroup);

  // Subtle vertical light beam connecting Gold Sun down to Council Table
  const beamGeo = trackGeo(new THREE.CylinderGeometry(0.18, 2.25, 5.2, 24, 1, true));
  const beamMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: PALACE_COLORS.gold,
      transparent: true,
      opacity: 0.075,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.set(0, 3.45, 0);
  root.add(beam);

  // 4. Round Council Meeting Table
  const tableGroup = new THREE.Group();
  tableGroup.name = 'CouncilMeetingTable';

  const pedBase = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(1.55, 2.05, 0.26, 32)), goldMatteMat);
  pedBase.position.y = 0.13;
  pedBase.receiveShadow = !liteMode;
  tableGroup.add(pedBase);

  const pedCol = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.9, 1.25, 0.68, 24)), obsidianMat);
  pedCol.position.y = 0.52;
  tableGroup.add(pedCol);

  const tabletop = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(HALL_LAYOUT.tableRadius, HALL_LAYOUT.tableRadius - 0.16, 0.18, 48)),
    marbleMat
  );
  tabletop.position.y = HALL_LAYOUT.tableHeight - 0.09;
  tabletop.receiveShadow = !liteMode;
  tabletop.castShadow = !liteMode;
  tableGroup.add(tabletop);

  const tableTrim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(HALL_LAYOUT.tableRadius + 0.01, 0.06, 10, 64)), goldMat);
  tableTrim.rotation.x = Math.PI / 2;
  tableTrim.position.y = HALL_LAYOUT.tableHeight - 0.06;
  tableGroup.add(tableTrim);

  const tableRingMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: PALACE_COLORS.blue,
      emissive: PALACE_COLORS.blue,
      emissiveIntensity: 1.1,
      roughness: 0.2,
      metalness: 0.3,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    })
  );
  const tableHoloRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(1.55, 1.72, 64)), tableRingMat);
  tableHoloRing.rotation.x = -Math.PI / 2;
  tableHoloRing.position.y = HALL_LAYOUT.tableHeight + 0.012;
  tableGroup.add(tableHoloRing);

  const tableInnerMap = new THREE.Mesh(
    trackGeo(new THREE.CircleGeometry(1.5, 48)),
    trackMat(
      new THREE.MeshBasicMaterial({
        map: textures.holoScreen,
        transparent: true,
        opacity: 0.72,
      })
    )
  );
  tableInnerMap.rotation.x = -Math.PI / 2;
  tableInnerMap.position.y = HALL_LAYOUT.tableHeight + 0.01;
  tableGroup.add(tableInnerMap);

  root.add(tableGroup);

  // 5. High Throne Dais & Royal Throne for "صقر العرش" (CEO-001)
  const throneGroup = new THREE.Group();
  throneGroup.position.set(...HALL_LAYOUT.throneDaisPos);
  throneGroup.name = 'RoyalThronePlatform';

  // 3 stepped dais tiers
  const tier1 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(4.6, 5.1, 0.52, 16)), marbleMat);
  tier1.position.y = 0.26;
  tier1.receiveShadow = !liteMode;
  throneGroup.add(tier1);
  const tier1Trim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(4.62, 0.055, 8, 48)), goldMat);
  tier1Trim.rotation.x = Math.PI / 2;
  tier1Trim.position.y = 0.52;
  throneGroup.add(tier1Trim);

  const tier2 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(3.6, 4.05, 0.52, 16)), marbleMat);
  tier2.position.y = 0.78;
  tier2.receiveShadow = !liteMode;
  throneGroup.add(tier2);
  const tier2Trim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(3.62, 0.055, 8, 48)), goldMat);
  tier2Trim.rotation.x = Math.PI / 2;
  tier2Trim.position.y = 1.04;
  throneGroup.add(tier2Trim);

  const tier3 = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(2.7, 3.05, 0.51, 16)), obsidianMat);
  tier3.position.y = 1.295;
  tier3.receiveShadow = !liteMode;
  throneGroup.add(tier3);
  const tier3Trim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(2.72, 0.06, 8, 48)), emissiveGoldMat);
  tier3Trim.rotation.x = Math.PI / 2;
  tier3Trim.position.y = 1.55;
  throneGroup.add(tier3Trim);

  // Grand front stairs facing +Z toward the council table
  for (let s = 0; s < 3; s++) {
    const step = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.2 - s * 0.25, 0.52, 0.95)), obsidianMat);
    step.position.set(0, 0.26 + s * 0.51, 4.35 - s * 0.9);
    step.receiveShadow = !liteMode;
    throneGroup.add(step);
    const nosing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(3.22 - s * 0.25, 0.06, 0.09)), goldMat);
    nosing.position.set(0, 0.52 + s * 0.51, 4.82 - s * 0.9);
    throneGroup.add(nosing);
  }

  // Sculpted Royal High-Back Winged Throne
  const chair = new THREE.Group();
  chair.position.set(0, HALL_LAYOUT.throneTopY, -0.55);

  const seatBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.75, 0.55, 1.3)), navyTrimMat);
  seatBase.position.y = 0.275;
  chair.add(seatBase);

  const seatGold = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.86, 0.14, 1.38)), goldMat);
  seatGold.position.y = 0.52;
  chair.add(seatGold);

  const backCore = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.65, 3.3, 0.26)), obsidianMat);
  backCore.position.set(0, 2.05, -0.56);
  backCore.castShadow = !liteMode;
  chair.add(backCore);

  // Winged gold crown crest sides
  const wingGeo = trackGeo(new THREE.BoxGeometry(0.18, 2.8, 0.5));
  [-1, 1].forEach((side) => {
    const wing = new THREE.Mesh(wingGeo, goldMat);
    wing.position.set(side * 1.05, 2.25, -0.45);
    wing.rotation.z = side * -0.22;
    chair.add(wing);

    const arm = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.24, 0.55, 1.25)), goldMatteMat);
    arm.position.set(side * 0.88, 0.78, 0.02);
    chair.add(arm);
  });

  const crestCrown = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.36, 0)), emissiveGoldMat);
  crestCrown.position.set(0, 3.95, -0.52);
  chair.add(crestCrown);

  throneGroup.add(chair);

  // Twin Royal Braziers flanking the throne dais
  const brazierFlames: THREE.Mesh[] = [];
  [-4.4, 4.4].forEach((bx) => {
    const brazier = new THREE.Group();
    brazier.position.set(bx, 0, 2.2);
    const stem = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.22, 0.42, 2.15, 12)), obsidianMat);
    stem.position.y = 1.075;
    brazier.add(stem);
    const bowl = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.55, 0.26, 0.36, 12)), goldMat);
    bowl.position.y = 2.25;
    brazier.add(bowl);
    const flame = new THREE.Mesh(
      trackGeo(new THREE.ConeGeometry(0.32, 0.95, 8)),
      trackMat(
        new THREE.MeshBasicMaterial({
          color: PALACE_COLORS.goldBright,
          transparent: true,
          opacity: 0.92,
          blending: THREE.AdditiveBlending,
        })
      )
    );
    flame.position.y = 2.8;
    brazier.add(flame);
    brazierFlames.push(flame);
    throneGroup.add(brazier);
  });

  const throneLight = new THREE.PointLight(0xffca58, 2.4, 18, 1.5);
  throneLight.position.set(0, 5.2, 0.4);
  throneGroup.add(throneLight);

  root.add(throneGroup);

  // 6. Individual Workstations & Dual Floating Hologram Screens for the 4 Directors + 15 Knights
  const deskScreenMats = new Map<string, THREE.MeshStandardMaterial>();
  const deskTopGeo = trackGeo(new THREE.BoxGeometry(1.75, 0.1, 0.85));
  const deskLegGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.78, 0.56));
  const deskTrimGeo = trackGeo(new THREE.BoxGeometry(1.79, 0.04, 0.06));
  const seatGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.12, 0.62));
  const chairBackGeo = trackGeo(new THREE.BoxGeometry(0.64, 0.82, 0.1));
  const chairStemGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.28, 0.46, 10));
  const screenGeo = trackGeo(new THREE.PlaneGeometry(0.92, 0.54));
  const shadowPlaneGeo = trackGeo(new THREE.PlaneGeometry(2.6, 2.6));
  shadowPlaneGeo.rotateX(-Math.PI / 2);
  const contactMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    })
  );

  for (const hero of HERO_CATALOG) {
    if (hero.tier === 'CEO') continue;

    const station = new THREE.Group();
    station.position.set(hero.deskPos[0], 0, hero.deskPos[2]);
    station.rotation.y = hero.deskFacingY;

    // Grounded contact shadow beneath workstation
    const csh = new THREE.Mesh(shadowPlaneGeo, contactMat);
    csh.position.set(0, 0.018, 0.22);
    station.add(csh);

    // Desk positioned slightly ahead of the chair (+Z local faces toward Gold Sun)
    const deskZ = 0.76;
    const isDirector = hero.tier === 'DIRECTOR';
    const dScale = isDirector ? 1.18 : 1.0;

    const desk = new THREE.Group();
    desk.position.set(0, 0, deskZ);
    desk.scale.set(dScale, 1, dScale);

    const top = new THREE.Mesh(deskTopGeo, obsidianMat);
    top.position.y = 0.79;
    top.castShadow = !liteMode;
    top.receiveShadow = !liteMode;
    desk.add(top);

    const trim = new THREE.Mesh(deskTrimGeo, isDirector ? goldMat : goldMatteMat);
    trim.position.set(0, 0.82, 0.43);
    desk.add(trim);

    [-0.72, 0.72].forEach((lx) => {
      const leg = new THREE.Mesh(deskLegGeo, navyTrimMat);
      leg.position.set(lx, 0.39, 0);
      desk.add(leg);
    });

    // Dual floating hologram monitors tinted by department accent
    const accentColor = new THREE.Color(hero.accentHex);
    const scrMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: textures.holoScreen,
        color: accentColor,
        emissive: accentColor,
        emissiveIntensity: isDirector ? 0.85 : 0.62,
        transparent: true,
        opacity: 0.88,
        roughness: 0.15,
        metalness: 0.1,
        side: THREE.DoubleSide,
      })
    );
    deskScreenMats.set(hero.id, scrMat);

    const scrLeft = new THREE.Mesh(screenGeo, scrMat);
    scrLeft.position.set(-0.46, 1.24, 0.14);
    scrLeft.rotation.y = -0.24;
    desk.add(scrLeft);

    const scrRight = new THREE.Mesh(screenGeo, scrMat);
    scrRight.position.set(0.46, 1.24, 0.14);
    scrRight.rotation.y = 0.24;
    desk.add(scrRight);

    station.add(desk);

    // Ergonomic council chair centered at hero.deskPos
    const chairMesh = new THREE.Group();
    const stem = new THREE.Mesh(chairStemGeo, goldMatteMat);
    stem.position.y = 0.23;
    chairMesh.add(stem);

    const seat = new THREE.Mesh(seatGeo, navyTrimMat);
    seat.position.y = 0.48;
    chairMesh.add(seat);

    const back = new THREE.Mesh(chairBackGeo, isDirector ? goldMatteMat : obsidianMat);
    back.position.set(0, 0.9, -0.29);
    chairMesh.add(back);

    station.add(chairMesh);
    root.add(station);
  }

  // 7. Ground-Slam Shockwave Ring & Aura Burst Ring (animated during dramatic decisions)
  const shockwaveMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: PALACE_COLORS.goldBright,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const shockwaveRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(0.6, 1.25, 64)), shockwaveMat);
  shockwaveRing.rotation.x = -Math.PI / 2;
  shockwaveRing.position.set(HALL_LAYOUT.groundSlamPos[0], 0.08, HALL_LAYOUT.groundSlamPos[2]);
  shockwaveRing.visible = false;
  root.add(shockwaveRing);

  const auraBurstMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: PALACE_COLORS.blue,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  const auraBurstRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(1.4, 0.12, 12, 64)), auraBurstMat);
  auraBurstRing.rotation.x = Math.PI / 2;
  auraBurstRing.position.set(0, 1.35, 0);
  auraBurstRing.visible = false;
  root.add(auraBurstRing);

  // Height helper for grounded hero feet
  const groundYAt = (x: number, z: number): number => {
    const dx = x - HALL_LAYOUT.throneDaisPos[0];
    const dz = z - HALL_LAYOUT.throneDaisPos[2];
    const dist = Math.hypot(dx, dz);
    if (dist <= 2.85) return HALL_LAYOUT.throneTopY;
    if (dist <= 3.85) return 1.04;
    if (dist <= 4.85) return 0.52;
    return 0;
  };

  return {
    root,
    sunGroup,
    sunCore,
    sunCoreMat,
    sunRingA,
    sunRingB,
    sunRingC,
    sunGlowSprite,
    sunGlowMat,
    sunLight,
    tableRingMat,
    stars,
    starsMat,
    dust,
    dustBasePos,
    shockwaveRing,
    shockwaveMat,
    auraBurstRing,
    auraBurstMat,
    throneLight,
    brazierFlames,
    deskScreenMats,
    groundYAt,
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
