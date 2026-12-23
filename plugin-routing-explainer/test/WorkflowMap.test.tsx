import * as React from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { workflowMap } from '../../serverless/src/map';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { ApiError } from '../src/api';
import type { WorkflowMapResponse } from '../src/types';
import { ExplainerView } from '../src/views/ExplainerView';
import { fakeApi, renderWithTheme } from './helpers';

const demo = workflowMap(demoOverview(), 'WW1');
const list = {
  generatedAt: '',
  queues: [],
  workflows: ['WW1', 'WW2'].map((sid) => ({ sid, friendlyName: `Flow ${sid}`, configuration: '' })),
};
const openTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Workflow map' }));
const show = async (map: Partial<WorkflowMapResponse> = {}) => {
  const api = fakeApi({
    workflows: jest.fn().mockResolvedValue(list),
    map: jest.fn().mockResolvedValue({ ...demo, ...map }),
  });
  renderWithTheme(<ExplainerView api={api} />);
  await act(async () => undefined);
  expect(api.workflows).not.toHaveBeenCalled();
  openTab();
  return { api, shown: await screen.findByTestId('map') };
};

describe('Workflow map tab', () => {
  it('draws the first workflow, with waiting tasks on their steps', async () => {
    const { api, shown } = await show();
    expect(api.map).toHaveBeenCalledWith('WW1');
    expect(shown).toHaveTextContent('5 tasks waiting in this workflow.');
    const language = screen.getByTestId('map-filter-2');
    expect(language).toHaveTextContent("2. Languagelanguage == 'fr' OR language == 'de'");
    expect(language).toHaveTextContent('Step 1: French0 of 1 worker available');
    expect(language).toHaveTextContent(
      'after 30m 00sat once if nobody is free and workers.available == 0',
    );
    expect(language).toHaveTextContent('1 task waiting, up to 5m 00s');
    expect(language).toHaveTextContent('canceled after 1h 00m');
    const last = screen.getByTestId('map-filter-4');
    expect(last).toHaveTextContent('Every task that no filter matches');
    expect(last).toHaveTextContent('waits until someone takes it');
  });

  it('draws another workflow when chosen, ignoring a late answer', async () => {
    const answers: ((m: WorkflowMapResponse) => void)[] = [];
    const map = jest.fn(() => new Promise<WorkflowMapResponse>((r) => answers.push(r)));
    const api = fakeApi({ workflows: jest.fn().mockResolvedValue(list), map });
    renderWithTheme(<ExplainerView api={api} />);
    openTab();
    fireEvent.change(await screen.findByLabelText('Workflow'), { target: { value: 'WW2' } });
    expect(map).toHaveBeenLastCalledWith('WW2');
    await act(async () => answers[1]!({ ...demo, waiting: 0 }));
    await act(async () => answers[0]!(demo));
    expect(screen.getByTestId('map')).toHaveTextContent('No tasks are waiting in this workflow.');
  });

  it('points out what is missing or wrong', async () => {
    const step = demo.filters[0]!.steps[0]!;
    const { shown } = await show({
      hasMore: true,
      elsewhere: 2,
      filters: [
        { name: 'Empty', isDefault: false, expression: null, steps: [] },
        {
          name: 'Odd',
          isDefault: false,
          expression: 'a == 1',
          steps: [
            { ...step, queueName: null, timeoutSeconds: null },
            { ...step, skipIf: '1 == 1' },
          ],
        },
      ],
    });
    for (const text of [
      'This shows the 5 oldest',
      '2 tasks not shown on the map',
      'nowhere: this filter has no steps',
      'a queue that does not exist',
      'never: the step has no time limit',
      'next matching filter if nobody is free and 1 == 1',
      'There is no default filter',
    ])
      expect(shown).toHaveTextContent(text);
  });

  it('shows errors, and says when there are no workflows', async () => {
    const workflows = jest
      .fn()
      .mockRejectedValueOnce(new ApiError('Slow down.', 'x', 503))
      .mockResolvedValueOnce({ ...list, workflows: [] });
    renderWithTheme(<ExplainerView api={fakeApi({ workflows })} />);
    openTab();
    expect(await screen.findByText('Slow down.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('This workspace has no workflows.')).toBeInTheDocument();
  });
});
