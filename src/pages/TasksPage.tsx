import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquare, Plus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

interface TaskRow {
  id: string;
  title: string;
  assigned_agent_id: string;
  supervisor_id: string;
  priority: string;
  deadline: string;
  status: string;
  verification_status: string;
  acceptance_criteria: string;
}

interface AgentMessageRow {
  id: string;
  sender_id: string;
  receiver_id: string;
  task_id: string | null;
  subject: string;
  body: string;
  report_id: string | null;
  status: string;
  protocol_json?: string | null;
  sent_at: string;
  received_at: string | null;
}

export const TasksPage: React.FC = () => {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [messages, setMessages] = useState<AgentMessageRow[]>([]);
  const [agents, setAgents] = useState<Array<{ id: string; name_ar: string }>>([]);
  const [tab, setTab] = useState<'tasks' | 'messages'>('tasks');
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    title: '',
    assignedAgentId: 'MGR-001',
    priority: 'HIGH',
    deadline: new Date(Date.now() + 86400000).toISOString().slice(0, 16),
    acceptanceCriteria: '',
    idempotencyKey: '',
  });

  const loadAll = useCallback(async () => {
    const [tm, ag] = await Promise.all([
      apiRequest<{ tasks: TaskRow[]; messages: AgentMessageRow[] }>('/api/tasks'),
      apiRequest<Array<{ id: string; name_ar: string }>>('/api/agents'),
    ]);
    setTasks(tm.tasks);
    setMessages(tm.messages);
    setAgents(ag);
  }, []);

  useEffect(() => {
    loadAll().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل المهام'));
  }, [loadAll]);

  useAutonomousSync(loadAll);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setForm({ ...form, title: '', acceptanceCriteria: '', idempotencyKey: '' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء المهمة');
    }
  };

  const handleStatusChange = async (id: string, status: string) => {
    try {
      await apiRequest(`/api/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث المهمة');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">غرفة المهام والتواصل المؤسسي</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            إسناد المهام بمعايير قبول واضحة، وسجل رسائل فعلي بين الوحدات بدون رسائل تخيلية.
          </p>
        </div>
        <div className="flex rounded-lg border border-[#292E38] bg-[#11141B] p-1 text-xs">
          <button
            type="button"
            onClick={() => setTab('tasks')}
            className={`rounded-md px-3 py-1.5 font-semibold ${tab === 'tasks' ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'}`}
          >
            قائمة المهام ({tasks.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('messages')}
            className={`font-en rounded-md px-3 py-1.5 font-semibold ${tab === 'messages' ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'}`}
          >
            AGENT MESSAGES ({messages.length})
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}

      {tab === 'tasks' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleCreate} className="luxury-surface space-y-3 rounded-2xl p-5 lg:col-span-4">
            <div className="flex items-center gap-2 text-sm font-bold text-[#F5F5F5]">
              <Plus className="h-4 w-4 text-[#D4AF37]" />
              <span>إنشاء مهمة جديدة</span>
            </div>
            <input
              type="text"
              required
              placeholder="عنوان المهمة"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
            />
            <select
              value={form.assignedAgentId}
              onChange={(e) => setForm({ ...form, assignedAgentId: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.id} — {a.name_ar}</option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
                className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
              >
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
              <input
                type="datetime-local"
                dir="ltr"
                value={form.deadline}
                onChange={(e) => setForm({ ...form, deadline: e.target.value })}
                className="font-mono-num rounded-lg border border-[#292E38] bg-[#08090D] px-2 py-2 text-[11px] text-[#F5F5F5]"
              />
            </div>
            <input
              type="text"
              dir="ltr"
              placeholder="Idempotency Key (اختياري لمنع التكرار)"
              value={form.idempotencyKey}
              onChange={(e) => setForm({ ...form, idempotencyKey: e.target.value })}
              className="font-mono-num w-full rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-xs text-[#F5F5F5]"
            />
            <textarea
              rows={3}
              required
              placeholder="معايير القبول والتحقق..."
              value={form.acceptanceCriteria}
              onChange={(e) => setForm({ ...form, acceptanceCriteria: e.target.value })}
              className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-xs text-[#F5F5F5]"
            />
            <button type="submit" className="w-full rounded-lg bg-[#D4AF37] px-4 py-2.5 text-xs font-bold text-[#08090D]">
              حفظ وإرسال المهمة
            </button>
          </form>

          <div className="luxury-surface rounded-2xl p-5 lg:col-span-8">
            <h2 className="mb-3 text-base font-bold text-[#F5F5F5]">سجل المهام المؤسسية</h2>
            {tasks.length === 0 ? (
              <p className="py-10 text-center text-xs text-[#9298A5]">لا توجد مهام مسجلة حالياً.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-[#292E38] text-[#9298A5]">
                    <tr>
                      <th className="py-2">Task ID</th>
                      <th className="py-2">Title</th>
                      <th className="py-2">Agent / Sup</th>
                      <th className="py-2">Priority</th>
                      <th className="py-2">Status</th>
                      <th className="py-2">Verification</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#292E38]">
                    {tasks.map((t) => (
                      <tr key={t.id}>
                        <td className="font-mono-num py-2.5 text-[#F4D675]">{t.id}</td>
                        <td className="py-2.5 font-medium text-[#F5F5F5]">{t.title}</td>
                        <td className="font-en py-2.5">{t.assigned_agent_id} / {t.supervisor_id}</td>
                        <td className="font-en py-2.5">{t.priority}</td>
                        <td className="py-2.5">
                          <select
                            value={t.status}
                            onChange={(e) => handleStatusChange(t.id, e.target.value)}
                            className="font-en rounded border border-[#292E38] bg-[#08090D] px-2 py-1 text-[11px] text-[#F5F5F5]"
                          >
                            <option value="CREATED">CREATED</option>
                            <option value="ASSIGNED">ASSIGNED</option>
                            <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
                            <option value="IN_PROGRESS">IN_PROGRESS</option>
                            <option value="WAITING">WAITING</option>
                            <option value="WAITING_REVIEW">WAITING_REVIEW</option>
                            <option value="VERIFICATION_PENDING">VERIFICATION_PENDING</option>
                            <option value="REWORK_REQUIRED">REWORK_REQUIRED</option>
                            <option value="COMPLETED">COMPLETED</option>
                            <option value="VERIFIED">VERIFIED</option>
                            <option value="REJECTED">REJECTED</option>
                            <option value="FAILED">FAILED</option>
                            <option value="BLOCKED">BLOCKED</option>
                          </select>
                        </td>
                        <td className="font-en py-2.5 text-[#9298A5]">{t.verification_status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="luxury-surface rounded-2xl p-6">
          <div className="mb-4 flex items-center gap-2 text-base font-bold text-[#F5F5F5]">
            <MessageSquare className="h-4 w-4 text-[#D4AF37]" />
            <span className="font-en">AGENT MESSAGES LOG</span>
          </div>
          {messages.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#9298A5]">لا توجد رسائل موثقة بين الوحدات حتى الآن.</p>
          ) : (
            <div className="space-y-3">
              {messages.map((m) => (
                <div key={m.id} className="rounded-xl border border-[#292E38] bg-[#08090D] p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-en font-bold text-[#F4D675]">
                      {m.sender_id} → {m.receiver_id} {m.task_id ? `· ${m.task_id}` : ''}
                    </span>
                    <span className="font-mono-num text-[#9298A5]">
                      {new Date(m.sent_at).toLocaleString('en-GB')} · {m.status}
                    </span>
                  </div>
                  <div className="mt-1 font-semibold text-[#F5F5F5]">{m.subject}</div>
                  <div className="mt-1 whitespace-pre-wrap text-[#9298A5]">{m.body}</div>
                  {m.protocol_json && (
                    <div className="font-mono-num mt-2 rounded border border-[#292E38] bg-[#11141B] p-2 text-[10px] text-[#9298A5]" dir="ltr">
                      Protocol 17-Fields Active · Correlation: {m.task_id || m.id}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
