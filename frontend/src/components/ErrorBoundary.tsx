import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State { hasError: boolean }

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Application error:', error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="boot-screen" role="alert">
        <div className="error-boundary-card">
          <h2>Something went wrong</h2>
          <p>We ran into an unexpected issue displaying this page. Reload to continue.</p>
          <button className="primary-action" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
        </div>
      </div>
    );
  }
}
