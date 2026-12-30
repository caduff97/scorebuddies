import { useEffect, useRef, useState } from 'react';
import { useGame } from './useGame';

const ROOM_STORAGE_KEY = 'scorebuddies_room_id';
const TOKEN_STORAGE_KEY = 'scorebuddies_host_token';

const clearStoredSession = () => {
  localStorage.removeItem(ROOM_STORAGE_KEY);
  localStorage.removeItem(TOKEN_STORAGE_KEY);
};

// A stored room is only usable together with its host token. Rooms from before
// tokens existed can never authenticate, so drop them instead of connecting.
const loadStoredSession = (): { roomId: string; token: string } | null => {
  const roomId = localStorage.getItem(ROOM_STORAGE_KEY);
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (roomId && token) return { roomId, token };
  if (roomId || token) clearStoredSession();
  return null;
};

export const useShare = () => {
  const { players, rounds, gameName } = useGame();
  const [initialSession] = useState(loadStoredSession);
  const [roomId, setRoomId] = useState<string | null>(initialSession?.roomId ?? null);
  const [wsReady, setWsReady] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const roomIdRef = useRef<string | null>(roomId);
  const tokenRef = useRef<string | null>(initialSession?.token ?? null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectCountRef = useRef(0);
  const stateRef = useRef({ players, rounds, gameName });

  useEffect(() => { stateRef.current = { players, rounds, gameName }; }, [players, rounds, gameName]);
  useEffect(() => { roomIdRef.current = roomId; }, [roomId]);

  const clearReconnect = () => {
    if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
  };

  const forgetSession = () => {
    clearStoredSession();
    setRoomId(null);
    roomIdRef.current = null;
    tokenRef.current = null;
  };

  const openWs = (id: string) => {
    clearReconnect();
    if (wsRef.current) { wsRef.current.onclose = null; wsRef.current.close(); }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws?room=${id}&role=host`);
    wsRef.current = ws;

    // The token travels only in the first message, never in the URL.
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token: tokenRef.current }));
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      try {
        if (JSON.parse(event.data).type === 'auth_ok') {
          reconnectCountRef.current = 0;
          setWsReady(true);
        }
      } catch (_) {}
    };

    ws.onclose = (event) => {
      setWsReady(false);
      if (event.code === 4003 || event.code === 4004) {
        forgetSession();
        return;
      }
      if (roomIdRef.current === id) {
        const delay = Math.min(1000 * 2 ** reconnectCountRef.current, 30_000);
        reconnectCountRef.current++;
        reconnectTimerRef.current = setTimeout(() => {
          if (roomIdRef.current === id) openWs(id);
        }, delay);
      }
    };
  };

  const startSharing = async (): Promise<string | null> => {
    if (wsRef.current?.readyState === WebSocket.OPEN && roomId) return roomId;

    let id = roomId;
    if (!id || !tokenRef.current) {
      try {
        const res = await fetch('/api/rooms', { method: 'POST' });
        if (!res.ok) return null;
        const data = await res.json();
        if (typeof data?.roomId !== 'string' || !data.roomId || typeof data?.hostToken !== 'string' || !data.hostToken) return null;
        id = data.roomId as string;
        tokenRef.current = data.hostToken;
      } catch (_) {
        return null;
      }
      setRoomId(id);
      roomIdRef.current = id;
      localStorage.setItem(ROOM_STORAGE_KEY, id);
      localStorage.setItem(TOKEN_STORAGE_KEY, tokenRef.current!);
    }
    openWs(id);
    return id;
  };

  const stopSharing = () => {
    clearReconnect();
    if (wsRef.current) { wsRef.current.onclose = null; wsRef.current.close(); wsRef.current = null; }
    clearStoredSession();
    tokenRef.current = null;
    setWsReady(false);
    setRoomId(null);
    roomIdRef.current = null;
    reconnectCountRef.current = 0;
  };

  // Publish only after the server confirmed auth (wsReady is set on auth_ok)
  useEffect(() => {
    if (!wsReady || !wsRef.current) return;
    wsRef.current.send(JSON.stringify({ type: 'state', payload: { players, rounds, gameName } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [players, rounds, gameName, wsReady]);

  // Auto-connect on mount if a room with its host token was previously started
  useEffect(() => {
    if (initialSession) openWs(initialSession.roomId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    clearReconnect();
    if (wsRef.current) { wsRef.current.onclose = null; wsRef.current.close(); }
  }, []);

  return { roomId, startSharing, stopSharing, isSharing: wsReady };
};
