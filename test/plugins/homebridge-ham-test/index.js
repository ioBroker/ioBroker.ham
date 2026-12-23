'use strict';

const { readFileSync, writeFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

/**
 * Accessory plugin for the integration tests, written with the API of Homebridge >= 1.3 (onGet / onSet),
 * so it runs with Homebridge 1 and 2.
 * - CurrentTemperature: read-only, counts up on every read (polling)
 * - On (Switch): read/write, needs some time to set the value like a real device
 */
class HamTestAccessory {
    constructor(log, config, api) {
        const { Service, Characteristic } = api.hap;
        this.temperature = 20;
        this.on = false;

        this.information = new Service.AccessoryInformation()
            .setCharacteristic(Characteristic.Manufacturer, 'ioBroker')
            .setCharacteristic(Characteristic.Model, 'Ham Test');

        this.sensor = new Service.TemperatureSensor(`${config.name} Temperature`);
        this.sensor.getCharacteristic(Characteristic.CurrentTemperature).onGet(() => this.temperature++);

        this.switch = new Service.Switch(`${config.name} Switch`);
        this.switch
            .getCharacteristic(Characteristic.On)
            .onGet(() => this.on)
            .onSet(async value => {
                await delay(300);
                log.info(`set On to ${value}`);
                this.on = value;
            });
    }

    getServices() {
        return [this.information, this.sensor, this.switch];
    }
}

/** UUID of the custom characteristic, not known by HAP-NodeJS */
const ALTITUDE_UUID = 'A8AF30E7-5C8E-43BF-BB21-3C1343229260';

/**
 * Platform plugin that
 * - publishes an external accessory (like cameras or TVs, they are not part of the bridge)
 * - registers a dynamic accessory with a custom characteristic, whose value is only pushed and never read;
 *   from the second start on Homebridge restores the accessory from its cache
 * - renews its `token` in the config.json of Homebridge like homebridge-ring
 * - does asynchronous work at shutdown: it writes the file `shutdownFile` of its config
 */
class HamTestPlatform {
    constructor(log, config, api) {
        const { Service, Characteristic, Categories, Formats, Perms, uuid } = api.hap;
        let pushTimer;
        api.on('didFinishLaunching', () => {
            if (config.token) {
                const file = api.user.configPath();
                writeFileSync(file, readFileSync(file, 'utf8').replace(config.token, 'new-token'));
            }

            const accessory = new api.platformAccessory(
                config.name,
                uuid.generate(`ham-test-${config.name}`),
                Categories.SWITCH,
            );
            const service = accessory.addService(Service.Switch, `${config.name} Switch`);
            service.getCharacteristic(Characteristic.On).onGet(() => true);
            api.publishExternalAccessories('homebridge-ham-test', [accessory]);

            if (!this.sun) {
                this.sun = new api.platformAccessory('Sun', uuid.generate('ham-test-sun'));
                const characteristic = new Characteristic('Altitude', ALTITUDE_UUID, {
                    format: Formats.FLOAT,
                    perms: [Perms.PAIRED_READ, Perms.NOTIFY],
                    minValue: 0,
                    maxValue: 100000,
                });
                characteristic.value = 1;
                this.sun.addService(Service.LightSensor, 'Sun').addCharacteristic(characteristic);
                api.registerPlatformAccessories('homebridge-ham-test', 'HamTestPlatform', [this.sun]);
            }
            const altitude = this.sun.getService(Service.LightSensor).getCharacteristic('Altitude');
            pushTimer = setInterval(() => altitude.updateValue(altitude.value + 1), 1000);
        });
        api.on('shutdown', async () => {
            clearInterval(pushTimer);
            await delay(900);
            writeFileSync(config.shutdownFile, 'done');
        });
    }

    configureAccessory(accessory) {
        this.sun = accessory;
    }
}

module.exports = api => {
    api.registerAccessory('HamTest', HamTestAccessory);
    api.registerPlatform('HamTestPlatform', HamTestPlatform);
};
