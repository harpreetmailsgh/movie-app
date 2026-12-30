/**
 * Tiny bridge so code outside React (the push tap handler in push.ts) can
 * ask the ProProvider to open the paywall. The provider subscribes once.
 */
type Listener = () => void;
const listeners = new Set<Listener>();
let pending = false;

export function requestPaywall(): void {
  if (listeners.size === 0) {
    // The app is still starting: open it as soon as the provider mounts.
    pending = true;
    return;
  }
  listeners.forEach((l) => l());
}

export function onPaywallRequest(listener: Listener): () => void {
  listeners.add(listener);
  if (pending) {
    pending = false;
    listener();
  }
  return () => { listeners.delete(listener); };
}

/** "You've got Pro" push tapped: the ProProvider asks the server for the plan again. */
const refreshListeners = new Set<Listener>();

export function requestProRefresh(): void {
  refreshListeners.forEach((l) => l());
}

export function onProRefresh(listener: Listener): () => void {
  refreshListeners.add(listener);
  return () => { refreshListeners.delete(listener); };
}
