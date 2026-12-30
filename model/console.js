import { glob } from 'glob'
import { Game } from './game.js'
import { getConsoleCacheKey } from './index-cache.js'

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
        this.gamePaths = new Set()
        this._cacheKey = null
        this._pendingScan = null
        this._pendingScanKey = null
        this._scanGeneration = 0
    }

    get games() { return Array.from(this.gamePaths).map(path => new Game(path)) }

    /**
     * Clear the cached game index for this console so the next scan reads the filesystem again.
     */
    expungeCache() {
        this._scanGeneration += 1
        this._cacheKey = null
        this._pendingScan = null
        this._pendingScanKey = null
        this.gamePaths.clear()
    }

    /**
     * Populate this console's game index from cached file paths.
     * @param {string[]} gamePaths
     * @param {string} [cacheKey]
     */
    loadCachedGames(gamePaths, cacheKey = getConsoleCacheKey(this)) {
        this._scanGeneration += 1
        this._pendingScan = null
        this._pendingScanKey = null
        this.gamePaths.clear()
        for (const filePath of gamePaths) {
            this.gamePaths.add(filePath)
        }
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
            const promises = [Promise.resolve([])]

            for (const root of this.romRoots) {
                promises.push(
                    glob(root, {
                        absolute: true,
                        nodir: true
                    }).then(files => {
                        const included = files.filter(path => {
                            const { name } = new Game(path)
                            return !this.excludeNames.some(pattern => pattern.test(name))
                        })
                        included.forEach(path => foundPaths.add(path))
                        console.debug(`${included.length} ${this.name} games found`)
                        return included
                    })
                )
            }

            const results = await Promise.allSettled(promises)
            if (this._scanGeneration === generation) {
                this.gamePaths = foundPaths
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
