// `orca plugin check` renders the panel once per scenario, and `orca plugin shot` with
// a scenario name shoots one. Each scenario answers the panel's requests with a model built by the real
// worker logic from fixture answers (src/testing/scenarios.ts), so no scenario reads the
// AgentGuard that is really installed.
import { defineCheck } from 'orca/testing'
import { SCENARIOS } from './testing/scenarios.ts'

const scenario = (name: keyof typeof SCENARIOS) => ({
  requests: {
    'status.get': () => SCENARIOS[name](),
    'stop.press': () => SCENARIOS[name](),
    'record.check': () => SCENARIOS[name](),
    'record.export': () => SCENARIOS[name](),
    'record.cancel': () => SCENARIOS[name](),
    'agent.focus': { focused: true },
    copy: { copied: true }
  }
})

export default defineCheck({
  notInstalled: scenario('notInstalled'),
  healthy: scenario('healthy'),
  launchWaiting: scenario('launchWaiting'),
  pastLimit: scenario('pastLimit'),
  processGrowing: scenario('processGrowing'),
  stopArmed: scenario('stopArmed'),
  stopSent: scenario('stopSent'),
  statusNotAvailable: scenario('statusNotAvailable'),
  neverRun: scenario('neverRun'),
  olderAgentGuard: scenario('olderAgentGuard'),
  recordChecked: scenario('recordChecked'),
  recordChecking: scenario('recordChecking')
})
