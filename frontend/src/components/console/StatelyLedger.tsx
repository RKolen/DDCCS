/**
 * DDCCS Console — StatelyLedger
 *
 * Application shell rendered at `/`. Left brass-tab sidebar, master/detail
 * action column, right activity drawer. Never a top-nav site.
 *
 * Canonical reference: /menu/variant-ledger.jsx
 */

import * as React from 'react';
import { MENU_DATA, type MenuSection, type MenuItem } from './menuData';
import { Icon, AiTag, SlowTag } from './atoms';
import type { ActivityItem, ActivityTarget } from './menuData';
import { ScreenRouter, type ScreenContext } from './ScreenRouter';
import { useConsoleActivity } from '../layout/ActivityContext';
import {
  ConsoleContext, type ConsoleData,
  playerCharacters, npcCharacters,
} from './ConsoleContext';
import { useTopbar } from '../layout/TopbarContext';

/* ────────────────────────────────────────────────────────────
   Per-section default landing item
   ──────────────────────────────────────────────────────────── */

const SECTION_DEFAULTS: Record<MenuSection['id'], string> = {
  characters: 'list',
  stories:    'work-series',
  npcs:       'n-list',
  items:      'i-list',
  spells:     'sp-list',
  monsters:   'm-list',
  config:     'c-view',
  model:      'm-switch',
  tools:      't-recent',
};

interface StatelyLedgerProps {
  fullscreen?: boolean;
  initialSection?: MenuSection['id'];
  initialItem?: string;
  /**
   * UUID of a character to open on, from a `?char=` deep link. Screens select
   * by id rather than index because a campaign-scoped roster has no stable
   * index a link could name.
   */
  initialCharId?: string;
  /** UUID of a story to open on, from a `?story=` deep link. */
  initialStoryId?: string;
  /** Queued job the activity bar asked the landing screen to pick back up. */
  initialJobId?: string;
  /** Series-workspace action to open on, from an `?action=` deep link. */
  initialAction?: string;
  liveData?: ConsoleData;
}

export function StatelyLedger({
  fullscreen = false,
  initialSection = 'stories',
  initialItem,
  initialCharId,
  initialStoryId,
  initialJobId,
  initialAction,
  liveData,
}: StatelyLedgerProps): React.ReactElement {
  const [activeSection, setActiveSection] = React.useState<MenuSection['id']>(initialSection);
  const [activeItem, setActiveItem] = React.useState<string>(
    initialItem
    ?? SECTION_DEFAULTS[initialSection]
    ?? MENU_DATA.sections.find(s => s.id === initialSection)?.items[0]?.id
    ?? ''
  );
  const [ctx, setCtxRaw] = React.useState<ScreenContext>({
    storyIdx: 0,
    charIdx: 0,
    editCharId: initialCharId,
    storyId: initialStoryId,
    reviewJobId: initialJobId,
    workSeriesAction: initialAction,
    npcMode: initialSection === 'npcs',
  });

  /* Derived rosters are memoised on liveData: they feed the topbar effect and
     the activity-log handlers below, and a new array on every render restarts
     both. */
  const campaigns = React.useMemo(() => liveData?.campaigns ?? [], [liveData]);

  /* Register campaigns with the global topbar. GlobalLayout owns
     activeCampaignName — we read it back via useTopbar(). */
  const { register, activeCampaignName } = useTopbar();
  React.useEffect(() => {
    if (campaigns.length > 0) {
      register(campaigns, campaigns[0].name, true);
    }
  }, [register, campaigns]);

  const setCtx = React.useCallback((next: ScreenContext) => {
    if (next?._jumpTo) {
      const j = next._jumpTo;
      if (j.sectionId) setActiveSection(j.sectionId as MenuSection['id']);
      if (j.itemId) setActiveItem(j.itemId);
      const { _jumpTo, ...clean } = next;
      setCtxRaw({ ...clean, ...j });
    } else {
      setCtxRaw(next);
    }
  }, []);

  /* Patch sidebar counts from real Drupal data */
  const pcs = React.useMemo(() => (liveData ? playerCharacters(liveData) : null), [liveData]);
  const npcs = React.useMemo(() => (liveData ? npcCharacters(liveData) : null), [liveData]);
  const stories = liveData?.stories ?? null;

  /* Where a job's character can be reviewed. A party member goes to the Portrait
     Studio, whose roster is this same unfiltered player list, so the index lines
     up; an NPC goes to its detail screen. A character that is in neither list
     yields no target and the row stays a plain status line. */
  const locateCharacter = React.useCallback((characterId: string): ActivityTarget | undefined => {
    const pcIdx = pcs?.findIndex(c => c.id === characterId) ?? -1;
    if (pcIdx >= 0) {
      return { sectionId: 'characters', itemId: 'ascii', charIdx: pcIdx };
    }
    const npcIdx = npcs?.findIndex(c => c.id === characterId) ?? -1;
    if (npcIdx >= 0) {
      /* The NPC portrait studio, not the detail screen: a finished render needs
         an accept/discard decision, and only the studio offers one. */
      return { sectionId: 'npcs', itemId: 'n-ascii', charIdx: npcIdx, npcMode: true };
    }
    return undefined;
  }, [pcs, npcs]);

  /* Open the screen a row points at, carrying the job id so that screen picks
     the result back up and can accept or discard it. */
  const openActivity = React.useCallback((item: ActivityItem): void => {
    if (!item.target) return;
    const storyIdx = stories?.findIndex(s => s.id === item.subjectId) ?? -1;
    setCtxRaw(current => ({
      ...current,
      charIdx: item.target?.charIdx ?? 0,
      npcMode: item.target?.npcMode ?? false,
      storyIdx: storyIdx >= 0 ? storyIdx : current.storyIdx,
      storyId: item.subjectId,
      reviewJobId: item.jobId,
      workSeriesAction: item.target?.workSeriesAction ?? current.workSeriesAction,
    }));
    setActiveSection(item.target.sectionId);
    setActiveItem(item.target.itemId);
  }, [stories]);

  /* The console can do two things the shared drawer cannot: resolve a
     character id against the roster it holds, and open a row's screen without
     a page load. Register both for as long as it is mounted. */
  useConsoleActivity(React.useMemo(
    () => ({ locate: locateCharacter, open: openActivity }),
    [locateCharacter, openActivity],
  ));

  const sections = MENU_DATA.sections.map(s => {
    if (s.id === 'characters' && pcs) return { ...s, count: pcs.length };
    if (s.id === 'npcs' && npcs) return { ...s, count: npcs.length };
    if (s.id === 'stories' && stories) return { ...s, count: stories.length };
    return s;
  });

  const section = sections.find(s => s.id === activeSection);
  const item = section?.items.find(i => i.id === activeItem);

  /* Enrich ctx with active campaign so screens can filter by it */
  const enrichedCtx: ScreenContext = { ...ctx, activeCampaignName };

  /* A literal fallback would be a new object each render, remounting every
     consumer of the context below it. */
  const consoleData: ConsoleData = React.useMemo(
    () => liveData ?? { campaigns: [], characters: [], stories: [], storyArcs: [], monsters: [], items: [] },
    [liveData],
  );

  return (
    <ConsoleContext.Provider value={consoleData}>
      <div className={`ledger-shell${fullscreen ? ' ledger-fullscreen' : ''}`}>

        <div className="ledger-body">

          {/* Left brass-tab sidebar */}
          <nav className="ledger-sidebar">
            {sections.map(s => (
              <button
                key={s.id}
                className={`ledger-tab${s.id === activeSection ? ' active' : ''}`}
                onClick={() => {
                  setActiveSection(s.id);
                  setActiveItem(SECTION_DEFAULTS[s.id] ?? s.items[0].id);
                  /* Characters and NPCs are separate rosters, so a selection
                     made in one means nothing in the other. Drop the index and
                     the deep-link pin rather than carry them across, or the
                     NPC screens open on whatever row the Characters screens
                     were left on. Programmatic jumps (_jumpTo, openActivity)
                     set the section themselves and are unaffected. */
                  setCtxRaw(current => ({ ...current, charIdx: 0, editCharId: undefined }));
                }}
              >
                <span className="ledger-tab-glyph">
                  <Icon name={s.icon} size={18} />
                </span>
                <span className="ledger-tab-text">
                  <span className="ledger-tab-label">{s.label}</span>
                  <span className="ledger-tab-blurb">{s.blurb}</span>
                </span>
                {s.count != null && <span className="ledger-tab-count">{s.count}</span>}
              </button>
            ))}

            <div className="ledger-sidebar-foot">
              <div className="utility-block">
                <span className="utility-eyebrow">Utility commands</span>
                {MENU_DATA.utilityCommands.map(c => (
                  <button key={c.cmd} className="utility-cmd">
                    <code>{c.cmd}</code>
                    <span>{c.label}</span>
                    {c.slow && <SlowTag />}
                  </button>
                ))}
              </div>
            </div>
          </nav>

          {/* Action column */}
          <section className="ledger-action">
            <div className="action-header">
              <div className="action-header-top">
                <div className="action-header-text">
                  <span className="reader-eyebrow">{section?.label}</span>
                  <h2>{item ? item.label : section?.label}</h2>
                </div>
                <span className="action-header-meta">
                  {section ? `${section.items.length} actions` : ''}
                  {section && section.items.filter(i => i.ai).length > 0 && (
                    <>
                      <span className="dot-sep">·</span>
                      {section.items.filter(i => i.ai).length} AI-powered
                    </>
                  )}
                </span>
              </div>
              <nav className="action-tabs">
                {(section as MenuSection | undefined)?.items.map((it: MenuItem, i: number) => (
                  <button
                    key={it.id}
                    className={`action-tab${it.id === activeItem ? ' active' : ''}${it.deprecated ? ' deprecated' : ''}`}
                    onClick={() => setActiveItem(it.id)}
                  >
                    <span className="tab-num">{String(i + 1).padStart(2, '0')}</span>
                    <span>{it.label}</span>
                    <span className="tab-tags">
                      {it.ai && <AiTag />}
                      {it.slow && <SlowTag />}
                      {it.hasSubmenu && <Icon name="chevron" size={10} />}
                    </span>
                  </button>
                ))}
              </nav>
            </div>

            <div className="action-body">
              {section && item && (
                <ScreenRouter section={section} item={item} ctx={enrichedCtx} setCtx={setCtx} />
              )}
            </div>
          </section>

          {/* The activity drawer is a sibling of the whole page, mounted by
              GlobalLayout, so it stays put when you navigate off the console. */}
        </div>
      </div>
    </ConsoleContext.Provider>
  );
}
