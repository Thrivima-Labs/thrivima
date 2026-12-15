/// <reference lib="webworker" />
/**
 * Decodes regenerate responses off the UI thread: JSON.parse and base64 to
 * typed arrays for a large Component take tens of milliseconds, which the
 * main thread would otherwise spend between a rebuild and its frame. The
 * typed arrays' buffers are transferred back, not copied.
 */
import { handleDecodeRequest, type DecodeRequest } from "./regenDecode";

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<DecodeRequest>) => {
  void handleDecodeRequest(e.data).then(({ reply, transfer }) => self.postMessage(reply, transfer));
};
