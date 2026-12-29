import { createHash } from 'crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'path'

export const CACHE_VERSION = 2

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * Sanitize a game-hash mapping so only valid string hashes for known game paths are retained
 * and prototype-polluting keys are never copied.
 * @param {Map<string, string> | Record<string, unknown> | null | undefined} gameHashes
 * @param {Set<string> | string[]} allowedGames
 * @returns {Record<string, string>}
 */
export const sanitizeGameHashes = (gameHashes, allowedGames) => {
    const sanitized = Object.create(null)
    if (!gameHashes || typeof gameHashes !== 'object' || Array.isArray(gameHashes)) {
        return sanitized
    }

    const allowed = allowedGames instanceof Set
        ? allowedGames
        : new Set(Array.isArray(allowedGames) ? allowedGames : [])
    const entries = gameHashes instanceof Map
        ? gameHashes.entries()
        : Object.entries(gameHashes)

    for (const [filePath, hash] of entries) {
        if (typeof filePath !== 'string' || FORBIDDEN_KEYS.has(filePath)) {
            continue
        }
        if (!allowed.has(filePath)) {
            continue
        }
        if (typeof hash !== 'string' || hash.length === 0) {
            continue
        }
        sanitized[filePath] = hash
    }

    return sanitized
}

/**
 * Derive the default disk cache path alongside a configuration file.
 * @param {string} [configFilePath]
 * @returns {string}
 */
export const getDefaultCachePath = (configFilePath = 'game-config.json') => {
    const resolvedConfigPath = resolve(configFilePath)
    const extension = extname(resolvedConfigPath)
    const baseName = basename(resolvedConfigPath, extension)
    return join(dirname(resolvedConfigPath), `${baseName}.cache.json`)
}

/**
 * Compute a deterministic cache key for a console's scan inputs.
 * @param {{ romRoots?: string[], excludeNames?: RegExp[] }} gameConsole
 * @returns {string}
 */
export const getConsoleCacheKey = (gameConsole) => {
    const romRoots = Array.isArray(gameConsole.romRoots) ? gameConsole.romRoots : []
    const excludeNames = Array.isArray(gameConsole.excludeNames)
        ? gameConsole.excludeNames.map(pattern => pattern.toString())
        : []
    const hasRelativeRoot = romRoots.some(root => !isAbsolute(root))

    const payload = JSON.stringify({
        version: CACHE_VERSION,
        cwd: hasRelativeRoot ? process.cwd() : '',
        romRoots,
        excludeNames
    })

    return createHash('sha256').update(payload).digest('hex')
}

/**
 * Read and validate a persisted index cache file.
 * Returns null if the cache does not exist, is unreadable, or is invalid.
 * @param {string} cachePath
 * @returns {Promise<{ version: number, consoles: Record<string, { games: string[], gameHashes: Record<string, string> }> } | null>}
 */
export const readIndexCache = async (cachePath) => {
    try {
        const raw = await readFile(cachePath, 'utf8')
        const parsed = JSON.parse(raw)

        if (!parsed || typeof parsed !== 'object' || parsed.version !== CACHE_VERSION) {
            return null
        }

        if (!parsed.consoles || typeof parsed.consoles !== 'object' || Array.isArray(parsed.consoles)) {
            return null
        }

        const consoles = Object.create(null)
        for (const [key, entry] of Object.entries(parsed.consoles)) {
            if (FORBIDDEN_KEYS.has(key)) {
                continue
            }

            const hasValidGames =
                entry &&
                typeof entry === 'object' &&
                !Array.isArray(entry) &&
                Array.isArray(entry.games) &&
                entry.games.every(item => typeof item === 'string')

            const hasValidHashes =
                hasValidGames &&
                entry.gameHashes &&
                typeof entry.gameHashes === 'object' &&
                !Array.isArray(entry.gameHashes)

            if (hasValidHashes) {
                const games = [...entry.games]
                const allowedGames = new Set(games)
                consoles[key] = {
                    ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
                    ...(Array.isArray(entry.romRoots) ? { romRoots: [...entry.romRoots] } : {}),
                    ...(Array.isArray(entry.excludeNames) ? { excludeNames: [...entry.excludeNames] } : {}),
                    games,
                    gameHashes: sanitizeGameHashes(entry.gameHashes, allowedGames)
                }
            }
        }

        return {
            version: CACHE_VERSION,
            consoles
        }
    } catch (error) {
        if (error && error.code !== 'ENOENT') {
            console.debug(`Unable to read index cache at ${cachePath}: ${error.message}`)
        }
        return null
    }
}

/**
 * Persist scanned game index entries to disk using an atomic write when possible.
 * Returns false instead of throwing if the cache file cannot be written.
 * @param {string} cachePath
 * @param {Record<string, { name: string, romRoots: string[], excludeNames: string[], games: string[], gameHashes: Record<string, string> }>} consoles
 * @returns {Promise<boolean>}
 */
export const writeIndexCache = async (cachePath, consoles) => {
    const tempPath = `${cachePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`
    const payload = JSON.stringify({
        version: CACHE_VERSION,
        updatedAt: new Date().toISOString(),
        consoles
    }, null, 4)

    try {
        await mkdir(dirname(cachePath), { recursive: true })
        await writeFile(tempPath, payload, 'utf8')
        try {
            await rename(tempPath, cachePath)
        } catch (renameError) {
            await unlink(tempPath).catch(() => {})
            if (renameError && (renameError.code === 'EPERM' || renameError.code === 'EBUSY')) {
                await writeFile(cachePath, payload, 'utf8')
            } else {
                throw renameError
            }
        }
        return true
    } catch (error) {
        await unlink(tempPath).catch(() => {})
        console.debug(`Unable to write index cache at ${cachePath}: ${error.message}`)
        return false
    }
}

/**
 * Remove a persisted index cache file if it exists.
 * @param {string} cachePath
 * @returns {Promise<boolean>}
 */
export const deleteIndexCache = async (cachePath) => {
    try {
        await unlink(cachePath)
        return true
    } catch (error) {
        if (error && error.code !== 'ENOENT') {
            console.debug(`Unable to remove index cache at ${cachePath}: ${error.message}`)
        }
        return false
    }
}

export default {
    CACHE_VERSION,
    sanitizeGameHashes,
    getDefaultCachePath,
    getConsoleCacheKey,
    readIndexCache,
    writeIndexCache,
    deleteIndexCache
}
