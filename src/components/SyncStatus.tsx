import * as React from "react";
import { CheckCircle2, CloudOff, RefreshCw } from "lucide-react";
import { useSyncState } from "@/lib/syncStatus";

/** Small badge above the bottom bar: offline, syncing, or sync complete. */
export function SyncStatus() {
  const { fromCache, pending } = useSyncState();
  const [online, setOnline] = React.useState(true);
  const [showDone, setShowDone] = React.useState(false);
  const busy = !online || fromCache || pending;
  const wasBusy = React.useRef(true);

  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  React.useEffect(() => {
    if (busy) {
      wasBusy.current = true;
      setShowDone(false);
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    setShowDone(true);
    const t = setTimeout(() => setShowDone(false), 3000);
    return () => clearTimeout(t);
  }, [busy]);

  if (!busy && !showDone) return null;

  return (
    <div
      role="status"
      className="pointer-events-none fixed right-3 z-30 flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground shadow-md"
      style={{ bottom: "calc(var(--bottom-nav-h, 4rem) + 4rem)" }}
    >
      {!online ? (
        <>
          <CloudOff className="h-3.5 w-3.5 text-muted-foreground" />
          {pending ? "Offline - will sync later" : "Offline"}
        </>
      ) : busy ? (
        <>
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          Syncing...
        </>
      ) : (
        <>
          <CheckCircle2 className="h-4 w-4 animate-in zoom-in text-green-600 duration-500" />
          Sync complete
        </>
      )}
    </div>
  );
}
