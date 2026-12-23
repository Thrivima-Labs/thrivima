/** What an everyday request on an empty design begins with, worked out while building (vite.config.ts); null in development. */
declare module "virtual:first-step" {
  import type { FirstStep } from "./ai/agent/firstStep";
  const first: FirstStep | null;
  export default first;
}
