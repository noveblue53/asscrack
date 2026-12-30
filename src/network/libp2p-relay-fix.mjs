import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE = '@libp2p/circuit-relay-v2'
const VERSION = '4.2.17'
const STOCK_HASH = '257e844bbd2eb0a23cf0562fa9d48f70c80225937c2160a52f51535d35016719'
const PREV_FIXED_HASH = '760eea57b6b47e806a7b7d16a4741d05aacaecf9ca81720c23d0b3b6bd5babcb'
const FIXED_HASH = 'a66dbbe0ded963cd40f2c183fdce82958631373920221bbc2ae96b696a6c2cfa'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

const STOCK_PIPE =
    '    pipe(src, dst, src)\n' +
    '        .catch(err => {\n' +
    '        abortStreams(err);\n' +
    '    })\n' +
    '        .finally(() => {\n' +
    '        signal.clear();\n' +
    '    });'

const BOUNDED_BRIDGE =
    '    let openEnds = 2;\n' +
    '    const endOne = () => {\n' +
    '        if (--openEnds === 0) signal.clear();\n' +
    '    };\n' +
    '    const bridge = (from, to) => {\n' +
    '        let resuming = false;\n' +
    '        const onMessage = evt => {\n' +
    '            if (to.writeStatus === \'closing\' || to.writeStatus === \'closed\') return;\n' +
    '            try {\n' +
    '                if (!to.send(evt.data) && from.readStatus === \'readable\') {\n' +
    '                    from.pause();\n' +
    '                    if (resuming) queueMicrotask(() => {\n' +
    '                        if (to.writableNeedsDrain && from.readStatus === \'paused\') from.sendPause?.();\n' +
    '                    });\n' +
    '                }\n' +
    '            } catch (err) {\n' +
    '                abortStreams(err);\n' +
    '            }\n' +
    '        };\n' +
    '        const onDrain = () => {\n' +
    '            if (to.writableNeedsDrain || from.readStatus !== \'paused\') return;\n' +
    '            resuming = true;\n' +
    '            try { from.resume(); }\n' +
    '            catch (err) { abortStreams(err); }\n' +
    '            finally { resuming = false; }\n' +
    '        };\n' +
    '        const onRemoteCloseWrite = () => {\n' +
    '            if (to.writeStatus === \'writable\') to.close().catch(err => abortStreams(err));\n' +
    '        };\n' +
    '        const onFromClose = evt => {\n' +
    '            from.removeEventListener(\'message\', onMessage);\n' +
    '            from.removeEventListener(\'remoteCloseWrite\', onRemoteCloseWrite);\n' +
    '            to.removeEventListener(\'drain\', onDrain);\n' +
    '            if (evt?.error != null) abortStreams(evt.error);\n' +
    '            else if (to.writeStatus === \'writable\') to.close().catch(() => {});\n' +
    '            endOne();\n' +
    '        };\n' +
    '        if (from.status === \'closed\' || from.status === \'aborted\' || from.status === \'reset\') {\n' +
    '            onFromClose({});\n' +
    '            return;\n' +
    '        }\n' +
    '        from.addEventListener(\'message\', onMessage);\n' +
    '        from.addEventListener(\'remoteCloseWrite\', onRemoteCloseWrite, { once: true });\n' +
    '        to.addEventListener(\'drain\', onDrain);\n' +
    '        from.addEventListener(\'close\', onFromClose, { once: true });\n' +
    '        if (from.remoteWriteStatus === \'closed\') onRemoteCloseWrite();\n' +
    '    };\n' +
    '    bridge(src, dst);\n' +
    '    bridge(dst, src);'

function inspect(appDir) {
    const entry = appDir
        ? pathToFileURL(createRequire(path.join(appDir, 'package.json')).resolve(PACKAGE))
        : new URL(import.meta.resolve(PACKAGE))
    const metadata = JSON.parse(readFileSync(new URL('../../package.json', entry), 'utf8'))
    if (metadata.name !== PACKAGE || metadata.version !== VERSION) {
        throw new Error(`Unsupported relay version ${metadata.version}. Review the circuit bridge fix before changing the relay.`)
    }
    const file = fileURLToPath(new URL('./utils.js', entry))
    const source = readFileSync(file, 'utf8')
    return { file, source, hash: sha256(source) }
}

export function assertRelayFixed() {
    if (inspect().hash !== FIXED_HASH) throw new Error('The installed circuit relay needs the pinned duplex fix. Run npm ci.')
}

export function beforePack({ appDir } = {}) {
    const { file, source, hash } = inspect(appDir)
    if (hash === FIXED_HASH) return
    let stock = source
    if (hash === PREV_FIXED_HASH) {
        stock = source
            .replace("import { messageStreamToDuplex, pipe } from '@libp2p/utils';", "import { pipe } from '@libp2p/utils';")
            .replace(
                '    const sourceDuplex = messageStreamToDuplex(src);\n' +
                '    const destinationDuplex = messageStreamToDuplex(dst);\n' +
                '    pipe(sourceDuplex, destinationDuplex, sourceDuplex)',
                '    pipe(src, dst, src)'
            )
    }
    if (sha256(stock) !== STOCK_HASH) throw new Error(`Unexpected relay source SHA-256 ${hash}. Review the circuit bridge fix.`)
    // Forward frames directly with pause/resume on drain so a fast sender cannot fill an unbounded
    // pushable() buffer in relay RAM, and keep one 'message' listener per circuit end.
    const fixed = stock.replace(STOCK_PIPE, BOUNDED_BRIDGE)
    if (sha256(fixed) !== FIXED_HASH) throw new Error('The relay bridge fix produced unexpected source bytes')
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
        writeFileSync(temporary, fixed, { flag: 'wx' })
        renameSync(temporary, file)
    } finally { rmSync(temporary, { force: true }) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (process.argv[2] === '--verify') assertRelayFixed()
    else beforePack()
}
