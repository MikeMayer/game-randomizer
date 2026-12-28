import assert from 'assert'
import { describe, it } from 'mocha'
import { Configuration } from '../model/configuration.js'
import { GameRandomizer } from '../index.js'

function config(excludeNames) {
    return Configuration.fromString(JSON.stringify({
        emulators: [{ name: 'test', consoleTags: ['test'] }],
        consoles: [{ name: 'test', tags: ['test'], romRoots: ['model/{console,game}.js'], excludeNames }]
    }))
}

describe('Game name exclusions', () => {
    it('matches the base name without extension, ignoring case', async () => {
        const system = config(['^CONSOLE$', 'model']).consoles[0]
        await system.scanForGames()
        assert.deepStrictEqual(system.games.map(game => game.name), ['game'])
    })

    it('keeps all matches when the setting is absent', async () => {
        const system = config().consoles[0]
        await system.scanForGames()
        assert.strictEqual(system.games.length, 2)
    })

    it('chooses among consoles with eligible games', async () => {
        const randomizer = new GameRandomizer(config(['.*']))
        randomizer.consoles.push(config(['^console$']).consoles[0])
        await Promise.all(randomizer.consoles.map(system => system.scanForGames()))
        const result = await randomizer.pickRandomGame()
        assert.strictEqual(result.game.name, 'game')
    })

    it('returns no result when every name is excluded', async () => {
        const randomizer = new GameRandomizer(config(['.*']))
        await randomizer.consoles[0].scanForGames()
        assert.strictEqual(await randomizer.pickRandomGame(), undefined)
    })
})
