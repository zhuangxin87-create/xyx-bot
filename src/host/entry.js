// The plugin's public name and the host services it needs, kept in a module
// with no other imports so the entry file can declare them cheaply.
//
// Services join this list one at a time as the stages that truly consume
// them land, each addition verified against the pinned DSH version's own
// type declarations. S2 adds 'tools': the roster tools register into the
// host's tools service and are permission-checked there. S3 adds the
// conversation stack turns.js drives — 'sessions' and 'llm' are the
// services it reads directly, 'systemPrompt' and 'sessionProjections'
// are the ones the agent loop it rides on requires, and 'agents' /
// 'agentLoop' are the driver itself.
export const name = 'xingyunxin-bot-team'
export const inject = ['tools', 'sessions', 'llm', 'systemPrompt', 'sessionProjections', 'agents', 'agentLoop']
