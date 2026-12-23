/**
 * The 3D view, put up after the page around it (`later`: a phone's simple view, where a card says what is happening
 * until there is something to see). Page and view in one task held a cheap phone still for over half a second: here the
 * graphics context, the colours and the view itself each have their own, with a frame between them.
 */
import { forwardRef, useEffect, useState } from "react";
import { painted } from "../shell/phone/making";
import { warmMainRenderer } from "./renderer";
import { warmTokens } from "./theme";
import { Viewport, type ViewportComponentProps, type ViewportHandle } from "./Viewport";

export const LaterViewport = forwardRef<ViewportHandle, ViewportComponentProps & { later: boolean }>(function LaterViewport({ later, ...props }, ref) {
  const [up, setUp] = useState(!later);
  useEffect(() => {
    if (up) return;
    let left = false;
    void (async () => {
      for (const step of [warmMainRenderer, warmTokens, () => setUp(true)]) {
        await painted();
        if (left) return;
        step();
      }
    })();
    return () => {
      left = true;
    };
  }, [up]);
  return up ? <Viewport ref={ref} {...props} /> : null;
});
