import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class Emp004ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(err: Error): State {
    return { hasError: true, message: err.message || 'خطأ غير متوقع في واجهة EMP-004' };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="rounded-xl border border-[#E34D59]/40 bg-[#11141B] p-6 text-right">
          <div className="flex items-center gap-2 text-sm font-bold text-[#E34D59]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>تعذر عرض وحدة EMP-004 TITAN SUPREME</span>
          </div>
          <p className="mt-2 font-mono text-xs text-[#9298A5]" dir="ltr">
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#D4AF37]/40 bg-[#151922] px-4 py-2 text-xs font-semibold text-[#F4D675] hover:bg-[#1C222D]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
