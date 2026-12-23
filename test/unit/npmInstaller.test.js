'use strict';

const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { requireBuild } = require('./helpers');

const { NpmInstaller } = requireBuild('lib/npm-installer.js');

// the fake npm is a shell script
(process.platform === 'win32' ? describe.skip : describe)('NpmInstaller', function () {
    // the first start of a new executable can take some seconds
    this.timeout(10000);

    let dir;
    let log;

    /** @param script shell commands of the fake npm, $6 is the library */
    function createInstaller(script, delay = () => Promise.resolve()) {
        const command = path.join(dir, 'fake-npm');
        fs.writeFileSync(command, `#!/bin/sh\necho "$6" >> calls\n${script}\n`, { mode: 0o755 });
        const logger = {
            info: message => log.push(`info ${message}`),
            warn: message => log.push(`warn ${message}`),
            error: message => log.push(`error ${message}`),
        };
        return new NpmInstaller({ dir, logger, delay, command });
    }

    const getCalls = () => {
        const file = path.join(dir, 'calls');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
    };
    const pidFile = () => path.join(dir, 'node_modules', '.ham-npm-install.pid');

    function setInstalled(name, version) {
        const moduleDir = path.join(dir, 'node_modules', name);
        fs.mkdirSync(moduleDir, { recursive: true });
        fs.writeFileSync(path.join(moduleDir, 'package.json'), JSON.stringify({ name, version }));
    }

    const installScript = version => `mkdir -p node_modules/a; echo '{"version":"${version}"}' > node_modules/a/package.json`;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ham-npm-'));
        log = [];
    });

    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('installs a missing library', async () => {
        await createInstaller(installScript('1.0.0')).install('a');
        assert.deepStrictEqual(getCalls(), ['a']);
        assert.ok(!fs.existsSync(pidFile()));
    });

    it('does not install an existing library without version or in the pinned version', async () => {
        setInstalled('a', '1.0.0');
        const installer = createInstaller('');
        await installer.install('a');
        await installer.install('a@1.0.0');
        await installer.install('a@latest');
        assert.deepStrictEqual(getCalls(), []);
    });

    it('installs an existing library with force or in another pinned version', async () => {
        setInstalled('a', '1.0.0');
        const installer = createInstaller(installScript('1.1.0'));
        await installer.install('a@1.1.0');
        await installer.install('a', true);
        assert.deepStrictEqual(getCalls(), ['a@1.1.0', 'a']);
        assert.ok(!log.some(l => l.startsWith('warn')));
    });

    it('keeps the existing version if the update fails', async () => {
        setInstalled('a', '1.0.0');
        await createInstaller('exit 7').install('a@1.1.0');
        assert.strictEqual(getCalls().length, 1);
        assert.ok(log.includes('error Cannot install a@1.1.0: 7'));
        assert.ok(log.some(l => /^warn a@1.1.0 could not be installed/.test(l)));
    });

    it('installs from a URL every time and only once per start', async () => {
        await createInstaller('exit 1').install('https://example.com/a.tgz');
        assert.strictEqual(getCalls().length, 1);
    });

    it('gives up after 3 attempts', async () => {
        await assert.rejects(createInstaller('exit 1').install('a'), /not installed after 3 attempts/);
        assert.strictEqual(getCalls().length, 3);
    });

    it('reports a missing npm', async () => {
        const installer = createInstaller('');
        fs.rmSync(path.join(dir, 'fake-npm'));
        await assert.rejects(installer.install('a'), /not installed/);
        assert.ok(log.some(l => /^error Cannot install a: Error: spawn .*ENOENT/.test(l)));
    });

    it('starts no npm after stop()', async () => {
        const installer = createInstaller('');
        installer.stop();
        await assert.rejects(installer.install('a'), /canceled/);
        assert.deepStrictEqual(getCalls(), []);
    });

    it('waits until the npm of a former start has finished', async () => {
        const former = spawn('sleep', ['60']);
        const exited = new Promise(resolve => former.on('exit', resolve));
        fs.mkdirSync(path.join(dir, 'node_modules'));
        fs.writeFileSync(pidFile(), String(former.pid));
        let waits = 0;
        const installer = createInstaller(installScript('1.0.0'), async () => {
            assert.deepStrictEqual(getCalls(), []);
            if (++waits === 3) {
                former.kill();
                await exited;
            }
        });
        await installer.install('a');
        assert.strictEqual(waits, 3);
        assert.deepStrictEqual(getCalls(), ['a']);
    });

    it('waits only once if the process ID belongs to another program', async () => {
        const other = spawn('sleep', ['60']);
        setInstalled('a', '1.0.0');
        fs.writeFileSync(pidFile(), String(other.pid));
        let waits = 0;
        const installer = createInstaller('', () => {
            waits++;
            return Promise.resolve();
        });
        await installer.install('a');
        assert.strictEqual(waits, 300);
        await installer.install('a');
        assert.strictEqual(waits, 300);
        other.kill();
    });

    it('ignores the process ID of a finished npm', async () => {
        const former = spawn('true');
        await new Promise(resolve => former.on('exit', resolve));
        fs.mkdirSync(path.join(dir, 'node_modules'));
        fs.writeFileSync(pidFile(), String(former.pid));
        await createInstaller(installScript('1.0.0'), () => assert.fail('must not wait')).install('a');
        assert.deepStrictEqual(getCalls(), ['a']);
    });

    it('stores the process ID while npm is running', async () => {
        const script = `sleep 0.3; echo "$(cat ${pidFile()})" > pid; echo $$ >> pid; ${installScript('1.0.0')}`;
        await createInstaller(script).install('a');
        const [stored, own] = fs.readFileSync(path.join(dir, 'pid'), 'utf8').trim().split('\n');
        assert.strictEqual(stored, own);
    });
});
