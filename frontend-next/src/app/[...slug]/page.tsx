import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { notFound } from 'next/navigation';
import { StoryView } from '../../components/StoryView';
import {
  loadStoryIndex,
  loadStoryPage,
  neighborLinks,
  partyOf,
  type StoryLink,
} from '../../lib/stories';
import styles from '../stories/stories.module.css';

export const dynamic = 'force-dynamic';

interface SlugPageProps {
  params: Promise<{ slug: string[] }>;
}

async function pathFrom(params: SlugPageProps['params']): Promise<string> {
  const { slug } = await params;
  return `/${slug.join('/')}`;
}

export async function generateMetadata({ params }: SlugPageProps): Promise<Metadata> {
  try {
    const resolved = await loadStoryPage(await pathFrom(params));
    const title = resolved.kind === 'story' ? resolved.story.title : 'Story';
    return { title: `${title} | D&D Consultant` };
  } catch {
    return { title: 'Story | D&D Consultant' };
  }
}

export default async function StoryByPath({ params }: SlugPageProps): Promise<ReactElement> {
  const path = await pathFrom(params);
  let resolved;
  try {
    resolved = await loadStoryPage(path);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return (
      <div className={styles.page}>
        <p className={styles.empty}>{message}</p>
      </div>
    );
  }

  if (resolved.kind === 'missing') {
    notFound();
  }
  if (resolved.kind === 'other') {
    return (
      <div className={styles.page}>
        <p className={styles.empty}>
          {path} resolved to {resolved.typeName}. This pass renders stories.
        </p>
      </div>
    );
  }

  const story = resolved.story;
  let neighbors: { prev: StoryLink | null; next: StoryLink | null } = {
    prev: null,
    next: null,
  };
  try {
    neighbors = neighborLinks(await loadStoryIndex(), story.id);
  } catch {
    neighbors = { prev: null, next: null };
  }
  return (
    <StoryView
      title={story.title}
      storyNumber={story.storyNumber}
      sessionDate={story.sessionDate}
      html={story.body?.processed ?? null}
      hooks={(story.storyHooks ?? []).map(hook => hook.value)}
      characters={partyOf(story)}
      prev={neighbors.prev}
      next={neighbors.next}
    />
  );
}
