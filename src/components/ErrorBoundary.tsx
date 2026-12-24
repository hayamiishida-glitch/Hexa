import React from 'react';
import { AlertTriangle, Download, RefreshCw, ChevronDown, ChevronUp, Check } from 'lucide-react';
import {
  appendCrashLog,
  downloadProjectBackupJson,
  getRegisteredEmergencyProject,
  loadRecoverySnapshot,
  saveRecoverySnapshot,
} from '../utils/crashRecovery';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack: string;
  savedSnapshot: boolean;
  showDetails: boolean;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    errorStack: '',
    savedSnapshot: false,
    showDetails: false,
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
      errorStack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const message = error?.message || 'Unknown render error';
    const stack = [error?.stack || '', info?.componentStack || ''].filter(Boolean).join('\n');
    appendCrashLog('react', message, stack);
    const liveProject = getRegisteredEmergencyProject();
    let saved = false;
    if (liveProject) {
      saved = saveRecoverySnapshot(liveProject, 'crash', message);
    }
    this.setState({ savedSnapshot: saved });
  }

  handleDownloadBackup = () => {
    const project = getRegisteredEmergencyProject() || loadRecoverySnapshot()?.project;
    if (project) {
      downloadProjectBackupJson(project, 'crash-backup');
    }
  };

  handleCopyDetails = () => {
    const text = `HEXA Crash Report\n${new Date().toISOString()}\n${this.state.errorMessage}\n\n${this.state.errorStack}`;
    navigator.clipboard?.writeText(text).then(
      () => {
        this.setState({ copied: true });
        window.setTimeout(() => this.setState({ copied: false }), 1600);
      },
      () => {}
    );
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const hasBackup = Boolean(getRegisteredEmergencyProject() || loadRecoverySnapshot());

    return (
      <div
        className="fixed inset-0 flex items-center justify-center p-6 select-none"
        style={{ backgroundColor: '#0e1014', color: '#f2f4f8' }}
      >
        <div
          className="w-full max-w-[500px] rounded-xl border p-7 space-y-5"
          style={{
            backgroundColor: '#15181e',
            borderColor: '#2a303b',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
          }}
        >
          <div className="flex items-start gap-3.5">
            <div
              className="p-2.5 rounded-lg shrink-0"
              style={{ backgroundColor: 'rgba(239, 75, 83, 0.14)', color: '#f28b90' }}
            >
              <AlertTriangle size={20} />
            </div>
            <div className="space-y-1 min-w-0">
              <h1 className="text-[18px] font-bold tracking-tight">HEXA ran into an error</h1>
              <p className="text-[12.5px] leading-relaxed" style={{ color: '#9aa3b2' }}>
                {this.state.savedSnapshot
                  ? 'Your current session was automatically saved before closing. Reload to recover your project right where you left off.'
                  : 'Reload HEXA to restore the workspace. You can also download the last saved recovery backup below.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 h-9 rounded-md text-[12.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-90"
              style={{ backgroundColor: '#32a8c2', color: '#061418' }}
            >
              <RefreshCw size={13} />
              <span>Reload &amp; Recover</span>
            </button>
            {hasBackup && (
              <button
                type="button"
                onClick={this.handleDownloadBackup}
                className="h-9 px-3.5 rounded-md border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer hover:bg-white/5"
                style={{ borderColor: '#2a303b', color: '#d7dce5' }}
              >
                <Download size={13} />
                <span>Download Backup</span>
              </button>
            )}
          </div>

          <div className="border-t pt-3 space-y-2" style={{ borderColor: '#232833' }}>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => this.setState((s) => ({ showDetails: !s.showDetails }))}
                className="flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                style={{ color: '#8f98a8' }}
              >
                {this.state.showDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>Technical details</span>
              </button>
              <button
                type="button"
                onClick={this.handleCopyDetails}
                className="flex items-center gap-1 text-[11px] cursor-pointer hover:underline"
                style={{ color: '#8f98a8' }}
              >
                {this.state.copied && <Check size={11} style={{ color: '#34b37e' }} />}
                <span>{this.state.copied ? 'Copied' : 'Copy report'}</span>
              </button>
            </div>
            {this.state.showDetails && (
              <pre
                className="max-h-36 overflow-auto rounded-md border p-2.5 text-[10.5px] font-mono whitespace-pre-wrap break-all"
                style={{
                  backgroundColor: '#0f1217',
                  borderColor: '#232833',
                  color: '#a9b2c2',
                }}
              >
                {this.state.errorMessage}
                {this.state.errorStack ? `\n\n${this.state.errorStack}` : ''}
              </pre>
            )}
          </div>
        </div>
      </div>
    );
  }
}
