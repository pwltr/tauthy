import { ChangeEvent } from 'react'
import { save } from '@tauri-apps/plugin-dialog'
import { invoke } from '@tauri-apps/api/core'
import { writeTextFile } from '@tauri-apps/plugin-fs'

import { vault } from '~/utils/storage'
import { createTauthyBackup, mergeTauthyImport, parseTauthyBackup } from '~/utils/tauthyBackup'
import { generateUUID } from '~/utils'
import { traceImport } from '~/utils/importDiagnostics'
import { recordBackupExport } from '~/utils/backupStatus'
import type { GoogleAccount } from '~/utils/googleAuthenticator'
import {
  importEntryLabel,
  isParsedImportRow,
  parseImportRows,
  requireImportEntries,
  type ImportRow,
  type SkippedImportEntry,
} from '~/utils/importEntries'
import { customTotp, DEFAULT_TOTP, normalizeTotpSecret, parseTotpSettings } from '~/utils/totp'
import type {
  AccountChanges,
  FormData,
  VaultEntry,
  AegisDatabase,
  AuthyEntry,
  TwoFasBackup,
  TwoFasService,
} from '~/types'

export type ImportFormat =
  | '2fas'
  | 'aegis'
  | 'andotp'
  | 'authy'
  | 'bitwarden'
  | 'ente'
  | 'proton'
  | 'google'
  | 'tauthy'
  | 'otpauth'

export type ImportPreview = {
  format: ImportFormat
  sourceName: string
  entries: VaultEntry[]
  newCount: number
  duplicateCount: number
  duplicateIndices: number[]
  skipped: SkippedImportEntry[]
}

const MAX_OTP_AUTH_FILE_SIZE = 1024 * 1024
const MAX_OTP_AUTH_ENTRIES = 500
const MAX_ENCRYPTED_2FAS_FILE_SIZE = 90 * 1024 * 1024
const MAX_ENCRYPTED_ENTE_FILE_SIZE = 4 * 1024 * 1024
const MAX_PROVIDER_JSON_FILE_SIZE = 16 * 1024 * 1024

export type GeneratedTOTPs = {
  codes: Array<string | null>
  expiresAtMs: number
  periodMs: number
}

type EncryptedImportAdapter = {
  isEncrypted: (json: unknown) => boolean
  decrypt: (json: unknown, password: string) => Promise<unknown>
}

export const isEncryptedAegisBackup = (json: unknown) =>
  typeof (json as { db?: unknown })?.db === 'string'

export const decryptAegisBackup = async (json: unknown, password: string) => {
  if (!isEncryptedAegisBackup(json)) {
    throw Error('importFailed')
  }

  try {
    return await invoke<AegisDatabase>('decrypt_aegis_vault', {
      vault: JSON.stringify(json),
      password,
    })
  } catch (err) {
    if (typeof err === 'string') throw Error(err)
    throw Error('importFailed')
  }
}

export const isEncryptedTauthyBackup = (json: unknown) =>
  (json as { format?: unknown })?.format === 'tauthy-backup-encrypted'

export const isEncryptedTwoFasBackup = (json: unknown) =>
  typeof (json as { servicesEncrypted?: unknown })?.servicesEncrypted === 'string'

export const isEncryptedEnteExport = (json: unknown) =>
  typeof (json as { encryptedData?: unknown })?.encryptedData === 'string' &&
  typeof (json as { encryptionNonce?: unknown })?.encryptionNonce === 'string'

export const decryptTauthyBackup = async (json: unknown, password: string) => {
  if (!isEncryptedTauthyBackup(json)) throw Error('importFailed')

  try {
    return await invoke<unknown>('decrypt_tauthy_backup', {
      backup: JSON.stringify(json),
      password,
    })
  } catch (err) {
    if (typeof err === 'string') throw Error(err)
    throw Error('importFailed')
  }
}

const encryptedImportAdapters: Partial<Record<ImportFormat, EncryptedImportAdapter>> = {
  proton: {
    isEncrypted: (json) => typeof (json as { content?: unknown })?.content === 'string',
    decrypt: async (json, password) => {
      try {
        return await invoke<unknown>('decrypt_proton_export', {
          export: JSON.stringify(json),
          password,
        })
      } catch (err) {
        if (typeof err === 'string') throw Error(err)
        throw Error('importFailed')
      }
    },
  },
  '2fas': {
    isEncrypted: isEncryptedTwoFasBackup,
    decrypt: async (json, password) => {
      try {
        return await invoke<TwoFasBackup>('decrypt_twofas_backup', {
          backup: JSON.stringify(json),
          password,
        })
      } catch (err) {
        if (typeof err === 'string') throw Error(err)
        throw Error('importFailed')
      }
    },
  },
  ente: {
    isEncrypted: isEncryptedEnteExport,
    decrypt: async (json, password) => {
      try {
        return await invoke<string>('decrypt_ente_export', {
          export: JSON.stringify(json),
          password,
        })
      } catch (err) {
        if (typeof err === 'string') throw Error(err)
        throw Error('importFailed')
      }
    },
  },
  aegis: {
    isEncrypted: isEncryptedAegisBackup,
    decrypt: async (json, password) => ({
      ...(json as object),
      db: await decryptAegisBackup(json, password),
    }),
  },
  tauthy: {
    isEncrypted: isEncryptedTauthyBackup,
    decrypt: decryptTauthyBackup,
  },
}

export const isEncryptedImport = (json: unknown, format: ImportFormat) =>
  encryptedImportAdapters[format]?.isEncrypted(json) ?? false

const decryptImport = async (json: unknown, format: ImportFormat, password: string) => {
  const adapter = encryptedImportAdapters[format]
  if (!adapter) throw Error('importEncryptedUnsupported')
  return adapter.decrypt(json, password)
}

export const getTOTPRefreshDelay = (expiresAtMs: number, now = Date.now()) =>
  Math.max(expiresAtMs - now, 1)

const importedTotp = (algorithm: unknown, digits: unknown, period: unknown) => {
  const normalized =
    typeof algorithm === 'string' ? algorithm.toUpperCase().replace(/^SHA-/, 'SHA') : algorithm
  const settings = parseTotpSettings(normalized, digits, period)
  if (!settings) throw Error('importUnsupportedOtp')
  return customTotp(settings)
}

const decodeOtpLabel = (pathname: string) => {
  try {
    return decodeURIComponent(pathname.replace(/^\//, ''))
  } catch {
    throw Error('importFailed')
  }
}

const normalizedSecret = normalizeTotpSecret

export const parseOtpAuthUri = (value: string): VaultEntry => {
  let uri: URL

  try {
    uri = new URL(value)
  } catch {
    throw Error('importFailed')
  }

  if (uri.protocol !== 'otpauth:') throw Error('importFailed')
  if (uri.hostname.toLowerCase() !== 'totp') throw Error('importUnsupportedOtp')

  const secret = uri.searchParams.get('secret')?.trim()
  const label = decodeOtpLabel(uri.pathname).trim()
  if (!secret || !label) {
    throw Error('importFailed')
  }

  const algorithm = uri.searchParams.get('algorithm') ?? 'SHA1'
  const digits = Number(uri.searchParams.get('digits') ?? 6)
  const period = Number(uri.searchParams.get('period') ?? 30)
  const settings = importedTotp(algorithm, digits, period)

  const separator = label.indexOf(':')
  const labelIssuer = separator >= 0 ? label.slice(0, separator).trim() : ''
  const account = separator >= 0 ? label.slice(separator + 1).trim() : label
  const issuer = uri.searchParams.get('issuer')?.trim() || labelIssuer
  const group = uri.searchParams.get('group')?.trim()

  return {
    uuid: generateUUID(),
    name: account || label,
    issuer: issuer || undefined,
    secret,
    ...(group && { group }),
    ...settings,
  }
}

const otpAuthLabel = (value: string) => {
  try {
    const uri = new URL(value)
    return uri.protocol === 'otpauth:' ? decodeOtpLabel(uri.pathname) : undefined
  } catch {
    return undefined
  }
}

const checkImportSecret = (secret: string) => {
  if (!/^[A-Z2-7]+$/.test(normalizedSecret(secret))) throw Error('importInvalidSecret')
}

export const parseOtpAuthUriList = (text: string): ImportRow<VaultEntry>[] => {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  if (lines.filter((line) => line.trim()).length > MAX_OTP_AUTH_ENTRIES) {
    throw Error('importOtpAuthTooMany')
  }
  return parseImportRows(
    lines,
    (line) => {
      if (!line.trim()) return undefined
      const entry = parseOtpAuthUri(line.trim())
      checkImportSecret(entry.secret)
      return entry
    },
    otpAuthLabel,
  )
}

const importEntryKey = (entry: VaultEntry) =>
  JSON.stringify([
    normalizedSecret(entry.secret),
    entry.issuer?.trim().toLowerCase() ?? '',
    entry.name.trim().toLowerCase(),
    entry.group?.trim().toLowerCase() ?? '',
    entry.icon ?? '',
    (entry.totp ?? DEFAULT_TOTP).algorithm,
    (entry.totp ?? DEFAULT_TOTP).digits,
    (entry.totp ?? DEFAULT_TOTP).period,
  ])

const totpArguments = (entries: Pick<VaultEntry, 'secret' | 'totp'>[]) =>
  entries.map(({ secret, totp }) => (totp ? { secret, totp } : secret))

const validateOtpAuthEntries = async (rows: ImportRow<VaultEntry>[]) => {
  const validRows = rows.filter(isParsedImportRow)
  if (!validRows.length) return rows
  let generated: GeneratedTOTPs
  try {
    generated = await invoke<GeneratedTOTPs>('generate_totps', {
      arguments: totpArguments(validRows.map(({ entry }) => entry)),
    })
  } catch {
    throw Error('importFailed')
  }
  const codes = generated?.codes
  if (
    !Array.isArray(codes) ||
    codes.length !== validRows.length ||
    codes.some((code) => code !== null && typeof code !== 'string')
  ) {
    throw Error('importFailed')
  }

  let codeIndex = 0
  return rows.map<ImportRow<VaultEntry>>((row) => {
    if (!isParsedImportRow(row) || codes[codeIndex++] !== null) return row
    return {
      position: row.position,
      label: importEntryLabel(row.entry.name),
      reason: 'invalidSecret',
    }
  })
}

const parseOtpAuthImport = async (file: File) => {
  if (file.size > MAX_OTP_AUTH_FILE_SIZE) throw Error('importOtpAuthTooLarge')
  return parseOtpAuthUriList(await file.text())
}

const planImport = (current: VaultEntry[], imported: VaultEntry[], format: ImportFormat) => {
  if (format === 'tauthy') {
    const merged = mergeTauthyImport(current, imported)
    const existingIds = new Set(current.map((entry) => entry.uuid))
    const duplicateIndices = imported.flatMap((entry, index) =>
      existingIds.has(entry.uuid) ? [index] : [],
    )
    return { merged, duplicateIndices }
  }

  const seenKeys = new Set(current.map(importEntryKey))
  const seenIds = new Set(current.map((entry) => entry.uuid))
  const additions: VaultEntry[] = []
  const duplicateIndices: number[] = []
  imported.forEach((entry, index) => {
    const key = importEntryKey(entry)
    if (seenKeys.has(key)) {
      duplicateIndices.push(index)
      return
    }
    if (seenIds.has(entry.uuid)) throw Error('importIdConflict')
    seenKeys.add(key)
    seenIds.add(entry.uuid)
    additions.push(entry)
  })
  return { merged: [...current, ...additions], duplicateIndices }
}

const twoFasServiceToUri = (service: TwoFasService) => {
  const otp = service?.otp
  if (
    !otp ||
    typeof otp !== 'object' ||
    Array.isArray(otp) ||
    typeof service.secret !== 'string' ||
    !service.secret.trim() ||
    [service.name, otp.tokenType, otp.link, otp.issuer, otp.account, otp.label].some(
      (field) => field != null && typeof field !== 'string',
    ) ||
    (otp.algorithm != null && typeof otp.algorithm !== 'string') ||
    [otp.digits, otp.period].some(
      (field) => field != null && typeof field !== 'number' && typeof field !== 'string',
    )
  ) {
    throw Error('importFailed')
  }

  if ((otp.tokenType ?? 'TOTP').toUpperCase() !== 'TOTP') {
    throw Error('importUnsupportedOtp')
  }

  if (otp.link?.trim()) {
    let uri: URL
    try {
      uri = new URL(otp.link)
    } catch {
      throw Error('importFailed')
    }
    for (const key of ['algorithm', 'digits', 'period'] as const) {
      if (!uri.searchParams.has(key) && otp[key] !== undefined) {
        uri.searchParams.set(key, String(otp[key]))
      }
    }
    return uri.toString()
  }

  const issuer = otp.issuer?.trim() || service.name?.trim()
  const account = otp.account?.trim() || otp.label?.trim() || service.name?.trim()
  if (!account) {
    throw Error('importFailed')
  }

  let uri: URL
  try {
    uri = new URL(`otpauth://totp/${encodeURIComponent(account)}`)
  } catch {
    throw Error('importFailed')
  }
  uri.searchParams.set('secret', service.secret.trim())
  if (issuer) uri.searchParams.set('issuer', issuer)
  uri.searchParams.set('algorithm', otp.algorithm ?? 'SHA1')
  uri.searchParams.set('digits', String(otp.digits ?? 6))
  uri.searchParams.set('period', String(otp.period ?? 30))
  return uri.toString()
}

export const parseImportedEntries = (
  json: unknown,
  format: ImportFormat,
): ImportRow<VaultEntry>[] => {
  if (format === 'andotp') {
    if (!Array.isArray(json)) throw Error('importFailed')
    if (json.length > MAX_OTP_AUTH_ENTRIES) throw Error('importOtpAuthTooMany')
    return parseImportRows(
      json,
      (entry) => {
        if (
          typeof entry?.secret !== 'string' ||
          typeof entry?.label !== 'string' ||
          !entry.label.trim() ||
          (entry.issuer !== undefined && typeof entry.issuer !== 'string')
        ) {
          throw Error('importFailed')
        }
        // Older andOTP backups omit these fields and use the standard TOTP defaults.
        // Explicit nonstandard settings must never be silently changed.
        const type = entry.type === undefined ? 'TOTP' : entry.type
        if (typeof type !== 'string' || type.toUpperCase() !== 'TOTP') {
          throw Error('importUnsupportedOtp')
        }
        const secret = normalizedSecret(entry.secret)
        checkImportSecret(secret)
        let name = entry.label.trim()
        let issuer = entry.issuer?.trim()
        // Before issuer became a separate field, andOTP used "Issuer - Label".
        if (entry.issuer === undefined) {
          const separator = name.indexOf(' - ')
          if (separator > 0) {
            issuer = name.slice(0, separator).trim()
            name = name.slice(separator + 3).trim() || issuer
          }
        }
        return {
          uuid: generateUUID(),
          name,
          issuer: issuer || undefined,
          secret,
          ...importedTotp(
            entry.algorithm === undefined ? 'SHA1' : entry.algorithm,
            entry.digits === undefined ? 6 : entry.digits,
            entry.period === undefined ? 30 : entry.period,
          ),
        }
      },
      (entry) => entry?.label,
    )
  }

  if (format === 'bitwarden') {
    const backup = json as { encrypted?: unknown; items?: unknown }
    if (backup?.encrypted !== false) throw Error('importEncryptedUnsupported')
    if (!Array.isArray(backup.items)) throw Error('importFailed')
    // Password Manager exports contain unrelated credentials. Only extract TOTPs.
    const hasTotp = (item: { login?: { totp?: unknown } } | null) => {
      const totp = item?.login?.totp
      return totp != null && totp !== ''
    }
    if (backup.items.filter(hasTotp).length > MAX_OTP_AUTH_ENTRIES) {
      throw Error('importOtpAuthTooMany')
    }
    return parseImportRows(
      backup.items,
      (item) => {
        if (!hasTotp(item)) return undefined
        const totp = item.login.totp
        if (typeof totp !== 'string' || typeof item.name !== 'string' || !item.name.trim()) {
          throw Error('importFailed')
        }
        const secret = normalizedSecret(totp)
        const entry = /^[A-Z2-7]+$/.test(secret)
          ? { uuid: generateUUID(), name: item.name.trim(), secret }
          : parseOtpAuthUri(totp.trim())
        checkImportSecret(entry.secret)
        return { ...entry, name: item.name.trim() }
      },
      (item) => item?.name,
    )
  }

  if (format === 'proton') {
    const backup = json as { version?: unknown; entries?: unknown }
    if (backup?.version !== 1) throw Error('importEncryptedUnsupported')
    if (!Array.isArray(backup.entries)) throw Error('importFailed')
    if (backup.entries.length > MAX_OTP_AUTH_ENTRIES) throw Error('importOtpAuthTooMany')
    return parseImportRows(
      backup.entries,
      (item) => {
        if (typeof item?.content?.uri !== 'string') throw Error('importFailed')
        const entry = parseOtpAuthUri(item.content.uri)
        checkImportSecret(entry.secret)
        const name = item.content.name
        if (name !== undefined && typeof name !== 'string') throw Error('importFailed')
        return { ...entry, name: name?.trim() || entry.name }
      },
      (item) => item?.content?.name,
    )
  }

  if (format === '2fas') {
    const backup = json as TwoFasBackup
    if (typeof backup?.servicesEncrypted === 'string') {
      throw Error('importPasswordRequired')
    }
    if (!Array.isArray(backup?.services)) {
      throw Error('importFailed')
    }

    const groupNames = new Map(
      (Array.isArray(backup.groups) ? backup.groups : [])
        .filter((group) => typeof group?.id === 'string' && typeof group?.name === 'string')
        .map((group) => [group.id as string, group.name as string]),
    )

    return parseImportRows(
      backup.services,
      (service) => {
        const entry = parseOtpAuthUri(twoFasServiceToUri(service))
        if (
          typeof service.secret !== 'string' ||
          normalizedSecret(entry.secret) !== normalizedSecret(service.secret)
        ) {
          throw Error('importFailed')
        }
        checkImportSecret(entry.secret)

        return {
          ...entry,
          group: service.groupId ? groupNames.get(service.groupId) : undefined,
        }
      },
      (service) => service?.name || service?.otp?.account,
    )
  }

  if (format === 'aegis') {
    const backup = json as { db?: AegisDatabase | string }
    if (typeof backup?.db === 'string') {
      throw Error('importPasswordRequired')
    }

    if (!Array.isArray(backup?.db?.entries)) {
      throw Error('importFailed')
    }

    const entries = backup.db.entries
    const groupNames = new Map(
      (Array.isArray(backup.db.groups) ? backup.db.groups : [])
        .filter((group) => typeof group?.uuid === 'string' && typeof group?.name === 'string')
        .map((group) => [group.uuid as string, group.name as string]),
    )
    return parseImportRows(
      entries,
      (entry) => {
        if (typeof entry?.type !== 'string') throw Error('importFailed')
        if (entry.type !== 'totp') throw Error('importUnsupportedOtp')
        if (
          typeof entry.info?.secret !== 'string' ||
          typeof entry.uuid !== 'string' ||
          !entry.uuid.trim() ||
          typeof entry.name !== 'string' ||
          [entry.issuer, entry.group, entry.icon].some(
            (field) => field != null && typeof field !== 'string',
          ) ||
          (entry.groups != null && !Array.isArray(entry.groups))
        ) {
          throw Error('importFailed')
        }
        checkImportSecret(entry.info.secret)
        const currentGroup = entry.groups?.map((group) => groupNames.get(group)).find(Boolean)
        return {
          uuid: entry.uuid,
          name: entry.name,
          issuer: entry.issuer ?? undefined,
          group: currentGroup || entry.group || undefined,
          secret: entry.info.secret,
          icon: entry.icon ?? undefined,
          ...importedTotp(entry.info.algo, entry.info.digits, entry.info.period),
        }
      },
      (entry) => entry?.name,
    )
  }

  if (format === 'authy') {
    if (!Array.isArray(json)) throw Error('importFailed')
    const entries = json as AuthyEntry[]
    return parseImportRows(
      entries,
      (entry) => {
        if (
          typeof entry?.name !== 'string' ||
          typeof entry.secret !== 'string' ||
          (entry.uri != null && typeof entry.uri !== 'string')
        ) {
          throw Error('importFailed')
        }
        const { name, secret, uri } = entry
        checkImportSecret(secret)
        if (!uri) return { uuid: generateUUID(), name, secret }
        const account = parseOtpAuthUri(uri)
        if (normalizedSecret(account.secret) !== normalizedSecret(secret))
          throw Error('importFailed')
        return { ...account, name, secret }
      },
      (entry) => entry?.name,
    )
  }

  if (format === 'tauthy') {
    return parseTauthyBackup(json)
  }

  throw Error('importFailed')
}

export const generateTOTPs = async (entries: Pick<VaultEntry, 'secret' | 'totp'>[]) => {
  try {
    return await invoke<GeneratedTOTPs>('generate_totps', { arguments: totpArguments(entries) })
  } catch (err) {
    console.error('error from backend:', err)
    return {
      codes: entries.map(() => null),
      expiresAtMs: Date.now() + 1000,
      periodMs: DEFAULT_TOTP.period * 1000,
    }
  }
}

export const createCode = async (formData: FormData) => {
  const entry = {
    ...formData,
    uuid: generateUUID(),
  }

  await vault.updateEntries((entries) => ({ entries: [...entries, entry], result: undefined }))
}

export const editCode = (uuid: string, { totp, ...changes }: AccountChanges) =>
  vault.updateEntries((entries) => {
    if (!entries.some((entry) => entry.uuid === uuid)) throw Error('Account no longer exists')
    return {
      entries: entries.map((entry) => {
        if (entry.uuid !== uuid) return entry
        const updated = { ...entry, ...changes }
        if (totp) {
          const next = customTotp({ ...(entry.totp ?? DEFAULT_TOTP), ...totp }).totp
          if (next) updated.totp = next
          else delete updated.totp
        }
        return updated
      }),
      result: undefined,
    }
  })

export const deleteCode = (id: string) =>
  vault.updateEntries((entries) => {
    const entry = entries.find((entry) => entry.uuid === id)
    if (!entry) throw Error('Account no longer exists')
    return { entries: entries.filter((entry) => entry.uuid !== id), result: entry }
  })

export const restoreCode = (entry: VaultEntry) =>
  vault.updateEntries((entries) => ({
    entries: entries.some((current) => current.uuid === entry.uuid) ? entries : [...entries, entry],
    result: undefined,
  }))

const parseImportFile = async (file: File, format: ImportFormat, password?: string) => {
  if (format === 'google') throw Error('importFailed')
  if (format === 'otpauth') return parseOtpAuthImport(file)
  if (
    (format === 'bitwarden' || format === 'proton' || format === 'andotp') &&
    file.size > MAX_PROVIDER_JSON_FILE_SIZE
  ) {
    throw Error('importEncryptedUnsupported')
  }
  if (format === '2fas' && file.size > MAX_ENCRYPTED_2FAS_FILE_SIZE) {
    throw Error('importEncryptedUnsupported')
  }
  if (format === 'ente' && file.size > MAX_ENCRYPTED_ENTE_FILE_SIZE) {
    throw Error('importEncryptedUnsupported')
  }

  let json: unknown
  try {
    traceImport('fileReadStarted')
    const text = await file.text()
    traceImport('fileReadFinished')
    traceImport('jsonParseStarted')
    json = JSON.parse(text)
    traceImport('jsonParseFinished')
  } catch {
    traceImport('fileReadOrParseFailed')
    throw Error('importFailed')
  }

  if (isEncryptedImport(json, format)) {
    if (password === undefined) {
      traceImport('passwordRequired')
      throw Error('importPasswordRequired')
    }
    traceImport('decryptStarted')
    json = await decryptImport(json, format, password)
    traceImport('decryptFinished')
  }

  if (format === 'ente') {
    if (typeof json !== 'string') throw Error('importEncryptedUnsupported')
    return parseOtpAuthUriList(json)
  }

  traceImport('entriesParseStarted')
  const entries = parseImportedEntries(json, format)
  traceImport('entriesParseFinished')
  return entries
}

const previewImportedEntries = async (
  rows: ImportRow<VaultEntry>[],
  format: ImportFormat,
  sourceName: string,
): Promise<ImportPreview> => {
  const validated = await validateOtpAuthEntries(rows)
  const entries = requireImportEntries(validated)
  const skipped = validated.filter((row): row is SkippedImportEntry => !isParsedImportRow(row))
  traceImport('vaultReadStarted')
  const currentVault = await vault.getVault()
  traceImport('vaultReadFinished')
  traceImport('mergePlanStarted')
  const { duplicateIndices } = planImport(currentVault, entries, format)
  traceImport('previewReady')
  return {
    format,
    sourceName,
    entries,
    skipped,
    newCount: entries.length - duplicateIndices.length,
    duplicateCount: duplicateIndices.length,
    duplicateIndices,
  }
}

export const prepareImport = async (
  file: File,
  format: ImportFormat,
  password?: string,
): Promise<ImportPreview> =>
  previewImportedEntries(await parseImportFile(file, format, password), format, file.name)

export const prepareGoogleImport = async (
  accounts: ImportRow<GoogleAccount>[],
): Promise<ImportPreview> => {
  if (!accounts.length || accounts.length > MAX_OTP_AUTH_ENTRIES) {
    throw Error('importGoogleTooMany')
  }
  const rows = accounts.map((row) =>
    isParsedImportRow(row) ? { ...row, entry: { ...row.entry, uuid: generateUUID() } } : row,
  )
  return previewImportedEntries(rows, 'google', 'Google Authenticator')
}

export const commitPreparedImport = (preview: ImportPreview) =>
  vault.updateEntries((entries) => {
    const { merged } = planImport(entries, preview.entries, preview.format)
    const addedCount = merged.length - entries.length
    return { entries: addedCount > 0 ? merged : entries, result: addedCount }
  })

export const importFile = async (file: File, format: ImportFormat, password?: string) => {
  const preview = await prepareImport(file, format, password)
  await commitPreparedImport(preview)
  return preview
}

export const importCodes = (event: ChangeEvent<HTMLInputElement>, format: ImportFormat) => {
  const file = event.target.files?.[0]
  if (!file) return Promise.reject(Error('importFailed'))
  return importFile(file, format)
}

export const exportCodes = async (password?: string) => {
  const entries = await vault.getVault()

  if (entries.length === 0) {
    throw Error('exportEmpty')
  }

  const exportedAt = new Date()
  const timestamp = exportedAt
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/:/g, '-')
  let backup: unknown = createTauthyBackup(entries, exportedAt)
  const encrypted = password !== undefined
  const fileName = encrypted
    ? `tauthy-export-${timestamp}.tauthy`
    : `tauthy-export-${timestamp}.json`
  const filePath = await save({
    defaultPath: fileName,
    filters: encrypted
      ? [{ name: 'Tauthy encrypted backup', extensions: ['tauthy'] }]
      : [{ name: 'JSON', extensions: ['json'] }],
  })

  if (!filePath) {
    throw Error('exportCancelled')
  }

  try {
    if (encrypted) {
      backup = await invoke<unknown>('encrypt_tauthy_backup', { backup, password })
    }
    const file = `${JSON.stringify(backup, null, 2)}\n`
    await writeTextFile(filePath, file)
  } catch (err) {
    throw Error('exportFailed')
  }

  // Metadata is best-effort; a successful file write remains a successful export.
  await recordBackupExport(entries, encrypted).catch(() => undefined)

  return 'exportSuccess'
}
