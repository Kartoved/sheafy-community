import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

// Mobile tab navigation: which tab is shown + which side panels are open,
// plus the back-gesture handler that maps Android's hardware back button
// onto our internal tab history (instead of falling out of the app).

export type MobileTab = 'dashboard' | 'feed' | 'calendar' | 'profile' | 'chat';

interface UseMobileNavArgs {
  isMobileRef: MutableRefObject<boolean>;
  rpgEnabled: boolean;
  // Returns true if the hook should absorb the back gesture (e.g., an
  // overlay was closed) instead of changing the tab.
  onPopOverlay: () => boolean;
}

export interface MobileNavState {
  mobileTab: MobileTab;
  mobileTabRef: MutableRefObject<MobileTab>;
  navigateTab: (tab: MobileTab) => void;
  mobileFeedsOpen: boolean;
  setMobileFeedsOpen: Dispatch<SetStateAction<boolean>>;
  mobileSearchOpen: boolean;
  setMobileSearchOpen: Dispatch<SetStateAction<boolean>>;
}

export function useMobileNav({ isMobileRef, rpgEnabled, onPopOverlay }: UseMobileNavArgs): MobileNavState {
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');
  const mobileTabRef = useRef<MobileTab>('feed');
  mobileTabRef.current = mobileTab;

  const [mobileFeedsOpen, setMobileFeedsOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const handlingPopState = useRef(false);
  // Latest overlay-close callback. Stored in a ref so the popstate listener
  // (registered once on mount) always sees the current closure.
  const popOverlayRef = useRef(onPopOverlay);
  popOverlayRef.current = onPopOverlay;

  // Kick profile-tab users back to feed when RPG mode is turned off.
  useEffect(() => {
    if (!rpgEnabled && mobileTab === 'profile') {
      setMobileTab('feed');
    }
  }, [rpgEnabled, mobileTab]);

  const navigateTab = useCallback((tab: MobileTab) => {
    setMobileTab(tab);
    setMobileFeedsOpen(false);
    setMobileSearchOpen(false);
    if (isMobileRef.current && !handlingPopState.current) {
      try { history.pushState({ mobileTab: tab }, ''); } catch { /* ignore */ }
    }
  }, [isMobileRef]);

  // Seed initial history state + listen for back gesture.
  // Two entries so the first real back gesture doesn't fall out of the app.
  useEffect(() => {
    if (!isMobileRef.current) return;
    try {
      history.replaceState({ mobileTab: 'feed', sheafy: true }, '');
      history.pushState({ mobileTab: 'feed', sheafy: true }, '');
    } catch { /* ignore */ }

    const onPop = (e: PopStateEvent) => {
      if (!isMobileRef.current) return;
      handlingPopState.current = true;
      // Overlay (e.g., fullscreen editor) absorbs the gesture without tab change.
      if (popOverlayRef.current()) {
        handlingPopState.current = false;
        return;
      }
      const tab = e.state?.mobileTab as MobileTab | undefined;
      setMobileFeedsOpen(false);
      setMobileSearchOpen(false);
      // Note: profile tab intentionally not in the allowlist — Android back from
      // profile drops user to feed (matches original behavior before extraction).
      if (tab && ['dashboard', 'feed', 'calendar', 'chat'].includes(tab)) {
        setMobileTab(tab);
      } else {
        setMobileTab('feed');
        try { history.pushState({ mobileTab: 'feed', sheafy: true }, ''); } catch { /* ignore */ }
      }
      handlingPopState.current = false;
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isMobileRef]);

  return {
    mobileTab, mobileTabRef, navigateTab,
    mobileFeedsOpen, setMobileFeedsOpen,
    mobileSearchOpen, setMobileSearchOpen,
  };
}
