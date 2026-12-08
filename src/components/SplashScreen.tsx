import React, { useEffect } from 'react';
import { motion } from 'motion/react';
import { BrandLogo } from './BrandLogo';

interface SplashScreenProps {
  onComplete: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({ onComplete }) => {
  useEffect(() => {
    const timer = window.setTimeout(onComplete, 1600);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#08090D] px-6 text-center">
      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.75, ease: [0.16, 1, 0.3, 1] }}
        className="flex flex-col items-center"
      >
        <BrandLogo size="lg" showText={false} />
        <h1 className="font-en mt-6 text-2xl font-bold tracking-[0.22em] text-[#F4D675] sm:text-3xl">
          SUPREME GOLD AI
        </h1>
        <p className="font-en mt-1.5 text-xs font-semibold tracking-[0.3em] text-[#9298A5]">
          INSTITUTIONAL INTELLIGENCE
        </p>
        <div className="my-6 h-px w-44 bg-gradient-to-r from-transparent via-[#D4AF37]/60 to-transparent" />
        <p className="font-en text-sm tracking-[0.18em] text-[#F5F5F5]/90">
          Precision. Intelligence. Discipline.
        </p>
        <button
          type="button"
          onClick={onComplete}
          className="mt-8 text-xs text-[#9298A5] underline-offset-4 hover:text-[#F4D675] hover:underline"
        >
          دخول بوابة المؤسسة
        </button>
      </motion.div>
    </div>
  );
};
