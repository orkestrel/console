# Console

What state transition or output decision applies to each `@orkestrel/console` surface?

## Reading

- A row applies when its `surface` and every checked condition hold for the subject.
- Blank condition cells impose no restriction on that axis for the row.
- Pipe-separated values match any listed member; outcomes hold as fixed non-false values.

## Axes

| column           | part      | from                                                                              |
| ---------------- | --------- | --------------------------------------------------------------------------------- |
| surface          | condition | progress, capture, spinner, logger, sink, renderer, retention, reporter, forward  |
| from             | condition | current lifecycle state for transition rows                                       |
| event            | condition | lifecycle method applied to the instance                                          |
| to               | outcome   | resulting lifecycle state after the event                                         |
| threshold        | condition | configured Logger level gate from `LOG_LEVELS`                                    |
| level            | condition | emitted LogLevel from `LOG_LEVELS`                                                |
| silent           | condition | whether Logger suppresses sink writes (`true` or `false`)                         |
| retained         | outcome   | whether Logger keeps the record (`kept` or `dropped`)                             |
| emitted          | outcome   | whether Logger emits `entry` (`sent` or `dropped`)                                |
| written          | outcome   | whether a sink write occurs (`sent` or `suppressed`)                              |
| target           | outcome   | routed stream name (`stdout`, `stderr`, or `omitted`)                             |
| forceColor       | condition | `FORCE_COLOR` state (`unset`, `zero`, or `enabled`)                               |
| noColor          | condition | `NO_COLOR` state (`unset`, `empty`, or `nonempty`)                                |
| tty              | condition | stream `isTTY` capability (`true` or `false`)                                     |
| styled           | outcome   | whether `inferStyled` preserves ANSI styling (`yes` or `no`)                      |
| textEmpty        | condition | whether input text is `''` (`true` or `false`)                                    |
| hasStyle         | condition | whether style defines any attribute or non-default color (`true` or `false`)      |
| wrapped          | outcome   | whether `ANSIRenderer` emits escapes (`sgr` or `verbatim`)                        |
| bucketConfigured | condition | whether `Retention` constructed a bucket for the record level (`true` or `false`) |
| atCap            | condition | whether buffer length already reached `limit` before `add` (`true` or `false`)    |
| totalKept        | outcome   | effect on the shared total buffer (`appended` or `evicted`)                       |
| bucketKept       | outcome   | effect on the level bucket (`appended`, `evicted`, or `absent`)                   |
| status           | condition | narrative outcome level from `STATUS_LEVELS`                                      |
| captureKind      | condition | forwarding source (`console` or `stream`)                                         |
| captureLevel     | condition | intercepted `CaptureLevel` from `CAPTURE_LEVELS`                                  |
| streamLevel      | condition | intercepted `StreamLevel` from `STREAM_LEVELS`                                    |
| forwardLevel     | outcome   | projected `LogLevel` sent to the optional sink                                    |

## Progress Transitions

| id        | surface  | from      | event   | to        | why                                                                | state | today |
| --------- | -------- | --------- | ------- | --------- | ------------------------------------------------------------------ | ----- | ----- |
| console-1 | progress | active    | update  | active    | Updating an active bar clamps progress and keeps it active.        | holds |       |
| console-2 | progress | active    | succeed | succeeded | Succeeding an active bar completes it at total and marks success.  | holds |       |
| console-3 | progress | active    | fail    | failed    | Failing an active bar stops it at current fill without succeeding. | holds |       |
| console-4 | progress | succeeded | update  | succeeded | Updating after success is ignored because the bar ended.           | holds |       |
| console-5 | progress | succeeded | succeed | succeeded | Succeeding after success is a no-op once committed.                | holds |       |
| console-6 | progress | succeeded | fail    | succeeded | Failing after success leaves the succeeded outcome unchanged.      | holds |       |
| console-7 | progress | failed    | update  | failed    | Updating after failure is ignored because the bar ended.           | holds |       |
| console-8 | progress | failed    | succeed | failed    | Succeeding after failure leaves the failed outcome unchanged.      | holds |       |
| console-9 | progress | failed    | fail    | failed    | Failing after failure is a no-op once committed.                   | holds |       |

## Capture Transitions

| id         | surface | from     | event   | to       | why                                                                    | state | today |
| ---------- | ------- | -------- | ------- | -------- | ---------------------------------------------------------------------- | ----- | ----- |
| console-10 | capture | inactive | start   | active   | Starting an inactive capture patches targets and enters active mode.   | holds |       |
| console-11 | capture | inactive | stop    | inactive | Stopping an inactive capture is a safe no-op.                          | holds |       |
| console-12 | capture | inactive | clear   | inactive | Clearing retained records leaves an inactive capture inactive.         | holds |       |
| console-13 | capture | inactive | destroy | inactive | Destroying an inactive capture tears down its emitter safely.          | holds |       |
| console-14 | capture | active   | start   | active   | Starting an already active capture keeps original snapshots intact.    | holds |       |
| console-15 | capture | active   | stop    | inactive | Stopping an active capture restores original targets and drains state. | holds |       |
| console-16 | capture | active   | clear   | active   | Clearing retained records while active preserves interception.         | holds |       |
| console-17 | capture | active   | destroy | inactive | Destroying an active capture stops interception then tears down.       | holds |       |

## Spinner Transitions

| id         | surface | from     | event   | to       | why                                                                      | state | today |
| ---------- | ------- | -------- | ------- | -------- | ------------------------------------------------------------------------ | ----- | ----- |
| console-18 | spinner | inactive | start   | active   | Starting an inactive spinner arms the interval timer and paints frame 0. | holds |       |
| console-19 | spinner | inactive | tick    | inactive | Ticking an inactive spinner paints the frame without arming a timer.     | holds |       |
| console-20 | spinner | inactive | update  | inactive | Updating while inactive stores the message without starting a timer.     | holds |       |
| console-21 | spinner | inactive | succeed | inactive | Succeeding while inactive writes the committed success line directly.    | holds |       |
| console-22 | spinner | inactive | fail    | inactive | Failing while inactive writes the committed error line directly.         | holds |       |
| console-23 | spinner | inactive | stop    | inactive | Stopping an inactive spinner is a safe no-op.                            | holds |       |
| console-24 | spinner | inactive | destroy | inactive | Destroying an inactive spinner clears nothing and disposes its emitter.  | holds |       |
| console-25 | spinner | active   | start   | active   | Starting an active spinner is idempotent and keeps the live timer.       | holds |       |
| console-26 | spinner | active   | tick    | active   | Ticking an active spinner paints and advances while staying running.     | holds |       |
| console-27 | spinner | active   | update  | active   | Updating an active spinner repaints immediately without pausing it.      | holds |       |
| console-28 | spinner | active   | succeed | inactive | Succeeding an active spinner stops its timer and commits success.        | holds |       |
| console-29 | spinner | active   | fail    | inactive | Failing an active spinner stops its timer and commits error.             | holds |       |
| console-30 | spinner | active   | stop    | inactive | Stopping an active spinner clears the interval timer cleanly.            | holds |       |
| console-31 | spinner | active   | destroy | inactive | Destroying an active spinner stops the timer and disposes the emitter.   | holds |       |

## Logger Level Gate and Routing

| id         | surface | threshold | level                          | silent | retained | emitted | written    | target  | why                                                                                  | state | today |
| ---------- | ------- | --------- | ------------------------------ | ------ | -------- | ------- | ---------- | ------- | ------------------------------------------------------------------------------------ | ----- | ----- |
| console-32 | logger  | info      | debug                          |        | dropped  | dropped | suppressed | omitted | A debug call below an info threshold is dropped regardless of suppression.           | holds |       |
| console-33 | logger  | warn      | debug \| info                  |        | dropped  | dropped | suppressed | omitted | Calls below a warn threshold are dropped before retention or dispatch.               | holds |       |
| console-34 | logger  | error     | debug \| info \| warn          |        | dropped  | dropped | suppressed | omitted | Calls below an error threshold are dropped before retention or dispatch.             | holds |       |
| console-35 | logger  | debug     | debug \| info \| warn \| error | true   | kept     | sent    | suppressed | omitted | A silent logger at debug threshold keeps and emits records while suppressing writes. | holds |       |
| console-36 | logger  | info      | info \| warn \| error          | true   | kept     | sent    | suppressed | omitted | A silent logger at info threshold keeps and emits qualifying entries without writes. | holds |       |
| console-37 | logger  | warn      | warn \| error                  | true   | kept     | sent    | suppressed | omitted | A silent logger at warn threshold suppresses sink writes while retaining warnings.   | holds |       |
| console-38 | logger  | error     | error                          | true   | kept     | sent    | suppressed | omitted | A silent logger at error threshold suppresses sink writes while retaining errors.    | holds |       |
| console-39 | logger  | debug     | debug \| info                  | false  | kept     | sent    | sent       | stdout  | Non-silent debug or info entries meeting a debug threshold route to stdout.          | holds |       |
| console-40 | logger  | debug     | warn \| error                  | false  | kept     | sent    | sent       | stderr  | Non-silent warn or error entries meeting a debug threshold route to stderr.          | holds |       |
| console-41 | logger  | info      | info                           | false  | kept     | sent    | sent       | stdout  | Non-silent info entries meeting an info threshold route to stdout.                   | holds |       |
| console-42 | logger  | info      | warn \| error                  | false  | kept     | sent    | sent       | stderr  | Non-silent warn or error entries meeting an info threshold route to stderr.          | holds |       |
| console-43 | logger  | warn      | warn \| error                  | false  | kept     | sent    | sent       | stderr  | Non-silent warn or error entries meeting a warn threshold route to stderr.           | holds |       |
| console-44 | logger  | error     | error                          | false  | kept     | sent    | sent       | stderr  | Non-silent error entries meeting an error threshold route to stderr.                 | holds |       |

## Server Sink Styling

| id         | surface | forceColor | noColor        | tty   | styled | why                                                                          | state | today |
| ---------- | ------- | ---------- | -------------- | ----- | ------ | ---------------------------------------------------------------------------- | ----- | ----- |
| console-45 | sink    | enabled    |                |       | yes    | A non-zero FORCE_COLOR enables ANSI styling regardless of other signals.     | holds |       |
| console-46 | sink    | zero       |                |       | no     | Setting FORCE_COLOR to zero disables ANSI styling everywhere.                | holds |       |
| console-47 | sink    | unset      | nonempty       |       | no     | A present non-blank NO_COLOR disables styling when FORCE_COLOR is unset.     | holds |       |
| console-48 | sink    | unset      | unset \| empty | true  | yes    | A TTY target retains styling when FORCE_COLOR and NO_COLOR do not forbid it. | holds |       |
| console-49 | sink    | unset      | unset \| empty | false | no     | A non-TTY target strips ANSI when FORCE_COLOR is unset and NO_COLOR allows.  | holds |       |

## ANSI Renderer Wrapping

| id         | surface  | textEmpty | hasStyle | wrapped  | why                                                                  | state | today |
| ---------- | -------- | --------- | -------- | -------- | -------------------------------------------------------------------- | ----- | ----- |
| console-50 | renderer | true      |          | verbatim | An empty text argument passes through verbatim without SGR escapes.  | holds |       |
| console-51 | renderer | false     | false    | verbatim | Unstyled non-empty text passes through verbatim without stray reset. | holds |       |
| console-52 | renderer | false     | true     | sgr      | Non-empty text with style attributes or colors wraps in SGR codes.   | holds |       |

## Retention Buffers

| id         | surface   | bucketConfigured | atCap | totalKept | bucketKept | why                                                                           | state | today |
| ---------- | --------- | ---------------- | ----- | --------- | ---------- | ----------------------------------------------------------------------------- | ----- | ----- |
| console-53 | retention | true             | false | appended  | appended   | Adding below capacity appends to both total buffer and matching bucket.       | holds |       |
| console-54 | retention | true             | true  | evicted   | evicted    | Adding at capacity evicts the oldest entry from both total buffer and bucket. | holds |       |
| console-55 | retention | false            | false | appended  | absent     | Unconfigured buckets omit the record while below capacity appends to total.   | holds |       |
| console-56 | retention | false            | true  | evicted   | absent     | Unconfigured buckets remain absent while at capacity evicts from total.       | holds |       |

## Reporter Status Routing

| id         | surface  | status                  | written | target | why                                                               | state | today |
| ---------- | -------- | ----------------------- | ------- | ------ | ----------------------------------------------------------------- | ----- | ----- |
| console-57 | reporter | error                   | sent    | stderr | An error status writes its formatted outcome to stderr.           | holds |       |
| console-58 | reporter | success \| warn \| info | sent    | stdout | Success, warn, and info status lines route to the default stream. | holds |       |

## Capture Forward Projection

| id         | surface | captureKind | captureLevel | streamLevel | forwardLevel | why                                                                | state | today |
| ---------- | ------- | ----------- | ------------ | ----------- | ------------ | ------------------------------------------------------------------ | ----- | ----- |
| console-59 | forward | console     | log \| info  |             | info         | Console log and info captures project to info on forwarded sinks.  | holds |       |
| console-60 | forward | console     | debug        |             | debug        | Console debug captures preserve debug severity on forwarded sinks. | holds |       |
| console-61 | forward | console     | warn         |             | warn         | Console warn captures preserve warn severity on forwarded sinks.   | holds |       |
| console-62 | forward | console     | error        |             | error        | Console error captures preserve error severity on forwarded sinks. | holds |       |
| console-63 | forward | stream      |              | stdout      | info         | Intercepted stdout chunks project to info on forwarded sinks.      | holds |       |
| console-64 | forward | stream      |              | stderr      | error        | Intercepted stderr chunks project to error on forwarded sinks.     | holds |       |
