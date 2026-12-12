import type { ReactElement } from 'react';
import Link from 'next/link';
import { loadStoryIndex, storyHref, type StoryIndexNode } from '../../lib/stories';
import styles from './stories.module.css';

export const dynamic = 'force-dynamic';

interface CampaignGroup {
  name: string;
  stories: StoryIndexNode[];
}

function groupByCampaign(nodes: StoryIndexNode[]): CampaignGroup[] {
  const map = new Map<string, StoryIndexNode[]>();
  for (const node of nodes) {
    const key = node.campaign?.name ?? 'Unknown Campaign';
    const existing = map.get(key);
    if (existing) {
      existing.push(node);
    } else {
      map.set(key, [node]);
    }
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, stories]) => ({
      name,
      stories: stories.slice().sort((a, b) => (a.storyNumber ?? 0) - (b.storyNumber ?? 0)),
    }));
}

function sessionRange(stories: StoryIndexNode[]): string | null {
  const first = stories[0];
  const last = stories[stories.length - 1];
  if (!first || !last) {
    return null;
  }
  if (first === last) {
    return first.title;
  }
  return `Session 1 – Session ${String(stories.length)}`;
}

function CampaignCard({ group }: { group: CampaignGroup }): ReactElement {
  const count = group.stories.length;
  const range = sessionRange(group.stories);
  return (
    <article className={styles.card}>
      <h2 className={styles.cardName}>{group.name}</h2>
      <p className={styles.cardCount}>
        {count} {count === 1 ? 'session' : 'sessions'} recorded
      </p>
      {range !== null && <p className={styles.cardRange}>{range}</p>}
      <ul className={styles.sessionList}>
        {group.stories.map(story => (
          <li key={story.id}>
            <Link href={storyHref(story)} className={styles.sessionLink}>
              {story.storyNumber !== null && story.storyNumber !== undefined
                ? `Session ${String(story.storyNumber)}: `
                : ''}
              {story.title}
            </Link>
          </li>
        ))}
      </ul>
    </article>
  );
}

export default async function StoriesPage(): Promise<ReactElement> {
  let groups: CampaignGroup[] = [];
  let problem: string | null = null;
  try {
    groups = groupByCampaign(await loadStoryIndex());
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }

  const subtitle = problem
    ? 'Drupal could not be reached.'
    : groups.length === 0
      ? 'No stories recorded yet.'
      : `${String(groups.length)} ${groups.length === 1 ? 'campaign' : 'campaigns'} on record.`;

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <h1 className={styles.heading}>Chronicle</h1>
        <p className={styles.subtitle}>{subtitle}</p>
      </header>
      {problem ? (
        <p className={styles.empty}>{problem}</p>
      ) : groups.length > 0 ? (
        <div className={styles.grid}>
          {groups.map(group => (
            <CampaignCard key={group.name} group={group} />
          ))}
        </div>
      ) : (
        <p className={styles.empty}>No stories recorded yet.</p>
      )}
    </div>
  );
}
