import type { ExecutableFormat, InjectorInterface, InjectorOptions } from '../types.js'
import { readExecutableFormat } from '../helpers.js'
import { Injection } from './Injection.js'

/**
 * Writes a named resource into a PE, ELF, or Mach-O executable in place.
 *
 * @remarks
 * The format is detected from the file's magic bytes at construction, and each
 * format takes its own strategy: PE adds an `RT_RCDATA` resource by rebuilding the
 * resource directory, ELF appends a `PT_NOTE` segment carrying the blob as note
 * data, and Mach-O appends an `LC_SEGMENT_64` load command with one section. The
 * blob is streamed from disk in every case, so its size is bounded by the
 * filesystem rather than by memory.
 *
 * @param options - Injector options: the target executable, the resource name, the
 * blob path, and the optional sentinel fuse and Mach-O segment
 *
 * @example
 * ```ts
 * const injector = new Injector({
 *     executable: 'dist/sea/myapp.exe',
 *     resource: 'NODE_SEA_BLOB',
 *     blob: 'dist/sea/sea-prep.blob',
 *     fuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
 * })
 * injector.format // 'pe' | 'elf' | 'macho'
 * injector.inject()
 * ```
 */
export class Injector implements InjectorInterface {
	readonly #options: InjectorOptions
	readonly #format: ExecutableFormat

	constructor(options: InjectorOptions) {
		this.#options = options
		this.#format = readExecutableFormat(this.#options.executable)
	}

	get format(): ExecutableFormat {
		return this.#format
	}

	inject(): void {
		new Injection(this.#options).execute()
	}
}
