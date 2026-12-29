import React, { useEffect, useRef } from 'react';
import type { VisualMode } from './councilTypes';

interface CouncilHallCanvasProps {
  mode: VisualMode;
  volatilityPct: number;
  alertActive: boolean;
}

interface Particle {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  alpha: number;
  phase: number;
  isDust: boolean;
}

export const CouncilHallCanvas: React.FC<CouncilHallCanvasProps> = ({
  mode,
  volatilityPct,
  alertActive,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const calmMode = mode === 'focus' || prefersReduced;

    let rafId = 0;
    let width = 0;
    let height = 0;

    const particles: Particle[] = [];

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      width = parent.clientWidth;
      height = parent.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      particles.length = 0;
      const starCount = calmMode ? 42 : width < 640 ? 55 : 95;
      const dustCount = calmMode ? 0 : width < 640 ? 18 : 34;

      for (let i = 0; i < starCount; i++) {
        particles.push({
          x: Math.random() * width,
          y: Math.random() * height * 0.62,
          r: 0.6 + Math.random() * 1.4,
          vx: (0.04 + Math.random() * 0.08) * (Math.random() > 0.5 ? 1 : -1),
          vy: (Math.random() - 0.5) * 0.03,
          alpha: 0.25 + Math.random() * 0.6,
          phase: Math.random() * Math.PI * 2,
          isDust: false,
        });
      }

      for (let i = 0; i < dustCount; i++) {
        particles.push({
          x: Math.random() * width,
          y: Math.random() * height,
          r: 0.8 + Math.random() * 1.8,
          vx: (Math.random() - 0.5) * 0.14,
          vy: -0.09 - Math.random() * 0.22,
          alpha: 0.14 + Math.random() * 0.36,
          phase: Math.random() * Math.PI * 2,
          isDust: true,
        });
      }
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const speedFactor = Math.min(2.6, Math.max(0.6, 0.7 + volatilityPct * 0.55));
    let tick = 0;

    const draw = () => {
      tick += 0.016;
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!calmMode) {
          p.x += p.vx * speedFactor;
          p.y += p.vy * speedFactor;

          if (p.x < -10) p.x = width + 10;
          if (p.x > width + 10) p.x = -10;
          if (p.isDust && p.y < -10) {
            p.y = height + 10;
            p.x = Math.random() * width;
          } else if (!p.isDust && (p.y < 0 || p.y > height * 0.65)) {
            p.vy *= -1;
          }
        }

        const twinkle = calmMode ? 1 : 0.68 + 0.32 * Math.sin(tick * (p.isDust ? 1.8 : 1.1) + p.phase);
        const alpha = p.alpha * twinkle;

        if (p.isDust) {
          ctx.fillStyle = alertActive
            ? `rgba(227, 77, 89, ${alpha.toFixed(3)})`
            : `rgba(244, 214, 117, ${alpha.toFixed(3)})`;
        } else {
          ctx.fillStyle = alertActive
            ? `rgba(255, 198, 198, ${(alpha * 0.75).toFixed(3)})`
            : `rgba(250, 240, 205, ${(alpha * 0.78).toFixed(3)})`;
        }

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }

      if (!calmMode) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [mode, volatilityPct, alertActive]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
};
