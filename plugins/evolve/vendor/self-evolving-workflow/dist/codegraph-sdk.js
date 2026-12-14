import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { InputError } from './common.js';
const require = createRequire(import.meta.url);
const PACKAGE = '@colbymchenry/codegraph';
let loaded;
/** 只接受显式的包根目录；不从当前业务项目的依赖或 PATH 隐式选择后端。 */
function projectSelection(root) {
    const path = join(root, '.evolve', 'config.json');
    let raw;
    try {
        raw = readFileSync(path, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return '';
        throw new InputError(`Cannot read CodeGraph project configuration: ${String(error)}`);
    }
    try {
        const config = JSON.parse(raw);
        if (config.codegraphPath === undefined)
            return '';
        if (typeof config.codegraphPath !== 'string' || !config.codegraphPath.trim()) {
            throw new Error('codegraphPath must be a non-empty absolute path');
        }
        return config.codegraphPath.trim();
    }
    catch (error) {
        throw new InputError(`Invalid CodeGraph project configuration: ${String(error)}`);
    }
}
export function codeGraphSdk(root = process.cwd()) {
    const selection = process.env.EVOLVE_CODEGRAPH_PATH?.trim() || projectSelection(root);
    if (loaded) {
        if (selection !== loaded.selection)
            throw new InputError('CodeGraph selection changed after loading CodeGraph; restart the process to switch backends');
        return loaded.sdk;
    }
    if (selection && !isAbsolute(selection))
        throw new InputError('EVOLVE_CODEGRAPH_PATH / codegraphPath must be an absolute path to a built CodeGraph package directory');
    try {
        const packageRoot = realpathSync(selection || dirname(require.resolve(`${PACKAGE}/package.json`)));
        const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
        if (manifest.name !== PACKAGE)
            throw new InputError(`EVOLVE_CODEGRAPH_PATH / codegraphPath must point to the ${PACKAGE} package`);
        const entry = require.resolve(packageRoot);
        const sdk = require(entry);
        for (const name of ['CodeGraph', 'isInitialized', 'getCodeGraphDir', 'getDatabasePath']) {
            if (typeof sdk[name] !== 'function')
                throw new InputError(`CodeGraph SDK is missing required API: ${name}`);
        }
        for (const name of ['initSync', 'open', 'openSync', 'recreate']) {
            if (typeof sdk.CodeGraph[name] !== 'function')
                throw new InputError(`CodeGraph SDK is missing required API: CodeGraph.${name}`);
        }
        loaded = { selection, sdk, info: {
                source: selection ? 'custom' : 'bundled', version: manifest.version ?? 'unknown', packageRoot, entry,
            } };
        return sdk;
    }
    catch (error) {
        if (error instanceof InputError)
            throw error;
        throw new InputError(`Cannot load ${selection ? 'EVOLVE_CODEGRAPH_PATH / codegraphPath' : 'bundled CodeGraph'}: ${error instanceof Error ? error.message : String(error)}. Install dependencies and build the selected package first.`);
    }
}
export function codeGraphBackend(root = process.cwd()) {
    codeGraphSdk(root);
    return { ...loaded.info };
}
