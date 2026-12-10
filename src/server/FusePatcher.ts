import type { FusePatcherInterface, FusePatcherOptions } from './types.js'
import { openSync, readSync, writeSync, closeSync } from 'node:fs'
import {
	isString,
	optionFaultToError,
	requiredOption,
	resolveOptionFields,
} from '@orkestrel/contract'
import { SEAError } from './errors.js'

/**
 * Patches the sentinel fuse in an executable from `:0` to `:1`.
 *
 * @remarks
 * Searches the file in 64 MB chunks with overlap to handle any file size. The fuse
 * signals to the Node.js runtime that a SEA blob is present. An `Injection` applies
 * this patch after injecting, and the class stays available standalone for a build
 * that injects the resource natively instead. One instance serves one patch: its
 * cursor is instance state and `execute()` restarts it from byte zero.
 *
 * @param options - Fuse patcher options: the executable path and the sentinel fuse string
 * @throws SEAError with code `'STATE'` when `executable` or `fuse` is missing or not a string
 *
 * @example
 * ```ts
 * const patcher = new FusePatcher({
 *     executable: 'dist/sea/myapp',
 *     fuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
 * })
 * patcher.execute()
 * ```
 */
export class FusePatcher implements FusePatcherInterface {
	readonly #executable: string
	readonly #fuse: string
	#offset = 0

	constructor(options: FusePatcherOptions) {
		const resolved = resolveOptionFields(
			options,
			{
				executable: requiredOption(isString),
				fuse: requiredOption(isString),
			},
			{
				door: 'FusePatcher',
				refuse: (fault) => new SEAError('STATE', optionFaultToError(fault, 'FusePatcher').message),
			},
		)
		this.#executable = resolved.executable
		this.#fuse = resolved.fuse
	}

	execute(): void {
		const executable = this.#executable
		const fuse = this.#fuse
		const fd = openSync(executable, 'r+')
		try {
			const needle = Buffer.from(fuse, 'utf-8')
			const chunkSize = 64 * 1024 * 1024 // 64 MB
			const readSize = chunkSize + needle.length
			const buffer = Buffer.alloc(readSize)

			this.#offset = 0
			while (true) {
				const bytesRead = readSync(fd, buffer, 0, readSize, this.#offset)
				if (bytesRead === 0) break

				const chunk = buffer.subarray(0, bytesRead)
				const idx = chunk.indexOf(needle)

				if (idx !== -1) {
					const fuseEnd = this.#offset + idx + needle.length
					const valueBuf = Buffer.alloc(2)
					const valueRead = readSync(fd, valueBuf, 0, 2, fuseEnd)

					if (valueRead < 2) {
						throw new SEAError('FUSE', 'Could not read sentinel fuse value', { executable, fuse })
					}

					const value = valueBuf.toString('utf-8')

					if (value === ':0') {
						writeSync(fd, Buffer.from('1', 'utf-8'), 0, 1, fuseEnd + 1)
						return
					}

					if (value === ':1') {
						return // Already patched
					}

					throw new SEAError('FUSE', `Unexpected sentinel fuse value: ${value}`, {
						executable,
						fuse,
					})
				}

				this.#offset += chunkSize
			}

			throw new SEAError('FUSE', `Sentinel fuse not found in executable: ${fuse}`, {
				executable,
				fuse,
			})
		} finally {
			closeSync(fd)
		}
	}
}
