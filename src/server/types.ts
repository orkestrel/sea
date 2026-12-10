import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'

// === Compression

/**
 * Represents a size comparison between original and compressed data.
 */
export interface SEACompressionSize {
	readonly original: number
	readonly compressed: number
	readonly ratio: number
}

/**
 * Names a Brotli compression mode.
 *
 * @remarks
 * `generic` — general-purpose data (Brotli mode 0).
 * `text`    — UTF-8 text (Brotli mode 1).
 * `font`    — WOFF2 font data (Brotli mode 2).
 */
export type SEACompressionMode = 'generic' | 'text' | 'font'

/**
 * Represents the result of compressing a single file.
 *
 * @remarks
 * `input`  — absolute path to the original file.
 * `output` — absolute path to the compressed file.
 * `size`   — byte-level comparison.
 */
export interface SEACompressionResult {
	readonly input: string
	readonly output: string
	readonly size: SEACompressionSize
}

/**
 * Summarizes all compressed assets.
 *
 * @remarks
 * Generated after a full directory compression pass.
 */
export interface SEACompressionManifest {
	readonly assets: readonly SEACompressionResult[]
	readonly total: SEACompressionSize
}

/**
 * Represents the progress reported while compressing a directory.
 *
 * @remarks
 * `path`    — absolute path to the file compressed most recently.
 * `current` — number of files compressed so far (1-based).
 * `total`   — total number of compressible files.
 */
export interface SEAProgress {
	readonly path: string
	readonly current: number
	readonly total: number
}

/**
 * Describes the callback `compressDirectory` invokes after each file it compresses.
 *
 * @param result - Compression result of the compressed file.
 * @param index - Zero-based index among the files compressed so far.
 */
export type SEACompressionHandler = (result: SEACompressionResult, index: number) => void

/**
 * Controls how Brotli encodes one file.
 *
 * @remarks
 * `mode`    — Brotli mode. Default: `'generic'`.
 * `quality` — Brotli quality level (0–11). Default: 11.
 */
export interface SEABrotliOptions {
	readonly mode?: SEACompressionMode
	readonly quality?: number
}

/**
 * Controls Brotli compression of one or more directories.
 *
 * @remarks
 * `paths` — directories (relative to `SEAOptions.root`) to compress.
 */
export interface SEACompressionOptions extends SEABrotliOptions {
	readonly paths: readonly string[]
}

// === Platform

/**
 * Represents a platform-specific SEA build configuration.
 *
 * @remarks
 * Describes the native Node binary and code signing commands.
 */
export interface SEAPlatform {
	readonly executable: string
	readonly remove?: readonly string[]
	readonly sign?: readonly string[]
	readonly verify?: readonly string[]
}

// === Shell

/**
 * Configures the execution of a shell command.
 *
 * @remarks
 * `cwd` — working directory. Default: `process.cwd()`.
 * `env` — additional environment variables to merge with `process.env`.
 */
export interface SEAShellOptions {
	readonly cwd?: string
	readonly env?: Readonly<Record<string, string>>
	readonly timeout?: number
	readonly signal?: AbortSignal
}

// === File

/**
 * Configures one append of a source file onto a target file.
 *
 * @remarks
 * `target` — path of the file to append to. Created when it does not exist.
 * `source` — path of the file whose bytes are appended.
 * `chunk`  — read and append chunk size in bytes. Default: 4 MB (`4 * 1024 * 1024`).
 * A smaller value bounds memory use and exercises the streaming loop in tests.
 *
 * A caller that resolves the options through `resolveOptions` refuses a missing
 * or non-string `target` or `source`, and a `chunk` that is not a positive
 * integer, with a `SEAError` whose code is `'STATE'`.
 */
export interface FileAppenderOptions {
	readonly target: string
	readonly source: string
	readonly chunk?: number
}

/**
 * Represents the owner of the read cursor of one file append.
 *
 * @remarks
 * Streams `source` onto `target` in `chunk`-sized reads, so a multi-hundred-megabyte
 * blob is never fully buffered. One instance serves one append: its cursor is
 * instance state and `execute()` restarts it from byte zero.
 */
export interface FileAppenderInterface {
	/**
	 * Appends every byte of `source` onto `target`.
	 *
	 * @remarks
	 * A read that returns zero bytes ends the append, which is the normal end-of-file
	 * signal for a source that shrank between the size read and the copy.
	 *
	 * @throws Error from `node:fs` when `source` cannot be opened or read, or when `target` cannot be appended to
	 */
	execute(): void
}

/**
 * Configures one copy of a byte range between two open file descriptors.
 *
 * @remarks
 * `source` — open, readable file descriptor to copy from.
 * `target` — open, writable file descriptor to copy to. Bytes land at the descriptor's current position.
 * `start`  — byte offset in `source` where the range begins.
 * `length` — number of bytes to copy. A value of `0` or less copies nothing.
 * `chunk`  — read and write chunk size in bytes. Default: 4 MB (`4 * 1024 * 1024`).
 *
 * A caller that resolves the options through `resolveOptions` refuses a descriptor,
 * `start`, or `length` that is not a number, and a `chunk` that is not a positive
 * integer, with a `SEAError` whose code is `'STATE'`.
 */
export interface FileCopierOptions {
	readonly source: number
	readonly target: number
	readonly start: number
	readonly length: number
	readonly chunk?: number
}

/**
 * Represents the owner of the position and remaining count of one range copy.
 *
 * @remarks
 * One instance serves one range: its position and remaining count are instance
 * state, and `execute()` restarts them from `start` and `length`.
 */
export interface FileCopierInterface {
	/**
	 * Copies `length` bytes from `source`, beginning at `start`, onto `target`.
	 *
	 * @throws SEAError with code `'OUTPUT'` when `source` ends before `length` bytes have been copied
	 * @throws Error from `node:fs` when a descriptor cannot be read from or written to
	 */
	execute(): void
}

/**
 * Configures the patch of one sentinel fuse inside an executable.
 *
 * @remarks
 * `executable` — path of the executable to patch in place.
 * `fuse`       — sentinel fuse string, without its `:0` or `:1` suffix.
 *
 * A caller that resolves the options through `resolveOptions` refuses a missing
 * or non-string `executable` or `fuse` with a `SEAError` whose code is `'STATE'`.
 */
export interface FusePatcherOptions {
	readonly executable: string
	readonly fuse: string
}

/**
 * Represents the owner of the scan cursor of one sentinel fuse patch.
 *
 * @remarks
 * Searches the executable in 64 MB chunks with overlap, so any file size is
 * handled without buffering the whole file. One instance serves one patch: its
 * cursor is instance state and `execute()` restarts it from byte zero.
 */
export interface FusePatcherInterface {
	/**
	 * Flips the sentinel fuse from `:0` to `:1`, and leaves a fuse that already reads `:1` untouched.
	 *
	 * @throws SEAError with code `'FUSE'` when the fuse is not found in the executable
	 * @throws SEAError with code `'FUSE'` when the fuse value cannot be read
	 * @throws SEAError with code `'FUSE'` when the fuse carries a value other than `:0` or `:1`
	 * @throws Error from `node:fs` when the executable cannot be opened for reading and writing
	 */
	execute(): void
}

// === Injector

/**
 * Names an executable binary format detected from file header magic bytes.
 */
export type ExecutableFormat = 'pe' | 'elf' | 'macho'

/**
 * Holds an ELF `PT_NOTE` entry's header bytes and the on-disk size of the whole entry.
 *
 * @remarks
 * `header` — the namesz/descsz/type words followed by the NUL-terminated,
 * four-byte-padded note name.
 * `total`  — bytes the complete entry occupies on disk: `header` plus the
 * four-byte-padded blob written after it.
 */
export interface ELFNoteHeader {
	readonly header: Buffer
	readonly total: number
}

/**
 * Holds one ELF64 program header entry.
 *
 * @remarks
 * Transliterates the `Elf64_Phdr` structure of the ELF64 specification field for
 * field, with the `p_` prefix dropped: `type` is `p_type`, `flags` is `p_flags`,
 * `offset` is `p_offset`, `vaddr` is `p_vaddr`, `paddr` is `p_paddr`, `filesz` is
 * `p_filesz`, `memsz` is `p_memsz`, and `align` is `p_align`. Every 64-bit field is
 * carried as a `number` because an executable's offsets stay far inside the safe
 * integer range.
 */
export interface ELFProgramHeader {
	readonly type: number
	readonly flags: number
	readonly offset: number
	readonly vaddr: number
	readonly paddr: number
	readonly filesz: number
	readonly memsz: number
	readonly align: number
}

/**
 * Holds the identifier of one PE resource directory level.
 *
 * @remarks
 * Projects a PE `IMAGE_RESOURCE_DIRECTORY` entry's integer identifier onto
 * `id` and its optional string name onto `name` when the entry is named.
 */
export interface PEResourceKey {
	readonly id: number
	readonly name: string | undefined
}

/**
 * Holds the RVA and byte count of a PE resource data entry.
 *
 * @remarks
 * Projects the `OffsetToData` and `Size` fields of a PE
 * `IMAGE_RESOURCE_DATA_ENTRY` structure onto `rva` and `size`.
 */
export interface PEResourceSlice {
	readonly rva: number
	readonly size: number
}

/**
 * Holds one leaf of a PE resource directory tree.
 *
 * @remarks
 * Flattens the path a resource takes through the three directory levels of the PE
 * `IMAGE_RESOURCE_DIRECTORY` tree — type, name, language — onto the
 * `IMAGE_RESOURCE_DATA_ENTRY` it ends at. `category` carries the level-0 type
 * key and `entry` carries the level-1 name key, each holding an integer `id`
 * and an optional `name`. `codepage` is `CodePage`, and `slice` projects
 * `OffsetToData` and `Size` onto `rva` and `size`.
 */
export interface PEResourceLeaf {
	readonly category: PEResourceKey
	readonly entry: PEResourceKey
	readonly language: number
	readonly codepage: number
	readonly slice: PEResourceSlice
}

/**
 * Holds one language entry of a PE resource name directory.
 *
 * @remarks
 * `leaf` indexes the {@link PEResourceLeaf} this entry's bytes come from
 * within the leaf list gathered from the original executable, and `size` and
 * `codepage` project the PE `IMAGE_RESOURCE_DATA_ENTRY` `Size` and `CodePage`
 * fields. A `leaf` of `-1` marks the entry the injector is adding, whose bytes
 * are streamed from the blob file rather than copied from an existing leaf.
 */
export interface PEResourceEntry {
	readonly language: number
	readonly codepage: number
	readonly leaf: number
	readonly size: number
}

/**
 * Holds the virtual address span of a PE section.
 *
 * @remarks
 * Projects the `VirtualAddress` and `Misc.VirtualSize` fields of a PE
 * `IMAGE_SECTION_HEADER` structure onto `address` and `size`.
 */
export interface PESectionRegion {
	readonly address: number
	readonly size: number
}

/**
 * Holds the raw file-byte span of a PE section.
 *
 * @remarks
 * Projects the `PointerToRawData` and `SizeOfRawData` fields of a PE
 * `IMAGE_SECTION_HEADER` structure onto `offset` and `size`.
 */
export interface PESectionSlice {
	readonly offset: number
	readonly size: number
}

/**
 * Holds one PE section table entry.
 *
 * @remarks
 * Projects the PE `IMAGE_SECTION_HEADER` structure: `name` is `Name` with its
 * trailing NUL padding stripped, `virtual` maps `VirtualAddress` and
 * `Misc.VirtualSize`, `raw` maps `PointerToRawData` and `SizeOfRawData`, and
 * `characteristics` is `Characteristics`. `offset` is not a header field: it
 * records the file offset the entry was read from, so a later write lands on
 * the same bytes.
 */
export interface PESection {
	readonly name: string
	readonly virtual: PESectionRegion
	readonly raw: PESectionSlice
	readonly characteristics: number
	readonly offset: number
}

/**
 * Configures the injection of a resource into an executable.
 *
 * @remarks
 * `executable` — absolute path to the target executable.
 * `resource`   — resource identifier (for example `"NODE_SEA_BLOB"`).
 * `blob`       — absolute path to the data file to inject.
 * `fuse`       — when set, patches the fuse from `:0` to `:1` after injection.
 * `macho`      — Mach-O specific options group; its `segment` defaults to `"NODE_SEA"`.
 * `overwrite`  — replace an existing resource with the same name. Default: `true`.
 *
 * A caller that resolves the options through `resolveOptions` refuses a missing
 * or non-string `executable`, `resource`, or `blob`, a non-string `fuse`, a
 * `macho` group that is not an object or whose `segment` is not a string, and a
 * non-boolean `overwrite` with a `SEAError` whose code is `'STATE'`. It resolves
 * `overwrite` to `true` and `macho.segment` to `"NODE_SEA"` when omitted.
 */
export interface InjectorOptions {
	readonly executable: string
	readonly resource: string
	readonly blob: string
	readonly fuse?: string
	readonly macho?: InjectorMachOOptions
	readonly overwrite?: boolean
}

/**
 * Configures Mach-O specific injector behavior.
 *
 * @remarks
 * `segment` — Mach-O segment name. Default: `"NODE_SEA"`.
 */
export interface InjectorMachOOptions {
	readonly segment?: string
}

/**
 * Represents a cross-platform binary resource injector.
 *
 * @remarks
 * Injects arbitrary data into PE (Windows), ELF (Linux), and Mach-O (macOS)
 * executables using streaming file I/O. No WASM or external tools required.
 */
export interface InjectorInterface {
	/** Holds the detected executable format of the target binary. */
	readonly format: ExecutableFormat
	/** Injects the resource data into the executable. */
	inject(): void
}

/**
 * Represents the owner of the resource and layout cursors of one executable injection.
 *
 * @remarks
 * Takes {@link InjectorOptions} and reads the executable format from the file's
 * magic bytes. It injects the blob into a PE, ELF, or Mach-O executable with
 * streaming file I/O, then patches the sentinel fuse when `fuse` is set, and
 * recomputes the PE checksum last so it covers the fuse mutation. One instance
 * serves one injection: its cursors are instance state.
 */
export interface InjectionInterface {
	/**
	 * Injects the blob into the executable in place, patches the sentinel fuse, and refreshes the PE checksum.
	 *
	 * @throws SEAError with code `'FORMAT'` when the executable is malformed, of an unknown or unsupported format, or of an unsupported layout for its format
	 * @throws SEAError with code `'ROOM'` when the executable has no room for the new section entry or load command, or an unsupported `__LINKEDIT` layout
	 * @throws SEAError with code `'INJECT'` when the resource already exists and `overwrite` is `false`, when a PE resource RVA cannot be resolved, when the Mach-O load command size does not match, when the Mach-O section is missing after the write, or when the injected ELF note is not reachable through a mapped segment
	 * @throws SEAError with code `'OUTPUT'` when the blob range cannot be copied because the source ends early, or when finalizing the executable fails
	 * @throws SEAError with code `'FUSE'` when the sentinel fuse patch fails
	 * @throws Error from `node:fs` when the executable or the blob cannot be read or written
	 */
	execute(): void
}

// === Asset

/**
 * Holds the minimal data needed to create an {@link AssetInterface}.
 *
 * @remarks
 * `key`        — the asset's lookup key (for example `"client.html.br"`).
 * `content`    — raw asset bytes.
 * `compressed` — whether `content` is Brotli-compressed. Default: inferred
 * from a `.br` suffix on `key`.
 */
export interface AssetInput {
	readonly key: string
	readonly content: ArrayBuffer
	readonly compressed?: boolean
}

/**
 * Represents a single named asset wrapping its key, content buffer, and compression flag.
 */
export interface AssetInterface {
	readonly key: string
	readonly content: ArrayBuffer
	readonly compressed: boolean
}

/** Lists the events emitted by an {@link AssetManagerInterface}. */
export type AssetManagerEventMap = {
	readonly register: readonly [asset: AssetInterface]
	readonly load: readonly [keys: readonly string[]]
	readonly clear: readonly []
	readonly error: readonly [error: unknown]
}

/**
 * Configures the creation of an {@link AssetManagerInterface}.
 *
 * @remarks
 * `root`   — project root used to resolve the configured `assets` paths. Default: `process.cwd()`.
 * `assets` — key→path mapping for the assets `load()` reads from disk. Each path is
 * relative to `root`. `load()` registers every path that exists under its key and
 * emits one `error` for each configured path that is missing.
 */
export interface AssetManagerOptions {
	readonly on?: EmitterHooks<AssetManagerEventMap>
	readonly error?: EmitterErrorHandler
	readonly root?: string
	readonly assets?: Readonly<Record<string, string>>
}

/**
 * Represents a named asset collection with SEA and disk loading.
 *
 * @remarks
 * In SEA mode, embedded assets are loaded automatically at construction.
 * Outside SEA, `load()` reads the paths `assets` configures from disk.
 */
export interface AssetManagerInterface {
	/** Holds the emitter reporting the register, load, clear, and error events. */
	readonly emitter: EmitterInterface<AssetManagerEventMap>
	/** Holds the number of assets registered so far. */
	readonly count: number
	/** Looks up one registered asset by key. */
	asset(key: string): AssetInterface | undefined
	/** Lists every registered asset, in registration order. */
	assets(): readonly AssetInterface[]
	/** Lists every registered asset key, in registration order. */
	keys(): readonly string[]
	/** Registers one asset, or every asset of a list. */
	register(input: AssetInput | readonly AssetInput[]): void
	/** Loads the configured assets from disk, and registers nothing inside SEA mode. */
	load(): void
	/** Removes every registered asset without destroying the manager. */
	clear(): void
	/** Clears every registered asset and tears down the emitter. */
	destroy(): void
}

// === SEA

/**
 * Names the overall status of the SEA build.
 */
export type SEAStatus = 'idle' | 'active' | 'done' | 'error'

/**
 * Names the machine-readable error code carried by every {@link SEAError}.
 *
 * @remarks
 * `PLATFORM` — unsupported or misdetected platform.
 * `ENTRY`    — invalid or missing entry point.
 * `ASSET`    — invalid asset key or content.
 * `BLOB`     — SEA blob generation failure.
 * `FORMAT`   — unrecognized executable binary format.
 * `INJECT`   — resource injection failure.
 * `ROOM`     — host binary layout the injector cannot write into: no room for a new
 *             section entry or load command, or a `__LINKEDIT` layout it does not support.
 * `FUSE`     — sentinel fuse patch failure.
 * `SIGN`     — code signing failure.
 * `SHELL`    — shell command exited non-zero.
 * `TIMEOUT`  — shell command exceeded its timeout.
 * `ABORT`    — operation aborted through `AbortSignal`.
 * `OUTPUT`   — final executable write/finalize failure.
 * `STATE`    — invalid internal state or argument.
 * `BROWSER`  — invalid or unsupported URL passed to `openBrowser`.
 */
export type SEAErrorCode =
	| 'PLATFORM'
	| 'ENTRY'
	| 'ASSET'
	| 'BLOB'
	| 'FORMAT'
	| 'INJECT'
	| 'ROOM'
	| 'FUSE'
	| 'SIGN'
	| 'SHELL'
	| 'TIMEOUT'
	| 'ABORT'
	| 'OUTPUT'
	| 'STATE'
	| 'BROWSER'

/**
 * Names the SEA entry point module format.
 *
 * @remarks
 * `cjs` — CommonJS entry (Node default).
 * `esm` — ECMAScript module entry (requires Node >= 25.7).
 */
export type SEAEntryFormat = 'cjs' | 'esm'

/**
 * Describes the SEA entry point.
 *
 * @remarks
 * `path`   — path to the entry point to embed.
 * `format` — module format of the entry point. Default: `'cjs'`.
 */
export interface SEAEntryOptions {
	readonly path: string
	readonly format?: SEAEntryFormat
}

/**
 * Controls generated SEA blob behavior.
 *
 * @remarks
 * `cache`    — maps to the SEA config `useCodeCache`. Default: `true`.
 * `snapshot` — maps to the SEA config `useSnapshot`. Default: `false`.
 */
export interface SEABlobOptions {
	readonly cache?: boolean
	readonly snapshot?: boolean
}

/** Lists the events emitted by a {@link SEAInterface}. */
export type SEAEventMap = {
	readonly compress: readonly [compression: SEACompressionManifest | undefined]
	readonly progress: readonly [progress: SEAProgress]
	readonly blob: readonly [blob: string]
	readonly assemble: readonly [executable: string]
	readonly complete: readonly [result: SEAResult]
	readonly error: readonly [error: unknown]
}

/**
 * Configures the creation of a SEA build.
 *
 * @remarks
 * `name`        — output executable name (no extension).
 * `entry`       — the entry point to embed (path and module format).
 * `output`      — directory for the final executable.
 * `assets`      — key→path mapping for SEA embedded assets. When compression
 * writes a mapped path's Brotli output, the blob embeds that output under the
 * original key without mutating this record. Other entries keep their paths.
 * `compression` — directories to Brotli-compress before embedding.
 * `windows`     — Windows-specific build options (console/GUI terminal).
 * `root`        — project root directory. Default: `process.cwd()`.
 * `signal`      — an `AbortSignal` that cancels the build in progress.
 * `timeout`     — milliseconds allowed for each spawned shell command. Omit to disable the timeout.
 * `blob`        — options controlling generated SEA blob behavior.
 */
export interface SEAOptions {
	readonly on?: EmitterHooks<SEAEventMap>
	readonly error?: EmitterErrorHandler
	readonly name: string
	readonly entry: SEAEntryOptions
	readonly output: string
	readonly assets?: Readonly<Record<string, string>>
	readonly compression?: SEACompressionOptions
	readonly windows?: SEAWindowsOptions
	readonly root?: string
	readonly signal?: AbortSignal
	readonly timeout?: number
	readonly blob?: SEABlobOptions
}

/**
 * Configures Windows-specific SEA build behavior.
 *
 * @remarks
 * `terminal` — whether the built executable keeps a console window (PE
 * console subsystem). Defaults to `true`. Set `false` to build a
 * GUI-subsystem binary that launches without a terminal — warning: when
 * launched without an attached console, a GUI-subsystem Node binary has no
 * valid stdio, so `process.stdout`/`stderr`/`stdin` are detached and console
 * output is discarded; use only for windowless apps.
 * `sign`      — Authenticode signing options. When present, the assembled
 * executable is signed with `signtool` (and verified) as the last content
 * mutation before the atomic finalize; when absent, the output is unsigned
 * and `SEAResult.signed` is `false`.
 *
 * These options apply only when the build host is Windows — there is no
 * cross-compilation, so building on a non-Windows host ignores `windows.*`.
 */
export interface SEAWindowsOptions {
	readonly terminal?: boolean
	readonly sign?: SEAWindowsSignOptions
}

/**
 * Describes the Windows Authenticode signing options passed through to `signtool`.
 *
 * @remarks
 * `file`       — path to a `.pfx`/`.p12` certificate file (`signtool /f`).
 * `password`   — certificate password (`signtool /p`). Sensitive: never
 * logged and never included in a thrown error's message or `context`.
 * `thumbprint` — SHA1 thumbprint of a certificate already installed in the
 * Windows certificate store (`signtool /sha1`).
 * `timestamp`  — RFC3161 timestamp server URL (`signtool /tr`, paired with
 * `/td <digest>`).
 * `digest`     — file digest algorithm (`signtool /fd`). Default: `'sha256'`.
 *
 * Exactly one of `file` or `thumbprint` must be supplied — they identify two
 * different certificate sources and are mutually exclusive. `password`
 * pairs with `file` (a store-resident certificate referenced by
 * `thumbprint` has no associated password to supply here).
 */
export interface SEAWindowsSignOptions {
	readonly file?: string
	readonly password?: string
	readonly thumbprint?: string
	readonly timestamp?: string
	readonly digest?: string
}

/**
 * Represents the result of a successful SEA build.
 *
 * @remarks
 * `executable`  — absolute path to the output binary.
 * `platform`    — platform identifier (for example `"win32"`, `"darwin"`).
 * `size`        — file size of the executable in bytes.
 * `duration`    — build time in milliseconds.
 * `compression` — compression manifest when directories were compressed.
 * `signed`      — whether the executable was code-signed.
 * `stripped`    — whether the signature-strip step ran before injection. It is
 * `true` on a Windows build even when the copied binary carried no signature.
 * `terminal`    — `true` when a console window is retained, `false` for a
 * GUI-subsystem build; `undefined` on non-Windows platforms.
 */
export interface SEAResult {
	readonly executable: string
	readonly platform: string
	readonly size: number
	readonly duration: number
	readonly compression?: SEACompressionManifest
	readonly signed: boolean
	readonly stripped: boolean
	readonly terminal?: boolean
}

/**
 * Represents a SEA build orchestrator.
 *
 * @remarks
 * Compresses assets, generates the SEA blob, copies the Node binary,
 * injects the blob through the built-in Injector, and handles platform-specific signing.
 */
export interface SEAInterface {
	/** Holds the emitter reporting each build stage as it completes. */
	readonly emitter: EmitterInterface<SEAEventMap>
	/** Holds the phase the build has reached. */
	readonly status: SEAStatus
	/**
	 * Runs the compress, blob, and assemble stages and returns the build result.
	 *
	 * @throws SEAError with the `SEAErrorCode` of the stage that failed, after `status` becomes `'error'`
	 */
	execute(): Promise<SEAResult>
	/** Tears down the emitter. */
	destroy(): void
}

/**
 * Represents the result of assembling the executable of a SEA build.
 *
 * @remarks
 * `executable` — absolute path to the finalized output binary.
 * `signed`     — whether the executable was code-signed.
 * `stripped`   — whether the signature-strip step ran before injection. It is
 * `true` on a Windows build even when the copied binary carried no signature.
 * `terminal`   — `true` when a console window is retained, `false` for a
 * GUI-subsystem build; `undefined` unless the build host is Windows and the
 * copied binary is a PE executable.
 */
export interface SEAAssemblyResult {
	readonly executable: string
	readonly signed: boolean
	readonly stripped: boolean
	readonly terminal?: boolean
}

/**
 * Configures the collaborators one SEA construction shares with its owning build.
 *
 * @remarks
 * `emitter` — the build's emitter. The construction emits `compress`, `progress`,
 * and `assemble` on it and never destroys it.
 *
 * A caller that resolves the options through `resolveOptions` refuses a missing
 * `emitter` with a `SEAError` whose code is `'STATE'`. The build's `SEAOptions`
 * stay the constructor's primary input. The construction reads the abort
 * `signal` from them, so the hooks in `on` and `error` are the owning build's
 * alone and the construction reads neither.
 */
export interface SEAConstructionOptions {
	readonly emitter: EmitterInterface<SEAEventMap>
}

/**
 * Represents the owner of the assembly state of one SEA build.
 *
 * @remarks
 * Compresses the configured directories, then assembles the executable through
 * copy, strip, inject, sign, and verify in a sibling temporary file. One
 * instance serves one build: its signed, stripped, and terminal facts are
 * instance state.
 */
export interface SEAConstructionInterface {
	/**
	 * Compresses every existing configured directory and emits `progress` after each file and `compress` once.
	 *
	 * @remarks
	 * Emits `compress` with `undefined` and returns `undefined` when no compression
	 * paths are configured. A configured path that does not exist is skipped.
	 *
	 * @param root - Path of the build root that the configured compression paths resolve against
	 * @returns The manifest of every compressed asset, or `undefined` when nothing is configured to compress
	 * @throws SEAError with code `'ASSET'` when a compression path resolves outside `root`
	 * @throws SEAError with code `'OUTPUT'` when a compressed output path is an existing symlink
	 * @throws SEAError with code `'ABORT'` when the build was aborted
	 */
	compress(root: string): SEACompressionManifest | undefined
	/**
	 * Assembles the output executable from the running Node binary and the SEA blob, and emits `assemble`.
	 *
	 * @remarks
	 * Works in a sibling temporary file. A failure removes that file and leaves the
	 * prior output untouched; success moves it over the final path.
	 *
	 * @param root - Path of the build root that the configured output directory resolves against
	 * @param blob - Absolute path of the generated SEA blob to inject
	 * @returns The finalized executable path with its signed, stripped, and terminal facts
	 * @throws SEAError with code `'PLATFORM'` when the host platform is not supported
	 * @throws SEAError with code `'ABORT'` when the build was aborted
	 * @throws SEAError with code `'SIGN'` when stripping, signing, or verifying the signature fails
	 * @throws SEAError with code `'FORMAT'` when stripping the PE signature or reading the executable format fails, or when injecting the blob fails
	 * @throws SEAError with code `'ROOM'`, `'INJECT'`, or `'FUSE'` when injecting the blob fails
	 * @throws SEAError with code `'OUTPUT'` when copying the blob range or finalizing the executable fails
	 */
	assemble(root: string, blob: string): SEAAssemblyResult
}
