import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HELP, run } from '../src/cli';

const example = (name: string) => readFileSync(join(__dirname, '../examples', name), 'utf8');
const Q = 'WQ_support';
const config = (expression: string, target: object = { queue: Q }) => ({
  task_routing: {
    filters: [{ filter_friendly_name: 'F', expression, targets: [target] }],
    default_filter: { queue: Q },
  },
});
const queues = [{ sid: Q, friendlyName: 'Support', targetWorkers: 'skills HAS "support"' }];
const workers = [{ sid: 'WK1', friendlyName: 'ann', attributes: '{"skills":["support"]}' }];

function check(files: Record<string, unknown>, args: string[], env = {}) {
  let out = '';
  let err = '';
  const code = run(args, {
    read: (f) => {
      if (!(f in files)) throw new Error('no such file');
      const v = files[f];
      return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
    },
    out: (t) => (out += t),
    err: (t) => (err += t),
    env,
  });
  return { code, out, err };
}

describe('routing-check', () => {
  it('passes a good workflow with nothing but the file', () => {
    const r = check({ 'w.json': example('good.json') }, ['w.json']);
    expect(r).toEqual({
      code: 0,
      out: 'Checked 1 workflow: 0 errors, 0 warnings, 0 notes.\n',
      err: '',
    });
  });

  it('points at the line of every mistake in the broken example', () => {
    const text = example('broken.json');
    const { code, out } = check({ 'w.json': text }, ['w.json']);
    expect(code).toBe(1);
    expect(out).toContain('w.json:6  possible error  Filter "Billing"');
    expect(out).toContain('curly quotes');
    expect(out).toContain('w.json:14  error  Filter "Support", step 2');
    expect(out).toContain('w.json:19  error  Filter "Urgent support"');
    expect(out).toContain('no default filter');
    expect(out).toContain('3 errors, 1 warning');
  });

  it('does not complain about lists it was not given', () => {
    const skip = `workers.WA${'a'.repeat(32)} == 0`;
    const w = config('a == 1', {
      queue: 'WQ_x',
      expression: 'worker.skils HAS "x"',
      skip_if: skip,
    });
    expect(check({ w }, ['w']).code).toBe(0);
  });

  it('checks queues and workers when given, and points at the queue file', () => {
    const files = { w: config('a == 1', { queue: 'WQ_gone' }), q: queues, k: workers };
    expect(check(files, ['w', '--queues', 'q']).out).toContain('WQ_gone does not exist');
    const typo = [{ ...queues[0], targetWorkers: 'skils HAS "support"' }];
    const r = check({ ...files, w: config('a == 1'), q: typo }, [
      ...['--workers', 'k', '--queues', 'q', 'w'],
    ]);
    expect(r.out).toContain('Did you mean "skills"?');
    expect(r.out).toMatch(/^q:5 {2}/m);
    expect(r.code).toBe(0); // warnings only
    expect(
      check({ ...files, w: config('a == 1'), q: typo, k: workers }, [
        ...['--strict', '--workers', 'k', '--queues', 'q', 'w'],
      ]).code,
    ).toBe(1);
  });

  it('reads what the Twilio CLI and API write', () => {
    const c = config('a == 1 AND a == 2');
    const forms = [
      [{ friendlyName: 'Main', configuration: JSON.stringify(c) }],
      { friendly_name: 'Main', configuration: JSON.stringify(c) },
      { workflows: [{ friendly_name: 'Main', configuration: c }], meta: {} },
      '\uFEFF' + JSON.stringify(c),
    ];
    for (const w of forms) {
      const { code, out } = check({ w }, ['w']);
      expect(code).toBe(1);
      expect(out).toContain('contradict');
      expect(out).toMatch(/^w:\d+ /);
    }
    const api = { task_queues: [{ sid: Q, friendly_name: 'S', target_workers: 'x ==' }] };
    const r = check({ w: config('a == 1'), q: api }, ['--queues', 'q', 'w']);
    expect(r.out).toContain('Queue "S"');
  });

  it('names the workflow when a file holds several', () => {
    const list = ['One', 'Two'].map((friendlyName, i) => ({
      friendlyName,
      configuration: JSON.stringify(i === 0 ? config('a == 1') : { task_routing: { filters: [] } }),
    }));
    const { out } = check({ w: list }, ['w']);
    expect(out).toContain('w:7  warning  Workflow "Two", whole workflow');
    expect(out).not.toContain('"One"');
  });

  it('checks several files and names each', () => {
    const files = { a: config('x == 1 AND x == 2'), b: config('x == 1'), c: config('y ==') };
    const { out } = check(files, ['a', 'b', 'c', 'a']);
    expect(out).toMatch(/^a:/m);
    expect(out).toMatch(/^c:/m);
    expect(out).not.toMatch(/^b:/m);
    expect(out).toContain('Checked 3 workflows');
  });

  it('writes JSON', () => {
    const r = check({ w: config('x ==') }, ['--json', 'w'], { GITHUB_ACTIONS: 'true' });
    expect(JSON.parse(r.out)).toMatchObject({
      findings: [{ rule: 'broken_expression', file: 'w', line: 6 }],
    });
  });

  it('adds notes for GitHub that file contents cannot forge', () => {
    const evil = '100%\n::error::fake\u001b[31m';
    const w = config('x ==');
    w.task_routing.filters[0]!.filter_friendly_name = evil;
    const { out } = check({ 'a,b:c.json': w }, ['a,b:c.json'], { GITHUB_ACTIONS: 'true' });
    const commands = out.split('\n').filter((l) => l.startsWith('::'));
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(
      /^::error file=a%2Cb%3Ac\.json,line=6,title=Filter "100%25%0A%3A%3A/,
    );
    expect(check({ w }, ['w']).out).not.toContain('\u001b');
    expect(check({ w }, ['w']).out).not.toContain('::error::fake\n');
  });

  it.each([
    [[], /at least one workflow/],
    [['--what', 'w'], /Unknown option --what/],
    [['w', '--queues'], /needs a file/],
    [['gone.json'], /Cannot read gone\.json/],
    [['bad'], /bad is not valid JSON/],
    [['other'], /not a workflow/],
    [['empty'], /holds no workflow/],
    [['w', '--queues', 'other'], /should hold a list/],
  ])('explains %j', (args, message) => {
    const files = { w: config('a == 1'), bad: '{', other: { a: 1 }, empty: [] };
    const r = check(files, args);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toMatch(message);
  });

  it('shows help, and takes odd file names after --', () => {
    expect(check({}, ['--help'])).toEqual({ code: 0, out: HELP, err: '' });
    expect(check({ '-w.json': config('a == 1') }, ['--', '-w.json']).code).toBe(0);
  });
});
