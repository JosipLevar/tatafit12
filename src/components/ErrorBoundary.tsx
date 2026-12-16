import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Neočekivana greška u aplikaciji.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('TataFit ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      let friendlyNote = 'Došlo je do neočekivane poteškoće pri sinkronizaciji ili prikazu.';
      if (this.state.errorMessage.includes('Quota exceeded')) {
        friendlyNote =
          'Dosegnuto je dnevno besplatno ograničenje cloud baze podataka (resetira se sutra). Tvoji podaci su sigurno spremljeni lokalno.';
      } else if (this.state.errorMessage.includes('Missing or insufficient permissions')) {
        friendlyNote =
          'Cloud sinkronizacija je zatražila ponovnu prijavu zbog sigurnosnih ovlasti. Osvježi stranicu i prijavi se s Google računom.';
      }

      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4 text-center shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-extrabold text-white">Kratki prekid u TataFitu</h2>
            <p className="text-xs text-slate-300 leading-relaxed">{friendlyNote}</p>
            <button
              onClick={() => window.location.reload()}
              className="w-full py-3 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Osvježi aplikaciju</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
