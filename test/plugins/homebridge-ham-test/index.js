'use strict';

const { writeFileSync } = require('node:fs');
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

/**
 * Platform plugin that publishes an external accessory (like cameras or TVs, they are not part of the bridge) and does
 * asynchronous work at shutdown: it writes the file `shutdownFile` of its config.
 */
class HamTestPlatform {
    constructor(log, config, api) {
        const { Service, Characteristic, Categories, uuid } = api.hap;
        api.on('didFinishLaunching', () => {
            const accessory = new api.platformAccessory(
                config.name,
                uuid.generate(`ham-test-${config.name}`),
                Categories.SWITCH,
            );
            const service = accessory.addService(Service.Switch, `${config.name} Switch`);
            service.getCharacteristic(Characteristic.On).onGet(() => true);
            api.publishExternalAccessories('homebridge-ham-test', [accessory]);
        });
        api.on('shutdown', async () => {
            await delay(900);
            writeFileSync(config.shutdownFile, 'done');
        });
    }

    configureAccessory() {}
}

module.exports = api => {
    api.registerAccessory('HamTest', HamTestAccessory);
    api.registerPlatform('HamTestPlatform', HamTestPlatform);
};
