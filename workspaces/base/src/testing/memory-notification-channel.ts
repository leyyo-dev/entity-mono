import type { NotificationChannel, NotificationDelivery } from '../entity-notification.ts';

/**
 * A notification channel that keeps what it was sent, for tests: `sent` in the order sent, a
 * delivery that comes twice kept once (by its id).
 */
export class MemoryNotificationChannel implements NotificationChannel {
  readonly name: string;
  private readonly _sent = new Map<string, NotificationDelivery>();

  /** @param name Its name; `memory` by default. */
  constructor(name = 'memory') {
    this.name = name;
  }

  /** What it was sent, in order. */
  get sent(): readonly NotificationDelivery[] {
    return [...this._sent.values()];
  }

  /** Keeps a delivery; one of an id it has stays as it is. */
  send(delivery: NotificationDelivery): Promise<void> {
    if (!this._sent.has(delivery.id)) {
      this._sent.set(delivery.id, delivery);
    }
    return Promise.resolve();
  }

  /** Forgets what it was sent. */
  clear(): void {
    this._sent.clear();
  }
}
