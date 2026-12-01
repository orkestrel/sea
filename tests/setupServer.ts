// Server-test setup — node-only helpers, loaded after `setup.ts` for the node
// `src:server` (and `guides`) projects. `node:fs` / `node:path` imports belong
// here, never in `setup.ts`. Anchor every path to `WORKSPACE_ROOT` so the
// runner's cwd never matters.

import type { InjectorOptions, SEAInterface, SEAOptions, SEAWindowsSignOptions } from '@src/server'
import type {
	Matrix,
	MatrixCase,
	MatrixValue,
	StateScenario,
	StateTransition,
} from '@orkestrel/test'
import type { ScratchInterface } from '@orkestrel/test/server'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
	buildMatrixSubjects,
	filterMatrixDistinct,
	parseMatrix,
	resolveMatrix,
	resolveRoot,
} from '@orkestrel/test'
import { createScratch, destroyScratch, readMatrix } from '@orkestrel/test/server'
import {
	alignELFNoteSize,
	buildSignCommand,
	createSEA,
	ELF_CLASS_64,
	ELF_DATA_LSB,
	ELF_PT_NOTE,
	isSEAError,
	MACHO_LC_SEGMENT_64,
	MACHO_MAGIC_64,
	PE32_MAGIC,
	PE32_PLUS_MAGIC,
	PE_MAGIC,
	PE_SECTION_HEADER_SIZE,
	PE_SIGNATURE,
	SEA,
} from '@src/server'

export const WORKSPACE_ROOT = fileURLToPath(resolveRoot(import.meta))

// === Temp directories

/**
 * Runs `fn` with a fresh {@link ScratchInterface} pre-populated with `files`,
 * then destroys it unconditionally — the shared allocate/use/destroy wrapper
 * every SEA/injector test repeats. Allocated under the host temp directory —
 * NOT anchored under `WORKSPACE_ROOT`, because a SEA build writes a real
 * executable that must never land in source control.
 *
 * Teardown goes through `destroyScratch` rather than `ScratchInterface.destroy` because a SEA
 * build spawns shell commands rooted at the allocation, and a host holds that directory for a
 * short interval after the command that held it exits. `destroy` attempts removal exactly once
 * and throws on that hold; `destroyScratch` retries within a budget until the host lets go.
 *
 * @param files - Record of relative path to file content, written before `fn` runs
 * @param fn - Callback receiving the allocated {@link ScratchInterface}
 * @returns The callback's return value
 * @throws The callback's own error, or an `Error` when the host never releases the allocation.
 */
export async function withTestDir<T>(
	files: Record<string, string>,
	fn: (scratch: ScratchInterface) => Promise<T> | T,
): Promise<T> {
	const scratch = createScratch({ prefix: 'sea-test-', files })
	try {
		return await fn(scratch)
	} finally {
		await destroyScratch(scratch)
	}
}

// === Option builders

/**
 * Builds valid {@link SEAOptions} for a test — `name`, `entry`, and `output`
 * default to a minimal working scenario; override any field to exercise a
 * specific case.
 */
export function createSEAOptions(overrides?: Partial<SEAOptions>): SEAOptions {
	return {
		name: 'sea-test',
		entry: { path: 'entry.cjs' },
		output: 'dist',
		...overrides,
	}
}

/**
 * Builds valid {@link InjectorOptions} for a test — `resource` defaults to the
 * standard SEA blob resource name.
 */
export function createInjectorOptions(options: {
	readonly executable: string
	readonly blob: string
	readonly resource?: string
	readonly fuse?: string
	readonly overwrite?: boolean
	readonly macho?: InjectorOptions['macho']
}): InjectorOptions {
	return {
		executable: options.executable,
		resource: options.resource ?? 'NODE_SEA_BLOB',
		blob: options.blob,
		...(options.fuse === undefined ? {} : { fuse: options.fuse }),
		...(options.overwrite === undefined ? {} : { overwrite: options.overwrite }),
		...(options.macho === undefined ? {} : { macho: options.macho }),
	}
}

// === Binary fixture builders (Injector tests)
//
// Synthetic executables containing exactly the fields the Injector parses —
// enough to exercise real injection logic against real byte layouts, never
// against real toolchain output: no network, deterministic.

/** Options for {@link buildPeFixture}. */
export interface PeFixtureOptions {
	/** Build a PE32+ (64-bit) optional header instead of PE32. Default: false. */
	readonly plus?: boolean
	/** Include a pre-existing `.rsrc` section with one named leaf. Default: false. */
	readonly resources?: boolean
	/** Append a trailing Authenticode certificate blob of this size and point
	 * the security data directory at it (file offset + size), for exercising
	 * {@link stripPESignature}'s certificate-overlay truncation. Default: none. */
	readonly cert?: number
	/** Pad the section table with uninitialized-data section headers until the
	 * gap between it and the first section's data holds less than one section
	 * entry, so the Injector's PE header-room check fails. Default: false. */
	readonly tight?: boolean
}

function alignUp(value: number, alignment: number): number {
	const remainder = value % alignment
	return remainder === 0 ? value : value + (alignment - remainder)
}

function bePeResourceFlag(value: number): number {
	return (value | 0x80000000) >>> 0
}

// Builds the raw bytes of a minimal PE resource directory tree containing one
// existing leaf: type ID 3 (never RT_RCDATA, so the injector's overwrite
// filter never touches it), name "EXISTING", language 0, data "EXISTDAT".
function buildPeResourceFixtureBytes(sectionVa: number): Buffer {
	const buf = Buffer.alloc(114)

	// Root directory (depth 0): 1 ID entry (typeId 3)
	buf.writeUInt16LE(0, 12) // NumberOfNamedEntries
	buf.writeUInt16LE(1, 14) // NumberOfIdEntries
	buf.writeUInt32LE(3, 16) // entry.NameOrId = typeId 3
	buf.writeUInt32LE(bePeResourceFlag(24), 20) // entry.OffsetToData -> subdir @24

	// Type subdirectory (depth 1 entries = names): 1 named entry "EXISTING"
	buf.writeUInt16LE(1, 24 + 12)
	buf.writeUInt16LE(0, 24 + 14)
	buf.writeUInt32LE(bePeResourceFlag(72), 40) // NAME_FLAG | string offset 72
	buf.writeUInt32LE(bePeResourceFlag(48), 44) // subdir @48

	// Name subdirectory (depth 2 entries = languages): 1 ID entry (language 0)
	buf.writeUInt16LE(0, 48 + 12)
	buf.writeUInt16LE(1, 48 + 14)
	buf.writeUInt32LE(0, 64) // language 0
	buf.writeUInt32LE(90, 68) // data entry @90 (no subdir flag)

	// String pool: IMAGE_RESOURCE_DIR_STRING_U "EXISTING"
	buf.writeUInt16LE(8, 72)
	buf.write('EXISTING', 74, 16, 'utf16le')

	// Data entry: DataRVA, Size, CodePage, Reserved
	buf.writeUInt32LE((sectionVa + 106) >>> 0, 90)
	buf.writeUInt32LE(8, 94)
	buf.writeUInt32LE(0, 98)
	buf.writeUInt32LE(0, 102)

	// Leaf data
	buf.write('EXISTDAT', 106, 8, 'ascii')

	return buf
}

/**
 * Builds a minimal but structurally valid synthetic PE image for Injector
 * tests — one `.text` section, header slack for a new section entry, and
 * optionally PE32+ magic, a pre-existing `.rsrc` section, or a section table
 * padded until that slack runs out.
 */
export function buildPeFixture(options?: PeFixtureOptions): Buffer {
	const plus = options?.plus ?? false
	const resources = options?.resources ?? false
	const tight = options?.tight ?? false

	const fileAlignment = 0x200
	const sectionAlignment = 0x1000
	const optionalHeaderSize = plus ? 240 : 224
	const magic = plus ? PE32_PLUS_MAGIC : PE32_MAGIC
	const dataDirRelOffset = plus ? 112 : 96

	const peOffset = 0x80
	const coffOffset = peOffset + 4
	const optionalOffset = coffOffset + 20
	const sectionTableOffset = optionalOffset + optionalHeaderSize

	const baseSections = resources ? 2 : 1
	const textRawOffset = fileAlignment
	const textRawSize = fileAlignment
	const textVa = 0x1000

	// Each filler header consumes one entry's worth of the gap between the
	// section table's end and the first section's data, so consuming every
	// whole entry leaves a remainder smaller than one entry — the exact
	// condition `#injectPE` refuses before it writes anything. The fillers
	// carry no file bytes (PointerToRawData 0), so the first section's offset
	// stays where the roomy layout puts it.
	const baseSlack = textRawOffset - (sectionTableOffset + baseSections * PE_SECTION_HEADER_SIZE)
	const fillerSections = tight ? Math.floor(baseSlack / PE_SECTION_HEADER_SIZE) : 0
	const numberOfSections = baseSections + fillerSections

	const rsrcVa = 0x2000
	const resourceBuf = resources ? buildPeResourceFixtureBytes(rsrcVa) : undefined
	const rsrcRawOffset = textRawOffset + textRawSize
	const rsrcRawSize = resourceBuf !== undefined ? alignUp(resourceBuf.length, fileAlignment) : 0

	const fileSize = resources ? rsrcRawOffset + rsrcRawSize : textRawOffset + textRawSize
	const buf = Buffer.alloc(fileSize)

	// DOS header
	buf.writeUInt16LE(PE_MAGIC, 0)
	buf.writeUInt32LE(peOffset, 0x3c)

	// PE signature
	buf.writeUInt32LE(PE_SIGNATURE, peOffset)

	// COFF header
	buf.writeUInt16LE(0x14c, coffOffset)
	buf.writeUInt16LE(numberOfSections, coffOffset + 2)
	buf.writeUInt32LE(0, coffOffset + 4)
	buf.writeUInt32LE(0, coffOffset + 8)
	buf.writeUInt32LE(0, coffOffset + 12)
	buf.writeUInt16LE(optionalHeaderSize, coffOffset + 16)
	buf.writeUInt16LE(0x0102, coffOffset + 18)

	// Optional header — fields at and after +32 (SectionAlignment) share the
	// same byte offsets in PE32 and PE32+ (BaseOfData's 4 bytes are absorbed
	// by ImageBase growing from 4 to 8 bytes), so only Magic/SizeOfOptionalHeader
	// and the data-directory offset differ between the two variants here.
	buf.writeUInt16LE(magic, optionalOffset)
	buf.writeUInt8(0, optionalOffset + 2)
	buf.writeUInt8(0, optionalOffset + 3)
	buf.writeUInt32LE(0, optionalOffset + 4)
	buf.writeUInt32LE(0, optionalOffset + 8)
	buf.writeUInt32LE(0, optionalOffset + 12)
	buf.writeUInt32LE(0x1000, optionalOffset + 16)
	buf.writeUInt32LE(0x1000, optionalOffset + 20)
	buf.writeUInt32LE(0x400000, optionalOffset + 28)
	buf.writeUInt32LE(sectionAlignment, optionalOffset + 32)
	buf.writeUInt32LE(fileAlignment, optionalOffset + 36)
	buf.writeUInt16LE(6, optionalOffset + 40)
	buf.writeUInt16LE(0, optionalOffset + 42)
	buf.writeUInt16LE(0, optionalOffset + 44)
	buf.writeUInt16LE(0, optionalOffset + 46)
	buf.writeUInt16LE(6, optionalOffset + 48)
	buf.writeUInt16LE(0, optionalOffset + 50)
	buf.writeUInt32LE(0, optionalOffset + 52)
	buf.writeUInt32LE(0x10000, optionalOffset + 56) // SizeOfImage (recomputed by the injector)
	buf.writeUInt32LE(fileAlignment, optionalOffset + 60)
	buf.writeUInt32LE(0, optionalOffset + 64) // CheckSum (recomputed by the injector)
	buf.writeUInt16LE(3, optionalOffset + 68)
	buf.writeUInt16LE(0, optionalOffset + 70)
	buf.writeUInt32LE(0x100000, optionalOffset + 72)
	buf.writeUInt32LE(0x1000, optionalOffset + 76)
	buf.writeUInt32LE(0x100000, optionalOffset + 80)
	buf.writeUInt32LE(0x1000, optionalOffset + 84)
	buf.writeUInt32LE(0, optionalOffset + 88)
	buf.writeUInt32LE(16, optionalOffset + 92)

	if (resourceBuf !== undefined) {
		const resourceDirOffset = optionalOffset + dataDirRelOffset + 2 * 8
		buf.writeUInt32LE(rsrcVa, resourceDirOffset)
		buf.writeUInt32LE(resourceBuf.length, resourceDirOffset + 4)
	}

	// Section table: .text
	buf.write('.text', sectionTableOffset, 8, 'ascii')
	buf.writeUInt32LE(textRawSize, sectionTableOffset + 8)
	buf.writeUInt32LE(textVa, sectionTableOffset + 12)
	buf.writeUInt32LE(textRawSize, sectionTableOffset + 16)
	buf.writeUInt32LE(textRawOffset, sectionTableOffset + 20)
	buf.writeUInt32LE(0, sectionTableOffset + 24)
	buf.writeUInt32LE(0, sectionTableOffset + 28)
	buf.writeUInt16LE(0, sectionTableOffset + 32)
	buf.writeUInt16LE(0, sectionTableOffset + 34)
	buf.writeUInt32LE(0x60000020, sectionTableOffset + 36)

	if (resourceBuf !== undefined) {
		const rsrcHeaderOffset = sectionTableOffset + 40
		buf.write('.rsrc', rsrcHeaderOffset, 8, 'ascii')
		buf.writeUInt32LE(resourceBuf.length, rsrcHeaderOffset + 8)
		buf.writeUInt32LE(rsrcVa, rsrcHeaderOffset + 12)
		buf.writeUInt32LE(rsrcRawSize, rsrcHeaderOffset + 16)
		buf.writeUInt32LE(rsrcRawOffset, rsrcHeaderOffset + 20)
		buf.writeUInt32LE(0, rsrcHeaderOffset + 24)
		buf.writeUInt32LE(0, rsrcHeaderOffset + 28)
		buf.writeUInt16LE(0, rsrcHeaderOffset + 32)
		buf.writeUInt16LE(0, rsrcHeaderOffset + 34)
		buf.writeUInt32LE(0x40000040, rsrcHeaderOffset + 36)

		resourceBuf.copy(buf, rsrcRawOffset)
	}

	// Section table: the `.pad*` fillers a tight layout needs
	for (const i of Array.prototype.keys.call({ length: fillerSections })) {
		const fillerOffset = sectionTableOffset + (baseSections + i) * PE_SECTION_HEADER_SIZE
		buf.write(`.pad${String(i)}`, fillerOffset, 8, 'ascii')
		buf.writeUInt32LE(0x1000, fillerOffset + 8)
		buf.writeUInt32LE(0x3000 + i * 0x1000, fillerOffset + 12)
		buf.writeUInt32LE(0, fillerOffset + 16)
		buf.writeUInt32LE(0, fillerOffset + 20)
		buf.writeUInt32LE(0, fillerOffset + 24)
		buf.writeUInt32LE(0, fillerOffset + 28)
		buf.writeUInt16LE(0, fillerOffset + 32)
		buf.writeUInt16LE(0, fillerOffset + 34)
		buf.writeUInt32LE(0xc0000080, fillerOffset + 36)
	}

	const certSize = options?.cert
	if (certSize !== undefined && certSize > 0) {
		const withCert = Buffer.alloc(fileSize + certSize)
		buf.copy(withCert, 0)
		// Security data directory entry (index 4): VirtualAddress is a FILE
		// OFFSET (not an RVA, per the PE spec's special case for this entry).
		const securityDirOffset = optionalOffset + dataDirRelOffset + 4 * 8
		withCert.writeUInt32LE(fileSize, securityDirOffset)
		withCert.writeUInt32LE(certSize, securityDirOffset + 4)
		withCert.fill(0xcc, fileSize, fileSize + certSize)
		return withCert
	}

	return buf
}

/** Holds one parsed PE resource leaf, returned by {@link parsePeResourceLeaves}. */
export interface PeResourceLeaf {
	readonly typeId: number
	readonly typeName: string | undefined
	readonly nameId: number
	readonly nameName: string | undefined
	readonly language: number
	readonly codePage: number
	readonly data: Buffer
}

/** Holds one PE section table entry, as {@link walkPeResourceDirectory} reads it. */
export interface PeSectionInfo {
	readonly name: string
	readonly virtualAddress: number
	readonly virtualSize: number
	readonly rawSize: number
	readonly rawOffset: number
}

function parsePeSections(buf: Buffer): readonly PeSectionInfo[] {
	const peOffset = buf.readUInt32LE(0x3c)
	const coffOffset = peOffset + 4
	const numberOfSections = buf.readUInt16LE(coffOffset + 2)
	const optionalHeaderSize = buf.readUInt16LE(coffOffset + 16)
	const sectionTableOffset = coffOffset + 20 + optionalHeaderSize

	const sections: PeSectionInfo[] = []
	for (const i of Array.prototype.keys.call({ length: numberOfSections })) {
		const off = sectionTableOffset + i * 40
		const name = buf
			.subarray(off, off + 8)
			.toString('ascii')
			.replace(/[^\x20-\x7e]+$/, '')
		sections.push({
			name,
			virtualSize: buf.readUInt32LE(off + 8),
			virtualAddress: buf.readUInt32LE(off + 12),
			rawSize: buf.readUInt32LE(off + 16),
			rawOffset: buf.readUInt32LE(off + 20),
		})
	}
	return sections
}

function rvaToFileOffsetPe(rva: number, sections: readonly PeSectionInfo[]): number {
	for (const s of sections) {
		const end = s.virtualAddress + Math.max(s.virtualSize, s.rawSize)
		if (rva >= s.virtualAddress && rva < end) return rva - s.virtualAddress + s.rawOffset
	}
	return -1
}

/**
 * Reads one `IMAGE_RESOURCE_DIR_STRING_U` — a UTF-16LE string prefixed by its
 * character count — from `offset`.
 *
 * @param buf - Buffer holding the PE image
 * @param offset - Byte offset of the character count
 * @returns The decoded string, empty when the count is zero
 */
export function readPeResourceString(buf: Buffer, offset: number): string {
	const charCount = buf.readUInt16LE(offset)
	return buf.subarray(offset + 2, offset + 2 + charCount * 2).toString('utf16le')
}

/**
 * Walks one level of a PE resource directory tree, appending every leaf it reaches
 * to `leaves` and recursing into each subdirectory.
 *
 * @param buf - Buffer holding the PE image
 * @param sections - Section table used to convert a leaf's data RVA to a file offset
 * @param sectionRawOffset - File offset of the resource section the tree lives in
 * @param dirOffset - Offset of this directory, relative to `sectionRawOffset`
 * @param depth - Tree level: 0 selects the type, 1 the name, 2 the language
 * @param typeId - Type id inherited from the level above
 * @param typeName - Type name inherited from the level above, when the entry was named
 * @param nameId - Name id inherited from the level above
 * @param nameName - Resource name inherited from the level above, when the entry was named
 * @param leaves - Collection each reached leaf is appended to
 */
export function walkPeResourceDirectory(
	buf: Buffer,
	sections: readonly PeSectionInfo[],
	sectionRawOffset: number,
	dirOffset: number,
	depth: number,
	typeId: number,
	typeName: string | undefined,
	nameId: number,
	nameName: string | undefined,
	leaves: PeResourceLeaf[],
): void {
	const absOffset = sectionRawOffset + dirOffset
	const numNamed = buf.readUInt16LE(absOffset + 12)
	const numId = buf.readUInt16LE(absOffset + 14)
	const total = numNamed + numId

	for (const i of Array.prototype.keys.call({ length: total })) {
		const entryOffset = absOffset + 16 + i * 8
		const nameOrId = buf.readUInt32LE(entryOffset)
		const offsetOrData = buf.readUInt32LE(entryOffset + 4)

		const named = (nameOrId & 0x80000000) !== 0
		const entryId = named ? 0 : nameOrId
		const entryName = named
			? readPeResourceString(buf, sectionRawOffset + (nameOrId & 0x7fffffff))
			: undefined
		const nextTypeId = depth === 0 ? entryId : typeId
		const nextTypeName = depth === 0 ? entryName : typeName
		const nextNameId = depth === 1 ? entryId : nameId
		const nextNameName = depth === 1 ? entryName : nameName

		if ((offsetOrData & 0x80000000) !== 0) {
			const subOffset = offsetOrData & 0x7fffffff
			walkPeResourceDirectory(
				buf,
				sections,
				sectionRawOffset,
				subOffset,
				depth + 1,
				nextTypeId,
				nextTypeName,
				nextNameId,
				nextNameName,
				leaves,
			)
		} else {
			const dataEntryOffset = sectionRawOffset + offsetOrData
			const dataRva = buf.readUInt32LE(dataEntryOffset)
			const dataSize = buf.readUInt32LE(dataEntryOffset + 4)
			const codePage = buf.readUInt32LE(dataEntryOffset + 8)
			const language = depth === 2 ? entryId : 0
			const fileOffset = rvaToFileOffsetPe(dataRva, sections)
			const data =
				fileOffset >= 0 ? buf.subarray(fileOffset, fileOffset + dataSize) : Buffer.alloc(0)
			leaves.push({
				typeId: nextTypeId,
				typeName: nextTypeName,
				nameId: nextNameId,
				nameName: nextNameName,
				language,
				codePage,
				data,
			})
		}
	}
}

/**
 * Re-parses a PE resource directory tree from a named section (for example
 * the Injector's `.rsrc2` output section) into a flat list of leaves, for
 * asserting on injected/preserved resource data after `inject()`.
 */
export function parsePeResourceLeaves(buf: Buffer, sectionName: string): readonly PeResourceLeaf[] {
	const sections = parsePeSections(buf)
	const section = sections.find((s) => s.name === sectionName)
	if (section === undefined) return []

	const leaves: PeResourceLeaf[] = []
	walkPeResourceDirectory(
		buf,
		sections,
		section.rawOffset,
		0,
		0,
		0,
		undefined,
		0,
		undefined,
		leaves,
	)
	return leaves
}

/** Holds one ELF64 program header entry, built and parsed by the ELF fixture helpers. */
export interface ElfProgramHeader {
	readonly type: number
	readonly flags: number
	readonly offset: number
	readonly vaddr: number
	readonly paddr: number
	readonly filesz: number
	readonly memsz: number
	readonly align: number
}

function writeElfProgramHeader(buf: Buffer, pos: number, entry: ElfProgramHeader): void {
	buf.writeUInt32LE(entry.type >>> 0, pos)
	buf.writeUInt32LE(entry.flags >>> 0, pos + 4)
	buf.writeBigUInt64LE(BigInt(entry.offset), pos + 8)
	buf.writeBigUInt64LE(BigInt(entry.vaddr), pos + 16)
	buf.writeBigUInt64LE(BigInt(entry.paddr), pos + 24)
	buf.writeBigUInt64LE(BigInt(entry.filesz), pos + 32)
	buf.writeBigUInt64LE(BigInt(entry.memsz), pos + 40)
	buf.writeBigUInt64LE(BigInt(entry.align), pos + 48)
}

/**
 * Builds a minimal but structurally valid synthetic ELF64 little-endian
 * executable for Injector tests: a PT_PHDR entry plus two PT_LOAD segments,
 * with e_phoff/e_phnum/e_phentsize consistent with the written table.
 */
export function buildElfFixture(): Buffer {
	const phdrOffset = 64
	const phdrEntrySize = 56
	const phdrCount = 3
	const fileSize = 0x1100

	const buf = Buffer.alloc(fileSize)

	// e_ident
	buf.writeUInt8(0x7f, 0)
	buf.write('ELF', 1, 3, 'ascii')
	buf.writeUInt8(ELF_CLASS_64, 4)
	buf.writeUInt8(ELF_DATA_LSB, 5)
	buf.writeUInt8(1, 6) // EI_VERSION

	buf.writeUInt16LE(2, 16) // e_type = ET_EXEC
	buf.writeUInt16LE(0x3e, 18) // e_machine = EM_X86_64
	buf.writeUInt32LE(1, 20) // e_version
	buf.writeBigUInt64LE(0x401000n, 24) // e_entry
	buf.writeBigUInt64LE(BigInt(phdrOffset), 32) // e_phoff
	buf.writeBigUInt64LE(0n, 40) // e_shoff
	buf.writeUInt32LE(0, 48) // e_flags
	buf.writeUInt16LE(64, 52) // e_ehsize
	buf.writeUInt16LE(phdrEntrySize, 54) // e_phentsize
	buf.writeUInt16LE(phdrCount, 56) // e_phnum
	buf.writeUInt16LE(0, 58) // e_shentsize
	buf.writeUInt16LE(0, 60) // e_shnum
	buf.writeUInt16LE(0, 62) // e_shstrndx

	// PT_PHDR
	writeElfProgramHeader(buf, phdrOffset + 0 * phdrEntrySize, {
		type: 6,
		flags: 4,
		offset: phdrOffset,
		vaddr: 0x400000 + phdrOffset,
		paddr: 0x400000 + phdrOffset,
		filesz: phdrCount * phdrEntrySize,
		memsz: phdrCount * phdrEntrySize,
		align: 8,
	})
	// PT_LOAD #1: covers the ELF/program headers
	writeElfProgramHeader(buf, phdrOffset + 1 * phdrEntrySize, {
		type: 1,
		flags: 5,
		offset: 0,
		vaddr: 0x400000,
		paddr: 0x400000,
		filesz: 0x1000,
		memsz: 0x1000,
		align: 0x1000,
	})
	// PT_LOAD #2: a second, higher-addressed load segment so maxVaddrEnd is meaningful
	writeElfProgramHeader(buf, phdrOffset + 2 * phdrEntrySize, {
		type: 1,
		flags: 6,
		offset: 0x1000,
		vaddr: 0x401000,
		paddr: 0x401000,
		filesz: 0x100,
		memsz: 0x200,
		align: 0x1000,
	})

	return buf
}

/** Parses all ELF64 program header entries out of a buffer. */
export function parseElfProgramHeaders(buf: Buffer): readonly ElfProgramHeader[] {
	const phdrOffset = Number(buf.readBigUInt64LE(32))
	const phdrEntrySize = buf.readUInt16LE(54)
	const phdrCount = buf.readUInt16LE(56)

	const headers: ElfProgramHeader[] = []
	for (const i of Array.prototype.keys.call({ length: phdrCount })) {
		const off = phdrOffset + i * phdrEntrySize
		headers.push({
			type: buf.readUInt32LE(off),
			flags: buf.readUInt32LE(off + 4),
			offset: Number(buf.readBigUInt64LE(off + 8)),
			vaddr: Number(buf.readBigUInt64LE(off + 16)),
			paddr: Number(buf.readBigUInt64LE(off + 24)),
			filesz: Number(buf.readBigUInt64LE(off + 32)),
			memsz: Number(buf.readBigUInt64LE(off + 40)),
			align: Number(buf.readBigUInt64LE(off + 48)),
		})
	}
	return headers
}

/** Holds a parsed, active (non-PT_NULL) ELF note whose name matches a lookup prefix. */
export interface ElfNote {
	readonly header: ElfProgramHeader
	readonly name: string
	readonly descsz: number
	readonly descriptor: Buffer
}

/**
 * Finds every active PT_NOTE program header whose note name starts with
 * `namePrefix`, re-parsed from the note's file offset (namesz/descsz/name +
 * 4-byte-aligned descriptor), for asserting on injected ELF note content.
 */
export function findElfNotes(buf: Buffer, namePrefix: string): readonly ElfNote[] {
	const notes: ElfNote[] = []
	for (const header of parseElfProgramHeaders(buf)) {
		if (header.type !== ELF_PT_NOTE) continue
		const namesz = buf.readUInt32LE(header.offset)
		const descsz = buf.readUInt32LE(header.offset + 4)
		if (namesz === 0 || namesz > 256) continue
		const nameBuf = buf.subarray(header.offset + 12, header.offset + 12 + namesz)
		const name = nameBuf.toString('utf-8').replace(/[^\x20-\x7e]+$/, '')
		if (!name.startsWith(namePrefix)) continue
		const descOffset = header.offset + 12 + alignELFNoteSize(namesz)
		notes.push({ header, name, descsz, descriptor: buf.subarray(descOffset, descOffset + descsz) })
	}
	return notes
}

interface MachoSegmentFixture {
	readonly cmd: number
	readonly size: number
	readonly segName: string
	readonly vmaddr: bigint
	readonly vmsize: bigint
	readonly fileoff: bigint
	readonly filesize: bigint
	readonly maxprot: number
	readonly initprot: number
	readonly nsects: number
	readonly flags: number
}

function writeMachoSegment(buf: Buffer, offset: number, segment: MachoSegmentFixture): void {
	buf.writeUInt32LE(segment.cmd, offset)
	buf.writeUInt32LE(segment.size, offset + 4)
	buf.write(segment.segName, offset + 8, 16, 'ascii')
	buf.writeBigUInt64LE(segment.vmaddr, offset + 24)
	buf.writeBigUInt64LE(segment.vmsize, offset + 32)
	buf.writeBigUInt64LE(segment.fileoff, offset + 40)
	buf.writeBigUInt64LE(segment.filesize, offset + 48)
	buf.writeUInt32LE(segment.maxprot, offset + 56)
	buf.writeUInt32LE(segment.initprot, offset + 60)
	buf.writeUInt32LE(segment.nsects, offset + 64)
	buf.writeUInt32LE(segment.flags, offset + 68)
}

interface MachoSectionFixture {
	readonly sectName: string
	readonly segName: string
	readonly addr: bigint
	readonly size: bigint
	readonly offset: number
}

function writeMachoSectionEntry(buf: Buffer, offset: number, section: MachoSectionFixture): void {
	buf.write(section.sectName, offset, 16, 'ascii')
	buf.write(section.segName, offset + 16, 16, 'ascii')
	buf.writeBigUInt64LE(section.addr, offset + 32)
	buf.writeBigUInt64LE(section.size, offset + 40)
	buf.writeUInt32LE(section.offset, offset + 48)
	buf.writeUInt32LE(0, offset + 52)
	buf.writeUInt32LE(0, offset + 56)
	buf.writeUInt32LE(0, offset + 60)
	buf.writeUInt32LE(0, offset + 64)
	buf.writeUInt32LE(0, offset + 68)
	buf.writeUInt32LE(0, offset + 72)
	buf.writeUInt32LE(0, offset + 76)
}

/** Configures the `__LINKEDIT` segment {@link buildMachoFixture} emits. */
export interface MachoLinkeditOptions {
	/** Emit the `__LINKEDIT` segment command at all. Default: true. */
	readonly present?: boolean
	/** Section entries the `__LINKEDIT` segment command declares in `nsects` and
	 * carries after its 72-byte header. Default: 0, the layout a real linker emits. */
	readonly sections?: number
}

/** Options for {@link buildMachoFixture}. */
export interface MachoFixtureOptions {
	/** Place sections almost flush against the load-command table, so the
	 * Injector's header-space ceiling check fails. Default: false. */
	readonly tight?: boolean
	/** The `__LINKEDIT` segment command. Omitting it or giving it sections
	 * produces a host layout the Injector refuses. */
	readonly linkedit?: MachoLinkeditOptions
}

/**
 * Builds a minimal but structurally valid synthetic thin Mach-O 64 (x86_64)
 * executable for Injector tests: `__TEXT` (fileoff 0), `__DATA`, `__LINKEDIT`
 * (last), plus an `LC_SYMTAB` and `LC_DYSYMTAB` whose offsets point into
 * `__LINKEDIT` — enough for `#injectMacho` to parse, shift, and inject.
 *
 * @remarks
 * `linkedit` reshapes that last command into a host layout the Injector
 * refuses: `present: false` drops the command, and `sections` makes it declare
 * and carry section entries.
 */
export function buildMachoFixture(options?: MachoFixtureOptions): Buffer {
	const tight = options?.tight ?? false
	const linkeditPresent = options?.linkedit?.present ?? true
	const linkeditSections = options?.linkedit?.sections ?? 0

	const headerSize = 32
	const textCmdSize = 152 // 72-byte segment header + one 80-byte section
	const dataCmdSize = 152
	const symtabCmdSize = 24
	const dysymtabCmdSize = 80
	const linkeditCmdSize = 72 + linkeditSections * 80
	const sizeofcmds =
		textCmdSize +
		dataCmdSize +
		symtabCmdSize +
		dysymtabCmdSize +
		(linkeditPresent ? linkeditCmdSize : 0)
	const ncmds = linkeditPresent ? 5 : 4

	const textCmdOffset = headerSize
	const dataCmdOffset = textCmdOffset + textCmdSize
	const symtabCmdOffset = dataCmdOffset + dataCmdSize
	const dysymtabCmdOffset = symtabCmdOffset + symtabCmdSize
	const linkeditCmdOffset = dysymtabCmdOffset + dysymtabCmdSize

	const textSectionFileOffset = tight ? 600 : 0x1000
	const dataSegmentFileOffset = textSectionFileOffset + 0x100
	const linkeditFileOffset = dataSegmentFileOffset + 0x100
	const linkeditSize = 0x200
	const fileSize = linkeditFileOffset + linkeditSize

	const buf = Buffer.alloc(fileSize)

	buf.writeUInt32LE(MACHO_MAGIC_64, 0)
	buf.writeUInt32LE(0x01000007, 4) // cputype: x86_64 (4K pages)
	buf.writeUInt32LE(0x00000003, 8) // cpusubtype
	buf.writeUInt32LE(2, 12) // filetype: MH_EXECUTE
	buf.writeUInt32LE(ncmds, 16)
	buf.writeUInt32LE(sizeofcmds, 20)
	buf.writeUInt32LE(0, 24) // flags
	buf.writeUInt32LE(0, 28) // reserved

	writeMachoSegment(buf, textCmdOffset, {
		cmd: MACHO_LC_SEGMENT_64,
		size: textCmdSize,
		segName: '__TEXT',
		vmaddr: 0x100000000n,
		vmsize: BigInt(textSectionFileOffset + 0x100),
		fileoff: 0n,
		filesize: BigInt(textSectionFileOffset + 0x100),
		maxprot: 1,
		initprot: 1,
		nsects: 1,
		flags: 0,
	})
	writeMachoSectionEntry(buf, textCmdOffset + 72, {
		sectName: '__text',
		segName: '__TEXT',
		addr: 0x100000000n + BigInt(textSectionFileOffset),
		size: 0x100n,
		offset: textSectionFileOffset,
	})

	writeMachoSegment(buf, dataCmdOffset, {
		cmd: MACHO_LC_SEGMENT_64,
		size: dataCmdSize,
		segName: '__DATA',
		vmaddr: 0x100000000n + BigInt(dataSegmentFileOffset),
		vmsize: 0x100n,
		fileoff: BigInt(dataSegmentFileOffset),
		filesize: 0x100n,
		maxprot: 3,
		initprot: 3,
		nsects: 1,
		flags: 0,
	})
	writeMachoSectionEntry(buf, dataCmdOffset + 72, {
		sectName: '__data',
		segName: '__DATA',
		addr: 0x100000000n + BigInt(dataSegmentFileOffset),
		size: 0x40n,
		offset: dataSegmentFileOffset,
	})

	// LC_SYMTAB
	buf.writeUInt32LE(0x2, symtabCmdOffset)
	buf.writeUInt32LE(symtabCmdSize, symtabCmdOffset + 4)
	buf.writeUInt32LE(linkeditFileOffset, symtabCmdOffset + 8) // symoff
	buf.writeUInt32LE(0, symtabCmdOffset + 12) // nsyms
	buf.writeUInt32LE(linkeditFileOffset + 16, symtabCmdOffset + 16) // stroff
	buf.writeUInt32LE(8, symtabCmdOffset + 20) // strsize

	// LC_DYSYMTAB
	buf.writeUInt32LE(0xb, dysymtabCmdOffset)
	buf.writeUInt32LE(dysymtabCmdSize, dysymtabCmdOffset + 4)
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 32) // tocoff
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 40) // modtaboff
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 48) // extrefsymoff
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 56) // indirectsymoff
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 64) // extreloff
	buf.writeUInt32LE(linkeditFileOffset, dysymtabCmdOffset + 72) // locreloff

	// LC_SEGMENT_64 __LINKEDIT (last). The segment's file range stays in the
	// buffer when the command is omitted, so `LC_SYMTAB` keeps pointing at real
	// bytes and the only thing missing is the command itself.
	if (linkeditPresent) {
		writeMachoSegment(buf, linkeditCmdOffset, {
			cmd: MACHO_LC_SEGMENT_64,
			size: linkeditCmdSize,
			segName: '__LINKEDIT',
			vmaddr: 0x100000000n + BigInt(linkeditFileOffset),
			vmsize: BigInt(linkeditSize),
			fileoff: BigInt(linkeditFileOffset),
			filesize: BigInt(linkeditSize),
			maxprot: 1,
			initprot: 1,
			nsects: linkeditSections,
			flags: 0,
		})
		// Each declared section sits inside `__LINKEDIT`'s own file range, so it
		// stays clear of the first section the Injector measures its header room
		// against.
		for (const s of Array.prototype.keys.call({ length: linkeditSections })) {
			writeMachoSectionEntry(buf, linkeditCmdOffset + 72 + s * 80, {
				sectName: `__link${String(s)}`,
				segName: '__LINKEDIT',
				addr: 0x100000000n + BigInt(linkeditFileOffset + s * 0x10),
				size: 0x10n,
				offset: linkeditFileOffset + s * 0x10,
			})
		}
	}

	return buf
}

/** Builds a fat/universal Mach-O header (magic 0xcafebabe) for format-rejection tests. */
export function buildFatMachoFixture(): Buffer {
	const buf = Buffer.alloc(32)
	buf.writeUInt32BE(0xcafebabe, 0) // FAT_MAGIC
	buf.writeUInt32BE(1, 4) // nfat_arch
	return buf
}

/** Holds one raw Mach-O load command header (cmd, size, byte offset). */
export interface MachoLoadCommand {
	readonly cmd: number
	readonly size: number
	readonly offset: number
}

/** Parses every load command header out of a Mach-O 64 buffer. */
export function parseMachoLoadCommands(buf: Buffer): readonly MachoLoadCommand[] {
	const ncmds = buf.readUInt32LE(16)
	const commands: MachoLoadCommand[] = []
	Array.prototype.keys.call({ length: ncmds }).reduce((offset) => {
		const cmd = buf.readUInt32LE(offset)
		const size = buf.readUInt32LE(offset + 4)
		commands.push({ cmd, size, offset })
		return offset + size
	}, 32)
	return commands
}

/** Holds one parsed LC_SEGMENT_64 load command. */
export interface MachoSegment {
	readonly name: string
	readonly vmaddr: bigint
	readonly vmsize: bigint
	readonly fileoff: number
	readonly filesize: number
	readonly nsects: number
	readonly offset: number
}

function stripMachoNulls(value: string): string {
	const idx = value.indexOf('\0')
	return idx === -1 ? value : value.slice(0, idx)
}

/** Parses every LC_SEGMENT_64 command out of a Mach-O 64 buffer. */
export function parseMachoSegments(buf: Buffer): readonly MachoSegment[] {
	return parseMachoLoadCommands(buf)
		.filter((c) => c.cmd === MACHO_LC_SEGMENT_64)
		.map((c) => ({
			name: stripMachoNulls(buf.subarray(c.offset + 8, c.offset + 24).toString('ascii')),
			vmaddr: buf.readBigUInt64LE(c.offset + 24),
			vmsize: buf.readBigUInt64LE(c.offset + 32),
			fileoff: Number(buf.readBigUInt64LE(c.offset + 40)),
			filesize: Number(buf.readBigUInt64LE(c.offset + 48)),
			nsects: buf.readUInt32LE(c.offset + 64),
			offset: c.offset,
		}))
}

/** Holds one parsed Mach-O section-table entry, found through {@link findMachoSection}. */
export interface MachoSection {
	readonly name: string
	readonly segment: string
	readonly addr: bigint
	readonly size: bigint
	readonly offset: number
}

/** Finds a named section within a named segment in a Mach-O 64 buffer. */
export function findMachoSection(
	buf: Buffer,
	segmentName: string,
	sectionName: string,
): MachoSection | undefined {
	const segment = parseMachoSegments(buf).find((s) => s.name === segmentName)
	if (segment === undefined) return undefined
	for (const i of Array.prototype.keys.call({ length: segment.nsects })) {
		const sectOff = segment.offset + 72 + i * 80
		const name = stripMachoNulls(buf.subarray(sectOff, sectOff + 16).toString('ascii'))
		if (name !== sectionName) continue
		return {
			name,
			segment: stripMachoNulls(buf.subarray(sectOff + 16, sectOff + 32).toString('ascii')),
			addr: buf.readBigUInt64LE(sectOff + 32),
			size: buf.readBigUInt64LE(sectOff + 40),
			offset: buf.readUInt32LE(sectOff + 48),
		}
	}
	return undefined
}

/** Recomputes the IMAGE checksum independently from the injector's streaming implementation. */
export function computeSEAImageChecksum(buf: Buffer, checksumOffset: number): number {
	const length = buf.length
	const sum = Array.prototype.keys
		.call({ length: Math.ceil(length / 2) })
		.reduce((total, index) => {
			const i = index * 2
			const word =
				i === checksumOffset || i === checksumOffset + 2
					? 0
					: i + 1 < length
						? buf.readUInt16LE(i)
						: buf.readUInt8(i)
			const added = total + word
			return (added & 0xffff) + (added >>> 16)
		}, 0)
	const folded = (sum & 0xffff) + (sum >>> 16)
	return (folded + length) >>> 0
}

/** Builds binary padding around one sentinel fuse and value. */
export function buildSEAFuseFixture(fuse: string, value: string): Buffer {
	return Buffer.concat([
		Buffer.from('padding-before-fuse-'),
		Buffer.from(fuse, 'utf-8'),
		Buffer.from(value, 'utf-8'),
		Buffer.from('-padding-after'),
	])
}

const MATRIX_DIRECTORY = new URL('tests/fixtures/matrices/', resolveRoot(import.meta))
const SEA_MATRIX_FILE = new URL('tests/fixtures/matrices/sea.md', resolveRoot(import.meta))
const SIGNING_MATRIX_FILE = new URL('tests/fixtures/matrices/signing.md', resolveRoot(import.meta))

/** Lists all lifecycle states modeled for `SEA`. */
export const SEA_STATES: readonly string[] = Object.freeze(['idle', 'done', 'error', 'destroyed'])

/** Lists all lifecycle events modeled for `SEA`. */
export const SEA_OPERATIONS: readonly string[] = Object.freeze([
	'executeValid',
	'executeInvalid',
	'executeAborted',
	'destroy',
])

/** Lists all operation outcomes modeled for `SEA`. */
export const SEA_OUTCOMES: readonly string[] = Object.freeze([
	'built',
	'rejectedEntry',
	'rejectedAbort',
	'rejectedState',
	'destroyed',
])

/** Maps prose concepts in `sea.md` to the condition columns that ground them. */
export const SEA_SPOKEN_RULES: ReadonlyArray<
	readonly [pattern: RegExp, fields: readonly string[]]
> = Object.freeze([
	[/\bbefore disposal\b|\bafter disposal\b/iu, ['from']],
	[/\bexecutevalid\b|\bexecuteinvalid\b|\bexecuteaborted\b|\bcalling destroy\b/iu, ['event']],
])

/** Lists all certificate source configurations modeled in `signing.md`. */
export const SIGNING_SOURCES: readonly string[] = Object.freeze([
	'neither',
	'file',
	'thumbprint',
	'both',
])

/** Lists all password configurations modeled in `signing.md`. */
export const SIGNING_PASSWORDS: readonly string[] = Object.freeze(['absent', 'present'])

/** Lists all timestamp URL configurations modeled in `signing.md`. */
export const SIGNING_TIMESTAMPS: readonly string[] = Object.freeze([
	'absent',
	'http',
	'https',
	'invalid',
])

/** Lists all digest configurations modeled in `signing.md`. */
export const SIGNING_DIGESTS: readonly string[] = Object.freeze([
	'default',
	'sha1',
	'sha256',
	'sha384',
	'sha512',
	'unsupported',
])

/** Maps prose concepts in `signing.md` to the condition columns that ground them. */
export const SIGNING_SPOKEN_RULES: ReadonlyArray<
	readonly [pattern: RegExp, fields: readonly string[]]
> = Object.freeze([
	[/\bsource\b|\bfile source\b|\bthumbprint source\b/iu, ['source']],
	[/\bpassword\b/iu, ['password']],
	[/\btimestamp\b/iu, ['timestamp']],
	[/\bdigest\b/iu, ['digest']],
])

/** Names a modeled `SEA` lifecycle state. */
export type SEALifecycleState = 'idle' | 'done' | 'error' | 'destroyed'

/** Names a modeled `SEA` lifecycle event. */
export type SEALifecycleEvent = 'executeValid' | 'executeInvalid' | 'executeAborted' | 'destroy'

/** Names a modeled `SEA` operation outcome. */
export type SEALifecycleOutcome =
	| 'built'
	| 'rejectedEntry'
	| 'rejectedAbort'
	| 'rejectedState'
	| 'destroyed'

function buildSigningOptions(
	source: MatrixValue,
	password: MatrixValue,
	timestamp: MatrixValue,
	digest: MatrixValue,
): SEAWindowsSignOptions {
	const filePart: Partial<SEAWindowsSignOptions> =
		source === 'file' || source === 'both' ? { file: 'cert.pfx' } : {}
	const thumbPart: Partial<SEAWindowsSignOptions> =
		source === 'thumbprint' || source === 'both'
			? { thumbprint: 'AABBCCDDEEFF00112233445566778899AABBCCDD' }
			: {}
	const passwordPart: Partial<SEAWindowsSignOptions> =
		password === 'present' ? { password: 'secret' } : {}
	const timestampPart: Partial<SEAWindowsSignOptions> =
		timestamp === 'http'
			? { timestamp: 'http://timestamp.example.test' }
			: timestamp === 'https'
				? { timestamp: 'https://timestamp.example.test' }
				: timestamp === 'invalid'
					? { timestamp: 'ftp://timestamp.example.test' }
					: {}
	const digestPart: Partial<SEAWindowsSignOptions> =
		digest === 'default' ? {} : { digest: String(digest) }
	return { ...filePart, ...thumbPart, ...passwordPart, ...timestampPart, ...digestPart }
}

/** Reads and parses the tracked `sea` Markdown decision matrix fixture. */
export function readSEAMatrix(): Matrix {
	return readMatrix(MATRIX_DIRECTORY, 'sea')
}

/** Reads and parses the tracked `signing` Markdown decision matrix fixture. */
export function readSigningMatrix(): Matrix {
	return readMatrix(MATRIX_DIRECTORY, 'signing')
}

/** Evaluates all 192 combinations of `signing.md` against real `buildSignCommand` calls. */
export function collectSigningCases(): readonly MatrixCase[] {
	const subjects = buildMatrixSubjects({
		source: SIGNING_SOURCES,
		password: SIGNING_PASSWORDS,
		timestamp: SIGNING_TIMESTAMPS,
		digest: SIGNING_DIGESTS,
	})
	const cases: MatrixCase[] = []
	for (const subject of subjects) {
		const options = buildSigningOptions(
			subject.source ?? 'neither',
			subject.password ?? 'absent',
			subject.timestamp ?? 'absent',
			subject.digest ?? 'default',
		)
		try {
			const argv = buildSignCommand(options, 'dist/sea/app.exe')
			const authFlag = argv.includes('/p')
				? 'fileWithPassword'
				: argv.includes('/f')
					? 'file'
					: 'thumbprint'
			const timeFlag = argv.includes('/tr') ? 'timestamped' : 'omitted'
			cases.push({
				label: `${String(subject.source)}/${String(subject.password)}/${String(subject.timestamp)}/${String(subject.digest)}`,
				subject,
				observed: { verdict: 'accepted', authFlag, timeFlag },
			})
		} catch (error: unknown) {
			const message = isSEAError(error) ? error.message : String(error)
			const verdict = message.includes('timestamp')
				? 'rejectedTimestamp'
				: message.includes('digest')
					? 'rejectedDigest'
					: 'rejectedSource'
			cases.push({
				label: `${String(subject.source)}/${String(subject.password)}/${String(subject.timestamp)}/${String(subject.digest)}`,
				subject,
				observed: { verdict, authFlag: 'omitted', timeFlag: 'omitted' },
			})
		}
	}
	return filterMatrixDistinct(cases)
}

function readObservedSEAState(sea: SEAInterface): SEALifecycleState {
	if (sea.emitter.destroyed) return 'destroyed'
	if (sea.status === 'idle' || sea.status === 'done' || sea.status === 'error') return sea.status
	throw new Error(`Unexpected SEA status: ${sea.status}`)
}

/** Holds the live `SEA` instance, scratch directory, and outcome for one statechart scenario run. */
export class SEAScenarioContext {
	readonly #useFactory: boolean
	#scratch: ScratchInterface | undefined
	#controller: AbortController | undefined
	#sea: SEAInterface | undefined
	#from: SEALifecycleState = 'idle'
	#event: SEALifecycleEvent = 'destroy'
	#outcome: SEALifecycleOutcome = 'destroyed'

	constructor(useFactory = false) {
		this.#useFactory = useFactory
	}

	/** Reads the recorded operation outcome from the last `act` step. */
	get outcome(): SEALifecycleOutcome {
		return this.#outcome
	}

	/** Reads the underlying `SEAInterface` once arranged. */
	get sea(): SEAInterface | undefined {
		return this.#sea
	}

	#buildInstance(options: SEAOptions): SEAInterface {
		return this.#useFactory ? createSEA(options) : new SEA(options)
	}

	/** Arranges `SEA` into the requested `from` lifecycle state inside a temporary scratch directory. */
	async arrange(from: SEALifecycleState): Promise<void> {
		this.#from = from
		const scratch = createScratch({
			prefix: 'sea-matrix-',
			files: { 'entry.cjs': "console.log('matrix')\n" },
		})
		const controller = new AbortController()
		this.#scratch = scratch
		this.#controller = controller
		const sea = this.#buildInstance(
			createSEAOptions({ root: scratch.path, signal: controller.signal }),
		)
		this.#sea = sea
		if (from === 'idle') return
		if (from === 'done') {
			await sea.execute()
			return
		}
		if (from === 'error') {
			scratch.remove('entry.cjs')
			await sea.execute().catch(() => {})
			return
		}
		sea.destroy()
	}

	/** Executes one lifecycle event against the arranged `SEA` instance. */
	async act(event: SEALifecycleEvent): Promise<void> {
		this.#event = event
		if (this.#scratch === undefined || this.#controller === undefined || this.#sea === undefined) {
			throw new Error('SEAScenarioContext must be arranged before act')
		}
		if (event === 'destroy') {
			this.#sea.destroy()
			this.#outcome = 'destroyed'
			return
		}
		if (event === 'executeValid') {
			this.#scratch.write('entry.cjs', "console.log('matrix')\n")
		} else if (event === 'executeInvalid') {
			this.#scratch.remove('entry.cjs')
		} else {
			this.#scratch.write('entry.cjs', "console.log('matrix')\n")
			this.#controller.abort()
		}
		try {
			await this.#sea.execute()
			this.#outcome = 'built'
		} catch (error: unknown) {
			if (!isSEAError(error)) throw error
			if (error.code === 'ENTRY') this.#outcome = 'rejectedEntry'
			else if (error.code === 'ABORT') this.#outcome = 'rejectedAbort'
			else if (error.code === 'STATE') this.#outcome = 'rejectedState'
			else throw error
		}
	}

	/** Asserts that `SEA` reached `to` and matched the matrix outcome, then cleans up. */
	async assert(to: SEALifecycleState, matrix: Matrix): Promise<void> {
		try {
			const expected = resolveMatrix(matrix, { from: this.#from, event: this.#event }, 'today')
			if (expected.to !== to || expected.outcome !== this.#outcome) {
				throw new Error(
					`Matrix mismatch for (${this.#from}, ${this.#event}): expected ${JSON.stringify(expected)}, got to=${to}, outcome=${this.#outcome}`,
				)
			}
			if (this.#sea === undefined) throw new Error('Expected SEA instance in assert')
			const observed = readObservedSEAState(this.#sea)
			if (observed !== to) {
				throw new Error(
					`State mismatch for (${this.#from}, ${this.#event}): expected ${to}, observed ${observed}`,
				)
			}
		} finally {
			this.#sea?.destroy()
			if (this.#scratch !== undefined) await destroyScratch(this.#scratch)
		}
	}
}

function narrowSEAState(value: string): SEALifecycleState {
	if (value === 'idle' || value === 'done' || value === 'error' || value === 'destroyed') {
		return value
	}
	throw new Error(`Invalid SEA state: ${value}`)
}

function narrowSEAEvent(value: string): SEALifecycleEvent {
	if (
		value === 'executeValid' ||
		value === 'executeInvalid' ||
		value === 'executeAborted' ||
		value === 'destroy'
	) {
		return value
	}
	throw new Error(`Invalid SEA event: ${value}`)
}

/** Builds typed `StateTransition` records for all 16 `(from × event)` cells in `sea.md`. */
export function buildSEATransitions(): ReadonlyArray<
	StateTransition<SEALifecycleState, SEALifecycleEvent>
> {
	const matrix = readSEAMatrix()
	return SEA_STATES.flatMap((fromValue) =>
		SEA_OPERATIONS.map((eventValue) => {
			const from = narrowSEAState(fromValue)
			const event = narrowSEAEvent(eventValue)
			const resolved = resolveMatrix(matrix, { from, event }, 'today')
			return {
				name: `${from} --(${event})--> ${String(resolved.to)}`,
				from,
				event,
				to: narrowSEAState(String(resolved.to)),
			}
		}),
	)
}

/** Builds executable `StateScenario` records covering all 16 `SEA` transitions. */
export function buildSEAScenarios(): ReadonlyArray<
	StateScenario<SEALifecycleState, SEALifecycleEvent, SEAScenarioContext>
> {
	const matrix = readSEAMatrix()
	return buildSEATransitions().map((transition) => ({
		transition,
		async arrange(context, state) {
			await context.arrange(state)
		},
		async act(context, event) {
			await context.act(event)
		},
		async assert(context, state) {
			await context.assert(state, matrix)
		},
	}))
}

/** Creates a fresh `SEAScenarioContext` alternating between `new SEA(...)` and `createSEA(...)`. */
export function createSEAScenarioContext(index = 0): SEAScenarioContext {
	return new SEAScenarioContext(index % 2 === 1)
}

/** Executes all 16 `(from × event)` transitions against real `SEA` instances and returns distinct `MatrixCase` rows. */
export async function collectSEACases(): Promise<readonly MatrixCase[]> {
	const matrix = readSEAMatrix()
	const transitions = buildSEATransitions()
	const cases: MatrixCase[] = []
	for (const [index, transition] of transitions.entries()) {
		const context = createSEAScenarioContext(index)
		await context.arrange(transition.from)
		await context.act(transition.event)
		await context.assert(transition.to, matrix)
		cases.push({
			label: transition.name,
			subject: { from: transition.from, event: transition.event },
			observed: { to: transition.to, outcome: context.outcome },
		})
	}
	return filterMatrixDistinct(cases)
}

/** Appends a raw Markdown rule line to the `sea` matrix text (optionally dropping row ids) and re-parses it. */
export function appendRawSEAMatrixRow(rawLine: string, dropIds: readonly string[] = []): Matrix {
	const lines = readFileSync(SEA_MATRIX_FILE, 'utf8')
		.trimEnd()
		.split(/\r?\n/u)
		.filter((line) => !dropIds.some((id) => line.startsWith(`| ${id} `)))
	return parseMatrix('sea', `${lines.join('\n')}\n${rawLine}\n`)
}

/** Appends a raw Markdown rule line to the `signing` matrix text (optionally dropping row ids) and re-parses it. */
export function appendRawSigningMatrixRow(
	rawLine: string,
	dropIds: readonly string[] = [],
): Matrix {
	const lines = readFileSync(SIGNING_MATRIX_FILE, 'utf8')
		.trimEnd()
		.split(/\r?\n/u)
		.filter((line) => !dropIds.some((id) => line.startsWith(`| ${id} `)))
	return parseMatrix('signing', `${lines.join('\n')}\n${rawLine}\n`)
}
