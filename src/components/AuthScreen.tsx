import React, { useEffect, useState } from 'react';
import { Crown, KeyRound, Lock, Mail, ShieldAlert, ShieldCheck, UserPlus } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/api';
import { signInWithFirebaseGooglePopup } from '../firebase';
import type { AuthSessionResponse } from '../types';
import { BrandLogo } from './BrandLogo';
import { ThreeGoldEmblem } from './ThreeGoldEmblem';

const OWNER_EMAIL = 'ahmedemad12t07@gmail.com';

interface AuthScreenProps {
  onAuthenticated: (payload: AuthSessionResponse) => void;
  sessionExpiredNotice?: string | null;
  isReauthOverlay?: boolean;
  defaultEmail?: string;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  onAuthenticated,
  sessionExpiredNotice = null,
  isReauthOverlay = false,
  defaultEmail = '',
}) => {
  const [loadingStatus, setLoadingStatus] = useState(!isReauthOverlay);
  const [initialized, setInitialized] = useState(true);
  const [allowRegistration, setAllowRegistration] = useState(false);
  const [mode, setMode] = useState<'login' | 'register' | 'recover'>('login');

  const [email, setEmail] = useState(defaultEmail || OWNER_EMAIL);
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (isReauthOverlay) {
      setLoadingStatus(false);
      return;
    }
    apiRequest<{ initialized: boolean; allowRegistration: boolean }>('/api/auth/status')
      .then((res) => {
        setInitialized(res.initialized);
        setAllowRegistration(res.allowRegistration);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'تعذر الاتصال بالخادم'))
      .finally(() => setLoadingStatus(false));
  }, [isReauthOverlay]);

  const cleanEmail = email.trim().toLowerCase();
  const isOwnerEmail = cleanEmail === OWNER_EMAIL;

  const completeAuth = (res: AuthSessionResponse) => {
    setSessionToken(res.token, res.expiresAt);
    onAuthenticated(res);
  };

  const handleOwnerDirectLogin = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<AuthSessionResponse>('/api/auth/owner-auto', {
        method: 'POST',
        body: JSON.stringify({ rememberMe }),
      });
      completeAuth(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول بصلاحيات المالك');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFirebaseGoogleSignIn = async () => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const cred = await signInWithFirebaseGooglePopup();
      const idToken = await cred.user.getIdToken();
      const res = await apiRequest<AuthSessionResponse>('/api/auth/firebase-login', {
        method: 'POST',
        body: JSON.stringify({ idToken, rememberMe }),
      });
      completeAuth(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول عبر حساب Google');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        if (isOwnerEmail) {
          const res = await apiRequest<AuthSessionResponse>('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email: cleanEmail, rememberMe }),
          });
          completeAuth(res);
        } else {
          const res = await apiRequest<AuthSessionResponse>('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email: cleanEmail, password, rememberMe }),
          });
          completeAuth(res);
        }
      } else if (mode === 'register') {
        const res = await apiRequest<AuthSessionResponse>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ email: cleanEmail, password, fullName, rememberMe }),
        });
        completeAuth(res);
      } else if (mode === 'recover') {
        if (!resetToken.trim()) {
          const res = await apiRequest<{ message: string }>('/api/auth/recover', {
            method: 'POST',
            body: JSON.stringify({ email: cleanEmail }),
          });
          setNotice(res.message);
        } else {
          const res = await apiRequest<{ message: string }>('/api/auth/reset', {
            method: 'POST',
            body: JSON.stringify({ email: cleanEmail, token: resetToken, newPassword }),
          });
          setNotice(res.message);
          setMode('login');
          setResetToken('');
          setNewPassword('');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء التنفيذ');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={
        isReauthOverlay
          ? 'fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm'
          : 'flex min-h-screen items-center justify-center bg-[#08090D] p-4 sm:p-8'
      }
    >
      <div className="grid w-full max-w-5xl grid-cols-1 overflow-hidden rounded-2xl border border-[#D4AF37]/35 bg-[#11141B] shadow-2xl lg:grid-cols-12">
        {/* Right Institutional Visual Column (RTL) */}
        <div className="flex flex-col justify-between border-b border-[#292E38] bg-[#08090D] p-6 lg:col-span-5 lg:border-b-0 lg:border-l lg:p-8">
          <div>
            <BrandLogo size="md" />
            <h2 className="mt-6 text-xl font-bold text-[#F5F5F5]">
              منصة القيادة المؤسسية للذهب
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#9298A5]">
              نظام <span className="font-en text-[#F4D675]">SUPREME CEO V3.0</span> بحسابات مستخدمين دائمة
              واستمرارية كاملة للبيانات وجلسات التداول عبر إعادة التشغيل وتسجيل الخروج.
            </p>
          </div>

          <div className="my-6">
            <ThreeGoldEmblem heightClass="h-44" />
          </div>

          <div className="space-y-2 border-t border-[#292E38] pt-4 text-xs text-[#9298A5]">
            <div className="flex items-center justify-between">
              <span>تخزين دائم للبيانات</span>
              <span className="font-en text-[#20B486]">SQLite + Postgres + Cloud</span>
            </div>
            <div className="flex items-center justify-between">
              <span>تجديد الجلسة التلقائي</span>
              <span className="font-en text-[#F4D675]">24h Access · 30d Sliding</span>
            </div>
          </div>
        </div>

        {/* Form Column */}
        <div className="flex flex-col justify-center p-6 sm:p-10 lg:col-span-7">
          {loadingStatus ? (
            <div className="py-12 text-center text-sm text-[#9298A5]">جارٍ التحقق من حالة الخادم وقاعدة البيانات...</div>
          ) : (
            <>
              <div className="mb-5">
                <div className="flex items-center gap-2 text-xs text-[#D4AF37]">
                  <ShieldCheck className="h-4 w-4" />
                  <span>
                    {isReauthOverlay
                      ? 'إعادة توثيق الجلسة مع حفظ الصفحة والبيانات الحالية'
                      : mode === 'register'
                        ? 'تسجيل حساب مراقب جديد'
                        : mode === 'recover'
                          ? 'استعادة كلمة المرور المؤسسية'
                          : 'بوابة الدخول الآمن والمستمر للمؤسسة'}
                  </span>
                </div>
                <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">
                  {isReauthOverlay
                    ? 'تجديد جلسة العمل'
                    : mode === 'register'
                      ? 'إنشاء حساب جديد'
                      : mode === 'recover'
                        ? 'استعادة الحساب'
                        : 'تسجيل الدخول إلى المنصة'}
                </h1>
                <p className="mt-1 text-xs text-[#9298A5]">
                  يمتلك كل مستخدم حسابه المستقل ومساحة عمله المحفوظة ومعاملاته وجلسات تداوله الدائمة.
                </p>
              </div>

              {sessionExpiredNotice && (
                <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-[#F2A93B]/45 bg-[#F2A93B]/10 px-4 py-3 text-xs text-[#F5F5F5]">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F2A93B]" />
                  <div>
                    <div className="font-bold text-[#F2A93B]">{sessionExpiredNotice}</div>
                    <div className="mt-0.5 text-[#D1D5DB]">
                      لن تفقد أي بيانات أو معاملات أو موقعك الحالي في الصفحة بمجرد إعادة تسجيل الدخول.
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <div className="mb-4 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">
                  {error}
                </div>
              )}

              {notice && (
                <div className="mb-4 rounded-lg border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">
                  {notice}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">الاسم الكامل</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="مثال: محلل المخاطر أو القائد التنفيذي"
                      className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-3 text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">البريد الإلكتروني المؤسسي</label>
                  <div className="relative">
                    <input
                      type="email"
                      required
                      dir="ltr"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="user@supremegold.ai"
                      className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] py-3 pr-4 pl-10 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                    />
                    <Mail className="absolute inset-y-0 left-3 my-auto h-4 w-4 text-[#9298A5]" />
                  </div>
                </div>

                {((mode === 'login' && !isOwnerEmail) || mode === 'register') && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">كلمة المرور</label>
                    <div className="relative">
                      <input
                        type="password"
                        required
                        minLength={8}
                        dir="ltr"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••••••"
                        className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] py-3 pr-4 pl-10 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                      />
                      <Lock className="absolute inset-y-0 left-3 my-auto h-4 w-4 text-[#9298A5]" />
                    </div>
                  </div>
                )}

                {mode === 'recover' && (
                  <>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">رمز الاستعادة (اتركه فارغاً لطلب رمز جديد)</label>
                      <input
                        type="text"
                        dir="ltr"
                        value={resetToken}
                        onChange={(e) => setResetToken(e.target.value)}
                        placeholder="RST-TOKEN (optional)"
                        className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-3 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                      />
                    </div>
                    {resetToken.trim() && (
                      <div>
                        <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">كلمة المرور الجديدة</label>
                        <input
                          type="password"
                          required
                          minLength={8}
                          dir="ltr"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="8+ chars"
                          className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-3 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                        />
                      </div>
                    )}
                  </>
                )}

                {mode !== 'recover' && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-[#9298A5]">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="h-4 w-4 rounded border-[#292E38] bg-[#08090D] accent-[#D4AF37]"
                    />
                    <span>الإبقاء على تسجيل الدخول نشطاً مع تجديد تلقائي للجلسة (30 يوماً)</span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-3 text-sm font-bold text-[#08090D] transition-colors hover:bg-[#F4D675] disabled:opacity-60"
                >
                  {isOwnerEmail && mode === 'login' ? <Crown className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
                  <span>
                    {submitting
                      ? 'جارٍ التوثيق واستعادة مساحة العمل...'
                      : mode === 'register'
                        ? 'إنشاء الحساب والدخول'
                        : mode === 'recover'
                          ? resetToken.trim()
                            ? 'تعيين كلمة المرور الجديدة'
                            : 'إرسال طلب استعادة كلمة المرور'
                          : isOwnerEmail
                            ? 'دخول مباشر بصلاحيات المالك (Admin / Owner)'
                            : 'تسجيل الدخول لحساب المؤسسة'}
                  </span>
                </button>
              </form>

              {mode === 'login' && (
                <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleOwnerDirectLogin}
                    className="flex items-center justify-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/10 px-4 py-2.5 text-xs font-bold text-[#F4D675] hover:bg-[#D4AF37]/20 disabled:opacity-60"
                  >
                    <Crown className="h-3.5 w-3.5" />
                    <span>دخول سريع للمالك</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleFirebaseGoogleSignIn}
                    className="flex items-center justify-center gap-2 rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-2.5 text-xs font-bold text-[#F5F5F5] hover:border-[#D4AF37]/50 disabled:opacity-60"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-[#20B486]" />
                    <span>دخول Google (مزامنة سحابية)</span>
                  </button>
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#292E38] pt-4 text-xs text-[#9298A5]">
                <div className="flex flex-wrap items-center gap-4">
                  {initialized && allowRegistration && mode !== 'register' && (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setMode('register');
                      }}
                      className="inline-flex items-center gap-1.5 text-[#D4AF37] hover:text-[#F4D675]"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>تسجيل حساب جديد</span>
                    </button>
                  )}
                  {mode !== 'login' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setMode('login');
                      }}
                      className="hover:text-[#F4D675]"
                    >
                      العودة لتسجيل الدخول
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setNotice(null);
                        setMode('recover');
                      }}
                      className="hover:text-[#F4D675]"
                    >
                      نسيت كلمة المرور؟
                    </button>
                  )}
                </div>
                <span className="font-en text-[11px] text-[#9298A5]">
                  Auth Sessions &ne; Trading Sessions
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
