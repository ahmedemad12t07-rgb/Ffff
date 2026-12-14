import React, { useCallback, useEffect, useState } from 'react';
import { Download, Plus, Search } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAutonomousSync } from '../lib/useAutonomousSync';

const MEMORY_CATEGORIES = [
  'ALL',
  'EXECUTIVE MEMORY',
  'AGENT MEMORY',
  'MARKET MEMORY',
  'STRATEGY MEMORY',
  'RISK MEMORY',
  'ERROR MEMORY',
  'PERFORMANCE MEMORY',
  'DECISION MEMORY',
  'AUDIT MEMORY',
  'VERSION MEMORY',
] as const;

interface MemoryRow {
  id: string;
  category: string;
  title: string;
  content: string;
  source: string;
  verification_score: number;
  version: number;
  created_by: string;
  created_at: string;
}

export const MemoryPage: React.FC = () => {
  const [records, setRecords] = useState<MemoryRow[]>([]);
  const [category, setCategory] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({
    category: 'EXECUTIVE MEMORY',
    title: '',
    content: '',
    source: 'Internal Institution',
    verificationScore: 90,
  });
  const [error, setError] = useState<string | null>(null);

  const loadMemory = useCallback(async () => {
    const params = new URLSearchParams();
    if (category !== 'ALL') params.set('category', category);
    if (search.trim()) params.set('q', search.trim());
    const res = await apiRequest<MemoryRow[]>(`/api/memory?${params.toString()}`);
    setRecords(res);
  }, [category, search]);

  useEffect(() => {
    loadMemory().catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل الذاكرة'));
  }, [loadMemory]);

  useAutonomousSync(loadMemory);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/memory', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setShowAdd(false);
      setForm({ ...form, title: '', content: '' });
      await loadMemory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ السجل');
    }
  };

  const handleExportCsv = () => {
    const header = 'id,category,title,source,verification_score,version,created_by,created_at\n';
    const rows = records
      .map((r) =>
        [r.id, r.category, `"${r.title.replace(/"/g, '""')}"`, r.source, r.verification_score, r.version, r.created_by, r.created_at].join(',')
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `supreme_gold_memory_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-[#F5F5F5]">غرفة الذاكرة المؤسسية</h1>
          <p className="mt-1 text-xs text-[#9298A5]">
            أرشفة المعرفة والقرارات والتقارير مع درجة التحقق والمصدر والإصدارات دون السماح بطمس سجلات التدقيق.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-3.5 py-2 text-xs font-semibold text-[#F5F5F5]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>تصدير CSV</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#D4AF37] px-3.5 py-2 text-xs font-bold text-[#08090D]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>إضافة سجل ذاكرة</span>
          </button>
        </div>
      </div>

      {error && <div className="rounded-xl border border-[#E34D59]/40 bg-[#E34D59]/10 px-4 py-3 text-xs text-[#E34D59]">{error}</div>}

      {/* Search & Category Tabs */}
      <div className="space-y-3 rounded-2xl border border-[#292E38] bg-[#11141B] p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 right-3 h-4 w-4 text-[#9298A5]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="البحث في العناوين والمحتوى والمصادر..."
            className="w-full rounded-lg border border-[#292E38] bg-[#08090D] py-2 pr-10 pl-4 text-xs text-[#F5F5F5]"
          />
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {MEMORY_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              className={`font-en whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-semibold ${
                category === c ? 'bg-[#D4AF37] text-[#08090D]' : 'bg-[#08090D] text-[#9298A5]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {showAdd && (
        <form onSubmit={handleAdd} className="luxury-surface space-y-3 rounded-2xl p-5 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              className="font-en rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            >
              {MEMORY_CATEGORIES.filter((c) => c !== 'ALL').map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input
              type="text"
              required
              placeholder="العنوان"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            />
            <input
              type="text"
              required
              placeholder="مصدر المعلومة"
              value={form.source}
              onChange={(e) => setForm({ ...form, source: e.target.value })}
              className="rounded-lg border border-[#292E38] bg-[#08090D] px-3 py-2 text-[#F5F5F5]"
            />
          </div>
          <textarea
            rows={3}
            required
            placeholder="محتوى السجل المؤسسي..."
            value={form.content}
            onChange={(e) => setForm({ ...form, content: e.target.value })}
            className="w-full rounded-lg border border-[#292E38] bg-[#08090D] p-3 text-[#F5F5F5]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowAdd(false)} className="rounded border border-[#292E38] px-4 py-2 text-[#9298A5]">
              إلغاء
            </button>
            <button type="submit" className="rounded bg-[#D4AF37] px-4 py-2 font-bold text-[#08090D]">
              حفظ السجل
            </button>
          </div>
        </form>
      )}

      {/* Records List */}
      <div className="space-y-3">
        {records.length === 0 ? (
          <div className="luxury-surface rounded-2xl p-10 text-center text-xs text-[#9298A5]">
            لا توجد سجلات ذاكرة مطابقة للتصفية الحالية.
          </div>
        ) : (
          records.map((r) => (
            <div key={r.id} className="luxury-surface rounded-xl p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-en font-bold text-[#F4D675]">
                  {r.category} · {r.id} · v{r.version}
                </span>
                <span className="font-en text-[#9298A5]">
                  Verification: {r.verification_score}% · Source: {r.source}
                </span>
              </div>
              <div className="mt-1.5 text-sm font-bold text-[#F5F5F5]">{r.title}</div>
              <div className="mt-1 leading-relaxed text-[#9298A5]">{r.content}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
