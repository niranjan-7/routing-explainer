import * as React from 'react';
import { render } from '@testing-library/react';
import { Theme } from '@twilio-paste/core/theme';
import type { Api } from '../src/api';
import { buildReport } from '../../serverless/src/report';
import { dataFor } from '../../serverless/test/fixtures';
import type { ScenarioKey } from '../../scripts/lib/demo-plan';
import type { RoutingReport } from '../src/types';

export const SID = 'WT' + 'a'.repeat(32);

export const reportFor = (key: ScenarioKey): RoutingReport =>
  buildReport(dataFor(key), new Date('2026-12-04T10:20:00Z'));

export function fakeApi(over: Partial<Api> = {}): Api {
  return {
    report: jest.fn().mockRejectedValue(new Error('report not stubbed')),
    verify: jest.fn().mockRejectedValue(new Error('verify not stubbed')),
    timeline: jest
      .fn()
      .mockResolvedValue({ generatedAt: '2026-12-04T10:20:00Z', events: [], note: null }),
    pendingTasks: jest
      .fn()
      .mockResolvedValue({ generatedAt: '2026-12-04T10:20:00Z', tasks: [], hasMore: false }),
    lint: jest.fn().mockRejectedValue(new Error('lint not stubbed')),
    whatIf: jest.fn().mockRejectedValue(new Error('whatIf not stubbed')),
    overview: jest.fn().mockRejectedValue(new Error('overview not stubbed')),
    suggest: jest.fn().mockRejectedValue(new Error('suggest not stubbed')),
    finished: jest.fn().mockRejectedValue(new Error('finished not stubbed')),
    workflows: jest.fn().mockRejectedValue(new Error('workflows not stubbed')),
    tryWorkflow: jest.fn().mockRejectedValue(new Error('tryWorkflow not stubbed')),
    tryPast: jest.fn().mockRejectedValue(new Error('tryPast not stubbed')),
    gaps: jest.fn().mockRejectedValue(new Error('gaps not stubbed')),
    map: jest.fn().mockRejectedValue(new Error('map not stubbed')),
    history: jest.fn().mockRejectedValue(new Error('history not stubbed')),
    ...over,
  } as Api;
}

export const renderWithTheme = (ui: React.ReactElement) =>
  render(<Theme.Provider theme="default">{ui}</Theme.Provider>);
