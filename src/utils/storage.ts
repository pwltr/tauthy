import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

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
export const VAULT_LOCK_EVENT = 'tauthy:vault-lock'

export class Vault {
  private ready: Promise<void>
  private sessionListener?: Promise<UnlistenFn>
  private cachedRecord?: Promise<string>
  private accountSession = 0
  private passwordProtected = false

  constructor() {
    this.ready = this.initialize()
    // Attach a handler immediately; Main will still receive the original error.
    void this.ready.catch(() => undefined)
  }

  private async initialize() {
    this.sessionListener ??= listen<void>('tauthy://vault-session-revoked', () => {
      this.endAccountSession()
    }).catch((error) => {
      this.sessionListener = undefined
      throw error
    })
    await this.sessionListener
    await invoke<void>('vault_initialize')
  }

  hasPassword() {
    return this.passwordProtected
  }

  private setProtection(protectedByPassword: boolean) {
    this.passwordProtected = protectedByPassword
    window.dispatchEvent(new Event(VAULT_PROTECTION_EVENT))
  }

  async prepare(retry = false) {
    if (retry) this.ready = this.initialize()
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
    if (this.cachedRecord) return this.cachedRecord
    const read = this.ready.then(() => invoke<string>('vault_get'))
    this.cachedRecord = read
    try {
      return await read
    } catch (error) {
      if (this.cachedRecord === read) this.invalidateCache()
      throw error
    }
  }

  async getVault() {
    const vault = await this.checkVault()
    const vaultJSON: VaultEntry[] = JSON.parse(vault)
    return vaultJSON
  }

  invalidateCache() {
    this.cachedRecord = undefined
  }

  private endAccountSession() {
    this.accountSession += 1
    this.invalidateCache()
    window.dispatchEvent(new Event(VAULT_LOCK_EVENT))
  }

  private accountsChanged() {
    this.invalidateCache()
    window.dispatchEvent(new Event(VAULT_DATA_EVENT))
    // A failed sync must not turn a committed local edit into a failure.
    void syncInBackground()
  }

  async updateEntries<T>(
    update: (current: VaultEntry[]) => { entries: VaultEntry[]; result: T },
  ): Promise<T> {
    const session = this.accountSession
    await this.ready
    try {
      // Sync and other edits may commit between our read and write. Reapply
      // only the requested change when the backend rejects a stale snapshot.
      for (let attempt = 0; attempt < 3 && session === this.accountSession; attempt += 1) {
        const expected = await invoke<string>('vault_get')
        if (session !== this.accountSession) break
        const current: VaultEntry[] = JSON.parse(expected)
        const { entries, result } = update(current)
        if (entries === current) return result
        const saved = await invoke<boolean>('vault_save_if_current', {
          expected,
          record: JSON.stringify(entries),
        })
        if (saved) {
          if (session === this.accountSession) this.accountsChanged()
          return result
        }
      }
      throw Error('Vault changed before the account update could be saved')
    } catch (error) {
      this.invalidateCache()
      throw error
    }
  }

  async save(record: string) {
    await this.ready
    try {
      await invoke('vault_save', { record })
    } catch (error) {
      this.invalidateCache()
      throw error
    }
    this.accountsChanged()
  }

  async reset() {
    await this.save('[]')
  }

  async destroy() {
    this.endAccountSession()
    await this.ready
    await invoke('vault_delete', { confirmed: true })
    resetBackupStatus()
    this.invalidateCache()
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
    this.endAccountSession()
    console.info('locking vault...')
    await invoke('vault_unload')
    this.invalidateCache()
    console.info('vault locked.')
  }

  async unlock(password: string, targetPassword?: string) {
    await this.ready
    this.invalidateCache()
    await invoke(
      'vault_load',
      targetPassword === undefined ? { password } : { password, targetPassword },
    )
    const opened = await this.getStatus()
    this.setProtection(opened.protectionHint === 'password')
  }

  async changePassword(password: string, currentPassword?: string) {
    await this.ready
    this.invalidateCache()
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
    this.endAccountSession()
    await invoke('vault_import_foreign', {
      ...options,
      currentPassword: options.currentPassword || null,
      password: options.password || null,
      confirmed: true,
      disconnectSync: true,
    })
    this.invalidateCache()
    resetBackupStatus()
    window.dispatchEvent(new Event(VAULT_DATA_EVENT))
    const status = await this.getStatus()
    this.setProtection(status.protectionHint === 'password')
  }
}

export const vault = new Vault()

window.addEventListener(SYNC_COMPLETE_EVENT, () => vault.invalidateCache())
