import assert from 'assert'
import { createHash } from 'crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { GameRandomizer } from '../index.js'
import { Configuration } from '../model/configuration.js'
import { Console } from '../model/console.js'
import { checksum } from '../utility.js'

const toGlob = (...segments) => join(...segments).replace(/\\/g, '/')

describe('File hash deny list (excludeHashes)', () => {
    let tempDir

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), 'game-randomizer-hashes-'))
    })

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true })
    })

    it('computes sha1, crc32, md5, and sha256 checksums accurately', async () => {
        const emptyPath = join(tempDir, 'empty.rom')
        const samplePath = join(tempDir, 'sample.rom')
        await writeFile(emptyPath, '')
        await writeFile(samplePath, '123456789')

        assert.strictEqual(await checksum(emptyPath, 'crc32'), '00000000')
        assert.strictEqual(await checksum(samplePath, 'crc32'), 'cbf43926')
        assert.strictEqual(
            await checksum(samplePath),
            createHash('sha1').update('123456789').digest('hex')
        )
        assert.strictEqual(
            await checksum(samplePath, 'md5'),
            createHash('md5').update('123456789').digest('hex')
        )
        assert.strictEqual(
            await checksum(samplePath, 'sha256'),
            createHash('sha256').update('123456789').digest('hex')
        )
    })

    it('excludes games by bare SHA-1, CRC32, MD5, and SHA-256 hashes regardless of filename', async () => {
        const romDir = join(tempDir, 'snes')
        await mkdir(romDir)

        const brokenRom = join(romDir, 'definitely_not_broken_name.sfc')
        const demoRom = join(romDir, 'mystery_dump_01.sfc')
        const unwantedRom = join(romDir, 'good_name_bad_game.sfc')
        const sha256Rom = join(romDir, 'another_bad_rom.sfc')
        const goodRom = join(romDir, 'keeper.sfc')

        await writeFile(brokenRom, 'broken-rom-bytes')
        await writeFile(demoRom, '123456789')
        await writeFile(unwantedRom, 'never-play-again')
        await writeFile(sha256Rom, 'sha256-denied')
        await writeFile(goodRom, 'valid-fun-game')

        const sha1Upper = `  ${(await checksum(brokenRom, 'sha1')).toUpperCase()}  `
        const crc32Hex = await checksum(demoRom, 'crc32')
        const md5Hex = await checksum(unwantedRom, 'md5')
        const sha256Hex = await checksum(sha256Rom, 'sha256')

        const system = new Console(
            'SNES',
            [toGlob(romDir, '**/*.sfc')],
            '',
            ['snes'],
            [],
            [sha1Upper, crc32Hex, md5Hex, sha256Hex]
        )

        await system.scanForGames()
        assert.deepStrictEqual(system.games.map(game => game.name), ['keeper'])
    })

    it('supports explicit algorithm:digest prefixes and ignores invalid entries gracefully', async () => {
        const romDir = join(tempDir, 'nes')
        await mkdir(romDir)

        const deniedByCrc = join(romDir, 'rom1.nes')
        const deniedBySha1 = join(romDir, 'rom2.nes')
        const allowed = join(romDir, 'rom3.nes')

        await writeFile(deniedByCrc, '123456789')
        await writeFile(deniedBySha1, 'sha1-payload')
        await writeFile(allowed, 'allowed-payload')

        const sha1Digest = await checksum(deniedBySha1, 'sha1')
        const system = new Console(
            'NES',
            [toGlob(romDir, '**/*.nes')],
            '',
            ['nes'],
            [],
            ['CRC32:CBF43926', `sha1:${sha1Digest}`, '', 'not-a-valid-hash', 'unknownalg:abcd1234']
        )

        await system.scanForGames()
        assert.deepStrictEqual(system.games.map(game => game.name), ['rom3'])
    })

    it('supports both global and per-console excludeHashes in configuration and pickRandomGame()', async () => {
        const nesDir = join(tempDir, 'nes')
        const gbDir = join(tempDir, 'gb')
        await mkdir(nesDir)
        await mkdir(gbDir)

        const globalBadNes = join(nesDir, 'bad_nes.nes')
        const consoleBadNes = join(nesDir, 'demo_nes.nes')
        const goodNes = join(nesDir, 'good_nes.nes')
        const globalBadGb = join(gbDir, 'bad_gb.gb')

        await writeFile(globalBadNes, 'shared-bad-rom')
        await writeFile(consoleBadNes, 'nes-demo-rom')
        await writeFile(goodNes, 'great-nes-rom')
        await writeFile(globalBadGb, 'shared-bad-rom')

        const configJson = JSON.stringify({
            excludeHashes: [await checksum(globalBadNes, 'sha1')],
            emulators: [{ name: 'TestEmu', executable: 'emu.exe', commandLineOptions: '', consoleTags: ['nes', 'gb'] }],
            consoles: [
                {
                    name: 'NES',
                    romRoots: [toGlob(nesDir, '**/*.nes')],
                    commandLineOptions: '',
                    tags: ['nes'],
                    excludeHashes: [`crc32:${await checksum(consoleBadNes, 'crc32')}`]
                },
                {
                    name: 'Game Boy',
                    romRoots: [toGlob(gbDir, '**/*.gb')],
                    commandLineOptions: '',
                    tags: ['gb']
                }
            ]
        })

        const config = Configuration.fromString(configJson)
        const randomizer = new GameRandomizer(config)
        await Promise.all(randomizer.consoles.map(system => system.scanForGames()))

        assert.deepStrictEqual(randomizer.consoles[0].games.map(game => game.name), ['good_nes'])
        assert.deepStrictEqual(randomizer.consoles[1].games, [])

        const picked = await randomizer.pickRandomGame()
        assert.strictEqual(picked.game.name, 'good_nes')

        // When every remaining game is excluded by hash, pickRandomGame returns undefined
        const allDeniedConfig = Configuration.fromString(JSON.stringify({
            excludeHashes: [await checksum(globalBadNes, 'sha1'), await checksum(goodNes, 'sha1')],
            emulators: [{ name: 'TestEmu', executable: 'emu.exe', commandLineOptions: '', consoleTags: ['nes'] }],
            consoles: [{
                name: 'NES',
                romRoots: [toGlob(nesDir, '**/*.nes')],
                commandLineOptions: '',
                tags: ['nes'],
                excludeHashes: [await checksum(consoleBadNes, 'sha1')]
            }]
        }))
        const emptyRandomizer = new GameRandomizer(allDeniedConfig)
        await emptyRandomizer.consoles[0].scanForGames()
        assert.strictEqual(await emptyRandomizer.pickRandomGame(), undefined)
    })

    it('invalidates persisted and in-memory index caches when excludeHashes change', async () => {
        const nesDir = join(tempDir, 'nes')
        await mkdir(nesDir)
        const marioPath = join(nesDir, 'Mario.nes')
        const zeldaPath = join(nesDir, 'Zelda.nes')
        await writeFile(marioPath, 'mario-bytes')
        await writeFile(zeldaPath, 'zelda-bytes')

        const configPath = join(tempDir, 'game-config.json')
        const writeConfig = async (extra = {}) => {
            await writeFile(configPath, JSON.stringify({
                emulators: [{ name: 'TestEmu', executable: 'emu.exe', commandLineOptions: '', consoleTags: ['nes'] }],
                consoles: [{
                    name: 'NES',
                    romRoots: [toGlob(nesDir, '**/*.nes')],
                    commandLineOptions: '',
                    tags: ['nes']
                }],
                ...extra
            }, null, 4))
        }

        await writeConfig()
        const first = new GameRandomizer()
        await first.scanForGames(configPath)
        assert.deepStrictEqual(first.consoles[0].games.map(g => g.name).sort(), ['Mario', 'Zelda'])

        // Adding excludeHashes to config invalidates the cache and excludes Zelda
        const zeldaSha1 = await checksum(zeldaPath, 'sha1')
        await writeConfig({ excludeHashes: [zeldaSha1] })
        const second = new GameRandomizer()
        await second.scanForGames(configPath)
        assert.deepStrictEqual(second.consoles[0].games.map(g => g.name), ['Mario'])

        // Removing excludeHashes invalidates the cache again and restores Zelda
        await writeConfig()
        const third = new GameRandomizer()
        await third.scanForGames(configPath)
        assert.deepStrictEqual(third.consoles[0].games.map(g => g.name).sort(), ['Mario', 'Zelda'])

        // Direct Console#scanForGames() also invalidates when excludeHashes is mutated
        const direct = new Console('NES', [toGlob(nesDir, '**/*.nes')], '', ['nes'])
        await direct.scanForGames()
        assert.deepStrictEqual(direct.games.map(g => g.name).sort(), ['Mario', 'Zelda'])

        direct.excludeHashes.push(await checksum(marioPath, 'crc32'))
        await direct.scanForGames()
        assert.deepStrictEqual(direct.games.map(g => g.name), ['Zelda'])
    })
})
