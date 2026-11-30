import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createStreamCompatibleLibp2p } from './libp2p-streams.mjs'
import { tcp } from '@libp2p/tcp'
import { yamux } from '@chainsafe/libp2p-yamux'
import { noise } from '@chainsafe/libp2p-noise'
import { pipe } from 'it-pipe'
import { toString as uint8ArrayToString } from 'uint8arrays/to-string'
import { terminalText } from './terminal-text.mjs'

export function handleChatStream(stream, log = console.log, warn = console.warn) {
  return pipe(
    stream,
    async function (source) {
      for await (const msg of source) {
        log('> ', terminalText(uint8ArrayToString(msg.subarray())))
      }
    }
  ).catch(err => {
    warn('Receiver stream error:', terminalText(err?.message ?? String(err)))
  })
}

const isEntry = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isEntry) {
  const node = await createStreamCompatibleLibp2p({
    addresses: {
      listen: ['/ip4/127.0.0.1/tcp/0']
    },
    transports: [
      tcp()
    ],
    streamMuxers: [
      yamux()
    ],
    connectionEncrypters: [
      noise()
    ]
  })

  await node.start()

  console.log('Receiver started with id:', node.peerId.toString())
  console.log('Listening on addresses:')
  node.getMultiaddrs().forEach(addr => console.log(addr.toString()))

  node.handle('/asscrack/chat/1.0.0', async ({ stream }) => {
    void handleChatStream(stream)
  })
}
