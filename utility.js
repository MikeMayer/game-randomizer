import { createHash } from 'crypto'
import { createReadStream } from 'fs'

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
        let c = i
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
        }
        table[i] = c
    }
    return table
})()

/**
 * @param {Array<any>} array
 */
export const random = array => array[Math.floor(Math.random() * array.length)]

/**
 * x ∪ y
 */
export const union = (/** @type {any} */ x, /** @type {any} */ y) => [...new Set([...x, ...y])]

/**
 * x ∩ y
 */
export const intersection = (/** @type {any} */ x, /** @type {any} */ y) => {
    if (x instanceof Array) { x = new Set(x) }
    if (y instanceof Array) { y = new Set(y) }

    return new Set([...x].filter(i => y.has(i)))
}

/**
 * @param {String} path absolute path to a file to be hashed
 * @param {String} [hashAlgorithm='sha1'] hash algorithm (e.g. 'sha1', 'crc32', 'md5', 'sha256')
 * @returns {Promise<String>} hexadecimal hash string of file
 */
export const checksum = async (path, hashAlgorithm = 'sha1') => {
    const algorithm = String(hashAlgorithm).toLowerCase()
    const isCrc32 = algorithm === 'crc32'

    return new Promise((resolve, reject) => {
        let crc = 0xffffffff
        const hash = isCrc32 ? null : createHash(algorithm)
        const input = createReadStream(path)

        input.on('error', reject)
        input.on('data', chunk => {
            if (isCrc32) {
                for (let i = 0; i < chunk.length; i++) {
                    crc = CRC32_TABLE[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8)
                }
            } else {
                hash.update(chunk)
            }
        })
        input.on('close', () => {
            resolve(
                isCrc32
                    ? ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0')
                    : hash.digest('hex')
            )
        })
    })
}

export default {
    random,
    union,
    intersection,
    checksum
}
