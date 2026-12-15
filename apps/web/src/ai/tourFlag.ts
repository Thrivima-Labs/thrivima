/**
 * Set while the guest tour runs a step: its Talk session and its four pictures carry `x-gc-tour`, so the
 * server takes them from the tour's own small allowance instead of a guest's two Assistant messages
 * (gc-server api/platform.rs `charge_flat`).
 */
let touring = false;

export function setTouring(on: boolean): void {
  touring = on;
}

export const tourHeaders = (): Record<string, string> => (touring ? { "x-gc-tour": "1" } : {});
