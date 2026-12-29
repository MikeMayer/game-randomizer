import { readFile } from 'fs/promises'
import { Configuration } from './model/configuration.js'
import { random, intersection } from './utility.js'

export class RandomGameResult {
    /**
     * @param {import("./model/console.js").Console} console
     * @param {import("./model/emulator.js").Emulator} emulator
     * @param {import("./model/game.js").Game} game
     */
    constructor(console, emulator, game) {
        this.console = console
        this.emulator = emulator
        this.game = game
    }
}

export class GameRandomizerOptions {
    /**
     * @param {string} [consoleTag]
     */
    constructor(consoleTag) {
        this.consoleTag = consoleTag
    }
}

export class GameRandomizer {
    /**
     * @param {Configuration} [config]
     */
    constructor(config = new Configuration([],[])) {
        this.config = config
    }

    get consoles() { return this.config.consoles }
    set consoles(value) { this.config.consoles = value }
    get emulators() { return this.config.emulators }
    set emulators(value) { this.config.emulators = value }

    async scanForGames(configFilePath = 'game-config.json') {
        const configFile = (await readFile(configFilePath)).toString('utf8')
        this.config = Configuration.fromString(configFile)

        var scanPromises = []

        for (const console of this.config.consoles) {
            scanPromises.push(console.scanForGames())
        }

        return Promise.allSettled(scanPromises)
    }

    /**
     * Search the scanned games by name across all consoles.
     * @param {string} query Whitespace-separated terms, matched without regard to case.
     * @returns {import('./model/game.js').Game[]} Games matching every term.
     */
    searchGames(query) {
        const terms = query.toLowerCase().match(/\S+/g)
        if (!terms) return []

        return this.consoles.flatMap(system => system.games.filter(game => {
            const name = game.name.toLowerCase()
            return terms.every(term => name.includes(term))
        }))
    }

    /**
     * @param {GameRandomizerOptions} options
     */
    async pickRandomGame(options = new GameRandomizerOptions()) {
        var consoles = this.consoles

        if (options && options.consoleTag) {
            consoles = consoles.filter(console => intersection(console.tags, [options.consoleTag]).size > 0)
        }

        const gameConsole = random(consoles.filter(system => system.gamePaths.size > 0))
        if (!gameConsole) return
        const game = random(gameConsole.games)
        const emulators = this.emulators.filter(emulator => intersection(emulator.consoleTags, gameConsole.tags).size > 0)

        if (!emulators.length || !game) {
            return
        }

        console.log(`Picked ${game.name} for ${gameConsole.name}`)

        return new RandomGameResult(
            gameConsole,
            emulators[0],
            game
        )
    }
}

if (process.env.RUN_GAME_RANDOMIZER_AT_LAUNCH) {
    const randomizer = new GameRandomizer()

    randomizer.scanForGames().then(() => {
        randomizer.pickRandomGame(new GameRandomizerOptions()).then(randomPick => {
            if (!randomPick) {
                return
            }

            randomPick.emulator.run(randomPick.console, randomPick.game, '')
        })
    })
}

export default {
    RandomGameResult,
    GameRandomizer,
    GameRandomizerOptions
}
