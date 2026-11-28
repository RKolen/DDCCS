/**
 * GlobalLayout — wraps every Gatsby page.
 *
 * Owns activeCampaignName and the campaigns list as single sources of truth.
 * Both are persisted to localStorage so they survive page loads and refreshes.
 *
 * register(campaigns, initial, canonical=false) merges by default so partial-
 * list callers (stories.tsx, campaign-reader.tsx) never wipe campaigns they
 * don't know about. Pass canonical=true only from StatelyLedger, which has
 * the full list from Drupal — this prunes deleted campaigns from localStorage.
 */

import * as React from 'react';
import { GlobalTopbar } from './GlobalTopbar';
import { HandoffBanner } from './HandoffBanner';
import { TopbarContext } from './TopbarContext';
import { ActivityProvider, useActivity } from './ActivityContext';
import { ActivityDrawer } from '../console/atoms';
import { ActivityFullScreen } from '../console/ActivityFullScreen';
import type { DrupalCampaign } from '../console/ConsoleContext';

const ACTIVE_KEY    = 'ddccs:activeCampaign';
const CAMPAIGNS_KEY = 'ddccs:campaigns';

function readStorage<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw !== null ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function dedupeByName(campaigns: DrupalCampaign[]): DrupalCampaign[] {
  const seen = new Set<string>();
  return campaigns.filter(c => {
    if (seen.has(c.name)) return false;
    seen.add(c.name);
    return true;
  });
}

interface GlobalLayoutProps {
  children:  React.ReactNode;
  location?: { pathname: string; search: string };
}

export function GlobalLayout({ children, location }: GlobalLayoutProps): React.ReactElement {
  const [campaigns, setCampaigns] = React.useState<DrupalCampaign[]>(
    () => dedupeByName(readStorage<DrupalCampaign[]>(CAMPAIGNS_KEY, [])),
  );

  const [activeCampaignName, setActiveCampaignName] = React.useState<string | null>(
    () => readStorage<string | null>(ACTIVE_KEY, null),
  );

  /* Always-current ref so the memoised register() can read activeCampaignName
     without closing over a stale value (register has [] deps). */
  const activeNameRef = React.useRef(activeCampaignName);
  activeNameRef.current = activeCampaignName;

  React.useEffect(() => {
    if (campaigns.length > 0) {
      window.localStorage.setItem(CAMPAIGNS_KEY, JSON.stringify(campaigns));
    }
  }, [campaigns]);

  React.useEffect(() => {
    if (activeCampaignName !== null) {
      window.localStorage.setItem(ACTIVE_KEY, JSON.stringify(activeCampaignName));
    }
  }, [activeCampaignName]);

  /* canonical=true replaces the stored list with liveCampaigns (pruning deleted
     entries). canonical=false (default) only adds campaigns not yet present —
     safe for partial-list callers that don't know about all campaigns. */
  const register = React.useCallback(
    (liveCampaigns: DrupalCampaign[], initialActiveName: string | null, canonical = false) => {
      setCampaigns(prev => {
        if (canonical) {
          const liveNames     = new Set(liveCampaigns.map(c => c.name));
          const currentActive = activeNameRef.current;
          const base          = dedupeByName(liveCampaigns);
          /* If the active campaign isn't in Drupal's response yet (Gatsby's
             GraphQL cache can lag up to 30 s after creation), keep it in the
             list so the chip doesn't jump to campaigns[0]. */
          if (currentActive && !liveNames.has(currentActive)) {
            const activeEntry = prev.find(c => c.name === currentActive);
            return activeEntry ? dedupeByName([...base, activeEntry]) : base;
          }
          return base;
        }
        const existingNames = new Set(prev.map(c => c.name));
        const toAdd = liveCampaigns.filter(c => !existingNames.has(c.name));
        return toAdd.length > 0 ? dedupeByName([...prev, ...toAdd]) : prev;
      });
      setActiveCampaignName(prev => prev ?? initialActiveName);
    },
    [],
  );

  const onSwitchCampaign = React.useCallback((name: string) => {
    setActiveCampaignName(name);
  }, []);

  /* addCampaign writes synchronously to localStorage so the new entry
     survives an immediate window.location.reload() before the useEffects fire. */
  const addCampaign = React.useCallback((campaign: DrupalCampaign) => {
    setCampaigns(prev => {
      const updated = dedupeByName([...prev, campaign]);
      window.localStorage.setItem(CAMPAIGNS_KEY, JSON.stringify(updated));
      return updated;
    });
    setActiveCampaignName(campaign.name);
    window.localStorage.setItem(ACTIVE_KEY, JSON.stringify(campaign.name));
  }, []);

  /* Memoised so a re-render here does not hand every useTopbar() consumer a
     new context object, which restarts their registration effects. */
  const topbar = React.useMemo(
    () => ({ campaigns, activeCampaignName, onSwitchCampaign, register, addCampaign }),
    [campaigns, activeCampaignName, onSwitchCampaign, register, addCampaign],
  );

  return (
    <TopbarContext.Provider value={topbar}>
      <ActivityProvider>
        <div className="global-layout">
          <GlobalTopbar location={location} />
          <HandoffBanner />
          <div className="global-shell">
            <div className="global-content">
              {children}
            </div>
            <GlobalActivity />
          </div>
        </div>
      </ActivityProvider>
    </TopbarContext.Provider>
  );
}

/**
 * The site-wide activity drawer and its full-screen view.
 *
 * Rendered as a sibling of the page content so it survives navigation: the
 * queue keeps running whatever page you are on, and this is the only view of
 * it. Split out from GlobalLayout because it has to sit inside ActivityProvider
 * to read the context that provider supplies.
 */
function GlobalActivity(): React.ReactElement | null {
  const activity = useActivity();
  if (activity == null) return null;

  return (
    <>
      {!activity.full && (
        <ActivityDrawer
          items={activity.items}
          open={activity.open}
          onToggle={() => activity.setOpen(!activity.open)}
          onOpen={activity.openRow}
          onRequeue={activity.requeueRow}
          onClear={activity.clearFinished}
          onExpand={() => activity.setFull(true)}
          clearing={activity.clearing}
        />
      )}
      {activity.full && (
        <div className="activity-overlay">
          <ActivityFullScreen
            items={activity.items}
            onClose={() => activity.setFull(false)}
            onOpen={activity.openRow}
            onRequeue={activity.requeueRow}
          />
        </div>
      )}
    </>
  );
}
