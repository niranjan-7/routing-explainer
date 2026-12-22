/** Writes harness/dist/reports.json from the same fixtures the tests use (real buildReport output). */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCENARIOS } from '../../scripts/lib/demo-plan';
import { overview } from '../../serverless/src/overview';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { lint } from '../../serverless/src/lint';
import { buildReport } from '../../serverless/src/report';
import { dataFor } from '../../serverless/test/fixtures';
import { brokenWorkspace } from '../../serverless/test/lint-fixtures';

const now = new Date('2026-12-04T10:20:00Z');
const reports = Object.fromEntries(SCENARIOS.map((s) => [s.key, buildReport(dataFor(s.key), now)]));
const dist = join(__dirname, 'dist');
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, 'reports.json'), JSON.stringify(reports, null, 2));
writeFileSync(join(dist, 'lint.json'), JSON.stringify(lint(brokenWorkspace(), now), null, 2));
writeFileSync(join(dist, 'overview.json'), JSON.stringify(overview(demoOverview(), now), null, 2));
console.log(`wrote ${Object.keys(reports).length} reports`);
