import { describe, expect, it } from 'vitest'
import {
	ColorFixture,
	createBaseStyler,
	createColorRenderer,
	createFailure,
	createLogRecord,
	createNote,
	createRecordingRenderer,
	createRecordingSink,
	createStubWriter,
	createTestLogger,
	createTestManager,
	createTestReporter,
	createTokenRenderer,
	normalizeVisible,
	readFirstWrite,
	readFrames,
} from './setup.js'

// The control sequence introducer and the SGR reset, declared here rather than imported from the
// source under test, so each expectation below compares against a sequence this file owns.
const ESC = '\x1b['
const RESET = '\x1b[0m'

describe('createRecordingSink', () => {
	it('records each write as a (text, level) pair, in call order', () => {
		const sink = createRecordingSink()
		const written: ReadonlyArray<readonly [string, 'info' | 'warn' | undefined]> = [
			['first line', 'info'],
			['second line', 'warn'],
			['third line', undefined],
		]
		for (const [text, level] of written) sink.write(text, level)

		// A second route: rebuild the expected tuple list from the input array directly, rather
		// than reading it back through the sink under test, so the assertion cannot pass by
		// echoing whatever the sink happened to store.
		const expected = written.map(([text, level]) => [text, level])
		expect(sink.calls).toEqual(expected)
	})

	it('starts with no recorded calls', () => {
		const sink = createRecordingSink()
		expect(sink.calls).toEqual([])
	})

	it('gives every sink instance its own independent call list', () => {
		const first = createRecordingSink()
		const second = createRecordingSink()
		first.write('only on first', 'info')
		expect(first.calls).toEqual([['only on first', 'info']])
		expect(second.calls).toEqual([])
	})
})

describe('normalizeVisible', () => {
	it('strips the ANSI escapes a styled write carries', () => {
		expect(normalizeVisible(`${ESC}31mred${RESET}`)).toBe('red')
	})

	it('drops the leading carriage return of an animation frame', () => {
		expect(normalizeVisible('\r⠋ deploying')).toBe('⠋ deploying')
	})

	it('drops the trailing newline of a committed line', () => {
		expect(normalizeVisible('✔ connected\n')).toBe('✔ connected')
	})

	it('removes the frame carriage return, the escapes, and the newline together', () => {
		expect(normalizeVisible(`\r${ESC}32m✔ deployed${RESET}\n`)).toBe('✔ deployed')
	})

	it('returns plain unframed text unchanged', () => {
		expect(normalizeVisible('[1/3] uploading')).toBe('[1/3] uploading')
	})

	it('drops only the first carriage return and the final newline', () => {
		expect(normalizeVisible('\r\rtwo\n\n')).toBe('\rtwo\n')
	})
})

describe('createStubWriter', () => {
	it('returns a function producing the given label', () => {
		const writer = createStubWriter('warn')
		expect(writer()).toBe('warn')
	})

	it('gives each call its own distinct function reference', () => {
		const first = createStubWriter('log')
		const second = createStubWriter('log')
		expect(first).not.toBe(second)
	})
})

describe('createFailure', () => {
	it('throws the configured error instance when invoked', () => {
		const boom = new Error('boom')
		const fail = createFailure(boom)
		expect(fail).toThrow(boom)
	})
})

describe('createColorRenderer', () => {
	it('prefixes the foreground color and omits unset foregrounds', () => {
		const renderer = createColorRenderer()
		expect(renderer.render({ foreground: 'red', attributes: [] }, 'err')).toBe('<red>err')
		expect(renderer.render({ attributes: ['bold'] }, 'plain')).toBe('plain')
	})
})

describe('createTokenRenderer', () => {
	it('renders combined attributes and foreground tokens or passes text unchanged', () => {
		const renderer = createTokenRenderer()
		expect(renderer.render({ foreground: 'cyan', attributes: ['bold'] }, 'hi')).toBe(
			'[bold+cyan]hi',
		)
		expect(renderer.render({ attributes: [] }, 'plain')).toBe('plain')
	})
})

describe('ColorFixture', () => {
	it('exposes an own enumerable mutable foreground accessor and empty attributes', () => {
		const fixture = new ColorFixture('green')
		expect(Object.keys(fixture)).toContain('foreground')
		expect(fixture.foreground).toBe('green')
		expect(fixture.attributes).toStrictEqual([])
		fixture.foreground = 'blue'
		expect(fixture.foreground).toBe('blue')
	})
})

describe('createRecordingRenderer', () => {
	it('returns text unchanged while recording every style handed to it', () => {
		const renderer = createRecordingRenderer()
		const style = { foreground: 'yellow' as const, attributes: ['dim' as const] }
		expect(renderer.render(style, 'note')).toBe('note')
		expect(renderer.calls).toStrictEqual([style])
	})
})

describe('createBaseStyler', () => {
	it('creates an enabled styler that wraps text in ANSI escapes', () => {
		const styler = createBaseStyler()
		expect(styler.enabled).toBe(true)
		expect(styler.render({ foreground: 'red', attributes: [] }, 'hit')).toBe(`${ESC}31mhit${RESET}`)
	})
})

describe('readFrames', () => {
	it('strips leading carriage returns and trailing newlines from recorded writes', () => {
		const sink = createRecordingSink()
		sink.write('\rframe-1')
		sink.write('\rframe-2\n')
		expect(readFrames(sink)).toStrictEqual(['frame-1', 'frame-2'])
	})
})

describe('createNote', () => {
	it('constructs a minimal retention note with level and text', () => {
		expect(createNote('warn', 'careful')).toStrictEqual({ level: 'warn', text: 'careful' })
	})
})

describe('createTestReporter', () => {
	it('pairs a plain-text reporter with a recording sink at the requested width', () => {
		const { reporter, sink } = createTestReporter(20)
		reporter.line('hello')
		reporter.section('hdr')
		expect(readFirstWrite(sink)).toBe('hello')
		expect(sink.calls[1]?.[0].length).toBe(20)
	})
})

describe('readFirstWrite', () => {
	it('returns the first written string or empty string when unused', () => {
		const empty = createRecordingSink()
		expect(readFirstWrite(empty)).toBe('')
		empty.write('first', 'info')
		empty.write('second', 'info')
		expect(readFirstWrite(empty)).toBe('first')
	})
})

describe('createLogRecord', () => {
	it('fills default timestamp zero while preserving supplied fields', () => {
		expect(createLogRecord({ level: 'info', message: 'boot' })).toStrictEqual({
			time: 0,
			level: 'info',
			message: 'boot',
		})
		expect(
			createLogRecord({ level: 'error', message: 'down', time: 42, name: 'api' }),
		).toStrictEqual({ time: 42, level: 'error', message: 'down', name: 'api' })
	})
})

describe('createTestManager', () => {
	it('constructs a plain-text manager with the requested threshold and shared sink', () => {
		const { manager, sink } = createTestManager('warn')
		const child = manager.register('db')
		child.info('ignored')
		child.warn('slow')
		expect(sink.calls).toHaveLength(1)
		expect(readFirstWrite(sink)).toContain('slow')
	})
})

describe('createTestLogger', () => {
	it('constructs a plain-text logger honoring name, level, limit, and silent options', () => {
		const { logger, sink } = createTestLogger({
			name: 'auth',
			level: 'warn',
			limit: 1,
			silent: true,
		})
		logger.info('skip')
		logger.warn('first')
		logger.error('second')
		expect(sink.calls).toStrictEqual([])
		expect(logger.entries()).toHaveLength(1)
		expect(logger.entries()[0]?.name).toBe('auth')
	})
})

// Mutation control (recorded, not left in place): case "records each write as a (text, level)
// pair, in call order" was broken by changing `expected` to reorder the first two tuples, then
// the case failed at the `expect(sink.calls).toEqual(expected)` line with an array-order
// mismatch. The edit was reverted before this file was saved.
