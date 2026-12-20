import { ipcRenderer } from 'electron'
import { TRIAD_PHASE2_IPC_CHANNELS } from '../../../shared/triad-studio/triad-phase2-channels'
import type { TriadPhase2PreloadApi } from '../../../shared/triad-studio/triad-phase2-channels'

export const triadPhase2Api: TriadPhase2PreloadApi = {
  listDagTemplates: () => ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.listDagTemplates),
  saveDagTemplate: (template) =>
    ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.saveDagTemplate, template),
  deleteDagTemplate: (templateId) =>
    ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.deleteDagTemplate, templateId),
  runDagStep: (input) => ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.runDagStep, input),
  listThreads: (projectId) => ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.listThreads, projectId),
  createThread: (input) => ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.createThread, input),
  readThreadMessages: (threadId) =>
    ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.readThreadMessages, threadId),
  sendThreadMention: (input) =>
    ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.sendThreadMention, input),
  deleteThread: (input) => ipcRenderer.invoke(TRIAD_PHASE2_IPC_CHANNELS.deleteThread, input)
}
