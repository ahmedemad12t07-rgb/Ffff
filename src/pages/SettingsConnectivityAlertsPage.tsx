import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Check, DatabaseBackup, Lock, Power, RefreshCw, ShieldCheck, Trash2, UserPlus, Wifi, WifiOff, Zap } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type { PersistenceStatusResponse } from '../types';
import { DerivBrokerPanel } from '../components/DerivBrokerPanel';
import { Mt5BridgePanel } from '../components/Mt5BridgePanel';
import { AdminInitialSyncPanel } from '../components/AdminInitialSyncPanel';

// ==========================================
// 1. CONNECTIVITY MONITOR PAGE (9 SERVICES)
// ==========================================
export const ConnectivityPage: React.FC = () => {
  const [services, setServices] = useState<
    Array<{
      service_key: string;
      service_name: string;
      connection_status: string;
      last_successful_check: string | null;
      last_error: string | null;
      latency_ms: number | null;
      data_freshness: string | null;
      health_status: string;
    }>
  >([]);
  const [probing, setProbing] = useState(false);
  const [offlineBuildMode, setOfflineBuildMode] = useState<boolean>(true);
  const [togglingOffline, setTogglingOffline] = useState(false);

  const loadConn = useCallback(async () => {
    const [res, off] = await Promise.all([
      apiRequest<typeof services>('/api/connectivity'),
      apiRequest<{ offlineBuildMode: boolean }>('/api/settings/offline-mode'),
    ]);
    setServices(res);
    setOfflineBuildMode(Boolean(off.offlineBuildMode));
  }, []);

  useEffect(() => {
    loadConn().catch(() => {});
  }, [loadConn]);

  useAutonomousSync(loadConn);

  const handleToggleOffline = async () => {
    setTogglingOffline(true);
    try {
      const res = await apiRequest<{ offlineBuildMode: boolean }>('/api/settings/offline-mode', {
        method: 'POST',
        body: JSON.stringify({ enabled: !offlineBuildMode }),
      });
      setOfflineBuildMode(Boolean(res.offlineBuildMode));
      await loadConn();
    } finally {
      setTogglingOffline(false);
    }
  };

  const handleProbeAll = async () => {
    setProbing(true);
    try {
      const res = await apiRequest<typeof services>('/api/connectivity/probe', { method: 'POST' });
      setServices(res);
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">لوحة مراقبة الاتصالات المركزية</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            فحص فعلي لـ 9 خدمات ومصادر بيانات دون ادعاء أي اتصال غير مثبت.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleOffline}
            disabled={togglingOffline}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold ${
              offlineBuildMode
                ? 'border border-[#F2A93B]/50 bg-[#F2A93B]/15 text-[#F2A93B]'
                : 'border border-[#20B486]/50 bg-[#20B486]/15 text-[#20B486]'
            }`}
          >
            {offlineBuildMode ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
            <span>
              {offlineBuildMode
                ? 'OFFLINE_BUILD_MODE = true (تفعيل الاتصال الخارجي بضغطة زر)'
                : 'الاتصال الخارجي مفعّل (تفعيل وضع التطوير غير المتصل)'}
            </span>
          </button>
          <button
            type="button"
            onClick={handleProbeAll}
            disabled={probing}
            className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? 'جارٍ الفحص الفعلي...' : offlineBuildMode ? 'فحص الحالة المحلية' : 'فحص جميع الاتصالات'}</span>
          </button>
        </div>
      </div>

      {offlineBuildMode && (
        <div className="rounded-xl border border-[#F2A93B]/40 bg-[#F2A93B]/10 p-4 text-xs text-[#F5F5F5]">
          <div className="font-bold text-[#F2A93B]">وضع التطوير غير المتصل مفعّل مؤقتاً (OFFLINE_BUILD_MODE = true)</div>
          <p className="mt-1 text-[#D1D5DB]">
            تم إيقاف جميع الطلبات الخارجية إلى Deriv WebSocket وYahoo Finance وbiquote.io، ويعتمد النظام حالياً على البيانات الداخلية فقط مع الاحتفاظ بجميع الروابط والمفاتيح جاهزة لإعادة التفعيل بضغطة زر.
          </p>
        </div>
      )}

      {/* Deriv API & Free Market Fallback Gateways Banner */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-[#20B486]/30 bg-[#20B486]/5 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 items-center justify-center rounded bg-[#20B486]/20 text-[#20B486]">
                <Zap className="h-3.5 w-3.5" />
              </span>
              <span className="font-en font-bold text-[#F5F5F5]">Deriv WebSocket (frxXAUUSD · Primary Free Feed)</span>
              <span className="rounded bg-[#20B486]/20 px-2 py-0.5 text-[10px] font-bold text-[#20B486]">PRIMARY WS</span>
            </div>
            <div className="text-[11px] text-[#9298A5]">
              مصدر الأسعار والشموع الأول عبر الاتصال العام المجاني (<span className="font-en text-[#F4D675]">app_id=1089</span>) ويدعم <span className="font-en text-[#F4D675]">DERIV_API_TOKEN</span> تلقائياً.
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-[#D4AF37]/30 bg-[#D4AF37]/5 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 items-center justify-center rounded bg-[#D4AF37]/20 text-[#D4AF37]">
                <Zap className="h-3.5 w-3.5" />
              </span>
              <span className="font-en font-bold text-[#F5F5F5]">Yahoo Finance (GC=F — Gold Futures) + biquote.io (Spot XAUUSD Fallback)</span>
              <span className="rounded bg-[#D4AF37]/20 px-2 py-0.5 text-[10px] font-bold text-[#F4D675]">FREE FALLBACK</span>
            </div>
            <div className="text-[11px] text-[#9298A5]">
              بديل ثانٍ مجاني: biquote.io يوفر السعر الفوري Spot XAUUSD، بينما Yahoo Finance (GC=F) يمثل عقود الذهب الآجلة COMEX Futures وليس السعر الفوري XAUUSD.
            </div>
          </div>
        </div>
      </div>

      {/* MetaTrader 5 Bridge Panel */}
      <Mt5BridgePanel onSyncComplete={loadConn} />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {services.map((s) => (
          <div key={s.service_key} className="luxury-surface rounded-xl p-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-en font-bold text-[#F5F5F5]">{s.service_name}</span>
              <span
                className={`font-en font-bold ${
                  s.connection_status === 'CONNECTED'
                    ? 'text-[#20B486]'
                    : s.connection_status === 'DISCONNECTED'
                      ? 'text-[#E34D59]'
                      : 'text-[#F2A93B]'
                }`}
              >
                {s.connection_status}
              </span>
            </div>
            <div className="mt-3 space-y-1 text-[#9298A5]">
              <div>HEALTH: <span className="font-en text-[#F5F5F5]">{s.health_status}</span></div>
              <div>LATENCY: <span className="font-mono-num text-[#F5F5F5]">{s.latency_ms !== null ? `${s.latency_ms} ms` : '—'}</span></div>
              <div>FRESHNESS: <span className="font-en text-[#F5F5F5]">{s.data_freshness || '—'}</span></div>
              <div>LAST CHECK: <span className="font-mono-num">{s.last_successful_check ? new Date(s.last_successful_check).toLocaleTimeString('en-GB') : '—'}</span></div>
              {s.last_error && <div className="text-[#E34D59]">ERROR: {s.last_error}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

// ==========================================
// 2. UNIFIED ALERT CENTER
// ==========================================
export const AlertsPage: React.FC = () => {
  const [alerts, setAlerts] = useState<
    Array<{
      id: string;
      alert_type: string;
      severity: string;
      reason: string;
      responsible_unit: string;
      required_action: string;
      acknowledged: number;
      created_at: string;
    }>
  >([]);

  const loadAlerts = useCallback(async () => {
    const res = await apiRequest<typeof alerts>('/api/alerts');
    setAlerts(res);
  }, []);

  useEffect(() => {
    loadAlerts().catch(() => {});
  }, [loadAlerts]);

  useAutonomousSync(loadAlerts);

  const handleAck = async (id: string) => {
    await apiRequest(`/api/alerts/${id}/acknowledge`, { method: 'POST' });
    await loadAlerts();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#F5F5F5]">مركز التنبيهات الموحد</h1>
        <p className="mt-1 text-xs text-[#9298A5]">إشعارات المخاطر، انقطاع البيانات، التدقيق، والطوارئ مع الإجراء المطلوب.</p>
      </div>

      {alerts.length === 0 ? (
        <div className="luxury-surface rounded-2xl p-10 text-center text-xs text-[#9298A5]">
          <Bell className="mx-auto mb-2 h-6 w-6 text-[#D4AF37]" />
          لا توجد تنبيهات نشطة حالياً.
        </div>
      ) : (
        <div className="space-y-3">
          {alerts.map((a) => (
            <div key={a.id} className="luxury-surface flex flex-wrap items-center justify-between gap-4 rounded-xl p-4 text-xs">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`font-en font-bold ${
                      a.severity === 'CRITICAL' ? 'text-[#E34D59]' : a.severity === 'HIGH' ? 'text-[#F2A93B]' : 'text-[#D4AF37]'
                    }`}
                  >
                    {a.severity} · {a.alert_type}
                  </span>
                  <span className="font-en text-[#9298A5]">· {a.responsible_unit}</span>
                </div>
                <div className="mt-1 font-semibold text-[#F5F5F5]">{a.reason}</div>
                <div className="mt-0.5 text-[#9298A5]">الإجراء المطلوب: {a.required_action}</div>
              </div>
              {a.acknowledged === 0 ? (
                <button
                  type="button"
                  onClick={() => handleAck(a.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#D4AF37]/40 px-3 py-1.5 text-xs font-semibold text-[#F4D675]"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>تأكيد الاستلام</span>
                </button>
              ) : (
                <span className="font-en text-[11px] text-[#20B486]">ACKNOWLEDGED</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// ==========================================
// 3. INSTITUTION SETTINGS (15 SECTIONS)
// ==========================================
const SETTING_SECTIONS = [
  '1. Institution Profile',
  '2. User Management',
  '3. Roles & Permissions',
  '4. Agent Configuration',
  '5. Market Data Settings',
  '6. Broker Settings',
  '7. Account Configuration',
  '8. Risk Configuration',
  '9. Notification Settings',
  '10. Database Settings',
  '11. Backup Settings',
  '12. Security Settings',
  '13. Appearance',
  '14. Language',
  '15. Version Management',
] as const;

export const SettingsPage: React.FC<{ userRole?: string }> = ({ userRole }) => {
  const [sec, setSec] = useState<(typeof SETTING_SECTIONS)[number]>('1. Institution Profile');
  const [settings, setSettings] = useState<Record<string, unknown>>({});
  const [offlineBuildMode, setOfflineBuildMode] = useState<boolean>(true);
  const [preservedIntegrations, setPreservedIntegrations] = useState<
    Array<{
      key: string;
      label: string;
      target: string;
      configured: boolean;
      source: string;
      preview: string | null;
    }>
  >([]);
  const [togglingOffline, setTogglingOffline] = useState(false);
  const [users, setUsers] = useState<
    Array<{ id: string; email: string; full_name: string; role_id: string; status: string; created_at?: string; last_login_at?: string | null }>
  >([]);
  const [roles, setRoles] = useState<Array<{ id: string; arabic_name: string; description: string }>>([]);
  const [backups, setBackups] = useState<Array<{ id: string; file_path: string; size_bytes: number; created_at: string }>>([]);
  const [versions, setVersions] = useState<Array<{ version_tag: string; engine_tag: string; notes: string; status: string }>>([]);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatusResponse | null>(null);
  const [newUser, setNewUser] = useState({ email: '', fullName: '', password: '', roleId: 'ANALYST' });
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const PROTECTED_OWNER_EMAIL = 'ahmedemad12t07@gmail.com';

  const loadSettings = useCallback(async () => {
    const [res, pStat] = await Promise.all([
      apiRequest<{
        settings: Record<string, unknown>;
        offlineBuildMode: boolean;
        preservedIntegrations: typeof preservedIntegrations;
        roles: typeof roles;
        backups: typeof backups;
        versions: typeof versions;
      }>('/api/settings'),
      apiRequest<PersistenceStatusResponse>('/api/persistence/status').catch(() => null),
    ]);
    setSettings(res.settings);
    setOfflineBuildMode(Boolean(res.offlineBuildMode));
    setPreservedIntegrations(res.preservedIntegrations || []);
    setRoles(res.roles);
    setBackups(res.backups);
    setVersions(res.versions);
    if (pStat) setPersistenceStatus(pStat);

    try {
      const u = await apiRequest<typeof users>('/api/users');
      setUsers(u);
    } catch {
      // Non-admin users cannot query full user list
    }
  }, []);

  useEffect(() => {
    loadSettings().catch(() => {});
  }, [loadSettings]);

  useAutonomousSync(loadSettings);

  const handleSaveSetting = async (patch: Record<string, unknown>) => {
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
      setMsg('تم حفظ الإعدادات بنجاح.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات');
    }
  };

  const handleToggleOfflineMode = async () => {
    setError(null);
    setMsg(null);
    setTogglingOffline(true);
    try {
      const nextState = !offlineBuildMode;
      const res = await apiRequest<{ offlineBuildMode: boolean }>('/api/settings/offline-mode', {
        method: 'POST',
        body: JSON.stringify({ enabled: nextState }),
      });
      setOfflineBuildMode(Boolean(res.offlineBuildMode));
      setMsg(
        res.offlineBuildMode
          ? 'تم تفعيل وضع التطوير غير المتصل (OFFLINE_BUILD_MODE = true): توقفت جميع الطلبات الخارجية مع بقاء المفاتيح والروابط محفوظة.'
          : 'تم إيقاف وضع التطوير غير المتصل (OFFLINE_BUILD_MODE = false): جميع التكاملات الخارجية جاهزة للاتصال بالمفاتيح والروابط المحفوظة.'
      );
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تبديل وضع التطوير غير المتصل');
    } finally {
      setTogglingOffline(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await apiRequest('/api/users', { method: 'POST', body: JSON.stringify(newUser) });
      setNewUser({ email: '', fullName: '', password: '', roleId: 'ANALYST' });
      setMsg('تم إنشاء حساب المستخدم وتعيين صلاحياته.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة المستخدم');
    }
  };

  const handleIssueResetToken = async (uid: string) => {
    try {
      const res = await apiRequest<{ resetToken: string }>(`/api/users/${encodeURIComponent(uid)}/reset-token`, { method: 'POST' });
      setMsg(`رمز استعادة كلمة المرور للمستخدم (${uid}): ${res.resetToken}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل إصدار الرمز');
    }
  };

  const handleToggleUserStatus = async (user: (typeof users)[number]) => {
    const nextStatus = user.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    setError(null);
    setMsg(null);
    setConfirmDeleteUserId(null);
    setBusyUserId(user.id);
    try {
      const res = await apiRequest<{ users?: typeof users; status?: string }>(`/api/users/${encodeURIComponent(user.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (Array.isArray(res.users)) {
        setUsers(res.users);
      }
      setMsg(
        nextStatus === 'INACTIVE'
          ? `تم تعطيل الحساب (${user.email}) وتحديث حالته إلى INACTIVE بشكل دائم.`
          : `تم تفعيل الحساب (${user.email}) وتحديث حالته إلى ACTIVE بنجاح.`
      );
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة الحساب');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDeleteUser = async (user: (typeof users)[number]) => {
    setError(null);
    setMsg(null);
    setBusyUserId(user.id);
    try {
      const res = await apiRequest<{ ok: boolean; deletedUserId: string; users?: typeof users }>(
        `/api/users/${encodeURIComponent(user.id)}`,
        { method: 'DELETE' }
      );
      if (Array.isArray(res.users)) {
        setUsers(res.users);
      } else {
        setUsers((prev) => prev.filter((item) => item.id !== user.id));
      }
      setConfirmDeleteUserId(null);
      setMsg(`تم حذف الحساب (${user.email}) نهائياً من النظام وقاعدة البيانات.`);
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف المستخدم');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleCreateBackup = async () => {
    setError(null);
    try {
      await apiRequest('/api/backups', { method: 'POST' });
      setMsg('تم إنشاء نسخة احتياطية كاملة لقاعدة البيانات وحساب Checksum SHA-256.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء النسخة الاحتياطية');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-[#F5F5F5]">إعدادات المؤسسة والحوكمة</h1>
        <p className="mt-1 text-xs text-[#9298A5]">15 قسماً إدارياً متكاملاً مع حماية الأسرار وإدارة المستخدمين والنسخ الاحتياطي.</p>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}
      {msg && <div className="rounded-xl border border-[#20B486]/40 bg-[#20B486]/10 px-4 py-3 text-xs text-[#20B486]">{msg}</div>}

      {/* Permanent One-Click OFFLINE_BUILD_MODE Control Banner */}
      <div
        className={`rounded-2xl border p-5 text-xs ${
          offlineBuildMode ? 'border-[#F2A93B]/45 bg-[#F2A93B]/10' : 'border-[#20B486]/45 bg-[#20B486]/10'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {offlineBuildMode ? (
                <WifiOff className="h-4 w-4 text-[#F2A93B]" />
              ) : (
                <Wifi className="h-4 w-4 text-[#20B486]" />
              )}
              <span className="font-en text-sm font-bold text-[#F5F5F5]">OFFLINE_BUILD_MODE</span>
              <span
                className={`font-en rounded px-2 py-0.5 text-[10px] font-bold ${
                  offlineBuildMode ? 'bg-[#F2A93B]/20 text-[#F2A93B]' : 'bg-[#20B486]/20 text-[#20B486]'
                }`}
              >
                {offlineBuildMode ? 'TRUE · LOCAL BUILD ONLY' : 'FALSE · EXTERNAL APIS ENABLED'}
              </span>
            </div>
            <p className="text-[#D1D5DB]">
              {offlineBuildMode
                ? 'وضع التطوير غير المتصل مفعّل: تم إيقاف أي طلبات خارجية إلى Deriv WebSocket وYahoo Finance / biquote.io وخادم Python الخارجي مع إبقاء كافة الروابط والمفاتيح محفوظة.'
                : 'الاتصالات الخارجية مفعّلة: يرسل النظام الطلبات الحية إلى Deriv WebSocket وYahoo Finance (GC=F) + biquote.io ومصادر الأخبار والماكرو الرسمية وفق الإعدادات المحفوظة.'}
            </p>
          </div>
          <button
            type="button"
            disabled={togglingOffline}
            onClick={handleToggleOfflineMode}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition ${
              offlineBuildMode
                ? 'bg-[#20B486] text-[#08090D] hover:bg-[#2cd19d]'
                : 'bg-[#F2A93B] text-[#08090D] hover:bg-[#f6bc5f]'
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            <span>
              {togglingOffline
                ? 'جارٍ التبديل...'
                : offlineBuildMode
                  ? 'تفعيل الاتصالات الخارجية بضغطة زر'
                  : 'تفعيل وضع التطوير غير المتصل (OFFLINE)'}
            </span>
          </button>
        </div>

        {preservedIntegrations.length > 0 && (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {preservedIntegrations.map((item) => (
              <div key={item.key} className="rounded-lg border border-[#292E38] bg-[#08090D]/90 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-en text-[11px] font-bold text-[#F4D675]">{item.key}</span>
                  <span
                    className={`font-en text-[10px] font-bold ${
                      item.configured ? 'text-[#20B486]' : 'text-[#9298A5]'
                    }`}
                  >
                    {item.configured ? 'SAVED / PRESERVED' : 'NOT SET'}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[#9298A5]">{item.label}</div>
                <div className="font-mono-num mt-1 truncate text-[10px] text-[#D1D5DB]" dir="ltr">
                  {item.preview ? `${item.preview} (${item.source})` : item.target}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="luxury-surface space-y-1 rounded-2xl p-3 lg:col-span-3">
          {SETTING_SECTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSec(s)}
              className={`font-en w-full rounded-lg px-3 py-2 text-left text-xs font-semibold ${
                sec === s ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5] hover:text-[#F5F5F5]'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <div className="luxury-surface rounded-2xl p-6 lg:col-span-9">
          <h2 className="font-en mb-4 text-base font-bold text-[#F4D675]">{sec}</h2>

          {sec === '2. User Management' && (
            <div className="space-y-6 text-xs">
              <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-3 rounded-xl border border-[#292E38] bg-[#08090D] p-4 sm:grid-cols-4">
                <input
                  type="email"
                  required
                  dir="ltr"
                  placeholder="user@supremegold.ai"
                  value={newUser.email}
                  onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                  className="font-en rounded border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
                />
                <input
                  type="text"
                  required
                  placeholder="الاسم الكامل"
                  value={newUser.fullName}
                  onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })}
                  className="rounded border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
                />
                <input
                  type="password"
                  required
                  minLength={8}
                  dir="ltr"
                  placeholder="Password (8+ chars)"
                  value={newUser.password}
                  onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                  className="font-en rounded border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
                />
                <select
                  value={newUser.roleId}
                  onChange={(e) => setNewUser({ ...newUser, roleId: e.target.value })}
                  className="font-en rounded border border-[#292E38] bg-[#11141B] px-3 py-2 text-[#F5F5F5]"
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>{r.id}</option>
                  ))}
                </select>
                <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D] sm:col-span-4">
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>إنشاء مستخدم مؤسسي</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#292E38] bg-[#08090D]/70 px-3 py-2 text-[11px] text-[#9298A5]">
                <div>
                  إجمالي الحسابات: <span className="font-mono-num font-bold text-[#F5F5F5]">{users.length}</span> ·
                  نشط: <span className="font-mono-num font-bold text-[#20B486]">{users.filter((u) => u.status === 'ACTIVE').length}</span> ·
                  معطّل: <span className="font-mono-num font-bold text-[#E34D59]">{users.filter((u) => u.status !== 'ACTIVE').length}</span>
                </div>
                <div className="text-[#F4D675]">حساب المالك الأساسي ({PROTECTED_OWNER_EMAIL}) محمي من الحذف والتعطيل</div>
              </div>

              <div className="space-y-2">
                {users.map((u) => {
                  const isOwner = u.email.toLowerCase() === PROTECTED_OWNER_EMAIL;
                  const isTestAccount = !isOwner && /(e2e|test)/i.test(`${u.email} ${u.full_name}`);
                  const isBusy = busyUserId === u.id;
                  const isConfirmingDelete = confirmDeleteUserId === u.id;

                  return (
                    <div
                      key={u.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${
                        isOwner
                          ? 'border-[#D4AF37]/40 bg-[#12100B]'
                          : u.status !== 'ACTIVE'
                            ? 'border-[#E34D59]/30 bg-[#0D090A]'
                            : 'border-[#292E38] bg-[#08090D]'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[#F5F5F5]">
                            {u.full_name} (<span className="font-en">{u.email}</span>)
                          </span>
                          {isOwner && (
                            <span className="inline-flex items-center gap-1 rounded border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-2 py-0.5 text-[10px] font-bold text-[#F4D675]">
                              <Lock className="h-3 w-3" />
                              <span>حساب المالك المحمي</span>
                            </span>
                          )}
                          {isTestAccount && (
                            <span className="font-en rounded border border-[#F2A93B]/40 bg-[#F2A93B]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#F2A93B]">
                              TEST / E2E
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          <span className="font-en text-[#9298A5]">{u.role_id}</span>
                          <span className="text-[#292E38]">·</span>
                          <span
                            className={`font-en rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              u.status === 'ACTIVE'
                                ? 'bg-[#20B486]/15 text-[#20B486]'
                                : 'bg-[#E34D59]/15 text-[#E34D59]'
                            }`}
                          >
                            {u.status}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleIssueResetToken(u.id)}
                          className="rounded border border-[#D4AF37]/40 px-2.5 py-1 text-[11px] text-[#F4D675] hover:bg-[#D4AF37]/10 disabled:opacity-50"
                        >
                          إصدار رمز استعادة
                        </button>

                        {!isOwner && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleUserStatus(u)}
                              className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50 ${
                                u.status === 'ACTIVE'
                                  ? 'border-[#F2A93B]/40 bg-[#F2A93B]/10 text-[#F2A93B] hover:bg-[#F2A93B]/20'
                                  : 'border-[#20B486]/40 bg-[#20B486]/10 text-[#20B486] hover:bg-[#20B486]/20'
                              }`}
                            >
                              <Power className="h-3 w-3" />
                              <span>{isBusy ? 'جارٍ التنفيذ...' : u.status === 'ACTIVE' ? 'تعطيل' : 'تفعيل'}</span>
                            </button>

                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleDeleteUser(u)}
                                  className="inline-flex items-center gap-1 rounded bg-[#E34D59] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#f05c68] disabled:opacity-50"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>{isBusy ? 'جارٍ الحذف...' : 'تأكيد الحذف'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDeleteUserId(null)}
                                  className="rounded border border-[#292E38] px-2 py-1 text-[11px] text-[#9298A5] hover:text-[#F5F5F5]"
                                >
                                  إلغاء
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteUserId(u.id)}
                                className="inline-flex items-center gap-1 rounded border border-[#E34D59]/45 bg-[#E34D59]/10 px-2.5 py-1 text-[11px] font-semibold text-[#E34D59] hover:bg-[#E34D59]/20 disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>حذف</span>
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {sec === '3. Roles & Permissions' && (
            <div className="space-y-3 text-xs">
              {roles.map((r) => (
                <div key={r.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                  <div className="font-en font-bold text-[#F4D675]">{r.id} — {r.arabic_name}</div>
                  <div className="mt-1 text-[#9298A5]">{r.description}</div>
                </div>
              ))}
            </div>
          )}

          {sec === '11. Backup Settings' && (
            <div className="space-y-4 text-xs">
              <button
                type="button"
                onClick={handleCreateBackup}
                className="inline-flex items-center gap-2 rounded-lg bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]"
              >
                <DatabaseBackup className="h-4 w-4" />
                <span>إنشاء نسخة احتياطية فورية الآن</span>
              </button>
              <div className="space-y-2">
                {backups.map((b) => (
                  <div key={b.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 font-mono-num">
                    {b.id} · {b.file_path} · {(b.size_bytes / 1024).toFixed(1)} KB
                  </div>
                ))}
              </div>
            </div>
          )}

          {sec === '15. Version Management' && (
            <div className="space-y-3 text-xs">
              {versions.map((v) => (
                <div key={v.version_tag} className="rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                  <div className="font-en font-bold text-[#F4D675]">{v.version_tag} · {v.engine_tag} · {v.status}</div>
                  <div className="mt-1 text-[#9298A5]">{v.notes}</div>
                </div>
              ))}
            </div>
          )}

          {(sec === '6. Broker Settings' || sec === '5. Market Data Settings' || sec === '7. Account Configuration') && (
            <div className="space-y-6">
              <Mt5BridgePanel onSyncComplete={loadSettings} />
              <DerivBrokerPanel />
            </div>
          )}

          {sec === '10. Database Settings' && (
            <div className="space-y-4 text-xs">
              {persistenceStatus ? (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                      <div className="font-en font-bold text-[#20B486]">SQLite Institutional Engine (ACTIVE)</div>
                      <div className="mt-1 text-[#9298A5]">
                        التشغيل غير المدمر (Non-Destructive Startup): <span className="font-en text-[#F5F5F5]">ENABLED</span>
                      </div>
                      <div className="font-mono-num mt-1 truncate text-[11px] text-[#9298A5]" dir="ltr">
                        {persistenceStatus.sqlite.dbPath}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                      <div className={`font-en font-bold ${persistenceStatus.postgresql.connected ? 'text-[#20B486]' : 'text-[#F2A93B]'}`}>
                        PostgreSQL Dual-Persistence: {persistenceStatus.postgresql.mode}
                      </div>
                      <div className="mt-1 text-[#9298A5]">
                        {persistenceStatus.postgresql.connected
                          ? 'مزامنة تلقائية نشطة مع قاعدة PostgreSQL.'
                          : 'أضف DATABASE_URL أو SQL_HOST/SQL_USER/SQL_PASSWORD/SQL_DB_NAME في متغيرات البيئة لتفعيل المزامنة الثنائية.'}
                      </div>
                      {persistenceStatus.postgresql.error && (
                        <div className="mt-1 text-[#E34D59]">{persistenceStatus.postgresql.error}</div>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="text-[#9298A5]">المستخدمون</div>
                      <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{persistenceStatus.counts.users}</div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="text-[#9298A5]">جلسات الدخول النشطة</div>
                      <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{persistenceStatus.counts.activeAuthSessions}</div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="text-[#9298A5]">المعاملات المحفوظة</div>
                      <div className="font-mono-num mt-1 font-bold text-[#F5F5F5]">{persistenceStatus.counts.transactions}</div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="text-[#9298A5]">جلسات التداول المفتوحة</div>
                      <div className="font-mono-num mt-1 font-bold text-[#20B486]">{persistenceStatus.counts.openTradingSessions}</div>
                    </div>
                    <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                      <div className="text-[#9298A5]">جلسات التداول المؤرشفة</div>
                      <div className="font-mono-num mt-1 font-bold text-[#F4D675]">{persistenceStatus.counts.archivedTradingSessions}</div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-[#9298A5]">جارٍ تحميل حالة قاعدة البيانات...</div>
              )}
              {userRole === 'SUPER ADMIN' && <AdminInitialSyncPanel />}
            </div>
          )}

          {sec !== '2. User Management' &&
            sec !== '3. Roles & Permissions' &&
            sec !== '10. Database Settings' &&
            sec !== '11. Backup Settings' &&
            sec !== '15. Version Management' &&
            sec !== '6. Broker Settings' &&
            sec !== '5. Market Data Settings' &&
            sec !== '7. Account Configuration' && (
              <div className="space-y-4 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                  <div>
                    <div className="font-bold text-[#F5F5F5]">السماح بتسجيل حسابات جديدة ذاتياً (Viewers)</div>
                    <div className="mt-0.5 text-[#9298A5]">عند التفعيل، يظهر زر التسجيل في شاشة الدخول بدور VIEWER فقط.</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSaveSetting({ allow_registration: !Boolean(settings.allow_registration) })}
                    className={`rounded-lg px-4 py-2 font-bold ${
                      settings.allow_registration ? 'bg-[#20B486] text-[#08090D]' : 'border border-[#292E38] bg-[#151922] text-[#9298A5]'
                    }`}
                  >
                    {settings.allow_registration ? 'مفعّل' : 'مغلق'}
                  </button>
                </div>

                <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-bold text-[#F5F5F5]">وسيط التداول وتغذية الأسعار (Deriv WebSocket)</div>
                      <div className="mt-0.5 text-[#9298A5]">
                        تم استبدال MT5 برباط Deriv API المباشر عبر WebSocket على زوج الذهب <span className="font-en text-[#F4D675]">frxXAUUSD</span>.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSec('6. Broker Settings')}
                      className="rounded-lg bg-[#D4AF37] px-3 py-1.5 font-bold text-[#08090D] hover:bg-[#F4D675]"
                    >
                      فتح لوحة Deriv API
                    </button>
                  </div>
                </div>

                <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-4">
                  <div className="font-bold text-[#F5F5F5]">حماية المفاتيح والأسرار</div>
                  <p className="mt-1 text-[#9298A5]">
                    تُدار مفاتيح الذكاء الاصطناعي (<span className="font-en text-[#F4D675]">GEMINI_API_KEY</span>) و<span className="font-en text-[#F4D675]">DERIV_API_TOKEN</span> وقاعدة البيانات حصرياً على الخادم عبر متغيرات البيئة ولا تُكشف في المتصفح.
                  </p>
                </div>
              </div>
            )}
        </div>
      </div>
    </div>
  );
};
