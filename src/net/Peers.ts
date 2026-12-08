/**
 * One WebRTC connection to another player, carrying two data channels:
 *   rel — reliable and ordered, for joins, kills, room state, chat-like events
 *   rt  — unreliable and unordered, for the 60Hz input stream and 30Hz snapshots
 *
 * Game traffic never touches a server; only the handshake does.
 */
export type Wire = { e: string; d?: unknown };

const ICE: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:global.stun.twilio.com:3478' },
  ],
  iceCandidatePoolSize: 2,
};

export class PeerConn {
  pc: RTCPeerConnection;
  private rel: RTCDataChannel | null = null;
  private rt: RTCDataChannel | null = null;
  private openCount = 0;
  private closed = false;

  onMessage?: (ev: string, data: unknown) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onIce?: (c: RTCIceCandidateInit) => void;

  constructor(public key: string, private initiator: boolean) {
    this.pc = new RTCPeerConnection(ICE);
    this.pc.onicecandidate = (e) => { if (e.candidate) this.onIce?.(e.candidate.toJSON()); };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed' || s === 'closed' || s === 'disconnected') this.fireClose();
    };

    if (initiator) {
      this.attach((this.rel = this.pc.createDataChannel('rel', { ordered: true })));
      this.attach((this.rt = this.pc.createDataChannel('rt', { ordered: false, maxRetransmits: 0 })));
    } else {
      this.pc.ondatachannel = (e) => {
        if (e.channel.label === 'rel') this.rel = e.channel; else this.rt = e.channel;
        this.attach(e.channel);
      };
    }
  }

  private attach(ch: RTCDataChannel) {
    ch.onopen = () => { if (++this.openCount === 2) this.onOpen?.(); };
    ch.onclose = () => this.fireClose();
    ch.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data as string) as Wire;
        this.onMessage?.(m.e, m.d);
      } catch { /* ignore malformed frame */ }
    };
  }

  private fireClose() {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
  }

  get ready() { return this.rel?.readyState === 'open' && this.rt?.readyState === 'open'; }

  send(ev: string, data?: unknown, realtime = false) {
    const ch = realtime ? this.rt : this.rel;
    if (!ch || ch.readyState !== 'open') return;
    // never let a stalled channel grow an unbounded backlog
    if (ch.bufferedAmount > 512 * 1024) return;
    ch.send(JSON.stringify({ e: ev, d: data } satisfies Wire));
  }

  async makeOffer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    return this.pc.localDescription!.toJSON();
  }
  async acceptOffer(desc: RTCSessionDescriptionInit) {
    await this.pc.setRemoteDescription(desc);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return this.pc.localDescription!.toJSON();
  }
  async acceptAnswer(desc: RTCSessionDescriptionInit) {
    if (this.pc.signalingState === 'stable') return;
    await this.pc.setRemoteDescription(desc);
  }
  async addIce(c: RTCIceCandidateInit) {
    try { await this.pc.addIceCandidate(c); } catch { /* candidate arrived too early or is stale */ }
  }

  close() { this.fireClose(); try { this.pc.close(); } catch { /* already gone */ } }
}

export const REALTIME_EVENTS = new Set(['input', 'snapshot']);
