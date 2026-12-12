import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ createCode: vi.fn(), error: vi.fn(), t: (key: string) => key }))
vi.mock('~/utils', () => ({ createCode: mocks.createCode }))
vi.mock('react-hot-toast', () => ({ default: { error: mocks.error } }))
vi.mock('~/components/modals/Icons', () => ({ default: () => null }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mocks.t }) }))

import Create from '~/components/Create'

it('blocks repeated Add submissions while saving and allows retry after a failure', async () => {
  let rejectSave: (error: Error) => void = () => {}
  mocks.createCode.mockImplementationOnce(
    () => new Promise<void>((_resolve, reject) => (rejectSave = reject)),
  )
  mocks.createCode.mockResolvedValue(undefined)
  render(
    <MemoryRouter initialEntries={['/', '/create']} initialIndex={1}>
      <Routes>
        <Route path="/" element={<div>Codes screen</div>} />
        <Route path="/create" element={<Create />} />
      </Routes>
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByLabelText('create.name'), { target: { value: 'Account' } })
  fireEvent.change(screen.getByLabelText('create.secret'), {
    target: { value: 'JBSWY3DPEHPK3PXP' },
  })
  const add = screen.getByRole('button', { name: 'create.add' })
  const form = add.closest('form')!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(add).toBeDisabled()
  expect(mocks.createCode).toHaveBeenCalledOnce()

  await act(async () => rejectSave(new Error('save failed')))
  expect(add).toBeEnabled()
  expect(mocks.error).toHaveBeenCalledWith('edit.saveFailed')
  fireEvent.click(add)
  expect(await screen.findByText('Codes screen')).toBeVisible()
  expect(mocks.createCode).toHaveBeenCalledTimes(2)
})
