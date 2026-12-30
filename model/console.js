import { getHashes } from 'crypto'
import { glob } from 'glob'
import { checksum } from '../utility.js'
import { Game } from './game.js'
import { getConsoleCacheKey } from './index-cache.js'

const HEX_HASH_PATTERN = /^[0-9a-f]+$/
const SUPPORTED_CRYPTO_HASHES = new Set(getHashes().map(name => name.toLowerCase()))
const LENGTH_TO_ALGORITHM = new Map([
    [8, 'crc32'],
    [32, 'md5'],
    [40, 'sha1'],
    [64, 'sha256'],
    [128, 'sha512']
])
const HASH_CONCURRENCY = 8

/**
 * Parse a deny-list hash entry into its normalized algorithm and lowercase hex digest.
 * Supports optional `<algorithm>:` prefixes (e.g. `crc32:...`, `sha1:...`) or bare hex strings
 * whose algorithm is inferred from digest length.
 * @param {string} entry
 * @returns {{ algorithm: string, digest: string } | null}
 */
const parseExcludeHash = (entry) => {
    if (typeof entry !== 'string') return null

    const trimmed = entry.trim().toLowerCase()
    if (!trimmed) return null

    const colonIndex = trimmed.indexOf(':')
    if (colonIndex !== -1) {
        const algorithm = trimmed.slice(0, colonIndex).trim()
        const digest = trimmed.slice(colonIndex + 1).trim()
        if (!HEX_HASH_PATTERN.test(digest)) return null
        if (algorithm !== 'crc32' && !SUPPORTED_CRYPTO_HASHES.has(algorithm)) return null
        return { algorithm, digest }
    }

    if (!HEX_HASH_PATTERN.test(trimmed)) return null
    const algorithm = LENGTH_TO_ALGORITHM.get(trimmed.length)
    return algorithm ? { algorithm, digest: trimmed } : null
}

/**
 * Group deny-list entries by hash algorithm for efficient lookup.
 * @param {string[]} excludeHashes
 * @returns {Map<string, Set<string>>}
 */
const buildHashDenyMap = (excludeHashes) => {
    const denyMap = new Map()
    for (const entry of excludeHashes) {
        const parsed = parseExcludeHash(entry)
        if (!parsed) continue
        if (!denyMap.has(parsed.algorithm)) {
            denyMap.set(parsed.algorithm, new Set())
        }
        denyMap.get(parsed.algorithm).add(parsed.digest)
    }
    return denyMap
}

/**
 * Filter file paths using a bounded concurrency pool to avoid opening too many file handles.
 * @param {string[]} filePaths
 * @param {Map<string, Set<string>>} hashDenyMap
 * @param {Map<string, Promise<string>>} hashCache
 * @returns {Promise<string[]>}
 */
const filterByExcludedHashes = async (filePaths, hashDenyMap, hashCache) => {
    if (hashDenyMap.size === 0 || filePaths.length === 0) {
        return filePaths
    }

    const keepFlags = new Array(filePaths.length).fill(true)
    let nextIndex = 0

    const worker = async () => {
        while (nextIndex < filePaths.length) {
            const currentIndex = nextIndex++
            const filePath = filePaths[currentIndex]

            for (const [algorithm, blockedDigests] of hashDenyMap.entries()) {
                const cacheKey = `${algorithm}:${filePath}`
                let digestPromise = hashCache.get(cacheKey)
                if (!digestPromise) {
                    digestPromise = checksum(filePath, algorithm)
                    hashCache.set(cacheKey, digestPromise)
                }

                const digest = await digestPromise
                if (blockedDigests.has(digest.toLowerCase())) {
                    keepFlags[currentIndex] = false
                    break
                }
            }
        }
    }

    const workerCount = Math.min(HASH_CONCURRENCY, filePaths.length)
    await Promise.all(Array.from({ length: workerCount }, () => worker()))

    return filePaths.filter((_, index) => keepFlags[index])
}

export class Console {
    /**
     * @param {String} name
     * @param {String[]} romRoots
     * @param {String} commandLineOptions
     * @param {String[]} tags
     * @param {string[]} [excludeNames] Case-insensitive patterns for game names
     * @param {string[]} [excludeHashes] File hashes (e.g. CRC32, MD5, SHA-1, SHA-256) to exclude
     */
    constructor(name, romRoots, commandLineOptions, tags, excludeNames = [], excludeHashes = []) {
        this.name = name
        this.romRoots = romRoots
        this.commandLineOptions = commandLineOptions
        this.tags = tags
        this.excludeNames = excludeNames.map(pattern => new RegExp(pattern, 'i'))
        this.excludeHashes = Array.isArray(excludeHashes) ? [...excludeHashes] : []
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
        const hashDenyMap = buildHashDenyMap(this.excludeHashes)
        const hashCache = new Map()
        const scanPromise = (async () => {
            const foundPaths = new Set()
            const promises = [Promise.resolve([])]

            for (const root of this.romRoots) {
                promises.push(
                    glob(root, {
                        absolute: true,
                        nodir: true
                    }).then(async files => {
                        const nameIncluded = files.filter(path => {
                            const { name } = new Game(path)
                            return !this.excludeNames.some(pattern => pattern.test(name))
                        })
                        const included = await filterByExcludedHashes(nameIncluded, hashDenyMap, hashCache)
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
