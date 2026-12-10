import type { FileCopierInterface, FileCopierOptions } from './types.js'
import { readSync, writeSync } from 'node:fs'
import {
	defaultOption,
	isFiniteNumber,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { SEA_CHUNK_SIZE } from './constants.js'
import { SEAError } from './errors.js'
import { buildSEAOptionError } from './helpers.js'
import { isChunkSize } from './validators.js'

/**
 * Copies a byte range from one open file descriptor to another, streaming in
 * fixed-size chunks instead of buffering the whole range in memory.
 *
 * @remarks
 * Reads `length` bytes from `source` starting at file offset `start`, in
 * `chunk`-sized reads, and writes each chunk to `target` with a `null` write
 * position so writes land sequentially at the current file position of `target`
 * rather than at `start`, which is meaningless for `target`. A short read from
 * `source`, including `0` before `length` is exhausted, is a genuine failure and
 * throws rather than silently writing a truncated range. One instance serves one
 * range: its position and remaining count are instance state.
 *
 * @param options - File copier options: the source and target descriptors, the start offset, the length, and the optional chunk size
 * @throws SEAError with code `'STATE'` when a descriptor, `start`, or `length` is not a number, or `chunk` is not a positive integer
 *
 * @example
 * ```ts
 * const source = openSync('big.bin', 'r')
 * const target = openSync('out.bin', 'w')
 * new FileCopier({ source, target, start: 1024, length: 4096 }).execute()
 * ```
 */
export class FileCopier implements FileCopierInterface {
	readonly #source: number
	readonly #target: number
	readonly #start: number
	readonly #length: number
	readonly #chunk: number
	#position = 0
	#remaining = 0

	constructor(options: FileCopierOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				source: requiredOption(isFiniteNumber),
				target: requiredOption(isFiniteNumber),
				start: requiredOption(isFiniteNumber),
				length: requiredOption(isFiniteNumber),
				chunk: defaultOption(isChunkSize, SEA_CHUNK_SIZE, { limit: 'a positive integer' }),
			},
			{
				door: 'FileCopier',
				refuse: (fault) => buildSEAOptionError(fault, 'FileCopier'),
			},
		)
		this.#source = resolved.source
		this.#target = resolved.target
		this.#start = resolved.start
		this.#length = resolved.length
		this.#chunk = resolved.chunk
	}

	execute(): void {
		if (this.#length <= 0) return

		const buffer = Buffer.alloc(Math.min(this.#chunk, this.#length))
		this.#position = this.#start
		this.#remaining = this.#length

		while (this.#remaining > 0) {
			const toRead = Math.min(this.#chunk, this.#remaining)
			const bytesRead = readSync(this.#source, buffer, 0, toRead, this.#position)
			if (bytesRead === 0) {
				throw new SEAError('OUTPUT', 'Unexpected end of file while copying byte range', {
					start: this.#start,
					length: this.#length,
					position: this.#position,
					remaining: this.#remaining,
				})
			}
			writeSync(this.#target, buffer, 0, bytesRead, null)
			this.#position += bytesRead
			this.#remaining -= bytesRead
		}
	}
}
