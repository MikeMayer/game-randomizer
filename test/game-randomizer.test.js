import { GameRandomizer, GameRandomizerOptions } from '../index.js'
import { describe, it } from 'mocha'
import assert from 'assert'
import { Console } from '../model/console.js'
import { Emulator } from '../model/emulator.js'

const buildTestHarnessRandomizer = () => {
    const gameRandomizer = new GameRandomizer()

    gameRandomizer.consoles = [
        new Console('A', [], '', ['a']),
        new Console('B', [], '', ['b']),
        new Console('C', [], '', ['c']),
        new Console('D', [], '', ['d']),
        new Console('E', [], '', ['e']),
        new Console('F', [], '', ['f'])
    ]

    gameRandomizer.consoles.forEach(console => {
        console.gamePaths.add('Game A'),
        console.gamePaths.add('Game B'),
        console.gamePaths.add('Game C')
    })

    gameRandomizer.emulators = [
        new Emulator('Emulator A', '', '', ['a', 'b', 'f']),
        new Emulator('Emulator B', '', '', ['c', 'd', 'e'])
    ]

    return gameRandomizer
}

describe('GameRandomizer#pickRandomGame()', () => {
    it('picks a game', async () => {
        const gameRandomizer = buildTestHarnessRandomizer()
        const randomGame = await gameRandomizer.pickRandomGame()

        assert(randomGame != null)
    })

    it('picks a game, one console', async () => {
        const gameRandomizer = buildTestHarnessRandomizer()
        // @ts-ignore
        gameRandomizer.consoles = [gameRandomizer.consoles.pop()]

        assert(gameRandomizer.consoles.length === 1)

        const randomGame = await gameRandomizer.pickRandomGame()

        assert(randomGame != null)
    })

    it('picks a specific console', async () => {
        const gameRandomizer = buildTestHarnessRandomizer()
        const randomGame = await gameRandomizer.pickRandomGame(new GameRandomizerOptions('f'))

        assert(randomGame != null)
        assert(randomGame.console.name === 'F')
    })

    it('accepts a plain consoleTag and matches any configured alias regardless of case', async () => {
        const randomizer = buildTestHarnessRandomizer()
        randomizer.consoles[0].tags.push(' SNES ')

        const result = await randomizer.pickRandomGame({ consoleTag: ' snes ' })
        assert.strictEqual(result.console, randomizer.consoles[0])
    })

    it('accepts arrays and comma-separated tags with or without braces', async () => {
        const randomizer = buildTestHarnessRandomizer()
        randomizer.consoles[1].gamePaths.clear()

        for (const options of [
            new GameRandomizerOptions(['f', 'b']),
            new GameRandomizerOptions('{b,f}'),
            { consoleTag: ['b', 'f'] },
            { consoleTags: [' F ', 'b'] },
            { consoleTags: ' { b, , F, f } ' },
            { consoleTag: 'b', consoleTags: ['f'] },
            ['b', 'f'],
            'b,f',
            '{b,f}'
        ]) {
            const result = await randomizer.pickRandomGame(options)
            assert.strictEqual(result.console.name, 'F')
        }
    })

    it('allows either requested console and excludes all others', async () => {
        const randomizer = buildTestHarnessRandomizer()
        const originalRandom = Math.random
        try {
            Math.random = () => 0
            assert.strictEqual((await randomizer.pickRandomGame('{b,e}')).console.name, 'B')
            Math.random = () => 0.99
            assert.strictEqual((await randomizer.pickRandomGame('{b,e}')).console.name, 'E')
        } finally {
            Math.random = originalRandom
        }
    })

    it('returns undefined for unknown tags or matching consoles without games', async () => {
        const randomizer = buildTestHarnessRandomizer()
        assert.strictEqual(await randomizer.pickRandomGame({ consoleTags: ['unknown', 'other'] }), undefined)

        randomizer.consoles[0].gamePaths.clear()
        assert.strictEqual(await randomizer.pickRandomGame('{a,unknown}'), undefined)
    })

    it('treats empty filters like an omitted option', async () => {
        const randomizer = buildTestHarnessRandomizer()
        randomizer.consoles = [randomizer.consoles[0]]

        for (const options of [
            null, {}, '', '  ', '{}', ' { , } ', [], new GameRandomizerOptions(),
            { consoleTag: ' ' }, { consoleTags: [] }, { consoleTags: ['', '  '] }
        ]) {
            const result = await randomizer.pickRandomGame(options)
            assert.strictEqual(result.console.name, 'A')
        }
    })
})
