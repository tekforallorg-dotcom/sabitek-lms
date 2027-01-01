// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const { info } = vi.hoisted(() => ({ info: vi.fn() }))
vi.mock('@/components/ui/toast', () => ({ toast: { info } }))

import CertificatesTable from '@/components/admin/CertificatesTable'

it('a program award is called one, and has no grade to print', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const award = {
    id: 'c', certificate_number: 'CERT-2027-P1', user_id: 'u', user_name: 'Ada', user_email: 'ada@example.com', kind: 'program', course_id: null,
    course_title: 'Digital skills', issued_at: '2027-01-01', revoked_at: null, revoke_reason: null, completion_date: '2027-01-01', grade_percentage: null, certificate_url: null,
  }
  const course = { ...award, id: 'd', kind: 'course', course_id: 'x', course_title: 'Maths', grade_percentage: 65 }
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const shown = async (one: typeof award | typeof course) => {
    info.mockClear()
    await act(async () => root.render(createElement(CertificatesTable, { key: one.id, certificates: [one], onAction: async () => {} })))
    await act(async () => box.querySelector<HTMLButtonElement>('td button')!.click())
    await act(async () => [...box.querySelectorAll('button')].find((button) => button.textContent!.includes('View Certificate'))!.click())
    return info.mock.calls[0][0] as string
  }
  const said = await shown(award)
  expect(said).toContain('Program: Digital skills\nIssued')
  expect(said + box.textContent).not.toMatch(/null|Unknown/)
  expect(await shown(course)).toContain('Course: Maths\nGrade: 65%\nIssued')
  await act(async () => root.unmount())
})
