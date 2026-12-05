// Product tags the storefronts understand for their product rails.
export const FEATURED_TAG = 'destaque';
export const NEW_TAG = 'novidade';

export const hasProductTag = (p: { tags?: string[] }, tag: string) =>
  (p.tags ?? []).some((t) => t.toLowerCase() === tag);

export function withProductTag(tags: readonly string[] | undefined, tag: string, on: boolean) {
  const rest = [...new Set((tags ?? []).filter((t) => t.toLowerCase() !== tag))];
  return on ? [...rest, tag] : rest;
}
