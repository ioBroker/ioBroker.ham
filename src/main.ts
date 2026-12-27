import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as utils from '@iobroker/adapter-core';
import { GlobalHandler } from './lib/global-handler';
import { NpmInstaller } from './lib/npm-installer';
import { forgetWrittenConfig, mergePluginChanges, rememberWrittenConfig } from './lib/plugin-config-changes';
import { StartupValues } from './lib/startup-values';
import { WrapperHandler } from './lib/wrapper-handler';
import type { CharacteristicValue, HamLogger, HandlerConfig, HomebridgeHandler, WrapperConfig } from './lib/types';
import { completeStateCommon, errorToString, parseWrapperConfig, splitLibraries } from './lib/utils';

/** Homebridge version installed into the adapter directory in local mode */
const INSTALL_LOCAL_HOMEBRIDGE_VERSION = '2.6.0';
/**
 * Minimum time in ms the plugins have for asynchronous work at shutdown, because Homebridge does not wait for it.
 * Must be below `common.stopTimeout`.
 */
const PLUGIN_SHUTDOWN_TIME = 1000;

/** Root directory of the adapter. This file is compiled to build/main.js, plugins are installed one level up. */
const ADAPTER_DIR = join(__dirname, '..');

/** Options of an adapter that is based on this one (e.g. ham-wemo) and requires `iobroker.ham` */
interface HamOptions extends Partial<utils.AdapterOptions> {
    /** Time in ms after the start until the adapter stops, for adapters with the mode `schedule` */
    exitAfter?: number;
}

class HamAdapter extends utils.Adapter {
    private readonly exitAfter: number | undefined;
    private homebridgeHandler: HomebridgeHandler | null = null;
    private readonly npmLibrariesToInstall: string[] = [];
    private readonly npmInstaller = new NpmInstaller({
        dir: ADAPTER_DIR,
        logger: {
            info: message => this.log.info(message),
            warn: message => this.log.warn(message),
            error: message => this.log.error(message),
        },
        delay: ms => this.delay(ms),
    });
    private readonly startupValues = new StartupValues();
    private stopping = false;
    private readonly dataDir = utils.getAbsoluteDefaultDataDir();

    public constructor({ exitAfter, ...options }: HamOptions = {}) {
        super({ ...options, name: options.name ?? 'ham' });
        this.exitAfter = exitAfter;

        this.on('ready', () =>
            this.onReady()
                .then(() => this.startExitTimer())
                .catch(err => this.onStartFailed(err)),
        );
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('unload', callback => this.onUnload(callback));

        process.on('SIGINT', () => void this.shutdownHomebridge());
        process.on('SIGTERM', () => void this.shutdownHomebridge());
        // js-controller stops the process after an uncaught exception, so Homebridge must be shut down too
        process.on('uncaughtException', err => this.onException(err));

        // Catch Homebridge Console Logging
        if (!process.argv.includes('--logs') && !process.argv.includes('-l')) {
            console.log = (logs: unknown): void => {
                if (this.log?.debug) {
                    this.log.debug(String(logs));
                }
                process.stdout.write(`${String(logs)}\n`);
            };
        }
    }

    private onException(err: unknown): void {
        this.log?.warn(`Exception: ${errorToString(err)}`);
        void this.shutdownHomebridge();
    }

    /** Stops the adapter with an error code, so js-controller restarts it */
    private async onStartFailed(err: unknown): Promise<void> {
        if (this.stopping) {
            this.log.debug(`Start canceled: ${errorToString(err)}`);
            return;
        }
        this.log.error(`Cannot start Homebridge: ${(err instanceof Error && err.stack) || errorToString(err)}`);
        await this.shutdownHomebridge();
        this.terminate('Homebridge cannot be started', utils.EXIT_CODES.UNCAUGHT_EXCEPTION);
    }

    /** Never rejects, may be called several times */
    private async shutdownHomebridge(): Promise<void> {
        if (!this.homebridgeHandler) {
            return;
        }
        const homebridgeShutdown = this.homebridgeHandler
            .end()
            .catch(err => this.log.warn(`Error while shutting down Homebridge: ${errorToString(err)}`));
        // `end()` saves the cache before it tells the plugins, so their time must start after the call.
        // The timers of the adapter cannot be used here: js-controller refuses them while the adapter stops
        await Promise.all([homebridgeShutdown, sleep(PLUGIN_SHUTDOWN_TIME)]);
    }

    // is called when adapter shuts down - callback has to be called under any circumstances!
    private onUnload(callback: () => void): void {
        this.stopping = true;
        this.npmInstaller.stop();
        void this.shutdownHomebridge().then(() => {
            this.log.info('cleaned everything up...');
            callback();
        });
    }

    // is called if a subscribed state changes
    private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
        // Warning, state can be null if it was deleted
        this.log.info(`stateChange ${id} ${JSON.stringify(state)}`);

        if (state && !state.ack) {
            const charId = id.substring(this.namespace.length + 1);
            this.log.debug(`Set value ${JSON.stringify(state.val)} for lookup id ${charId}`);
            void this.homebridgeHandler?.setValueForCharId(charId, state.val, (err, val) => {
                if (err) {
                    this.log.info(
                        `Error setting value ${JSON.stringify(state.val)} for ${charId}: ${errorToString(err)}`,
                    );
                } else {
                    if (val === undefined) {
                        val = state.val;
                    }
                    this.log.debug(`Set value ${JSON.stringify(val)} for ${charId} successful`);
                }
            });
        }
    }

    private updateDev = async (dev_id: string, dev_name: string, dev_type: number, dev_uuid: string): Promise<void> => {
        this.log.info(`updateDev ${dev_id}: name = ${dev_name} /type= ${dev_type}`);
        // create dev
        await this.extendObject(dev_id, {
            type: 'device',
            common: { name: dev_name },
            native: {
                UUID: dev_uuid,
                displayName: dev_name,
                category: dev_type,
            },
        });
    };

    private updateChannel = async (dev_id: string, ch_id: string, name: string, ch_uuid: string): Promise<void> => {
        const id = `${dev_id}.${ch_id}`;
        // create channel for dev
        this.log.info(`updateChannel ${id}: name = ${name}`);

        await this.extendObject(id, {
            type: 'channel',
            common: { name },
            native: {
                UUID: ch_uuid,
                displayName: name,
            },
        });
    };

    private updateState = async (
        dev_id: string,
        ch_id: string,
        st_id: string,
        name: string,
        value: CharacteristicValue | undefined,
        common: Partial<ioBroker.StateCommon> | undefined,
        st_uuid: string,
    ): Promise<void> => {
        const id = `${dev_id}.${ch_id}.${st_id}`;
        common = completeStateCommon(common, name);

        this.log.info(`updateState ${id}: value = ${value} /common= ${JSON.stringify(common)}`);
        this.startupValues.startCreation(id);

        await this.extendObject(id, {
            type: 'state',
            common,
            native: {
                UUID: st_uuid,
                displayName: name,
            },
        });

        const postponedValue = this.startupValues.finishCreation(id);
        if (postponedValue) {
            this.log.debug(`updateState ${id}: set postponed value = ${postponedValue.val}`);
            await this.setState(id, { ...postponedValue, ack: true });
        } else if (value !== undefined && !this.startupValues.hasReportedValue(id)) {
            // Only set values from object definition if no real queried value exists
            this.log.debug(`updateState ${id}: set value = ${value}`);
            await this.setState(id, { val: value, ack: true });
        }
    };

    private setHomebridgeState = async (
        dev_id: string,
        ch_id: string,
        st_id: string,
        value: CharacteristicValue,
    ): Promise<void> => {
        const id = `${dev_id}.${ch_id}.${st_id}`;
        this.log.debug(`setState ${id}: set value = ${value}`);
        if (this.startupValues.postpone(id, value)) {
            this.log.debug(`setState ${id}: postponed, because the object does not exist yet`);
            return;
        }
        await this.setState(id, value, true);
    };

    private async loadExistingAccessories(): Promise<void> {
        for (const device of await this.getDevicesAsync()) {
            const uuid: unknown = device.native?.UUID;
            const displayName: unknown = device.native?.displayName;
            if (typeof uuid === 'string' && uuid) {
                const name = typeof displayName === 'string' ? displayName : undefined;
                this.log.debug(`Remember existing Accessory ${name} with UUID ${uuid}`);
                this.homebridgeHandler?.registerExistingAccessory(uuid, name);
            }
        }
    }

    /**
     * Wrapper configuration as object, empty in global mode, which uses the config.json of the Homebridge installation.
     *
     * @returns null if the configuration is invalid
     */
    private getWrapperConfig(): WrapperConfig | null {
        if (this.config.useGlobalHomebridge) {
            return {};
        }
        try {
            return parseWrapperConfig(this.config.wrapperConfig);
        } catch (e) {
            this.log.error(`Cannot parse the wrapper configuration (JSON): ${errorToString(e)}`);
            return null;
        }
    }

    // is called when databases are connected and adapter received configuration.
    private async onReady(): Promise<void> {
        const usedLogger: HamLogger = {
            plugin: (level, message: string): void => this.log[level](message),
            info: (message: string): void => this.log.debug(message),
            warn: (message: string): void => this.log.warn(message),
            debug: (message: string): void => this.log.debug(message),
            silly: (message: string): void => this.log.silly(message),
        };
        if (this.config.virtualCommandLine) {
            // string-argv declares its types as ESM, so it is loaded via dynamic import from this CommonJS build
            const { parseArgsStringToArgv } = await import('string-argv');
            parseArgsStringToArgv(this.config.virtualCommandLine).forEach(e => process.argv.push(e));
        }

        const wrapperConfig = this.getWrapperConfig();
        if (!wrapperConfig) {
            return;
        }

        const configDir = join(this.dataDir, this.namespace.replace('.', '_'));
        if (!this.config.useGlobalHomebridge && (await this.savePluginChanges(configDir, wrapperConfig))) {
            return;
        }

        await this.checkLocalMode(wrapperConfig);
        if (!(await this.installAllLibraries())) {
            return;
        }

        const handlerConfig: Omit<HandlerConfig, 'homebridgeConfigPath'> = {
            logger: usedLogger,
            timers: {
                setTimeout: (callback, ms) => this.setTimeout(callback, ms),
                clearTimeout: timer => this.clearTimeout(timer),
            },
            updateDev: this.updateDev,
            updateChannel: this.updateChannel,
            updateState: this.updateState,
            setState: this.setHomebridgeState,
            ignoreInfoAccessoryServices: this.config.ignoreInfoAccessoryServices,
            // the old HTML admin stored the interval as string
            characteristicPollingInterval: Number(this.config.characteristicPollingInterval) * 1000,
            insecureAccess: this.config.insecureAccess || false,
            debugModeEnabled: this.config.debugModeEnabled || false,
            forbiddenCharacters: this.FORBIDDEN_CHARS,
            onStartFailed: err => void this.onStartFailed(err),
        };

        if (this.config.useGlobalHomebridge) {
            this.log.info('Adapter uses Global mode');
            this.log.debug(`Use Global Homebridge Path: ${this.config.globalHomebridgeBasePath}`);
            const delimiter = process.platform === 'win32' ? ';' : ':';
            let nodePathEnv = process.env.NODE_PATH;
            if (!nodePathEnv) {
                nodePathEnv = this.config.globalHomebridgeBasePath;
            } else {
                nodePathEnv = `${this.config.globalHomebridgeBasePath}${delimiter}${nodePathEnv}`;
            }
            nodePathEnv = `${join(this.config.globalHomebridgeBasePath, '..')}${delimiter}${nodePathEnv}`;
            // Homebridge's plugin manager reads NODE_PATH to find the globally installed plugins
            process.env.NODE_PATH = nodePathEnv;
            this.homebridgeHandler = new GlobalHandler();
            await this.homebridgeHandler.init({
                ...handlerConfig,
                homebridgeBasePath: this.config.globalHomebridgeBasePath,
                homebridgeConfigPath: this.config.globalHomebridgeConfigPath,
            });
        } else if (this.config.useLocalHomebridge) {
            this.log.info('Adapter uses Local mode');
            try {
                if (!existsSync(configDir)) {
                    mkdirSync(configDir);
                }
                // Homebridge and some plugins read this file
                writeFileSync(join(configDir, 'config.json'), JSON.stringify(wrapperConfig));
            } catch (err) {
                throw new Error(
                    `Error writing config file at ${join(configDir, 'config.json')}, but needed for local Mode to work: ${errorToString(err)}`,
                );
            }
            this.homebridgeHandler = new GlobalHandler();
            await this.homebridgeHandler.init({
                ...handlerConfig,
                homebridgeBasePath: join(ADAPTER_DIR, 'node_modules', 'homebridge'),
                homebridgeConfigPath: configDir,
            });
        } else {
            this.log.info('Adapter uses Wrapper mode');
            this.homebridgeHandler = new WrapperHandler();
            await this.homebridgeHandler.init({
                ...handlerConfig,
                homebridgeConfigPath: configDir,
                wrapperConfig,
                // The plugins are installed into the adapter directory, but the wrapper (and with it Homebridge, which
                // searches relative to itself) is usually hoisted into the node_modules of ioBroker
                customPluginPath: join(ADAPTER_DIR, 'node_modules'),
            });
        }

        if (!this.config.useGlobalHomebridge) {
            try {
                rememberWrittenConfig(configDir);
            } catch (err) {
                this.log.warn(`Changes that plugins make to the configuration will be lost: ${errorToString(err)}`);
            }
        }

        await this.loadExistingAccessories();

        await this.subscribeStatesAsync('*');

        this.homebridgeHandler.start();
    }

    /**
     * Also needed if Homebridge was not started, e.g. because the settings were changed: js-controller does not restart
     * an instance with the mode `schedule` then, and does not start it again as long as it runs.
     */
    private startExitTimer(): void {
        if (this.exitAfter && !this.stopping) {
            this.setTimeout(() => void this.stop?.(), this.exitAfter);
        }
    }

    /** @returns true if the adapter must not continue (it will be restarted because of the config change) */
    private async savePluginChanges(configDir: string, wrapperConfig: WrapperConfig): Promise<boolean> {
        let merged: WrapperConfig | null;
        try {
            merged = mergePluginChanges(configDir, wrapperConfig);
        } catch (err) {
            // the text of a SyntaxError can contain a part of the file, e.g. a token
            const reason = err instanceof SyntaxError ? 'config.json is no valid JSON' : errorToString(err);
            this.log.warn(`Cannot check the configuration for changes of plugins: ${reason}`);
            merged = null;
        }
        if (!merged) {
            try {
                forgetWrittenConfig(configDir);
            } catch (err) {
                this.log.warn(`Cannot remove the copy of the former configuration: ${errorToString(err)}`);
            }
            return false;
        }
        this.log.info('A plugin changed the Homebridge configuration, the changes are saved ... restarting ...');
        const instanceId = `system.adapter.${this.namespace}`;
        const instance = await this.getForeignObjectAsync(instanceId);
        if (!instance) {
            throw new Error(`The object ${instanceId} does not exist`);
        }
        // The settings dialogs of adapters that are based on this one need an object if it was one
        instance.native.wrapperConfig =
            typeof this.config.wrapperConfig === 'string' ? JSON.stringify(merged, null, 2) : merged;
        // not extendForeignObject, because it would merge the arrays with the old ones
        await this.setForeignObjectAsync(instanceId, instance);
        return true;
    }

    private async installLibraries(): Promise<void> {
        while (this.npmLibrariesToInstall.length && !this.stopping) {
            const lib = this.npmLibrariesToInstall[0];
            try {
                await this.npmInstaller.install(lib, this.config.updateLibraries);
            } catch (err) {
                this.log.error(errorToString(err));
            }
            this.npmLibrariesToInstall.shift();
        }
    }

    /** @returns false if the adapter must not continue (it will be restarted because of a config change) */
    private async installAllLibraries(): Promise<boolean> {
        if (this.config?.libraries && !this.config.useGlobalHomebridge) {
            this.npmLibrariesToInstall.push(...splitLibraries(this.config.libraries));
        }

        if (this.npmLibrariesToInstall.length) {
            this.log.info(`Check the following Libraries: ${this.npmLibrariesToInstall.join(', ')}`);
            await this.installLibraries();
        } else {
            this.log.info('No additional Libraries to install ...');
        }
        if (this.stopping) {
            return false;
        }
        if (this.config.updateLibraries) {
            this.log.info('Installation of all NPM Modules finished ... restarting ...');
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: {
                    updateLibraries: false,
                },
            });
            return false;
        }
        return true;
    }

    /** @throws {Error} if Homebridge cannot be installed */
    private async checkLocalMode(wrapperConfig: WrapperConfig): Promise<void> {
        if (!this.config.useLocalHomebridge) {
            return;
        }
        const localConfigDir = join(this.dataDir, this.namespace.replace('.', '_'));
        if (existsSync(join(localConfigDir, 'config.json'))) {
            try {
                const formerConfig = parseWrapperConfig(readFileSync(join(localConfigDir, 'config.json'), 'utf8'));
                if (
                    formerConfig.bridge?.username &&
                    wrapperConfig.bridge?.username &&
                    wrapperConfig.bridge.username !== formerConfig.bridge.username
                ) {
                    this.log.info('remove homebridge cache directory because Bridge username changed!');
                    rmSync(localConfigDir, { recursive: true, force: true });
                }
            } catch (err) {
                this.log.error(`Error while checking former homebridge config: ${errorToString(err)}`);
            }
        }

        await this.npmInstaller.install(`homebridge@${INSTALL_LOCAL_HOMEBRIDGE_VERSION}`, this.config.updateLibraries);
    }
}

if (require.main !== module) {
    // For adapters that are based on this one, and for the compact mode. The options can be only the name of the adapter.
    module.exports = (options?: string | HamOptions) =>
        new HamAdapter(typeof options === 'string' ? { name: options } : options);
} else {
    // otherwise start the instance directly
    (() => new HamAdapter())();
}
