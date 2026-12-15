import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

describe("ErrorBoundary (7.6)", () => {
  it("renders children normally when no error has been caught", () => {
    const html = renderToStaticMarkup(createElement(ErrorBoundary, null, createElement("p", null, "Healthy view")));
    expect(html).toContain("Healthy view");
    expect(html).not.toContain("ui-error-boundary");
  });

  it("derives error state from Error and non-Error values and renders recovery controls", () => {
    expect(ErrorBoundary.getDerivedStateFromError(new Error("Boom")).error?.message).toBe("Boom");
    expect(ErrorBoundary.getDerivedStateFromError("bad thing").error?.message).toBe("bad thing");

    const instance = new ErrorBoundary({ homeHref: "/admin", homeLabel: "Admin home", children: null });
    instance.state = ErrorBoundary.getDerivedStateFromError(new Error("Render crash"));
    const html = renderToStaticMarkup(instance.render() as React.ReactElement);

    expect(html).toContain("ui-error-boundary");
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Render crash");
    expect(html).toContain("Reload");
    expect(html).toContain("Admin home");
  });
});
