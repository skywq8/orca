export const TRIAD_IPC_CHANNELS = {
  getCapabilities: 'triad:getCapabilities',
  getSnapshot: 'triad:getSnapshot',
  saveConfig: 'triad:saveConfig',
  startPipeline: 'triad:startPipeline',
  approveGate: 'triad:approveGate',
  startArena: 'triad:startArena',
  selectArenaWinner: 'triad:selectArenaWinner',
  cleanupArenaWorktrees: 'triad:cleanupArenaWorktrees',
  cancelRun: 'triad:cancelRun',
  openInOrca: 'triad:openInOrca'
} as const

export type TriadIpcHandleChannel = (typeof TRIAD_IPC_CHANNELS)[keyof typeof TRIAD_IPC_CHANNELS]

export const TRIAD_IPC_HANDLE_CHANNELS: readonly TriadIpcHandleChannel[] =
  Object.values(TRIAD_IPC_CHANNELS)

export const TRIAD_EVENT_CHANNEL = 'triad:event' as const

export const TRIAD_TOGGLE_ACTION_ID = 'triad.toggleMode' as const
export const TRIAD_DEFAULT_KEYBINDING = 'Mod+Alt+M' as const

export const TRIAD_CONFIG_SCHEMA_VERSION = 1 as const
export const TRIAD_ARENA_MIN_CONCURRENCY = 2 as const
export const TRIAD_ARENA_MAX_CONCURRENCY = 3 as const

export const TRIAD_DEFAULT_AGENT_PRIORITY = ['antigravity', 'claude', 'codex', 'dsh'] as const

export const TRIAD_BUILTIN_ADVISOR_REDTEAM_PROMPT = [
  '你是独立对抗红队评审顾问，只找问题、不直接修改代码、不替用户拍板。',
  '每次评审最多输出 5 条高信号问题，每条必须标注 [P0] / [P1] / [P2] 与具体证据位置。',
  '重点审查：安全与权限边界、状态机不变量、跨平台与远程降级、错误假设、重复造轮子与未覆盖的失败路径。'
].join('\n')
