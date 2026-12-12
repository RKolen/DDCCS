import type { ReactElement } from 'react';
import Link from 'next/link';
import type { StoryCharacter, StoryLink } from '../lib/stories';
import styles from '../../../frontend/src/templates/story.module.css';

export interface StoryViewProps {
  title: string;
  storyNumber: number | null;
  sessionDate: string | null;
  html: string | null;
  hooks: string[];
  characters: StoryCharacter[];
  prev: StoryLink | null;
  next: StoryLink | null;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function PartyPanel({ characters }: { characters: StoryCharacter[] }): ReactElement {
  return (
    <aside className={styles.partySidebar}>
      {characters.length > 0 && (
        <>
          <h3 className={styles.partyTitle}>The Party</h3>
          <ul className={styles.partyList}>
            {characters.map(character => (
              <li key={character.id} className={styles.partyCard}>
                <div className={styles.partyAvatar}>
                  {character.imageUrl ? (
                    <img
                      src={character.imageUrl}
                      alt={character.imageAlt}
                      className={styles.partyAvatarImg}
                    />
                  ) : (
                    <span className={styles.partyAvatarInitial}>
                      {character.title.charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
                <span className={styles.partyName}>{character.title}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}

/**
 * Story reader.
 *
 * Narration and the image wizard stay on the Gatsby app until those API
 * routes move. The body is shown open, on the same parchment styles.
 */
export function StoryView({
  title,
  storyNumber,
  sessionDate,
  html,
  hooks,
  characters,
  prev,
  next,
}: StoryViewProps): ReactElement {
  return (
    <div className={styles.page}>
      <Link href="/stories" className={styles.backLink}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
        All Stories
      </Link>

      <div className={styles.storyLayout}>
        <div />
        <div className={styles.storyMain}>
          <header className={styles.header}>
            <div className={styles.meta}>
              {storyNumber !== null && (
                <span className={styles.session}>Session {storyNumber}</span>
              )}
              {sessionDate && (
                <time className={styles.date} dateTime={sessionDate}>
                  {formatDate(sessionDate)}
                </time>
              )}
            </div>
            <h1 className={styles.title}>{title}</h1>
          </header>

          {html && (
            <div className={styles.scroll}>
              <div className={`${styles.scrollBody} ${styles.scrollBodyOpen}`}>
                <div className={styles.scrollBodyInner}>
                  <div className={styles.parchment}>
                    <div
                      className={styles.body}
                      dangerouslySetInnerHTML={{ __html: html }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {hooks.length > 0 && (
            <aside className={styles.hooks}>
              <h3 className={styles.hooksTitle}>Story Hooks</h3>
              <ul className={styles.hooksList}>
                {hooks.map((hook, index) => (
                  <li key={`hook-${String(index)}`} className={styles.hookItem}>{hook}</li>
                ))}
              </ul>
            </aside>
          )}

          <nav className={styles.storyNav} aria-label="Story navigation">
            {prev ? (
              <Link href={prev.href} className={styles.navBtn}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span className={styles.navBtnLabel}>
                  <span className={styles.navBtnEyebrow}>Previous</span>
                  <span className={styles.navBtnTitle}>{prev.title}</span>
                </span>
              </Link>
            ) : <span />}

            {next && (
              <Link href={next.href} className={`${styles.navBtn} ${styles.navBtnNext}`}>
                <span className={styles.navBtnLabel}>
                  <span className={styles.navBtnEyebrow}>Next</span>
                  <span className={styles.navBtnTitle}>{next.title}</span>
                </span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </Link>
            )}
          </nav>
        </div>
        <PartyPanel characters={characters} />
      </div>
    </div>
  );
}
