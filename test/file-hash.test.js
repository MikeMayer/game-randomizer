import assert from 'assert'
import { createHash } from 'crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { GameRandomizer } from '../index.js'
import { Console } from '../model/console.js'
import { Game } from '../model/game.js'
import {
    CACHE_VERSION,
    getConsoleCacheKey,
    getDefaultCachePath,
    readIndexCache
} from '../model/index-cache.js'
import utility, { checksum } from '../utility.js'

const sha1Of = data => createHash('sha1').update(data).digest('hex')
const toGlob = filePath => filePath.replace(/\\/g, '/')

describe('File hashing during indexing', () => {
    let tempDir

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), 'game-randomizer-hash-'))
    })

    afterEach(async () => {
        if (tempDir) {
            await rm(tempDir, { recursive: true, force: true })
        }
    })

    describe('utility#checksum()', () => {
        it('computes repeatable SHA-1 hashes matching known digests', async () => {
            const filePath = join(tempDir, 'sample.rom')
            const content = 'Super Mario Bros. (World)'
            await writeFile(filePath, content, 'utf8')

            const first = await checksum(filePath)
            const second = await utility.checksum(filePath)

            assert.strictEqual(first, sha1Of(content))
            assert.strictEqual(first, second)
        })

        it('hashes empty files accurately', async () => {
            const emptyPath = join(tempDir, 'empty.rom')
            await writeFile(emptyPath, Buffer.alloc(0))

            const digest = await checksum(emptyPath)
            assert.strictEqual(digest, 'da39a3ee5e6b4b0d3255bfef95601890afd80709')
        })

        it('streams large multi-chunk files accurately', async () => {
            const largePath = join(tempDir, 'large.rom')
            const payload = Buffer.alloc(512 * 1024)
            for (let i = 0; i < payload.length; i++) {
                payload[i] = (i * 31 + 7) & 0xff
            }
            await writeFile(largePath, payload)

            const digest = await checksum(largePath)
            assert.strictEqual(digest, sha1Of(payload))
        })

        it('supports alternative hash algorithms', async () => {
            const filePath = join(tempDir, 'algo.rom')
            await writeFile(filePath, 'test-rom-data', 'utf8')

            const digest = await checksum(filePath, 'sha256')
            const expected = createHash('sha256').update('test-rom-data').digest('hex')
            assert.strictEqual(digest, expected)
        })

        it('rejects for missing files, directories, and unknown algorithms', async () => {
            const missingPath = join(tempDir, 'does-not-exist.rom')
            await assert.rejects(() => checksum(missingPath), { code: 'ENOENT' })
            await assert.rejects(() => checksum(tempDir), { code: 'EISDIR' })

            const validPath = join(tempDir, 'valid.rom')
            await writeFile(validPath, 'ok', 'utf8')
            await assert.rejects(() => checksum(validPath, 'not-a-real-algorithm'))
        })
    })

    describe('Game model backwards compatibility', () => {
        it('keeps new Game(fileName) working with undefined hash', () => {
            const game = new Game('/roms/Chrono Trigger (USA).sfc')
            assert.strictEqual(game.fileName, '/roms/Chrono Trigger (USA).sfc')
            assert.strictEqual(game.name, 'Chrono Trigger (USA)')
            assert.strictEqual(game.toString(), 'Chrono Trigger (USA)')
            assert.strictEqual(game.hash, undefined)
        })

        it('stores an optional hash passed to the constructor', () => {
            const digest = sha1Of('chrono')
            const game = new Game('/roms/Chrono Trigger (USA).sfc', digest)
            assert.strictEqual(game.hash, digest)
        })
    })

    describe('Console#scanForGames() hashing', () => {
        it('computes accurate, repeatable hashes for scanned ROMs', async () => {
            const romA = join(tempDir, 'Super Mario World (USA) [!].sfc')
            const romB = join(tempDir, 'Empty Cartridge.sfc')
            const contentA = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x42])
            await writeFile(romA, contentA)
            await writeFile(romB, Buffer.alloc(0))

            const system = new Console('SNES', [toGlob(join(tempDir, '*.sfc'))], '', ['snes'])
            await system.scanForGames()

            const byName = new Map(system.games.map(game => [game.name, game]))
            assert.strictEqual(byName.size, 2)
            assert.strictEqual(byName.get('Super Mario World (USA) [!]').hash, sha1Of(contentA))
            assert.strictEqual(byName.get('Empty Cartridge').hash, 'da39a3ee5e6b4b0d3255bfef95601890afd80709')

            const firstScanHashes = new Map(system.games.map(game => [game.fileName, game.hash]))
            await system.scanForGames()
            const cachedScanHashes = new Map(system.games.map(game => [game.fileName, game.hash]))
            assert.deepStrictEqual(cachedScanHashes, firstScanHashes)

            await system.scanForGames({ expungeCache: true })
            const freshScanHashes = new Map(system.games.map(game => [game.fileName, game.hash]))
            assert.deepStrictEqual(freshScanHashes, firstScanHashes)
        })

        it('produces identical hashes for identical content under different paths and distinct hashes for different content under the same name', async () => {
            const dirA = join(tempDir, 'set-a')
            const dirB = join(tempDir, 'set-b')
            await mkdir(dirA, { recursive: true })
            await mkdir(dirB, { recursive: true })

            const sharedBytes = Buffer.from('identical-rom-bytes-v1')
            const alteredBytes = Buffer.from('different-rom-bytes-v2')

            const copyOne = join(dirA, 'Alpha.nes')
            const copyTwo = join(dirB, 'Renamed Copy.nes')
            const sameNameA = join(dirA, 'Metroid.nes')
            const sameNameB = join(dirB, 'Metroid.nes')

            await writeFile(copyOne, sharedBytes)
            await writeFile(copyTwo, sharedBytes)
            await writeFile(sameNameA, sharedBytes)
            await writeFile(sameNameB, alteredBytes)

            const system = new Console('NES', [toGlob(join(tempDir, '**/*.nes'))], '', ['nes'])
            await system.scanForGames()

            const byPath = new Map(system.games.map(game => [game.fileName, game.hash]))
            assert.strictEqual(byPath.get(copyOne), byPath.get(copyTwo))
            assert.strictEqual(byPath.get(copyOne), sha1Of(sharedBytes))
            assert.notStrictEqual(byPath.get(sameNameA), byPath.get(sameNameB))
            assert.strictEqual(byPath.get(sameNameB), sha1Of(alteredBytes))
        })

        it('deduplicates overlapping romRoots and skips hashing excluded files', async () => {
            const includedPath = join(tempDir, 'Zelda.nes')
            const excludedPath = join(tempDir, 'MLB Baseball.nes')
            await writeFile(includedPath, 'zelda-rom')
            await writeFile(excludedPath, 'baseball-rom')

            const patternAll = toGlob(join(tempDir, '*.nes'))
            const patternZelda = toGlob(join(tempDir, 'Zelda.nes'))
            const system = new Console('NES', [patternAll, patternZelda], '', ['nes'], ['Baseball'])

            let hashCallCount = 0
            const originalHashFile = system.hashFile.bind(system)
            system.hashFile = async path => {
                hashCallCount++
                return originalHashFile(path)
            }

            await system.scanForGames()

            assert.strictEqual(hashCallCount, 1)
            assert.strictEqual(system.games.length, 1)
            assert.strictEqual(system.games[0].name, 'Zelda')
            assert.strictEqual(system.games[0].hash, sha1Of('zelda-rom'))
            assert.strictEqual(system.gameHashes.size, 1)
        })

        it('updates hashes on rescan after file changes and clears deleted entries', async () => {
            const romA = join(tempDir, 'RomA.gb')
            const romB = join(tempDir, 'RomB.gb')
            await writeFile(romA, 'version-1')
            await writeFile(romB, 'to-be-removed')

            const system = new Console('GB', [toGlob(join(tempDir, '*.gb'))], '', ['gb'])
            await system.scanForGames()
            assert.strictEqual(system.gameHashes.get(romA), sha1Of('version-1'))
            assert.strictEqual(system.gameHashes.get(romB), sha1Of('to-be-removed'))

            await writeFile(romA, 'version-2')
            await rm(romB)

            // Without expunge, cached hashes and paths are reused
            await system.scanForGames()
            assert.strictEqual(system.games.length, 2)
            assert.strictEqual(system.gameHashes.get(romA), sha1Of('version-1'))

            // With expungeCache, updated files are rehashed and deleted entries are cleared
            await system.scanForGames({ expungeCache: true })

            assert.strictEqual(system.games.length, 1)
            assert.strictEqual(system.games[0].hash, sha1Of('version-2'))
            assert.strictEqual(system.gameHashes.has(romB), false)
        })

        it('degrades gracefully when one file fails to hash without blocking sibling ROMs', async () => {
            const goodPath = join(tempDir, 'Good.nes')
            const brokenPath = join(tempDir, 'Unreadable.nes')
            await writeFile(goodPath, 'good-rom-content')
            await writeFile(brokenPath, 'broken-rom-content')

            const system = new Console('NES', [toGlob(join(tempDir, '*.nes'))], '', ['nes'])
            const originalHashFile = system.hashFile.bind(system)
            system.hashFile = async path => {
                if (path === brokenPath) {
                    throw new Error('EACCES: permission denied')
                }
                return originalHashFile(path)
            }

            const originalError = console.error
            const loggedErrors = []
            console.error = (...args) => { loggedErrors.push(args.join(' ')) }
            try {
                await system.scanForGames()
            } finally {
                console.error = originalError
            }

            const byName = new Map(system.games.map(game => [game.name, game]))
            assert.strictEqual(byName.get('Good').hash, sha1Of('good-rom-content'))
            assert.strictEqual(byName.get('Unreadable').hash, undefined)
            assert.strictEqual(loggedErrors.length, 1)
            assert(loggedErrors[0].includes('permission denied'))
        })

        it('hashes large batches with bounded concurrency', async () => {
            const fileCount = 20
            const expectedByPath = new Map()
            for (let i = 0; i < fileCount; i++) {
                const romPath = join(tempDir, `game-${String(i).padStart(2, '0')}.rom`)
                const content = `rom-payload-${i}`
                await writeFile(romPath, content)
                expectedByPath.set(romPath, sha1Of(content))
            }

            const system = new Console('Batch', [toGlob(join(tempDir, '*.rom'))], '', ['batch'])
            let active = 0
            let maxActive = 0
            const originalHashFile = system.hashFile.bind(system)
            system.hashFile = async path => {
                active++
                if (active > maxActive) maxActive = active
                try {
                    return await originalHashFile(path)
                } finally {
                    active--
                }
            }

            await system.scanForGames()

            assert.strictEqual(system.games.length, fileCount)
            assert(maxActive > 0 && maxActive <= 8, `Expected concurrency <= 8, got ${maxActive}`)
            for (const game of system.games) {
                assert.strictEqual(game.hash, expectedByPath.get(game.fileName))
            }
        })

        it('exposes hashes through GameRandomizer scanForGames, searchGames, and pickRandomGame', async () => {
            const romPath = join(tempDir, 'Super Metroid (USA).sfc')
            const romData = Buffer.from('super-metroid-binary')
            await writeFile(romPath, romData)

            const configPath = join(tempDir, 'game-config.json')
            await writeFile(configPath, JSON.stringify({
                emulators: [{
                    name: 'RetroArch',
                    executable: 'retroarch',
                    commandLineOptions: '',
                    consoleTags: ['snes']
                }],
                consoles: [{
                    name: 'Super Nintendo',
                    romRoots: [toGlob(join(tempDir, '*.sfc'))],
                    commandLineOptions: '',
                    tags: ['snes']
                }]
            }))

            const randomizer = new GameRandomizer()
            await randomizer.scanForGames(configPath)

            const expectedHash = sha1Of(romData)
            const matches = randomizer.searchGames('super metroid')
            assert.strictEqual(matches.length, 1)
            assert.strictEqual(matches[0].hash, expectedHash)

            const picked = await randomizer.pickRandomGame()
            assert(picked != null)
            assert.strictEqual(picked.game.hash, expectedHash)
        })
    })

    describe('File hashing + index cache integration', () => {
        const writeConfig = async (consoles, extra = {}) => {
            const configPath = join(tempDir, 'game-config.json')
            await writeFile(configPath, JSON.stringify({
                emulators: [{
                    name: 'RetroArch',
                    executable: 'retroarch',
                    commandLineOptions: '',
                    consoleTags: ['nes', 'snes']
                }],
                consoles,
                ...extra
            }, null, 4), 'utf8')
            return configPath
        }

        it('preserves accurate game.hash across GameRandomizer instances on disk cache hits without rescanning', async () => {
            const romA = join(tempDir, 'Mario.nes')
            const romB = join(tempDir, 'Zelda.nes')
            await writeFile(romA, 'mario-bytes-v1')
            await writeFile(romB, 'zelda-bytes-v1')

            const configPath = await writeConfig([{
                name: 'NES',
                romRoots: [toGlob(join(tempDir, '*.nes'))],
                commandLineOptions: '',
                tags: ['nes']
            }])

            const first = new GameRandomizer()
            await first.scanForGames(configPath)

            const expectedMario = sha1Of('mario-bytes-v1')
            const expectedZelda = sha1Of('zelda-bytes-v1')

            // Mutate disk contents and add an extra file after initial scan
            await writeFile(romA, 'mario-bytes-modified-on-disk')
            await writeFile(join(tempDir, 'Metroid.nes'), 'metroid-bytes')

            // Second instance must hit disk cache (no rescan) and keep original hashes intact
            const second = new GameRandomizer()
            await second.scanForGames(configPath)

            const games = second.consoles[0].games
            const byName = new Map(games.map(game => [game.name, game]))
            assert.strictEqual(byName.size, 2)
            assert.strictEqual(byName.has('Metroid'), false)
            assert.strictEqual(byName.get('Mario').hash, expectedMario)
            assert.strictEqual(byName.get('Zelda').hash, expectedZelda)

            const searched = second.searchGames('zelda')
            assert.strictEqual(searched.length, 1)
            assert.strictEqual(searched[0].hash, expectedZelda)

            const picked = await second.pickRandomGame()
            assert(picked != null)
            assert.strictEqual(
                picked.game.hash,
                picked.game.name === 'Mario' ? expectedMario : expectedZelda
            )

            // Memory-only caching (cachePath: null) must also preserve hashes across rescans
            const memoryOnly = new GameRandomizer(undefined, { cachePath: null })
            await memoryOnly.scanForGames(configPath)
            const expectedModifiedMario = sha1Of('mario-bytes-modified-on-disk')
            await writeFile(romA, 'mario-bytes-v3')
            await memoryOnly.scanForGames(configPath)
            const memMario = memoryOnly.searchGames('mario')[0]
            assert.strictEqual(memMario.hash, expectedModifiedMario)
        })

        it('automatically rescans and upgrades legacy version 1 caches without gameHashes', async () => {
            const romPath = join(tempDir, 'Chrono Trigger.sfc')
            const romData = Buffer.from('chrono-trigger-rom-bytes')
            await writeFile(romPath, romData)

            const configPath = await writeConfig([{
                name: 'SNES',
                romRoots: [toGlob(join(tempDir, '*.sfc'))],
                commandLineOptions: '',
                tags: ['snes']
            }])
            const cachePath = getDefaultCachePath(configPath)

            // Seed a legacy schema version 1 cache lacking gameHashes
            await writeFile(cachePath, JSON.stringify({
                version: 1,
                updatedAt: '2026-12-30T00:00:00.000Z',
                consoles: {
                    legacyKey: {
                        name: 'SNES',
                        romRoots: [toGlob(join(tempDir, '*.sfc'))],
                        excludeNames: [],
                        games: [romPath]
                    }
                }
            }, null, 4), 'utf8')

            const randomizer = new GameRandomizer()
            await randomizer.scanForGames(configPath)

            const expectedHash = sha1Of(romData)
            assert.strictEqual(randomizer.consoles[0].games.length, 1)
            assert.strictEqual(randomizer.consoles[0].games[0].hash, expectedHash)

            // Verify disk cache was upgraded to the new schema version with gameHashes
            const upgraded = JSON.parse(await readFile(cachePath, 'utf8'))
            assert.strictEqual(upgraded.version, CACHE_VERSION)
            const consoleKey = getConsoleCacheKey(randomizer.consoles[0])
            assert.strictEqual(upgraded.consoles[consoleKey].gameHashes[romPath], expectedHash)

            // A v2 cache entry with a non-object gameHashes field should also trigger a safe rescan
            await writeFile(cachePath, JSON.stringify({
                version: CACHE_VERSION,
                consoles: {
                    [consoleKey]: {
                        name: 'SNES',
                        romRoots: [toGlob(join(tempDir, '*.sfc'))],
                        excludeNames: [],
                        games: [romPath],
                        gameHashes: 'not-an-object'
                    }
                }
            }), 'utf8')

            const recovered = new GameRandomizer()
            await recovered.scanForGames(configPath)
            assert.strictEqual(recovered.consoles[0].games[0].hash, expectedHash)
        })

        it('returns cached hash after ROM edits until expungeCache() or { expungeCache: true } recomputes it', async () => {
            const romPath = join(tempDir, 'Castlevania.nes')
            await writeFile(romPath, 'castlevania-v1')

            const configPath = await writeConfig([{
                name: 'NES',
                romRoots: [toGlob(join(tempDir, '*.nes'))],
                commandLineOptions: '',
                tags: ['nes']
            }])

            const first = new GameRandomizer()
            await first.scanForGames(configPath)
            assert.strictEqual(first.consoles[0].games[0].hash, sha1Of('castlevania-v1'))

            // Edit ROM contents: without expunge, cached v1 hash is returned
            await writeFile(romPath, 'castlevania-v2')
            const second = new GameRandomizer()
            await second.scanForGames(configPath)
            assert.strictEqual(second.consoles[0].games[0].hash, sha1Of('castlevania-v1'))

            // Scan with { expungeCache: true } recomputes v2 hash and persists it
            await second.scanForGames(configPath, { expungeCache: true })
            assert.strictEqual(second.consoles[0].games[0].hash, sha1Of('castlevania-v2'))

            const third = new GameRandomizer()
            await third.scanForGames(configPath)
            assert.strictEqual(third.consoles[0].games[0].hash, sha1Of('castlevania-v2'))

            // Edit again and call expungeCache() before rescanning
            await writeFile(romPath, 'castlevania-v3')
            await third.expungeCache()
            assert.strictEqual(third.consoles[0].gamePaths.size, 0)
            assert.strictEqual(third.consoles[0].gameHashes.size, 0)

            await third.scanForGames(configPath)
            assert.strictEqual(third.consoles[0].games[0].hash, sha1Of('castlevania-v3'))
        })

        it('sanitizes prototype-polluting keys and invalid gameHashes values from disk cache', async () => {
            const romValid = join(tempDir, 'Valid.nes')
            const romBadHash = join(tempDir, 'BadHash.nes')
            const romUnlisted = join(tempDir, 'Unlisted.nes')
            await writeFile(romValid, 'valid-content')
            await writeFile(romBadHash, 'bad-hash-content')

            const configPath = await writeConfig([{
                name: 'NES',
                romRoots: [toGlob(join(tempDir, '*.nes'))],
                commandLineOptions: '',
                tags: ['nes']
            }])
            const cachePath = getDefaultCachePath(configPath)
            const system = new Console('NES', [toGlob(join(tempDir, '*.nes'))], '', ['nes'])
            const consoleKey = getConsoleCacheKey(system)
            const validDigest = sha1Of('valid-content')

            // Raw JSON containing literal "__proto__", "constructor", "prototype", non-strings, and unlisted paths
            const rawPayload = `{
                "version": ${CACHE_VERSION},
                "consoles": {
                    "__proto__": { "pollutedConsole": true },
                    ${JSON.stringify(consoleKey)}: {
                        "name": "NES",
                        "romRoots": ${JSON.stringify(system.romRoots)},
                        "excludeNames": [],
                        "games": ${JSON.stringify([romValid, romBadHash])},
                        "gameHashes": {
                            ${JSON.stringify(romValid)}: ${JSON.stringify(validDigest)},
                            ${JSON.stringify(romBadHash)}: 12345,
                            ${JSON.stringify(romUnlisted)}: "deadbeef",
                            "__proto__": { "polluted": "yes" },
                            "constructor": "forged",
                            "prototype": "forged"
                        }
                    }
                }
            }`
            await writeFile(cachePath, rawPayload, 'utf8')

            const parsed = await readIndexCache(cachePath)
            assert(parsed != null)
            assert.strictEqual(Object.getPrototypeOf(parsed.consoles), null)
            assert.strictEqual(Object.prototype.hasOwnProperty.call(parsed.consoles, '__proto__'), false)
            assert.strictEqual(({}).polluted, undefined)
            assert.strictEqual(({}).pollutedConsole, undefined)

            const cachedEntry = parsed.consoles[consoleKey]
            assert.strictEqual(Object.getPrototypeOf(cachedEntry.gameHashes), null)
            assert.strictEqual(cachedEntry.gameHashes[romValid], validDigest)
            assert.strictEqual(cachedEntry.gameHashes[romBadHash], undefined)
            assert.strictEqual(cachedEntry.gameHashes[romUnlisted], undefined)
            assert.strictEqual(Object.prototype.hasOwnProperty.call(cachedEntry.gameHashes, '__proto__'), false)
            assert.strictEqual(Object.prototype.hasOwnProperty.call(cachedEntry.gameHashes, 'constructor'), false)
            assert.strictEqual(Object.prototype.hasOwnProperty.call(cachedEntry.gameHashes, 'prototype'), false)

            const randomizer = new GameRandomizer()
            await randomizer.scanForGames(configPath)

            assert.strictEqual(({}).polluted, undefined)
            const byPath = new Map(randomizer.consoles[0].games.map(game => [game.fileName, game.hash]))
            assert.strictEqual(byPath.get(romValid), validDigest)
            assert.strictEqual(byPath.get(romBadHash), undefined)
            assert.strictEqual(randomizer.consoles[0].gameHashes.has(romUnlisted), false)
            assert.strictEqual(randomizer.consoles[0].gameHashes.has('__proto__'), false)

            // Backwards compatibility: loadCachedGames(games, key) without gameHashes clears stale hashes
            randomizer.consoles[0].loadCachedGames([romValid], consoleKey)
            assert.strictEqual(randomizer.consoles[0].gamePaths.size, 1)
            assert.strictEqual(randomizer.consoles[0].gameHashes.size, 0)
            assert.strictEqual(randomizer.consoles[0].games[0].hash, undefined)
        })

        it('keeps gamePaths and gameHashes atomically consistent across concurrent scanForGames() and expungeCache()', async () => {
            const romA = join(tempDir, 'Alpha.nes')
            const romB = join(tempDir, 'Beta.nes')
            await writeFile(romA, 'alpha-v1')

            const system = new Console('NES', [toGlob(join(tempDir, '*.nes'))], '', ['nes'])
            const originalHashFile = system.hashFile.bind(system)

            let releaseFirstHash
            let notifyFirstHashStarted
            const firstHashStarted = new Promise(resolve => { notifyFirstHashStarted = resolve })
            let interceptFirst = true

            system.hashFile = async path => {
                if (interceptFirst && path === romA) {
                    interceptFirst = false
                    notifyFirstHashStarted()
                    await new Promise(resolve => { releaseFirstHash = resolve })
                }
                return originalHashFile(path)
            }

            // Scenario A: expungeCache() supersedes an in-flight scan while hashing
            const supersededScan = system.scanForGames()
            await firstHashStarted
            system.expungeCache()
            releaseFirstHash()
            await supersededScan

            assert.strictEqual(system.gamePaths.size, 0)
            assert.strictEqual(system.gameHashes.size, 0)
            assert.deepStrictEqual(system.games, [])

            // Scenario B: expunge + newer scan finish before an older in-flight scan resolves
            let releaseSlowHash
            let notifySlowHashStarted
            const slowHashStarted = new Promise(resolve => { notifySlowHashStarted = resolve })
            let blockSlowScan = true

            system.hashFile = async path => {
                if (blockSlowScan && path === romA) {
                    blockSlowScan = false
                    notifySlowHashStarted()
                    await new Promise(resolve => { releaseSlowHash = resolve })
                    return sha1Of('alpha-v1')
                }
                return originalHashFile(path)
            }

            const slowScan = system.scanForGames()
            await slowHashStarted

            await writeFile(romA, 'alpha-v2')
            await writeFile(romB, 'beta-v1')
            system.expungeCache()
            await system.scanForGames()

            // Release the obsolete scan after the newer scan has already committed
            releaseSlowHash()
            await slowScan

            const byPath = new Map(system.games.map(game => [game.fileName, game.hash]))
            assert.strictEqual(system.gamePaths.size, 2)
            assert.strictEqual(system.gameHashes.size, 2)
            assert.strictEqual(byPath.get(romA), sha1Of('alpha-v2'))
            assert.strictEqual(byPath.get(romB), sha1Of('beta-v1'))
        })
    })
})
