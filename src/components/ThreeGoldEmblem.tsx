import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { BrandLogo } from './BrandLogo';

interface ThreeGoldEmblemProps {
  heightClass?: string;
  interactive?: boolean;
}

export const ThreeGoldEmblem: React.FC<ThreeGoldEmblemProps> = ({
  heightClass = 'h-48',
  interactive = true,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);

  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setFallbackMode(true);
      return;
    }

    const container = mountRef.current;
    if (!container) return;

    const testCanvas = document.createElement('canvas');
    const glProbe = testCanvas.getContext('webgl2');
    if (!glProbe) {
      setFallbackMode(true);
      return;
    }
    const ext = glProbe.getExtension('WEBGL_debug_renderer_info');
    const gpuStr = String(glProbe.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : glProbe.RENDERER));
    glProbe.getExtension('WEBGL_lose_context')?.loseContext();
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuStr);

    let frameId = 0;
    let disposed = false;

    const width = Math.max(container.clientWidth, 240);
    const height = Math.max(container.clientHeight, 180);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x08090d);
    scene.fog = new THREE.FogExp2(0x08090d, 0.08);

    const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 50);
    camera.position.set(0, 0.6, 5.2);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    container.appendChild(renderer.domElement);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setFallbackMode(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    // 3-Point Warm/Cool Studio Lighting
    const keyLight = new THREE.DirectionalLight(0xffe7a3, 2.2);
    keyLight.position.set(4, 6, 5);
    scene.add(keyLight);

    const hemiLight = new THREE.HemisphereLight(0xd4af37, 0x11141b, 0.8);
    scene.add(hemiLight);

    const rimLight = new THREE.DirectionalLight(0xf4d675, 1.4);
    rimLight.position.set(-4, 2, -4);
    scene.add(rimLight);

    // Composite 3-12 part Royal Gold Emblem Group
    const emblemGroup = new THREE.Group();
    scene.add(emblemGroup);

    const brushedGold = new THREE.MeshPhysicalMaterial({
      color: 0xd4af37,
      metalness: 0.94,
      roughness: 0.18,
      clearcoat: 0.65,
      clearcoatRoughness: 0.2,
    });

    const brightGold = new THREE.MeshPhysicalMaterial({
      color: 0xf4d675,
      metalness: 0.96,
      roughness: 0.12,
      clearcoat: 0.9,
    });

    const obsidianSteel = new THREE.MeshPhysicalMaterial({
      color: 0x151922,
      metalness: 0.75,
      roughness: 0.35,
    });

    // 1. Outer orbital precision rings
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(1.58, 0.045, 20, 64), brushedGold);
    const innerRing = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.025, 16, 64), obsidianSteel);
    emblemGroup.add(outerRing, innerRing);

    // 2. Crown base collar
    const crownBase = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.54, 0.14, 24), brushedGold);
    crownBase.position.y = 0.35;
    emblemGroup.add(crownBase);

    // 3. 5 Royal Crown Spires
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * Math.PI * 2;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.36, 6), brightGold);
      spire.position.set(Math.cos(angle) * 0.45, 0.6, Math.sin(angle) * 0.45);
      emblemGroup.add(spire);
    }

    // 4. Central Golden Candlestick (body + upper & lower wicks)
    const candleBody = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.86, 0.28), brightGold);
    candleBody.position.y = -0.35;
    const upperWick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.4, 12), brushedGold);
    upperWick.position.y = 0.16;
    const lowerWick = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.4, 12), brushedGold);
    lowerWick.position.y = -0.88;
    emblemGroup.add(candleBody, upperWick, lowerWick);

    // 5. Apex Crown Jewel
    const apex = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), brightGold);
    apex.position.y = 0.92;
    emblemGroup.add(apex);

    let pointerX = 0;
    const onPointerMove = (e: PointerEvent) => {
      if (!interactive) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    };
    if (interactive) {
      renderer.domElement.addEventListener('pointermove', onPointerMove);
    }

    const handleResize = () => {
      if (!container || disposed) return;
      const w = Math.max(container.clientWidth, 240);
      const h = Math.max(container.clientHeight, 180);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    const clock = new THREE.Clock();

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
      const elapsed = clock.getElapsedTime();

      const targetRotY = elapsed * 0.45 + pointerX * 0.4;
      emblemGroup.rotation.y = THREE.MathUtils.damp(emblemGroup.rotation.y, targetRotY, 4, dt);
      outerRing.rotation.x = Math.sin(elapsed * 0.6) * 0.18;
      innerRing.rotation.z = -elapsed * 0.3;

      renderer.render(scene, camera);
      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      if (interactive) renderer.domElement.removeEventListener('pointermove', onPointerMove);

      scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
          else m.material.dispose();
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [interactive]);

  if (fallbackMode) {
    return (
      <div className={`${heightClass} flex flex-col items-center justify-center rounded-xl border border-[#D4AF37]/25 bg-[#08090D]`}>
        <BrandLogo size="lg" />
      </div>
    );
  }

  return (
    <div className={`relative w-full ${heightClass} overflow-hidden rounded-xl border border-[#D4AF37]/20 bg-[#08090D]`}>
      <div ref={mountRef} className="h-full w-full" />
      <button
        type="button"
        onClick={() => setFallbackMode(true)}
        className="absolute bottom-2 left-2 rounded border border-[#292E38] bg-[#11141B]/90 px-2 py-1 text-[11px] text-[#9298A5] hover:text-[#F4D675]"
      >
        وضع العرض الخفيف 2D
      </button>
    </div>
  );
};
