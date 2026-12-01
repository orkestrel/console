import type {
	MatrixCase,
	MatrixState,
	MatrixSubject,
	StateScenario,
	StateTransition,
} from '@orkestrel/test'
import type { CaptureLevel, LogLevel, Style } from '@src/core'
import type { StreamLevel } from '@src/server'
import {
	ANSIRenderer,
	CAPTURE_LEVEL_MAP,
	CAPTURE_LEVELS,
	Capture,
	LEVEL_SEVERITY,
	LOG_LEVELS,
	Logger,
	Progress,
	Retention,
	Reporter,
	STATUS_LEVELS,
	Spinner,
	createStyler,
} from '@src/core'
import { ProcessCapture, STREAM_LEVEL_MAP, STREAM_LEVELS, inferStyled } from '@src/server'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	createRecorder,
	dropMatrixRow,
	executeScenarios,
	filterMatrixRows,
	replaceMatrixOutcome,
	replaceMatrixRow,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import { readMatrix } from '@orkestrel/test/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { Note } from './setup.js'
import { createNote, createRecordingSink } from './setup.js'
import {
	StreamFixture,
	WORKSPACE_ROOT,
	applyProgressEvent,
	applySpinnerEvent,
	arrangeProgressState,
} from './setupServer.js'

type ProgressState = 'active' | 'succeeded' | 'failed'
type ProgressEvent = 'update' | 'succeed' | 'fail'
type CaptureState = 'inactive' | 'active'
type CaptureEvent = 'start' | 'stop' | 'clear' | 'destroy'
type SpinnerState = 'inactive' | 'active'
type SpinnerEvent = 'start' | 'tick' | 'update' | 'succeed' | 'fail' | 'stop' | 'destroy'

const PROGRESS_STATES: readonly ProgressState[] = Object.freeze(['active', 'succeeded', 'failed'])
const PROGRESS_EVENTS: readonly ProgressEvent[] = Object.freeze(['update', 'succeed', 'fail'])
const CAPTURE_STATES: readonly CaptureState[] = Object.freeze(['inactive', 'active'])
const CAPTURE_EVENTS: readonly CaptureEvent[] = Object.freeze(['start', 'stop', 'clear', 'destroy'])
const SPINNER_STATES: readonly SpinnerState[] = Object.freeze(['inactive', 'active'])
const SPINNER_EVENTS: readonly SpinnerEvent[] = Object.freeze([
	'start',
	'tick',
	'update',
	'succeed',
	'fail',
	'stop',
	'destroy',
])

const CONSOLE_MATRIX = readMatrix(`${WORKSPACE_ROOT}/tests/fixtures/matrices`, 'console')

const PROGRESS_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'progress',
	),
)
const CAPTURE_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'capture',
	),
)
const SPINNER_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'spinner',
	),
)
const LOGGER_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'logger',
	),
)
const REPORTER_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'reporter',
	),
)
const FORWARD_MATRIX = filterMatrixRows(CONSOLE_MATRIX, (row) =>
	row.checks.some(
		(check) =>
			check.field === 'surface' && check.comparison === 'equals' && check.value === 'forward',
	),
)

const CONSOLE_SPOKEN: ReadonlyArray<readonly [RegExp, readonly string[]]> = Object.freeze([
	[/\bthreshold\b/i, ['threshold']],
	[/\bsilent\b/i, ['silent']],
	[/\bFORCE_COLOR\b/, ['forceColor']],
	[/\bNO_COLOR\b/, ['noColor']],
	[/\bTTY\b/, ['tty']],
	[/\bbuckets?\b/i, ['bucketConfigured']],
	[/\bcapacity\b/i, ['atCap']],
	[/\bempty\b/i, ['textEmpty']],
	[/\bstatus\b/i, ['status']],
])

const PROGRESS_TRANSITIONS: ReadonlyArray<StateTransition<ProgressState, ProgressEvent>> =
	Object.freeze([
		{ name: 'active update stays active', from: 'active', event: 'update', to: 'active' },
		{ name: 'active succeed commits', from: 'active', event: 'succeed', to: 'succeeded' },
		{ name: 'active fail stops', from: 'active', event: 'fail', to: 'failed' },
		{ name: 'succeeded ignores update', from: 'succeeded', event: 'update', to: 'succeeded' },
		{ name: 'succeeded ignores succeed', from: 'succeeded', event: 'succeed', to: 'succeeded' },
		{ name: 'succeeded ignores fail', from: 'succeeded', event: 'fail', to: 'succeeded' },
		{ name: 'failed ignores update', from: 'failed', event: 'update', to: 'failed' },
		{ name: 'failed ignores succeed', from: 'failed', event: 'succeed', to: 'failed' },
		{ name: 'failed ignores fail', from: 'failed', event: 'fail', to: 'failed' },
	])

const CAPTURE_TRANSITIONS: ReadonlyArray<StateTransition<CaptureState, CaptureEvent>> =
	Object.freeze([
		{ name: 'inactive starts capture', from: 'inactive', event: 'start', to: 'active' },
		{ name: 'inactive ignores stop', from: 'inactive', event: 'stop', to: 'inactive' },
		{ name: 'inactive clears safely', from: 'inactive', event: 'clear', to: 'inactive' },
		{ name: 'inactive destroys safely', from: 'inactive', event: 'destroy', to: 'inactive' },
		{ name: 'active start stays active', from: 'active', event: 'start', to: 'active' },
		{ name: 'active stops capture', from: 'active', event: 'stop', to: 'inactive' },
		{ name: 'active clears while running', from: 'active', event: 'clear', to: 'active' },
		{ name: 'active destroys capture', from: 'active', event: 'destroy', to: 'inactive' },
	])

const SPINNER_TRANSITIONS: ReadonlyArray<StateTransition<SpinnerState, SpinnerEvent>> =
	Object.freeze([
		{ name: 'inactive starts timer', from: 'inactive', event: 'start', to: 'active' },
		{ name: 'inactive tick stays stopped', from: 'inactive', event: 'tick', to: 'inactive' },
		{ name: 'inactive update stays stopped', from: 'inactive', event: 'update', to: 'inactive' },
		{ name: 'inactive succeed stays stopped', from: 'inactive', event: 'succeed', to: 'inactive' },
		{ name: 'inactive fail stays stopped', from: 'inactive', event: 'fail', to: 'inactive' },
		{ name: 'inactive stop stays stopped', from: 'inactive', event: 'stop', to: 'inactive' },
		{ name: 'inactive destroy stays stopped', from: 'inactive', event: 'destroy', to: 'inactive' },
		{ name: 'active start stays active', from: 'active', event: 'start', to: 'active' },
		{ name: 'active tick stays active', from: 'active', event: 'tick', to: 'active' },
		{ name: 'active update stays active', from: 'active', event: 'update', to: 'active' },
		{ name: 'active succeed stops', from: 'active', event: 'succeed', to: 'inactive' },
		{ name: 'active fail stops', from: 'active', event: 'fail', to: 'inactive' },
		{ name: 'active stop stops', from: 'active', event: 'stop', to: 'inactive' },
		{ name: 'active destroy stops', from: 'active', event: 'destroy', to: 'inactive' },
	])

const PROGRESS_EXPECTED: Readonly<
	Record<ProgressState, { readonly active: boolean; readonly succeeded: boolean }>
> = Object.freeze({
	active: Object.freeze({ active: true, succeeded: false }),
	succeeded: Object.freeze({ active: false, succeeded: true }),
	failed: Object.freeze({ active: false, succeeded: false }),
})

const LOGGER_TARGET_MAP: Readonly<Record<LogLevel, 'stdout' | 'stderr'>> = Object.freeze({
	debug: 'stdout',
	info: 'stdout',
	warn: 'stderr',
	error: 'stderr',
})

const FORCE_COLOR_KEYS: ReadonlyArray<'unset' | 'zero' | 'enabled'> = Object.freeze([
	'unset',
	'zero',
	'enabled',
])
const NO_COLOR_KEYS: ReadonlyArray<'unset' | 'empty' | 'nonempty'> = Object.freeze([
	'unset',
	'empty',
	'nonempty',
])
const OWED_STATE: MatrixState = 'owed'

const FORCE_COLOR_ENV: Readonly<
	Record<'unset' | 'zero' | 'enabled', Readonly<Record<string, string>>>
> = Object.freeze({
	unset: Object.freeze({}),
	zero: Object.freeze({ FORCE_COLOR: '0' }),
	enabled: Object.freeze({ FORCE_COLOR: '1' }),
})

const NO_COLOR_ENV: Readonly<
	Record<'unset' | 'empty' | 'nonempty', Readonly<Record<string, string>>>
> = Object.freeze({
	unset: Object.freeze({}),
	empty: Object.freeze({ NO_COLOR: '' }),
	nonempty: Object.freeze({ NO_COLOR: '1' }),
})

const RENDERER_FIXTURES: ReadonlyArray<{
	readonly label: string
	readonly style: Style
	readonly text: string
	readonly textEmpty: boolean
	readonly hasStyle: boolean
}> = Object.freeze([
	{
		label: 'renderer empty text styled',
		style: { foreground: 'red', attributes: ['bold'] },
		text: '',
		textEmpty: true,
		hasStyle: true,
	},
	{
		label: 'renderer empty text unstyled',
		style: { attributes: [] },
		text: '',
		textEmpty: true,
		hasStyle: false,
	},
	{
		label: 'renderer plain text unstyled',
		style: { foreground: 'default', background: 'default', attributes: [] },
		text: 'plain',
		textEmpty: false,
		hasStyle: false,
	},
	{
		label: 'renderer colored text',
		style: { foreground: 'cyan', attributes: [] },
		text: 'styled',
		textEmpty: false,
		hasStyle: true,
	},
])

describe('console decision and transition matrix', () => {
	const tracked: Array<{ destroy(): void }> = []

	afterEach(() => {
		tracked.splice(0).forEach((entry) => entry.destroy())
	})

	it('passes structural soundness and has zero static conflicts', () => {
		expect(scanMatrix(CONSOLE_MATRIX)).toStrictEqual([])
	})

	it('covers every declared progress, capture, and spinner transition cleanly', () => {
		expect(
			scanMatrixTransitions(PROGRESS_MATRIX, {
				states: PROGRESS_STATES,
				events: PROGRESS_EVENTS,
				initial: ['active'],
				terminal: ['succeeded', 'failed'],
				guards: [{ surface: 'progress' }],
			}),
		).toStrictEqual([])

		expect(
			scanMatrixTransitions(CAPTURE_MATRIX, {
				states: CAPTURE_STATES,
				events: CAPTURE_EVENTS,
				initial: ['inactive'],
				terminal: [],
				guards: [{ surface: 'capture' }],
			}),
		).toStrictEqual([])

		expect(
			scanMatrixTransitions(SPINNER_MATRIX, {
				states: SPINNER_STATES,
				events: SPINNER_EVENTS,
				initial: ['inactive'],
				terminal: [],
				guards: [{ surface: 'spinner' }],
			}),
		).toStrictEqual([])
	})

	it('drives every declared progress transition on real Progress instances', async () => {
		const scenarios: ReadonlyArray<
			StateScenario<ProgressState, ProgressEvent, { readonly progress: Progress }>
		> = PROGRESS_TRANSITIONS.map((transition) => ({
			transition,
			arrange(context, state) {
				arrangeProgressState(context.progress, state)
			},
			act(context, event) {
				applyProgressEvent(context.progress, event)
			},
			assert(context, state) {
				const expected = PROGRESS_EXPECTED[state]
				expect(context.progress.active).toBe(expected.active)
				expect(context.progress.succeeded).toBe(expected.succeeded)
			},
		}))

		await expect(
			executeScenarios(scenarios, () => {
				const progress = new Progress({
					total: 100,
					sink: createRecordingSink(),
					styler: createStyler({ enabled: false }),
				})
				tracked.push(progress)
				return { progress }
			}),
		).resolves.toBeUndefined()
	})

	it('drives every declared capture transition on real ProcessCapture instances', async () => {
		const scenarios: ReadonlyArray<
			StateScenario<CaptureState, CaptureEvent, { readonly capture: ProcessCapture }>
		> = CAPTURE_TRANSITIONS.map((transition) => ({
			transition,
			arrange(context, state) {
				void (state === 'active' && context.capture.start())
			},
			act(context, event) {
				context.capture[event]()
			},
			assert(context, state) {
				expect(context.capture.active).toBe(state === 'active')
			},
		}))

		await expect(
			executeScenarios(scenarios, () => {
				const capture = new ProcessCapture({ mirror: true })
				tracked.push(capture)
				return { capture }
			}),
		).resolves.toBeUndefined()
	})

	it('drives every declared capture transition on real Capture instances', async () => {
		const scenarios: ReadonlyArray<
			StateScenario<CaptureState, CaptureEvent, { readonly capture: Capture }>
		> = CAPTURE_TRANSITIONS.map((transition) => ({
			transition,
			arrange(context, state) {
				void (state === 'active' && context.capture.start())
			},
			act(context, event) {
				context.capture[event]()
			},
			assert(context, state) {
				expect(context.capture.active).toBe(state === 'active')
			},
		}))

		await expect(
			executeScenarios(scenarios, () => {
				const capture = new Capture({ mirror: true })
				tracked.push(capture)
				return { capture }
			}),
		).resolves.toBeUndefined()
	})

	it('drives every declared spinner transition on real Spinner instances', async () => {
		const scenarios: ReadonlyArray<
			StateScenario<SpinnerState, SpinnerEvent, { readonly spinner: Spinner }>
		> = SPINNER_TRANSITIONS.map((transition) => ({
			transition,
			arrange(context, state) {
				void (state === 'active' && context.spinner.start())
			},
			act(context, event) {
				applySpinnerEvent(context.spinner, event)
			},
			assert(context, state) {
				expect(context.spinner.active).toBe(state === 'active')
			},
		}))

		await expect(
			executeScenarios(scenarios, () => {
				const spinner = new Spinner({
					interval: 60_000,
					sink: createRecordingSink(),
					styler: createStyler({ enabled: false }),
				})
				tracked.push(spinner)
				return { spinner }
			}),
		).resolves.toBeUndefined()
	})

	it('covers every declared level, status, capture, stream, and state catalog', () => {
		expect(scanMatrixUnlisted(LOGGER_MATRIX, 'threshold', LOG_LEVELS)).toStrictEqual([])
		expect(scanMatrixUnlisted(LOGGER_MATRIX, 'level', LOG_LEVELS)).toStrictEqual([])
		expect(scanMatrixUnlisted(REPORTER_MATRIX, 'status', STATUS_LEVELS)).toStrictEqual([])
		expect(scanMatrixUnlisted(FORWARD_MATRIX, 'captureLevel', CAPTURE_LEVELS)).toStrictEqual([])
		expect(scanMatrixUnlisted(FORWARD_MATRIX, 'streamLevel', STREAM_LEVELS)).toStrictEqual([])
		expect(scanMatrixUnlisted(PROGRESS_MATRIX, 'from', PROGRESS_STATES)).toStrictEqual([])
		expect(scanMatrixUnlisted(PROGRESS_MATRIX, 'event', PROGRESS_EVENTS)).toStrictEqual([])
	})

	it('matches real console implementations across all decision and transition rules', () => {
		const progressCases: readonly MatrixCase[] = PROGRESS_TRANSITIONS.map((transition) => {
			const progress = new Progress({
				total: 100,
				sink: createRecordingSink(),
				styler: createStyler({ enabled: false }),
			})
			tracked.push(progress)
			arrangeProgressState(progress, transition.from)
			applyProgressEvent(progress, transition.event, 25)
			const to = progress.active ? 'active' : progress.succeeded ? 'succeeded' : 'failed'
			return {
				label: `progress ${transition.from}+${transition.event}`,
				subject: { surface: 'progress', from: transition.from, event: transition.event },
				observed: { to },
			}
		})

		const captureCases: readonly MatrixCase[] = CAPTURE_TRANSITIONS.map((transition) => {
			const capture = new ProcessCapture({ mirror: true })
			tracked.push(capture)
			void (transition.from === 'active' && capture.start())
			capture[transition.event]()
			const to = capture.active ? 'active' : 'inactive'
			return {
				label: `capture ${transition.from}+${transition.event}`,
				subject: { surface: 'capture', from: transition.from, event: transition.event },
				observed: { to },
			}
		})

		const spinnerCases: readonly MatrixCase[] = SPINNER_TRANSITIONS.map((transition) => {
			const spinner = new Spinner({
				interval: 60_000,
				sink: createRecordingSink(),
				styler: createStyler({ enabled: false }),
			})
			tracked.push(spinner)
			void (transition.from === 'active' && spinner.start())
			applySpinnerEvent(spinner, transition.event)
			const to = spinner.active ? 'active' : 'inactive'
			return {
				label: `spinner ${transition.from}+${transition.event}`,
				subject: { surface: 'spinner', from: transition.from, event: transition.event },
				observed: { to },
			}
		})

		const loggerCases: readonly MatrixCase[] = LOG_LEVELS.flatMap((threshold) =>
			LOG_LEVELS.flatMap((level) =>
				[false, true].map((silent): MatrixCase => {
					const sink = createRecordingSink()
					const emittedRecorder = createRecorder()
					const logger = new Logger({
						level: threshold,
						silent,
						sink,
						styler: createStyler({ enabled: false }),
						on: { entry: emittedRecorder.handler },
					})
					logger[level]('event')
					const accepted = LEVEL_SEVERITY[level] >= LEVEL_SEVERITY[threshold]
					const firstWrite = sink.calls[0]
					const routedLevel = firstWrite?.[1] ?? level
					const target = !accepted || silent ? 'omitted' : LOGGER_TARGET_MAP[routedLevel]
					return {
						label: `logger ${threshold}->${level} silent=${String(silent)}`,
						subject: { surface: 'logger', threshold, level, silent },
						observed: {
							retained: logger.entries().length > 0 ? 'kept' : 'dropped',
							emitted: emittedRecorder.count > 0 ? 'sent' : 'dropped',
							written: sink.calls.length > 0 ? 'sent' : 'suppressed',
							target,
						},
					}
				}),
			),
		)

		const sinkCases: readonly MatrixCase[] = FORCE_COLOR_KEYS.flatMap((forceColor) =>
			NO_COLOR_KEYS.flatMap((noColor) =>
				[false, true].map((tty): MatrixCase => {
					const fixture = new StreamFixture()
					fixture.isTTY = tty
					const environment = {
						...NO_COLOR_ENV[noColor],
						...FORCE_COLOR_ENV[forceColor],
					}
					return {
						label: `sink force=${forceColor} no=${noColor} tty=${String(tty)}`,
						subject: { surface: 'sink', forceColor, noColor, tty },
						observed: { styled: inferStyled(fixture, environment) ? 'yes' : 'no' },
					}
				}),
			),
		)

		const renderer = new ANSIRenderer()
		const rendererCases: readonly MatrixCase[] = RENDERER_FIXTURES.map((entry): MatrixCase => {
			const out = renderer.render(entry.style, entry.text)
			return {
				label: entry.label,
				subject: {
					surface: 'renderer',
					textEmpty: entry.textEmpty,
					hasStyle: entry.hasStyle,
				},
				observed: { wrapped: out === entry.text ? 'verbatim' : 'sgr' },
			}
		})

		const retentionCases: readonly MatrixCase[] = [true, false].flatMap((bucketConfigured) =>
			[false, true].map((atCap): MatrixCase => {
				const retention = new Retention<Note>(bucketConfigured ? ['warn'] : [], 2)
				retention.add(createNote('warn', 'seed-1'))
				void (atCap && retention.add(createNote('warn', 'seed-2')))
				retention.add(createNote('warn', 'next'))
				const totalEvicted = atCap && retention.records().every((entry) => entry.text !== 'seed-1')
				const bucketRecords = retention.records('warn')
				return {
					label: `retention bucket=${String(bucketConfigured)} atCap=${String(atCap)}`,
					subject: { surface: 'retention', bucketConfigured, atCap },
					observed: {
						totalKept: totalEvicted ? 'evicted' : 'appended',
						bucketKept: !bucketConfigured
							? 'absent'
							: bucketRecords.every((entry) => entry.text !== 'seed-1')
								? 'evicted'
								: 'appended',
					},
				}
			}),
		)

		const reporterCases: readonly MatrixCase[] = STATUS_LEVELS.map((status): MatrixCase => {
			const sink = createRecordingSink()
			const reporter = new Reporter({ sink, styler: createStyler({ enabled: false }), width: 40 })
			reporter.status(status, 'ok')
			return {
				label: `reporter status=${status}`,
				subject: { surface: 'reporter', status },
				observed: {
					written: sink.calls.length > 0 ? 'sent' : 'suppressed',
					target: sink.calls[0]?.[1] === 'error' ? 'stderr' : 'stdout',
				},
			}
		})

		const forwardCases: readonly MatrixCase[] = [
			...CAPTURE_LEVELS.map((captureLevel: CaptureLevel): MatrixCase => ({
				label: `forward console ${captureLevel}`,
				subject: { surface: 'forward', captureKind: 'console', captureLevel },
				observed: { forwardLevel: CAPTURE_LEVEL_MAP[captureLevel] },
			})),
			...STREAM_LEVELS.map((streamLevel: StreamLevel): MatrixCase => ({
				label: `forward stream ${streamLevel}`,
				subject: { surface: 'forward', captureKind: 'stream', streamLevel },
				observed: { forwardLevel: STREAM_LEVEL_MAP[streamLevel] },
			})),
		]

		const allCases: readonly MatrixCase[] = [
			...progressCases,
			...captureCases,
			...spinnerCases,
			...loggerCases,
			...sinkCases,
			...rendererCases,
			...retentionCases,
			...reporterCases,
			...forwardCases,
		]

		expect(scanMatrixCases(CONSOLE_MATRIX, allCases)).toStrictEqual([])

		const loggerSubjects: readonly MatrixSubject[] = loggerCases.map(({ subject }) => subject)
		expect(scanMatrixSilent(LOGGER_MATRIX, loggerSubjects, 'retained')).toStrictEqual([])
		expect(scanMatrixSilent(LOGGER_MATRIX, loggerSubjects, 'emitted')).toStrictEqual([])
		expect(scanMatrixSilent(LOGGER_MATRIX, loggerSubjects, 'written')).toStrictEqual([])
		expect(scanMatrixSilent(LOGGER_MATRIX, loggerSubjects, 'target')).toStrictEqual([])
	})

	it('has zero idle rows and speaks every checked concept cleanly', () => {
		const subjects: readonly MatrixSubject[] = [
			...buildMatrixSubjects({
				surface: ['progress'],
				from: PROGRESS_STATES,
				event: PROGRESS_EVENTS,
			}),
			...buildMatrixSubjects({
				surface: ['capture'],
				from: CAPTURE_STATES,
				event: CAPTURE_EVENTS,
			}),
			...buildMatrixSubjects({
				surface: ['spinner'],
				from: SPINNER_STATES,
				event: SPINNER_EVENTS,
			}),
			...buildMatrixSubjects({
				surface: ['logger'],
				threshold: LOG_LEVELS,
				level: LOG_LEVELS,
				silent: [false, true],
			}),
			...buildMatrixSubjects({
				surface: ['sink'],
				forceColor: FORCE_COLOR_KEYS,
				noColor: NO_COLOR_KEYS,
				tty: [false, true],
			}),
			...buildMatrixSubjects({
				surface: ['renderer'],
				textEmpty: [true, false],
				hasStyle: [true, false],
			}),
			...buildMatrixSubjects({
				surface: ['retention'],
				bucketConfigured: [true, false],
				atCap: [false, true],
			}),
			...buildMatrixSubjects({ surface: ['reporter'], status: STATUS_LEVELS }),
			...buildMatrixSubjects({
				surface: ['forward'],
				captureKind: ['console'],
				captureLevel: CAPTURE_LEVELS,
			}),
			...buildMatrixSubjects({
				surface: ['forward'],
				captureKind: ['stream'],
				streamLevel: STREAM_LEVELS,
			}),
		]
		expect(scanMatrixIdle(CONSOLE_MATRIX, subjects)).toStrictEqual([])
		expect(scanMatrixSpoken(CONSOLE_MATRIX, CONSOLE_SPOKEN)).toStrictEqual([])
	})

	it('catches planted matrix omissions, conflicts, drift, and unspoken prose', () => {
		const missingProgressRow = dropMatrixRow(PROGRESS_MATRIX, 'console-2')
		expect(
			scanMatrixTransitions(missingProgressRow, {
				states: PROGRESS_STATES,
				events: PROGRESS_EVENTS,
				initial: ['active'],
				terminal: ['succeeded', 'failed'],
				guards: [{ surface: 'progress' }],
			}),
		).not.toStrictEqual([])

		const driftedOutcome = replaceMatrixOutcome(CONSOLE_MATRIX, 'console-45', 'styled', 'no')
		expect(
			scanMatrixCases(driftedOutcome, [
				{
					label: 'drift sink forceColor=enabled',
					subject: { surface: 'sink', forceColor: 'enabled', noColor: 'unset', tty: false },
					observed: { styled: 'yes' },
				},
			]),
		).not.toStrictEqual([])

		const terminalExit = replaceMatrixOutcome(PROGRESS_MATRIX, 'console-4', 'to', 'active')
		expect(
			scanMatrixTransitions(terminalExit, {
				states: PROGRESS_STATES,
				events: PROGRESS_EVENTS,
				initial: ['active'],
				terminal: ['succeeded', 'failed'],
				guards: [{ surface: 'progress' }],
			}),
		).not.toStrictEqual([])

		const conflictingMatrix = appendMatrixConflict(CONSOLE_MATRIX, 'console-45', 'styled', 'no')
		expect(scanMatrix(conflictingMatrix)).not.toStrictEqual([])

		const owedRow = {
			...CONSOLE_MATRIX,
			rows: CONSOLE_MATRIX.rows.map((row) =>
				row.id === 'console-45' ? { ...row, state: OWED_STATE, unit: 'pending', today: 'no' } : row,
			),
		}
		const resetToday = replaceMatrixRow(owedRow, 'console-45', (row) => ({
			...row,
			today: 'yes',
		}))
		expect(resetToday.rows.find((row) => row.id === 'console-45')?.today).toBe('yes')
		expect(
			scanMatrixCases(owedRow, [
				{
					label: 'owed today check',
					subject: { surface: 'sink', forceColor: 'enabled', noColor: 'unset', tty: false },
					observed: { styled: 'yes' },
				},
			]),
		).not.toStrictEqual([])

		expect(
			scanMatrixIdle(
				CONSOLE_MATRIX,
				buildMatrixSubjects({
					surface: ['sink'],
					forceColor: FORCE_COLOR_KEYS.filter((key) => key !== 'enabled'),
					noColor: NO_COLOR_KEYS,
					tty: [false, true],
				}),
			),
		).not.toStrictEqual([])

		expect(scanMatrixUnlisted(LOGGER_MATRIX, 'level', [...LOG_LEVELS, 'trace'])).not.toStrictEqual(
			[],
		)

		const unspokenWhy = replaceMatrixWhy(
			CONSOLE_MATRIX,
			'console-45',
			'FORCE_COLOR overrides threshold decisions globally.',
		)
		expect(scanMatrixSpoken(unspokenWhy, CONSOLE_SPOKEN)).not.toStrictEqual([])
	})
})
