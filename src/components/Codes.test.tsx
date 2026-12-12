import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('~/hooks/useBackupStatus', () => ({
  useBackupStatus: () => ({ reminder: true, dismiss: vi.fn(), snooze: vi.fn() }),
}))

const mocks = vi.hoisted(() => ({
  generateTOTPs: vi.fn(),
  getVault: vi.fn(),
  translate: (key: string) => key,
}))

vi.mock('~/utils/storage', () => ({ vault: { getVault: mocks.getVault } }))
vi.mock('~/utils/accountDeletion', () => ({ deleteAccountWithUndo: vi.fn() }))
vi.mock('~/utils', () => ({
  SYNC_COMPLETE_EVENT: 'tauthy:sync-complete',
  generateTOTPs: mocks.generateTOTPs,
  getTOTPRefreshDelay: (expiresAtMs: number) => Math.max(expiresAtMs - Date.now(), 1),
}))
vi.mock('~/components/EntryList', () => ({
  default: ({
    className,
    entries,
    header,
  }: {
    className?: string
    entries: Array<{ token?: string }>
    header?: import('react').ReactNode
  }) => (
    <div className={className} data-testid="account-list">
      {header}
      {entries[0]?.token}
    </div>
  ),
}))
vi.mock('~/components/ProgressBar', () => ({
  default: ({ durationMs, periodMs }: { durationMs: number; periodMs: number }) => (
    <div data-testid="progress" data-duration={durationMs} data-period={periodMs} />
  ),
}))
vi.mock('react-i18next', () => ({
  Trans: ({ components }: { components: Record<string, ReactElement> }) => (
    <>
      {Object.entries(components).map(([key, element]) => (
        <span key={key}>{element}</span>
      ))}
    </>
  ),
  useTranslation: () => ({ t: mocks.translate }),
}))

import Codes from '~/components/Codes'
import { VAULT_DATA_EVENT } from '~/utils/backupStatus'

const flushPromises = () =>
  act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve()
  })

describe('code expiration timing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(20_000)
    mocks.getVault.mockReset()
    mocks.generateTOTPs.mockReset()
    mocks.getVault.mockResolvedValue([
      { uuid: 'account', name: 'Account', issuer: 'Issuer', secret: 'secret' },
    ])
    mocks.generateTOTPs
      .mockResolvedValueOnce({ codes: ['111111'], expiresAtMs: 30_000, periodMs: 30_000 })
      .mockResolvedValueOnce({ codes: ['222222'], expiresAtMs: 60_000, periodMs: 30_000 })
  })

  afterEach(() => vi.useRealTimers())

  it('uses the period of the next account to expire in a mixed vault', async () => {
    mocks.getVault.mockResolvedValue([
      {
        uuid: 'one',
        name: 'Custom',
        secret: 'secret',
        totp: { algorithm: 'SHA512', digits: 8, period: 25 },
      },
      { uuid: 'two', name: 'Default', secret: 'secret' },
    ])
    mocks.generateTOTPs
      .mockReset()
      .mockResolvedValueOnce({
        codes: ['12345678', '222222'],
        expiresAtMs: 25_000,
        periodMs: 25_000,
      })
      .mockResolvedValueOnce({
        codes: ['87654321', '222222'],
        expiresAtMs: 30_000,
        periodMs: 30_000,
      })
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()
    expect(screen.getByTestId('progress')).toHaveAttribute('data-period', '25000')
    expect(screen.getByTestId('progress')).toHaveAttribute('data-duration', '5000')
    await act(() => vi.advanceTimersByTimeAsync(4_999))
    expect(screen.getByTestId('account-list')).toHaveTextContent('12345678')
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(screen.getByTestId('account-list')).toHaveTextContent('87654321')
    expect(screen.getByTestId('progress')).toHaveAttribute('data-period', '30000')
  })

  it('refreshes after a local Undo even without sync enabled', async () => {
    mocks.getVault.mockResolvedValue([])
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()
    expect(screen.queryByTestId('account-list')).not.toBeInTheDocument()
    mocks.getVault.mockResolvedValue([{ uuid: 'restored', name: 'FaceIt', secret: 'secret' }])
    act(() => window.dispatchEvent(new Event(VAULT_DATA_EVENT)))
    await flushPromises()
    expect(screen.getByTestId('account-list')).toHaveTextContent('111111')
  })

  it('keeps a deleted account off the list when an older code request finishes late', async () => {
    let finishCodes!: (result: { codes: string[]; expiresAtMs: number }) => void
    mocks.generateTOTPs.mockReset().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCodes = resolve
        }),
    )
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()
    expect(mocks.generateTOTPs).toHaveBeenCalledOnce()
    mocks.getVault.mockResolvedValue([])
    act(() => window.dispatchEvent(new Event(VAULT_DATA_EVENT)))
    await flushPromises()
    await act(async () => finishCodes({ codes: ['111111'], expiresAtMs: 30_000 }))
    expect(screen.queryByTestId('account-list')).not.toBeInTheDocument()
  })

  it('starts with the actual remaining lifetime and refreshes at expiry', async () => {
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()

    expect(screen.getByTestId('account-list')).toHaveTextContent('111111')
    expect(screen.getByTestId('account-list')).toContainElement(screen.getByText('backup.reminder'))
    expect(screen.getByTestId('progress')).toHaveAttribute('data-duration', '10000')

    await act(() => vi.advanceTimersByTimeAsync(9_999))
    expect(mocks.generateTOTPs).toHaveBeenCalledOnce()

    await act(() => vi.advanceTimersByTimeAsync(1))
    await flushPromises()

    expect(mocks.generateTOTPs).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('account-list')).toHaveTextContent('222222')
    expect(screen.getByTestId('progress')).toHaveAttribute('data-duration', '30000')
  })

  it('keeps the scrolled list mounted while a background sync refreshes it', async () => {
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()

    const list = screen.getByTestId('account-list')
    list.scrollTop = 120
    let finishRead: (
      entries: Array<{ uuid: string; name: string; issuer: string; secret: string }>,
    ) => void = () => {}
    mocks.getVault.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
        }),
    )

    act(() => window.dispatchEvent(new Event('tauthy:sync-complete')))

    expect(screen.getByTestId('account-list')).toBe(list)
    expect(list.scrollTop).toBe(120)

    await act(async () => {
      finishRead([{ uuid: 'account', name: 'Account', issuer: 'Issuer', secret: 'secret' }])
    })
    await flushPromises()

    expect(screen.getByTestId('account-list')).toBe(list)
    expect(list.scrollTop).toBe(120)
    expect(list).toHaveTextContent('222222')
  })

  it('offers sync from the empty home screen', async () => {
    mocks.getVault.mockResolvedValue([])
    render(
      <MemoryRouter>
        <Codes />
      </MemoryRouter>,
    )
    await flushPromises()

    expect(document.querySelector('a[href="/create"]')).toBeInTheDocument()
    expect(document.querySelector('a[href="/import"]')).toBeInTheDocument()
    expect(document.querySelector('a[href="/sync"]')).toBeInTheDocument()
  })
})
