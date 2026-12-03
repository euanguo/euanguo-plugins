/**
 * Phase-2 extension seam for external IM / voice / webhook channels.
 * Phase 1 includes zero external IM dependencies; channels plug in here later
 * without touching the core orchestrator or SQLite schema.
 */

export interface IngressMessage {
  readonly channelId: string;
  readonly externalThreadId: string;
  readonly senderId: string;
  readonly targetAgentSlug?: string;
  readonly text: string;
  readonly attachments?: readonly {
    readonly name: string;
    readonly mimeType: string;
    readonly localPath: string;
  }[];
  readonly receivedAt: number;
}

export interface OutboxMessage {
  readonly channelId: string;
  readonly externalThreadId: string;
  readonly agentId: string;
  readonly text: string;
  readonly attachmentPaths?: readonly string[];
  readonly approvalPrompt?: {
    readonly approvalId: string;
    readonly title: string;
    readonly options: readonly string[];
  };
}

export interface EventWakeSignal {
  readonly sourceId: string;
  readonly dedupeKey: string;
  readonly agentSlug?: string;
  readonly summary: string;
  readonly occurredAt: number;
}

export interface ChannelAdapter {
  readonly id: string;
  readonly displayName: string;
  deliver(message: OutboxMessage): Promise<{ delivered: boolean; error?: string }>;
}
