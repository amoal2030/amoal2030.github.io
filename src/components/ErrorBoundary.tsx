import React from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = 'حدث خطأ غير متوقع أثناء تشغيل المتجر.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string; path?: string };
      if (parsed && parsed.error) {
        readable = `تعذر إتمام العملية (${parsed.path || 'Firestore'}): ${parsed.error}`;
      }
    } catch {
      if (error.message) readable = error.message;
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('MATE PAGE ErrorBoundary:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen chessboard-bg flex items-center justify-center p-4 text-[#F5F0E6]">
          <div className="max-w-md w-full glass-card rounded-2xl border border-[#D94E28]/45 p-6 text-center space-y-4">
            <div className="mx-auto h-11 w-11 rounded-xl bg-[#D94E28]/15 border border-[#D94E28]/40 flex items-center justify-center text-[#F5A894]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <h1 className="font-amiri text-2xl font-bold text-[#F5F0E6]">
              تعذر عرض هذه الصفحة مؤقتًا
            </h1>
            <p className="text-xs leading-relaxed text-[#B8B0A0] break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#D94E28] hover:bg-[#E55C36] px-5 py-2.5 text-xs font-bold text-[#F5F0E6] cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              إعادة تحميل الصفحة
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
