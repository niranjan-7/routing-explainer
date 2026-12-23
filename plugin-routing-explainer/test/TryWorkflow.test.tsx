import * as React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { tryPast } from '../../serverless/src/trypast';
import { tryWorkflow } from '../../serverless/src/tryworkflow';
import { demoOverview } from '../../serverless/test/overview-fixtures';
import { ApiError } from '../src/api';
import { ExplainerView } from '../src/views/ExplainerView';
import {
  addFilter,
  addStep,
  editDefault,
  editFilter,
  editStep,
  moveUp,
  readConfig,
  removeFilter,
  removeStep,
  type WorkflowConfig,
} from '../src/workflow';
import { fakeApi, renderWithTheme, reportFor } from './helpers';

const demo = demoOverview();
const list = {
  generatedAt: '',
  workflows: [
    { sid: 'WW1', ...demo.workflows.WW1! },
    { sid: 'WW2', friendlyName: 'Odd one', configuration: '{"other":1}' },
  ],
  queues: demo.queues,
};
const real = async (workflowSid: string, configuration: string) =>
  tryWorkflow(demo, { workflowSid, configuration });

async function open(over = {}) {
  const api = fakeApi({
    workflows: jest.fn().mockResolvedValue(list),
    tryWorkflow: jest.fn().mockImplementation(real),
    ...over,
  });
  renderWithTheme(<ExplainerView api={api} />);
  await act(async () => undefined);
  expect(api.workflows).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab', { name: 'Try a change' }));
  fireEvent.change(await screen.findByLabelText('Workflow'), { target: { value: 'WW1' } });
  return api;
}
const button = (name: string) => screen.getByRole('button', { name });
const setDefault = (queue: string) =>
  fireEvent.change(screen.getByLabelText(/Default queue/), { target: { value: queue } });

describe('Try a change tab', () => {
  it('sends the edited workflow and shows only the tasks that differ', async () => {
    const api = await open();
    expect(button('Try it')).toBeDisabled();
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    const result = await screen.findByTestId('try-result');
    const sent = JSON.parse((api.tryWorkflow as jest.Mock).mock.calls[0][1]) as WorkflowConfig;
    expect(sent.task_routing.default_filter).toEqual({ queue: 'TQ_billing' });
    expect(result).toHaveTextContent(
      'Of 5 tasks waiting in this workflow, 2 would be routed differently right away, 0 only if they keep waiting, and 3 the same.',
    );
    const row = within(result).getByTestId('tried-WT_chatCapacityFull');
    expect(row).toHaveTextContent('General');
    expect(row).toHaveTextContent('Billing');
    expect(within(result).queryByTestId('tried-WT_backlog')).toBeNull();
    fireEvent.click(button('Show tasks without a difference too'));
    expect(within(result).getByTestId('tried-WT_backlog')).toHaveTextContent('No difference');
  });

  it('clears the answer after another edit, and undoes everything', async () => {
    await open();
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    await screen.findByTestId('try-result');
    setDefault('TQ_french');
    expect(screen.queryByTestId('try-result')).toBeNull();
    fireEvent.click(button('Undo all edits'));
    expect(screen.getByLabelText(/Default queue/)).toHaveValue('TQ_general');
    expect(button('Try it')).toBeDisabled();
  });

  it('ignores an answer about an older version', async () => {
    let answer: (v: unknown) => void = () => undefined;
    await open({ tryWorkflow: () => new Promise((r) => (answer = r)) });
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    setDefault('TQ_french');
    await act(async () => answer(await real('WW1', demo.workflows.WW1!.configuration)));
    expect(screen.queryByTestId('try-result')).toBeNull();
  });

  it('warns about mistakes the edit adds', async () => {
    await open();
    setDefault('');
    fireEvent.click(button('Try it'));
    const result = await screen.findByTestId('try-result');
    expect(result).toHaveTextContent('Check this before you save it');
    expect(result).toHaveTextContent('There is no default filter');
    expect(result).toHaveTextContent('No filter takes this task');
  });

  it('copies the edited workflow, and says so when the browser refuses', async () => {
    const writeText = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error());
    Object.assign(navigator, { clipboard: { writeText } });
    await open();
    setDefault('TQ_billing');
    fireEvent.click(button('Copy as JSON'));
    await screen.findByText(/^Copied/);
    expect(JSON.parse(writeText.mock.calls[0][0]).task_routing.default_filter.queue).toBe(
      'TQ_billing',
    );
    fireEvent.click(button('Copy as JSON'));
    await screen.findByText(/did not allow/);
  });

  it('shows errors, and refuses a workflow it cannot edit', async () => {
    await open({ tryWorkflow: jest.fn().mockRejectedValue(new ApiError('Slow down.', 'x', 503)) });
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    expect(await screen.findByText('Slow down.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Workflow'), { target: { value: 'WW2' } });
    await waitFor(() =>
      expect(screen.getByText(/not in a form that can be edited/)).toBeInTheDocument(),
    );
  });

  it('accepts only whole seconds', async () => {
    await open();
    const seconds = screen.getAllByLabelText('Seconds before moving on')[0]!;
    fireEvent.change(seconds, { target: { value: '1.5x' } });
    expect(seconds).toHaveValue('3600');
    fireEvent.change(seconds, { target: { value: '90' } });
    expect(seconds).toHaveValue('90');
    expect(screen.getByText('Edited')).toBeInTheDocument();
  });
});

describe('Try a change on past tasks', () => {
  const past = (days: number, tasks: number, complete = true) =>
    jest.fn(async (workflowSid: string, configuration: string) =>
      tryPast(
        {
          ...demo,
          workflow: { sid: workflowSid, ...demo.workflows.WW1! },
          tasks: Array.from({ length: tasks }, (_x, i) => ({
            sid: 'WT' + String(i).padStart(32, '0'),
            createdMs: 0,
            attributes: demo.tasks[i % 5]!.attributes,
          })),
          complete,
        },
        { workflowSid, configuration },
        days,
      ),
    );
  const choose = (days: string) =>
    fireEvent.change(screen.getByLabelText('Compare with'), { target: { value: days } });

  it('counts tasks that change alike together, and opens one of them', async () => {
    const report = jest.fn().mockResolvedValue(reportFor('backlog'));
    const api = await open({ tryPast: past(7, 50), report });
    choose('7');
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    const result = await screen.findByTestId('try-result');
    expect(api.tryPast).toHaveBeenCalledWith('WW1', expect.any(String), 7);
    expect(api.tryWorkflow).not.toHaveBeenCalled();
    expect(result).toHaveTextContent(
      'Of 50 tasks from the last 7 days, 20 would have gone to another queue or other workers from the start, 0 only after the first step, and 30 the same way.',
    );
    const row = within(result).getByTestId('past-group-0');
    expect(row).toHaveTextContent('1. General, 4 matching workers');
    expect(row).toHaveTextContent('1. Billing, 0 matching workers');
    expect(result).not.toHaveTextContent('too many tasks');
    fireEvent.click(within(row).getByRole('button'));
    await screen.findByTestId('report');
    expect(report).toHaveBeenCalledWith('WT' + '2'.padStart(32, '0'));
  });

  it('clears the answer when another period is chosen', async () => {
    await open({ tryPast: past(1, 5) });
    choose('1');
    setDefault('TQ_billing');
    fireEvent.click(button('Try it'));
    await screen.findByText(/from the last 24 hours, 2 would/);
    choose('0');
    expect(screen.queryByTestId('try-result')).toBeNull();
    fireEvent.click(button('Try it'));
    await screen.findByText(/waiting in this workflow/);
  });

  it('shows the worker rule where only that differs', async () => {
    await open({ tryPast: past(1, 5) });
    choose('1');
    const rules = screen.getAllByLabelText('Which workers');
    fireEvent.change(rules[4]!, { target: { value: '' } }); // VIP, step 1
    fireEvent.change(rules[5]!, { target: { value: 'worker.level >= 9' } }); // VIP, step 2
    fireEvent.click(button('Try it'));
    const row = await screen.findByTestId('past-group-0');
    expect(row).toHaveTextContent('Only workers with worker.level >= 4');
    expect(row).toHaveTextContent('Everyone in the queue');
    expect(row).toHaveTextContent('Different only after the first step');
  });

  it('says when there were none, or too many', async () => {
    await open({ tryPast: past(29, 0) });
    choose('29');
    setDefault('');
    fireEvent.click(button('Try it'));
    await screen.findByText('No tasks entered this workflow in the last 29 days.');
    expect(screen.getByText('Check this before you save it')).toBeInTheDocument();
  });

  it('warns when only part of the tasks were compared', async () => {
    await open({ tryPast: past(7, 10, false) });
    choose('7');
    setDefault('');
    fireEvent.click(button('Try it'));
    await screen.findByText(/These 10 are only part of them/);
    expect(screen.getByText('No filter takes these tasks')).toBeInTheDocument();
  });
});

describe('workflow edits', () => {
  const base = {
    note: 'kept',
    task_routing: {
      filters: [
        {
          filter_friendly_name: 'A',
          expression: 'a == 1',
          targets: [{ queue: 'Q1', priority: 5 }],
        },
        { filter_friendly_name: 'B', targets: [{ queue: 'Q2', timeout: 5 }, { timeout: 9 }] },
      ],
      default_filter: { queue: 'Q3', extra: true },
    },
  } as unknown as WorkflowConfig;
  const text = JSON.stringify(base);

  it('keeps fields the editor does not show and never changes the original', () => {
    expect(editStep(base, 0, 0, { queue: 'Q9' }).task_routing.filters![0]!.targets).toEqual([
      { queue: 'Q9', priority: 5 },
    ]);
    expect(editDefault(base, 'Q4').task_routing.default_filter).toEqual({
      queue: 'Q4',
      extra: true,
    });
    expect(editDefault(base, '').task_routing).not.toHaveProperty('default_filter');
    expect(moveUp(base, 1).task_routing.filters!.map((f) => f.filter_friendly_name)).toEqual([
      'B',
      'A',
    ]);
    expect(removeFilter(base, 0).task_routing.filters).toHaveLength(1);
    expect(addFilter(base, 'Q1').task_routing.filters).toHaveLength(3);
    expect(addStep(base, 0, 'Q1').task_routing.filters![0]!.targets).toHaveLength(2);
    expect(JSON.stringify(base)).toBe(text);
  });

  it('removes emptied fields', () => {
    expect(editFilter(base, 0, { expression: '' }).task_routing.filters![0]).not.toHaveProperty(
      'expression',
    );
    expect(
      editStep(base, 1, 0, { timeout: undefined }).task_routing.filters![1]!.targets![0],
    ).toEqual({ queue: 'Q2' });
  });

  it('keeps the queue of a step that inherited it from the removed one', () => {
    expect(removeStep(base, 1, 0).task_routing.filters![1]!.targets).toEqual([
      { timeout: 9, queue: 'Q2' },
    ]);
  });

  it.each(['{oops', 'null', '{}', '{"task_routing":{"filters":[1]}}'])('cannot read %s', (t) => {
    expect(readConfig(t)).toBeNull();
  });
});
