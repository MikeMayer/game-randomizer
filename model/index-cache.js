import { createHash } from 'crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'path'

export const CACHE_VERSION = 1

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
 * @param {{ romRoots?: string[], excludeNames?: RegExp[], excludeHashes?: string[] }} gameConsole
 * @returns {string}
 */
export const getConsoleCacheKey = (gameConsole) => {
    const romRoots = Array.isArray(gameConsole.romRoots) ? gameConsole.romRoots : []
    const excludeNames = Array.isArray(gameConsole.excludeNames)
        ? gameConsole.excludeNames.map(pattern => pattern.toString())
        : []
    const excludeHashes = Array.isArray(gameConsole.excludeHashes)
        ? gameConsole.excludeHashes.map(hash => String(hash).trim().toLowerCase())
        : []
    const hasRelativeRoot = romRoots.some(root => !isAbsolute(root))

    const payload = JSON.stringify({
        version: CACHE_VERSION,
        cwd: hasRelativeRoot ? process.cwd() : '',
        romRoots,
        excludeNames,
        ...(excludeHashes.length > 0 ? { excludeHashes } : {})
    })

    return createHash('sha256').update(payload).digest('hex')
}

/**
 * Read and validate a persisted index cache file.
 * Returns null if the cache does not exist, is unreadable, or is invalid.
 * @param {string} cachePath
 * @returns {Promise<{ version: number, consoles: Record<string, { games: string[] }> } | null>}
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
            if (
                entry &&
                typeof entry === 'object' &&
                Array.isArray(entry.games) &&
                entry.games.every(item => typeof item === 'string')
            ) {
                consoles[key] = {
                    ...entry,
                    games: [...entry.games]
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
 * @param {Record<string, { name: string, romRoots: string[], excludeNames: string[], excludeHashes?: string[], games: string[] }>} consoles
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
    getDefaultCachePath,
    getConsoleCacheKey,
    readIndexCache,
    writeIndexCache,
    deleteIndexCache
}
