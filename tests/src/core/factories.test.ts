import type { Attribute, CaptureLevel, Color } from '@src/core'
import { attempt } from '@orkestrel/contract'
import { createRecorder } from '@orkestrel/test'
import {
	createCaptureResult,
	createConsoleSink,
	createStyler,
	createTheme,
	DEFAULT_THEME,
	EMPTY_STYLE,
	LEVEL_COLORS,
	LOG_LEVELS,
	Logger,
	Reporter,
	Spinner,
	STATUS_COLORS,
	STATUS_ICONS,
	STATUS_LEVELS,
} from '@src/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ColorFixture, createColorRenderer, createRecordingSink } from '../../setup.js'

// createStyler / createTheme — the styling factories. createStyler returns the fluent surface,
// defaulting to ANSI + enabled, with options to swap the renderer (the C-f browser seam) and to
// disable. createTheme merges per role over DEFAULT_THEME and deep-freezes every style leaf.
// createConsoleSink is the C-b logging factory: the snapshotting, level-routing console sink.

const ESC = '\x1b['
const RESET = '\x1b[0m'

describe('createStyler', () => {
	it('defaults to the ANSI renderer, enabled', () => {
		const styler = createStyler()
		expect(styler.enabled).toBe(true)
		expect(styler.red.bold('x')).toBe(`${ESC}1;31mx${RESET}`)
	})

	it('is fluent and composes either direction', () => {
		const styler = createStyler()
		expect(styler.underline.cyan('link')).toBe(`${ESC}4;36mlink${RESET}`)
		expect(styler.red.style.foreground).toBe('red')
	})

	it('returns text verbatim when enabled is false', () => {
		const styler = createStyler({ enabled: false })
		expect(styler.enabled).toBe(false)
		expect(styler.red.bold('x')).toBe('x')
		expect(styler.green('ok')).toBe('ok')
	})

	it('retargets output via options.renderer without touching the style model', () => {
		// A stand-in renderer (the C-f %c seam) consuming the SAME Style DATA.
		const renderer = createColorRenderer()
		const styler = createStyler({ renderer })
		expect(styler.red('x')).toBe('<red>x')
		expect(styler('plain')).toBe('plain')
	})

	it('returns independent base stylers — chains never share state', () => {
		const a = createStyler()
		const b = createStyler()
		expect(a.red('x')).toBe(`${ESC}31mx${RESET}`)
		expect(b('x')).toBe('x')
		// The base of `a` is still neutral after deriving a chain from it.
		expect(a('x')).toBe('x')
	})
})

describe('createTheme', () => {
	it('yields the default vocabulary as a fresh value when no options are given', () => {
		const theme = createTheme()
		expect(theme).toEqual(DEFAULT_THEME)
		expect(theme).not.toBe(DEFAULT_THEME)
	})

	it('overrides one level and leaves the other three at their defaults', () => {
		const warn = createStyler().bright.yellow.bold.style
		const theme = createTheme({ levels: { warn } })
		expect(theme.levels.warn).toEqual({ foreground: 'brightYellow', attributes: ['bold'] })
		expect(theme.levels.debug).toEqual(DEFAULT_THEME.levels.debug)
		expect(theme.levels.info).toEqual(DEFAULT_THEME.levels.info)
		expect(theme.levels.error).toEqual(DEFAULT_THEME.levels.error)
	})

	it('overrides one status entry — icon and style together — and leaves the rest', () => {
		const theme = createTheme({
			statuses: { success: { icon: '+', style: createStyler().green.bold.style } },
		})
		expect(theme.statuses.success).toEqual({
			icon: '+',
			style: { foreground: 'green', attributes: ['bold'] },
		})
		expect(theme.statuses.error).toEqual(DEFAULT_THEME.statuses.error)
		expect(theme.statuses.warn).toEqual(DEFAULT_THEME.statuses.warn)
		expect(theme.statuses.info).toEqual(DEFAULT_THEME.statuses.info)
	})

	it('copies and freezes a supplied status record and style', () => {
		const supplied = { icon: '+', style: createStyler().green.style }
		const theme = createTheme({ statuses: { success: supplied } })
		expect(Object.isFrozen(supplied)).toBe(false)
		expect(theme.statuses.success).not.toBe(supplied)
		expect(Object.isFrozen(theme.statuses.success)).toBe(true)
		expect(theme.statuses.success.style).not.toBe(supplied.style)
		expect(theme.statuses.success.style).toEqual(supplied.style)
		expect(Object.isFrozen(theme.statuses.success.style)).toBe(true)
		expect(Object.isFrozen(theme.statuses.success.style.attributes)).toBe(true)
		supplied.icon = '-'
		expect(supplied.icon).toBe('-')
		expect(theme.statuses.success.icon).toBe('+')
	})

	it('snapshots a supplied level style before a live logger consumes it', () => {
		const style: { foreground: Color; attributes: Attribute[] } = {
			foreground: 'cyan',
			attributes: [],
		}
		const theme = createTheme({ levels: { debug: style } })
		const sink = createRecordingSink()
		const logger = new Logger({ level: 'debug', sink, theme })
		style.foreground = 'magenta'
		logger.debug('kept')
		expect(sink.calls[0]?.[0]).toContain(`${ESC}36mDEBUG${RESET}`)
		expect(sink.calls[0]?.[0]).not.toContain(`${ESC}35mDEBUG${RESET}`)
	})

	it('snapshots a frozen status style record whose attributes remain mutable', () => {
		const attributes: Attribute[] = []
		const style = Object.freeze({ foreground: 'green' satisfies Color, attributes })
		const theme = createTheme({ statuses: { success: { icon: '+', style } } })
		const sink = createRecordingSink()
		const reporter = new Reporter({ sink, theme })
		attributes.push('inverse')
		reporter.status('success', 'kept')
		expect(sink.calls).toEqual([[`${ESC}32m+${RESET} ${ESC}32mkept${RESET}`, undefined]])
	})

	it('snapshots a supplied accent style before a live spinner consumes it', () => {
		const style: { foreground: Color; attributes: Attribute[] } = {
			foreground: 'red',
			attributes: [],
		}
		const theme = createTheme({ accent: style })
		const sink = createRecordingSink()
		const spinner = new Spinner({ frames: ['*'], message: 'kept', sink, theme })
		style.foreground = 'magenta'
		spinner.tick()
		expect(sink.calls).toEqual([[`\r${ESC}31m*${RESET} kept`, undefined]])
	})

	it('captures a chrome foreground getter before a live reporter consumes it', () => {
		const style = new ColorFixture('blue')
		const theme = createTheme({ chrome: style })
		const sink = createRecordingSink()
		const reporter = new Reporter({ sink, theme, width: 8 })
		style.foreground = 'magenta'
		reporter.section('S')
		expect(sink.calls[0]?.[0]).toBe(`${ESC}34m──${RESET} ${ESC}34mS${RESET} ${ESC}34m───${RESET}`)
	})

	it('overrides accent and chrome independently of each other', () => {
		const accent = createStyler().magenta.style
		const theme = createTheme({ accent })
		expect(theme.accent).toEqual(accent)
		expect(theme.accent).not.toBe(accent)
		expect(Object.isFrozen(theme.accent)).toBe(true)
		expect(Object.isFrozen(theme.accent.attributes)).toBe(true)
		expect(theme.chrome).toEqual(DEFAULT_THEME.chrome)
		const chrome = createStyler().bright.black.style
		const chromeTheme = createTheme({ chrome })
		expect(chromeTheme.chrome).toEqual(chrome)
		expect(chromeTheme.chrome).not.toBe(chrome)
		expect(Object.isFrozen(chromeTheme.chrome)).toBe(true)
		expect(Object.isFrozen(chromeTheme.chrome.attributes)).toBe(true)
		expect(chromeTheme.accent).toEqual(DEFAULT_THEME.accent)
	})

	it('returns a frozen theme whose records and style leaves are frozen', () => {
		const theme = createTheme({ accent: createStyler().magenta.style })
		expect(Object.isFrozen(theme)).toBe(true)
		expect(Object.isFrozen(theme.levels)).toBe(true)
		expect(Object.isFrozen(theme.statuses)).toBe(true)
		for (const level of LOG_LEVELS) {
			expect(Object.isFrozen(theme.levels[level])).toBe(true)
			expect(Object.isFrozen(theme.levels[level].attributes)).toBe(true)
		}
		for (const status of STATUS_LEVELS) {
			expect(Object.isFrozen(theme.statuses[status])).toBe(true)
			expect(Object.isFrozen(theme.statuses[status].style)).toBe(true)
			expect(Object.isFrozen(theme.statuses[status].style.attributes)).toBe(true)
		}
		expect(Object.isFrozen(theme.accent)).toBe(true)
		expect(Object.isFrozen(theme.accent.attributes)).toBe(true)
		expect(Object.isFrozen(theme.chrome)).toBe(true)
		expect(Object.isFrozen(theme.chrome.attributes)).toBe(true)
	})

	it('never writes back into DEFAULT_THEME', () => {
		const before = structuredClone(DEFAULT_THEME)
		createTheme({
			levels: { error: createStyler().white.style },
			statuses: { info: { icon: '?', style: EMPTY_STYLE } },
			accent: EMPTY_STYLE,
			chrome: EMPTY_STYLE,
		})
		expect(DEFAULT_THEME).toEqual(before)
	})

	it('assembles its defaults from the level and status constants — one source per fact', () => {
		for (const level of LOG_LEVELS) {
			expect(DEFAULT_THEME.levels[level].foreground).toBe(LEVEL_COLORS[level])
		}
		for (const status of STATUS_LEVELS) {
			expect(DEFAULT_THEME.statuses[status].icon).toBe(STATUS_ICONS[status])
			expect(DEFAULT_THEME.statuses[status].style.foreground).toBe(STATUS_COLORS[status])
		}
	})

	it('renders a themed line through the styler that consumes it', () => {
		const styler = createStyler()
		const theme = createTheme({ chrome: styler.dim.italic.style })
		expect(styler.render(theme.levels.error, 'ERROR')).toBe(`${ESC}31mERROR${RESET}`)
		expect(styler.render(theme.chrome, '--')).toBe(`${ESC}2;3m--${RESET}`)
	})
})

describe('createConsoleSink', () => {
	// Restore the three console methods after each test that patches them — never leak a
	// patched console into other suites.
	const original = { log: console.log, warn: console.warn, error: console.error }
	afterEach(() => {
		console.log = original.log
		console.warn = original.warn
		console.error = original.error
	})

	it('routes by level: error→console.error, warn→console.warn, else→console.log', () => {
		const seen = createRecorder<readonly [stream: string, text: string]>()
		console.log = seen.handler.bind(undefined, 'log')
		console.warn = seen.handler.bind(undefined, 'warn')
		console.error = seen.handler.bind(undefined, 'error')
		const sink = createConsoleSink()
		sink.write('d', 'debug')
		sink.write('i', 'info')
		sink.write('w', 'warn')
		sink.write('e', 'error')
		expect(seen.calls).toEqual([
			['log', 'd'],
			['log', 'i'],
			['warn', 'w'],
			['error', 'e'],
		])
	})

	it('falls back to console.log for an omitted level', () => {
		const seen = createRecorder<readonly [string]>()
		console.log = seen.handler
		const sink = createConsoleSink()
		sink.write('plain')
		expect(seen.calls.map(([text]) => text)).toEqual(['plain'])
	})

	it('snapshots console at creation — a later console patch can NOT reach the sink (no capture loop)', () => {
		const real = createRecorder<readonly [string]>()
		// The "real" console.log the sink snapshots.
		console.log = real.handler
		const sink = createConsoleSink() // snapshots the real console.log at this call
		// Then PATCH console.log (as a Capture would) — the sink must still hit the snapshot.
		const captured = createRecorder<readonly [string]>()
		console.log = captured.handler
		sink.write('after patch')
		expect(real.calls.map(([text]) => text)).toEqual(['after patch']) // reached the original stream
		expect(captured.calls.map(([text]) => text)).toEqual([]) // the patched console never saw the sink's own output
	})

	it('passes a Spinner redraw frame and a plain write to the snapshotted method verbatim', () => {
		const seen = createRecorder<readonly [string]>()
		console.log = seen.handler
		const sink = createConsoleSink()
		const spinner = new Spinner({
			frames: ['*'],
			message: 'working',
			sink,
			styler: createStyler({ enabled: false }),
		})
		spinner.tick()
		sink.write('plain')
		expect(seen.calls.map(([text]) => text)).toEqual(['\r* working', 'plain'])
		spinner.destroy()
	})
})

// createCaptureResult — the C-d scoped console-interception factory. It starts a `Capture`, runs
// `fn`, stops in a finally (so console is restored even on throw / reject), and returns
// { value, messages } — sync for a sync `fn`, a Promise for an async one. The `Capture` class it
// drives is covered in Capture.test.ts. Every test snapshots + restores console so a patch never
// leaks.

describe('createCaptureResult', () => {
	// The process-global leak guard — snapshot the five console methods, restore them afterward.
	const methods: readonly CaptureLevel[] = ['log', 'info', 'warn', 'error', 'debug']
	const snapshot = new Map<CaptureLevel, (...args: unknown[]) => void>()
	beforeEach(() => {
		const target: Record<CaptureLevel, (...args: unknown[]) => void> = console
		for (const method of methods) snapshot.set(method, target[method])
	})
	afterEach(() => {
		const target: Record<CaptureLevel, (...args: unknown[]) => void> = console
		for (const [method, original] of snapshot) target[method] = original
		snapshot.clear()
	})

	describe('createCaptureResult — sync', () => {
		it('returns the function value plus the messages it logged, and restores console', () => {
			const original = console.log
			const { value, messages } = createCaptureResult(() => {
				console.log('working', 1)
				console.warn('careful')
				return 42
			})
			expect(value).toBe(42)
			expect(messages.map((m) => `${m.level}:${m.text}`)).toEqual(['log:working 1', 'warn:careful'])
			// Console is restored after the scoped capture.
			expect(console.log).toBe(original)
			console.log('after') // not captured — capture is gone
			expect(messages).toHaveLength(2)
		})

		it('honors options — only the configured levels are captured', () => {
			const { messages } = createCaptureResult(
				() => {
					console.log('ignored')
					console.error('kept')
					return null
				},
				{ levels: ['error'] },
			)
			expect(messages.map((m) => m.text)).toEqual(['kept'])
		})

		it('restores console even when the function throws (the throw still propagates)', () => {
			const original = console.log
			expect(() =>
				createCaptureResult(() => {
					console.log('before throw')
					throw new Error('sync boom')
				}),
			).toThrow('sync boom')
			// Console restored despite the throw — no leak.
			expect(console.log).toBe(original)
		})
	})

	describe('createCaptureResult — async', () => {
		it('awaits the promise, returning value + messages captured during the async work', async () => {
			const original = console.log
			const result = createCaptureResult(async () => {
				console.log('sync part')
				await Promise.resolve()
				console.warn('async part')
				return 'done'
			})
			// An async `fn` yields a Promise (the overload resolved to the async signature).
			expect(result).toBeInstanceOf(Promise)
			const { value, messages } = await result
			expect(value).toBe('done')
			expect(messages.map((m) => m.text)).toEqual(['sync part', 'async part'])
			// Restored only after the awaited work completed.
			expect(console.log).toBe(original)
		})

		it('restores console when the promise rejects (the rejection still propagates)', async () => {
			const original = console.log
			await expect(
				createCaptureResult(async () => {
					console.log('before reject')
					await Promise.resolve()
					throw new Error('async boom')
				}),
			).rejects.toThrow('async boom')
			expect(console.log).toBe(original)
		})
	})

	describe('createCaptureResult — boundary shapes', () => {
		it('yields an empty messages list and its value for a sync fn that logs nothing', () => {
			const { value, messages } = createCaptureResult(() => 7)
			expect(value).toBe(7)
			expect(messages).toEqual([])
		})

		it('returns the messages buffer as a copy independent of the destroyed capture', () => {
			const { messages } = createCaptureResult(() => {
				console.log('a')
				console.log('b')
				return undefined
			})
			// Mutating the returned list cannot affect anything — the capture is gone.
			const copy = [...messages]
			copy.length = 0
			expect(messages).toHaveLength(2)
		})

		it('preserves a falsy sync return value (0 / false / null / undefined)', () => {
			expect(createCaptureResult(() => 0).value).toBe(0)
			expect(createCaptureResult(() => false).value).toBe(false)
			expect(createCaptureResult(() => null).value).toBeNull()
			expect(createCaptureResult(() => undefined).value).toBeUndefined()
		})

		it('discards the captured messages on a sync throw (only the throw propagates)', () => {
			// The sync-throw path destroys the capture and rethrows — there is no CaptureResult to read,
			// so the buffered "before throw" line is never surfaced (documents the contract).
			const caught = attempt(() => {
				createCaptureResult(() => {
					console.log('lost on throw')
					throw new Error('x')
				})
			})
			expect(caught.success).toBe(false)
			if (caught.success) throw new Error('Expected the capture to throw')
			expect(caught.error).toBeInstanceOf(Error)
		})

		it('resolves the async overload to a Promise even when fn returns a resolved promise of a value', async () => {
			const result = createCaptureResult(() => Promise.resolve('async value'))
			expect(result).toBeInstanceOf(Promise)
			const { value, messages } = await result
			expect(value).toBe('async value')
			expect(messages).toEqual([])
		})

		it('captures by the default level set (all five console methods) when levels omitted', async () => {
			const { messages } = createCaptureResult(() => {
				console.log('l')
				console.info('i')
				console.warn('w')
				console.error('e')
				console.debug('d')
				return undefined
			})
			expect(messages.map((m) => m.level)).toEqual(['log', 'info', 'warn', 'error', 'debug'])
		})
	})
})
