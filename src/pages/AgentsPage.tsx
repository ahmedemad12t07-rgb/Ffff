import React, { useCallback, useEffect, useState } from 'react';
import { Bot, ExternalLink, Play, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';
import type { AgentRecord, NavPageId } from '../types';
import { ThreeNeuralNetwork } from '../components/ThreeNeuralNetwork';

function safeJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const AGENT_PAGE_MAP: Record<string, NavPageId> = {
  'CEO-001': 'ceo',
  'MGR-001': 'mgr1',
  'MGR-002': 'mgr2',
  'MGR-003': 'mgr3',
  'MGR-004': 'mgr4',
  'EMP-001': 'emp001',
  'EMP-002': 'emp002',
  'EMP-003': 'emp003',
  'EMP-004': 'emp004',
  'EMP-005': 'emp005',
  'EMP-006': 'emp006',
  'EMP-007': 'emp007',
  'EMP-008': 'emp008',
  'EMP-009': 'emp009',
  'EMP-010': 'emp010',
  'EMP-011': 'emp011',
  'EMP-012': 'emp012',
  'EMP-013': 'emp013',
  'EMP-014': 'emp014',
  'EMP-015': 'emp015',
};

interface AgentDetailPayload {
  agent: AgentRecord;
  tasks: Array<{ id: string; title: string; status: string; priority: string; created_at: string }>;
  reports: Array<{ id: string; summary: string; created_at: string }>;
  memory: Array<{ id: string; category: string; title: string; created_at: string }>;
  errors: Array<{ id: string; title: string; severity: string; created_at: string }>;
  backtests: Array<{ id: string; strategy_id: string; test_type: string; net_profit: number; win_rate: number }>;
}

const INSPECTOR_TABS = [
  '1. التعريف الوظيفي',
  '2. المسؤوليات',
  '3. الصلاحيات',
  '4. المهام',
  '5. التقارير',
  '6. الذاكرة',
  '7. سجل الأخطاء',
  '8. الأداء',
  '9. نتائج الاختبارات',
];

export const AgentsPage: React.FC<{ onNavigate?: (page: NavPageId) => void }> = ({ onNavigate }) => {
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');
  const [selectedAgent, setSelectedAgent] = useState<AgentRecord | null>(null);
  const [detail, setDetail] = useState<AgentDetailPayload | null>(null);
  const [inspectorTab, setInspectorTab] = useState(0);
  const [aiPrompt, setAiPrompt] = useState('');
  const [runningAi, setRunningAi] = useState(false);
  const [aiOutput, setAiOutput] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAgents = useCallback(async () => {
    const res = await apiRequest<AgentRecord[] | { agents?: AgentRecord[] }>('/api/agents');
    const normalized = Array.isArray(res)
      ? res
      : res && typeof res === 'object' && Array.isArray((res as { agents?: AgentRecord[] }).agents)
        ? (res as { agents: AgentRecord[] }).agents
        : [];
    setAgents(normalized);
  }, []);

  useEffect(() => {
    loadAgents().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل العقول'));
  }, [loadAgents]);

  useAutonomousSync(loadAgents);

  const openAgent = async (agent: AgentRecord) => {
    setSelectedAgent(agent);
    setInspectorTab(0);
    setAiOutput(null);
    setError(null);
    try {
      const res = await apiRequest<AgentDetailPayload>(`/api/agents/${agent.id}`);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل ملف الوحدة');
    }
  };

  const runAgentAi = async () => {
    if (!selectedAgent) return;
    setRunningAi(true);
    setError(null);
    try {
      const res = await apiRequest<{ text: string }>(`/api/agents/${selectedAgent.id}/run`, {
        method: 'POST',
        body: JSON.stringify({ prompt: aiPrompt }),
      });
      setAiOutput(res.text);
      await loadAgents();
      const updated = await apiRequest<AgentDetailPayload>(`/api/agents/${selectedAgent.id}`);
      setDetail(updated);
      setSelectedAgent(updated.agent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تشغيل الوحدة');
    } finally {
      setRunningAi(false);
    }
  };

  const safeAgents = Array.isArray(agents) ? agents : [];
  const ceo = safeAgents.find((a) => a.id === 'CEO-001');
  const managers = safeAgents.filter((a) => a.tier === 'DIRECTOR');
  const specialists = safeAgents.filter((a) => a.tier === 'SPECIALIST');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">غرفة العقول العشرين والشبكة العصبية</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            تصور فعلي للهيكل المؤسسي من CEO-001 إلى المديرين الأربعة والوحدات الخمس عشرة بحالاتها المثبتة فقط.
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-[#292E38] bg-[#11141B] p-1">
          <button
            type="button"
            onClick={() => setViewMode('3d')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
              viewMode === '3d' ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'
            }`}
          >
            الشبكة العصبية 3D
          </button>
          <button
            type="button"
            onClick={() => setViewMode('2d')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
              viewMode === '2d' ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'
            }`}
          >
            الشجرة التنظيمية 2D
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>
      )}

      {viewMode === '3d' ? (
        <ThreeNeuralNetwork
          agents={agents}
          selectedAgentId={selectedAgent?.id ?? null}
          onSelectAgent={openAgent}
          onSwitchTo2D={() => setViewMode('2d')}
        />
      ) : (
        /* 2D Interactive Organizational Tree */
        <div className="luxury-surface space-y-6 rounded-2xl p-6">
          {ceo && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => openAgent(ceo)}
                className="w-full max-w-sm rounded-xl border border-[#D4AF37] bg-[#08090D] p-4 text-center hover:bg-[#151922]"
              >
                <div className="font-en text-xs font-bold text-[#F4D675]">{ceo.id} · {ceo.status}</div>
                <div className="mt-1 text-sm font-bold text-[#F5F5F5]">{ceo.name_ar}</div>
              </button>
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {managers.map((m) => (
              <div key={m.id} className="space-y-2 rounded-xl border border-[#292E38] bg-[#08090D] p-3">
                <button
                  type="button"
                  onClick={() => openAgent(m)}
                  className="w-full rounded-lg border border-[#D4AF37]/30 bg-[#151922] p-3 text-right hover:border-[#D4AF37]"
                >
                  <div className="font-en text-xs font-bold text-[#D4AF37]">{m.id} · {m.status}</div>
                  <div className="mt-1 text-sm font-bold text-[#F5F5F5]">{m.name_ar}</div>
                </button>
                <div className="space-y-1.5 pr-2">
                  {specialists
                    .filter((s) => s.supervisor_id === m.id)
                    .map((emp) => (
                      <button
                        key={emp.id}
                        type="button"
                        onClick={() => openAgent(emp)}
                        className="flex w-full items-center justify-between rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-right text-xs hover:border-[#D4AF37]/50"
                      >
                        <span className="truncate font-medium text-[#F5F5F5]">
                          <span className="font-en text-[#9298A5]">{emp.id}</span> · {emp.name_ar}
                        </span>
                        <span className="font-en text-[10px] text-[#9298A5]">{emp.status}</span>
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 20 Agent Cards Grid */}
      <section>
        <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">بطاقات الوحدات العشرين</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => openAgent(a)}
              className="luxury-surface flex flex-col justify-between rounded-xl p-4 text-right transition-colors hover:border-[#D4AF37]/60"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-en text-xs font-bold text-[#F4D675]">
                    <Bot className="h-4 w-4 text-[#D4AF37]" />
                    {a.id}
                  </span>
                  <span
                    className={`font-en text-[11px] font-bold ${
                      a.status === 'ACTIVE'
                        ? 'text-[#20B486]'
                        : a.status === 'ERROR'
                          ? 'text-[#E34D59]'
                          : a.status === 'NOT_CONNECTED'
                            ? 'text-[#9298A5]'
                            : 'text-[#F2A93B]'
                    }`}
                  >
                    {a.status}
                  </span>
                </div>
                <div className="mt-2 text-sm font-bold text-[#F5F5F5]">{a.name_ar}</div>
                <div className="font-en mt-0.5 text-[11px] text-[#9298A5]">{a.role_title}</div>
              </div>
              <div className="mt-4 space-y-1 border-t border-[#292E38] pt-3 text-[11px] text-[#9298A5]">
                <div>المشرف: <span className="font-en text-[#F5F5F5]">{a.supervisor_id || 'TOP_COMMAND'}</span></div>
                <div>الاستقلالية: <span className="font-en text-[#D4AF37]">{a.independence_level || 'PARTIALLY INDEPENDENT'}</span></div>
                <div>المهام: <span className="font-mono-num text-[#F5F5F5]">{a.task_count}</span> · معدل الأخطاء: {a.error_rate ?? 'غير مقاس'}</div>
                <div className="truncate">آخر مهمة: {a.last_task || 'لا توجد مهمة منفذة'}</div>
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 9-Tab Agent Inspector Modal */}
      {selectedAgent && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#D4AF37]/40 bg-[#11141B]">
            <div className="flex items-center justify-between border-b border-[#292E38] px-6 py-4">
              <div>
                <div className="font-en text-xs font-bold text-[#D4AF37]">
                  {selectedAgent.id} · {selectedAgent.tier} · {selectedAgent.status}
                </div>
                <h3 className="text-lg font-bold text-[#F5F5F5]">{selectedAgent.name_ar}</h3>
              </div>
              <div className="flex items-center gap-2">
                {onNavigate && AGENT_PAGE_MAP[selectedAgent.id] && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = AGENT_PAGE_MAP[selectedAgent.id];
                      setSelectedAgent(null);
                      onNavigate(target);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4AF37]/40 bg-[#D4AF37]/15 px-3 py-1.5 text-xs font-semibold text-[#F4D675] hover:bg-[#D4AF37]/25"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>فتح صفحة الوحدة</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedAgent(null)}
                  className="rounded-lg border border-[#292E38] p-2 text-[#9298A5] hover:text-[#F5F5F5]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex gap-1 overflow-x-auto border-b border-[#292E38] bg-[#08090D] px-4 py-2">
              {INSPECTOR_TABS.map((label, idx) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setInspectorTab(idx)}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                    inspectorTab === idx ? 'bg-[#D4AF37] text-[#08090D] font-bold' : 'text-[#9298A5]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6 text-sm">
              {inspectorTab === 0 && (
                <div className="space-y-3">
                  <div className="text-xs text-[#9298A5]">الاسم الإنجليزي: <span className="font-en text-[#F5F5F5]">{selectedAgent.name_en}</span></div>
                  <div className="text-xs text-[#9298A5]">المسمى: <span className="font-en text-[#F5F5F5]">{selectedAgent.role_title}</span></div>
                  <div className="text-xs text-[#9298A5]">المدير المسؤول: <span className="font-en text-[#F4D675]">{selectedAgent.supervisor_id || 'CEO-001'}</span></div>
                  <div className="text-xs text-[#9298A5]">مستوى الاستقلالية: <span className="font-en text-[#20B486]">{selectedAgent.independence_level || 'PARTIALLY INDEPENDENT'}</span></div>
                  <div className="rounded-xl border border-[#292E38] bg-[#08090D] p-4">
                    <div className="mb-2 text-xs font-bold text-[#D4AF37]">تشغيل الوحدة فعلياً عبر خادم Gemini AI</div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        value={aiPrompt}
                        onChange={(e) => setAiPrompt(e.target.value)}
                        placeholder="أدخل أمراً تنفيذياً أو اتركه فارغاً للتقييم الافتراضي..."
                        className="flex-1 rounded-lg border border-[#292E38] bg-[#11141B] px-3 py-2 text-xs text-[#F5F5F5]"
                      />
                      <button
                        type="button"
                        onClick={runAgentAi}
                        disabled={runningAi}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#D4AF37] px-4 py-2 text-xs font-bold text-[#08090D]"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{runningAi ? 'جارٍ التشغيل...' : 'تشغيل الوحدة'}</span>
                      </button>
                    </div>
                    {aiOutput && (
                      <div className="mt-3 whitespace-pre-wrap rounded-lg border border-[#292E38] bg-[#11141B] p-3 text-xs leading-relaxed text-[#F5F5F5]">
                        {aiOutput}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {inspectorTab === 1 && (
                <ul className="list-disc space-y-2 pr-5 text-xs text-[#F5F5F5]">
                  {safeJsonArray(selectedAgent.responsibilities_json).map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}

              {inspectorTab === 2 && (
                <div className="flex flex-wrap gap-2">
                  {safeJsonArray(selectedAgent.permissions_json).map((p) => (
                    <span key={p} className="font-en rounded border border-[#D4AF37]/30 bg-[#08090D] px-3 py-1.5 text-xs text-[#F4D675]">
                      {p}
                    </span>
                  ))}
                </div>
              )}

              {inspectorTab === 3 && (
                <div className="space-y-2">
                  {detail?.tasks.length ? (
                    detail.tasks.map((t) => (
                      <div key={t.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                        {t.id} · {t.title} · <span className="font-en text-[#F4D675]">{t.status}</span>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#9298A5]">لا توجد مهام مسندة لهذه الوحدة بعد.</p>
                  )}
                </div>
              )}

              {inspectorTab === 4 && (
                <div className="space-y-2">
                  {detail?.reports.length ? (
                    detail.reports.map((r) => (
                      <div key={r.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                        <div className="font-en text-[#D4AF37]">{r.id}</div>
                        <div className="mt-1 text-[#F5F5F5]">{r.summary}</div>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#9298A5]">لم تُصدر تقارير من هذه الوحدة بعد.</p>
                  )}
                </div>
              )}

              {inspectorTab === 5 && (
                <div className="space-y-2">
                  {detail?.memory.length ? (
                    detail.memory.map((m) => (
                      <div key={m.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs">
                        {m.category} · {m.title}
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#9298A5]">لا توجد سجلات ذاكرة مرتبطة بهذه الوحدة.</p>
                  )}
                </div>
              )}

              {inspectorTab === 6 && (
                <div className="space-y-2">
                  {detail?.errors.length ? (
                    detail.errors.map((e) => (
                      <div key={e.id} className="rounded-lg border border-[#E34D59]/30 bg-[#08090D] p-3 text-xs text-[#E34D59]">
                        {e.severity} · {e.title}
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#20B486]">سجل الأخطاء نظيف.</p>
                  )}
                </div>
              )}

              {inspectorTab === 7 && (
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                    المهام المنفذة: <span className="font-mono-num font-bold text-[#F4D675]">{selectedAgent.task_count}</span>
                  </div>
                  <div className="rounded-lg border border-[#292E38] bg-[#08090D] p-3">
                    معدل الأخطاء الفعلي: {selectedAgent.error_rate ?? 'غير متوفر بعد'}
                  </div>
                </div>
              )}

              {inspectorTab === 8 && (
                <div className="space-y-2">
                  {detail?.backtests.length ? (
                    detail.backtests.map((b) => (
                      <div key={b.id} className="rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs" dir="ltr">
                        {b.id} · {b.test_type} · Net: ${b.net_profit} · WinRate: {b.win_rate}%
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#9298A5]">لم يتم تشغيل اختبارات كمية بعد.</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
