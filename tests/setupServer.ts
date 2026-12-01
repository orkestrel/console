// Server-test setup — node-only helpers, loaded after `setup.ts` for the node
// `src:server` / `app:server` test projects. `node:fs` / `node:path` imports belong
// here, never in `setup.ts`, which browser projects also load. Anchor every path to
// `WORKSPACE_ROOT` so the runner's cwd never matters.

import type { Progress, Spinner } from '@src/core'
import type { StreamTargetInterface } from '@src/server'
import type { Matrix, MatrixSubject, MatrixValue, RecorderInterface } from '@orkestrel/test'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectMatrixSamples, createRecorder, readMatrixCheck, resolveRoot } from '@orkestrel/test'

// Absolute path to the repository root. `resolveRoot` resolves this file's own URL to the
// directory one above `tests/`; the readers below take a path string, so it is converted once here.
export const WORKSPACE_ROOT = fileURLToPath(resolveRoot(import.meta))

// Read one repo-relative text file, anchored to the workspace root.
export function readRepoFile(relativePath: string): string {
	return readFileSync(join(WORKSPACE_ROOT, relativePath), 'utf8')
}

// Whether a repo-relative path exists.
export function fileExists(relativePath: string): boolean {
	return existsSync(join(WORKSPACE_ROOT, relativePath))
}

/**
 * Fakes a {@link StreamTargetInterface} for the server console — a stand-in `process.stdout` /
 * `process.stderr` with a recorded `write`, so a `createServerSink` test drives the isTTY /
 * strip / routing paths WITHOUT touching the real process streams — a reusable server fixture
 * lives in setup. The recorder captures every written string; `isTTY` and
 * `columns` are fixed at construction so a test can exercise the TTY (ANSI verbatim) and
 * non-TTY (ANSI stripped) branches deterministically.
 *
 * @param options - `isTTY` (default `false` — a piped stream) and `columns` (a TTY width, omitted
 *   when not a TTY). `write` always returns `true` (no simulated backpressure unless overridden by
 *   a caller building its own target).
 * @returns The `target` (pass as `stdout` / `stderr` / a process-stream stand-in) plus its `writes`
 *   recorder (`writes.calls` is the list of `[text]` tuples written, `writes.count` the tally).
 */
export function createStreamTarget(options?: { isTTY?: boolean; columns?: number }): {
	readonly target: StreamTargetInterface
	readonly writes: RecorderInterface<readonly [text: string]>
} {
	const writes = createRecorder<readonly [text: string]>()
	return {
		target: {
			write(text: string): boolean {
				writes.handler(text)
				return true
			},
			isTTY: options?.isTTY ?? false,
			...(options?.columns !== undefined ? { columns: options.columns } : {}),
		},
		writes,
	}
}

/**
 * Records each raw `process.stdout.write` / `process.stderr.write` chunk as text and returns a
 * configurable backpressure boolean — a function assignable to the Node stream `write` slot (so a
 * test can `process.stdout.write = probe.write` with no `as`).
 * The `ProcessCapture` test installs one as the "current" write BEFORE starting the capture, so
 * the capture's snapshot-original (and any mirror replay) lands HERE instead of the real terminal —
 * keeping the suite output-clean and the mirror assertion deterministic.
 *
 * @param backpressure - The boolean each `write` returns (default `true` — buffer not full); set
 *   `false` to drive the capture's backpressure-passthrough assertion.
 * @returns The `write` (assign it to a process stream) plus `texts` — the list of chunks written,
 *   each coerced to a string (a Buffer / Uint8Array decoded utf-8), in order.
 */
export function createWriteProbe(backpressure = true): {
	readonly write: NodeJS.WriteStream['write']
	readonly texts: readonly string[]
} {
	const texts: string[] = []
	return {
		write(chunk: string | Uint8Array): boolean {
			texts.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
			return backpressure
		},
		texts,
	}
}

// The completion-callback shape a Node `process.*.write` accepts as its last argument.
export type WriteCallback = (error?: Error | null) => void

/**
 * Records each chunk's decoded text AND the encoding it was handed, and INVOKES the completion
 * callback (in whichever Node overload position it arrives —
 * `write(chunk, cb)` or `write(chunk, encoding, cb)`) — an OVERLOAD-AWARE recording stand-in for a
 * raw `process.*.write`, beyond the chunk-only `createWriteProbe`. A `ProcessCapture` test installs
 * it as the current `process.stdout.write` / `process.stderr.write` BEFORE `start()` so the capture's
 * snapshot-original (and any mirror replay) lands here — proving the wrapper honors the encoding,
 * fires the callback, and propagates backpressure, the Node write-overload branching the
 * chunk-only probe cannot observe.
 *
 * @param backpressure - The boolean each `write` returns (default `true` — buffer not full).
 * @returns The `write` (assign it to a process stream), `texts` (each chunk decoded to a string, in
 *   order), `encodings` (the encoding argument recorded per call, `undefined` where the 2nd
 *   argument was the callback instead), and `callbacks` (the tally of completion callbacks
 *   invoked).
 */
export function createOverloadProbe(backpressure = true): {
	readonly write: NodeJS.WriteStream['write']
	readonly texts: readonly string[]
	readonly encodings: ReadonlyArray<string | undefined>
	readonly callbacks: number
} {
	const texts: string[] = []
	const encodings: Array<string | undefined> = []
	const callbacks = createRecorder<readonly [WriteCallback]>()
	return {
		write(
			chunk: string | Uint8Array,
			encoding?: BufferEncoding | WriteCallback,
			callback?: WriteCallback,
		): boolean {
			texts.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
			// The 2nd arg is the encoding only when it is a string; a function there is the callback.
			encodings.push(typeof encoding === 'string' ? encoding : undefined)
			const done = typeof encoding === 'function' ? encoding : callback
			if (done !== undefined) {
				callbacks.handler(done)
				done()
			}
			return backpressure
		},
		get texts() {
			return texts
		},
		get encodings() {
			return encodings
		},
		get callbacks() {
			return callbacks.count
		},
	}
}

/** Records writes while exposing mutable terminal facts through getters. */
export class StreamFixture implements StreamTargetInterface {
	#columns = 100
	#tty = true
	readonly writes = createRecorder<readonly [string]>()

	get columns(): number {
		return this.#columns
	}

	set columns(value: number) {
		this.#columns = value
	}

	get isTTY(): boolean {
		return this.#tty
	}

	set isTTY(value: boolean) {
		this.#tty = value
	}

	write(text: string): boolean {
		this.writes.handler(text)
		return true
	}
}

/** Verifies ConsoleError branding across ESM, CJS, and copied installed packages. */
export const CONSOLE_ERROR_BRAND_SOURCE = `import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as imported from '@orkestrel/console'
const require = createRequire(import.meta.url)
const required = require('@orkestrel/console')
const installed = dirname(require.resolve('@orkestrel/console/package.json'))
const copy = join(dirname(installed), 'console-copy')
cpSync(installed, copy, { recursive: true })
const copied = await import(pathToFileURL(join(copy, 'dist/src/core/index.js')).href)
const modules = [imported, required, copied]
assert.equal(new Set(modules.map((entry) => entry.ConsoleError)).size, modules.length)
for (const source of modules) {
 const error = new source.ConsoleError('INVARIANT', 'packed', { value: 1 })
 class Specialized extends source.ConsoleError {
  constructor() { super('INVARIANT', 'subclass'); this.name = 'Specialized' }
 }
 const lookalike = Object.assign(new Error('lookalike'), { code: 'INVARIANT' })
 const branded = {}
 Object.defineProperty(branded, Symbol.for('@orkestrel/console.ConsoleError'), { value: branded })
 for (const target of modules) {
  assert.equal(target.isConsoleError(error), true)
  assert.equal(target.isConsoleError(new Specialized()), true)
  assert.equal(target.isConsoleError(lookalike), false)
  assert.equal(target.isConsoleError(new Proxy(error, {})), false)
  assert.equal(target.isConsoleError(branded), false)
 }
 const descriptor = Object.getOwnPropertyDescriptor(error, Symbol.for('@orkestrel/console.ConsoleError'))
 assert.equal(descriptor.value, error)
 assert.equal(descriptor.enumerable, false)
 assert.equal(descriptor.writable, false)
}
`

/** Runs a Node ESM/CJS script in a directory and returns exit status and combined output. */
export function runNodeScript(
	scriptPath: string,
	cwd: string,
): { readonly status: number | null; readonly output: string } {
	const result = spawnSync(process.execPath, [scriptPath], {
		cwd,
		encoding: 'utf8',
		windowsHide: true,
	})
	return {
		status: result.status,
		output: `${result.stdout}${result.stderr}`,
	}
}

/** Filters a matrix to rows targeting one named surface check. */
export function selectMatrixSurface(matrix: Matrix, surface: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.filter((row) =>
			row.checks.some(
				(check) =>
					check.field === 'surface' && check.comparison === 'equals' && check.value === surface,
			),
		),
	}
}

/** Returns a matrix copy with the named rule row removed. */
export function dropMatrixRow(matrix: Matrix, id: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.filter((row) => row.id !== id),
	}
}

/** Replaces one outcome key's value on the named rule row. */
export function replaceMatrixOutcome(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
): Matrix {
	return {
		...matrix,
		rows: matrix.rows.map((row) => {
			if (row.id !== id) return row
			const hasKey = row.outcomes.some((outcome) => outcome.key === key)
			const outcomes = hasKey
				? row.outcomes.map((outcome) => (outcome.key === key ? { key, value } : outcome))
				: [...row.outcomes, { key, value }]
			return { ...row, outcomes }
		}),
	}
}

/** Sets or clears the `today` outcome override on the named rule row. */
export function replaceMatrixToday(
	matrix: Matrix,
	id: string,
	today: MatrixValue | undefined,
): Matrix {
	return {
		...matrix,
		rows: matrix.rows.map((row) => {
			if (row.id !== id) return row
			const { today: _omitted, ...rest } = row
			return today === undefined ? rest : { ...rest, today }
		}),
	}
}

/** Replaces the `why` rationale prose on the named rule row. */
export function replaceMatrixWhy(matrix: Matrix, id: string, why: string): Matrix {
	return {
		...matrix,
		rows: matrix.rows.map((row) => (row.id === id ? { ...row, why } : row)),
	}
}

/** Appends a cloned rule row that disagrees on one outcome key for conflict testing. */
export function appendMatrixConflict(
	matrix: Matrix,
	id: string,
	key: string,
	value: MatrixValue,
	duplicateId = `${matrix.scope}-${String(matrix.rows.length + 1)}`,
): Matrix {
	const source = matrix.rows.find((row) => row.id === id)
	if (source === undefined) {
		throw new Error(`Cannot append conflict: unknown matrix row ${id}`)
	}
	const hasKey = source.outcomes.some((outcome) => outcome.key === key)
	const outcomes = hasKey
		? source.outcomes.map((outcome) => (outcome.key === key ? { key, value } : outcome))
		: [...source.outcomes, { key, value }]
	return {
		...matrix,
		rows: [
			...matrix.rows,
			{
				...source,
				id: duplicateId,
				outcomes,
			},
		],
	}
}

/** Builds one representative subject per row covering every active rule in the matrix. */
export function buildMatrixSubjects(matrix: Matrix): readonly MatrixSubject[] {
	return matrix.rows.map((row) => {
		const fields = [...new Set(row.checks.map((check) => check.field))]
		const entries = fields.flatMap((field) => {
			const checks = row.checks.filter((check) => check.field === field)
			const sample = collectMatrixSamples(checks).find((candidate) =>
				checks.every((check) => readMatrixCheck(check, { [field]: candidate }) === 'met'),
			)
			return sample === undefined ? [] : ([[field, sample]] as const)
		})
		return Object.fromEntries(entries)
	})
}

/** Transitions a {@link Progress} fixture into the requested initial matrix state. */
export function arrangeProgressState(
	progress: Progress,
	state: 'active' | 'succeeded' | 'failed',
): void {
	if (state === 'succeeded') progress.succeed('setup')
	if (state === 'failed') progress.fail('setup')
}

/** Applies one named lifecycle event to a {@link Progress} fixture. */
export function applyProgressEvent(
	progress: Progress,
	event: 'update' | 'succeed' | 'fail',
	value = 50,
): void {
	if (event === 'update') {
		progress.update(value, 'step')
		return
	}
	if (event === 'succeed') {
		progress.succeed('done')
		return
	}
	progress.fail('err')
}

/** Applies one named lifecycle event to a {@link Spinner} fixture. */
export function applySpinnerEvent(
	spinner: Spinner,
	event: 'start' | 'tick' | 'update' | 'succeed' | 'fail' | 'stop' | 'destroy',
	message = 'step',
): void {
	if (event === 'update') {
		spinner.update(message)
		return
	}
	if (event === 'succeed' || event === 'fail') {
		spinner[event](message)
		return
	}
	spinner[event]()
}
