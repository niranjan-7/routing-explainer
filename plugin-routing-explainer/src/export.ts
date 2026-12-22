import { bothRules, formatDuration, formatMoment, reasonText, STATUS_LABEL } from './format';
import type { HistoryResponse, RoutingReport } from './types';

export type Format = 'md' | 'json' | 'html';
/** What can be downloaded: the report of a waiting task, or the history of another one. */
export type Exportable =
  { kind: 'report'; data: RoutingReport } | { kind: 'history'; data: HistoryResponse };

export interface Download {
  name: string;
  type: string;
  content: string;
}

// ---------------------------------------------------------------------------------------------
// Hiding worker names

/**
 * Replaces every worker's name and SID by "Worker 1", "Worker 2", ... in ALL text of the data, not
 * just the name fields: names also turn up in verdicts, failing clauses and task attributes such
 * as a preferred agent. A name that is also an ordinary word is replaced there too: better one
 * replacement too many than a name left in.
 */
export function hideNames(e: Exportable): Exportable {
  const people = new Map<string, string>(); // SID -> name
  e.data.workers.forEach((w) => people.set(w.sid, w.friendlyName));
  if (e.kind === 'history') e.data.offers.forEach((o) => people.set(o.workerSid, o.workerName));

  const alias = new Map<string, string>();
  [...people]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .forEach(([sid, name], i) => {
      alias.set(sid.toLowerCase(), `Worker ${i + 1}`);
      // Two workers can share a name; text can't tell them apart, so the first one's alias is used.
      if (name && !alias.has(name.toLowerCase())) alias.set(name.toLowerCase(), `Worker ${i + 1}`);
    });
  if (alias.size === 0) return e;
  // Longest first, so that "ann lee" is not replaced as "ann".
  const words = [...alias.keys()]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${words.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const clean = (text: string): string =>
    text.replace(pattern, (_all, lead: string, word: string) => {
      return lead + (alias.get(word.toLowerCase()) ?? 'A worker');
    });
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return clean(clean(v)); // twice: "ann ann" shares one separator
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { kind: e.kind, data: walk(e.data) } as Exportable;
}

// ---------------------------------------------------------------------------------------------
// One simple document, written out as Markdown or HTML

type Cell = string | { code: string };
type Block =
  | { t: 'h'; text: string }
  | { t: 'p'; text: string }
  | { t: 'code'; text: string }
  | { t: 'list'; items: Cell[] }
  | { t: 'table'; head: string[]; rows: Cell[][] };
interface Doc {
  title: string;
  blocks: Block[];
}

const p = (text: string): Block => ({ t: 'p', text });
const h = (text: string): Block => ({ t: 'h', text });
const code = (text: string): Block => ({ t: 'code', text });

function reportDoc(r: RoutingReport): Doc {
  const b: Block[] = [
    p(r.verdict.summary),
    ...r.warnings.map((w) => p(`Note: ${w}`)),
    h('Task'),
    {
      t: 'table',
      head: ['Status', 'Channel', 'Age', 'Priority', 'Queue', 'Workflow'],
      rows: [
        [
          r.task.assignmentStatus,
          r.task.channel,
          formatDuration(r.task.ageSeconds),
          String(r.task.priority),
          r.task.queueName ?? 'none',
          r.workflow.friendlyName,
        ],
      ],
    },
    p('Task attributes used by the routing rules:'),
    code(JSON.stringify(r.task.attributes)),
    h('Filters'),
    {
      t: 'table',
      head: ['Filter', 'Result', 'Expression', 'Failed because'],
      rows: r.filterTrace.map((f) => [
        f.kind === 'default'
          ? 'Default filter'
          : (f.friendlyName ?? `Filter ${(f.index ?? 0) + 1}`),
        f.winner
          ? 'Used'
          : f.fallback
            ? 'Used if the one before is skipped'
            : f.matched
              ? 'Matches'
              : f.kind === 'default'
                ? 'Not needed'
                : 'No match',
        f.expression ? { code: f.expression } : '',
        f.parseError ?? f.failingClauses.join('; '),
      ]),
    },
    h('Routing steps'),
    {
      t: 'table',
      head: ['Step', 'Queue', 'Status', 'Workers must match', 'Skip if', 'Timeout'],
      rows: r.targetTrace.map((t) => [
        String(t.index + 1),
        t.queueName,
        STATUS_LABEL[t.status],
        { code: t.combinedExpression },
        t.skipIf ? { code: t.skipIf } : '',
        t.timeoutSeconds === null ? 'none' : formatDuration(t.timeoutSeconds),
      ]),
    },
  ];
  const problems = r.queues.flatMap((q) => q.problems.map((x) => `${q.name}: ${x}`));
  if (problems.length > 0) b.push(h('Queue problems'), { t: 'list', items: problems });
  const step = r.currentTargetIndex;
  b.push(h(step === null ? 'Workers' : `Workers for step ${step + 1}`));
  if (step === null) b.push(p('The task is not on any step.'));
  else
    b.push({
      t: 'table',
      head: ['Worker', 'Activity', 'Can take it', 'Why not'],
      rows: r.workers.map((w) => {
        const c = w.cells[step];
        return [
          w.friendlyName,
          w.activityName,
          c?.eligible ? 'yes' : 'no',
          c?.reasons.map(reasonText).join('; ') ?? '',
        ];
      }),
    });
  return { title: `Routing report for ${r.task.sid}`, blocks: b };
}

const VERDICT = {
  offered: 'was offered the task',
  could: 'matched and was available',
  unavailable: 'matched, but was not available',
  no_match: 'did not match',
} as const;

function historyDoc(x: HistoryResponse): Doc {
  const guess = (e: string): string => (e === 'guess' ? ' (guess)' : '');
  const b: Block[] = [
    p(x.summary),
    h('Task'),
    {
      t: 'table',
      head: ['Outcome', 'Channel', 'Workflow', 'Created', 'Ended'],
      rows: [
        [
          x.task.outcome + (x.task.reason ? ` (${x.task.reason})` : ''),
          x.task.channel,
          x.task.workflowName ?? 'unknown',
          formatMoment(x.task.createdAt),
          x.task.endedAt ? formatMoment(x.task.endedAt) : '',
        ],
      ],
    },
    p('Task attributes used by the routing rules:'),
    code(JSON.stringify(x.task.attributes)),
    h('Steps it went through'),
    {
      t: 'table',
      head: [
        'Step',
        'From',
        'Reached by',
        'Filter',
        'Queue',
        'Task matched',
        'Workers had to match',
      ],
      rows: x.steps.map((s, i) => [
        String(i + 1),
        formatMoment(s.at),
        s.reachedBy,
        s.isDefault ? 'Default filter' : (s.filterName ?? 'unnamed'),
        s.queueName ?? 'unknown',
        s.filterExpression ? { code: s.filterExpression } : '',
        s.queueExpression || s.targetExpression
          ? { code: bothRules(s.queueExpression, s.targetExpression) }
          : '',
      ]),
    },
  ];
  if (x.offers.length > 0)
    b.push(h('Who it was offered to'), {
      t: 'table',
      head: ['When', 'Worker', 'Answer', 'Attributes the rules read'],
      rows: x.offers.map((o) => [
        formatMoment(o.at),
        o.workerName,
        o.result,
        { code: JSON.stringify(o.attributes) },
      ]),
    });
  b.push(
    h(`Workers at ${formatMoment(x.decidedAt)}`),
    {
      t: 'table',
      head: ['Worker', 'Activity then', 'Result', 'Why not'],
      rows: x.workers.map((w) => [
        w.friendlyName + (w.deleted ? ' (deleted since)' : ''),
        w.activityName + guess(w.activityEvidence),
        VERDICT[w.verdict] + guess(w.attributesEvidence),
        w.failingClauses.join('; '),
      ]),
    },
    { t: 'list', items: x.notes },
  );
  return { title: `Routing history of ${x.task.sid}`, blocks: b };
}

// Names and attribute values come from the workspace, so both writers must escape everything.

const mdText = (s: string): string =>
  s.replace(/[\\`*_[\]<>|#]/g, '\\$&').replace(/\s*\n\s*/g, ' ');
/** A code span may contain backticks if its fence is longer. */
function mdCode(s: string, inTable: boolean): string {
  const text = s.replace(/\s*\n\s*/g, ' ');
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + (inTable ? text.replace(/\|/g, '\\|') : text) + pad + fence;
}
const mdCell = (c: Cell): string => (typeof c === 'string' ? mdText(c) : mdCode(c.code, true));

function toMarkdown(d: Doc, footer: string): string {
  const out = d.blocks.map((b) => {
    switch (b.t) {
      case 'h':
        return `## ${mdText(b.text)}`;
      case 'p':
        return mdText(b.text);
      case 'code':
        return mdCode(b.text, false);
      case 'list':
        return b.items.map((i) => `- ${mdCell(i)}`).join('\n');
      case 'table':
        return [b.head, b.head.map(() => '---'), ...b.rows.map((r) => r.map(mdCell))]
          .map((r) => `| ${r.join(' | ')} |`)
          .join('\n');
    }
  });
  return [`# ${mdText(d.title)}`, ...out, mdText(footer)].join('\n\n') + '\n';
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c] as string);
const htmlCell = (c: Cell): string =>
  typeof c === 'string' ? esc(c) : `<code>${esc(c.code)}</code>`;

const STYLE = `body{font:16px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#121c2d;background:#fff}
table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #cacdd8;padding:.5rem;text-align:left;vertical-align:top}
th{background:#f4f4f6}code{font-size:.9em;overflow-wrap:anywhere}footer{color:#606b85;margin-top:2rem}`;

/** One file with no scripts and nothing loaded from elsewhere. */
function toHtml(d: Doc, footer: string): string {
  const row = (tag: string, cells: string[]) =>
    `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
  const body = d.blocks.map((b) => {
    switch (b.t) {
      case 'h':
        return `<h2>${esc(b.text)}</h2>`;
      case 'p':
        return `<p>${esc(b.text)}</p>`;
      case 'code':
        return `<p><code>${esc(b.text)}</code></p>`;
      case 'list':
        return `<ul>${b.items.map((i) => `<li>${htmlCell(i)}</li>`).join('')}</ul>`;
      case 'table':
        return `<table><thead>${row('th', b.head.map(esc))}</thead><tbody>${b.rows
          .map((r) => row('td', r.map(htmlCell)))
          .join('')}</tbody></table>`;
    }
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${esc(d.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${esc(d.title)}</h1>
${body.join('\n')}
<footer>${esc(footer)}</footer>
</body>
</html>
`;
}

const TYPES: Record<Format, string> = {
  md: 'text/markdown;charset=utf-8',
  json: 'application/json',
  html: 'text/html;charset=utf-8',
};

export function makeDownload(e: Exportable, format: Format, withoutNames: boolean): Download {
  const x = withoutNames ? hideNames(e) : e;
  const at = x.data.generatedAt;
  const footer = `Made by Routing Explainer at ${formatMoment(at)}.${withoutNames ? ' Worker names are hidden.' : ''}`;
  const doc = x.kind === 'report' ? reportDoc(x.data) : historyDoc(x.data);
  const content =
    format === 'json'
      ? JSON.stringify({ kind: x.kind, namesHidden: withoutNames, ...x.data }, null, 2) + '\n'
      : format === 'md'
        ? toMarkdown(doc, footer)
        : toHtml(doc, footer);
  const stamp = at.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return {
    name: `routing-${x.kind}-${x.data.task.sid.slice(-6)}-${stamp}.${format}`,
    type: TYPES[format],
    content,
  };
}

/** Hands the file to the browser. Nothing is sent anywhere. */
export function saveFile(d: Download): void {
  const url = URL.createObjectURL(new Blob([d.content], { type: d.type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = d.name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
