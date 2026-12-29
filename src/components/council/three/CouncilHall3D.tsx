import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildHeroes } from './buildHeroes';
import { buildPalace } from './buildPalace';
import { HERO_BY_ID, PALACE_COLORS } from './councilHeroCatalog';
import {
  createCouncilSimulation,
  type CouncilSceneMode,
  type MarketAtmosphere,
  type SimCaption,
} from './councilSimulation';
import { createPalaceTextures } from './proceduralTextures';
import { playAuraBurstSound, playDecisionSlamSound, playMindSelectSound } from '../councilAudio';

export interface ProjectedLabel {
  id: string;
  personaAr: string;
  roleTitleAr: string;
  x: number;
  y: number;
  auraHex: string;
  isSelected: boolean;
}

interface CouncilHall3DProps {
  mode: CouncilSceneMode;
  liteMode: boolean;
  muted: boolean;
  selectedHeroId: string | null;
  followHeroId: string | null;
  atmosphere: MarketAtmosphere;
  cameraPresetTrigger: { key: number; target: 'scene' | 'throne' | 'overview' | 'table' };
  onSelectHero: (heroId: string | null) => void;
  onCaptionChange: (caption: SimCaption) => void;
}

// Pre-allocated scratch vectors (zero allocations inside render loop)
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _heroPos = new THREE.Vector3();
const _projPos = new THREE.Vector3();
const _prevFollowPos = new THREE.Vector3();

function detectSoftwareGl(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return false;
    const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    return /SwiftShader|llvmpipe|Software|Subzero/i.test(renderer);
  } catch {
    return false;
  }
}

export const CouncilHall3D: React.FC<CouncilHall3DProps> = ({
  mode,
  liteMode,
  muted,
  selectedHeroId,
  followHeroId,
  atmosphere,
  cameraPresetTrigger,
  onSelectHero,
  onCaptionChange,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [contextLost, setContextLost] = useState(false);
  const [labels, setLabels] = useState<ProjectedLabel[]>([]);

  // Live refs read inside the WebGL loop without recreating the renderer
  const modeRef = useRef(mode);
  const mutedRef = useRef(muted);
  const selectedRef = useRef(selectedHeroId);
  const followRef = useRef(followHeroId);
  const atmoRef = useRef(atmosphere);
  const onSelectRef = useRef(onSelectHero);
  const onCaptionRef = useRef(onCaptionChange);
  const simRef = useRef<ReturnType<typeof createCouncilSimulation> | null>(null);
  const cameraGoalActiveRef = useRef(true);
  const hasPrevFollowRef = useRef(false);
  const userOrbitedRef = useRef(false);

  modeRef.current = mode;
  mutedRef.current = muted;
  selectedRef.current = selectedHeroId;
  followRef.current = followHeroId;
  atmoRef.current = atmosphere;
  onSelectRef.current = onSelectHero;
  onCaptionRef.current = onCaptionChange;

  // Apply mode switches smoothly
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.setMode(mode);
    const cue = sim.getCameraCue(mode);
    _camGoalPos.copy(cue.position);
    _camGoalTarget.copy(cue.target);
    cameraGoalActiveRef.current = true;
    userOrbitedRef.current = false;
  }, [mode]);

  // Apply camera preset buttons
  useEffect(() => {
    const sim = simRef.current;
    if (!sim || cameraPresetTrigger.key === 0) return;
    if (cameraPresetTrigger.target === 'throne') {
      _camGoalPos.set(0, 4.6, -4.2);
      _camGoalTarget.set(0, 3.1, -13.2);
    } else if (cameraPresetTrigger.target === 'table') {
      _camGoalPos.set(0, 5.2, 7.6);
      _camGoalTarget.set(0, 1.3, 0);
    } else if (cameraPresetTrigger.target === 'overview') {
      const cue = sim.getCameraCue('overview');
      _camGoalPos.copy(cue.position);
      _camGoalTarget.copy(cue.target);
    } else {
      const cue = sim.getCameraCue(modeRef.current);
      _camGoalPos.copy(cue.position);
      _camGoalTarget.copy(cue.target);
    }
    cameraGoalActiveRef.current = true;
    userOrbitedRef.current = false;
  }, [cameraPresetTrigger]);

  // Sync hero selection highlight & follow reset
  useEffect(() => {
    simRef.current?.setSelectedHero(selectedHeroId);
  }, [selectedHeroId]);

  useEffect(() => {
    hasPrevFollowRef.current = false;
  }, [followHeroId]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    setContextLost(false);

    // Renderer creation with safe hardware/software detection
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !liteMode,
        powerPreference: liteMode ? 'low-power' : 'high-performance',
      });
    } catch {
      setContextLost(true);
      return;
    }

    const gl = renderer.getContext();
    const isSoftwareGl = detectSoftwareGl(gl);
    const effectiveLite = liteMode || isSoftwareGl;

    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, effectiveLite ? 1.25 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !effectiveLite;
    if (!effectiveLite) {
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    const width = Math.max(mount.clientWidth, 1);
    const height = Math.max(mount.clientHeight, 1);
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    mount.appendChild(renderer.domElement);

    // Scene, Fog, Camera
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALACE_COLORS.obsidian);
    scene.fog = new THREE.FogExp2(0x050712, 0.017);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.15, 95);
    camera.position.set(-12.2, 4.3, 14.5);

    // IBL Environment map for rich metallic gold & obsidian reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    roomEnv.dispose();

    // Lighting rig: cool navy hemisphere + warm gold key + electric blue rim
    const hemi = new THREE.HemisphereLight(0x283e72, 0x0a090f, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe0a3, 2.3);
    keyLight.position.set(10, 18, 12);
    keyLight.castShadow = !effectiveLite;
    if (!effectiveLite) {
      keyLight.shadow.mapSize.set(2048, 2048);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 52;
      const d = 19;
      keyLight.shadow.camera.left = -d;
      keyLight.shadow.camera.right = d;
      keyLight.shadow.camera.top = d;
      keyLight.shadow.camera.bottom = -d;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.04;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x5ce1ff, 1.05);
    rimLight.position.set(-14, 11, -16);
    scene.add(rimLight);

    // Procedural Textures + Palace + 20 Articulated Heroes
    const maxAniso = effectiveLite ? 2 : Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
    const textures = createPalaceTextures(maxAniso, effectiveLite);
    const palace = buildPalace(textures, effectiveLite);
    scene.add(palace.root);

    const heroes = buildHeroes(textures, effectiveLite);
    scene.add(heroes.group);

    // Simulation State Machine
    const sim = createCouncilSimulation(palace, heroes, (evt) => {
      if (evt === 'slam') playDecisionSlamSound(mutedRef.current);
      if (evt === 'aura-burst') playAuraBurstSound(mutedRef.current);
    });
    sim.setMode(modeRef.current);
    sim.setSelectedHero(selectedRef.current);
    simRef.current = sim;

    // Initial camera cue
    const startCue = sim.getCameraCue(modeRef.current);
    camera.position.copy(startCue.position);
    _camGoalPos.copy(startCue.position);
    _camGoalTarget.copy(startCue.target);
    cameraGoalActiveRef.current = true;

    // OrbitControls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.target.copy(startCue.target);
    controls.minDistance = 4.2;
    controls.maxDistance = 30.0;
    controls.minPolarAngle = 0.25;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.update();

    const onControlStart = () => {
      cameraGoalActiveRef.current = false;
      userOrbitedRef.current = true;
    };
    controls.addEventListener('start', onControlStart);

    // Raycasting setup (hitboxes only on layer 1)
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointerNdc = new THREE.Vector2(-10, -10);
    let hoveredHeroId: string | null = null;
    let pointerMoved = false;
    let pointerDownPos = { x: 0, y: 0 };
    let lastLabelSync = 0;
    let lastCaptionKey = '';
    let lastRaycastTime = 0;

    const updatePointer = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      pointerMoved = true;
    };

    const onPointerMove = (ev: PointerEvent) => {
      updatePointer(ev);
    };

    const onPointerDown = (ev: PointerEvent) => {
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
      updatePointer(ev);
    };

    const onPointerUp = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      if (dist > 6) return; // Drag/orbit gesture, not a click
      updatePointer(ev);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(heroes.hitboxes, false);
      if (hits.length > 0) {
        const hitId = String(hits[0].object.userData.heroId || '');
        if (hitId && HERO_BY_ID[hitId]) {
          const def = HERO_BY_ID[hitId];
          playMindSelectSound(mutedRef.current, def.tier !== 'KNIGHT');
          onSelectRef.current(hitId);
          return;
        }
      }
      onSelectRef.current(null);
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    // WebGL Context Loss/Restore handlers
    const onLost = (ev: Event) => {
      ev.preventDefault();
      setContextLost(true);
    };
    const onRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onLost);
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);

    // ResizeObserver for crisp container fitting
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.max(entry.contentRect.width, 1);
      const h = Math.max(entry.contentRect.height, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    ro.observe(mount);

    // Pacing & Render Loop (software-GL safe)
    let disposed = false;
    let rafId = 0;
    let lastTime = performance.now();
    const afterDraw = (fn: () => void) => {
      if (isSoftwareGl) {
        setTimeout(() => {
          if (!disposed) rafId = requestAnimationFrame(fn);
        }, 120);
      } else {
        rafId = requestAnimationFrame(fn);
      }
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      // Update simulation & real market atmosphere
      sim.setAtmosphere(atmoRef.current);
      const { shakeIntensity, caption, focusHeroIds } = sim.update(dt);

      const captionKey = `${caption.titleAr}|${caption.phaseAr}`;
      if (captionKey !== lastCaptionKey) {
        lastCaptionKey = captionKey;
        onCaptionRef.current(caption);
      }

      // Smooth hero follow camera
      const fid = followRef.current;
      if (fid && sim.getHeroWorldPosition(fid, _heroPos)) {
        if (!hasPrevFollowRef.current) {
          _prevFollowPos.copy(_heroPos);
          hasPrevFollowRef.current = true;
        } else {
          const dx = _heroPos.x - _prevFollowPos.x;
          const dz = _heroPos.z - _prevFollowPos.z;
          camera.position.x += dx;
          camera.position.z += dz;
          controls.target.x += dx;
          controls.target.z += dz;
          _prevFollowPos.copy(_heroPos);
        }
        controls.target.lerp(_heroPos.setY(_heroPos.y + 1.35), 1 - Math.exp(-5 * dt));
      } else if (cameraGoalActiveRef.current && !userOrbitedRef.current) {
        const k = 1 - Math.exp(-3.4 * dt);
        camera.position.lerp(_camGoalPos, k);
        controls.target.lerp(_camGoalTarget, k);
        if (camera.position.distanceTo(_camGoalPos) < 0.08 && controls.target.distanceTo(_camGoalTarget) < 0.08) {
          cameraGoalActiveRef.current = false;
        }
      }

      controls.update();

      // Subtle micro-shake on CEO ground-slam seal
      const saveX = camera.position.x;
      const saveY = camera.position.y;
      if (shakeIntensity > 0.005) {
        camera.position.x += (Math.random() - 0.5) * shakeIntensity;
        camera.position.y += (Math.random() - 0.5) * shakeIntensity * 0.75;
      }

      // Throttled pointer hover raycast
      if (pointerMoved && now - lastRaycastTime > 65) {
        pointerMoved = false;
        lastRaycastTime = now;
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(heroes.hitboxes, false);
        const hitId = hits.length > 0 ? String(hits[0].object.userData.heroId || '') : '';
        hoveredHeroId = hitId && HERO_BY_ID[hitId] ? hitId : null;
        renderer.domElement.style.cursor = hoveredHeroId ? 'pointer' : 'grab';
      }

      renderer.render(scene, camera);

      // Restore base camera position after rendering micro-shake so OrbitControls stays clean
      if (shakeIntensity > 0.005) {
        camera.position.x = saveX;
        camera.position.y = saveY;
      }

      // Project crisp HTML labels ONLY for hovered / selected / active spotlight heroes
      if (now - lastLabelSync > (isSoftwareGl ? 220 : 60)) {
        lastLabelSync = now;
        const cw = mount.clientWidth;
        const ch = mount.clientHeight;
        const idsToLabel = new Set<string>(focusHeroIds);
        if (hoveredHeroId) idsToLabel.add(hoveredHeroId);
        if (selectedRef.current) idsToLabel.add(selectedRef.current);

        const nextLabels: ProjectedLabel[] = [];
        idsToLabel.forEach((id) => {
          const rig = heroes.rigs.get(id);
          if (!rig) return;
          rig.headAnchor.getWorldPosition(_projPos);
          _projPos.project(camera);
          if (_projPos.z >= -1 && _projPos.z <= 1) {
            const sx = (_projPos.x * 0.5 + 0.5) * cw;
            const sy = (-_projPos.y * 0.5 + 0.5) * ch;
            if (sx > 24 && sx < cw - 24 && sy > 52 && sy < ch - 72) {
              nextLabels.push({
                id,
                personaAr: rig.def.personaAr,
                roleTitleAr: rig.def.roleTitleAr,
                x: sx,
                y: sy,
                auraHex: rig.def.auraHex,
                isSelected: selectedRef.current === id,
              });
            }
          }
        });
        setLabels(nextLabels);
      }

      afterDraw(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      simRef.current = null;
      heroes.dispose();
      palace.dispose();
      textures.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, [liteMode]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#05060A]">
      {/* Isolated WebGL canvas mount */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />

      {/* Minimal projected hero labels (no backdrop-filter, no cards, no baked canvas text) */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {labels.map((lbl) => (
          <div
            key={lbl.id}
            style={{
              transform: `translate3d(${lbl.x}px, ${lbl.y}px, 0) translate(-50%, -100%)`,
            }}
            className="absolute top-0 left-0 select-none text-center"
          >
            <div
              style={{
                borderBottomColor: lbl.isSelected ? '#F4D675' : lbl.auraHex,
                textShadow: '0 2px 10px rgba(0,0,0,0.95)',
              }}
              className={`border-b pb-0.5 text-[11px] font-bold whitespace-nowrap ${
                lbl.isSelected ? 'text-[#F4D675]' : 'text-[#F5F5F5]'
              }`}
            >
              {lbl.personaAr}
            </div>
            <div
              style={{ textShadow: '0 1px 6px rgba(0,0,0,0.95)' }}
              className="mt-0.5 text-[9px] font-medium whitespace-nowrap text-[#CFD8EC]/85"
            >
              {lbl.id}
            </div>
          </div>
        ))}
      </div>

      {/* Graceful WebGL fallback */}
      {contextLost && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#05060A]/95 p-6 text-center">
          <div className="max-w-sm space-y-2 border-t border-[#D4AF37]/40 pt-4">
            <h2 className="text-base font-bold text-[#F4D675]">تعذّر تشغيل المشهد ثلاثي الأبعاد</h2>
            <p className="text-xs leading-relaxed text-[#C9CDD6]">
              توقف سياق الرسومات (<span className="font-en">WebGL</span>) على هذا الجهاز. جرّب تفعيل «وضع خفيف» أو تحديث الصفحة.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
