// Product tags the storefronts understand for their product rails.
export const FEATURED_TAG = 'destaque';
export const NEW_TAG = 'novidade';

export const hasProductTag = (p: { tags?: string[] }, tag: string) =>
  (p.tags ?? []).some((t) => t.toLowerCase() === tag);
