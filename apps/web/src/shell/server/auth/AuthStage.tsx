/**
 * The sign-in page's stage, DOM side: whether the 3D scene runs at all, the
 * slideshow's state, and its controls. The scene itself (AuthScene) is a lazy
 * chunk that loads only when it will be used.
 *
 * The scene runs on a hardware WebGL context, wider than a phone. Otherwise
 * (phones, no WebGL, software-only WebGL, a lost context) every slot shows a
 * drawing of its part instead, and the page works the same.
 */
import { Component, lazy, type ReactNode, type RefObject, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ShowBus, SLIDES, type StageBus } from "./stage";

const AuthScene = lazy(() => import("./AuthScene"));

/** Below this width the form owns the screen and the stage shows drawings. */
const PHONE = "(max-width: 719px)";
const TABLET = "(max-width: 1099px)";
export const STILL = "(prefers-reduced-motion: reduce)";

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const q = matchMedia(query);
    const onChange = () => setOn(q.matches);
    q.addEventListener("change", onChange);
    return () => q.removeEventListener("change", onChange);
  }, [query]);
  return on;
}

/** Renderers that draw on the CPU: the scene would crawl there and slow the form with it. */
const SOFTWARE_GL = /swiftshader|llvmpipe|softpipe|software|basic render/i;

let webgl: boolean | undefined;
/** A hardware WebGL context is available. */
function hasFastWebGL(): boolean {
  if (webgl === undefined) {
    try {
      const c = document.createElement("canvas");
      const gl = (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext | null;
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      const renderer = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "";
      webgl = !!gl && !SOFTWARE_GL.test(renderer);
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webgl = false;
    }
  }
  return webgl;
}

export interface StageMode {
  /** The 3D scene runs. */
  live: boolean;
  /** Tablet width: fewer labels and particles. */
  lite: boolean;
  /** prefers-reduced-motion. */
  still: boolean;
  /** The scene failed: drawings from now on. */
  fail: () => void;
}

export function useStageMode(): StageMode {
  const phone = useMedia(PHONE);
  const lite = useMedia(TABLET);
  const still = useMedia(STILL);
  const [failed, setFailed] = useState(false);
  return { live: !phone && !failed && hasFastWebGL(), lite, still, fail: () => setFailed(true) };
}

export interface Slideshow {
  /** The slide on stage (stage.ts SLIDES). */
  index: number;
  bus: ShowBus;
}

/**
 * A showcase with no controls: it moves itself on when the scene says a
 * slide's time is up. It never autoplays under reduced motion, where the
 * first slide stands still; the scene only counts time while the hero is on
 * screen and frames are being drawn (a hidden tab draws none).
 */
export function useSlideshow(enabled: boolean, still: boolean): Slideshow {
  const [index, setIndex] = useState(0);
  const bus = useMemo<ShowBus>(() => ({ playing: false, advance: () => {} }), []);
  const playing = enabled && !still;
  useLayoutEffect(() => {
    bus.playing = playing;
    bus.advance = () => setIndex((i) => (i + 1) % SLIDES.length);
  }, [bus, playing]);
  return { index, bus };
}

/** A WebGL failure while rendering shows the drawings, never a broken page. */
class SceneBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The 3D scene, fixed behind the whole page. Rendered only when the mode is live. */
export function AuthStage({ root, bus, show, mode }: { root: RefObject<HTMLElement | null>; bus: StageBus; show: Slideshow; mode: StageMode }) {
  const stage = useRef<HTMLDivElement>(null);
  // data-scene names the slide on stage, for tests and devtools; the stage itself is decoration (aria-hidden).
  return (
    <div className="sh-auth-stage" ref={stage} data-scene={SLIDES[show.index].id} aria-hidden="true">
      <SceneBoundary onError={mode.fail}>
        <Suspense fallback={null}>
          <AuthScene eventSource={root} bus={bus} show={show.bus} slide={show.index} lite={mode.lite} still={mode.still} onFail={mode.fail} labels={stage} />
        </Suspense>
      </SceneBoundary>
    </div>
  );
}
