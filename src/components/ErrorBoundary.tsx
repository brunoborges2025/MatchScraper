import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Erro inesperado ao renderizar o aplicativo.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let friendly = 'Ocorreu um erro de permissão ou comunicação com o banco de dados na nuvem.';
      if (this.state.message.includes('permission')) {
        friendly =
          'Permissão recusada pelo Firestore. Verifique se você entrou com uma conta Google verificada.';
      }
      return (
        <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-border rounded-2xl p-6 space-y-4 shadow-[0_2px_8px_rgba(16,24,40,0.04)]">
            <div className="w-10 h-10 rounded-xl bg-danger-soft border border-danger-border text-danger inline-flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-bold tracking-[-0.02em] text-text-primary">
                Não foi possível carregar o painel
              </h1>
              <p className="text-sm text-text-secondary leading-relaxed">{friendly}</p>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[40px] rounded-[9px] bg-ink hover:bg-ink-hover text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Recarregar aplicativo</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
