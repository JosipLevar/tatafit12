import { useEffect, useRef, useState } from 'react';

/**
 * Keeps the mobile/desktop screen awake via the Screen Wake Lock API while `isActive` is true.
 * Automatically re-requests wake lock if the browser tab regains visibility while still active,
 * and releases it cleanly when paused or unmounted.
 */
export function useWakeLock(isActive: boolean): boolean {
  const [wakeLockActive, setWakeLockActive] = useState<boolean>(false);
  const wakeLockRef = useRef<any>(null);
  const isActiveRef = useRef<boolean>(isActive);
  isActiveRef.current = isActive;

  useEffect(() => {
    let cancelled = false;

    const acquire = async () => {
      if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
      if (!isActiveRef.current || cancelled) return;
      try {
        if (wakeLockRef.current && !wakeLockRef.current.released) {
          setWakeLockActive(true);
          return;
        }
        const sentinel = await (navigator as any).wakeLock.request('screen');
        if (cancelled || !isActiveRef.current) {
          try {
            await sentinel.release();
          } catch {}
          return;
        }
        wakeLockRef.current = sentinel;
        setWakeLockActive(true);
        sentinel.addEventListener('release', () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
          setWakeLockActive(false);
        });
      } catch {
        setWakeLockActive(false);
      }
    };

    const release = async () => {
      const sentinel = wakeLockRef.current;
      wakeLockRef.current = null;
      setWakeLockActive(false);
      if (sentinel) {
        try {
          await sentinel.release();
        } catch {}
      }
    };

    if (isActive) {
      acquire();
    } else {
      release();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isActiveRef.current) {
        acquire();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      release();
    };
  }, [isActive]);

  return wakeLockActive;
}
