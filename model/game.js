import { basename, extname } from 'path'

export class Game {
    /**
     * @param {string} fileName Absolute path to rom
     * @param {string} [hash] Hexadecimal content hash of the rom file
     */
    constructor(fileName, hash) {
        this.fileName = fileName
        this.hash = hash
    }

    get name() { return basename(this.fileName, extname(this.fileName)) }

    toString() { return this.name }
}
