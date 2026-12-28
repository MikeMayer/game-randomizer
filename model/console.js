import { glob } from 'glob'
import { Game } from './game.js'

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
    }

    get games() { return Array.from(this.gamePaths).map(path => new Game(path)) }

    async scanForGames() {
        this.gamePaths.clear()

        var promises = [Promise.resolve([])]

        for (const root of this.romRoots) {
            promises.push(new Promise((resolve, reject) => {
                glob(root, {
                    absolute: true,
                    nodir: true
                }).then(files => {
                    const included = files.filter(path => {
                        const { name } = new Game(path)
                        return !this.excludeNames.some(pattern => pattern.test(name))
                    })
                    included.forEach(path => this.gamePaths.add(path))
                    console.debug(`${included.length} ${this.name} games found`)
                    resolve(included)
                }).catch(error => {
                    reject(error)
                })
            }))
        }

        return Promise.allSettled(promises)
    }
}

export default {
    Console
}
