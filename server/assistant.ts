import type { AssistantResponse, Role, Snapshot } from '../shared/api-types.ts'

export interface AssistantConfig {
  apiKey?: string
  apiUrl?: string
  model?: string
}

type ModelReply = {
  kind?: unknown
  text?: unknown
  workerIds?: unknown
}

const defaultApiUrl = 'https://api.openai.com/v1/chat/completions'

function isStaffingQuestion(message: string) {
  return /\b(checked[ -]?in|who(?:'s| is)?\s+(?:in|checked)|open\s+(?:spot|place|slot)|spots?\s+(?:are\s+)?(?:still\s+)?open|how many\s+(?:spot|place|slot)|staffing|crew\s+(?:count|place|spot)|capacity)\b/i.test(
    message,
  )
}

function prompt(snapshot: Snapshot, role: Role, message: string) {
  return `You are a staffing assistant. Interpret the manager's request using ONLY this current shift data.
Current caller role: ${role}.
Current shift JSON: ${JSON.stringify(snapshot)}
User message: ${JSON.stringify(message)}

Return exactly one JSON object, no markdown:
{"kind":"staffing_status"} for a question about who is checked in, staffing, crew places, capacity, or open spots; or
{"kind":"message","text":"..."} for any other question or unsupported request; or
{"kind":"invite","workerIds":["worker-id"],"text":"optional short explanation"} when the user asks to invite a worker.
For an invitation, include every plausible worker ID if the name is ambiguous. Never invent IDs. Do not claim an invitation was sent: it still needs the user's confirmation. Answer staffing questions from the supplied snapshot. Viewers may ask questions but cannot invite.`
}

function staffingStatus(snapshot: Snapshot): AssistantResponse {
  const names = new Map(snapshot.workers.map(worker => [worker.id, worker.name]))
  const checkedIn = snapshot.assignments
    .filter(assignment => assignment.attendance === 'checked_in')
    .map(assignment => names.get(assignment.workerId))
    .filter((name): name is string => Boolean(name))
  const people = checkedIn.length ? checkedIn.join(', ') : 'No one'
  const noun = checkedIn.length === 1 ? 'is' : 'are'
  const spots = snapshot.counts.remaining
  return {
    kind: 'message',
    text: `${people} ${noun} checked in. ${spots} ${spots === 1 ? 'spot is' : 'spots are'} still open for ${snapshot.shift.title}.`,
  }
}

function parse(content: string, snapshot: Snapshot): AssistantResponse {
  let value: ModelReply
  try {
    value = JSON.parse(content) as ModelReply
  } catch {
    throw new Error('The AI returned an unreadable response.')
  }
  // Counts and names must always come from the server's fresh snapshot, never
  // from model-generated prose.
  if (value.kind === 'staffing_status') return staffingStatus(snapshot)
  if (value.kind === 'message' && typeof value.text === 'string' && value.text.trim()) {
    return { kind: 'message', text: value.text.trim() }
  }
  if (value.kind === 'invite' && Array.isArray(value.workerIds)) {
    const valid = value.workerIds.filter(
      (id): id is string => typeof id === 'string' && snapshot.workers.some(worker => worker.id === id),
    )
    if (valid.length) {
      return {
        kind: 'invite',
        workerIds: [...new Set(valid)],
        text: typeof value.text === 'string' ? value.text : undefined,
      }
    }
  }
  throw new Error('The AI returned an unsupported response.')
}

export async function askAssistant(config: AssistantConfig, snapshot: Snapshot, role: Role, message: string) {
  // Common live-staffing questions need no probabilistic interpretation. The
  // endpoint has already loaded the current snapshot, so answer these directly.
  if (isStaffingQuestion(message)) return staffingStatus(snapshot)
  if (!config.apiKey || !config.model) {
    throw new Error('The AI assistant is not configured. Set LLM_API_KEY and LLM_MODEL on the server.')
  }
  let response: Response
  try {
    response = await fetch(config.apiUrl ?? defaultApiUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: prompt(snapshot, role, message) }],
      }),
    })
  } catch {
    throw new Error('I could not reach the AI service. The roster was not changed.')
  }
  if (!response.ok) throw new Error('The AI service could not process that request. The roster was not changed.')
  const body = (await response.json()) as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = body.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('The AI service returned no answer.')
  return parse(content, snapshot)
}
