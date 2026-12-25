export interface ChannelProjectionGate {
  readonly register: (channelId: string, stewardId: string, nonce: string) => void;
  readonly clear: (channelId: string, stewardId: string) => void;
  readonly verifyPending: (
    channelId: string,
    stewardId: string,
    spawnNonce: string | null | undefined,
  ) => boolean;
}

function gateKey(channelId: string, stewardId: string): string {
  return `${channelId}::${stewardId}`;
}

export function createChannelProjectionGate(): ChannelProjectionGate {
  const pending = new Map<string, string>();
  return {
    register(channelId, stewardId, nonce) {
      pending.set(gateKey(channelId, stewardId), nonce);
    },
    clear(channelId, stewardId) {
      pending.delete(gateKey(channelId, stewardId));
    },
    verifyPending(channelId, stewardId, spawnNonce) {
      if (!spawnNonce) return false;
      const expected = pending.get(gateKey(channelId, stewardId));
      return expected !== undefined && expected === spawnNonce;
    },
  };
}
