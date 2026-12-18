/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  orca.panels.handle('triad.summary', async () => {
    const tier = String((await orca.settings.get('defaultTier')) ?? 'T1')
    return {
      tier,
      checkedAt: new Date().toISOString()
    }
  })
}
