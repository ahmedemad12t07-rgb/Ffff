import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronLeft, Volume2, VolumeX } from 'lucide-react';
import royalGoldGateImg from '../../assets/images/royal_gold_gate_1798534947830.jpg';
import goldBullionImg from '../../assets/images/gold_bullion_emblem_1798534948403.jpg';
import { BrandLogo } from '../BrandLogo';
import { playGateOpeningSound } from './councilAudio';
import type { VisualMode } from './councilTypes';

interface CouncilEntryGateProps {
  ownerName: string;
  mode: VisualMode;
  muted: boolean;
  onToggleMute: () => void;
  onComplete: () => void;
  summary: {
    activeMindsCount: number;
    totalMinds: number;
    goldPriceLabel: string;
    goldIsDemo: boolean;
    riskHalted: boolean;
    openSessionNames: string;
  };
}

export const CouncilEntryGate: React.FC<CouncilEntryGateProps> = ({
  ownerName,
  mode,
  muted,
  onToggleMute,
  onComplete,
  summary,
}) => {
  // Phase timeline within ~4 seconds:
  // 0ms: gate closed with center golden light seam
  // 280ms: doors swing open + light rushes out + sound plays
  // 1200ms: gold bullion rises and gleams
  // 2150ms: bullion morphs into institutional emblem + welcome summary
  // 4200ms: auto-fade into the Council Hall
  const [stage, setStage] = useState<'sealed' | 'opening' | 'bullion' | 'welcome'>('sealed');

  useEffect(() => {
    const isCalm = mode === 'focus';
    if (isCalm) {
      setStage('welcome');
      const t = window.setTimeout(onComplete, 2000);
      return () => window.clearTimeout(t);
    }

    const t1 = window.setTimeout(() => {
      setStage('opening');
      playGateOpeningSound(muted);
    }, 220);
    const t2 = window.setTimeout(() => setStage('bullion'), 1050);
    const t3 = window.setTimeout(() => setStage('welcome'), 2100);
    const t4 = window.setTimeout(onComplete, 4400);

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.clearTimeout(t4);
    };
  }, [mode, muted, onComplete]);

  const doorsOpen = stage !== 'sealed';
  const showBullion = stage === 'bullion';
  const showWelcome = stage === 'welcome';

  return (
    <motion.div
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.55, ease: 'easeOut' } }}
      className="fixed inset-0 z-50 overflow-hidden bg-[#05060A]"
      role="dialog"
      aria-modal="true"
      aria-label="مشهد دخول مجلس العقول العشرين"
    >
      {/* Ambient Royal Background Glow */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(212,175,55,0.28)_0%,rgba(12,16,28,0.85)_46%,#05060A_100%)]" />

      {/* Rushing Golden Light Beam behind the doors */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0.2, scaleX: 0.08 }}
        animate={{
          opacity: doorsOpen ? (showWelcome ? 0.28 : 0.95) : 0.22,
          scaleX: doorsOpen ? (showWelcome ? 1.15 : 0.95) : 0.05,
        }}
        transition={{ duration: 1.35, ease: [0.22, 1, 0.36, 1] }}
        className="pointer-events-none absolute inset-y-0 left-1/2 w-[90vw] -translate-x-1/2 bg-[radial-gradient(ellipse_at_center,rgba(244,214,117,0.68)_0%,rgba(212,175,55,0.24)_38%,transparent_72%)]"
      />

      {/* Double Golden Palace Doors (split symmetrically around center seam) */}
      <div className="pointer-events-none absolute inset-0" style={{ perspective: '1600px' }}>
        {/* Left Gate Half */}
        <motion.div
          initial={{ x: '0%', rotateY: 0 }}
          animate={
            doorsOpen
              ? { x: '-96%', rotateY: 24, opacity: showWelcome ? 0.15 : 1 }
              : { x: '0%', rotateY: 0, opacity: 1 }
          }
          transition={{ duration: 1.35, ease: [0.22, 1, 0.36, 1] }}
          style={{ transformOrigin: 'left center', clipPath: 'inset(0 50% 0 0)' }}
          className="absolute inset-0 h-full w-full"
        >
          <img
            src={royalGoldGateImg}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover object-center brightness-[0.88] contrast-[1.06]"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#05060A]/60 via-transparent to-[#F4D675]/10" />
        </motion.div>

        {/* Right Gate Half */}
        <motion.div
          initial={{ x: '0%', rotateY: 0 }}
          animate={
            doorsOpen
              ? { x: '96%', rotateY: -24, opacity: showWelcome ? 0.15 : 1 }
              : { x: '0%', rotateY: 0, opacity: 1 }
          }
          transition={{ duration: 1.35, ease: [0.22, 1, 0.36, 1] }}
          style={{ transformOrigin: 'right center', clipPath: 'inset(0 0 0 50%)' }}
          className="absolute inset-0 h-full w-full"
        >
          <img
            src={royalGoldGateImg}
            alt=""
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover object-center brightness-[0.88] contrast-[1.06]"
          />
          <div className="absolute inset-0 bg-gradient-to-l from-[#05060A]/60 via-transparent to-[#F4D675]/10" />
        </motion.div>
      </div>

      {/* Subtle Vertical Center Golden Seam when closed */}
      {!doorsOpen && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 bg-gradient-to-b from-transparent via-[#F4D675] to-transparent shadow-[0_0_28px_8px_rgba(244,214,117,0.65)]"
        />
      )}

      {/* Center Stage: Bullion → Emblem → Owner Welcome */}
      <div className="relative z-10 flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <AnimatePresence mode="wait">
          {showBullion && (
            <motion.div
              key="bullion-stage"
              initial={{ opacity: 0, scale: 0.72, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 1.18, filter: 'blur(6px)' }}
              transition={{ duration: 0.85, ease: [0.22, 1, 0.36, 1] }}
              className="flex flex-col items-center"
            >
              <div className="relative h-44 w-44 overflow-hidden rounded-full border border-[#F4D675]/45 shadow-[0_0_80px_rgba(212,175,55,0.45)] sm:h-56 sm:w-56">
                <img
                  src={goldBullionImg}
                  alt="سبيكة الذهب المؤسسية"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_35%_30%,rgba(244,214,117,0.22),transparent_55%)]" />
              </div>
              <p className="mt-6 text-sm font-semibold tracking-wide text-[#F4D675]">
                تشكيل شعار المؤسسة...
              </p>
            </motion.div>
          )}

          {showWelcome && (
            <motion.div
              key="welcome-stage"
              initial={{ opacity: 0, scale: 0.9, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
              className="flex max-w-xl flex-col items-center rounded-3xl border border-[#D4AF37]/35 bg-[#0A0C12]/78 px-8 py-9 shadow-[0_24px_80px_rgba(0,0,0,0.65)] backdrop-blur-md"
            >
              <div className="mb-5 flex justify-center">
                <BrandLogo size="lg" showText={false} />
              </div>
              <p className="text-xs font-semibold tracking-wide text-[#D4AF37]">
                مجلس العقول العشرين
              </p>
              <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5] sm:text-3xl">
                مرحباً بعودتك، {ownerName}
              </h1>
              <p className="mt-2 max-w-md text-xs leading-relaxed text-[#C4C9D4] sm:text-sm">
                القاعة الملكية جاهزة لعرض هرم القيادة ونبض سوق الذهب وغرفة القرار.
              </p>

              {/* Daily Summary Strip (Unboxed clean tabular metrics) */}
              <div className="mt-6 grid w-full grid-cols-2 gap-x-6 gap-y-4 border-t border-[#D4AF37]/20 pt-5 text-right sm:grid-cols-3">
                <div>
                  <div className="text-[11px] text-[#9298A5]">العقول الحاضرة</div>
                  <div className="mt-1 font-mono-num text-base font-bold text-[#F4D675]">
                    {summary.activeMindsCount} / {summary.totalMinds}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#9298A5]">
                    سعر الذهب {summary.goldIsDemo ? '· تجريبي' : ''}
                  </div>
                  <div className="mt-1 font-mono-num text-base font-bold text-[#F5F5F5]">
                    {summary.goldPriceLabel}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <div className="text-[11px] text-[#9298A5]">حالة الحماية</div>
                  <div
                    className={`mt-1 text-sm font-bold ${
                      summary.riskHalted ? 'text-[#FF8C95]' : 'text-[#56C4A7]'
                    }`}
                  >
                    {summary.riskHalted ? 'إيقاف طارئ نشط' : 'مقفل وآمن'}
                  </div>
                </div>
              </div>

              <p className="mt-4 text-[11px] text-[#9298A5]">
                الجلسات المفتوحة الآن: {summary.openSessionNames}
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Top Controls: Mute + Instant Skip */}
      <div className="absolute top-5 right-5 left-5 z-20 flex items-center justify-between">
        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? 'تشغيل الصوت' : 'كتم الصوت'}
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#D4AF37]/30 bg-[#0A0C12]/75 px-3 text-xs font-semibold text-[#E6E0CE] backdrop-blur-sm transition-colors hover:border-[#F4D675] hover:text-[#F4D675]"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          <span className="hidden sm:inline">{muted ? 'الصوت مكتوم' : 'صوت هادئ'}</span>
        </button>

        <button
          type="button"
          onClick={onComplete}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#F4D675]/45 bg-[#0A0C12]/80 px-4 text-xs font-bold text-[#F4D675] backdrop-blur-sm transition-colors hover:bg-[#D4AF37] hover:text-[#08090D]"
        >
          <span>{showWelcome ? 'دخول المجلس' : 'تخطي المشهد'}</span>
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Subtle Progress Bar */}
      <div className="pointer-events-none absolute right-0 bottom-0 left-0 z-20 h-[2px] bg-white/5">
        <motion.div
          initial={{ width: '0%' }}
          animate={{ width: '100%' }}
          transition={{ duration: mode === 'focus' ? 2.0 : 4.4, ease: 'linear' }}
          className="h-full bg-gradient-to-l from-[#F4D675] via-[#D4AF37] to-transparent"
        />
      </div>
    </motion.div>
  );
};
