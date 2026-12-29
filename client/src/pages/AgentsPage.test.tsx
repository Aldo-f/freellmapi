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

it('renders the quickstart section with setup-all and setup-claude commands', async () => {
  await mount()
  // The quickstart section should contain the setup-all command first
  expect(container.textContent).toContain('npx freellmapi setup-all --url')
  // And the setup-claude command should still be present
  expect(container.textContent).toContain('npx freellmapi setup-claude --url')
  // The setup-all command should appear before setup-claude
  const setupAllIndex = container.textContent.indexOf('npx freellmapi setup-all --url')
  const setupClaudeIndex = container.textContent.indexOf('npx freellmapi setup-claude --url')
  expect(setupAllIndex).toBeLessThan(setupClaudeIndex)
})

it('renders the quickstart title and description', async () => {
  await mount()
  expect(container.textContent).toContain('Quick start')
  expect(container.textContent).toContain('Configures every supported agent at once')
})
