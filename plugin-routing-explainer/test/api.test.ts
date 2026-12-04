import { ApiError, createApi } from '../src/api';

const res = (status: number, body: unknown) =>
  ({ ok: status < 400, status, json: async () => body }) as Response;

function setup(response: Response | Error) {
  const fetchImpl = jest.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  let token = 't1';
  const api = createApi({
    baseUrl: 'https://x.twil.io/',
    getToken: () => token,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { api, fetchImpl, setToken: (t: string) => (token = t) };
}

describe('createApi', () => {
  it('posts form-urlencoded with the current token and task sid', async () => {
    const { api, fetchImpl, setToken } = setup(res(200, { task: {} }));
    await api.report('WT1');
    setToken('t2');
    await api.report('WT2');
    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]![0]).toBe('https://x.twil.io/routing-report');
    expect(calls[0]![1].method).toBe('POST');
    expect(new Headers(calls[0]![1].headers).get('Content-Type')).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(calls[0]![1].body).toBe('Token=t1&taskSid=WT1');
    expect(calls[1]![1].body).toBe('Token=t2&taskSid=WT2');
  });

  it('sends probes only when asked, and lists pending tasks without a sid', async () => {
    const { api, fetchImpl } = setup(res(200, {}));
    await api.verify('WT1', true);
    await api.verify('WT1', false);
    await api.pendingTasks();
    const bodies = (fetchImpl.mock.calls as unknown as [string, RequestInit][]).map(
      (c) => c[1].body,
    );
    expect(bodies).toEqual([
      'Token=t1&taskSid=WT1&probes=true',
      'Token=t1&taskSid=WT1',
      'Token=t1',
    ]);
  });

  it('surfaces the server message for errors', async () => {
    const { api } = setup(
      res(422, { error: { code: 'task_not_found', message: 'No such task.' } }),
    );
    await expect(api.report('WT1')).rejects.toMatchObject({
      message: 'No such task.',
      code: 'task_not_found',
      status: 422,
    });
  });

  it.each([401, 403, 404, 429, 500])('has a readable fallback for %s', async (status) => {
    const { api } = setup(res(status, null));
    const e = await api.report('WT1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message.length).toBeGreaterThan(10);
  });

  it('reports network failures and unreadable bodies', async () => {
    await expect(setup(new Error('boom')).api.report('WT1')).rejects.toMatchObject({
      code: 'network',
    });
    const bad = { ok: true, status: 200, json: async () => 'text' } as Response;
    await expect(setup(bad).api.report('WT1')).rejects.toMatchObject({ code: 'bad_response' });
  });
});
