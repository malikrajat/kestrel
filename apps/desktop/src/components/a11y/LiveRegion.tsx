import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

export type Politeness = "polite" | "assertive";

export interface Announcer {
  /** Announces a message to screen readers via a visually hidden live region. */
  announce: (message: string, politeness?: Politeness) => void;
}

const NOOP_ANNOUNCER: Announcer = { announce: () => {} };
const AnnouncerContext = createContext<Announcer>(NOOP_ANNOUNCER);

let globalAnnounce: Announcer["announce"] = NOOP_ANNOUNCER.announce;

/** Announces through the mounted live region (for stores/controllers outside React). */
export function announceGlobal(message: string, politeness: Politeness = "polite"): void {
  globalAnnounce(message, politeness);
}

export function LiveRegionProvider({ children }: { children: ReactNode }) {
  const [polite, setPolite] = useState("");
  const [assertive, setAssertive] = useState("");

  const announce = useCallback((message: string, politeness: Politeness = "polite") => {
    if (!message) return;
    if (politeness === "assertive") {
      setAssertive(message);
      setPolite("");
    } else {
      setPolite(message);
      setAssertive("");
    }
  }, []);

  globalAnnounce = announce;
  const value = useMemo(() => ({ announce }), [announce]);

  return (
    <AnnouncerContext.Provider value={value}>
      {children}
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="live-polite">
        {polite}
      </div>
      <div
        className="sr-only"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="live-assertive"
      >
        {assertive}
      </div>
    </AnnouncerContext.Provider>
  );
}

export function useAnnouncer(): Announcer {
  return useContext(AnnouncerContext);
}
