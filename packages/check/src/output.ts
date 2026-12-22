import type { LintFinding, LintReport } from '../../../serverless/src/types';

export interface Located extends LintFinding {
  /** The file the problem is in; for a queue, the queue file. */
  file: string;
  /** 1-based; null if the place can't be found in the text. */
  line: number | null;
}

/** Line of the finding's expression, or else of its filter's or workflow's name. A best guess when text repeats. */
export function lineOf(content: string, f: LintFinding): number | null {
  const name = /"(.*)"/.exec(f.location)?.[1];
  for (const wanted of [f.expression, name, f.workflow?.friendlyName]) {
    if (!wanted) continue;
    const once = JSON.stringify(wanted).slice(1, -1);
    const twice = JSON.stringify(once).slice(1, -1); // `configuration` as text inside JSON
    for (const needle of [once, twice]) {
      const at = content.indexOf(needle);
      if (at >= 0) return content.slice(0, at).split('\n').length;
    }
  }
  return null;
}

/** Text from a file must not be able to move the cursor or colour the terminal. */
const plain = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');

const LABEL = { error: 'error', warning: 'warning', info: 'note' } as const;
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

export function toText(findings: Located[], report: LintReport): string {
  const blocks = findings.map((f) => {
    const guess = f.certainty === 'possible' && f.severity !== 'info' ? 'possible ' : '';
    const where = f.line === null ? f.file : `${f.file}:${f.line}`;
    return [
      `${where}  ${guess}${LABEL[f.severity]}  ${f.location}`,
      `  ${f.message}`,
      ...(f.expression ? [`  > ${f.expression}`] : []),
      ...(f.hint ? [`  ${f.hint}`] : []),
    ]
      .map((l) => /^\s*/.exec(l)?.[0] + plain(l.trimStart()))
      .join('\n');
  });
  const n = (s: LintFinding['severity']) => findings.filter((f) => f.severity === s).length;
  const summary = `Checked ${count(report.workflowCount, 'workflow')}: ${count(n('error'), 'error')}, ${count(n('warning'), 'warning')}, ${count(n('info'), 'note')}.`;
  return [...blocks, summary].join('\n\n') + '\n';
}

export function toJson(findings: Located[], report: LintReport): string {
  return JSON.stringify({ ...report, findings }, null, 2) + '\n';
}

// https://docs.github.com/actions/reference/workflow-commands-for-github-actions
const data = (s: string): string =>
  s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const property = (s: string): string => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** Commands that make GitHub show each finding next to the line in a pull request. */
export function toGitHub(findings: Located[]): string {
  return findings
    .map((f) => {
      const level = { error: 'error', warning: 'warning', info: 'notice' }[f.severity];
      const line = f.line === null ? '' : `,line=${f.line}`;
      const message = [f.message, f.hint].filter(Boolean).join('\n');
      return `::${level} file=${property(f.file)}${line},title=${property(f.location)}::${data(message)}\n`;
    })
    .join('');
}
