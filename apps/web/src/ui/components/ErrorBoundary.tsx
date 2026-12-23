import { phrase } from "../../i18n";
import { AlertTriangle, Home, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./Button";
import { isLoadFailure } from "../lib/parts";
import { ICON_STROKE } from "./cx";
import "./ErrorBoundary.css";

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** Heading shown on the recovery card. */
  title?: string;
  /** Destination for the secondary "Go home" button (defaults to "/"). */
  homeHref?: string;
  /** Label for the secondary navigation button. */
  homeLabel?: string;
  /** Custom handler for the "Go home" button (also clears the captured error). */
  onHome?: () => void;
  /** Changing this key resets a previously caught error (for example, on route change). */
  resetKey?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Unhandled render error:", error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private reload = () => {
    window.location.reload();
  };

  private goHome = () => {
    if (this.props.onHome) {
      this.setState({ error: null });
      this.props.onHome();
      return;
    }
    window.location.assign(this.props.homeHref ?? "/");
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const load = isLoadFailure(error);
    const offline = load && typeof navigator !== "undefined" && navigator.onLine === false;
    const title = this.props.title ?? (offline ? "You're offline" : load ? "This page didn't finish loading" : "Something went wrong");
    const homeLabel = this.props.homeLabel ?? "Go home";
    return (
      <div className="ui-error-boundary" role="alert">
        <div className="ui-error-card">
          <div className="ui-error-head">
            <span className="ui-error-icon" aria-hidden="true">
              <AlertTriangle size={20} {...ICON_STROKE} />
            </span>
            <div className="ui-error-heading">
              <h1 className="ui-error-title">{phrase(title)}</h1>
              <p className="ui-error-desc">{phrase(load ? "Check your internet, then reload. Your designs are kept." : "Reload the page to carry on. If it happens again, go home and open your work from there.")}</p>
            </div>
          </div>
          <div className="ui-error-actions">
            <Button variant="primary" size="md" icon={RotateCcw} onClick={this.reload}>
              {phrase("Reload")}
            </Button>
            <Button variant="secondary" size="md" icon={Home} onClick={this.goHome}>
              {homeLabel}
            </Button>
          </div>
          {/* Code means nothing to the person reading, and everything to whoever helps them: there when it is asked for. */}
          {error.message && !load && (
            <details className="ui-error-more">
              <summary>{phrase("Details for support")}</summary>
              <pre className="ui-error-detail">{error.message}</pre>
            </details>
          )}
        </div>
      </div>
    );
  }
}
