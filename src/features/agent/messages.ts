import type { AgentAttachment } from '@/lib/workflow-types';
import { isTosPublicObjectUrl } from '@/lib/tos-storage';
import { maxAgentAttachments } from './materials';
import { agentAttachmentsPrompt } from './prompt';

export const maxAgentHistory = 40;
const maxMessageLength = 12_000;
type MessageAttachment = Omit<AgentAttachment, 'id'>;
export type ClientAgentMessage = { role: 'user' | 'assistant'; content: string; attachments?: MessageAttachment[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAgentMessages(value: unknown): ClientAgentMessage[] | null {
  if (!isRecord(value) || !Array.isArray(value.messages) || !value.messages.length || value.messages.length > maxAgentHistory) return null;
  const messages: ClientAgentMessage[] = [];
  for (const item of value.messages) {
    if (!isRecord(item) || (item.role !== 'user' && item.role !== 'assistant')) return null;
    if (typeof item.content !== 'string' || !item.content.trim() || item.content.length > maxMessageLength) return null;
    const attachments: MessageAttachment[] = [];
    if (item.attachments !== undefined) {
      if (item.role !== 'user' || !Array.isArray(item.attachments) || item.attachments.length > maxAgentAttachments) return null;
      for (const asset of item.attachments) {
        if (!isRecord(asset) || (asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio')) return null;
        if (typeof asset.name !== 'string' || !asset.name.trim() || asset.name.length > 255) return null;
        if (typeof asset.mimeType !== 'string' || asset.mimeType.length > 100 || !asset.mimeType.startsWith(`${asset.kind}/`)) return null;
        if (typeof asset.url !== 'string' || asset.url.length > 2048) return null;
        try { if (!isTosPublicObjectUrl(asset.url, asset.kind)) return null; } catch { return null; }
        attachments.push({ name: asset.name.trim(), kind: asset.kind, mimeType: asset.mimeType, url: asset.url });
      }
    }
    messages.push({ role: item.role, content: item.content.trim(), ...(attachments.length ? { attachments } : {}) });
  }
  return messages.at(-1)?.role === 'user' ? messages : null;
}

export function formatAgentContent(message: ClientAgentMessage): string {
  if (!message.attachments?.length) return message.content;
  // This text-only graph receives metadata, not the image pixels or audio/video bytes.
  return agentAttachmentsPrompt(message.content, message.attachments);
}
