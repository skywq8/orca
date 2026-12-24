import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { TRIAD_PLAYBOOK_META_IPC_CHANNELS } from '../../shared/triad-studio/triad-playbook-channels'
import { assertTriadTrustedSender } from '../../shared/triad-studio/triad-ipc-guard'
import type { TriadPlaybookMetaStore } from './triad-playbook-meta-store'

type TriadPlaybookMetaIpcEvent = Parameters<IpcHandleListener>[0]

export type TriadPlaybookMetaIpcOptions = {
  store: TriadPlaybookMetaStore
  isTrustedSender: (sender: TriadPlaybookMetaIpcEvent['sender']) => boolean
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export function registerTriadPlaybookMetaIpcHandlers(
  ipc: IpcHandleRegistrar,
  options: TriadPlaybookMetaIpcOptions
): void {
  ipc.handle(TRIAD_PLAYBOOK_META_IPC_CHANNELS.listPlaybookMeta, async (event) => {
    const channel = TRIAD_PLAYBOOK_META_IPC_CHANNELS.listPlaybookMeta
    assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
    try {
      return await options.store.loadMeta()
    } catch (error) {
      return { ok: false, meta: {}, warnings: [errorMessage(error)] }
    }
  })

  const registerGuard = (
    channel: string,
    handler: (payload: unknown) => Promise<unknown>
  ): void => {
    ipc.handle(channel, async (event, payload) => {
      assertTriadTrustedSender(options.isTrustedSender(event.sender), channel)
      try {
        return await handler(payload)
      } catch (error) {
        return { ok: false, code: 'triad_ipc_error', message: errorMessage(error) }
      }
    })
  }

  registerGuard(TRIAD_PLAYBOOK_META_IPC_CHANNELS.savePlaybookMeta, async (raw) => {
    if (!isRecord(raw) || typeof raw.templateId !== 'string') {
      return { ok: false, code: 'invalid_payload', message: 'Invalid savePlaybookMeta payload.' }
    }
    if (raw.meta !== undefined && !isRecord(raw.meta)) {
      return { ok: false, code: 'invalid_payload', message: 'Invalid savePlaybookMeta meta.' }
    }
    return options.store.saveMeta(raw.templateId, raw.meta)
  })

  registerGuard(TRIAD_PLAYBOOK_META_IPC_CHANNELS.deletePlaybookMeta, async (raw) => {
    if (!isRecord(raw) || typeof raw.templateId !== 'string') {
      return { ok: false, code: 'invalid_payload', message: 'Invalid deletePlaybookMeta payload.' }
    }
    return options.store.deleteMeta(raw.templateId)
  })
}

let defaultStore: TriadPlaybookMetaStore | null = null

export async function registerDefaultTriadPlaybookMetaIpcHandlers(
  ipc: IpcHandleRegistrar
): Promise<void> {
  const { app } = await import('electron')
  const path = await import('node:path')
  const { isFullTrustRendererSender } =
    await import('../ipc/renderer-requests/main-renderer-sender-trust')
  if (defaultStore === null) {
    const { createTriadPlaybookMetaStore } = await import('./triad-playbook-meta-store')
    defaultStore = createTriadPlaybookMetaStore(
      path.join(app.getPath('userData'), 'triad-playbook-meta.json')
    )
  }
  registerTriadPlaybookMetaIpcHandlers(ipc, {
    store: defaultStore,
    isTrustedSender: isFullTrustRendererSender
  })
}
