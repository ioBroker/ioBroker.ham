import type { AdapterTimers, HamLogger } from './types';
import { errorToString } from './utils';

interface QueueEntry {
    id: string;
    func: () => Promise<void> | void;
    started: boolean;
    invalidated: boolean;
}

/**
 * Serializes the processing of accessories. A newer job for the same accessory invalidates
 * the not yet started older ones. The first job of a run is preceded by a 1 s wait. A failed job is logged and does not
 * stop the following ones.
 */
export class MiniQueue {
    private readonly queueEntries: QueueEntry[] = [];

    private stopped = false;

    public constructor(
        private readonly timers: AdapterTimers,
        private readonly logger: Pick<HamLogger, 'warn'>,
    ) {}

    public addToQueue(id: string, func: () => Promise<void> | void): void {
        if (this.stopped) {
            return;
        }
        this.invalidIdFromQueue(id);
        this.queueEntries.push({
            id,
            func,
            started: false,
            invalidated: false,
        });
        if (this.queueEntries.length === 1) {
            this.queueEntries.unshift({
                id: 'wait',
                func: () => new Promise<void>(resolve => this.timers.setTimeout(resolve, 1000)),
                started: false,
                invalidated: false,
            });
            void this.queueProcessor();
        }
    }

    public invalidIdFromQueue(id: string): void {
        const entriesToInvalidate = this.queueEntries.filter(e => e.id === id && !e.invalidated && !e.started);
        entriesToInvalidate.forEach(e => (e.invalidated = true));
    }

    /** Drops all jobs that are not started and accepts no new ones */
    public stop(): void {
        this.stopped = true;
        this.queueEntries.forEach(e => (e.invalidated = true));
    }

    private async queueProcessor(): Promise<void> {
        if (!this.queueEntries.length) {
            return;
        }
        const queueEntry = this.queueEntries[0];
        if (queueEntry.started) {
            return;
        }
        if (queueEntry.invalidated) {
            this.queueEntries.shift();
            return this.queueProcessor();
        }
        queueEntry.started = true;
        try {
            await queueEntry.func();
        } catch (err) {
            this.logger.warn(`Error while processing accessory ${queueEntry.id}: ${errorToString(err)}`);
        }
        this.queueEntries.shift();
        return this.queueProcessor();
    }
}
