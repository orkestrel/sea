import type { FileAppenderInterface, FileAppenderOptions } from './types.js'
import { appendFileSync, openSync, readSync, statSync, closeSync } from 'node:fs'
import {
	defaultOption,
	isInteger,
	isString,
	optionFaultToError,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { SEAError } from './errors.js'

/**
 * Appends a source file onto a target file, streaming in fixed-size chunks.
 *
 * @remarks
 * Reads `source` in `chunk`-sized reads and appends each chunk to `target`, so
 * a multi-hundred-megabyte blob is never fully buffered. A read returning zero
 * bytes ends the append, which is the normal end-of-file signal for a source that
 * shrank between the size read and the copy. One instance serves one append: its
 * cursor is instance state and `execute()` restarts it from byte zero.
 *
 * @param options - File appender options: the target path, the source path, and the optional chunk size
 * @throws SEAError with code `'STATE'` when `target` or `source` is missing or not a string, or `chunk` is not a positive integer
 *
 * @example
 * ```ts
 * const appender = new FileAppender({
 *     target: 'dist/sea/app',
 *     source: 'dist/sea/sea-prep.blob',
 * })
 * appender.execute()
 * ```
 */
export class FileAppender implements FileAppenderInterface {
	readonly #target: string
	readonly #source: string
	readonly #chunk: number
	#offset = 0

	constructor(options: FileAppenderOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				target: requiredOption(isString),
				source: requiredOption(isString),
				chunk: defaultOption(
					(value): value is number => isInteger(value) && value > 0,
					4 * 1024 * 1024,
					{ limit: 'a positive integer' },
				),
			},
			{
				door: 'FileAppender',
				refuse: (fault) => new SEAError('STATE', optionFaultToError(fault, 'FileAppender').message),
			},
		)
		this.#target = resolved.target
		this.#source = resolved.source
		this.#chunk = resolved.chunk
	}

	execute(): void {
		const fd = openSync(this.#source, 'r')
		try {
			const size = statSync(this.#source).size
			const buffer = Buffer.alloc(Math.min(this.#chunk, size))
			this.#offset = 0
			while (this.#offset < size) {
				const toRead = Math.min(this.#chunk, size - this.#offset)
				const bytesRead = readSync(fd, buffer, 0, toRead, this.#offset)
				if (bytesRead === 0) break
				appendFileSync(this.#target, buffer.subarray(0, bytesRead))
				this.#offset += bytesRead
			}
		} finally {
			closeSync(fd)
		}
	}
}
