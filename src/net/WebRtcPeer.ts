import { ReliableMessage } from './protocol';

export interface WebRtcPeerCallbacks {
  onOpen: () => void;
  onClose: () => void;
  onBinary: (data: ArrayBuffer) => void;
  onReliable: (msg: ReliableMessage) => void;
}

/**
 * Waits for non-trickle ICE gathering to complete (with a 2.5 s timeout safety valve)
 * so all ICE candidates are bundled inside a single SDP payload (fewer Vercel calls).
 */
function waitForIceGatheringComplete(pc: RTCPeerConnection, timeoutMs = 4500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      window.clearTimeout(timer);
      resolve();
    };
    const onState = (): void => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

/**
 * Manages one WebRTC peer link with two dedicated DataChannels:
 * - `unreliable` (`ordered: false, maxRetransmits: 0`, binary ArrayBuffer) for 64 Hz inputs / 32 Hz snapshots
 * - `reliable` (`ordered: true`, JSON) for join/leave, hit/kill events, respawns, map sync
 */
export class WebRtcPeer {
  readonly pc: RTCPeerConnection;
  private unreliableCh: RTCDataChannel | null = null;
  private reliableCh: RTCDataChannel | null = null;
  private readonly callbacks: WebRtcPeerCallbacks;
  private opened = false;
  private closed = false;

  constructor(iceServers: RTCIceServer[], callbacks: WebRtcPeerCallbacks) {
    this.callbacks = callbacks;
    this.pc = new RTCPeerConnection({ iceServers });

    this.pc.addEventListener('connectionstatechange', () => {
      const st = this.pc.connectionState;
      if (st === 'failed' || st === 'disconnected' || st === 'closed') {
        this.close();
      }
    });

    this.pc.addEventListener('datachannel', (ev) => {
      this.attachChannel(ev.channel);
    });
  }

  /**
   * Joiner side: creates both DataChannels and returns a complete non-trickle SDP offer.
   */
  async createOffer(): Promise<string> {
    const unreliable = this.pc.createDataChannel('unreliable', {
      ordered: false,
      maxRetransmits: 0,
    });
    const reliable = this.pc.createDataChannel('reliable', {
      ordered: true,
    });
    this.attachChannel(unreliable);
    this.attachChannel(reliable);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(this.pc);
    return this.pc.localDescription?.sdp ?? offer.sdp ?? '';
  }

  /**
   * Host side: accepts a joiner's SDP offer and returns a complete non-trickle SDP answer.
   */
  async acceptOfferAndCreateAnswer(offerSdp: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await waitForIceGatheringComplete(this.pc);
    return this.pc.localDescription?.sdp ?? answer.sdp ?? '';
  }

  /**
   * Joiner side: applies the host's SDP answer to complete the P2P handshake.
   */
  async applyAnswer(answerSdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
  }

  isOpen(): boolean {
    return (
      !this.closed &&
      this.unreliableCh?.readyState === 'open' &&
      this.reliableCh?.readyState === 'open'
    );
  }

  sendBinary(buffer: ArrayBuffer): void {
    if (this.closed || !this.unreliableCh || this.unreliableCh.readyState !== 'open') return;
    // Drop unreliable packets if backpressure grows (never stall a real-time FPS channel)
    if (this.unreliableCh.bufferedAmount > 16384) return;
    try {
      this.unreliableCh.send(buffer);
    } catch {
      // Ignore transient send errors on closing channel
    }
  }

  sendReliable(msg: ReliableMessage): void {
    if (this.closed || !this.reliableCh || this.reliableCh.readyState !== 'open') return;
    try {
      this.reliableCh.send(JSON.stringify(msg));
    } catch {
      // Ignore send error on closing channel
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.unreliableCh?.close();
    } catch {
      // ignore
    }
    try {
      this.reliableCh?.close();
    } catch {
      // ignore
    }
    try {
      this.pc.close();
    } catch {
      // ignore
    }
    this.callbacks.onClose();
  }

  private attachChannel(ch: RTCDataChannel): void {
    if (ch.label === 'unreliable') {
      ch.binaryType = 'arraybuffer';
      this.unreliableCh = ch;
      ch.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this.callbacks.onBinary(ev.data);
        } else if (ev.data instanceof Blob) {
          void ev.data.arrayBuffer().then((buf) => this.callbacks.onBinary(buf));
        }
      });
    } else if (ch.label === 'reliable') {
      this.reliableCh = ch;
      ch.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string') return;
        try {
          const parsed = JSON.parse(ev.data) as ReliableMessage;
          this.callbacks.onReliable(parsed);
        } catch {
          // Ignore malformed reliable message
        }
      });
    }

    ch.addEventListener('open', () => {
      if (!this.opened && this.isOpen()) {
        this.opened = true;
        this.callbacks.onOpen();
      }
    });

    ch.addEventListener('close', () => {
      this.close();
    });
  }
}
