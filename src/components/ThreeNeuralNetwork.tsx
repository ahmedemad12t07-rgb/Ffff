import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AgentRecord } from '../types';

interface ThreeNeuralNetworkProps {
  agents: AgentRecord[];
  selectedAgentId: string | null;
  onSelectAgent: (agent: AgentRecord) => void;
  onSwitchTo2D: () => void;
}

const STATUS_COLOR_MAP: Record<string, number> = {
  ACTIVE: 0x20b486,
  BUSY: 0xf4d675,
  IDLE: 0xd4af37,
  WAITING: 0xf2a93b,
  ERROR: 0xe34d59,
  OFFLINE: 0x4b5563,
  NOT_CONNECTED: 0x525866,
  NOT_IMPLEMENTED: 0x374151,
};

export const ThreeNeuralNetwork: React.FC<ThreeNeuralNetworkProps> = ({
  agents,
  selectedAgentId,
  onSelectAgent,
  onSwitchTo2D,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const onSelectRef = useRef(onSelectAgent);
  onSelectRef.current = onSelectAgent;

  const [autoRotate, setAutoRotate] = useState(true);
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;

  const [hoveredName, setHoveredName] = useState<string | null>(null);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || agents.length === 0) return;

    const testCanvas = document.createElement('canvas');
    const glProbe = testCanvas.getContext('webgl2');
    if (!glProbe) {
      onSwitchTo2D();
      return;
    }
    const ext = glProbe.getExtension('WEBGL_debug_renderer_info');
    const gpuStr = String(glProbe.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : glProbe.RENDERER));
    glProbe.getExtension('WEBGL_lose_context')?.loseContext();
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuStr);

    let disposed = false;
    let frameId = 0;

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 360);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x08090d);
    scene.fog = new THREE.FogExp2(0x08090d, 0.035);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    camera.position.set(0, 6.2, 11.5);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 5;
    controls.maxDistance = 22;
    controls.maxPolarAngle = Math.PI * 0.48;

    // 3-Point Warm/Cool Studio Rig
    const keyLight = new THREE.DirectionalLight(0xffe7a3, 1.8);
    keyLight.position.set(8, 12, 6);
    scene.add(keyLight);

    const hemi = new THREE.HemisphereLight(0xd4af37, 0x11141b, 0.75);
    scene.add(hemi);

    // Subtle concentric calibration rings on ground plane
    const ringMat = new THREE.LineBasicMaterial({ color: 0x292e38, transparent: true, opacity: 0.7 });
    [2.8, 5.4].forEach((radius, idx) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * radius, idx === 0 ? 1.0 : -0.8, Math.sin(a) * radius));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      scene.add(new THREE.Line(geo, ringMat));
    });

    // Compute hierarchical coordinates for the 20 units
    const safeAgents = Array.isArray(agents) ? agents : [];
    const nodePositions = new Map<string, THREE.Vector3>();
    const ceo = safeAgents.find((a) => a.id === 'CEO-001');
    if (ceo) nodePositions.set(ceo.id, new THREE.Vector3(0, 2.5, 0));

    const managers = safeAgents.filter((a) => a.tier === 'DIRECTOR');
    managers.forEach((m, idx) => {
      const angle = (idx / Math.max(managers.length, 1)) * Math.PI * 2 - Math.PI / 4;
      nodePositions.set(m.id, new THREE.Vector3(Math.cos(angle) * 2.8, 1.0, Math.sin(angle) * 2.8));
    });

    const specialists = safeAgents.filter((a) => a.tier === 'SPECIALIST');
    managers.forEach((m, mIdx) => {
      const children = specialists.filter((s) => s.supervisor_id === m.id);
      const baseAngle = (mIdx / Math.max(managers.length, 1)) * Math.PI * 2 - Math.PI / 4;
      children.forEach((child, cIdx) => {
        const spread = (cIdx - (children.length - 1) / 2) * 0.34;
        const a = baseAngle + spread;
        nodePositions.set(child.id, new THREE.Vector3(Math.cos(a) * 5.4, -0.8, Math.sin(a) * 5.4));
      });
    });

    // Build Composite 3D Agent Nodes + Connection Lines
    const clickableMeshes: THREE.Mesh[] = [];
    const pulsePackets: Array<{ mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; phase: number; active: boolean }> = [];

    const lineGoldMat = new THREE.LineBasicMaterial({ color: 0xd4af37, transparent: true, opacity: 0.42 });
    const lineMutedMat = new THREE.LineBasicMaterial({ color: 0x292e38, transparent: true, opacity: 0.65 });

    for (const agent of agents) {
      const pos = nodePositions.get(agent.id);
      if (!pos) continue;

      const nodeGroup = new THREE.Group();
      nodeGroup.position.copy(pos);

      const statusHex = STATUS_COLOR_MAP[agent.status] ?? 0x525866;
      const isSelected = agent.id === selectedAgentId;
      const scale = agent.tier === 'EXECUTIVE' ? 1.35 : agent.tier === 'DIRECTOR' ? 1.05 : 0.78;

      const coreMat = new THREE.MeshPhysicalMaterial({
        color: agent.tier === 'EXECUTIVE' ? 0xf4d675 : statusHex,
        metalness: 0.88,
        roughness: 0.22,
        clearcoat: 0.6,
        emissive: isSelected ? 0xd4af37 : 0x000000,
        emissiveIntensity: isSelected ? 0.5 : 0,
      });

      const coreGeo =
        agent.tier === 'EXECUTIVE'
          ? new THREE.OctahedronGeometry(0.45 * scale, 0)
          : agent.tier === 'DIRECTOR'
            ? new THREE.DodecahedronGeometry(0.34 * scale, 0)
            : new THREE.CylinderGeometry(0.24 * scale, 0.28 * scale, 0.36 * scale, 8);

      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.userData = { agent };
      clickableMeshes.push(coreMesh);

      const collarMat = new THREE.MeshStandardMaterial({
        color: 0x151922,
        metalness: 0.7,
        roughness: 0.35,
      });
      const collar = new THREE.Mesh(new THREE.TorusGeometry(0.46 * scale, 0.035, 10, 28), collarMat);
      collar.rotation.x = Math.PI / 2;

      const indicatorMat = new THREE.MeshStandardMaterial({
        color: statusHex,
        emissive: statusHex,
        emissiveIntensity: agent.status === 'ACTIVE' ? 0.8 : 0.25,
      });
      const statusRing = new THREE.Mesh(new THREE.TorusGeometry(0.56 * scale, 0.02, 8, 28), indicatorMat);
      statusRing.rotation.x = Math.PI / 2;

      nodeGroup.add(coreMesh, collar, statusRing);
      scene.add(nodeGroup);

      // Connect to supervisor
      if (agent.supervisor_id) {
        const supPos = nodePositions.get(agent.supervisor_id);
        if (supPos) {
          const isFlowActive = agent.status === 'ACTIVE' || agent.status === 'BUSY';
          const lineGeo = new THREE.BufferGeometry().setFromPoints([supPos, pos]);
          scene.add(new THREE.Line(lineGeo, isFlowActive ? lineGoldMat : lineMutedMat));

          if (isFlowActive) {
            const packet = new THREE.Mesh(
              new THREE.SphereGeometry(0.06, 8, 8),
              new THREE.MeshBasicMaterial({ color: 0xf4d675 })
            );
            scene.add(packet);
            pulsePackets.push({ mesh: packet, from: supPos, to: pos, phase: Math.random(), active: true });
          }
        }
      }
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let lastMove = 0;

    const updatePointer = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMove < 50) return;
      lastMove = now;
      updatePointer(e.clientX, e.clientY);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length > 0) {
        const ag = hits[0].object.userData.agent as AgentRecord;
        renderer.domElement.style.cursor = 'pointer';
        setHoveredName(`${ag.id} · ${ag.name_ar} (${ag.status})`);
      } else {
        renderer.domElement.style.cursor = 'grab';
        setHoveredName(null);
      }
    };

    const onClick = (e: MouseEvent) => {
      updatePointer(e.clientX, e.clientY);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length > 0) {
        const ag = hits[0].object.userData.agent as AgentRecord;
        onSelectRef.current(ag);
      }
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('click', onClick);

    const onResize = () => {
      if (!container || disposed) return;
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 360);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', onResize);

    const clock = new THREE.Clock();
    const tmpVec = new THREE.Vector3();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const dt = Math.min(clock.getDelta(), 0.05);
      controls.autoRotate = !isSoftwareGl && autoRotateRef.current;
      controls.autoRotateSpeed = 0.65;
      controls.update();

      for (const pkt of pulsePackets) {
        pkt.phase = (pkt.phase + dt * 0.45) % 1;
        tmpVec.lerpVectors(pkt.from, pkt.to, pkt.phase);
        pkt.mesh.position.copy(tmpVec);
      }

      renderer.render(scene, camera);
      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('click', onClick);
      controls.dispose();

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh || (obj as THREE.Line).isLine) {
          const m = obj as THREE.Mesh;
          m.geometry?.dispose();
          if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
          else m.material?.dispose();
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [agents, selectedAgentId, onSwitchTo2D]);

  return (
    <div className="relative h-[420px] w-full overflow-hidden rounded-xl border border-[#D4AF37]/25 bg-[#08090D]">
      <div ref={mountRef} className="h-full w-full" />

      {/* Minimal Top Spec Readout */}
      <div className="pointer-events-none absolute top-3 right-3 rounded-lg border border-[#292E38] bg-[#11141B]/90 px-3 py-1.5 text-xs text-[#F5F5F5]">
        {hoveredName || 'انقر على أي عقل في الشبكة العصبية لفتح ملفه الكامل'}
      </div>

      {/* Collapsible Bottom Control Dock (no backdrop-blur over WebGL) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => setControlsCollapsed((v) => !v)}
          className="rounded-md border border-[#292E38] bg-[#151922] px-3 py-1 text-[11px] text-[#9298A5] hover:text-[#F4D675]"
        >
          {controlsCollapsed ? 'إظهار أدوات التحكم ▴' : 'إخفاء الأدوات ▾'}
        </button>
        {!controlsCollapsed && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs">
            <button
              type="button"
              onClick={() => setAutoRotate((r) => !r)}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                autoRotate ? 'bg-[#D4AF37]/20 text-[#F4D675]' : 'bg-[#151922] text-[#9298A5]'
              }`}
            >
              {autoRotate ? 'إيقاف الدوران' : 'تدوير الشبكة'}
            </button>
            <button
              type="button"
              onClick={onSwitchTo2D}
              className="rounded bg-[#151922] px-2.5 py-1 text-[#9298A5] hover:text-[#F5F5F5]"
            >
              عرض الشجرة التنظيمية 2D
            </button>
            <span className="text-[11px] text-[#9298A5]">
              أخضر: ACTIVE · ذهبي: IDLE · برتقالي: WAITING · رمادي: NOT_CONNECTED
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
