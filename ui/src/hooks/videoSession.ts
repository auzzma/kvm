// The peer connection is created and owned by the layout screens (index.pc /
// index.mobile), while the HDMI status panel lives in the bottom bar - a
// sibling tree that cannot reach those callbacks through the router outlet
// context. A single-slot registry lets the panel restart the video session
// without threading the callback through every bar component.
type ReconnectFn = () => Promise<void>;

let reconnectImpl: ReconnectFn | null = null;
let httpReconnectImpl: ReconnectFn | null = null;

export function registerVideoReconnect(fn: ReconnectFn | null) {
  reconnectImpl = fn;
}

export function registerHttpVideoReconnect(fn: ReconnectFn | null) {
  httpReconnectImpl = fn;
}

// Returns false when no screen has registered a reconnect handler yet, which
// happens only before the layout mounts.
export async function reconnectVideoSession(): Promise<boolean> {
  if (!reconnectImpl) return false;
  await reconnectImpl();
  return true;
}

export async function reconnectHttpVideoStream(): Promise<boolean> {
  if (!httpReconnectImpl) return false;
  await httpReconnectImpl();
  return true;
}
