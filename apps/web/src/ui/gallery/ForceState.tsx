/**
 * Gallery only: shows a component in its hover, pressed or focus-visible
 * state without a pointer or a keyboard, so a single screenshot can hold
 * every state (plan section 4.4, F0b acceptance 2).
 *
 * The first time it runs, every stylesheet rule that uses :hover, :active,
 * :focus-visible, :focus-within or :focus gets a twin inserted right after
 * it, with the pseudo-class swapped for a data attribute (the approach of
 * Storybook's pseudo-states addon). Inserting each twin next to its original
 * keeps the cascade order, so forced states resolve exactly as real ones.
 * ForceState then sets the attributes: hover and pressed on the target and
 * its ancestors (as the pointer would match them), focus on the target, and
 * focus-within on its ancestors.
 *
 * Lives outside sections/ so the gallery does not list it as a section.
 */
import { type ReactNode, useLayoutEffect, useRef } from "react";

export type ForcedState = "hover" | "active" | "focus";

const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [role="slider"], [tabindex]:not([tabindex="-1"]), a[href]';
const ATTR: Record<string, string> = {
  hover: "[data-force-hover]",
  active: "[data-force-active]",
  "focus-visible": "[data-force-focus]",
  "focus-within": "[data-force-focus-within]",
  focus: "[data-force-focus]",
};
const PSEUDO = /^:(hover|active|focus-visible|focus-within|focus)(?![\w-])/;

/**
 * The selector with its state pseudo-classes swapped for attributes, or null
 * when it has none. Pseudo-classes inside :not() stay as they are: swapping
 * them would invert the rule (":not([data-force-focus])" matches everything),
 * so ".item:not(:focus-visible)" keeps meaning what it says.
 */
export function forcedSelector(selector: string): string | null {
  let out = "";
  let changed = false;
  let depth = 0;
  const nots: number[] = [];
  for (let i = 0; i < selector.length; ) {
    if (selector.startsWith(":not(", i)) {
      depth++;
      nots.push(depth);
      out += ":not(";
      i += 5;
      continue;
    }
    const ch = selector[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      if (nots[nots.length - 1] === depth) nots.pop();
      depth--;
    } else if (ch === ":" && !nots.length && selector[i - 1] !== ":") {
      const m = PSEUDO.exec(selector.slice(i));
      if (m) {
        out += ATTR[m[1]];
        i += m[0].length;
        changed = true;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return changed ? out : null;
}

function twin(group: CSSStyleSheet | CSSGroupingRule) {
  // Backwards, so inserting after rule i leaves the indexes still to visit unchanged.
  for (let i = group.cssRules.length - 1; i >= 0; i--) {
    const rule = group.cssRules[i];
    if (rule instanceof CSSStyleRule) {
      const forced = rule.selectorText.includes("[data-force-") ? null : forcedSelector(rule.selectorText);
      if (forced) {
        try {
          group.insertRule(`${forced} { ${rule.style.cssText} }`, i + 1);
        } catch {
          // A selector the rewrite cannot express; that rule simply is not forced.
        }
      }
    } else if (rule instanceof CSSGroupingRule) {
      twin(rule);
    }
  }
}

const done = new WeakSet<CSSStyleSheet>();

/** Twins the rules of every stylesheet not seen yet (dev HMR replaces sheets, so this runs on every render). */
export function ensureForcedStates() {
  for (const sheet of Array.from(document.styleSheets)) {
    if (done.has(sheet)) continue;
    done.add(sheet);
    try {
      twin(sheet);
    } catch {
      // Cross-origin sheets cannot be read; the app ships none.
    }
  }
}

export function ForceState({ state, target, children }: { state: ForcedState; target?: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ensureForcedStates();
    const root = ref.current;
    if (!root) return;
    const el = (target ? root.querySelector(target) : root.querySelector(FOCUSABLE)) ?? root.firstElementChild;
    if (!el) return;
    const marked: [Element, string][] = [];
    const mark = (n: Element, attr: string) => {
      n.setAttribute(attr, "");
      marked.push([n, attr]);
    };
    const upTo = root.parentElement;
    const chain = (attr: string) => {
      for (let n: Element | null = el; n && n !== upTo; n = n.parentElement) mark(n, attr);
    };
    if (state === "focus") {
      mark(el, "data-force-focus");
      chain("data-force-focus-within");
    } else {
      // A pressed control is also hovered.
      chain("data-force-hover");
      if (state === "active") chain("data-force-active");
    }
    return () => marked.forEach(([n, attr]) => n.removeAttribute(attr));
  });
  return (
    <span ref={ref} className="ui-force-state" style={{ display: "contents" }}>
      {children}
    </span>
  );
}
