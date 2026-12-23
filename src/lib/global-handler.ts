import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Mapper } from './mapper';
import { MiniQueue } from './miniqueue';
import { redirectPluginLog, type HomebridgeLoggerClass } from './plugin-log';
import { customStringify, errorToString, readDependencies, writeCharacteristic } from './utils';
import type {
    CharacteristicValue,
    CharMapEntry,
    HamLogger,
    HandlerConfig,
    HapAccessory,
    HapCharacteristic,
    HapService,
    HomebridgeHandler,
    PlatformAccessory,
    ServiceCharacteristicChange,
    SetValueCallback,
} from './types';

// Shapes of the Homebridge / HAP-NodeJS internals that are loaded at runtime from the Homebridge installation

interface HomebridgeUserClass {
    setStoragePath(...storagePathSegments: string[]): void;
    persistPath(): string;
}

interface HapBridge {
    publish(info: unknown, allowInsecureRequest?: boolean): unknown;
    addBridgedAccessory(accessory: HapAccessory, deferUpdate?: boolean): HapAccessory;
    on(event: string, listener: () => void): unknown;
}

type HapBridgeConstructor = new (displayName: string, serialNumber: string) => HapBridge;

interface HapStorageClass {
    setCustomStoragePath(path: string): void;
}

interface HapModule {
    Bridge: HapBridgeConstructor;
    HAPStorage?: HapStorageClass;
    uuid: { generate(data: string): string };
}

interface InterceptedBridge extends HapBridge {
    ___wrapperAccessoryLogic(accessory: HapAccessory, external?: boolean): Promise<void>;
    ___wrapperAccessoryRemoveLogic(accessory: HapAccessory): void;
    ___pollAccessory(accessory: HapAccessory, isUpdate?: boolean): Promise<void>;
    ___pollAccessoryService(
        accessory: HapAccessory,
        serviceOrNameOrUUID: HapService | string | undefined,
        isUpdate?: boolean,
    ): Promise<void>;
    ___pollAccessoryServiceCharacteristic(
        accessory: HapAccessory,
        serviceOrNameOrUUID: HapService | string | undefined,
        characteristicOrNameOrUUID: HapCharacteristic | string | undefined,
        isUpdate?: boolean,
    ): Promise<CharacteristicValue | undefined>;
}

interface HomebridgeServer {
    config: { bridge: { name: string } };
    serverStatus: string;
    setServerStatus(status: string): void;
    bridgeService: {
        bridge: InterceptedBridge;
        api: {
            on(
                event: 'updatePlatformAccessories' | 'unregisterPlatformAccessories' | 'publishExternalAccessories',
                listener: (accessories: PlatformAccessory[]) => void,
            ): unknown;
        };
        saveCachedPlatformAccessoriesOnDisk(): void;
    };
    start(): unknown;
    /** Asynchronous since Homebridge 2 */
    teardown(): void | Promise<void>;
}

interface HomebridgeServerModule {
    Server: new (options?: unknown) => HomebridgeServer;
}

interface HomebridgeLoggerModule {
    /** Homebridge >= 1.0 */
    Logger?: HomebridgeLoggerClass;
    /** Homebridge 1 */
    setDebugEnabled?(enabled?: boolean): void;
}

/**
 * Loads a module of the Homebridge installation. Homebridge 2 is an ES module in `dist/`, older versions are
 * CommonJS in `lib/`.
 *
 * @param homebridgeBasePath directory of the Homebridge package
 * @param name module name without extension, e.g. `server`
 */
async function loadHomebridgeModule<T>(homebridgeBasePath: string, name: string): Promise<T> {
    const esmFile = join(homebridgeBasePath, 'dist', `${name}.js`);
    if (existsSync(esmFile)) {
        return (await import(pathToFileURL(esmFile).href)) as T;
    }
    return require(join(homebridgeBasePath, 'lib', name)) as T;
}

/**
 * Whether the value of a characteristic can be read. HAP-NodeJS >= 1.0 rejects reading write-only characteristics
 * (e.g. Identify) with HAPStatus.WRITE_ONLY_CHARACTERISTIC (-70405).
 *
 * @param characteristic the characteristic
 */
function isReadable(characteristic: HapCharacteristic): boolean {
    return !characteristic.props?.perms || characteristic.props.perms.includes('pr');
}

/**
 * Reads the current value of a characteristic (calls the get handler of the plugin).
 * `handleGetRequest()` exists since HAP-NodeJS 0.9, `getValue(callback)` was removed in HAP-NodeJS 1.0.
 *
 * @param characteristic the characteristic
 */
function readCharacteristic(characteristic: HapCharacteristic): Promise<CharacteristicValue | undefined> {
    if (characteristic.handleGetRequest) {
        return characteristic.handleGetRequest();
    }
    return new Promise((resolve, reject) => {
        if (!characteristic.getValue) {
            reject(new Error(`Characteristic ${characteristic.displayName} cannot be read`));
            return;
        }
        characteristic.getValue((err, value) =>
            err ? reject(err instanceof Error ? err : new Error(errorToString(err))) : resolve(value),
        );
    });
}

/** Names of the HAP-NodeJS package. The other one may be installed too, but only the one of the dependencies is used. */
function getHapPackageNames(homebridgeBasePath: string): string[] {
    const names = ['@homebridge/hap-nodejs', 'hap-nodejs'];
    const dependencies = readDependencies(join(homebridgeBasePath, 'package.json'));
    const declaredNames = names.filter(name => name in dependencies);
    return declaredNames.length ? declaredNames : names;
}

/**
 * Global and local mode: starts the Homebridge server of an installed Homebridge (global installation or
 * the one installed into the adapter directory) and intercepts its bridge to mirror all accessories.
 */
export class GlobalHandler implements HomebridgeHandler {
    private User: HomebridgeUserClass | null = null;
    private hap: HapModule | null = null;
    private hapStorage: HapStorageClass | null = null;
    private Server: HomebridgeServerModule | null = null;
    private InterceptedBridge: (new (displayName: string, serialNumber: string) => InterceptedBridge) | null = null;

    private server: HomebridgeServer | null = null;
    private readonly charMap: Record<string, CharMapEntry> = {};
    private readonly characteristicPollingTimeouts: Record<string, ioBroker.Timeout | undefined> = {};
    /** Per characteristic polling intervals (by displayName). Never filled. */
    private readonly characteristicPollingList: Record<string, number> = {};
    private readonly characteristicValues: Record<string, { val: CharacteristicValue | undefined; ts: number }> = {};
    private readonly knownAccessories: Record<string, HapAccessory> = {};
    private readonly changeListeners = new Map<HapAccessory, (data: ServiceCharacteristicChange) => void>();
    /** Names of the external accessories by UUID as set by the plugin */
    private readonly externalNames = new Map<string, string>();
    /** See setValueForCharId() */
    private readonly latestWrites = new WeakMap<HapCharacteristic, symbol>();
    private readonly runningWrites = new WeakMap<HapService, number>();
    /** Characteristics that have a listener for warnings, accessories are processed again with every update */
    private readonly watchedForWarnings = new WeakSet<HapCharacteristic>();
    private ended = false;
    private shutdown: Promise<void> | null = null;

    private logger!: HamLogger;
    private config!: HandlerConfig;
    private mapper!: Mapper;
    private miniQueue!: MiniQueue;

    public async init(config: HandlerConfig): Promise<void> {
        this.config = config;
        this.logger = config.logger;
        this.miniQueue = new MiniQueue(config.timers, config.logger);
        this.mapper = new Mapper(config.forbiddenCharacters);

        const homebridgeBasePath = config.homebridgeBasePath || '';

        this.User = (await loadHomebridgeModule<{ User: HomebridgeUserClass }>(homebridgeBasePath, 'user')).User;
        this.User.setStoragePath(config.homebridgeConfigPath);

        const hapBasePath = this.findHapNodeJs(homebridgeBasePath);
        if (!hapBasePath) {
            return;
        }

        this.hap = require(hapBasePath) as HapModule;
        // HAP-NodeJS >= 0.9 exports HAPStorage, the path is the fallback for older versions
        this.hapStorage =
            this.hap.HAPStorage ||
            (require(join(hapBasePath, 'lib/model/HAPStorage')) as { HAPStorage: HapStorageClass }).HAPStorage;
        const homebridgeLogger = await loadHomebridgeModule<HomebridgeLoggerModule>(homebridgeBasePath, 'logger');
        if (homebridgeLogger.Logger) {
            redirectPluginLog(homebridgeLogger.Logger, (level, message) => this.logger.plugin(level, message));
        }
        this.Server = await loadHomebridgeModule<HomebridgeServerModule>(homebridgeBasePath, 'server');
        if (config.debugModeEnabled) {
            // Homebridge 2 has only the static method, Homebridge 1 additionally the exported function
            if (homebridgeLogger.Logger?.setDebugEnabled) {
                homebridgeLogger.Logger.setDebugEnabled(true);
            } else {
                homebridgeLogger.setDebugEnabled?.(true);
            }
        }

        if (!this.InterceptedBridge) {
            this.InterceptedBridge = this.createInterceptedBridge(this.hap.Bridge);
        }
    }

    /**
     * Finds the HAP-NodeJS of the Homebridge installation: `@homebridge/hap-nodejs` (Homebridge 2) or
     * `hap-nodejs` (older versions). It must be the same module instance that Homebridge uses.
     *
     * @param homebridgeBasePath directory of the Homebridge package
     * @returns the `dist` directory of HAP-NodeJS or null
     */
    private findHapNodeJs(homebridgeBasePath: string): string | null {
        const names = getHapPackageNames(homebridgeBasePath);
        for (const name of names) {
            for (const dir of [join(homebridgeBasePath, 'node_modules', name), join(homebridgeBasePath, '..', name)]) {
                if (existsSync(join(dir, 'dist'))) {
                    return join(dir, 'dist');
                }
            }
        }
        const lookupPaths = [join(homebridgeBasePath, 'node_modules'), homebridgeBasePath];
        for (const name of names) {
            try {
                const hapBasePath = dirname(require.resolve(name, { paths: lookupPaths }));
                this.logger.info(`HAP-NodeJS lookup fallback used: ${hapBasePath}`);
                return hapBasePath;
            } catch {
                // try the next name
            }
        }
        this.logger.warn(`HAP-NodeJS not found for Homebridge in ${homebridgeBasePath}`);
        console.log(`hap-nodejs resolve path: ${JSON.stringify(lookupPaths)}`);
        return null;
    }

    private pollingKey(accessory: HapAccessory, service: HapService, characteristic: HapCharacteristic): string {
        return `${accessory.UUID}-${accessory.displayName}.${service.UUID}-${service.displayName}-${service.subtype}.${characteristic.UUID}-${characteristic.displayName}`;
    }

    private handleCharacteristicPolling(
        accessory: HapAccessory,
        service: HapService,
        characteristic: HapCharacteristic,
    ): void {
        if (this.ended || this.knownAccessories[accessory.UUID] !== accessory) {
            return;
        }
        let pollingInterval: number;
        if (this.characteristicPollingList && characteristic.displayName in this.characteristicPollingList) {
            pollingInterval = this.characteristicPollingList[characteristic.displayName];
        } else {
            pollingInterval = this.config.characteristicPollingInterval;
        }
        if (pollingInterval) {
            const key = this.pollingKey(accessory, service, characteristic);
            if (this.characteristicPollingTimeouts[key]) {
                this.config.timers.clearTimeout(this.characteristicPollingTimeouts[key]);
            }
            this.characteristicPollingTimeouts[key] = this.config.timers.setTimeout(() => {
                delete this.characteristicPollingTimeouts[key];
                const currService = accessory.services.find(
                    s =>
                        s.UUID === service.UUID &&
                        s.displayName === service.displayName &&
                        s.subtype === service.subtype,
                );
                const currCharacteristic = currService?.characteristics.find(
                    c => c.UUID === characteristic.UUID && c.displayName === characteristic.displayName,
                );
                if (!currService || !currCharacteristic) {
                    return;
                }
                void this.getAndPollCharacteristic(accessory, currService, currCharacteristic, false);
            }, pollingInterval);
        }
    }

    private async getAndPollCharacteristic(
        accessory: HapAccessory,
        service: HapService,
        characteristic: HapCharacteristic,
        isUpdate?: boolean,
    ): Promise<CharacteristicValue | undefined> {
        if (!isReadable(characteristic)) {
            return undefined;
        }
        let value: CharacteristicValue | undefined;
        try {
            value = await readCharacteristic(characteristic);
            const key = this.pollingKey(accessory, service, characteristic);
            if (!this.characteristicValues[key] || this.characteristicValues[key].val !== value || isUpdate) {
                // for accessory updates we should check if we need to repost the value
                const oldValue = this.characteristicValues[key]?.val;
                this.characteristicValues[key] = {
                    val: value,
                    ts: Date.now(),
                };
                this.logger.debug(`Char value update from polling: ${oldValue} --> ${value}`);
                await this.handleCharValue(accessory, service, characteristic, value);
            }
        } catch {
            value = undefined;
        }
        this.handleCharacteristicPolling(accessory, service, characteristic);
        return value;
    }

    private async iterateCharArray(
        chars: HapCharacteristic[],
        accessory: HapAccessory,
        service: HapService,
        dev_idname: string,
        sr_id: string,
        sr_idname: string,
        sr_name: string,
        sr_subtype: string | undefined,
    ): Promise<void> {
        for (const char of chars) {
            if (this.ended) {
                return;
            }

            const ch_id = char.UUID;
            const ch_name = char.displayName;
            const ch_val = char.value;
            const ch_idname = this.mapper.mapCharacteristicType(sr_id, ch_id, ch_name);
            const id = `${dev_idname}.${sr_idname}.${ch_idname}`;

            const common = this.mapper.mapCharacteristicProperties(char);
            this.logger.debug(`Mapped Common for ${id}: ${JSON.stringify(common)}`);
            if (common.write) {
                this.charMap[id] = {
                    ch_id,
                    ch_name,
                    sr_id,
                    sr_name,
                    sr_subtype,
                    accessoryUUID: accessory.UUID,
                };
                this.logger.silly(`Add object to charmap with id ${id}/${customStringify(char)}`);
            }

            if (!this.watchedForWarnings.has(char)) {
                this.watchedForWarnings.add(char);
                char.on('characteristic-warning', (type, message, stack) =>
                    this.logger.info(`Characteristic warning for ${id}: ${type} ${message} ${stack}`),
                );
            }

            await this.config.updateState(dev_idname, sr_idname, ch_idname, ch_name, ch_val, common, ch_id);
            if (isReadable(char)) {
                readCharacteristic(char)
                    .then(value => this.handleCharValue(accessory, service, char, value))
                    .catch((err: unknown) =>
                        this.logger.warn(`Error while getting current value: ${errorToString(err)}`),
                    );
                this.handleCharacteristicPolling(accessory, service, char);
            }
        }
    }

    /** Registers the listener for changed values once per accessory */
    private watchAccessory(accessory: HapAccessory): void {
        if (this.changeListeners.has(accessory)) {
            return;
        }
        const listener = (data: ServiceCharacteristicChange): void => {
            if (this.ended) {
                return;
            }
            this.logger.debug(`Char change event: ${data.oldValue} --> ${data.newValue}`);
            const key = this.pollingKey(accessory, data.service, data.characteristic);
            const now = Date.now();
            const lastValue = this.characteristicValues[key];
            // Sometimes events are submitted twice, so we ignore them if they are submitted within 2 seconds with same value
            if (lastValue && lastValue.val === data.newValue && lastValue.ts > now - 2000) {
                return;
            }
            this.characteristicValues[key] = { val: data.newValue, ts: now };
            this.handleCharValue(accessory, data.service, data.characteristic, data.newValue).catch((err: unknown) =>
                this.logger.warn(`Error while processing a changed value: ${errorToString(err)}`),
            );
        };
        this.changeListeners.set(accessory, listener);
        accessory.on('service-characteristic-change', listener);
    }

    private unwatchAccessory(accessory: HapAccessory): void {
        const listener = this.changeListeners.get(accessory);
        if (listener) {
            accessory.removeListener('service-characteristic-change', listener);
            this.changeListeners.delete(accessory);
        }
    }

    private clearPollingOfAccessory(accessory: HapAccessory): void {
        for (const key of Object.keys(this.characteristicPollingTimeouts)) {
            if (key.startsWith(accessory.UUID)) {
                this.config.timers.clearTimeout(this.characteristicPollingTimeouts[key]);
                delete this.characteristicPollingTimeouts[key];
            }
        }
    }

    /** Subclasses the HAP-NodeJS Bridge of the loaded Homebridge to see every bridged accessory */
    private createInterceptedBridge(
        Bridge: HapBridgeConstructor,
    ): new (displayName: string, serialNumber: string) => InterceptedBridge {
        const handler = this;
        const logger = this.logger;

        return class MyBridge extends Bridge implements InterceptedBridge {
            public constructor(displayName: string, serialNumber: string) {
                logger.debug(`iobroker.ham Bridge constructor: displayName=${displayName}, UUID=${serialNumber}`);
                super(displayName, serialNumber);
            }

            public publish(info: unknown, allowInsecureRequest?: boolean): unknown {
                if (handler.ended) {
                    // A running start cannot be cancelled: the bridge must not be published after the teardown
                    return Promise.resolve();
                }
                logger.debug(`iobroker.ham Bridge publish ${customStringify(info)}`);
                // Homebridge 2 expects the promise of HAP-NodeJS (`bridge.publish(...).catch(...)`)
                return super.publish(info, allowInsecureRequest);
            }

            public async ___wrapperAccessoryLogic(accessory: HapAccessory, external?: boolean): Promise<void> {
                logger.debug(
                    `iobroker.ham Bridge addBridgedAccessory (ext=${external}) ${accessory.UUID}: ${accessory.displayName}`,
                );

                const knownAccessory = handler.knownAccessories[accessory.UUID];
                if (knownAccessory) {
                    logger.debug(`Accessory ${accessory.displayName} with ID ${accessory.UUID} already known`);
                    // We already know the accessory: remove all polling timeouts because they will be re-registered
                    handler.clearPollingOfAccessory(accessory);
                    if (knownAccessory !== accessory) {
                        handler.unwatchAccessory(knownAccessory);
                    }
                }
                handler.watchAccessory(accessory);

                handler.knownAccessories[accessory.UUID] = accessory;

                // New device
                const dev_id = accessory.UUID;
                const dev_name = handler.externalNames.get(dev_id) ?? accessory.displayName;
                const dev_idname = handler.mapper.mapAccessoryUUID(dev_id, dev_name);
                const dev_cat = accessory.category;

                await handler.config.updateDev(dev_idname, dev_name, dev_cat, dev_id);

                for (const service of accessory.services) {
                    if (handler.ended) {
                        return;
                    }

                    const sr_id = service.UUID;
                    const sr_idname = handler.mapper.mapServiceType(sr_id, service.displayName);
                    const sr_name = service.displayName;

                    if (handler.config.ignoreInfoAccessoryServices && sr_idname === 'Accessory-Information') {
                        continue;
                    }

                    logger.silly(`Add service class=${customStringify(service)}`);
                    await handler.config.updateChannel(dev_idname, sr_idname, sr_name, sr_id);

                    await handler.iterateCharArray(
                        service.characteristics,
                        accessory,
                        service,
                        dev_idname,
                        sr_id,
                        sr_idname,
                        sr_name,
                        service.subtype,
                    );
                }
            }

            public ___wrapperAccessoryRemoveLogic(accessory: HapAccessory): void {
                const knownAccessory = handler.knownAccessories[accessory.UUID];
                if (knownAccessory) {
                    handler.unwatchAccessory(knownAccessory);
                    logger.debug(`Delete Accessory ${accessory.displayName} with ID ${accessory.UUID}`);
                    handler.clearPollingOfAccessory(accessory);
                }
                delete handler.knownAccessories[accessory.UUID];
            }

            public addBridgedAccessory(accessory: HapAccessory, deferUpdate?: boolean): HapAccessory {
                logger.debug(`PRE iobroker.ham Bridge addBridgedAccessory ${accessory.UUID}: ${accessory.displayName}`);
                // Calling the method of the parent class
                const bridgedAccessory = super.addBridgedAccessory(accessory, deferUpdate);

                handler.miniQueue.addToQueue(bridgedAccessory.UUID, () =>
                    this.___wrapperAccessoryLogic(bridgedAccessory),
                );
                return bridgedAccessory;
            }

            public async ___pollAccessory(accessory: HapAccessory, isUpdate?: boolean): Promise<void> {
                for (const service of accessory.services) {
                    await this.___pollAccessoryService(accessory, service, isUpdate);
                }
            }

            public async ___pollAccessoryService(
                accessory: HapAccessory,
                serviceOrNameOrUUID: HapService | string | undefined,
                isUpdate?: boolean,
            ): Promise<void> {
                if (typeof serviceOrNameOrUUID === 'string') {
                    const nameOrUUID = serviceOrNameOrUUID;
                    serviceOrNameOrUUID = accessory.services.find(
                        s => s.displayName === nameOrUUID || s.UUID === nameOrUUID,
                    );
                }
                if (!serviceOrNameOrUUID) {
                    return;
                }
                for (const characteristic of serviceOrNameOrUUID.characteristics) {
                    await handler.getAndPollCharacteristic(accessory, serviceOrNameOrUUID, characteristic, isUpdate);
                }
            }

            public async ___pollAccessoryServiceCharacteristic(
                accessory: HapAccessory,
                serviceOrNameOrUUID: HapService | string | undefined,
                characteristicOrNameOrUUID: HapCharacteristic | string | undefined,
                isUpdate?: boolean,
            ): Promise<CharacteristicValue | undefined> {
                if (typeof serviceOrNameOrUUID === 'string') {
                    const nameOrUUID = serviceOrNameOrUUID;
                    serviceOrNameOrUUID = accessory.services.find(
                        s => s.displayName === nameOrUUID || s.UUID === nameOrUUID,
                    );
                }
                if (serviceOrNameOrUUID && typeof characteristicOrNameOrUUID === 'string') {
                    const nameOrUUID = characteristicOrNameOrUUID;
                    characteristicOrNameOrUUID = serviceOrNameOrUUID.characteristics.find(
                        c => c.displayName === nameOrUUID || c.UUID === nameOrUUID,
                    );
                }

                if (
                    !serviceOrNameOrUUID ||
                    !characteristicOrNameOrUUID ||
                    typeof characteristicOrNameOrUUID === 'string'
                ) {
                    return;
                }
                return handler.getAndPollCharacteristic(
                    accessory,
                    serviceOrNameOrUUID,
                    characteristicOrNameOrUUID,
                    isUpdate,
                );
            }
        };
    }

    public registerExistingAccessory(UUID: string, name?: string): void {
        this.mapper.mapAccessoryUUID(UUID, name);
    }

    public start(): void {
        if (this.ended) {
            return;
        }
        if (!this.User || !this.hap || !this.hapStorage || !this.Server || !this.InterceptedBridge) {
            throw new Error('Homebridge / HAP-NodeJS could not be loaded');
        }

        this.logger.info(`Using Homebridge Config Path: ${this.User.persistPath()}`);
        // Initialize HAP-NodeJS with a custom persist directory
        this.hapStorage.setCustomStoragePath(this.User.persistPath());

        // Homebridge >= 1.3 expects an options object (like the CLI option -I)
        const server = new this.Server.Server({ insecureAccess: this.config.insecureAccess });
        this.server = server;
        server.bridgeService.bridge = new this.InterceptedBridge(
            server.config.bridge.name,
            this.hap.uuid.generate('HomeBridge'),
        );

        server.bridgeService.bridge.on('characteristic-warning' /* CHARACTERISTIC_WARNING */, () => {});
        server.bridgeService.bridge.on('advertised', () => {
            server.setServerStatus('ok');
        });

        // watch for the paired event to update the server status
        server.bridgeService.bridge.on('paired', () => {
            server.setServerStatus(server.serverStatus);
        });

        // watch for the unpaired event to update the server status
        server.bridgeService.bridge.on('unpaired', () => {
            server.setServerStatus(server.serverStatus);
        });

        server.bridgeService.api.on('updatePlatformAccessories', accessories => {
            if (!Array.isArray(accessories)) {
                return;
            }
            accessories.forEach(accessory => {
                const hapAccessory = accessory._associatedHAPAccessory;
                if (!hapAccessory) {
                    return;
                }

                this.miniQueue.addToQueue(accessory.UUID, () =>
                    server.bridgeService.bridge.___wrapperAccessoryLogic(hapAccessory),
                );
            });
        });

        server.bridgeService.api.on('unregisterPlatformAccessories', accessories => {
            if (!Array.isArray(accessories)) {
                return;
            }
            accessories.forEach(accessory => {
                const hapAccessory = accessory._associatedHAPAccessory;
                if (!hapAccessory) {
                    return;
                }
                this.miniQueue.invalidIdFromQueue(hapAccessory.UUID);
                server.bridgeService.bridge.___wrapperAccessoryRemoveLogic(hapAccessory);
            });
        });

        server.bridgeService.api.on('publishExternalAccessories', accessories => {
            if (!Array.isArray(accessories)) {
                return;
            }
            accessories.forEach(accessory => {
                const hapAccessory = accessory._associatedHAPAccessory;
                if (!hapAccessory) {
                    return;
                }
                // HAP-NodeJS appends an ID to the name when it publishes the accessory, the object IDs use the original name
                if (!this.externalNames.has(hapAccessory.UUID)) {
                    this.externalNames.set(hapAccessory.UUID, hapAccessory.displayName);
                }
                this.miniQueue.addToQueue(hapAccessory.UUID, () =>
                    server.bridgeService.bridge.___wrapperAccessoryLogic(hapAccessory, true),
                );
            });
        });

        Promise.resolve(server.start()).catch((err: unknown) => {
            if (this.ended) {
                this.logger.debug(`Homebridge start failed during the shutdown: ${errorToString(err)}`);
            } else {
                this.config.onStartFailed(err);
            }
        });
    }

    public end(): Promise<void> {
        this.shutdown ??= this.shutdownHomebridge();
        return this.shutdown;
    }

    private async shutdownHomebridge(): Promise<void> {
        this.ended = true;
        this.miniQueue?.stop();
        for (const accessory of Object.values(this.knownAccessories)) {
            this.clearPollingOfAccessory(accessory);
        }
        if (this.server) {
            const teardown = this.server.teardown();
            // Save cached accessories to persist storage.
            this.server.bridgeService?.saveCachedPlatformAccessoriesOnDisk();
            await teardown;
        }
    }

    public async setValueForCharId(id: string, value: CharacteristicValue, callback: SetValueCallback): Promise<void> {
        const entry = this.charMap[id];
        if (entry && this.knownAccessories[entry.accessoryUUID]) {
            this.logger.debug(`set value ${value} of char ${entry.ch_name} for ${id}`);
            const accessory = this.knownAccessories[entry.accessoryUUID];
            const service = accessory.services.find(
                s => s.displayName === entry.sr_name && s.UUID === entry.sr_id && s.subtype === entry.sr_subtype,
            );
            if (!service) {
                this.logger.debug(`Service to set id ${id} not existing anymore`);
                callback?.(`Service to set id ${id} not existing anymore`);
                return;
            }
            const characteristic = service.characteristics.find(
                c => c.displayName === entry.ch_name && c.UUID === entry.ch_id,
            );
            if (!characteristic) {
                this.logger.debug(`Characteristic to set id ${id} not existing anymore`);
                callback?.(`Characteristic to set id ${id} not existing anymore`);
                return;
            }
            const write = Symbol(id);
            this.latestWrites.set(characteristic, write);
            this.runningWrites.set(service, (this.runningWrites.get(service) ?? 0) + 1);
            const isAccepted = await writeCharacteristic(characteristic, value, this.config.timers, callback);
            const otherWrites = (this.runningWrites.get(service) ?? 1) - 1;
            this.runningWrites.set(service, otherWrites);
            if (this.ended || this.knownAccessories[accessory.UUID] !== accessory) {
                return;
            }
            // The device keeps its value, but the ioBroker state already has the rejected one
            if (
                !isAccepted &&
                this.latestWrites.get(characteristic) === write &&
                characteristic.value !== undefined &&
                characteristic.value !== null
            ) {
                await this.handleCharValue(accessory, service, characteristic, characteristic.value);
            }
            // While another write is running the plugin may still report the value before it
            if (!otherWrites) {
                await this.server?.bridgeService.bridge.___pollAccessoryService(accessory, service);
            }
        } else {
            this.logger.debug(`id ${id} not known`);
            callback?.(
                `id ${id} not available for setValue (Accessory exists: ${
                    entry?.accessoryUUID ? this.knownAccessories[entry.accessoryUUID] !== undefined : 'unknown'
                })`,
            );
        }
    }

    private async handleCharValue(
        accessory: HapAccessory,
        serv: HapService,
        char: HapCharacteristic,
        newValue: CharacteristicValue | undefined,
    ): Promise<void> {
        this.logger.debug(`handleCharValue = ${newValue}`);
        this.logger.silly(`characteristic = ${customStringify(char)}`);
        this.logger.silly(`accessory =${customStringify(accessory)}`);

        const sr_id = serv.UUID;
        const sr_idname = this.mapper.mapServiceType(sr_id, serv.displayName);
        const ch_id = char.UUID;
        const ch_idname = this.mapper.mapCharacteristicType(sr_id, ch_id, char.displayName);
        const dev_id = accessory.UUID;
        const dev_idname = this.mapper.mapAccessoryUUID(dev_id, accessory.displayName);
        let value = newValue;

        // if we had a value before and now undefined convert to "null"
        const key = this.pollingKey(accessory, serv, char);
        if (this.characteristicValues[key] !== undefined && value === undefined) {
            value = null;
        }
        if (value !== undefined) {
            await this.config.setState(dev_idname, sr_idname, ch_idname, value);
        }
    }
}
