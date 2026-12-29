import { config } from '../shared/config.ts';
import { log, sleep } from '../shared/log.ts';
import type { JobEvent } from '../shared/types.ts';

/**
 * Watches the live stream like a real browser does: through the gateway, with reconnects and Last-Event-ID.
 * It counts how many times a user was told "your job is finished".
 */
export class UserView {
  private finals = new Map<string, Set<string>>(); // job ID -> different final event IDs
  reconnects = 0;
  private stopped = new AbortController();

  finalEventsOf(jobId: string) {
    return this.finals.get(jobId)?.size ?? 0;
  }

  /** Resolves when the first connection is open, so no event can be missed. */
  async watch(user: string, apiKey: string) {
    let lastEventId = '';
    const connect = () => fetch(`${config.gatewayUrl}/api/live`, {
      headers: { authorization: `Bearer ${apiKey}`, ...(lastEventId && { 'last-event-id': lastEventId }) },
      signal: this.stopped.signal,
    });

    const read = async (response: Response) => {
      let text = '';
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        const messages = text.split('\n\n');
        text = messages.pop()!; // the last part may be incomplete
        for (const message of messages) {
          const id = /^id: (.+)$/m.exec(message)?.[1];
          const data = /^data: (.+)$/m.exec(message)?.[1];
          if (id) lastEventId = id;
          if (data) this.remember(JSON.parse(data) as JobEvent);
        }
      }
    };

    const first = await connect();
    void (async () => {
      let response: Response | undefined = first;
      while (!this.stopped.signal.aborted) {
        if (response?.ok) await read(response).catch(() => {});
        if (this.stopped.signal.aborted) return;
        this.reconnects++;
        log(`user ${user}: live connection lost, reconnecting`);
        await sleep(1000);
        response = await connect().catch(() => undefined);
      }
    })();
  }

  private remember(event: JobEvent) {
    if (event.kind !== 'job.completed' && event.kind !== 'job.failed') return;
    const seen = this.finals.get(event.jobId) ?? new Set();
    seen.add(event.eventId); // a repeated event has the same ID, so it counts once, as in the browser
    this.finals.set(event.jobId, seen);
  }

  stop() {
    this.stopped.abort();
  }
}
