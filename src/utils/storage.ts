import { invoke } from '@tauri-apps/api/core'

import { VaultEntry } from '~/types'
import { SYNC_COMPLETE_EVENT, syncInBackground } from '~/utils/sync'
import { VAULT_DATA_EVENT, resetBackupStatus } from '~/utils/backupStatus'

export interface VaultStatus {
  status: 'locked' | 'unlocked'
  lifecycle?: 'new' | 'transactionPending' | 'active' | 'deleting' | 'deleted'
  protectionHint?: 'password' | 'deviceCredential' | 'none' | null
  operation?: string | null
  phase?: string | null
}

export const VAULT_PROTECTION_EVENT = 'tauthy:vault-protection'

export class Vault {
  private ready: Promise<void>
  private cachedRecord?: string
  private passwordProtected = false

  constructor() {
    this.ready = invoke<void>('vault_initialize')
    // Attach a handler immediately; Main will still receive the original error.
    void this.ready.catch(() => undefined)
  }

  hasPassword() {
    return this.passwordProtected
  }

  private setProtection(protectedByPassword: boolean) {
    this.passwordProtected = protectedByPassword
    window.dispatchEvent(new Event(VAULT_PROTECTION_EVENT))
  }

  async prepare(retry = false) {
    if (retry) this.ready = invoke<void>('vault_initialize')
    await this.ready
    const status = await this.getStatus()
    if (status.protectionHint != null) this.setProtection(status.protectionHint === 'password')
    if (status.lifecycle === 'new' || status.lifecycle === 'deleted') return status
    if (status.status === 'locked' && status.protectionHint === 'deviceCredential') {
      await this.unlock('')
      return this.getStatus()
    }
    return status
  }

  async create(password?: string) {
    await this.ready
    await invoke('vault_create', { password: password || null, confirmed: true })
    this.setProtection(!!password)
    await this.reset()
  }

  async checkVault() {
    if (this.cachedRecord !== undefined) return this.cachedRecord

    await this.ready
    this.cachedRecord = await invoke<string>('vault_get')
    return this.cachedRecord
  }

  async getVault() {
    const vault = await this.checkVault()
    const vaultJSON: VaultEntry[] = JSON.parse(vault)
    return vaultJSON
  }

  invalidateCache() {
    this.cachedRecord = undefined
  }

  async save(record: string) {
    await this.ready
    try {
      await invoke('vault_save', { record })
    } catch (error) {
      this.cachedRecord = undefined
      throw error
    }
    this.cachedRecord = record
    window.dispatchEvent(new Event(VAULT_DATA_EVENT))
    // Sync is deliberately best-effort. A missing cloud folder or network
    // failure must never turn a successful local vault edit into a failure.
    void syncInBackground()
  }

  async reset() {
    await this.save('[]')
  }

  async destroy() {
    await this.ready
    await invoke('vault_delete', { confirmed: true })
    resetBackupStatus()
    this.cachedRecord = undefined
    this.setProtection(false)
  }

  async getStatus() {
    await this.ready
    return await invoke<VaultStatus>('vault_status')
  }

  async isUnlocked() {
    return (await this.getStatus()).status === 'unlocked'
  }

  onStatusChange() {
    // The compatibility layer locks explicitly, so no status event is emitted.
  }

  async lock() {
    console.info('locking vault...')
    await invoke('vault_unload')
    this.cachedRecord = undefined
    console.info('vault locked.')
  }

  async unlock(password: string, targetPassword?: string) {
    await this.ready
    this.cachedRecord = undefined
    await invoke(
      'vault_load',
      targetPassword === undefined ? { password } : { password, targetPassword },
    )
    const opened = await this.getStatus()
    this.setProtection(opened.protectionHint === 'password')
  }

  async changePassword(password: string, currentPassword?: string) {
    await this.ready
    this.cachedRecord = undefined
    await invoke('vault_change_password', {
      password: password || null,
      currentPassword: currentPassword ?? null,
      confirmed: true,
    })
    this.setProtection(!!password)
  }

  async importForeign(options: {
    path: string
    foreignPassword: string
    currentPassword: string
    password: string
    recovery: boolean
  }) {
    await this.ready
    this.cachedRecord = undefined
    await invoke('vault_import_foreign', {
      ...options,
      currentPassword: options.currentPassword || null,
      password: options.password || null,
      confirmed: true,
      disconnectSync: true,
    })
    resetBackupStatus()
    window.dispatchEvent(new Event(VAULT_DATA_EVENT))
    const status = await this.getStatus()
    this.setProtection(status.protectionHint === 'password')
  }
}

export const vault = new Vault()

window.addEventListener(SYNC_COMPLETE_EVENT, () => vault.invalidateCache())
