'use strict';

const assert = require('node:assert');
const { requireBuild } = require('./helpers');

const { StartupValues } = requireBuild('lib/startup-values.js');

describe('StartupValues', () => {
    it('postpones a value until the object exists', () => {
        const values = new StartupValues();
        assert.strictEqual(values.postpone('a', 5), true);
        assert.strictEqual(values.finishCreation('a').val, 5);
        assert.strictEqual(values.hasReportedValue('a'), true);
        assert.strictEqual(values.postpone('a', 6), false);
        assert.strictEqual(values.finishCreation('a'), undefined, 'written only once');
    });

    it('ignores empty values before the creation', () => {
        const values = new StartupValues();
        assert.strictEqual(values.postpone('a', false), true);
        values.startCreation('a');
        assert.strictEqual(values.finishCreation('a'), undefined);
        assert.strictEqual(values.hasReportedValue('a'), false);
    });

    it('uses an empty value that follows another value', () => {
        const values = new StartupValues();
        values.postpone('a', true);
        values.postpone('a', false);
        assert.strictEqual(values.finishCreation('a').val, false);
    });

    it('uses an empty value that arrives during the creation', () => {
        const values = new StartupValues();
        values.startCreation('a');
        values.postpone('a', false);
        values.postpone('b', false);
        assert.strictEqual(values.finishCreation('a').val, false);
        assert.strictEqual(values.finishCreation('b'), undefined);
    });

    it('remembers a value that was written directly', () => {
        const values = new StartupValues();
        values.finishCreation('a');
        assert.strictEqual(values.hasReportedValue('a'), false);
        values.postpone('a', 1);
        assert.strictEqual(values.hasReportedValue('a'), true);
    });
});
