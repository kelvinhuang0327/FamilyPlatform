/** Non-person, non-location tagging. Facts are supplied explicitly; no image or EXIF scanning. */
export interface GalleryTag {
  readonly id: string;
  readonly name: string;
  readonly parentTagId?: string | undefined;
}

export interface GalleryTagTreeNode {
  readonly tag: GalleryTag;
  readonly path: readonly string[];
  readonly depth: number;
  readonly children: GalleryTagTreeNode[];
}

export interface GalleryRuleFacts {
  readonly hasCameraInfo?: boolean;
  readonly brightness?: number;
  readonly greenRatio?: number;
  readonly blueRatio?: number;
  readonly redRatio?: number;
  readonly whiteRatio?: number;
  readonly darkRatio?: number;
  readonly colorVariance?: number;
}

export type GalleryConditionType = 'fileType' | keyof GalleryRuleFacts;
export type GalleryRuleOperator = 'equals' | 'notEquals' | 'greaterThan' | 'lessThan'
  | 'greaterThanOrEqual' | 'lessThanOrEqual';

export interface GalleryRuleCondition {
  readonly type: GalleryConditionType;
  readonly operator: GalleryRuleOperator;
  readonly value: string | number | boolean;
}

export interface GalleryTagRule {
  readonly id: string;
  readonly tagId: string;
  readonly enabled: boolean;
  readonly conditions: readonly GalleryRuleCondition[];
  readonly logicOperator: 'and' | 'or';
  readonly priority: number;
}

export class GalleryTagError extends Error {
  constructor(readonly code: 'invalid_tag' | 'invalid_rule' | 'invalid_facts' | 'tag_not_found'
    | 'rule_not_found' | 'media_not_found' | 'album_not_found' | 'tag_conflict' | 'tag_cycle') {
    super(code);
    this.name = 'GalleryTagError';
    delete this.stack;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every(key => keys.includes(key));

export const isGalleryTagId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim()
  && !/[\\/\u0000-\u001f\u007f]/.test(value) && !value.includes('..');

export function readGalleryTag(value: unknown): GalleryTag | undefined {
  if (!isRecord(value) || !isGalleryTagId(value.id) || typeof value.name !== 'string'
    || value.name.trim().length === 0 || value.name.trim().length > 240
    || (value.parentTagId !== undefined && !isGalleryTagId(value.parentTagId))) return undefined;
  // Projection deliberately excludes cached paths, evolution, and all unknown metadata.
  return { id: value.id, name: value.name.trim(),
    ...(value.parentTagId === undefined ? {} : { parentTagId: value.parentTagId }) };
}

const metricLimits = {
  brightness: 255, greenRatio: 1, blueRatio: 1, redRatio: 1,
  whiteRatio: 1, darkRatio: 1, colorVariance: 65535,
} as const;
const numericOperators = ['equals', 'notEquals', 'greaterThan', 'lessThan',
  'greaterThanOrEqual', 'lessThanOrEqual'];
const equalityOperators = ['equals', 'notEquals'];
const validMetric = (key: string, value: unknown): value is number =>
  Object.hasOwn(metricLimits, key) && typeof value === 'number' && Number.isFinite(value)
  && value >= 0 && value <= metricLimits[key as keyof typeof metricLimits];

export function readGalleryRuleFacts(value: unknown): GalleryRuleFacts | undefined {
  if (!isRecord(value) || !onlyKeys(value, ['hasCameraInfo', ...Object.keys(metricLimits)])) return undefined;
  for (const [key, fact] of Object.entries(value)) {
    if (key === 'hasCameraInfo' ? typeof fact !== 'boolean' : !validMetric(key, fact)) return undefined;
  }
  return { ...value } as GalleryRuleFacts;
}

export function readGalleryTagRule(value: unknown): GalleryTagRule | undefined {
  if (!isRecord(value) || !onlyKeys(value, ['id', 'tagId', 'enabled', 'conditions', 'logicOperator', 'priority'])
    || !isGalleryTagId(value.id) || value.id === 'apply' || !isGalleryTagId(value.tagId) || typeof value.enabled !== 'boolean'
    || !['and', 'or'].includes(String(value.logicOperator))
    || !Number.isSafeInteger(value.priority) || Number(value.priority) < 0 || Number(value.priority) > 1_000_000
    || !Array.isArray(value.conditions) || value.conditions.length === 0 || value.conditions.length > 32) return undefined;
  const conditions: GalleryRuleCondition[] = [];
  for (const condition of value.conditions) {
    if (!isRecord(condition) || !onlyKeys(condition, ['type', 'operator', 'value'])
      || typeof condition.type !== 'string' || typeof condition.operator !== 'string') return undefined;
    const { type, operator, value: expected } = condition;
    if (type === 'fileType') {
      if (!equalityOperators.includes(operator) || !['image', 'video'].includes(String(expected))
        || typeof expected !== 'string') return undefined;
    } else if (type === 'hasCameraInfo') {
      if (!equalityOperators.includes(operator) || typeof expected !== 'boolean') return undefined;
    } else if (!numericOperators.includes(operator) || !validMetric(type, expected)) return undefined;
    conditions.push({ type, operator, value: expected } as GalleryRuleCondition);
  }
  return { id: value.id, tagId: value.tagId, enabled: value.enabled, conditions,
    logicOperator: value.logicOperator as 'and' | 'or', priority: Number(value.priority) };
}

const compare = (actual: string | boolean | number, condition: GalleryRuleCondition): boolean => {
  switch (condition.operator) {
    case 'equals': return actual === condition.value;
    case 'notEquals': return actual !== condition.value;
    case 'greaterThan': return (actual as number) > (condition.value as number);
    case 'lessThan': return (actual as number) < (condition.value as number);
    case 'greaterThanOrEqual': return (actual as number) >= (condition.value as number);
    case 'lessThanOrEqual': return (actual as number) <= (condition.value as number);
  }
};

export function evaluateGalleryTagRule(
  input: unknown, media: { readonly mimeType: string }, facts?: GalleryRuleFacts,
): boolean {
  const rule = readGalleryTagRule(input);
  if (!rule?.enabled || (facts !== undefined && readGalleryRuleFacts(facts) === undefined)) return false;
  const results = rule.conditions.map(condition => {
    const actual = condition.type === 'fileType'
      ? (media.mimeType.startsWith('image/') ? 'image' : media.mimeType.startsWith('video/') ? 'video' : undefined)
      : facts?.[condition.type];
    // Missing evidence must also fail NOT_EQUALS; do not turn absence into a match.
    return actual !== undefined && compare(actual, condition);
  });
  return rule.logicOperator === 'and' ? results.every(Boolean) : results.some(Boolean);
}

export function evaluateGalleryTagRules(
  rules: readonly GalleryTagRule[], media: { readonly mimeType: string }, facts?: GalleryRuleFacts,
): string[] {
  return [...new Set([...rules].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .filter(rule => evaluateGalleryTagRule(rule, media, facts)).map(rule => rule.tagId))];
}

/** Parent pointers are authoritative. Derive paths rather than trusting cached lineage. */
export function galleryTagPath(tags: readonly GalleryTag[], tagId: string): GalleryTag[] {
  const byId = new Map(tags.map(tag => [tag.id, tag]));
  const path: GalleryTag[] = [];
  const visited = new Set<string>();
  let current: string | undefined = tagId;
  while (current !== undefined) {
    if (visited.has(current)) throw new GalleryTagError('tag_cycle');
    visited.add(current);
    const tag = byId.get(current);
    if (!tag) throw new GalleryTagError('tag_not_found');
    path.unshift(tag);
    current = tag.parentTagId;
  }
  return path;
}

export function validateGalleryTags(tags: readonly GalleryTag[]): void {
  const ids = new Set<string>();
  for (const tag of tags) {
    if (!readGalleryTag(tag) || ids.has(tag.id)) throw new GalleryTagError('invalid_tag');
    ids.add(tag.id);
  }
  for (const tag of tags) galleryTagPath(tags, tag.id);
}

export function galleryTagTree(tags: readonly GalleryTag[]): GalleryTagTreeNode[] {
  validateGalleryTags(tags);
  const nodes = new Map(tags.map(tag => {
    const path = galleryTagPath(tags, tag.id).slice(0, -1).map(parent => parent.id);
    return [tag.id, { tag, path, depth: path.length, children: [] } as GalleryTagTreeNode] as const;
  }));
  const roots: GalleryTagTreeNode[] = [];
  for (const node of nodes.values()) {
    if (node.tag.parentTagId === undefined) roots.push(node);
    else nodes.get(node.tag.parentTagId)!.children.push(node);
  }
  return roots;
}

export interface GalleryTagMedia {
  readonly importRunId: string;
  readonly mediaId: string;
  readonly mimeType: string;
  readonly tagIds?: readonly string[] | undefined;
  readonly albumIds?: readonly string[] | undefined;
}

export interface GalleryTagStorageTransaction {
  saveTags(tags: GalleryTag[]): void;
  updateTag(tag: GalleryTag): void;
  deleteTag(tagId: string): void;
  saveTagRule(rule: GalleryTagRule): void;
  deleteTagRule(ruleId: string): void;
  updateMediaTagIds(importRunId: string, mediaId: string, tagIds: string[]): number;
}

/** Adapter boundary implemented by the existing Gallery SQLite repository. */
export interface GalleryTagStorageAdapter {
  listTags(): GalleryTag[];
  listTagRules(): GalleryTagRule[];
  listCommittedMedia(): GalleryTagMedia[];
  findCommittedMediaById(mediaId: string): GalleryTagMedia | undefined;
  getAlbum(albumId: string): unknown;
  transaction<T>(operation: (tx: GalleryTagStorageTransaction) => T): T;
}

export class GalleryTagService {
  constructor(readonly storage: GalleryTagStorageAdapter) {}

  createTag(input: unknown): GalleryTag {
    const tag = readGalleryTag(input);
    if (!tag) throw new GalleryTagError('invalid_tag');
    return this.storage.transaction(tx => {
      const tags = this.storage.listTags();
      const existing = tags.find(item => item.id === tag.id);
      if (existing) {
        if (existing.name !== tag.name || existing.parentTagId !== tag.parentTagId) throw new GalleryTagError('tag_conflict');
        return existing;
      }
      validateGalleryTags([...tags, tag]);
      tx.saveTags([tag]);
      return tag;
    });
  }

  moveTag(tagId: string, parentTagId: string | null): GalleryTag {
    if (!isGalleryTagId(tagId) || (parentTagId !== null && !isGalleryTagId(parentTagId))) throw new GalleryTagError('invalid_tag');
    return this.storage.transaction(tx => {
      const tags = this.storage.listTags();
      const tag = tags.find(item => item.id === tagId);
      if (!tag) throw new GalleryTagError('tag_not_found');
      const moved: GalleryTag = { id: tag.id, name: tag.name, ...(parentTagId === null ? {} : { parentTagId }) };
      validateGalleryTags(tags.map(item => item.id === tagId ? moved : item));
      if (tag.parentTagId !== moved.parentTagId) tx.updateTag(moved);
      return moved;
    });
  }

  deleteTag(tagId: string): void {
    if (!isGalleryTagId(tagId)) throw new GalleryTagError('invalid_tag');
    this.storage.transaction(tx => {
      const tags = this.storage.listTags();
      validateGalleryTags(tags);
      const tag = tags.find(item => item.id === tagId);
      if (!tag) throw new GalleryTagError('tag_not_found');
      // Splice children into the deleted node's parent; preserve their subtrees.
      for (const child of tags.filter(item => item.parentTagId === tagId)) {
        tx.updateTag({ id: child.id, name: child.name, parentTagId: tag.parentTagId });
      }
      tx.deleteTag(tagId); // Adapter removes targeted rules and all media references atomically.
    });
  }

  saveRule(input: unknown): GalleryTagRule {
    const rule = readGalleryTagRule(input);
    if (!rule) throw new GalleryTagError('invalid_rule');
    return this.storage.transaction(tx => {
      if (!this.storage.listTags().some(tag => tag.id === rule.tagId)) throw new GalleryTagError('tag_not_found');
      tx.saveTagRule(rule);
      return rule;
    });
  }

  deleteRule(ruleId: string): void {
    if (!isGalleryTagId(ruleId)) throw new GalleryTagError('invalid_rule');
    this.storage.transaction(tx => {
      if (!this.storage.listTagRules().some(rule => rule.id === ruleId)) throw new GalleryTagError('rule_not_found');
      tx.deleteTagRule(ruleId);
    });
  }

  setManualTag(mediaId: string, tagId: string, present: boolean): string[] {
    if (!isGalleryTagId(mediaId) || !isGalleryTagId(tagId)) throw new GalleryTagError('invalid_tag');
    return this.storage.transaction(tx => {
      if (!this.storage.listTags().some(tag => tag.id === tagId)) throw new GalleryTagError('tag_not_found');
      const media = this.storage.findCommittedMediaById(mediaId);
      if (!media) throw new GalleryTagError('media_not_found');
      const ids = [...new Set(media.tagIds ?? [])].filter(id => present || id !== tagId);
      if (present && !ids.includes(tagId)) ids.push(tagId);
      if (JSON.stringify(ids) !== JSON.stringify(media.tagIds ?? [])) tx.updateMediaTagIds(media.importRunId, mediaId, ids);
      return ids;
    });
  }

  applyRules(options: { readonly albumId?: string; readonly factsByMediaId?: Readonly<Record<string, GalleryRuleFacts>> } = {}):
    { readonly evaluatedMediaCount: number; readonly changedMediaCount: number; readonly addedTagCount: number } {
    if (options.albumId !== undefined && !isGalleryTagId(options.albumId)) throw new GalleryTagError('invalid_tag');
    const facts = new Map<string, GalleryRuleFacts>();
    if (options.factsByMediaId !== undefined) {
      if (!isRecord(options.factsByMediaId)) throw new GalleryTagError('invalid_facts');
      for (const [id, input] of Object.entries(options.factsByMediaId)) {
        const parsed = readGalleryRuleFacts(input);
        if (!isGalleryTagId(id) || !parsed) throw new GalleryTagError('invalid_facts');
        facts.set(id, parsed);
      }
    }
    return this.storage.transaction(tx => {
      if (options.albumId !== undefined && !this.storage.getAlbum(options.albumId)) throw new GalleryTagError('album_not_found');
      const tags = this.storage.listTags();
      validateGalleryTags(tags);
      const ids = new Set(tags.map(tag => tag.id));
      const rules = this.storage.listTagRules().filter(rule => ids.has(rule.tagId));
      const media = this.storage.listCommittedMedia().filter(item => options.albumId === undefined || item.albumIds?.includes(options.albumId));
      if ([...facts.keys()].some(id => !media.some(item => item.mediaId === id))) throw new GalleryTagError('media_not_found');
      let changedMediaCount = 0;
      let addedTagCount = 0;
      for (const item of media) {
        const existing = [...new Set(item.tagIds ?? [])];
        const matched = evaluateGalleryTagRules(rules, item, facts.get(item.mediaId)).filter(id => !existing.includes(id));
        if (matched.length === 0) continue;
        tx.updateMediaTagIds(item.importRunId, item.mediaId, [...existing, ...matched]);
        changedMediaCount++;
        addedTagCount += matched.length;
      }
      return { evaluatedMediaCount: media.length, changedMediaCount, addedTagCount };
    });
  }
}
