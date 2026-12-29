import React, { useState } from 'react';
import { AlertTriangle, RotateCcw, ShieldOff, X } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { playAlertPulseSound } from './councilAudio';

interface EmergencyStopControlProps {
  halted: boolean;
  haltReason: string | null;
  muted: boolean;
  userRole: string;
  onStatusChanged: () => void;
}

export const EmergencyStopControl: React.FC<EmergencyStopControlProps> = ({
  halted,
  haltReason,
  muted,
  userRole,
  onStatusChanged,
}) => {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('إيقاف طارئ يدوي من مجلس العقول العشرين لحماية رأس المال');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const canReset = userRole === 'RISK OFFICER' || userRole === 'SUPER ADMIN';

  const handleTriggerStop = async () => {
    setBusy(true);
    setFeedback(null);
    playAlertPulseSound(muted);
    try {
      await apiRequest('/api/risk/kill-switch', {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() || 'إيقاف طارئ يدوي لحماية رأس المال' }),
      });
      setFeedback({ type: 'ok', text: 'تم تفعيل الإيقاف الطارئ وحظر إنشاء أي أوامر جديدة.' });
      setConfirmOpen(false);
      onStatusChanged();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذّر تفعيل الإيقاف الطارئ. تحقق من صلاحيات الحساب.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await apiRequest('/api/risk/reset-kill-switch', { method: 'POST' });
      setFeedback({ type: 'ok', text: 'تم رفع حالة الإيقاف الطارئ مع بقاء وضع التداول الحي معطّلاً.' });
      setConfirmOpen(false);
      onStatusChanged();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذّر إعادة التفعيل.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setFeedback(null);
          setConfirmOpen(true);
        }}
        className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border px-3.5 text-xs font-bold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E34D59] ${
          halted
            ? 'border-[#E34D59] bg-[#E34D59]/25 text-[#FFB4BA] hover:bg-[#E34D59]/35'
            : 'border-[#E34D59]/70 bg-[#E34D59]/15 text-[#FF9BA3] hover:bg-[#E34D59]/28'
        }`}
      >
        <ShieldOff className="h-4 w-4 shrink-0" />
        <span>{halted ? 'التداول متوقف (إدارة)' : 'إيقاف كل التداول'}</span>
      </button>

      {feedback && !confirmOpen && (
        <div
          role="status"
          className={`fixed bottom-20 left-4 z-50 max-w-sm rounded-xl border px-4 py-3 text-xs font-semibold shadow-2xl lg:bottom-6 ${
            feedback.type === 'ok'
              ? 'border-[#20B486]/50 bg-[#0B1414]/95 text-[#8BE8C6]'
              : 'border-[#E34D59]/60 bg-[#1B0B0E]/95 text-[#FFB4BA]'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="إغلاق الإشعار"
              className="text-current opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="kill-switch-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#E34D59]/50 bg-[#0F0E14] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/15 text-[#FF8C95]">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h2 id="kill-switch-title" className="text-base font-bold text-[#F5F5F5]">
                    {halted ? 'حالة الإيقاف الطارئ نشطة' : 'تأكيد إيقاف كل التداول'}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#9298A5]">
                    صلاحية حماية رأس المال · الخادم الفعلي
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                aria-label="إغلاق"
                className="rounded-lg p-1.5 text-[#9298A5] hover:bg-white/5 hover:text-[#F5F5F5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {halted ? (
              <div className="mt-5 space-y-4">
                <div className="rounded-xl border border-[#E34D59]/30 bg-[#E34D59]/10 p-3.5 text-xs leading-relaxed text-[#FFC4C9]">
                  النظام حالياً في وضع الإيقاف الطارئ (Kill Switch). السبب المسجّل:{' '}
                  <strong className="text-[#F5F5F5]">{haltReason || 'إيقاف يدوي'}</strong>
                </div>
                {!canReset && (
                  <p className="text-xs leading-relaxed text-[#9298A5]">
                    إعادة التفعيل تتطلب صلاحية مدير المخاطر (<span className="font-en">RISK OFFICER</span>) أو المسؤول الأعلى (<span className="font-en">SUPER ADMIN</span>).
                  </p>
                )}
                {feedback && (
                  <p className={`text-xs font-semibold ${feedback.type === 'ok' ? 'text-[#8BE8C6]' : 'text-[#FF9BA3]'}`}>
                    {feedback.text}
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    className="h-10 rounded-lg border border-[#292E38] px-4 text-xs font-semibold text-[#D6D8DF] hover:bg-white/5"
                  >
                    إبقاء الإيقاف
                  </button>
                  {canReset && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleReset}
                      className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#D4AF37]/60 bg-[#D4AF37]/15 px-4 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/25 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>{busy ? 'جارٍ التنفيذ...' : 'رفع الحظر الطارئ'}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <p className="text-xs leading-relaxed text-[#C9CDD6]">
                  سيتم استدعاء مفتاح الطوارئ الحقيقي (<span className="font-en text-[#F4D675]">POST /api/risk/kill-switch</span>) وحظر إنشاء أي أوامر جديدة على مستوى المؤسسة فوراً مع تسجيل الحدث في سجل المخاطر.
                </p>
                <div>
                  <label htmlFor="kill-reason-input" className="mb-1.5 block text-xs font-semibold text-[#D6D8DF]">
                    سبب الإيقاف الطارئ
                  </label>
                  <input
                    id="kill-reason-input"
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 text-xs text-[#F5F5F5] focus:border-[#E34D59] focus:outline-none"
                  />
                </div>
                {feedback && (
                  <p className={`text-xs font-semibold ${feedback.type === 'ok' ? 'text-[#8BE8C6]' : 'text-[#FF9BA3]'}`}>
                    {feedback.text}
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    className="h-10 rounded-lg border border-[#292E38] px-4 text-xs font-semibold text-[#D6D8DF] hover:bg-white/5"
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleTriggerStop}
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#E34D59] px-5 text-xs font-bold text-white hover:bg-[#cf3e4a] disabled:opacity-50"
                  >
                    <ShieldOff className="h-4 w-4" />
                    <span>{busy ? 'جارٍ الإيقاف...' : 'تأكيد الإيقاف الآن'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
