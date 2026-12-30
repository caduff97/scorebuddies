import { act, renderHook } from '@testing-library/react';
import { useShare } from './useShare';

const mockGame = {
  players: [{ id: 'p1', name: 'Ana' }],
  rounds: [],
  gameName: 'Test game',
};
// Plain function (not vi.fn): the implementation must survive mock resets between tests.
vi.mock('./useGame', () => ({ useGame: () => mockGame }));

const ROOM_KEY = 'scorebuddies_room_id';
const TOKEN_KEY = 'scorebuddies_host_token';
const TOKEN = 'secret-host-token-0123456789abcdef';

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }

  // Test helpers acting as the server / network
  serverOpen() { this.readyState = 1; act(() => { this.onopen?.(); }); }
  serverSend(msg: object) { act(() => { this.onmessage?.({ data: JSON.stringify(msg) }); }); }
  serverClose(code: number) { this.readyState = 3; act(() => { this.onclose?.({ code }); }); }
  sentTypes() { return this.sent.map((s) => JSON.parse(s).type); }
}

const mockRoomResponse = (body: unknown, ok = true) => {
  (global as any).fetch = vi.fn(() => Promise.resolve({ ok, json: () => Promise.resolve(body) }));
};

const lastWs = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  FakeWebSocket.instances = [];
  (global as any).WebSocket = FakeWebSocket;
});

afterEach(() => {
  vi.useRealTimers();
  delete (global as any).fetch;
});

test('sends auth first and state only after auth_ok', async () => {
  mockRoomResponse({ roomId: 'abcd1234', hostToken: TOKEN });
  const { result } = renderHook(() => useShare());

  await act(async () => { await result.current.startSharing(); });
  expect(localStorage.getItem(ROOM_KEY)).toBe('abcd1234');
  expect(localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);

  const ws = lastWs();
  ws.serverOpen();
  expect(ws.sent).toHaveLength(1);
  expect(JSON.parse(ws.sent[0])).toEqual({ type: 'auth', token: TOKEN });
  expect(result.current.isSharing).toBe(false);

  ws.serverSend({ type: 'auth_ok' });
  expect(result.current.isSharing).toBe(true);
  expect(ws.sentTypes()).toEqual(['auth', 'state']);
  expect(JSON.parse(ws.sent[1]).payload).toEqual(mockGame);
});

test('an old stored room without a token is cleared and not connected', () => {
  localStorage.setItem(ROOM_KEY, 'oldroom1');
  const { result } = renderHook(() => useShare());

  expect(localStorage.getItem(ROOM_KEY)).toBeNull();
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(0);
  expect(result.current.roomId).toBeNull();
  expect(result.current.isSharing).toBe(false);
});

test('close code 4003 clears both keys and does not reconnect', () => {
  localStorage.setItem(ROOM_KEY, 'abcd1234');
  localStorage.setItem(TOKEN_KEY, TOKEN);
  const { result } = renderHook(() => useShare());
  expect(FakeWebSocket.instances).toHaveLength(1);

  lastWs().serverOpen();
  lastWs().serverClose(4003);
  act(() => { vi.advanceTimersByTime(120_000); });

  expect(localStorage.getItem(ROOM_KEY)).toBeNull();
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(1);
  expect(result.current.roomId).toBeNull();
  expect(result.current.isSharing).toBe(false);
});

test('a normal disconnect reconnects and authenticates again', () => {
  localStorage.setItem(ROOM_KEY, 'abcd1234');
  localStorage.setItem(TOKEN_KEY, TOKEN);
  renderHook(() => useShare());

  lastWs().serverOpen();
  lastWs().serverSend({ type: 'auth_ok' });
  lastWs().serverClose(1006);
  act(() => { vi.advanceTimersByTime(1000); });

  expect(FakeWebSocket.instances).toHaveLength(2);
  lastWs().serverOpen();
  expect(JSON.parse(lastWs().sent[0])).toEqual({ type: 'auth', token: TOKEN });
  expect(localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
});

test('no WebSocket URL contains the token', async () => {
  mockRoomResponse({ roomId: 'abcd1234', hostToken: TOKEN });
  const { result } = renderHook(() => useShare());
  await act(async () => { await result.current.startSharing(); });
  lastWs().serverOpen();
  lastWs().serverSend({ type: 'auth_ok' });
  lastWs().serverClose(1006);
  act(() => { vi.advanceTimersByTime(1000); });

  expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
  for (const ws of FakeWebSocket.instances) {
    expect(ws.url).not.toContain(TOKEN);
    expect(ws.url).toContain('room=abcd1234');
  }
});

test('stopSharing clears both keys', async () => {
  mockRoomResponse({ roomId: 'abcd1234', hostToken: TOKEN });
  const { result } = renderHook(() => useShare());
  await act(async () => { await result.current.startSharing(); });
  act(() => { result.current.stopSharing(); });

  expect(localStorage.getItem(ROOM_KEY)).toBeNull();
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  expect(result.current.roomId).toBeNull();
});

test('a failed or token-less room creation stores nothing and does not connect', async () => {
  const { result } = renderHook(() => useShare());

  mockRoomResponse({ roomId: 'abcd1234' });
  let started: string | null = 'unset';
  await act(async () => { started = await result.current.startSharing(); });
  expect(started).toBeNull();

  mockRoomResponse({}, false);
  await act(async () => { started = await result.current.startSharing(); });
  expect(started).toBeNull();

  (global as any).fetch = vi.fn(() => Promise.reject(new Error('network')));
  await act(async () => { started = await result.current.startSharing(); });
  expect(started).toBeNull();

  expect(localStorage.getItem(ROOM_KEY)).toBeNull();
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(0);
  expect(result.current.roomId).toBeNull();
  expect(result.current.isSharing).toBe(false);
});
