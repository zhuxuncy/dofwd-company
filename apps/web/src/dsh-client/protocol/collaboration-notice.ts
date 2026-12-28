import type { CollaborationNotice, MessagePart } from '../types.ts';

const closingMarker = 'Its closing message:';
const relayedMarker = 'It sent you a message just before finishing, so its closing message is omitted.';
const emptyMarker = 'It left no closing message.';

function settlement(
  blocks: string[],
  stopReason?: string,
): Pick<CollaborationNotice, 'closing' | 'body' | 'detail'> {
  const marker = blocks[1];
  if (marker === emptyMarker || marker === relayedMarker) {
    return {
      closing: marker === emptyMarker ? 'empty' : 'relayed',
      body: '',
      detail: blocks.slice(2).join('\n\n'),
    };
  }
  if (marker !== closingMarker) {
    return { body: '', detail: blocks.join('\n\n') };
  }
  const tail = blocks.slice(2);
  const structured = tail.findIndex((block, index) => index > 0 && block.startsWith('Structured result: '));
  const end =
    structured >= 0
      ? structured
      : stopReason === 'completed'
        ? tail.length
        : Math.max(1, tail.length - 1);
  return {
    closing: 'included',
    body: tail.slice(0, end).join('\n\n'),
    detail: tail.slice(end).join('\n\n'),
  };
}

function noticeBlocks(blocks: string[], summary: unknown): string[] {
  const first = blocks[0];
  if (blocks.length !== 1 || first === undefined || typeof summary !== 'string') return blocks;
  const joined = first.replace(/\r\n/g, '\n');
  if (!joined.startsWith(summary + '\n')) return blocks;
  const framed = joined.slice(summary.length).replace(/^\n+/, '');
  const end = framed.indexOf('\n');
  const marker = end < 0 ? framed : framed.slice(0, end);
  if (![closingMarker, relayedMarker, emptyMarker].includes(marker)) return blocks;
  const tail = end < 0 ? '' : framed.slice(end).replace(/^\n+/, '');
  return [summary, marker, ...(tail ? tail.split(/\n\n(?=Structured result: )/) : [])];
}

export function collaborationNotice(
  source: Record<string, unknown> | undefined,
  parts: readonly MessagePart[],
): CollaborationNotice | undefined {
  const kind = source?.kind;
  if (
    kind !== 'subagent-settled' &&
    kind !== 'agent-message' &&
    kind !== 'team-message' &&
    kind !== 'subagent-report'
  ) {
    return undefined;
  }
  const blocks = parts.flatMap((part) =>
    part.type === 'text'
      ? [part.text]
      : (part.type === 'file' || part.type === 'image') && part.attachment.name
        ? [part.attachment.name]
        : [],
  );
  const senderId = typeof source?.senderSessionId === 'string' ? source.senderSessionId : undefined;
  if (kind === 'subagent-settled') {
    const stopReason = typeof source?.stopReason === 'string' ? source.stopReason : undefined;
    return {
      kind: 'settlement',
      senderId,
      stopReason,
      ...settlement(noticeBlocks(blocks, source?.summary), stopReason),
    };
  }
  const head = blocks[0] ?? '';
  const framed =
    (kind === 'agent-message' && /^Agent [^\n]+ sent a message:\s*$/.test(head)) ||
    (kind === 'team-message' && /^Team message from [^\n]+:\s*$/.test(head));
  return {
    kind: kind === 'subagent-report' ? 'report' : 'relay',
    senderId,
    body: (framed ? blocks.slice(1) : blocks).join('\n\n'),
    detail: '',
  };
}
