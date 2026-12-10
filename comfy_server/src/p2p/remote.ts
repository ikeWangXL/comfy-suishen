import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocket } from 'ws';
import { RTCPeerConnection } from 'werift';
import type { AppDatabase } from '../database.js';
import { protectSecret, unprotectSecret } from '../secretStore.js';
import { serveChannel } from './channel.js';
import { httpError } from '../http/errors.js';
import { setTimeout as delay } from 'node:timers/promises';

const setting = 'p2pPairingKey';
const signalUrl = 'wss://0.peerjs.com/peerjs?key=peerjs&version=1.5.5';

export class RemoteAccess {
  private master?: Buffer;
  private signal?: WebSocket;
  private online = false;
  private reconnect?: NodeJS.Timeout;
  private activation?: Promise<void>;
  private peers = new Set<RTCPeerConnection>();

  constructor(private db: AppDatabase, private origin: string, private verify: (token: string) => boolean) {}

  get enabled(): boolean { return !!this.master; }
  private get id(): string { return 'comfy-' + createHash('sha256').update(this.master!).digest('hex').slice(0, 40); }
  private deviceKey(device: string): Buffer { return createHmac('sha256', this.master!).update(device).digest(); }

  async restore(): Promise<void> {
    const encrypted = this.db.getSetting<string>(setting);
    if (encrypted) {
      this.master = Buffer.from(await unprotectSecret(encrypted), 'base64url');
      this.connect();
    }
  }

  private async enable(): Promise<void> {
    const key = randomBytes(32);
    this.db.setSetting(setting, await protectSecret(key.toString('base64url')));
    this.master = key;
    this.connect();
  }

  async invite(): Promise<string> {
    if (!this.master) {
      this.activation ??= this.enable().finally(() => { this.activation = undefined; });
      await this.activation;
    }
    const deadline = Date.now() + 10000;
    while (this.master && !this.online && Date.now() < deadline) await delay(100);
    if (!this.master || !this.online) throw httpError('SERVER_BUSY', '电脑未连上公共信令服务，请检查网络后重新生成。');
    const device = randomUUID();
    return ['comfy-suishen:p2p:v1', this.id, device, this.deviceKey(device).toString('base64url')].join('|');
  }

  async disable(): Promise<void> {
    await this.activation;
    this.db.setSetting(setting, null);
    this.close();
  }

  close(): void {
    this.master = undefined;
    this.online = false;
    clearTimeout(this.reconnect);
    this.signal?.terminate();
    for (const pc of this.peers) void pc.close();
    this.peers.clear();
  }

  private connect(): void {
    const signalToken = createHmac('sha256', this.master!).update('signaling').digest('hex');
    const ws = new WebSocket(signalUrl + '&id=' + this.id + '&token=' + signalToken, {
      handshakeTimeout: 8000, maxPayload: 128 * 1024
    });
    this.signal = ws;
    const heartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send('{"type":"HEARTBEAT"}');
    }, 5000);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      clearInterval(heartbeat);
      if (this.signal === ws) this.online = false;
      if (this.master && this.signal === ws) this.reconnect = setTimeout(() => this.connect(), 4000);
    });
    ws.on('message', data => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg || this.signal !== ws || !this.master) return;
      if (msg.type === 'OPEN') { this.online = true; return; }
      if (msg.type === 'ID-TAKEN' || msg.type === 'ERROR') { ws.terminate(); return; }
      const meta = msg.payload?.metadata;
      const offer = msg.payload?.sdp;
      if (msg.type !== 'OFFER' || !this.master || this.peers.size >= 8 || !meta ||
        typeof msg.src !== 'string' || typeof meta.device !== 'string' || !/^[a-f0-9-]{36}$/.test(meta.device) ||
        offer?.type !== 'offer' || typeof offer.sdp !== 'string' || typeof meta.mac !== 'string') return;
      const key = this.deviceKey(meta.device);
      const expected = createHmac('sha256',key).update('offer:' + msg.src + ':' + offer.sdp).digest();
      const mac = Buffer.from(meta.mac,'base64');
      if (mac.length !== expected.length || !timingSafeEqual(mac,expected)) return;
      void this.answer(ws, msg.src, key, offer);
    });
  }

  private async answer(ws: WebSocket, dst: string, key: Buffer, offer: { type: 'offer'; sdp: string }): Promise<void> {
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }], iceUseIpv6: true, iceStunGatherTimeout: 3.5
    });
    this.peers.add(pc);
    const close = () => { if (this.peers.delete(pc)) void pc.close(); };
    const timer = setTimeout(close, 35000);
    pc.connectionStateChange.subscribe(state => {
      if (state === 'connected' || state === 'closed') clearTimeout(timer);
      if (state === 'closed' || state === 'failed') close();
    });
    pc.onDataChannel.subscribe(channel => {
      if (channel.label !== 'comfy-api') { channel.close(); return; }
      serveChannel(channel, this.origin, this.verify);
      channel.stateChanged.subscribe(state => { if (state === 'closed') close(); });
    });
    try {
      await pc.setRemoteDescription(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      const sdp = pc.localDescription!.sdp;
      const mac = createHmac('sha256',key).update('answer:' + dst + ':' + sdp).digest('base64');
      ws.send(JSON.stringify({ type: 'ANSWER', dst, payload: {
        type: 'data', connectionId: 'dc-' + dst, sdp: { type: 'answer', sdp }, metadata: { mac }
      } }));
    } catch { clearTimeout(timer); close(); }
  }
}
