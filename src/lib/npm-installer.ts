import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorToString, getLibraryDir, getPinnedVersion, isInstallNeeded, readTextFile } from './utils';

const INSTALL_ATTEMPTS = 3;
const WAIT_INTERVAL = 1000;
/** Maximum time in ms to wait for an npm of a former start, its process ID may belong to another program meanwhile */
const MAX_WAIT = 5 * 60_000;

export interface NpmInstallerOptions {
    /** The npm modules are installed into `node_modules` of this directory */
    dir: string;
    logger: Pick<ioBroker.Logger, 'info' | 'warn' | 'error'>;
    delay(ms: number): Promise<void>;
    /** npm executable, only to be replaced in tests */
    command?: string;
}

function isRunning(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        // the process of another user cannot be signaled, but it exists
        return err instanceof Error && 'code' in err && err.code === 'EPERM';
    }
}

/**
 * Installs npm modules into the adapter directory. A running npm is not stopped with the adapter, because it would leave
 * incomplete modules. Instead, its process ID is stored and the next start waits until it has finished.
 */
export class NpmInstaller {
    private readonly nodeModules: string;
    private readonly pidFile: string;
    private stopped = false;

    public constructor(private readonly options: NpmInstallerOptions) {
        this.nodeModules = join(options.dir, 'node_modules');
        this.pidFile = join(this.nodeModules, '.ham-npm-install.pid');
    }

    /** No installation is started anymore */
    public stop(): void {
        this.stopped = true;
    }

    /**
     * Installs the library if it is missing or installed in another version than the pinned one (or always for URLs and
     * with `force`) with up to 3 attempts. A failed installation from a URL and a failed update of an existing library are
     * only logged and not repeated.
     *
     * @param npmLib npm package (with optional version) or URL
     * @param force install in any case
     * @throws {Error} if the library is still missing after the last attempt or the installer was stopped
     */
    public async install(npmLib: string, force = false): Promise<void> {
        const { logger } = this.options;
        const isUrl = npmLib.includes('://');
        const packageFile = join(this.nodeModules, getLibraryDir(npmLib), 'package.json');
        const isOutdated = (): boolean =>
            !isUrl && isInstallNeeded(readTextFile(packageFile), getPinnedVersion(npmLib));

        await this.waitForFormerInstallation();
        if (!isUrl && !force && !isOutdated()) {
            return;
        }
        logger.info(`Install/Update ${npmLib}`);
        for (let attempt = 1; attempt <= INSTALL_ATTEMPTS && !this.stopped; attempt++) {
            await this.runNpm(npmLib);
            if (isUrl || existsSync(packageFile)) {
                if (isOutdated()) {
                    logger.warn(`${npmLib} could not be installed, the existing version is used`);
                }
                return;
            }
        }
        throw new Error(
            this.stopped
                ? `Installation of ${npmLib} canceled`
                : `Library ${npmLib} not installed after ${INSTALL_ATTEMPTS} attempts`,
        );
    }

    private async waitForFormerInstallation(): Promise<void> {
        const { logger, delay } = this.options;
        const pid = Number(readTextFile(this.pidFile));
        if (!pid) {
            return;
        }
        if (pid !== process.pid && isRunning(pid)) {
            logger.info('Wait until the npm installation of the former start has finished');
        }
        for (let waited = 0; waited < MAX_WAIT && pid !== process.pid && isRunning(pid); waited += WAIT_INTERVAL) {
            if (this.stopped) {
                return;
            }
            await delay(WAIT_INTERVAL);
        }
        rmSync(this.pidFile, { force: true });
    }

    private runNpm(npmLib: string): Promise<void> {
        const { logger, dir, command = 'npm' } = this.options;
        const isWindows = process.platform === 'win32';
        if (isWindows && /["%]/.test(npmLib)) {
            // cmd.exe interprets them also inside of quotes
            logger.error(`Cannot install ${npmLib}: invalid characters`);
            return Promise.resolve();
        }
        if (!existsSync(this.nodeModules)) {
            mkdirSync(this.nodeModules);
        }

        const args = ['install', '--omit=dev', '--loglevel', 'error', '--'];
        logger.info(`npm ${args.join(' ')} ${npmLib} (System call)`);

        return new Promise(resolve => {
            const spawnOptions = { cwd: dir, windowsHide: true };
            // npm is a batch file on Windows, which can only be started with a shell
            const child = isWindows
                ? spawn(`${command} ${args.join(' ')} "${npmLib}"`, { ...spawnOptions, shell: true })
                : spawn(command, [...args, npmLib], spawnOptions);

            child.stdout.on('data', (buf: Buffer) => logger.info(buf.toString('utf8')));
            child.stderr.on('data', (buf: Buffer) => logger.info(buf.toString('utf8')));

            const onEnd = (error?: string): void => {
                rmSync(this.pidFile, { force: true });
                if (error) {
                    logger.error(`Cannot install ${npmLib}: ${error}`);
                }
                resolve();
            };
            child.on('error', err => onEnd(errorToString(err)));
            child.on('exit', (code, signal) => onEnd(code === 0 ? undefined : String(code ?? signal)));

            if (child.pid) {
                writeFileSync(this.pidFile, String(child.pid));
            }
        });
    }
}
