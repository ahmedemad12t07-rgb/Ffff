import React, { useState } from 'react';
import { motion } from 'motion/react';
import { AlertOctagon, CheckCircle2, Scale, Stamp, XCircle } from 'lucide-react';
import { playMindSelectSound } from './councilAudio';
import { DEMO_DECISION_CASE, MIND_META, type VisualMode } from './councilTypes';

interface DecisionChamberProps {
  mode: VisualMode;
  muted: boolean;
  riskHalted: boolean;
  alertActive: boolean;
}

const STANCE_STYLE = {
  APPROVE: { color: '#56C4A7', label: 'مؤيد' },
  CAUTION: { color: '#F2A93B', label: 'متحفظ' },
  REJECT: { color: '#E34D59', label: 'معترض' },
};

export const DecisionChamber: React.FC<DecisionChamberProps> = ({
  mode,
  muted,
  riskHalted,
  alertActive,
}) => {
  const decisionCase = DEMO_DECISION_CASE;
  const [seal, setSeal] = useState<'APPROVED' | 'REJECTED'>(decisionCase.defaultCeoSeal.decision);
  const [reason, setReason] = useState(decisionCase.defaultCeoSeal.reason);
  const [stampKey, setStampKey] = useState(0);

  const handleApplySeal = (nextDecision: 'APPROVED' | 'REJECTED') => {
    setSeal(nextDecision);
    setStampKey((k) => k + 1);
    playMindSelectSound(muted, true);
    if (nextDecision === 'APPROVED' && !reason.trim()) {
      setReason('اعتماد تجريبي مشروط بتوافر بيانات خارج العينة بعد التكاليف.');
    } else if (nextDecision === 'REJECTED' && !reason.trim()) {
      setReason('رفض تجريبي التزاماً بضوابط المراجعة المستقلة وإدارة المخاطر.');
    }
  };

  return (
    <section
      aria-label="غرفة القرار"
      className={`rounded-3xl border bg-[#0C0F16]/95 p-5 shadow-[0_18px_55px_rgba(0,0,0,0.5)] sm:p-7 ${
        alertActive ? 'border-[#E34D59]/45' : 'border-[#D4AF37]/28'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#D4AF37]/18 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#D4AF37]">
            <span>غرفة القرار الملكية</span>
            <span className="text-[#545B6B]">·</span>
            <span className="text-[#F2A93B]">تجريبي — محاكاة قرار</span>
            <span className="text-[#545B6B]">·</span>
            <span className="font-en text-[#9298A5]">{decisionCase.id}</span>
          </div>
          <h2 className="mt-1.5 text-xl font-bold text-[#F5F5F5]">
            {decisionCase.title}
          </h2>
          <p className="mt-1 text-xs text-[#9298A5]">{decisionCase.contextLine}</p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div>
            <div className="text-[10px] text-[#9298A5]">الأصل</div>
            <div className="font-en font-bold text-[#F4D675]">{decisionCase.symbol}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#9298A5]">المخاطرة المقترحة</div>
            <div className="font-mono-num font-bold text-[#F5F5F5]">
              {decisionCase.proposedRiskPct.toFixed(1)}%
            </div>
          </div>
        </div>
      </div>

      {/* 4 Directors' Opinions Grid */}
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
        {decisionCase.opinions.map((op) => {
          const meta = MIND_META[op.directorId];
          const stance = STANCE_STYLE[op.stance];
          return (
            <article
              key={op.directorId}
              className="flex flex-col justify-between rounded-2xl border border-white/10 bg-[#11151F]/90 p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="font-en font-bold" style={{ color: meta?.accent ?? '#F4D675' }}>
                        {op.directorId}
                      </span>
                      <span className="text-[#545B6B]">·</span>
                      <span className="font-semibold" style={{ color: stance.color }}>
                        {op.stanceLabel}
                      </span>
                    </div>
                    <h3 className="mt-1 text-sm font-bold text-[#F5F5F5]">{op.departmentAr}</h3>
                  </div>
                  <div className="text-left">
                    <div className="text-[10px] text-[#9298A5]">قوة الدليل</div>
                    <div className="font-mono-num text-sm font-bold text-[#F5F5F5]">
                      {op.confidencePct}%
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[#D6D8DF]">{op.summary}</p>
              </div>
              <p className="mt-3 border-t border-white/5 pt-2.5 text-[11px] text-[#9298A5]">
                {op.evidenceNote}
              </p>
            </article>
          );
        })}
      </div>

      {/* Contrarian Mind (العقل المعارض) + CEO Seal */}
      <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-5">
        {/* Contrarian / Dissenting Mind */}
        <div className="rounded-2xl border border-[#E34D59]/35 bg-gradient-to-br from-[#1B1014]/95 to-[#101219]/95 p-5 lg:col-span-3">
          <div className="flex items-center gap-2.5 text-[#FF9BA3]">
            <AlertOctagon className="h-5 w-5 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-[#F5F5F5]">
                {decisionCase.contrarian.titleAr}
              </h3>
              <p className="text-[11px] text-[#FF9BA3]">
                {decisionCase.contrarian.verdictLabel} · دور مستقل لكشف نقاط الضعف
              </p>
            </div>
          </div>

          <ul className="mt-4 space-y-2.5 text-xs leading-relaxed text-[#E1D8DA]">
            {decisionCase.contrarian.flaws.map((flaw, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#E34D59]" />
                <span>{flaw}</span>
              </li>
            ))}
          </ul>

          <div className="mt-4 border-t border-[#E34D59]/20 pt-3 text-xs text-[#F4D675]">
            <Scale className="ml-1.5 inline h-3.5 w-3.5" />
            {decisionCase.contrarian.questionToCeo}
          </div>
        </div>

        {/* CEO Final Stamp (Approve / Reject with Reason) */}
        <div className="flex flex-col justify-between rounded-2xl border border-[#D4AF37]/40 bg-gradient-to-b from-[#17140D]/95 to-[#0E1119]/95 p-5 lg:col-span-2">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#F4D675]">
                <Stamp className="h-4 w-4" />
                <span>ختم العقل الرئيس</span>
              </div>
              <span className="text-[11px] text-[#9298A5]">تجريبي</span>
            </div>

            {/* Animated Octagonal Seal */}
            <motion.div
              key={stampKey}
              initial={mode === 'prestige' ? { scale: 1.25, opacity: 0.4, rotate: -6 } : { opacity: 1 }}
              animate={{ scale: 1, opacity: 1, rotate: 0 }}
              transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}
              className={`mt-4 flex items-center gap-3 rounded-xl border px-4 py-3 ${
                seal === 'APPROVED'
                  ? 'border-[#20B486]/50 bg-[#20B486]/12 text-[#8BE8C6]'
                  : 'border-[#E34D59]/55 bg-[#E34D59]/14 text-[#FFB4BA]'
              }`}
            >
              {seal === 'APPROVED' ? (
                <CheckCircle2 className="h-6 w-6 shrink-0" />
              ) : (
                <XCircle className="h-6 w-6 shrink-0" />
              )}
              <div>
                <div className="text-sm font-bold">
                  {seal === 'APPROVED' ? 'معتمد (محاكاة تجريبية)' : 'مرفوض / مؤجّل احترازياً'}
                </div>
                <div className="text-[11px] opacity-85">
                  لا يُرسل أي أمر للوسيط
                </div>
              </div>
            </motion.div>

            <label htmlFor="ceo-seal-reason" className="mt-4 block text-[11px] font-semibold text-[#C9CDD6]">
              سبب القرار
            </label>
            <textarea
              id="ceo-seal-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1.5 w-full resize-none rounded-lg border border-white/15 bg-[#08090D] p-2.5 text-xs leading-relaxed text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
            />
          </div>

          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={riskHalted}
              onClick={() => handleApplySeal('APPROVED')}
              className={`h-10 flex-1 rounded-lg border text-xs font-bold transition-colors disabled:opacity-40 ${
                seal === 'APPROVED'
                  ? 'border-[#20B486] bg-[#20B486]/25 text-[#8BE8C6]'
                  : 'border-white/15 bg-white/5 text-[#D6D8DF] hover:border-[#20B486]/60'
              }`}
            >
              ختم اعتماد
            </button>
            <button
              type="button"
              onClick={() => handleApplySeal('REJECTED')}
              className={`h-10 flex-1 rounded-lg border text-xs font-bold transition-colors ${
                seal === 'REJECTED'
                  ? 'border-[#E34D59] bg-[#E34D59]/25 text-[#FFB4BA]'
                  : 'border-white/15 bg-white/5 text-[#D6D8DF] hover:border-[#E34D59]/60'
              }`}
            >
              ختم رفض
            </button>
          </div>
          {riskHalted && (
            <p className="mt-2 text-[11px] text-[#FF9BA3]">
              زر الاعتماد معطّل لأن الإيقاف الطارئ نشط.
            </p>
          )}
        </div>
      </div>
    </section>
  );
};
