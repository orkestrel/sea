import type { ExecutableFormat } from './types.js'
import { isInteger, literalOf } from '@orkestrel/contract'

// === Type Guards

/**
 * Checks whether a value is a valid {@link ExecutableFormat}.
 *
 * @param value - Value to check
 * @returns True if value is `'pe'`, `'elf'`, or `'macho'`; false otherwise
 *
 * @example
 * ```ts
 * isExecutableFormat('elf') // true
 * isExecutableFormat('coff') // false
 * ```
 */
export function isExecutableFormat(value: unknown): value is ExecutableFormat {
	return literalOf('pe', 'elf', 'macho')(value)
}

/**
 * Checks whether a value is a valid streaming chunk size, a positive integer byte count.
 *
 * @param value - Value to check
 * @returns True if value is an integer greater than zero; false otherwise
 *
 * @example
 * ```ts
 * isChunkSize(4194304) // true
 * isChunkSize(0) // false
 * isChunkSize(1.5) // false
 * ```
 */
export function isChunkSize(value: unknown): value is number {
	return isInteger(value) && value > 0
}
