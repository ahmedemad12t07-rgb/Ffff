import React, { useEffect, useRef, useState } from 'react';
import { Crown, Mail, ShieldCheck, UserPlus } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/api';
import type { AuthUser } from '../types';
import { BrandLogo } from './BrandLogo';
import { ThreeGoldEmblem } from './ThreeGoldEmblem';

const OWNER_EMAIL = 'ahmedemad12t07@gmail.com';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser, permissions: string[]) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [allowRegistration, setAllowRegistration] = useState(false);
  const [mode, setMode] = useState<'login' | 'bootstrap' | 'register'>('login');

  const [email, setEmail] = useState(OWNER_EMAIL);
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [bootstrapRole, setBootstrapRole] = useState<'SUPER ADMIN' | 'CEO'>('SUPER ADMIN');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    apiRequest<{ initialized: boolean; allowRegistration: boolean }>('/api/auth/status')
      .then((res) => {
        setInitialized(res.initialized);
        setAllowRegistration(res.allowRegistration);
        if (!res.initialized) setMode('login');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'تعذر الاتصال بالخادم'))
      .finally(() => setLoadingStatus(false));
  }, []);

  const performDirectLogin = async (targetEmail: string) => {
    const cleanEmail = targetEmail.trim().toLowerCase();
    if (!cleanEmail || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser; permissions: string[] }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: cleanEmail }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user, res.permissions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول');
      autoTriggeredRef.current = false;
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailChange = (val: string) => {
    setEmail(val);
    if (mode === 'login' && val.trim().toLowerCase() === OWNER_EMAIL && !autoTriggeredRef.current) {
      autoTriggeredRef.current = true;
      void performDirectLogin(val);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'login' || email.trim().toLowerCase() === OWNER_EMAIL) {
      await performDirectLogin(email);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'bootstrap') {
        const res = await apiRequest<{ token: string; user: AuthUser; permissions: string[] }>('/api/auth/bootstrap', {
          method: 'POST',
          body: JSON.stringify({ email, password, fullName, role: bootstrapRole }),
        });
        setSessionToken(res.token);
        onAuthenticated(res.user, res.permissions);
      } else if (mode === 'register') {
        const res = await apiRequest<{ token: string; user: AuthUser; permissions: string[] }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ email, password, fullName }),
        });
        setSessionToken(res.token);
        onAuthenticated(res.user, res.permissions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء التنفيذ');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#08090D] p-4 sm:p-8">
      <div className="grid w-full max-w-5xl grid-cols-1 overflow-hidden rounded-2xl border border-[#D4AF37]/30 bg-[#11141B] shadow-2xl lg:grid-cols-12">
        {/* Right Institutional Visual Column (RTL) */}
        <div className="flex flex-col justify-between border-b border-[#292E38] bg-[#08090D] p-6 lg:col-span-5 lg:border-b-0 lg:border-l lg:p-8">
          <div>
            <BrandLogo size="md" />
            <h2 className="mt-6 text-xl font-bold text-[#F5F5F5]">
              منصة القيادة المؤسسية للذهب
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#9298A5]">
              نظام <span className="font-en text-[#F4D675]">SUPREME CEO V3.0</span> لإدارة العقول الاصطناعية واستخبارات
              <span className="font-en mx-1 text-[#F5F5F5]">XAUUSD</span>
              وحوكمة المخاطر والتدقيق المستقل.
            </p>
          </div>

          <div className="my-6">
            <ThreeGoldEmblem heightClass="h-52" />
          </div>

          <div className="space-y-2 border-t border-[#292E38] pt-4 text-xs text-[#9298A5]">
            <div className="flex items-center justify-between">
              <span>نظام الصلاحيات</span>
              <span className="font-en text-[#F4D675]">Owner Direct Access</span>
            </div>
            <div className="flex items-center justify-between">
              <span>التخصص المؤسسي</span>
              <span className="font-en text-[#F5F5F5]">XAUUSD · Institutional</span>
            </div>
          </div>
        </div>

        {/* Form Column */}
        <div className="flex flex-col justify-center p-6 sm:p-10 lg:col-span-7">
          {loadingStatus ? (
            <div className="py-12 text-center text-sm text-[#9298A5]">جارٍ التحقق من حالة الخادم وقاعدة البيانات...</div>
          ) : (
            <>
              <div className="mb-6">
                <div className="flex items-center gap-2 text-xs text-[#D4AF37]">
                  <ShieldCheck className="h-4 w-4" />
                  <span>
                    {mode === 'register'
                      ? 'تسجيل حساب مراقب جديد'
                      : 'بوابة الدخول المباشر للمالك (بدون كلمة مرور)'}
                  </span>
                </div>
                <h1 className="mt-2 text-2xl font-bold text-[#F5F5F5]">
                  {mode === 'register' ? 'إنشاء حساب جديد' : 'تسجيل الدخول إلى المنصة'}
                </h1>
                <p className="mt-1 text-xs text-[#9298A5]">
                  أدخل بريد المالك <span className="font-en text-[#F4D675]">{OWNER_EMAIL}</span> للدخول الفوري بصلاحيات كاملة (<span className="font-en">Admin / Owner</span>).
                </p>
              </div>

              {error && (
                <div className="mb-4 rounded-lg border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-sm text-[#E34D59]">
                  {error}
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
                      placeholder="مثال: القائد التنفيذي للمؤسسة"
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
                      onChange={(e) => handleEmailChange(e.target.value)}
                      placeholder={OWNER_EMAIL}
                      className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] py-3 pr-4 pl-10 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                    />
                    <Mail className="absolute inset-y-0 left-3 my-auto h-4 w-4 text-[#9298A5]" />
                  </div>
                </div>

                {mode === 'register' && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-[#9298A5]">كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      dir="ltr"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="font-en w-full rounded-lg border border-[#292E38] bg-[#08090D] px-4 py-3 text-left text-sm text-[#F5F5F5] focus:border-[#D4AF37] focus:outline-none"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#D4AF37] px-5 py-3 text-sm font-bold text-[#08090D] transition-colors hover:bg-[#F4D675] disabled:opacity-60"
                >
                  <Crown className="h-4 w-4" />
                  <span>
                    {submitting
                      ? 'جارٍ فتح المنصة بصلاحيات المالك...'
                      : mode === 'register'
                        ? 'إنشاء الحساب والدخول'
                        : 'دخول مباشر بصلاحيات المالك (Admin / Owner)'}
                  </span>
                </button>
              </form>

              {initialized && allowRegistration && (
                <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#292E38] pt-4 text-xs text-[#9298A5]">
                  {mode !== 'register' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setMode('register');
                      }}
                      className="inline-flex items-center gap-1.5 text-[#D4AF37] hover:text-[#F4D675]"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>تسجيل حساب جديد</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setMode('login');
                      }}
                      className="hover:text-[#F4D675]"
                    >
                      العودة للدخول المباشر للمالك
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
