import assert from 'assert'
import { access, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { GameRandomizer } from '../index.js'
import { Console } from '../model/console.js'
import { CACHE_VERSION, getDefaultCachePath } from '../model/index-cache.js'

const toGlob = (...segments) => join(...segments).replace(/\\/g, '/')

const fileExists = async (filePath) => {
    try {
        await access(filePath)
        return true
    } catch {
        return false
    }
}

const sortedGameNames = (gameConsole) => gameConsole.games.map(game => game.name).sort()

describe('Index caching', () => {
    let tempDir

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), 'game-randomizer-cache-'))
    })

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true })
    })

    const writeConfig = async (consoles, extra = {}) => {
        const configPath = join(tempDir, 'game-config.json')
        const config = {
            emulators: [{ name: 'TestEmu', executable: 'emu.exe', commandLineOptions: '', consoleTags: ['nes', 'snes'] }],
            consoles,
            ...extra
        }
        await writeFile(configPath, JSON.stringify(config, null, 4), 'utf8')
        return configPath
    }

    it('automatically persists the index cache and reuses it across GameRandomizer instances', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Mario.nes'), '')
        await writeFile(join(nesDir, 'Zelda.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])
        const cachePath = getDefaultCachePath(configPath)

        const first = new GameRandomizer()
        await first.scanForGames(configPath)

        assert.strictEqual(await fileExists(cachePath), true)
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['Mario', 'Zelda'])

        // Modify the ROM directory after the initial scan
        await writeFile(join(nesDir, 'Metroid.nes'), '')
        await unlink(join(nesDir, 'Zelda.nes'))

        // A new instance should load from the persisted cache without rescanning the directory
        const second = new GameRandomizer()
        await second.scanForGames(configPath)

        assert.deepStrictEqual(sortedGameNames(second.consoles[0]), ['Mario', 'Zelda'])
    })

    it('rebuilds the cache after expungeCache() is called', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Mario.nes'), '')
        await writeFile(join(nesDir, 'Zelda.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])
        const cachePath = getDefaultCachePath(configPath)

        const randomizer = new GameRandomizer()
        await randomizer.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['Mario', 'Zelda'])

        await writeFile(join(nesDir, 'Metroid.nes'), '')
        await unlink(join(nesDir, 'Zelda.nes'))

        await randomizer.expungeCache()
        assert.strictEqual(await fileExists(cachePath), false)
        assert.deepStrictEqual(randomizer.searchGames('Mario'), [])

        await randomizer.scanForGames(configPath)
        assert.strictEqual(await fileExists(cachePath), true)
        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['Mario', 'Metroid'])
    })

    it('supports rebuilding on demand with scanForGames(configPath, { expungeCache: true })', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Mario.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])

        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['Mario'])

        await writeFile(join(nesDir, 'Castlevania.nes'), '')

        await first.scanForGames(configPath, { expungeCache: true })
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['Castlevania', 'Mario'])

        // Verify the rebuilt cache was persisted for subsequent instances
        await unlink(join(nesDir, 'Castlevania.nes'))
        const second = new GameRandomizer()
        await second.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(second.consoles[0]), ['Castlevania', 'Mario'])
    })

    it('isolates multiple consoles and invalidates only consoles whose scan settings change', async () => {
        const nesDir = join(tempDir, 'nes')
        const snesDir = join(tempDir, 'snes')
        await mkdir(nesDir)
        await mkdir(snesDir)
        await writeFile(join(nesDir, 'Mario.nes'), '')
        await writeFile(join(snesDir, 'Chrono.sfc'), '')
        await writeFile(join(snesDir, 'Chrono Beta.sfc'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] },
            { name: 'SNES', romRoots: [toGlob(snesDir, '**/*.sfc')], commandLineOptions: '', tags: ['snes'] }
        ])

        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['Mario'])
        assert.deepStrictEqual(sortedGameNames(first.consoles[1]), ['Chrono', 'Chrono Beta'])

        // Add new files to both directories, then update only SNES excludeNames
        await writeFile(join(nesDir, 'Kirby.nes'), '')
        await writeFile(join(snesDir, 'EarthBound.sfc'), '')

        await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] },
            { name: 'SNES', romRoots: [toGlob(snesDir, '**/*.sfc')], commandLineOptions: '', tags: ['snes'], excludeNames: ['Beta'] }
        ])

        const second = new GameRandomizer()
        await second.scanForGames(configPath)

        // Unchanged NES console still hits cache; changed SNES console rescans with new filter
        assert.deepStrictEqual(sortedGameNames(second.consoles[0]), ['Mario'])
        assert.deepStrictEqual(sortedGameNames(second.consoles[1]), ['Chrono', 'EarthBound'])

        // Changing romRoots for NES invalidates NES without affecting SNES
        const nesExtraDir = join(tempDir, 'nes-extra')
        await mkdir(nesExtraDir)
        await writeFile(join(nesExtraDir, 'PunchOut.nes'), '')
        await writeFile(join(snesDir, 'Metroid3.sfc'), '')

        await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesExtraDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] },
            { name: 'SNES', romRoots: [toGlob(snesDir, '**/*.sfc')], commandLineOptions: '', tags: ['snes'], excludeNames: ['Beta'] }
        ])

        const third = new GameRandomizer()
        await third.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(third.consoles[0]), ['PunchOut'])
        assert.deepStrictEqual(sortedGameNames(third.consoles[1]), ['Chrono', 'EarthBound'])
    })

    it('caches empty scan results until expunged', async () => {
        const emptyDir = join(tempDir, 'empty')
        await mkdir(emptyDir)

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(emptyDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])

        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.deepStrictEqual(first.consoles[0].games, [])

        await writeFile(join(emptyDir, 'Contra.nes'), '')

        const second = new GameRandomizer()
        await second.scanForGames(configPath)
        assert.deepStrictEqual(second.consoles[0].games, [])

        await second.scanForGames(configPath, { expungeCache: true })
        assert.deepStrictEqual(sortedGameNames(second.consoles[0]), ['Contra'])
    })

    it('recovers automatically from corrupted or incompatible cache files', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Tetris.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])
        const cachePath = getDefaultCachePath(configPath)

        // Invalid JSON
        await writeFile(cachePath, '{not valid json', 'utf8')
        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['Tetris'])

        const repaired = JSON.parse(await readFile(cachePath, 'utf8'))
        assert.strictEqual(repaired.version, CACHE_VERSION)

        // Incompatible schema version
        await writeFile(cachePath, JSON.stringify({ version: 999, consoles: {} }), 'utf8')
        const second = new GameRandomizer()
        await second.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(second.consoles[0]), ['Tetris'])
    })

    it('creates missing cache parent directories and degrades safely if the cache path is unwritable', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'MegaMan.nes'), '')

        const nestedCachePath = join(tempDir, 'nested', 'cache', 'index.json')
        const configPath = await writeConfig(
            [{ name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }],
            { cachePath: 'nested/cache/index.json' }
        )

        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.strictEqual(await fileExists(nestedCachePath), true)
        assert.deepStrictEqual(sortedGameNames(first.consoles[0]), ['MegaMan'])

        // Point cachePath at an existing directory so reading/writing it as a file fails safely
        const dirAsCachePath = join(tempDir, 'unwritable-dir')
        await mkdir(dirAsCachePath)

        const fallbackRandomizer = new GameRandomizer(undefined, { cachePath: dirAsCachePath })
        await fallbackRandomizer.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(fallbackRandomizer.consoles[0]), ['MegaMan'])

        // In-memory fallback still caches on the same instance until expunged
        await writeFile(join(nesDir, 'DuckTales.nes'), '')
        await fallbackRandomizer.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(fallbackRandomizer.consoles[0]), ['MegaMan'])

        await fallbackRandomizer.expungeCache()
        await fallbackRandomizer.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(fallbackRandomizer.consoles[0]), ['DuckTales', 'MegaMan'])
    })

    it('supports memory-only caching when cachePath is null', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'PunchOut.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])
        const defaultCachePath = getDefaultCachePath(configPath)

        const randomizer = new GameRandomizer()
        await randomizer.scanForGames(configPath, { cachePath: null })
        assert.strictEqual(await fileExists(defaultCachePath), false)
        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['PunchOut'])

        await writeFile(join(nesDir, 'Excitebike.nes'), '')
        await randomizer.scanForGames(configPath, { cachePath: null })
        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['PunchOut'])

        await randomizer.expungeCache()
        await randomizer.scanForGames(configPath, { cachePath: null })
        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['Excitebike', 'PunchOut'])
    })

    it('handles concurrent scans cleanly without corrupting cache state', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Gradius.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])

        const randomizer = new GameRandomizer()
        await randomizer.expungeCache(join(tempDir, 'missing.cache.json'))

        await Promise.all([
            randomizer.scanForGames(configPath),
            randomizer.scanForGames(configPath)
        ])

        assert.deepStrictEqual(sortedGameNames(randomizer.consoles[0]), ['Gradius'])

        const persisted = JSON.parse(await readFile(getDefaultCachePath(configPath), 'utf8'))
        assert.strictEqual(persisted.version, CACHE_VERSION)
        assert.strictEqual(Object.keys(persisted.consoles).length, 1)

        const directConsole = new Console('NES', [toGlob(nesDir, '**/*.nes')], '', ['nes'])
        await Promise.all([
            directConsole.scanForGames(),
            directConsole.scanForGames()
        ])
        assert.deepStrictEqual(sortedGameNames(directConsole), ['Gradius'])
    })

    it('does not reuse stale in-flight scans after expungeCache() or concurrent { expungeCache: true }', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Mario.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])

        // Scenario A: in-flight scan superseded by expungeCache(), followed by a fresh scan
        const randomizerA = new GameRandomizer()
        const inFlight = randomizerA.scanForGames(configPath)
        await randomizerA.expungeCache()
        const freshResult = await randomizerA.scanForGames(configPath)
        await inFlight

        assert.strictEqual(freshResult.length, 1)
        assert.strictEqual(randomizerA.consoles.length, 1)
        assert.deepStrictEqual(sortedGameNames(randomizerA.consoles[0]), ['Mario'])
        assert.strictEqual(await fileExists(getDefaultCachePath(configPath)), true)

        // Scenario B: concurrent [scan, scan({ expungeCache: true }), scan] after ROM directory changes
        await writeFile(join(nesDir, 'Zelda.nes'), '')

        const randomizerB = new GameRandomizer()
        const [, expungeResult, trailingResult] = await Promise.all([
            randomizerB.scanForGames(configPath),
            randomizerB.scanForGames(configPath, { expungeCache: true }),
            randomizerB.scanForGames(configPath)
        ])

        assert.strictEqual(expungeResult.length, 1)
        assert.strictEqual(trailingResult.length, 1)
        assert.strictEqual(randomizerB.consoles.length, 1)
        assert.deepStrictEqual(sortedGameNames(randomizerB.consoles[0]), ['Mario', 'Zelda'])

        // Verify the rebuilt cache persisted the updated ROM list
        const verifier = new GameRandomizer()
        await verifier.scanForGames(configPath)
        assert.deepStrictEqual(sortedGameNames(verifier.consoles[0]), ['Mario', 'Zelda'])
    })

    it('expungeCache() without arguments targets the last scan cachePath override before instance cachePath', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Kirby.nes'), '')

        const configPath = await writeConfig([
            { name: 'NES', romRoots: [toGlob(nesDir, '**/*.nes')], commandLineOptions: '', tags: ['nes'] }
        ])

        // Instance default cachePath: null, overridden with a file path during scanForGames()
        const customCache = join(tempDir, 'override.cache.json')
        const nullDefaultRandomizer = new GameRandomizer(undefined, { cachePath: null })
        await nullDefaultRandomizer.scanForGames(configPath, { cachePath: customCache })
        assert.strictEqual(await fileExists(customCache), true)

        await nullDefaultRandomizer.expungeCache()
        assert.strictEqual(await fileExists(customCache), false)

        // Instance default fileA, overridden with fileB during scanForGames()
        const fileA = join(tempDir, 'cache-a.json')
        const fileB = join(tempDir, 'cache-b.json')
        const fileDefaultRandomizer = new GameRandomizer(undefined, { cachePath: fileA })

        await fileDefaultRandomizer.scanForGames(configPath)
        assert.strictEqual(await fileExists(fileA), true)

        await fileDefaultRandomizer.scanForGames(configPath, { cachePath: fileB })
        assert.strictEqual(await fileExists(fileB), true)

        await fileDefaultRandomizer.expungeCache()
        assert.strictEqual(await fileExists(fileB), false)
        assert.strictEqual(await fileExists(fileA), true)

        // Next scan without override uses fileA again, so expungeCache() removes fileA
        await fileDefaultRandomizer.scanForGames(configPath)
        await fileDefaultRandomizer.expungeCache()
        assert.strictEqual(await fileExists(fileA), false)
    })

    it('caches direct Console#scanForGames() calls in memory and invalidates on expunge or setting changes', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        await writeFile(join(nesDir, 'Contra.nes'), '')

        const system = new Console('NES', [toGlob(nesDir, '**/*.nes')], '', ['nes'])
        await system.scanForGames()
        assert.deepStrictEqual(sortedGameNames(system), ['Contra'])

        await writeFile(join(nesDir, 'Ninja Gaiden.nes'), '')

        // Cached in memory without creating disk files
        await system.scanForGames()
        assert.deepStrictEqual(sortedGameNames(system), ['Contra'])

        // Mutating excludeNames invalidates the cache key and rescans
        system.excludeNames.push(/Contra/i)
        await system.scanForGames()
        assert.deepStrictEqual(sortedGameNames(system), ['Ninja Gaiden'])

        // Clearing filters + expungeCache rescans everything
        system.excludeNames = []
        system.expungeCache()
        assert.deepStrictEqual(system.games, [])
        await system.scanForGames()
        assert.deepStrictEqual(sortedGameNames(system), ['Contra', 'Ninja Gaiden'])
    })
})
