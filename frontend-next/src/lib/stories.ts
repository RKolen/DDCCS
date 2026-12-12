import { cache } from 'react';
import { drupalCredentials } from './env';
import { drupalQuery, mediaUrl } from './drupal';

/** One row of the chronicle index. */
export interface StoryIndexNode {
  id: string;
  title: string;
  path: string | null;
  storyNumber: number | null;
  campaign: { name: string } | null;
}

interface StoryImage {
  mediaImage: { url: string; alt: string } | null;
}

interface StoryCharacterRef {
  id: string | null;
  title: string;
  image: StoryImage | null;
}

/** A story node, as the detail route renders it. */
export interface StoryEntity {
  id: string;
  title: string;
  path: string | null;
  storyNumber: number | null;
  sessionDate: string | null;
  body: { value: string; processed: string } | null;
  storyHooks: Array<{ value: string }> | null;
  campaign: {
    name: string;
    currentParty: StoryCharacterRef[] | null;
  } | null;
}

export interface StoryCharacter {
  id: string;
  title: string;
  imageUrl: string | null;
  imageAlt: string;
}

export type ResolvedRoute =
  | { kind: 'story'; story: StoryEntity }
  | { kind: 'other'; typeName: string }
  | { kind: 'missing' };

interface StoriesQuery {
  nodeStories: { nodes: StoryIndexNode[] };
}

interface RouteQuery {
  route: {
    __typename: string;
    entity?: { __typename: string } & Partial<StoryEntity> | null;
  } | null;
}

interface NodeQuery {
  node: ({ __typename: string } & Partial<StoryEntity>) | null;
}

const STORY_FIELDS = `
  id
  title
  path
  storyNumber
  sessionDate
  body { value processed }
  storyHooks { value }
  campaign {
    ... on TermCampaign {
      name
      currentParty {
        ... on NodeCharacter {
          id
          title
          image {
            ... on MediaImage {
              mediaImage { url alt }
            }
          }
        }
      }
    }
  }
`;

const STORIES_QUERY = `
  query StoriesCampaignIndex {
    nodeStories(first: 100) {
      nodes {
        id
        title
        path
        storyNumber
        campaign {
          ... on TermCampaign { name }
        }
      }
    }
  }
`;

const ROUTE_QUERY = `
  query StoryByPath($path: String!) {
    route(path: $path) {
      __typename
      ... on RouteInternal {
        entity {
          __typename
          ... on NodeStory { ${STORY_FIELDS} }
        }
      }
    }
  }
`;

const NODE_QUERY = `
  query StoryById($id: ID!) {
    node(id: $id) {
      __typename
      ... on NodeStory { ${STORY_FIELDS} }
    }
  }
`;

/** Gatsby created id-only paths when a story had no Drupal path. */
const ID_PATH = /^\/stories\/([^/]+)$/;

export const loadStoryIndex = cache(async (): Promise<StoryIndexNode[]> => {
  const data = await drupalQuery<StoriesQuery>(STORIES_QUERY);
  return data.nodeStories.nodes;
});

function asStory(node: Partial<StoryEntity> | null | undefined): StoryEntity | null {
  if (!node?.id || !node.title) {
    return null;
  }
  const campaign = node.campaign?.name
    ? {
      name: node.campaign.name,
      currentParty: node.campaign.currentParty ?? null,
    }
    : null;
  return {
    id: node.id,
    title: node.title,
    path: node.path ?? null,
    storyNumber: node.storyNumber ?? null,
    sessionDate: node.sessionDate ?? null,
    body: node.body ?? null,
    storyHooks: node.storyHooks ?? null,
    campaign,
  };
}

async function loadByRoute(path: string): Promise<ResolvedRoute> {
  const data = await drupalQuery<RouteQuery>(ROUTE_QUERY, { path });
  if (!data.route) {
    return { kind: 'missing' };
  }
  if (data.route.__typename !== 'RouteInternal') {
    return { kind: 'other', typeName: data.route.__typename };
  }
  const entity = data.route.entity;
  if (!entity) {
    return { kind: 'missing' };
  }
  if (entity.__typename !== 'NodeStory') {
    return { kind: 'other', typeName: entity.__typename };
  }
  const story = asStory(entity);
  if (!story) {
    return { kind: 'missing' };
  }
  return { kind: 'story', story };
}

async function loadById(id: string): Promise<ResolvedRoute> {
  const data = await drupalQuery<NodeQuery>(NODE_QUERY, { id });
  if (!data.node) {
    return { kind: 'missing' };
  }
  if (data.node.__typename !== 'NodeStory') {
    return { kind: 'other', typeName: data.node.__typename };
  }
  const story = asStory(data.node);
  if (!story) {
    return { kind: 'missing' };
  }
  return { kind: 'story', story };
}

/** Resolve a URL path to a story, falling back to `node(id:)` for `/stories/<id>`. */
export const loadStoryPage = cache(async (path: string): Promise<ResolvedRoute> => {
  const resolved = await loadByRoute(path);
  if (resolved.kind !== 'missing') {
    return resolved;
  }
  const match = ID_PATH.exec(path);
  if (!match?.[1]) {
    return resolved;
  }
  return loadById(match[1]);
});

export interface StoryLink {
  href: string;
  title: string;
}

export function storyHref(node: { id: string; path: string | null }): string {
  return node.path && node.path.startsWith('/') ? node.path : `/stories/${node.id}`;
}

/**
 * Previous and next stories, in session-number order across the index.
 *
 * The index is the first 100 stories, the same cap Gatsby pages use today.
 */
export function neighborLinks(
  stories: StoryIndexNode[],
  currentId: string,
): { prev: StoryLink | null; next: StoryLink | null } {
  const ordered = stories
    .slice()
    .sort((a, b) => (a.storyNumber ?? 0) - (b.storyNumber ?? 0));
  const index = ordered.findIndex(story => story.id === currentId);
  if (index < 0) {
    return { prev: null, next: null };
  }
  const prev = index > 0 ? ordered[index - 1] : undefined;
  const next = index < ordered.length - 1 ? ordered[index + 1] : undefined;
  const linkOf = (story: StoryIndexNode): StoryLink => ({
    href: storyHref(story),
    title: story.title,
  });
  return {
    prev: prev ? linkOf(prev) : null,
    next: next ? linkOf(next) : null,
  };
}

/** Party members, with media URLs the browser can load. */
export function partyOf(story: StoryEntity): StoryCharacter[] {
  const creds = drupalCredentials();
  const drupalUrl = creds?.drupalUrl ?? '';
  const party = story.campaign?.currentParty ?? [];
  return party.flatMap(character => {
    if (!character.title) {
      return [];
    }
    const raw = character.image?.mediaImage?.url ?? '';
    return [{
      id: character.id ?? character.title,
      title: character.title,
      imageUrl: raw ? mediaUrl(drupalUrl, raw) : null,
      imageAlt: character.image?.mediaImage?.alt || character.title,
    }];
  });
}
