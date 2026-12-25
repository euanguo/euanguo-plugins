export interface ChannelProjectionGate {
  readonly register: (channelId: string, stewardId: string, nonce: string) => void;
  readonly clear: (
    channelId: string,
    stewardId: string,
    nonce?: string,
  ) => void;
  readonly verifyPending: (
    channelId: string,
    stewardId: string,
    spawnNonce: string | null | undefined,
  ) => boolean;
}

export function createChannelProjectionGate(): ChannelProjectionGate {
  const pending = new Map<string, { readonly channelId: string; readonly stewardId: string }>();
  return {
    register(channelId, stewardId, nonce) {
      pending.set(nonce, { channelId, stewardId });
    },
    clear(channelId, stewardId, nonce) {
      if (nonce !== undefined) {
        const entry = pending.get(nonce);
        if (entry && entry.channelId === channelId && entry.stewardId === stewardId) {
          pending.delete(nonce);
        }
        return;
      }
      for (const [key, entry] of pending.entries()) {
        if (entry.channelId === channelId && entry.stewardId === stewardId) {
          pending.delete(key);
        }
      }
    },
    verifyPending(channelId, stewardId, spawnNonce) {
      if (!spawnNonce) return false;
      const entry = pending.get(spawnNonce);
      return entry !== undefined && entry.channelId === channelId && entry.stewardId === stewardId;
    },
  };
}
