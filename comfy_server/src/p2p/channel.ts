import { setTimeout as delay } from 'node:timers/promises';
import type { RTCDataChannel } from 'werift';
import WebSocket from 'ws';
import { DEFAULT_JSON_BODY_LIMIT_BYTES } from '../http/middleware.js';

interface MobileRequest {
  id: number;
  token?: string;
  path?: string;
  method?: string;
  body?: string;
  key?: string;
  subscribe?: boolean;
  bodyBytes?: number;
}

// Only forward the mobile API. Never accept an origin, arbitrary headers or a console route from a peer.
export function serveChannel(channel: RTCDataChannel, apiOrigin: string, verify: (token: string) => boolean): void {
  const stop = new AbortController();
  let events: WebSocket | undefined;
  let inFlight = 0;
  let upload: { req: MobileRequest; remaining: number; parts: Buffer[] } | undefined;
  channel.onclose = () => { stop.abort(); events?.terminate(); };
  const send = (value: object) => {
    if (channel.readyState === 'open') channel.send(JSON.stringify(value));
  };
  channel.onMessage.subscribe(raw => {
    let req: MobileRequest;
    if (typeof raw === 'string') {
      if (raw.length > 65536) { channel.close(); return; }
      try { req = JSON.parse(raw); } catch { channel.close(); return; }
    } else {
      if (!upload || !raw.length || raw.length > upload.remaining) { channel.close(); return; }
      upload.parts.push(raw);
      upload.remaining -= raw.length;
      if (upload.remaining) return;
      req = upload.req;
      req.body = Buffer.concat(upload.parts).toString('utf8');
      delete req.bodyBytes;
      upload = undefined;
    }
    if (!req || !Number.isSafeInteger(req.id)) { channel.close(); return; }
    const { id, token, path, method, body, key } = req;
    const auth = typeof token === 'string' && verify(token);
    const reject = (status: number, message: string) => send({ id, status, error: message });
    if (req.subscribe === true) {
      if (!auth) return reject(401, '请重新登录。');
      events?.terminate();
      const ws = new WebSocket(apiOrigin.replace('http:', 'ws:') + '/api/v1/events', {
        headers: { Authorization: 'Bearer ' + token }
      });
      events = ws;
      ws.on('open', () => send({ id, status: 200 }));
      ws.on('message', data => {
        if (!verify(token)) { ws.terminate(); return; }
        send({ event: data.toString() });
      });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => { if (events === ws && !stop.signal.aborted) channel.close(); });
      return;
    }
    if (typeof path !== 'string' || !/^\/api\/v1\//.test(path) || !method || !['GET','POST','PUT','DELETE','PATCH'].includes(method)) {
      return reject(403, '仅支持 App 接口。');
    }
    const url = new URL(path, apiOrigin);
    if (url.origin !== apiOrigin || !url.pathname.startsWith('/api/v1/') || url.pathname === '/api/v1/auth/login') {
      return reject(403, '外网首次连接请扫码登录。');
    }
    if (!auth && !(method === 'POST' && url.pathname === '/api/v1/auth/qr-login')) return reject(401, '请重新登录。');
    if (req.bodyBytes !== undefined) {
      if (!auth || upload || !Number.isSafeInteger(req.bodyBytes) || req.bodyBytes <= 0 ||
        req.bodyBytes > DEFAULT_JSON_BODY_LIMIT_BYTES) { channel.close(); return; }
      upload = { req, remaining: req.bodyBytes, parts: [] };
      return;
    }
    if (inFlight >= 32) return reject(429, '请求过多，请稍后重试。');
    const headers: Record<string,string> = { 'Content-Type': 'application/json' };
    if (auth) headers.Authorization = 'Bearer ' + token;
    if (typeof key === 'string') headers['Idempotency-Key'] = key;
    inFlight++;
    void (async () => {
      const response = await fetch(url, { method, headers, body, redirect: 'error', signal: stop.signal });
      if (response.body) {
        for await (const part of response.body) {
          // Frames stay below SCTP and ArkWeb bridge message limits.
          const bytes = Buffer.from(part);
          for (let i = 0; i < bytes.length; i += 9216) {
            while (channel.bufferedAmount > 128 * 1024) await delay(15, undefined, { signal: stop.signal });
            send({ id, chunk: bytes.subarray(i, i + 9216).toString('base64') });
          }
        }
      }
      send({ id, status: response.status });
    })().catch(() => reject(502, '读取电脑服务响应失败。')).finally(() => { inFlight--; });
  });
}
