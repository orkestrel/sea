import type { EmitterInterface } from '@orkestrel/emitter'
import type {
	SEAAssemblyResult,
	SEACompressionManifest,
	SEAConstructionInterface,
	SEAConstructionOptions,
	SEAEventMap,
	SEAOptions,
} from '../types.js'
import { chmodSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
	isError,
	isFunction,
	isObject,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import {
	SEA_BLOB_RESOURCE,
	SEA_SENTINEL_FUSE,
	WINDOWS_SUBSYSTEM_CONSOLE,
	WINDOWS_SUBSYSTEM_GUI,
} from '../constants.js'
import {
	buildSignCommand,
	compressDirectory,
	computeCompressionSize,
	ensureContained,
	ensureNotAborted,
	executeShell,
	finalizeExecutable,
	isCompressible,
	isPEExecutable,
	patchPESubsystem,
	resolvePlatform,
	stripPESignature,
	walkDirectory,
} from '../helpers.js'
import { SEAError } from '../errors.js'
import { Injector } from '../injectors/Injector.js'

/**
 * Compresses the configured directories and assembles the executable of one SEA build.
 *
 * @remarks
 * `compress` Brotli-compresses every existing configured directory and reports each
 * file on the build's emitter. `assemble` copies the running Node binary into a
 * sibling temporary file, strips, injects, signs, and verifies it there, and moves
 * the finished file over the final path. The abort `signal` is read from the build's
 * options, and the emitter is the build's own and is never destroyed here.
 *
 * @param options - SEA build options the construction reads: the output name, the entry point, the output directory, and the optional compression, Windows, `signal`, and `timeout` settings
 * @param collaborators - The collaborators the build shares with the construction: its emitter
 * @throws SEAError with code `'STATE'` when `collaborators.emitter` is missing or is not an emitter
 *
 * @example
 * ```ts
 * const emitter = createEmitter<SEAEventMap>()
 * const construction = new SEAConstruction(
 *     { name: 'myapp', entry: { path: 'dist/server/serve.cjs' }, output: 'dist/sea' },
 *     { emitter },
 * )
 * const manifest = construction.compress(process.cwd()) // undefined: no compression paths
 * ```
 */
export class SEAConstruction implements SEAConstructionInterface {
	readonly #options: SEAOptions
	readonly #emitter: EmitterInterface<SEAEventMap>
	#total = 0
	#current = 0
	#signed = false
	#stripped = false
	#terminal: boolean | undefined

	constructor(options: SEAOptions, collaborators: SEAConstructionOptions) {
		const resolved = resolveOptions(
			collaborators,
			{
				emitter: requiredOption(
					(value): value is EmitterInterface<SEAEventMap> =>
						isObject(value) && 'emit' in value && isFunction(value.emit),
				),
			},
			{
				door: 'SEAConstruction',
				refuse: (fault) =>
					new SEAError('STATE', optionFaultToError(fault, 'SEAConstruction').message),
			},
		)
		this.#options = options
		this.#emitter = resolved.emitter
	}

	compress(root: string): SEACompressionManifest | undefined {
		const compression = this.#options.compression
		if (compression === undefined || compression.paths.length === 0) {
			this.#emitter.emit('compress', undefined)
			return undefined
		}

		this.#total = 0
		this.#current = 0

		const directories: string[] = []
		for (const path of compression.paths) {
			const candidate = resolve(root, path)
			if (!existsSync(candidate)) continue
			ensureNotAborted(this.#options.signal)
			const directory = ensureContained(root, path)
			directories.push(directory)
			this.#total += walkDirectory(directory).filter(isCompressible).length
		}

		const assets: Array<SEACompressionManifest['assets'][number]> = []

		for (const directory of directories) {
			ensureNotAborted(this.#options.signal)
			const manifest = compressDirectory(directory, compression, (result) => {
				this.#current += 1
				this.#emitter.emit('progress', {
					path: result.input,
					current: this.#current,
					total: this.#total,
				})
			})
			assets.push(...manifest.assets)
		}

		const manifest: SEACompressionManifest = {
			assets,
			total: computeCompressionSize(
				assets.reduce((sum, asset) => sum + asset.size.original, 0),
				assets.reduce((sum, asset) => sum + asset.size.compressed, 0),
			),
		}

		this.#emitter.emit('compress', manifest)
		return manifest
	}

	// Assembles through strip, inject, sign, and verify in a sibling temporary file.
	// A failure removes that temporary file and preserves the prior output.
	assemble(root: string, blob: string): SEAAssemblyResult {
		const platform = resolvePlatform()
		if (platform === undefined) {
			throw new SEAError('PLATFORM', `Unsupported platform: ${process.platform}`, {
				platform: process.platform,
			})
		}

		const output = resolve(root, this.#options.output)
		const ext = process.platform === 'win32' ? '.exe' : ''
		const name = process.platform === 'win32' ? `${this.#options.name}.exe` : this.#options.name
		const finalOutput = join(output, name)
		const temp = join(output, `.${this.#options.name}-${randomUUID()}.tmp${ext}`)
		const shell = {
			...(this.#options.signal === undefined ? {} : { signal: this.#options.signal }),
			...(this.#options.timeout === undefined ? {} : { timeout: this.#options.timeout }),
		}

		try {
			if (process.platform === 'darwin') {
				ensureNotAborted(this.#options.signal)
				copyFileSync(process.execPath, temp)
				chmodSync(temp, 0o755)

				if (platform.remove !== undefined) {
					ensureNotAborted(this.#options.signal)
					try {
						executeShell([...platform.remove, temp], shell)
					} catch (thrown: unknown) {
						throw new SEAError('SIGN', 'Failed to strip existing signature', {
							cause: isError(thrown) ? thrown.message : String(thrown),
						})
					}
					this.#stripped = true
				}

				ensureNotAborted(this.#options.signal)
				const injector = new Injector({
					executable: temp,
					resource: SEA_BLOB_RESOURCE,
					blob,
					fuse: SEA_SENTINEL_FUSE,
					macho: { segment: 'NODE_SEA' },
				})
				injector.inject()

				if (platform.sign !== undefined) {
					ensureNotAborted(this.#options.signal)
					try {
						executeShell([...platform.sign, temp], shell)
					} catch (thrown: unknown) {
						throw new SEAError('SIGN', 'Failed to sign executable', {
							cause: isError(thrown) ? thrown.message : String(thrown),
						})
					}

					if (platform.verify !== undefined) {
						ensureNotAborted(this.#options.signal)
						try {
							executeShell([...platform.verify, temp], shell)
						} catch (thrown: unknown) {
							throw new SEAError('SIGN', 'Signature verification failed', {
								cause: isError(thrown) ? thrown.message : String(thrown),
							})
						}
					}

					this.#signed = true
				}
			} else if (process.platform === 'win32') {
				ensureNotAborted(this.#options.signal)
				copyFileSync(process.execPath, temp)

				stripPESignature(temp)
				this.#stripped = true

				if (isPEExecutable(temp)) {
					this.#terminal = this.#options.windows?.terminal !== false
					const value = this.#terminal ? WINDOWS_SUBSYSTEM_CONSOLE : WINDOWS_SUBSYSTEM_GUI
					patchPESubsystem(temp, value)
				}

				ensureNotAborted(this.#options.signal)
				const injector = new Injector({
					executable: temp,
					resource: SEA_BLOB_RESOURCE,
					blob,
					fuse: SEA_SENTINEL_FUSE,
				})
				injector.inject()

				const sign = this.#options.windows?.sign
				if (sign !== undefined) {
					ensureNotAborted(this.#options.signal)
					// Resolve the certificate file against the SAME base #validate
					// checked existence against — buildSignCommand's argv is passed
					// through executeShell without a cwd, so a relative sign.file would
					// otherwise resolve against process.cwd(), a different file.
					const signInput =
						sign.file !== undefined ? { ...sign, file: resolve(root, sign.file) } : sign
					const signArgs = buildSignCommand(signInput, temp)
					try {
						executeShell(signArgs, shell)
					} catch {
						throw new SEAError('SIGN', 'Windows signing failed', { executable: temp })
					}
					this.#signed = true

					if (platform.verify !== undefined) {
						ensureNotAborted(this.#options.signal)
						try {
							executeShell([...platform.verify, temp], shell)
						} catch {
							throw new SEAError('SIGN', 'Signature verification failed', { executable: temp })
						}
					}
				}
			} else {
				ensureNotAborted(this.#options.signal)
				copyFileSync(process.execPath, temp)
				chmodSync(temp, 0o755)

				ensureNotAborted(this.#options.signal)
				const injector = new Injector({
					executable: temp,
					resource: SEA_BLOB_RESOURCE,
					blob,
					fuse: SEA_SENTINEL_FUSE,
				})
				injector.inject()
			}

			finalizeExecutable(temp, finalOutput)
		} catch (thrown: unknown) {
			rmSync(temp, { force: true })
			throw thrown
		}

		this.#emitter.emit('assemble', finalOutput)
		return {
			executable: finalOutput,
			signed: this.#signed,
			stripped: this.#stripped,
			...(this.#terminal === undefined ? {} : { terminal: this.#terminal }),
		}
	}
}
