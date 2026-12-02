import type { EmitterInterface } from '@orkestrel/emitter'
import type {
	ProgressEventMap,
	ProgressInterface,
	ProgressOptions,
	ProgressReport,
	SinkInterface,
	StylerInterface,
	Theme,
} from './types.js'
import { Emitter } from '@orkestrel/emitter'
import { DEFAULT_BAR_WIDTH, DEFAULT_THEME } from './constants.js'
import { createConsoleSink, createStyler } from './factories.js'
import { renderBar } from './helpers.js'

/**
 * Implements an update-driven, observable progress bar — {@link update} recomputes the bar through
 * {@link renderBar}, writes `\r` + bar to its {@link SinkInterface}, and emits the `{ current,
 * total }` on `update`. No self-timer, unlike {@link import('./Spinner.js').Spinner} — the caller
 * drives it.
 *
 * @remarks
 * The leading `\r` is what an overwrite-capable sink (the TTY sink) redraws on; a plain sink
 * degrades to a fresh, non-overwriting line — the line-overwrite is the sink's job. Universal —
 * the one {@link StylerInterface} + the one {@link SinkInterface}, no `node:*`, no
 * `process.stdout`.
 *
 * - **Update-driven.** Each {@link update} clamps `current` to `[0, total]`, renders the bar (filled
 *   to `current / total`, with the trailing `percent (current/total)` + message) through {@link renderBar},
 *   emits `update`, and writes `'\r' + bar`. Progress advances only when the caller reports it.
 * - **Outcome lines.** {@link succeed} renders a full bar (`current = total`) + message, terminated by
 *   a newline, emits a final `update` then `succeed`, and marks `succeeded`. {@link fail} renders the
 *   bar at its current fill + message + newline and routes to the sink's error stream (no `succeed` —
 *   the work did not finish). Both are terminal: a later {@link update} is ignored after `active` is false.
 * - **Bounded.** `current` is always clamped to `[0, total]`; {@link succeeded} reports whether
 *   {@link succeed} has run; {@link active} is `true` until a {@link succeed} / {@link fail}.
 * - **Lifecycle.** {@link destroy} destroys the emitter (there is no timer to clear).
 *
 * @example
 * ```ts
 * const progress = new Progress({ total: 100, message: 'downloading' })
 * progress.update(40) // ████████████░░░░░░░░░░░░░░░░░░ 40% (40/100) downloading
 * progress.update(80, 'almost there')
 * progress.succeed('done') // a full bar, committed with a newline
 * ```
 */
export class Progress implements ProgressInterface {
	// The push observation surface — owned, never inherited. The emitter isolates a listener
	// throw (routing it to the `error` handler), so a buggy `update` listener can never escape a report.
	readonly #emitter: Emitter<ProgressEventMap>
	readonly #total: number
	readonly #width: number
	readonly #fill: ProgressOptions['fill']
	readonly #empty: ProgressOptions['empty']
	readonly #sink: SinkInterface
	readonly #styler: StylerInterface
	readonly #theme: Theme
	#message: string
	#current = 0
	#active = true
	#succeeded = false

	constructor(options: ProgressOptions) {
		this.#emitter = new Emitter<ProgressEventMap>({
			...(options.on !== undefined ? { on: options.on } : {}),
			...(options.error !== undefined ? { error: options.error } : {}),
		})
		this.#total = options.total
		this.#width = options.width ?? DEFAULT_BAR_WIDTH
		this.#fill = options.fill
		this.#empty = options.empty
		this.#sink = options.sink ?? createConsoleSink()
		this.#styler = options.styler ?? createStyler()
		this.#theme = options.theme ?? DEFAULT_THEME
		this.#message = options.message ?? ''
	}

	get emitter(): EmitterInterface<ProgressEventMap> {
		return this.#emitter
	}

	get active(): boolean {
		return this.#active
	}

	get succeeded(): boolean {
		return this.#succeeded
	}

	get current(): number {
		return this.#current
	}

	get total(): number {
		return this.#total
	}

	update(current: number, message?: string): void {
		// Terminal bars ignore further updates — a succeed()/fail() has committed the final line.
		if (!this.#active) return
		this.#advance(current, message)
		this.#paint(false)
	}

	succeed(message?: string): void {
		if (!this.#active) return
		// Finish full — drive to `total`, commit the line, then signal the successful outcome.
		this.#advance(this.#total, message)
		this.#active = false
		this.#succeeded = true
		this.#paint(true)
		this.#emitter.emit('succeed')
	}

	fail(message?: string): void {
		if (!this.#active) return
		// Finish at the current fill (the work stopped short) — commit to the error stream, no succeed.
		// #advance emits a final `update` at the current fill (identical current/total), same as succeed().
		this.#advance(this.#current, message)
		this.#active = false
		this.#paint(true, 'error')
	}

	destroy(): void {
		this.#emitter.destroy()
	}

	// Clamp `current` into [0, total], adopt the optional message, and emit the `update` progress —
	// the shared state-advance behind update()/succeed(). The clamp keeps `current`
	// bounded regardless of the value the caller reports (an overrun saturates, a negative floors).
	#advance(current: number, message?: string): void {
		this.#current = Math.max(0, Math.min(this.#total, current))
		if (message !== undefined) this.#message = message
		const report: ProgressReport = { current: this.#current, total: this.#total }
		this.#emitter.emit('update', report)
	}

	// Render the bar at the current state and write `\r` + bar to the sink — the leading `\r` an
	// overwrite-capable sink redraws on. `final` appends a newline that commits the line (a finished
	// bar is not overwritten); `level` routes a fail() write to the error stream. The single render
	// path shared by update()/succeed()/fail().
	#paint(final: boolean, level?: 'error'): void {
		const bar = renderBar({
			current: this.#current,
			total: this.#total,
			width: this.#width,
			...(this.#fill === undefined ? {} : { fill: this.#fill }),
			...(this.#empty === undefined ? {} : { empty: this.#empty }),
			styler: this.#styler,
			style: this.#theme.accent,
		})
		const line = this.#message === '' ? bar : `${bar} ${this.#message}`
		this.#sink.write(`\r${line}${final ? '\n' : ''}`, level)
	}
}
