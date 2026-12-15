// Global styles first: component stylesheets (imported by their components)
// then follow them in the cascade and win ties against legacy element rules.
import "./styles/index.css";
import { cloud as cloudEntry } from "@cloud";
import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { cloud, registerCloud } from "./cloud/registry";
import { initI18n } from "./i18n";
import { installKeyboardDispatcher } from "./ui/commands";
import { toast } from "./ui/components/Toast";
import { ErrorBoundary } from "./ui/components/ErrorBoundary";
import { UiProvider } from "./ui/UiProvider";
// After the components: the design system's surface rules restyle them without raising specificity (styles/system.css).
import "./styles/system.css";

// Numbers typed where no field takes them run no shortcuts; the user hears where they went (typingRun.ts).
installKeyboardDispatcher(window, undefined, (text) =>
  toast({ title: `“${text.length > 24 ? `${text.slice(0, 24)}…` : text}” went nowhere`, description: "No field or sketch tool was open to take it, so no shortcut ran either. Open a sketch tool (L, C, R…) or click the field, then type again.", tone: "warning" }),
);

// Register the build-time `@cloud` implementation (noop in open-core, Thrivima Cloud when THRIVIMA_CLOUD=1).
registerCloud(cloudEntry);
// Cloud-only boot hooks (analytics, partner referral capture, error log): no-op in open-core builds.
cloud.onBoot?.();

const AdminApp = cloud.AdminApp;
const isAdmin = Boolean(AdminApp && cloud.isAdminPath?.(window.location.pathname));

// The saved (or browser) language's phrases load first, so the page never flashes English.
// English needs no fetch, and a failed fetch renders in English rather than not at all.
void initI18n().finally(renderApp);

function renderApp() {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <UiProvider>
        {isAdmin && AdminApp ? (
          <ErrorBoundary homeHref="/admin" homeLabel="Admin home">
            <Suspense fallback={null}>
              <AdminApp />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <ErrorBoundary homeHref="/" homeLabel="Go home">
            <App />
          </ErrorBoundary>
        )}
      </UiProvider>
    </StrictMode>,
  );
}
