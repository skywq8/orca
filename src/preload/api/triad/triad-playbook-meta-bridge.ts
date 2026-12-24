import { ipcRenderer } from 'electron'
import {
  TRIAD_PLAYBOOK_META_IPC_CHANNELS,
  type TriadPlaybookMetaPreloadApi
} from '../../../shared/triad-studio/triad-playbook-channels'

export const triadPlaybookMetaApi: TriadPlaybookMetaPreloadApi = {
  listPlaybookMeta: () => ipcRenderer.invoke(TRIAD_PLAYBOOK_META_IPC_CHANNELS.listPlaybookMeta),
  savePlaybookMeta: (input) =>
    ipcRenderer.invoke(TRIAD_PLAYBOOK_META_IPC_CHANNELS.savePlaybookMeta, input),
  deletePlaybookMeta: (input) =>
    ipcRenderer.invoke(TRIAD_PLAYBOOK_META_IPC_CHANNELS.deletePlaybookMeta, input)
}
