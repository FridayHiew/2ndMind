import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let readable = error.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
      if (parsed.error) {
        readable = `Database ${parsed.operationType || 'operation'} failed${parsed.path ? ` (${parsed.path})` : ''}: ${parsed.error}`;
      }
    } catch {
      // keep raw message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error): void {
    console.error('ErrorBoundary caught error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#FAF9F6] text-[#1A1918] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-[#E5E2DC] rounded-xl p-8">
            <h1 className="font-editorial text-2xl font-semibold text-[#1A1918] mb-3">
              Something interrupted the workspace
            </h1>
            <p className="text-sm text-[#5E5B56] leading-relaxed mb-6 break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 text-sm font-medium text-white bg-[#1B4332] hover:bg-[#2D6A4F] rounded-lg transition-colors whitespace-nowrap"
            >
              Reload KnowledgeBot
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
