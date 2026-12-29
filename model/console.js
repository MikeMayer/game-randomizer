import { glob } from 'glob'
import { Game } from './game.js'
import { getConsoleCacheKey, sanitizeGameHashes } from './index-cache.js'
import { checksum } from '../utility.js'

const HASH_CONCURRENCY = 8

/**
 * Create a bounded-concurrency runner so large ROM collections do not exhaust file descriptors.
 * @param {number} limit Maximum number of concurrent tasks
 */
function createLimiter(limit) {
    let active = 0
    /** @type {Array<() => void>} */
    const queue = []

    const next = () => {
        active--
        if (queue.length > 0) {
            const run = queue.shift()
            if (run) run()
        }
    }

    /**
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    return task => new Promise((resolve, reject) => {
        const execute = () => {
            active++
            Promise.resolve().then(task).then(
                result => {
                    next()
                    resolve(result)
                },
                error => {
                    next()
                    reject(error)
                }
            )
        }

        if (active < limit) {
            execute()
        } else {
            queue.push(execute)
        }
    })
}

export class Console {
    /**
     * @param {String} name
     * @param {String[]} romRoots
     * @param {String} commandLineOptions
     * @param {String[]} tags
     * @param {string[]} [excludeNames] Case-insensitive patterns for game names
     */
    constructor(name, romRoots, commandLineOptions, tags, excludeNames = []) {
        this.name = name
        this.romRoots = romRoots
        this.commandLineOptions = commandLineOptions
        this.tags = tags
        this.excludeNames = excludeNames.map(pattern => new RegExp(pattern, 'i'))
        /** @type {Set<string>} */
        this.gamePaths = new Set()
        /** @type {Map<string, string>} */
        this.gameHashes = new Map()
        this._cacheKey = null
        this._pendingScan = null
        this._pendingScanKey = null
        this._scanGeneration = 0
    }

    get games() { return Array.from(this.gamePaths).map(path => new Game(path, this.gameHashes.get(path))) }

    /**
     * Compute the content hash for a single ROM file.
     * @param {string} path Absolute path to rom
     * @returns {Promise<string>}
     */
    async hashFile(path) {
        return checksum(path)
    }

    /**
     * Clear the cached game index for this console so the next scan reads the filesystem again.
     */
    expungeCache() {
        this._scanGeneration += 1
        this._cacheKey = null
        this._pendingScan = null
        this._pendingScanKey = null
        this.gamePaths.clear()
        this.gameHashes.clear()
    }

    /**
     * Populate this console's game index from cached file paths and optional content hashes.
     * @param {string[]} gamePaths
     * @param {string} [cacheKey]
     * @param {Map<string, string> | Record<string, string>} [gameHashes]
     */
    loadCachedGames(gamePaths, cacheKey = getConsoleCacheKey(this), gameHashes) {
        this._scanGeneration += 1
        this._pendingScan = null
        this._pendingScanKey = null
        const nextPaths = new Set(gamePaths)
        const nextHashes = new Map()
        const sanitizedHashes = sanitizeGameHashes(gameHashes, nextPaths)
        for (const [filePath, hash] of Object.entries(sanitizedHashes)) {
            nextHashes.set(filePath, hash)
        }
        this.gamePaths = nextPaths
        this.gameHashes = nextHashes
        this._cacheKey = cacheKey
    }

    /**
     * Scan ROM directories for games, reusing the cached index unless scan inputs changed or expungeCache is set.
     * @param {{ expungeCache?: boolean }} [options]
     */
    async scanForGames(options = {}) {
        const { expungeCache = false } = options
        const cacheKey = getConsoleCacheKey(this)

        if (expungeCache) {
            this.expungeCache()
        } else if (this._cacheKey === cacheKey) {
            return Promise.allSettled([Promise.resolve(Array.from(this.gamePaths))])
        } else if (this._pendingScan && this._pendingScanKey === cacheKey) {
            return this._pendingScan
        }

        const generation = ++this._scanGeneration
        const scanPromise = (async () => {
            const foundPaths = new Set()
            const foundHashes = new Map()
            const limit = createLimiter(HASH_CONCURRENCY)
            /** @type {Map<string, Promise<void>>} */
            const hashTasks = new Map()

            /**
             * @param {string} path
             */
            const scheduleHash = path => {
                let task = hashTasks.get(path)
                if (!task) {
                    task = limit(async () => {
                        if (this._scanGeneration !== generation) {
                            return undefined
                        }
                        return this.hashFile(path)
                    })
                        .then(hash => {
                            if (typeof hash === 'string' && hash.length > 0) {
                                foundHashes.set(path, hash)
                            }
                        })
                        .catch(error => {
                            const message = error && error.message ? error.message : error
                            console.error(`Failed to hash ${path}: ${message}`)
                        })
                    hashTasks.set(path, task)
                }
                return task
            }

            const promises = [Promise.resolve([])]

            for (const root of this.romRoots) {
                promises.push(
                    glob(root, {
                        absolute: true,
                        nodir: true
                    }).then(async files => {
                        const included = files.filter(path => {
                            const { name } = new Game(path)
                            return !this.excludeNames.some(pattern => pattern.test(name))
                        })
                        included.forEach(path => foundPaths.add(path))
                        await Promise.all(included.map(path => scheduleHash(path)))
                        console.debug(`${included.length} ${this.name} games found`)
                        return included
                    })
                )
            }

            const results = await Promise.allSettled(promises)
            if (this._scanGeneration === generation) {
                this.gamePaths = foundPaths
                this.gameHashes = foundHashes
                const hasFailure = results.some(result => result.status === 'rejected')
                this._cacheKey = hasFailure ? null : cacheKey
            }

            return results
        })()

        this._pendingScan = scanPromise
        this._pendingScanKey = cacheKey

        try {
            return await scanPromise
        } finally {
            if (this._pendingScan === scanPromise) {
                this._pendingScan = null
                this._pendingScanKey = null
            }
        }
    }
}

export default {
    Console
}
