import { useEffect } from "react";

export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let ended = false;
    let lock: WakeLockSentinel | undefined;
    // Reading works without the lock, so unsupported browsers and refusals stay silent.
    const release = () => void lock?.release().catch(() => {});
    const acquire = async () => {
      try {
        lock = await navigator.wakeLock?.request("screen");
        if (ended) release();
      } catch {}
    };
    void acquire();
    return () => {
      ended = true;
      release();
    };
  }, [active]);
}
