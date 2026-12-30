import { readFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import { Configuration } from './model/configuration.js'
import {
    deleteIndexCache,
    getConsoleCacheKey,
    getDefaultCachePath,
    readIndexCache,
    writeIndexCache
} from './model/index-cache.js'
import { random, intersection } from './utility.js'

export class RandomGameResult {
    /**
     * @param {import("./model/console.js").Console} console
     * @param {import("./model/emulator.js").Emulator} emulator
     * @param {import("./model/game.js").Game} game
     */
    constructor(console, emulator, game) {
        this.console = console
        this.emulator = emulator
        this.game = game
    }
}

export class GameRandomizerOptions {
    /**
     * @param {string | string[]} [consoleTag] Console tags as an array or a list such as "{snes,nes}".
     */
    constructor(consoleTag) {
        this.consoleTag = consoleTag
    }
}

/**
 * @param {string | string[] | { consoleTag?: string | string[], consoleTags?: string | string[] }} [options]
 * @returns {Set<string>}
 */
function parseConsoleTags(options) {
    const values = typeof options === 'string' || Array.isArray(options)
        ? [options]
        : [options?.consoleTag, options?.consoleTags]
    const tags = new Set()

    for (const value of values.flat()) {
        if (typeof value !== 'string') continue
        const input = value.trim().toLowerCase()
        const list = input.startsWith('{') && input.endsWith('}') ? input.slice(1, -1) : input
        for (const tag of list.split(',')) {
            const trimmed = tag.trim()
            if (trimmed) tags.add(trimmed)
        }
    }

    return tags
}

export class GameRandomizer {
    /**
     * @param {Configuration} [config]
     * @param {{ cachePath?: string | null }} [options]
     */
    constructor(config = new Configuration([], []), options = {}) {
        this.config = config
        this.cachePath = options.cachePath
        this._lastCachePath = undefined
        this._memoryCache = new Map()
        this._unwritableCachePaths = new Set()
        this._pendingScans = new Map()
        this._scanGeneration = 0
    }

    get consoles() { return this.config.consoles }
    set consoles(value) { this.config.consoles = value }
    get emulators() { return this.config.emulators }
    set emulators(value) { this.config.emulators = value }

    /**
     * Resolve the disk cache file path for a scan, or null if disk caching is disabled.
     * @param {string} configFilePath
     * @param {{ cachePath?: string | null }} [options]
     * @returns {string | null}
     */
    _resolveCachePath(configFilePath, options = {}) {
        if (options.cachePath !== undefined) {
            return options.cachePath ? resolve(options.cachePath) : null
        }

        if (this.cachePath !== undefined) {
            return this.cachePath ? resolve(this.cachePath) : null
        }

        if (this.config && this.config.cachePath !== undefined) {
            if (!this.config.cachePath) return null
            return resolve(dirname(resolve(configFilePath)), this.config.cachePath)
        }

        return getDefaultCachePath(configFilePath)
    }

    /**
     * Scan ROM directories based on the configuration file.
     * Results are automatically cached to disk and reused until expunged or scan settings change.
     * @param {string} [configFilePath]
     * @param {{ expungeCache?: boolean, cachePath?: string | null }} [options]
     */
    async scanForGames(configFilePath = 'game-config.json', options = {}) {
        const { expungeCache = false } = options
        const resolvedConfigPath = resolve(configFilePath)
        const normalizeRequestedCacheKey = (value) => (value ? resolve(value) : 'null')
        const requestedCacheKey = options.cachePath !== undefined
            ? normalizeRequestedCacheKey(options.cachePath)
            : (this.cachePath !== undefined ? normalizeRequestedCacheKey(this.cachePath) : '__default__')
        const inFlightKey = `${resolvedConfigPath}::${requestedCacheKey}`

        if (!expungeCache && this._pendingScans.has(inFlightKey)) {
            return this._pendingScans.get(inFlightKey)
        }

        const generation = ++this._scanGeneration
        this._pendingScans.clear()

        const runScan = async () => {
            const configFile = (await readFile(configFilePath)).toString('utf8')
            const loadedConfig = Configuration.fromString(configFile)
            if (this._scanGeneration !== generation) {
                return []
            }
            this.config = loadedConfig

            const resolvedCachePath = this._resolveCachePath(configFilePath, options)
            this._lastCachePath = resolvedCachePath

            if (expungeCache) {
                this._memoryCache.clear()
                if (resolvedCachePath) {
                    this._unwritableCachePaths.delete(resolvedCachePath)
                    await deleteIndexCache(resolvedCachePath)
                }
            }

            if (this._scanGeneration !== generation) {
                return []
            }

            const diskCache = (!expungeCache && resolvedCachePath)
                ? await readIndexCache(resolvedCachePath)
                : null

            if (this._scanGeneration !== generation) {
                return []
            }

            const useMemoryFallback = !resolvedCachePath || this._unwritableCachePaths.has(resolvedCachePath)

            const scanPromises = []
            const nextCacheEntries = {}
            let cacheDirty = false

            for (const gameConsole of loadedConfig.consoles) {
                const consoleKey = getConsoleCacheKey(gameConsole)
                let cachedGames
                if (!expungeCache) {
                    if (diskCache && diskCache.consoles[consoleKey]) {
                        cachedGames = diskCache.consoles[consoleKey].games
                    } else if (useMemoryFallback && this._memoryCache.has(consoleKey)) {
                        cachedGames = this._memoryCache.get(consoleKey)
                    }
                }

                if (cachedGames) {
                    gameConsole.loadCachedGames(cachedGames, consoleKey)
                    nextCacheEntries[consoleKey] = {
                        name: gameConsole.name,
                        romRoots: [...gameConsole.romRoots],
                        excludeNames: gameConsole.excludeNames.map(pattern => pattern.toString()),
                        games: [...cachedGames]
                    }
                    scanPromises.push(Promise.resolve([
                        { status: 'fulfilled', value: [...cachedGames] }
                    ]))
                } else {
                    scanPromises.push(
                        gameConsole.scanForGames({ expungeCache }).then(results => {
                            const hasFailure = results.some(result => result.status === 'rejected')
                            if (!hasFailure) {
                                const games = Array.from(gameConsole.gamePaths)
                                nextCacheEntries[consoleKey] = {
                                    name: gameConsole.name,
                                    romRoots: [...gameConsole.romRoots],
                                    excludeNames: gameConsole.excludeNames.map(pattern => pattern.toString()),
                                    games
                                }
                                if (useMemoryFallback && this._scanGeneration === generation) {
                                    this._memoryCache.set(consoleKey, games)
                                }
                                cacheDirty = true
                            }
                            return results
                        })
                    )
                }
            }

            const results = await Promise.allSettled(scanPromises)

            if (resolvedCachePath && this._scanGeneration === generation) {
                const diskKeyCount = diskCache ? Object.keys(diskCache.consoles).length : 0
                const nextKeyCount = Object.keys(nextCacheEntries).length
                const shouldPersist = cacheDirty
                    || (!diskCache && !useMemoryFallback)
                    || (Boolean(diskCache) && diskKeyCount !== nextKeyCount)
                if (shouldPersist) {
                    const persisted = await writeIndexCache(resolvedCachePath, nextCacheEntries)
                    if (persisted) {
                        this._unwritableCachePaths.delete(resolvedCachePath)
                    } else {
                        this._unwritableCachePaths.add(resolvedCachePath)
                        for (const [key, entry] of Object.entries(nextCacheEntries)) {
                            this._memoryCache.set(key, [...entry.games])
                        }
                    }
                }
            }

            return results
        }

        const promise = runScan()
        this._pendingScans.set(inFlightKey, promise)

        try {
            return await promise
        } finally {
            if (this._pendingScans.get(inFlightKey) === promise) {
                this._pendingScans.delete(inFlightKey)
            }
        }
    }

    /**
     * Expunge the cached game index from memory and disk so the next scan rebuilds it from scratch.
     * @param {string} [cachePath] Optional path to the cache file to delete.
     */
    async expungeCache(cachePath) {
        this._scanGeneration += 1
        this._pendingScans.clear()
        this._memoryCache.clear()
        this._unwritableCachePaths.clear()

        for (const gameConsole of this.consoles) {
            gameConsole.expungeCache()
        }

        let targetPath
        if (cachePath !== undefined) {
            targetPath = cachePath ? resolve(cachePath) : null
        } else if (this._lastCachePath !== undefined) {
            targetPath = this._lastCachePath
        } else if (this.cachePath !== undefined) {
            targetPath = this.cachePath ? resolve(this.cachePath) : null
        } else if (this.config && this.config.cachePath !== undefined) {
            targetPath = this.config.cachePath ? resolve(this.config.cachePath) : null
        } else {
            targetPath = getDefaultCachePath('game-config.json')
        }

        if (targetPath) {
            await deleteIndexCache(targetPath)
        }
    }

    /**
     * Search the scanned games by name across all consoles.
     * @param {string} query Whitespace-separated terms, matched without regard to case.
     * @returns {import('./model/game.js').Game[]} Games matching every term.
     */
    searchGames(query) {
        const terms = query.toLowerCase().match(/\S+/g)
        if (!terms) return []

        return this.consoles.flatMap(system => system.games.filter(game => {
            const name = game.name.toLowerCase()
            return terms.every(term => name.includes(term))
        }))
    }

    /**
     * Pick from consoles with games that match any requested tag. Empty filters allow all consoles.
     * @param {string | string[] | { consoleTag?: string | string[], consoleTags?: string | string[] }} [options]
     * @returns {Promise<RandomGameResult | undefined>}
     */
    async pickRandomGame(options) {
        const tags = parseConsoleTags(options)

        const consoles = this.consoles.filter(system => system.gamePaths.size > 0 && (
            !tags.size || system.tags.some(tag => tags.has(tag.trim().toLowerCase()))
        ))
        const gameConsole = random(consoles)
        if (!gameConsole) return
        const game = random(gameConsole.games)
        const emulators = this.emulators.filter(emulator => intersection(emulator.consoleTags, gameConsole.tags).size > 0)

        if (!emulators.length || !game) {
            return
        }

        console.log(`Picked ${game.name} for ${gameConsole.name}`)

        return new RandomGameResult(
            gameConsole,
            emulators[0],
            game
        )
    }
}

if (process.env.RUN_GAME_RANDOMIZER_AT_LAUNCH) {
    const randomizer = new GameRandomizer()

    randomizer.scanForGames().then(() => {
        randomizer.pickRandomGame(new GameRandomizerOptions()).then(randomPick => {
            if (!randomPick) {
                return
            }

            randomPick.emulator.run(randomPick.console, randomPick.game, '')
        })
    })
}

export default {
    RandomGameResult,
    GameRandomizer,
    GameRandomizerOptions
}
