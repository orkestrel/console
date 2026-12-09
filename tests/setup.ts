// Base test setup — environment-agnostic helpers loaded first by every Vitest project
// (`setupFiles[0]`). Keep this file free of `node:*` and of `document` / `window`: node-only
// helpers live in `setupServer.ts`, DOM-only helpers live in `setupBrowser.ts`.

import type {
	Attribute,
	Color,
	LogLevel,
	LogRecord,
	LoggerInterface,
	ReporterInterface,
	SinkInterface,
	Style,
	RendererInterface,
} from '@src/core'
import { createRecorder } from '@orkestrel/test'
import { createStyler, Logger, LoggerManager, Reporter, strip, StylerEngine } from '@src/core'

/**
 * Records each `(text, level)` a real {@link import('@src/core').SinkInterface}'s `write`
 * receives, exposed as the `calls` tuple list. The shared form of
 * the per-file copy the console tests (`Logger` / `Spinner` / `Reporter` / `LoggerManager` /
 * `Progress` / `Capture`) each drove their sink-seam through: a real sink, NOT a
 * behaviour mock, so an assertion reads the genuine writes. `SinkInterface` / `LogLevel` are pure
 * `@src/core` types (env-agnostic), so it lives in the shared setup.
 */
export interface RecordingSinkInterface extends SinkInterface {
	/** Each `write` call's `(text, level)`, in order — the sink's recorded output. */
	readonly calls: ReadonlyArray<readonly [text: string, level: LogLevel | undefined]>
}

/**
 * Creates a {@link RecordingSinkInterface} — a real `SinkInterface` built on {@link createRecorder}
 * whose `write(text, level?)` records the pair into `calls`, for asserting exactly what a console
 * entity wrote to its sink (and at which level) without a behaviour mock.
 *
 * @returns A sink whose `write` records each `(text, level)` into `calls`
 */
export function createRecordingSink(): RecordingSinkInterface {
	const recorder = createRecorder<readonly [text: string, level: LogLevel | undefined]>()
	return {
		get calls() {
			return recorder.calls
		},
		write(text: string, level?: LogLevel): void {
			recorder.handler(text, level)
		},
	}
}

/**
 * Reduces one recorded write to the text a terminal shows — ANSI stripped through
 * {@link import('@src/core').strip}, the leading `\r` of an animation frame and the trailing
 * newline of a committed line removed. The shared form of the `strip(text).replace(/^\r/, '')`
 * chain the console suites repeat, so an assertion reads the bytes a reader would see rather than
 * the framing the sink seam carries. `strip` is a pure `@src/core` helper, so this stays
 * host-independent.
 *
 * @param text - One recorded sink write, exactly as the entity wrote it
 * @returns That write's visible text
 */
export function normalizeVisible(text: string): string {
	return strip(text).replace(/^\r/, '').replace(/\n$/, '')
}

/**
 * Returns a zero-argument stand-in producing `label` — a distinct, referentially stable function
 * value for a test proving a lookup returns the identical reference it was given rather than a
 * copy.
 *
 * @param label - The string the returned function produces
 * @returns A function taking no arguments and returning `label`
 */
export function createStubWriter(label: string): () => string {
	return () => label
}

/** Returns a callback that throws the supplied error. */
export function createFailure(error: unknown): () => never {
	return () => {
		throw error
	}
}

/** Creates a renderer that writes the foreground as a text prefix. */
export function createColorRenderer(): RendererInterface {
	return {
		render(style: Style, text: string): string {
			return style.foreground === undefined ? text : `<${style.foreground}>${text}`
		},
	}
}

/** Creates a renderer that writes the attributes and foreground as a text prefix. */
export function createTokenRenderer(): RendererInterface {
	return {
		render(style: Style, text: string): string {
			const parts = [...style.attributes, style.foreground].filter((part) => part !== undefined)
			return parts.length === 0 ? text : `[${parts.join('+')}]${text}`
		},
	}
}

/** Holds a mutable foreground behind an own enumerable accessor for snapshot proofs. */
export class ColorFixture {
	#foreground: Color
	declare foreground: Color
	readonly attributes = []

	constructor(foreground: Color) {
		this.#foreground = foreground
		// An own enumerable accessor, as an object literal's getter is, so a spread reads it once.
		Object.defineProperty(this, 'foreground', {
			enumerable: true,
			get: () => this.#foreground,
			set: (value: Color) => {
				this.#foreground = value
			},
		})
	}
}

/** Holds counting, toggling style accessors for single-read door proofs. */
export class TogglingStyleFixture {
	readonly counts = { foreground: 0, background: 0, attributes: 0 }
	readonly style: Record<string, unknown> = {}

	constructor() {
		Object.defineProperties(this.style, {
			foreground: {
				enumerable: true,
				get: () => {
					this.counts.foreground += 1
					return this.counts.foreground === 1 ? 'red' : 'invalid-color'
				},
			},
			background: {
				enumerable: true,
				get: () => {
					this.counts.background += 1
					return this.counts.background === 1 ? 'blue' : 'invalid-bg'
				},
			},
			attributes: {
				enumerable: true,
				get: () => {
					this.counts.attributes += 1
					return this.counts.attributes === 1 ? ['bold'] : ['not-an-attribute']
				},
			},
		})
	}
}

/** Holds a counting, toggling attributes accessor for single-read `freezeStyle` proofs. */
export class AttributesFixture implements Style {
	readonly foreground: Color = 'red'
	declare readonly attributes: readonly Attribute[]
	#reads = 0

	constructor() {
		const first: readonly Attribute[] = ['bold']
		const second: readonly Attribute[] = ['italic']
		Object.defineProperty(this, 'attributes', {
			enumerable: true,
			get: () => {
				this.#reads += 1
				return this.#reads === 1 ? first : second
			},
		})
	}

	get reads(): number {
		return this.#reads
	}
}

/** Creates a record whose `foreground` getter throws the supplied error. */
export function createThrowingStyle(error: unknown): Record<string, unknown> {
	const value: Record<string, unknown> = {}
	Object.defineProperty(value, 'foreground', {
		enumerable: true,
		get: createFailure(error),
	})
	return value
}

/** Creates an array whose first element getter throws the supplied error. */
export function createThrowingAttributes(error: unknown): unknown[] {
	const value: unknown[] = []
	Object.defineProperty(value, 0, {
		enumerable: true,
		get: createFailure(error),
	})
	value.length = 1
	return value
}

/** Holds a minimal retention record pairing a level and text. */
export interface Note {
	readonly level: 'warn' | 'error'
	readonly text: string
}

/** Creates a renderer that returns text unchanged while recording every style handed to it. */
export function createRecordingRenderer(): RendererInterface & {
	readonly calls: readonly Style[]
} {
	const calls: Style[] = []
	return {
		get calls() {
			return calls
		},
		render(style: Style, text: string): string {
			calls.push(style)
			return text
		},
	}
}

/** Creates an enabled base `StylerEngine` backed by the default `ANSIRenderer`. */
export function createBaseStyler(): StylerEngine {
	return new StylerEngine()
}

/** Extracts each recorded sink write with its leading `\r` and trailing `\n` removed. */
export function readFrames(sink: RecordingSinkInterface): readonly string[] {
	return sink.calls.map(([text]) => text.replace(/^\r/, '').replace(/\n$/, ''))
}

/** Creates a minimal {@link Note} retention fixture. */
export function createNote(level: Note['level'], text: string): Note {
	return { level, text }
}

/** Creates a deterministic plain-text {@link ReporterInterface} paired with a recording sink. */
export function createTestReporter(width = 12): {
	reporter: ReporterInterface
	sink: ReturnType<typeof createRecordingSink>
} {
	const sink = createRecordingSink()
	const reporter = new Reporter({ sink, styler: createStyler({ enabled: false }), width })
	return { reporter, sink }
}

/** Returns the first line recorded by a {@link RecordingSinkInterface}, or empty string when none exists. */
export function readFirstWrite(sink: ReturnType<typeof createRecordingSink>): string {
	return sink.calls[0]?.[0] ?? ''
}

/** Creates a {@link LogRecord} fixture defaulting `time` to `0`. */
export function createLogRecord(
	partial: Partial<LogRecord> & Pick<LogRecord, 'level' | 'message'>,
): LogRecord {
	return { time: 0, ...partial }
}

/** Creates a deterministic plain-text {@link LoggerManager} paired with a shared recording sink. */
export function createTestManager(level: LogLevel = 'debug'): {
	manager: LoggerManager
	sink: ReturnType<typeof createRecordingSink>
} {
	const sink = createRecordingSink()
	const manager = new LoggerManager({ level, sink, styler: createStyler({ enabled: false }) })
	return { manager, sink }
}

/** Creates a deterministic plain-text {@link LoggerInterface} paired with a recording sink. */
export function createTestLogger(
	options?: Partial<{ level: LogLevel; name: string; limit: number; silent: boolean }>,
): { logger: LoggerInterface; sink: ReturnType<typeof createRecordingSink> } {
	const sink = createRecordingSink()
	const logger = new Logger({
		level: options?.level ?? 'debug',
		styler: createStyler({ enabled: false }),
		sink,
		...(options?.name === undefined ? {} : { name: options.name }),
		...(options?.limit === undefined ? {} : { limit: options.limit }),
		...(options?.silent === undefined ? {} : { silent: options.silent }),
	})
	return { logger, sink }
}
