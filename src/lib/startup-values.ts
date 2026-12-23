import type { CharacteristicValue } from './types';
import { isEmptyValue } from './utils';

export interface StartupValue {
    val: CharacteristicValue;
    ts: number;
}

/** Keeps the values that Homebridge reports before the state object exists */
export class StartupValues {
    private readonly postponed = new Map<string, StartupValue>();
    private readonly creating = new Set<string>();
    private readonly created = new Set<string>();
    private readonly reported = new Set<string>();

    /**
     * Handles a reported value. An empty value most likely means that there is no value yet, so it is only used if it
     * follows another value or arrives while the object is created with an older value.
     *
     * @returns true if the value must not be written now
     */
    public postpone(id: string, val: CharacteristicValue): boolean {
        if (this.created.has(id)) {
            this.reported.add(id);
            return false;
        }
        if (!isEmptyValue(val) || this.postponed.has(id) || this.creating.has(id)) {
            this.postponed.set(id, { val, ts: Date.now() });
        }
        return true;
    }

    /** Must be called before the object is created or updated */
    public startCreation(id: string): void {
        this.creating.add(id);
    }

    /** @returns the postponed value, that has to be written now */
    public finishCreation(id: string): StartupValue | undefined {
        this.creating.delete(id);
        this.created.add(id);
        const value = this.postponed.get(id);
        if (value) {
            this.postponed.delete(id);
            this.reported.add(id);
        }
        return value;
    }

    /** True if Homebridge has reported a value that was written, the one of the accessory definition is older then */
    public hasReportedValue(id: string): boolean {
        return this.reported.has(id);
    }
}
