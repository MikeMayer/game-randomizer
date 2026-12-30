import { Emulator } from './emulator.js'
import { Console } from './console.js'

export class Configuration {
    /**
     * @param {Emulator[]} emulators
     * @param {Console[]} consoles
     * @param {string | null} [cachePath]
     * @param {string[]} [excludeHashes]
     */
    constructor(emulators, consoles, cachePath, excludeHashes = []) {
        this.emulators = emulators
        this.consoles = consoles
        this.cachePath = cachePath
        this.excludeHashes = Array.isArray(excludeHashes) ? [...excludeHashes] : []
    }

    /**
     * @param {String} config Parsed from `config.json`
     * @returns {Configuration}
     */
    static fromString(config) {
        const configurationObject = JSON.parse(config)
        const globalExcludeHashes = Array.isArray(configurationObject.excludeHashes)
            ? configurationObject.excludeHashes
            : []
        var emulators = configurationObject.emulators.map((/** @type {{ name: string; executable: string; commandLineOptions: string; consoleTags: string[]; }} */ t) => new Emulator(t.name, t.executable, t.commandLineOptions, t.consoleTags))
        var consoles = configurationObject.consoles.map((/** @type {{ name: string; romRoots: string[]; commandLineOptions: string; tags: string[]; excludeNames?: string[]; excludeHashes?: string[]; }} */ t) => {
            const consoleExcludeHashes = Array.isArray(t.excludeHashes) ? t.excludeHashes : []
            return new Console(t.name, t.romRoots, t.commandLineOptions, t.tags, t.excludeNames, [...globalExcludeHashes, ...consoleExcludeHashes])
        })

        return new Configuration(emulators, consoles, configurationObject.cachePath, globalExcludeHashes)
    }
}

export default {
    Configuration
}
