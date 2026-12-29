import { Emulator } from './emulator.js'
import { Console } from './console.js'

export class Configuration {
    /**
     * @param {Emulator[]} emulators
     * @param {Console[]} consoles
     * @param {string | null} [cachePath]
     */
    constructor(emulators, consoles, cachePath) {
        this.emulators = emulators
        this.consoles = consoles
        this.cachePath = cachePath
    }

    /**
     * @param {String} config Parsed from `config.json`
     * @returns {Configuration}
     */
    static fromString(config) {
        const configurationObject = JSON.parse(config)
        var emulators = configurationObject.emulators.map((/** @type {{ name: string; executable: string; commandLineOptions: string; consoleTags: string[]; }} */ t) => new Emulator(t.name, t.executable, t.commandLineOptions, t.consoleTags))
        var consoles = configurationObject.consoles.map((/** @type {{ name: string; romRoots: string[]; commandLineOptions: string; tags: string[]; excludeNames?: string[]; }} */ t) => new Console(t.name, t.romRoots, t.commandLineOptions, t.tags, t.excludeNames))

        return new Configuration(emulators, consoles, configurationObject.cachePath)
    }
}

export default {
    Configuration
}
