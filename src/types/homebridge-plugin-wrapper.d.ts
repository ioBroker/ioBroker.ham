// homebridge-plugin-wrapper ships no typings. Only the members used by the adapter are declared.
declare module 'homebridge-plugin-wrapper' {
    import type { EventEmitter } from 'node:events';

    export interface WrapperOptions {
        logger: {
            info(message: string): void;
            warn(message: string): void;
            debug(message: string): void;
            silly(message: string): void;
        };
        homebridgeConfigPath: string;
        wrapperConfig: Record<string, unknown>;
        characteristicPollingInterval?: number;
        characteristicPollingList?: Record<string, number>;
        insecureAccess?: boolean;
        debugModeEnabled?: boolean;
        /** since 4.0.0 */
        customPluginPath?: string;
        [key: string]: unknown;
    }

    /**
     * Runs Homebridge plugins without a published bridge.
     *
     * Events: `addAccessory`, `updateAccessory`, `addExternalAccessory`, `removeAccessory` (accessory),
     * `characteristic-value-change` / `characteristic-value-update` ({ accessory, service, characteristic, oldValue, newValue }),
     * `error` (Homebridge cannot be started; without a listener Node.js throws the error)
     */
    export class Wrapper extends EventEmitter {
        public constructor(config: WrapperOptions);
        public init(): void;
        /** Resolves when the shutdown is complete. Homebridge waits at most 2 seconds for the accessories to leave the network. */
        public finish(): Promise<void>;
        public pollAccessoryService(
            accessory: object,
            serviceOrNameOrUUID: object | string,
            isUpdate?: boolean,
        ): Promise<void>;
    }

    /** UUIDs of the HomeKit service (`*_STYPE`) and characteristic (`*_CTYPE`) types */
    export const HapTypes: Record<string, string>;
}

/** Logger of the Homebridge in the package, the wrapper and the plugins use the same module instance */
declare module 'homebridge-plugin-wrapper/homebridge/dist/logger.js' {
    export class Logger {
        public readonly prefix?: string;
        public static setDebugEnabled(enabled?: boolean): void;
        public log(this: { prefix?: string }, level: string, message: string, ...parameters: unknown[]): void;
    }
}
