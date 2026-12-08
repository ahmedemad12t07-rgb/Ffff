import React from 'react';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showText?: boolean;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 'md', showText = true }) => {
  const dim = size === 'sm' ? 32 : size === 'lg' ? 68 : 40;

  return (
    <div className="inline-flex items-center gap-3 shrink-0" dir="ltr">
      <svg
        width={dim}
        height={dim}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="SUPREME GOLD AI Institutional Emblem"
        className="shrink-0"
      >
        <defs>
          <linearGradient id="goldRoyal" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F4D675" />
            <stop offset="50%" stopColor="#D4AF37" />
            <stop offset="100%" stopColor="#8F6F15" />
          </linearGradient>
        </defs>
        {/* Outer octagonal institutional frame */}
        <polygon
          points="32,3 53,11 61,32 53,53 32,61 11,53 3,32 11,11"
          stroke="url(#goldRoyal)"
          strokeWidth="1.75"
          fill="#11141B"
        />
        {/* Geometric Royal Crown */}
        <path
          d="M17 25L22 15L32 21L42 15L47 25H17Z"
          stroke="url(#goldRoyal)"
          strokeWidth="1.8"
          fill="rgba(212, 175, 55, 0.14)"
          strokeLinejoin="round"
        />
        <circle cx="32" cy="12" r="2" fill="#F4D675" />
        {/* Golden Trading Candlestick */}
        <line x1="32" y1="28" x2="32" y2="53" stroke="#F4D675" strokeWidth="2" strokeLinecap="round" />
        <rect x="27" y="33" width="10" height="14" rx="1.5" fill="url(#goldRoyal)" stroke="#F4D675" strokeWidth="1" />
      </svg>
      {showText && (
        <div className="flex flex-col leading-none text-left">
          <span className="font-en text-sm font-bold tracking-[0.14em] text-[#F4D675] whitespace-nowrap">
            SUPREME GOLD AI
          </span>
          {size === 'lg' && (
            <span className="font-en mt-1 text-[10px] font-medium tracking-[0.22em] text-[#9298A5] whitespace-nowrap">
              INSTITUTIONAL INTELLIGENCE
            </span>
          )}
        </div>
      )}
    </div>
  );
};
