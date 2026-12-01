import { createFailure } from '../../setup.js'
import type { SinkInterface } from '@src/core'
import type { ProcessCaptureEventMap } from '@src/server'
import { ProcessCapture } from '@src/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRecorder, createRecorders } from '@orkestrel/test'
import { createOverloadProbe, createWriteProbe } from '../../setupServer.js'

// The C-g process-stream capture (`src/server/console/ProcessCapture.ts`), exercised against the
// REAL `process.stdout` / `process.stderr`. The pristine `write` of each stream is snapshotted in
// `beforeEach` and restored in `afterEach` so NO patch leaks out of a test (a leaked stream patch
// would corrupt the whole run). Inside a test we first install a `createWriteProbe` as the CURRENT
// stream write, so the capture's snapshot-original (and any mirror replay) lands in the probe — the
// suite stays output-clean and the mirror assertion is deterministic.

describe('ProcessCapture', () => {
	const pristine = { stdout: process.stdout.write, stderr: process.stderr.write }

	beforeEach(() => {
		pristine.stdout = process.stdout.write
		pristine.stderr = process.stderr.write
	})

	afterEach(() => {
		// Restore the EXACT pristine references — guarantees no wrapper survives a test.
		process.stdout.write = pristine.stdout
		process.stderr.write = pristine.stderr
	})

	describe('start / stop patch + restore', () => {
		it('swaps process.*.write on start and restores the exact reference on stop', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const before = process.stdout.write

			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			expect(process.stdout.write).not.toBe(before) // a wrapper is installed
			expect(capture.active).toBe(true)

			capture.stop()
			expect(process.stdout.write).toBe(before) // the PRISTINE probe reference is back
			expect(capture.active).toBe(false)
			capture.destroy()
		})

		it('ignores a second start without re-patching (restore stays sound)', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const original = process.stdout.write

			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			const wrapper = process.stdout.write
			capture.start() // no-op — must NOT snapshot the wrapper as the new original
			expect(process.stdout.write).toBe(wrapper)

			capture.stop()
			expect(process.stdout.write).toBe(original) // still restores the pristine reference
			capture.destroy()
		})

		it('treats stop while inactive as a no-op', () => {
			const capture = new ProcessCapture({ levels: ['stdout'] })
			expect(() => capture.stop()).not.toThrow()
			expect(capture.active).toBe(false)
			capture.destroy()
		})
	})

	describe('interception', () => {
		it('captures writes per stream as frozen, time-stamped chunks', () => {
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const capture = new ProcessCapture()
			capture.start()

			process.stdout.write('out line\n')
			process.stderr.write('err line\n')
			capture.stop()

			const all = capture.messages()
			expect(all.map((message) => [message.level, message.text])).toEqual([
				['stdout', 'out line\n'],
				['stderr', 'err line\n'],
			])
			expect(typeof all[0]?.time).toBe('number')
			expect(Object.isFrozen(all[0])).toBe(true)
			capture.destroy()
		})

		it('buckets by stream through messages(level)', () => {
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const capture = new ProcessCapture()
			capture.start()
			process.stdout.write('a')
			process.stdout.write('b')
			process.stderr.write('c')
			capture.stop()

			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['a', 'b'])
			expect(capture.messages('stderr').map((message) => message.text)).toEqual(['c'])
			capture.destroy()
		})

		it('decodes a Buffer chunk to text', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			process.stdout.write(Buffer.from('buffered', 'utf8'))
			capture.stop()
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['buffered'])
			capture.destroy()
		})

		it('only patches the configured streams', () => {
			const errProbe = createWriteProbe()
			process.stdout.write = createWriteProbe().write
			process.stderr.write = errProbe.write
			const errBefore = process.stderr.write

			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			expect(process.stderr.write).toBe(errBefore) // stderr untouched
			process.stderr.write('not captured\n')
			capture.stop()

			expect(capture.messages('stderr')).toEqual([])
			expect(errProbe.texts).toEqual(['not captured\n']) // it went straight to the stream
			capture.destroy()
		})

		it('emits start, capture, and stop on the emitter', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			const events = createRecorders<ProcessCaptureEventMap, 'start' | 'capture' | 'stop'>(
				capture.emitter,
				['start', 'capture', 'stop'],
			)

			capture.start()
			process.stdout.write('x')
			capture.stop()

			expect(events.start.count).toBe(1)
			expect(events.stop.count).toBe(1)
			expect(events.capture.count).toBe(1)
			expect(events.capture.calls[0]?.[0]?.text).toBe('x')
			capture.destroy()
		})
	})

	describe('streaming UTF-8 decode across split byte chunks', () => {
		// A child-process pipe, a library, or OS buffering can split one multibyte UTF-8 codepoint across
		// two `write` byte chunks. A stateless per-write decode turns each half into U+FFFD; the capture's
		// persistent per-level decoder must carry the partial bytes across writes so the whole codepoint
		// survives. The contract holds at the CONCATENATION of every CapturedChunk.text (a split codepoint
		// legitimately straddles two records — the first empty until the completing bytes arrive).

		it('reassembles a 2-byte codepoint split across two writes (no U+FFFD)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const bytes = Buffer.from('é', 'utf8') // [0xc3, 0xa9]
			process.stdout.write(bytes.subarray(0, 1)) // lead byte only
			process.stdout.write(bytes.subarray(1)) // continuation byte
			capture.stop()

			const text = capture
				.messages('stdout')
				.map((message) => message.text)
				.join('')
			expect(text).toBe('é')
			expect(text).not.toContain('\uFFFD')
			capture.destroy()
		})

		it('reassembles an astral (4-byte) codepoint split across two writes', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const bytes = Buffer.from('😀', 'utf8') // [0xf0, 0x9f, 0x98, 0x80]
			process.stdout.write(bytes.subarray(0, 2)) // half of the 4-byte sequence
			process.stdout.write(bytes.subarray(2)) // the remaining two bytes
			capture.stop()

			const text = capture
				.messages('stdout')
				.map((message) => message.text)
				.join('')
			expect(text).toBe('😀')
			expect(text).not.toContain('\uFFFD')
			capture.destroy()
		})

		it('reassembles a codepoint delivered one byte per write (as plain Uint8Array chunks)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			// One byte per write, each a plain Uint8Array (not a Buffer) — exercises the non-Buffer path.
			for (const byte of Buffer.from('😀', 'utf8')) process.stdout.write(Uint8Array.from([byte]))
			capture.stop()

			const text = capture
				.messages('stdout')
				.map((message) => message.text)
				.join('')
			expect(text).toBe('😀')
			expect(text).not.toContain('\uFFFD')
			capture.destroy()
		})

		it('reassembles a multi-codepoint string split at a byte boundary inside a codepoint', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const message = 'café — 日本語 😀\n'
			const bytes = Buffer.from(message, 'utf8')
			// Byte index 4 lands between the two bytes of 'é' (c=0, a=1, f=2, é=3..4).
			process.stdout.write(bytes.subarray(0, 4))
			process.stdout.write(bytes.subarray(4))
			capture.stop()

			const text = capture
				.messages('stdout')
				.map((chunk) => chunk.text)
				.join('')
			expect(text).toBe(message) // reconstructed verbatim, no trimming or stripping
			expect(text).not.toContain('\uFFFD')
			capture.destroy()
		})

		it('flushes a trailing partial codepoint on stop (surfaced once, not dropped)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const bytes = Buffer.from('é', 'utf8')
			process.stdout.write(bytes.subarray(0, 1)) // only the lead byte — the codepoint never completes
			capture.stop() // the flush emits the pending byte's replacement once

			const text = capture
				.messages('stdout')
				.map((message) => message.text)
				.join('')
			expect(text).toBe('\uFFFD') // a truncated sequence surfaces as one U+FFFD, not silently lost
			capture.destroy()
		})

		it('decodes an explicit non-utf-8 encoding one-shot (latin1 byte decodes without the streamer)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			// 0xe9 is a lead byte in utf-8 but a complete 'é' in latin1 — an explicit latin1 write is
			// self-contained per chunk and must NOT be buffered by the utf-8 streamer.
			process.stdout.write(Buffer.from([0xe9]), 'latin1')
			process.stdout.write(Buffer.from([0xe9]), 'latin1')
			capture.stop()

			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['é', 'é'])
			capture.destroy()
		})
	})

	describe('mirror + backpressure', () => {
		it('swallows output when capture-only (no replay) and returns true', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()

			const result = process.stdout.write('swallowed')
			capture.stop()

			expect(probe.texts).toEqual([]) // nothing reached the real stream
			expect(result).toBe(true) // buffer never fills when swallowing
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['swallowed'])
			capture.destroy()
		})

		it('replays to the snapshot-original stream when mirror is true', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			process.stdout.write('shown')
			capture.stop()

			expect(probe.texts).toEqual(['shown']) // the output still reached the stream
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['shown'])
			capture.destroy()
		})

		it('passes through the original backpressure boolean when mirroring', () => {
			process.stdout.write = createWriteProbe(false).write // stream signals "buffer full"
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			const result = process.stdout.write('data')
			capture.stop()
			expect(result).toBe(false) // the original's false is propagated, not masked
			capture.destroy()
		})
	})

	describe('node write-overload branching (encoding / callback / backpressure)', () => {
		it('fires the callback and mirrors without consuming an encoding for `write(chunk, callback)`', () => {
			const probe = createOverloadProbe()
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			const fired = createRecorder()
			const result = process.stdout.write('payload', fired.handler)
			capture.stop()
			expect(fired.count).toBeGreaterThan(0) // the caller's completion callback still fired through the mirror
			expect(probe.callbacks).toBe(1)
			expect(probe.encodings).toEqual([undefined]) // 2nd arg was the callback, not an encoding
			expect(probe.texts).toEqual(['payload']) // mirrored to the real stream
			expect(result).toBe(true)
			capture.destroy()
		})

		it('honors the encoding and fires the callback for `write(chunk, encoding, callback)`', () => {
			const probe = createOverloadProbe()
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			const fired = createRecorder()
			// A latin1 buffer (0xe9 = 'é') with an explicit encoding + a completion callback.
			process.stdout.write(Buffer.from([0xe9]), 'latin1', fired.handler)
			capture.stop()
			// The CAPTURED text decoded with the honored latin1 encoding.
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['é'])
			// The encoding was forwarded to the mirror, and the callback fired.
			expect(probe.encodings).toEqual(['latin1'])
			expect(fired.count).toBeGreaterThan(0)
			expect(probe.callbacks).toBe(1)
			capture.destroy()
		})

		it('decodes a Buffer with the supplied encoding even when capture-only (no mirror)', () => {
			// The decode honors encoding regardless of mirroring — capture-only still records 'é'.
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			process.stdout.write(Buffer.from([0xe9]), 'latin1')
			capture.stop()
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['é'])
			capture.destroy()
		})

		it('propagates backpressure false through the encoding+callback overload', () => {
			const probe = createOverloadProbe(false) // stream signals "buffer full"
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			const result = process.stdout.write(Buffer.from('x'), 'utf8', () => {})
			capture.stop()
			expect(result).toBe(false) // the original's false is propagated through the 3-arg overload
			expect(probe.callbacks).toBe(1)
			capture.destroy()
		})

		it('fires the caller completion callback asynchronously when capture-only (`write(chunk, cb)`)', async () => {
			// In mirror:false the wrapper returns true synchronously and never reaches the real write, but
			// the caller's completion callback still fires — asynchronously, through queueMicrotask — matching
			// Node's own async completion semantics rather than silently dropping it (F3).
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const fired = createRecorder()
			const result = process.stdout.write('swallowed', fired.handler)
			expect(fired.count).toBe(0) // not yet — fired through a microtask, not synchronously
			expect(result).toBe(true)
			await Promise.resolve() // flush the microtask queue
			expect(fired.count).toBeGreaterThan(0)
			capture.stop()
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['swallowed'])
			capture.destroy()
		})

		it('fires the completion callback for both overload slots when capture-only', async () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const firedTwoArg = createRecorder()
			const firedThreeArg = createRecorder()
			process.stdout.write('a', firedTwoArg.handler)
			process.stdout.write('b', 'utf8', firedThreeArg.handler)
			await Promise.resolve()
			expect(firedTwoArg.count).toBeGreaterThan(0)
			expect(firedThreeArg.count).toBeGreaterThan(0)
			capture.stop()
			capture.destroy()
		})

		it('invokes nothing and returns true when capture-only with no callback supplied', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			const result = process.stdout.write('no callback here')
			capture.stop()
			expect(result).toBe(true)
			capture.destroy()
		})

		it('resolves a promisified write when capture-only (util.promisify-style completion)', async () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: false })
			capture.start()
			await new Promise<void>((resolve, reject) => {
				process.stdout.write('promisified', (error) => {
					if (error) reject(error)
					else resolve()
				})
			})
			capture.stop()
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['promisified'])
			capture.destroy()
		})

		it('ignores a callback positioned as the encoding arg for decode (utf-8 default)', () => {
			// write(chunk, cb): the 2nd arg is a function, so decodeChunk gets a function as "encoding" →
			// isBufferEncoding false → utf-8. A buffer thus decodes utf-8, not through the (absent) encoding.
			process.stdout.write = createOverloadProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true })
			capture.start()
			process.stdout.write(Buffer.from('hi'), () => {})
			capture.stop()
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['hi'])
			capture.destroy()
		})
	})

	describe('never throws', () => {
		it('isolates a throwing capture listener from escaping into the stream write', () => {
			process.stdout.write = createWriteProbe().write
			const errors = createRecorder<readonly [error: unknown, event: string]>()
			const capture = new ProcessCapture({
				levels: ['stdout'],
				error: errors.handler,
				on: {
					capture: () => {
						throw new Error('listener boom')
					},
				},
			})
			capture.start()
			// The host write must not throw — the emitter isolates the listener throw.
			expect(() => process.stdout.write('safe')).not.toThrow()
			capture.stop()
			expect(errors.count).toBe(1) // the throw was routed to the emitter error handler
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['safe'])
			capture.destroy()
		})
	})

	describe('bounded buffers', () => {
		it('caps the total and per-stream buffers at limit, dropping the oldest', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], limit: 3 })
			capture.start()
			for (const text of ['1', '2', '3', '4', '5']) process.stdout.write(text)
			capture.stop()

			// Only the 3 most recent survive, oldest-first.
			expect(capture.messages().map((message) => message.text)).toEqual(['3', '4', '5'])
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['3', '4', '5'])
			capture.destroy()
		})

		it('retains EXACTLY limit at the cap (nothing dropped at the boundary)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], limit: 3 })
			capture.start()
			for (const text of ['1', '2', '3']) process.stdout.write(text) // exactly at the cap
			capture.stop()
			expect(capture.messages().map((message) => message.text)).toEqual(['1', '2', '3'])
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['1', '2', '3'])
			capture.destroy()
		})

		it('drops exactly the oldest when ONE over the cap (total + bucket together)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'], limit: 2 })
			capture.start()
			for (const text of ['a', 'b', 'c']) process.stdout.write(text) // one over → 'a' evicted
			capture.stop()
			expect(capture.messages().map((message) => message.text)).toEqual(['b', 'c'])
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['b', 'c'])
			capture.destroy()
		})

		it('bounds the TOTAL buffer across streams while each per-stream bucket is bounded independently', () => {
			// limit applies to the total AND each bucket. Interleave both streams under limit 2: the total
			// keeps the last 2 overall, while each bucket keeps the last 2 of ITS stream.
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout', 'stderr'], limit: 2 })
			capture.start()
			process.stdout.write('o1')
			process.stderr.write('e1')
			process.stdout.write('o2')
			process.stderr.write('e2')
			process.stdout.write('o3') // bucket stdout after the write [o2, o3]; total [e2, o3]
			capture.stop()
			expect(capture.messages().map((message) => message.text)).toEqual(['e2', 'o3']) // last 2 overall
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['o2', 'o3'])
			expect(capture.messages('stderr').map((message) => message.text)).toEqual(['e1', 'e2'])
			capture.destroy()
		})
	})

	describe('accessor copies + messages(level) edges', () => {
		it('returns fresh copies from `messages()` and `messages(level)` — mutating them cannot corrupt the buffers', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			process.stdout.write('x')
			capture.stop()
			const all = capture.messages()
			const bucket = capture.messages('stdout')
			// A returned snapshot is a copy; clearing the local arrays must not touch the internal buffers.
			expect(() => {
				const a = [...all]
				a.length = 0
				const b = [...bucket]
				b.length = 0
			}).not.toThrow()
			expect(capture.messages()).toHaveLength(1)
			expect(capture.messages('stdout')).toHaveLength(1)
			capture.destroy()
		})

		it('returns an empty list from `messages(level)` for an unconfigured stream (no bucket)', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] }) // stderr not configured
			capture.start()
			process.stdout.write('only stdout')
			capture.stop()
			expect(capture.messages('stderr')).toEqual([]) // no bucket → empty copy, never undefined
			capture.destroy()
		})

		it('returns an empty list from `messages(level)` for a configured-but-unwritten stream', () => {
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout', 'stderr'] })
			capture.start()
			process.stdout.write('a')
			capture.stop()
			expect(capture.messages('stderr')).toEqual([]) // configured, nothing written → empty
			capture.destroy()
		})
	})

	describe('sink forward', () => {
		it('forwards each chunk to a sink with the stream mapped to a log level', () => {
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const writes = createRecorder<readonly [text: string, level: string | undefined]>()
			const sink: SinkInterface = { write: writes.handler }
			const capture = new ProcessCapture({ sink })
			capture.start()
			process.stdout.write('out')
			process.stderr.write('err')
			capture.stop()

			// stdout → info, stderr → error (STREAM_LEVEL_MAP).
			expect(writes.calls).toEqual([
				['out', 'info'],
				['err', 'error'],
			])
			capture.destroy()
		})

		it('fans out to mirror AND sink together (buffered, replayed, forwarded)', () => {
			const probe = createWriteProbe()
			process.stderr.write = probe.write
			const writes = createRecorder<readonly [text: string, level: string | undefined]>()
			const sink: SinkInterface = { write: writes.handler }
			const capture = new ProcessCapture({ levels: ['stderr'], mirror: true, sink })
			capture.start()
			process.stderr.write('boom')
			capture.stop()
			expect(probe.texts).toEqual(['boom']) // mirrored to the real stream
			expect(writes.calls).toEqual([['boom', 'error']]) // forwarded to the sink (stderr → error)
			expect(capture.messages('stderr').map((message) => message.text)).toEqual(['boom']) // buffered
			capture.destroy()
		})

		it('forwards only the configured level subset to the sink', () => {
			// With levels: ['stderr'] only, a stdout write is never intercepted, so it never reaches sink.
			const errProbe = createWriteProbe()
			process.stdout.write = createWriteProbe().write
			process.stderr.write = errProbe.write
			const writes = createRecorder<readonly [text: string, level: string | undefined]>()
			const sink: SinkInterface = { write: writes.handler }
			const capture = new ProcessCapture({ levels: ['stderr'], sink })
			capture.start()
			process.stdout.write('not intercepted') // stdout not configured → straight to the stream
			process.stderr.write('diagnostic')
			capture.stop()
			expect(writes.calls).toEqual([['diagnostic', 'error']]) // only the stderr chunk forwarded
			capture.destroy()
		})

		it('swallows a throwing sink so it cannot escape into the patched process.*.write (M3 — best-effort tee)', () => {
			// The sink is a best-effort tee; the wrapper's cardinal invariant is "never throw into the
			// patched global stream" — a broken/throwing sink is swallowed, and the chunk is still buffered
			// and emitted normally.
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const sink: SinkInterface = {
				write: createFailure(new Error('sink boom')),
			}
			const capture = new ProcessCapture({ levels: ['stdout'], mirror: true, sink })
			capture.start()
			expect(() => process.stdout.write('safe despite throwing sink')).not.toThrow()
			capture.stop()
			expect(probe.texts).toEqual(['safe despite throwing sink']) // mirror still reached the stream
			expect(capture.messages('stdout').map((message) => message.text)).toEqual([
				'safe despite throwing sink',
			])
			capture.destroy()
		})
	})

	describe('clear + destroy', () => {
		it('empties the buffers via `clear()` while leaving interception active', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			process.stdout.write('one')
			capture.clear()
			expect(capture.messages()).toEqual([])
			expect(capture.active).toBe(true)
			process.stdout.write('two')
			expect(capture.messages('stdout').map((message) => message.text)).toEqual(['two'])
			capture.stop()
			capture.destroy()
		})

		it('empties both the total buffer and every per-stream bucket via `clear()`', () => {
			process.stdout.write = createWriteProbe().write
			process.stderr.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout', 'stderr'] })
			capture.start()
			process.stdout.write('o')
			process.stderr.write('e')
			capture.clear()
			expect(capture.messages()).toEqual([])
			expect(capture.messages('stdout')).toEqual([])
			expect(capture.messages('stderr')).toEqual([])
			capture.stop()
			capture.destroy()
		})

		it('empties the buffers via `clear()` while inactive and leaves active false', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			process.stdout.write('x')
			capture.stop()
			expect(capture.messages()).toHaveLength(1)
			capture.clear()
			expect(capture.messages()).toEqual([])
			expect(capture.active).toBe(false)
			capture.destroy()
		})

		it('restores the stream and tears down via `destroy()`', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const original = process.stdout.write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			capture.destroy()
			expect(process.stdout.write).toBe(original) // restored on destroy
			expect(capture.active).toBe(false)
		})

		it('destroys the emitter as well via `destroy()`', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			capture.destroy()
			expect(capture.emitter.destroyed).toBe(true)
		})

		it('is idempotent — a second destroy() does not throw and the stream stays restored', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const original = process.stdout.write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			capture.destroy()
			expect(() => capture.destroy()).not.toThrow()
			expect(process.stdout.write).toBe(original)
			expect(capture.active).toBe(false)
		})

		it('treats `destroy()` on a never-started capture as a safe no-op', () => {
			const capture = new ProcessCapture({ levels: ['stdout'] })
			expect(() => capture.destroy()).not.toThrow()
			expect(capture.active).toBe(false)
			expect(capture.emitter.destroyed).toBe(true)
		})
	})

	describe('restart cycles', () => {
		it('survives a stop → start cycle, re-snapshotting the (still pristine) write each time', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const original = process.stdout.write
			const capture = new ProcessCapture({ levels: ['stdout'] })

			capture.start()
			process.stdout.write('first')
			capture.stop()
			expect(process.stdout.write).toBe(original) // pristine restored after the first cycle

			capture.start() // re-snapshots the pristine reference, installs a fresh wrapper
			expect(process.stdout.write).not.toBe(original)
			process.stdout.write('second')
			capture.stop()
			expect(process.stdout.write).toBe(original) // restored again

			// Both cycles' captures accumulated in the buffer (clear was never called).
			expect(capture.messages().map((message) => message.text)).toEqual(['first', 'second'])
			capture.destroy()
		})

		it('skips interception after stop — a later write passes straight through to the stream', () => {
			const probe = createWriteProbe()
			process.stdout.write = probe.write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			capture.start()
			process.stdout.write('during')
			capture.stop()
			process.stdout.write('after') // restored original — not captured, lands on the stream
			expect(capture.messages().map((message) => message.text)).toEqual(['during'])
			expect(probe.texts).toEqual(['after']) // only the post-stop write reached the probe
			capture.destroy()
		})
	})

	describe('emitter hooks at construction', () => {
		it('wires initial on-hooks at construction (a capture listener fires)', () => {
			process.stdout.write = createWriteProbe().write
			const seen: string[] = []
			const capture = new ProcessCapture({
				levels: ['stdout'],
				on: { capture: (chunk) => seen.push(chunk.text) },
			})
			capture.start()
			process.stdout.write('hooked')
			capture.stop()
			expect(seen).toEqual(['hooked'])
			capture.destroy()
		})

		it('emits start and stop once each despite idempotent repeat calls', () => {
			process.stdout.write = createWriteProbe().write
			const capture = new ProcessCapture({ levels: ['stdout'] })
			const events = createRecorders<ProcessCaptureEventMap, 'start' | 'stop'>(capture.emitter, [
				'start',
				'stop',
			])
			capture.start()
			capture.start() // idempotent — no second start event
			capture.stop()
			capture.stop() // no-op — no second stop event
			expect(events.start.count).toBe(1)
			expect(events.stop.count).toBe(1)
			capture.destroy()
		})
	})
})
