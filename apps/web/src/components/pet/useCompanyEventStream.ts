import type { CompanyFeedbackEventRecord } from '@dofwd-company/pet-engine';
import { useEffect, useRef } from 'react';

/**
 * Subscribes to the company-scoped SSE stream (`/api/enterprises/:enterpriseId/chat/stream`)
 * for real-time `company.event` and `task.updated` broadcasts.
 */
export function useCompanyEventStream(
  enterpriseId: string | null,
  handlers: {
    onCompanyEvent?: (event: CompanyFeedbackEventRecord) => void;
    onTaskUpdated?: () => void;
  },
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enterpriseId || typeof EventSource === 'undefined') return;
    const source = new EventSource(`/api/enterprises/${enterpriseId}/chat/stream`, {
      withCredentials: true,
    });

    const handleCompanyEvent = (raw: MessageEvent) => {
      try {
        const envelope = JSON.parse(raw.data) as {
          payload?: { event?: CompanyFeedbackEventRecord };
        };
        const event = envelope.payload?.event;
        if (event && event.id) {
          handlersRef.current.onCompanyEvent?.(event);
        }
      } catch {
        // Ignore malformed frames
      }
    };

    const handleTaskUpdated = () => {
      handlersRef.current.onTaskUpdated?.();
    };

    source.addEventListener('company.event', handleCompanyEvent);
    source.addEventListener('task.updated', handleTaskUpdated);

    return () => {
      source.removeEventListener('company.event', handleCompanyEvent);
      source.removeEventListener('task.updated', handleTaskUpdated);
      source.close();
    };
  }, [enterpriseId]);
}
