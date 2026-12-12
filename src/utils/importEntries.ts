export type SkippedImportEntry = {
  position: number
  label?: string
  reason: 'unsupportedOtp' | 'invalidEntry' | 'invalidSecret'
}

export type ImportRow<T> = { position: number; entry: T } | SkippedImportEntry

export const importEntryLabel = (value: unknown) =>
  typeof value === 'string' ? value.trim().slice(0, 200) || undefined : undefined

export const parseImportRows = <Input, Entry>(
  input: Input[],
  parse: (value: Input) => Entry | undefined,
  getLabel?: (value: Input) => unknown,
): ImportRow<Entry>[] =>
  input.flatMap<ImportRow<Entry>>((value, index) => {
    const position = index + 1
    try {
      const entry = parse(value)
      return entry === undefined ? [] : [{ position, entry }]
    } catch (error) {
      if (!(error instanceof Error)) throw error
      let reason: SkippedImportEntry['reason']
      switch (error.message) {
        case 'importUnsupportedOtp':
          reason = 'unsupportedOtp'
          break
        case 'importFailed':
        case 'importGoogleInvalidQr':
          reason = 'invalidEntry'
          break
        case 'importInvalidSecret':
          reason = 'invalidSecret'
          break
        default:
          throw error
      }
      return [{ position, label: importEntryLabel(getLabel?.(value)), reason }]
    }
  })

export const isParsedImportRow = <T>(row: ImportRow<T>): row is { position: number; entry: T } =>
  'entry' in row

export const requireImportEntries = <T>(rows: ImportRow<T>[]): T[] => {
  const entries = rows.filter(isParsedImportRow).map(({ entry }) => entry)
  if (entries.length) return entries
  if (rows.length && rows.every((row) => 'reason' in row && row.reason === 'unsupportedOtp')) {
    throw Error('importUnsupportedOtp')
  }
  throw Error('importFailed')
}
