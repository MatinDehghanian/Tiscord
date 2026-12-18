import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  description?: string;
  resetKey?: string | number | null;
  showReload?: boolean;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
  retryCount: number;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    retryCount: 0,
  };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return {
      error: error instanceof Error ? error : new Error(String(error ?? "Unknown rendering error")),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[ErrorBoundary] Render error caught:", error, info.componentStack);
    if (typeof window !== "undefined") {
      const bridge = (window as { __TAURI__?: { core?: { invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } } }).__TAURI__;
      if (bridge?.core?.invoke) {
        const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "Unknown error");
        void bridge.core.invoke("diagnostics_log", { level: "ERROR", message: `[ErrorBoundary] ${msg}` }).catch(() => {});
      }
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState((prev) => ({ error: null, retryCount: prev.retryCount + 1 }));
    }
  }

  handleRetry = () => {
    this.props.onReset?.();
    this.setState((prev) => ({ error: null, retryCount: prev.retryCount + 1 }));
  };

  render() {
    const { error, retryCount } = this.state;
    if (!error) {
      return <div key={retryCount} style={{ display: "contents" }}>{this.props.children}</div>;
    }

    const title = this.props.title ?? "Something went wrong";
    const description =
      this.props.description ??
      "This view ran into an unexpected error. Your session is still intact — you can try rendering it again.";

    return (
      <div
        role="alert"
        className="error-boundary-fallback"
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
          padding: "32px 24px",
          margin: "auto",
          maxWidth: "460px",
          width: "100%",
          textAlign: "center",
          color: "var(--txt, #e6e8ec)",
        }}
      >
        <div
          style={{
            width: "44px",
            height: "44px",
            borderRadius: "50%",
            display: "grid",
            placeItems: "center",
            background: "rgba(239, 68, 68, 0.14)",
            color: "#f87171",
            fontWeight: 700,
            fontSize: "20px",
          }}
          aria-hidden="true"
        >
          !
        </div>
        <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 600 }}>{title}</h3>
        <p style={{ margin: 0, fontSize: "13px", lineHeight: 1.5, color: "var(--mut, #9aa4b2)" }}>
          {description}
        </p>
        {error.message && (
          <code
            style={{
              display: "block",
              maxWidth: "100%",
              padding: "8px 10px",
              borderRadius: "8px",
              fontSize: "12px",
              background: "rgba(0, 0, 0, 0.28)",
              border: "1px solid var(--border, rgba(255,255,255,0.08))",
              color: "#fca5a5",
              wordBreak: "break-word",
            }}
          >
            {error.message}
          </code>
        )}
        <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={this.handleRetry}
          >
            Try again
          </button>
          {this.props.showReload && (
            <button
              type="button"
              className="ui-btn ui-btn-secondary"
              onClick={() => window.location.reload()}
            >
              Reload app
            </button>
          )}
        </div>
      </div>
    );
  }
}
