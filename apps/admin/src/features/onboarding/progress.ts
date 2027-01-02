// Onboarding memory, per store and per device: where the merchant stopped, and whether
// they chose to leave. Only a convenience — the answers themselves are saved in Core.
const key = (storeId: string, what: 'step' | 'left' | 'reset') =>
  `vendua-onboarding-${what}:${storeId}`;

export function readStep(storeId: string): string | null {
  try {
    return localStorage.getItem(key(storeId, 'step'));
  } catch {
    return null;
  }
}

export function saveStep(storeId: string, step: string) {
  try {
    localStorage.setItem(key(storeId, 'step'), step);
  } catch {
    /* private mode: the wizard restarts at the welcome */
  }
}

/** "Continuar depois" — Início stops steering a fresh store back into the wizard. */
export function markLeft(storeId: string) {
  try {
    localStorage.setItem(key(storeId, 'left'), '1');
  } catch {
    /* ignore */
  }
}

export function hasLeft(storeId: string): boolean {
  try {
    return localStorage.getItem(key(storeId, 'left')) === '1';
  } catch {
    return false;
  }
}

/** A screen open on its own, kept across the trip to Mercado Pago (it takes the tab away and comes
 *  back to the wizard's plain address). One trip's worth: the wizard clears it once it has opened. */
export type Solo = 'out' | 'in';
const soloKey = (storeId: string) => `vendua-onboarding-solo:${storeId}`;

export function readSolo(storeId: string): Solo | null {
  try {
    const v = sessionStorage.getItem(soloKey(storeId));
    return v === 'out' || v === 'in' ? v : null;
  } catch {
    return null;
  }
}

export function saveSolo(storeId: string, solo: Solo | null) {
  try {
    if (solo) sessionStorage.setItem(soloKey(storeId), solo);
    else sessionStorage.removeItem(soloKey(storeId));
  } catch {
    /* private mode: a finished store still comes back to its finale */
  }
}

/** Staff reset the store (Core's onboarding.resetAt): this device forgets where it stood and
 *  that it left, so the owner lands in the wizard again from the start. */
export function forgetIfReset(storeId: string, resetAt: string | null | undefined) {
  if (!resetAt) return;
  try {
    if (localStorage.getItem(key(storeId, 'reset')) === resetAt) return;
    localStorage.removeItem(key(storeId, 'step'));
    localStorage.removeItem(key(storeId, 'left'));
    localStorage.setItem(key(storeId, 'reset'), resetAt);
  } catch {
    /* private mode: nothing was remembered either */
  }
}
