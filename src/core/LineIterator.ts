import type { LineIteratorInterface } from './types.js'

/**
 * Yields a position for each requested blank line without allocating the whole sequence.
 * @example
 * ```ts
 * [...new LineIterator(2)] // [0, 1]
 * ```
 */
export class LineIterator implements LineIteratorInterface {
	readonly #count: number
	#index = 0

	constructor(count: number) {
		this.#count = count
	}

	/**
	 * Advances the cursor and returns the next line index, or the `{ done: true, value: undefined }`
	 * step after the count is exhausted.
	 *
	 * @returns The next iterator step
	 *
	 * @example
	 * ```ts
	 * import { LineIterator } from '@orkestrel/console'
	 *
	 * new LineIterator(1).next() // { done: false, value: 0 }
	 * ```
	 */
	next(): IteratorResult<number, undefined> {
		if (!(this.#index < this.#count)) return { done: true, value: undefined }
		const value = this.#index
		this.#index += 1
		return { done: false, value }
	}

	[Symbol.iterator](): IterableIterator<number, undefined> {
		return this
	}
}
