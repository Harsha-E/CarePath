import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  fallbackTitle?: string;
  fallbackMessage?: string;
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

/**
 * React ErrorBoundary isolating WebGL / 2.5D renderer crashes so a GPU OOM or
 * context loss never blanks out the rest of CarePath.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, errorMessage: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[CarePath ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="notice notice-warning"
          style={{
            width: "100%",
            height: "100%",
            minHeight: 260,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            textAlign: "center",
            padding: 24,
            borderRadius: 24,
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 16 }}>
            {this.props.fallbackTitle ?? "3D Viewer Temporarily Unavailable"}
          </div>
          <div style={{ fontSize: 13, maxWidth: 420, opacity: 0.9 }}>
            {this.props.fallbackMessage ??
              "The graphics context crashed or is unsupported on this device. Switch to 2D Editor & QA or retry below."}
          </div>
          <div className="mono" style={{ fontSize: 11, opacity: 0.7 }}>
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => this.setState({ hasError: false, errorMessage: "" })}
          >
            Retry Viewer
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
