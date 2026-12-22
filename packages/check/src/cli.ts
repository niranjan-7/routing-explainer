import { lint } from '../../../serverless/src/lint';
import { InputError, readQueues, readWorkers, readWorkflows, type Workflow } from './input';
import { lineOf, toGitHub, toJson, toText, type Located } from './output';

export const HELP = `Finds mistakes in Twilio TaskRouter workflow files. Reads files only: no Twilio account needed.

Usage: routing-check [options] <workflow.json> [more.json ...]

A workflow file holds {"task_routing": ...}, or a workflow as the Twilio CLI or API returns it.

Options:
  --queues <file>    Task queues, to also check that queues exist and fit their steps
  --workers <file>   Workers, to also find rules nobody matches and likely misspellings
  --strict           Fail on warnings too
  --json             Write the findings as JSON
  --help             Show this text

Exit code: 0 nothing to fix, 1 problems found, 2 a file or option can't be used.
`;

export interface Io {
  read(file: string): string;
  out(text: string): void;
  err(text: string): void;
  env: Record<string, string | undefined>;
}

interface Options {
  files: string[];
  queues?: string;
  workers?: string;
  strict: boolean;
  json: boolean;
  help: boolean;
}

function parseArgs(args: string[]): Options {
  const o: Options = { files: [], strict: false, json: false, help: false };
  let onlyFiles = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (onlyFiles || !a.startsWith('-')) o.files.push(a);
    else if (a === '--') onlyFiles = true;
    else if (a === '--strict') o.strict = true;
    else if (a === '--json') o.json = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--queues' || a === '--workers') {
      const file = args[++i];
      if (!file) throw new InputError(`${a} needs a file.`);
      o[a === '--queues' ? 'queues' : 'workers'] = file;
    } else throw new InputError(`Unknown option ${a}. See --help.`);
  }
  return o;
}

export function run(args: string[], io: Io): number {
  try {
    const o = parseArgs(args);
    if (o.help) {
      io.out(HELP);
      return 0;
    }
    if (o.files.length === 0) throw new InputError('Name at least one workflow file. See --help.');

    const contents = new Map<string, string>();
    const read = (file: string): string => {
      let content = contents.get(file);
      if (content === undefined) {
        try {
          content = io.read(file);
        } catch (e) {
          throw new InputError(`Cannot read ${file}: ${(e as Error).message}`);
        }
        contents.set(file, content);
      }
      return content;
    };
    const source = new Map<string, string>(); // workflow -> file
    const workflows: Workflow[] = [...new Set(o.files)].flatMap((file) => {
      const found = readWorkflows(file, read(file));
      found.forEach((w) => source.set(w.sid, file));
      return found;
    });

    const report = lint({
      workflows,
      queues: o.queues ? readQueues(o.queues, read(o.queues)) : [],
      workers: o.workers ? readWorkers(o.workers, read(o.workers)) : [],
      activities: [],
      taskAttributes: [],
      unknown: { queues: !o.queues, activities: true },
    });
    const findings = report.findings.map((f): Located => {
      const file = (f.workflow && source.get(f.workflow.sid)) ?? o.queues ?? '';
      const line = lineOf(contents.get(file) ?? '', f);
      const crowded = workflows.filter((w) => source.get(w.sid) === file).length > 1;
      const location =
        f.workflow && crowded
          ? `Workflow "${f.workflow.friendlyName}", ${f.location.replace(/^[A-Z]/, (c) => c.toLowerCase())}`
          : f.location;
      return { ...f, location, file, line };
    });

    io.out(o.json ? toJson(findings, report) : toText(findings, report));
    if (!o.json && io.env.GITHUB_ACTIONS === 'true') io.out(toGitHub(findings));
    const bad = findings.some(
      (f) => f.severity === 'error' || (o.strict && f.severity === 'warning'),
    );
    return bad ? 1 : 0;
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    io.err(`routing-check: ${e.message}\n`);
    return 2;
  }
}
