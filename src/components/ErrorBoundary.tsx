import {Component, type ErrorInfo, type ReactNode} from 'react';
import {AlertOctagon, Download, RotateCcw, Trash2} from 'lucide-react';
import {clearGraphFromIdb} from '../store/idbPersistence';
import {useArchStore} from '../store/useArchStore';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  exportedNotice: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    exportedNotice: null,
  };

  public static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {hasError: true, error, exportedNotice: null};
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    // Keep minimal diagnostic visibility in browser devtools only
    console.error('[ArchBoard ErrorBoundary]', error, info.componentStack);
  }

  private handleRescueExport = () => {
    try {
      const state = useArchStore.getState();
      const json = state.exportJson();
      const targetName = state.projectName.endsWith('.json')
        ? `rescue-${state.projectName}`
        : `rescue-${state.projectName}.arch.json`;
      const blob = new Blob([json], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = targetName;
      a.click();
      URL.revokeObjectURL(url);
      this.setState({exportedNotice: `已尝试导出抢救快照：${targetName}`});
    } catch (err) {
      this.setState({
        exportedNotice: `抢救导出失败：${err instanceof Error ? err.message : '未知错误'}`,
      });
    }
  };

  private handleResetBoundary = () => {
    this.setState({hasError: false, error: null, exportedNotice: null});
  };

  private handleClearAndReload = async () => {
    await clearGraphFromIdb();
    window.location.reload();
  };

  public render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="flex min-h-screen w-screen items-center justify-center bg-[#f7f8fa] p-6 text-slate-900 dark:bg-[#0b111a] dark:text-slate-100"
      >
        <div className="w-full max-w-lg rounded-2xl border border-rose-200 bg-white p-6 shadow-xl dark:border-rose-900/60 dark:bg-[#111a27]">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
              <AlertOctagon className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="text-[16px] font-semibold tracking-tight text-slate-950 dark:text-white">
                工作台渲染遇到意外错误
              </h1>
              <p className="mt-1 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
                为保护当前数据，已拦截异常界面。你可以先导出当前工程快照，再尝试恢复或重置本地缓存。
              </p>
            </div>
          </div>

          {this.state.error && (
            <details className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-700 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-300">
              <summary className="cursor-pointer font-medium select-none">查看错误摘要</summary>
              <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-rose-700 dark:text-rose-300">
                {this.state.error.message || String(this.state.error)}
              </pre>
            </details>
          )}

          {this.state.exportedNotice && (
            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              {this.state.exportedNotice}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={this.handleRescueExport}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <Download className="h-3.5 w-3.5" />
              导出抢救快照 (JSON)
            </button>

            <button
              type="button"
              onClick={this.handleResetBoundary}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              尝试恢复
            </button>

            <button
              type="button"
              onClick={() => void this.handleClearAndReload()}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空本地缓存并刷新
            </button>
          </div>
        </div>
      </div>
    );
  }
}
