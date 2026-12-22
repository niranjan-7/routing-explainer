import type { LintData } from '../../../serverless/src/data';
import type { JsonValue } from '../../../serverless/src/types';

/** A file we can't use. The message says what was expected. */
export class InputError extends Error {}

type Item = Record<string, unknown>;
const isObject = (v: unknown): v is Item =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** The Twilio CLI writes `friendlyName`, the REST API `friendly_name`: both are accepted. */
const field = (o: Item, camel: string): unknown =>
  o[camel] ?? o[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
const text = (o: Item, camel: string): string => {
  const v = field(o, camel);
  return typeof v === 'string' ? v : '';
};

export function parseJson(file: string, content: string): unknown {
  try {
    return JSON.parse(content.replace(/^\uFEFF/, '')); // PowerShell writes a byte order mark
  } catch (e) {
    throw new InputError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
}

/** A plain list, or a REST API page such as `{ "task_queues": [...], "meta": {...} }`. */
function items(file: string, content: string, key: string): Item[] {
  const v = parseJson(file, content);
  const list = isObject(v) ? v[key] : v;
  if (!Array.isArray(list) || !list.every(isObject))
    throw new InputError(`${file} should hold a list, or an object with "${key}".`);
  return list;
}

function attributes(v: unknown): Record<string, JsonValue> {
  let parsed = v;
  if (typeof v === 'string') {
    try {
      parsed = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return isObject(parsed) ? (parsed as Record<string, JsonValue>) : {};
}

export type Workflow = LintData['workflows'][number];

/**
 * The workflows in a file: a bare configuration (`{ "task_routing": ... }`), a workflow as Twilio
 * returns it, or a list of those.
 */
export function readWorkflows(file: string, content: string): Workflow[] {
  const v = parseJson(file, content);
  if (isObject(v) && 'task_routing' in v)
    return [{ sid: file, friendlyName: file, configuration: JSON.stringify(v) }];
  const list = isObject(v) && Array.isArray(v.workflows) ? v.workflows : Array.isArray(v) ? v : [v];
  if (list.length === 0) throw new InputError(`${file} holds no workflow.`);
  return list.map((w: unknown, i) => {
    const c = isObject(w) ? w.configuration : undefined;
    if (!isObject(w) || (typeof c !== 'string' && !isObject(c)))
      throw new InputError(
        `${file} is not a workflow: it needs "task_routing", or a "configuration" that holds it.`,
      );
    return {
      sid: `${file}#${i}`,
      friendlyName: text(w, 'friendlyName') || file,
      configuration: typeof c === 'string' ? c : JSON.stringify(c),
    };
  });
}

export function readQueues(file: string, content: string): LintData['queues'] {
  return items(file, content, 'task_queues').map((q) => ({
    sid: text(q, 'sid'),
    friendlyName: text(q, 'friendlyName'),
    targetWorkers: text(q, 'targetWorkers'),
    maxReservedWorkers: 1,
    taskOrder: 'FIFO',
  }));
}

export function readWorkers(file: string, content: string): LintData['workers'] {
  return items(file, content, 'workers').map((w) => ({
    sid: text(w, 'sid'),
    friendlyName: text(w, 'friendlyName'),
    activitySid: text(w, 'activitySid'),
    activityName: text(w, 'activityName'),
    attributes: attributes(w.attributes),
  }));
}
