// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { apiFetch } from '@/lib/api'
import AgentsPage from './AgentsPage'

vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }))
const api = vi.mocked(apiFetch)

let root: Root
let container: HTMLDivElement

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(globalThis as unknown as Record<string, unknown>).__SERVER_PORT__ = '3000'
})

beforeEach(() => {
  api.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => await new Promise(r => setTimeout(r, 0)))
}

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => root.render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en"><AgentsPage /></I18nProvider>
    </QueryClientProvider>
  ))
  await settle()
}

it('renders the quickstart section with setup-all command only', async () => {
  await mount()
  const section = container.querySelector('section')
  expect(section).not.toBeNull()
  const text = section!.textContent ?? ''
  expect(text).toContain('npx freellmapi setup-all --url')
  expect(text).not.toContain('setup-claude')
  expect(text).not.toContain('Claude Code')
  expect(text).toContain('Fastest path: configure every supported agent at once.')
})

it('renders the quickstart title', async () => {
  await mount()
  const section = container.querySelector('section')
  expect(section).not.toBeNull()
  expect(section!.textContent).toContain('Quick start')
})
