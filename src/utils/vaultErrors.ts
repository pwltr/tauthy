export const vaultErrorCode = (error: unknown): string => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : 'vaultTaskFailed'
  }
  return 'vaultTaskFailed'
}

export const vaultActionsBlocked = (code: string) =>
  [
    'vaultLegacyUpgradeRequired',
    'vaultLegacyRecoveryRequired',
    'vaultLegacyExportRequired',
    'vaultUnsupportedDurability',
  ].includes(code)

export const vaultErrorMessage = (error: unknown, t: (key: string) => string): string => {
  const code = vaultErrorCode(error)
  const groups: Record<string, string> = {
    vaultLegacyUpgradeRequired: 'legacyUpgradeRequired',
    vaultLegacyRecoveryRequired: 'legacyRecoveryRequired',
    vaultLegacyExportRequired: 'legacyExportRequired',
    vaultAuthenticationFailed: 'authentication',
    vaultCorrupt: 'corrupt',
    vaultUnsupportedEnvelope: 'unsupported',
    vaultUnsupportedDurability: 'platform',
    vaultIdentityMismatch: 'identity',
    vaultMissing: 'missing',
    vaultCredentialMissing: 'credentialMissing',
    vaultCredentialUnavailable: 'credentialUnavailable',
    vaultCredentialAccessDenied: 'credentialDenied',
    vaultCredentialMalformed: 'credentialMalformed',
    vaultReconciliationFailed: 'reconciliation',
    vaultSourceChanged: 'reconciliation',
    vaultStagedCleanupFailed: 'stagedCleanup',
    vaultNeedsPreparation: 'preparation',
    vaultPendingUnlock: 'preparation',
    vaultTooLarge: 'tooLarge',
    vaultEmptyPassword: 'emptyPassword',
    vaultLocked: 'locked',
    vaultIo: 'io',
    vaultForeignCredentialRequired: 'foreignCredential',
  }
  const key = `vaultErrors.${groups[code] ?? 'generic'}`
  const translated = t(key)
  return translated === key ? t('vaultErrors.generic') : translated
}
