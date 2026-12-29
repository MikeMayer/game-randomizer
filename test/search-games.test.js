import assert from 'assert'
import { describe, it } from 'mocha'
import { GameRandomizer } from '../index.js'
import { Console } from '../model/console.js'

describe('GameRandomizer#searchGames()', () => {
    const randomizer = new GameRandomizer()
    const first = new Console('A', [], '', ['a'])
    const second = new Console('B', [], '', ['b'])
    randomizer.consoles = [first, second]

    first.gamePaths.add('Super Mario Bros. 3 (USA).nes')
    first.gamePaths.add('library/Super Mario Bros. 2.nes')
    second.gamePaths.add('Super Mario Bros. 3 (USA).zip')

    it('finds every name containing all query terms across consoles', () => {
        const matches = randomizer.searchGames('  super   MARIO 3 ')
        assert.deepStrictEqual(matches.map(game => game.fileName), [
            'Super Mario Bros. 3 (USA).nes',
            'Super Mario Bros. 3 (USA).zip'
        ])
    })

    it('matches literal text in names without directories or extensions', () => {
        assert.strictEqual(randomizer.searchGames('(USA)').length, 2)
        assert.deepStrictEqual(randomizer.searchGames('.*'), [])
        assert.deepStrictEqual(randomizer.searchGames('library'), [])
        assert.deepStrictEqual(randomizer.searchGames('nes'), [])
    })

    it('returns no matches for a blank query or an empty index', () => {
        assert.deepStrictEqual(randomizer.searchGames('  '), [])
        assert.deepStrictEqual(new GameRandomizer().searchGames('super'), [])
    })
})
