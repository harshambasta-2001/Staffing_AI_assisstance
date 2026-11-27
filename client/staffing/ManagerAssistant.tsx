import { useState } from 'react'
import type { AssistantResponse, Role, Snapshot, Worker } from '../../shared/api-types'

type Conversation =
  | { kind: 'message'; text: string; error?: boolean }
  | { kind: 'choose'; workers: Worker[] }
  | { kind: 'confirm'; worker: Worker; key: string; error?: string }

export function ManagerAssistant({
  snapshot,
  role,
  invite,
  askAssistant,
}: {
  snapshot: Snapshot
  role: Role
  invite: (id: string, role: Role, requestKey?: string) => Promise<void>
  askAssistant: (message: string, role: Role) => Promise<AssistantResponse>
}) {
  const [question, setQuestion] = useState('')
  const [conversation, setConversation] = useState<Conversation>({
    kind: 'message',
    text: 'Ask about this shift, or say “Invite Alex”.',
  })
  const [sending, setSending] = useState(false)
  const [thinking, setThinking] = useState(false)

  function beginInvite(worker: Worker) {
    if (role !== 'manager') {
      setConversation({
        kind: 'message',
        error: true,
        text: 'Viewer access is read-only. Only a Manager can send invitations.',
      })
      return
    }
    const assignment = snapshot.assignments.find(item => item.workerId === worker.id)
    if (assignment) {
      setConversation({ kind: 'message', error: true, text: worker.name + ' already has a place on this shift.' })
      return
    }
    setConversation({ kind: 'confirm', worker, key: `assistant/${worker.id}/${crypto.randomUUID()}` })
  }

  async function ask(event: React.FormEvent) {
    event.preventDefault()
    const request = question.trim()
    if (!request) return
    setQuestion('')
    setThinking(true)
    try {
      const answer = await askAssistant(request, role)
      if (answer.kind === 'message') {
        setConversation({ kind: 'message', text: answer.text })
      } else {
        const workers = answer.workerIds
          .map(id => snapshot.workers.find(worker => worker.id === id))
          .filter((worker): worker is Worker => Boolean(worker))
        if (workers.length > 1) setConversation({ kind: 'choose', workers })
        else if (workers[0]) beginInvite(workers[0])
        else setConversation({ kind: 'message', error: true, text: 'I could not verify which worker to invite.' })
      }
    } catch (error) {
      setConversation({
        kind: 'message',
        error: true,
        text: error instanceof Error ? error.message : 'The assistant could not answer right now.',
      })
    } finally {
      setThinking(false)
    }
  }

  async function confirm() {
    if (conversation.kind !== 'confirm') return
    setSending(true)
    try {
      await invite(conversation.worker.id, role, conversation.key)
      setConversation({
        kind: 'message',
        text: `Invitation sent to ${conversation.worker.name} for ${snapshot.shift.title}.`,
      })
    } catch (error) {
      const message =
        error instanceof TypeError
          ? 'I could not verify whether the invitation was sent. Retry uses the same request, so it will not create a duplicate.'
          : error instanceof Error
            ? error.message
            : 'I could not verify whether the invitation was sent.'
      // Keep the confirmation available for a safe retry with its original idempotency key.
      setConversation({ kind: 'confirm', worker: conversation.worker, key: conversation.key, error: message })
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="assistant-panel" aria-labelledby="assistant-title">
      <div>
        <p className="assistant-kicker">Tideway assistant</p>
        <h2 id="assistant-title">What do you need for this shift?</h2>
      </div>
      <form className="assistant-form" onSubmit={ask}>
        <label className="sr-only" htmlFor="assistant-question">
          Ask the staffing assistant
        </label>
        <input
          id="assistant-question"
          value={question}
          onChange={event => setQuestion(event.target.value)}
          placeholder="Who’s checked in? Invite Alex"
        />
        <button type="submit" disabled={thinking}>
          {thinking ? 'Thinking…' : 'Ask'}
        </button>
      </form>
      <div className="assistant-answer" aria-live="polite">
        <p className="assistant-answer-label">
          <span aria-hidden="true">✦</span> AI response
        </p>
        {conversation.kind === 'message' && (
          <p className={conversation.error ? 'assistant-error' : undefined}>{conversation.text}</p>
        )}
        {conversation.kind === 'choose' && (
          <div>
            <p>I found more than one worker. Which person do you mean for {snapshot.shift.title}?</p>
            <div className="assistant-options">
              {conversation.workers.map(worker => (
                <button type="button" key={worker.id} onClick={() => beginInvite(worker)}>
                  {worker.name} · {snapshot.shift.title}
                </button>
              ))}
            </div>
          </div>
        )}
        {conversation.kind === 'confirm' && (
          <div>
            <p>
              Invite <strong>{conversation.worker.name}</strong> to <strong>{snapshot.shift.title}</strong>?
            </p>
            <p className="assistant-detail">
              {snapshot.shift.location} · This will record an invitation in the roster and Activity.
            </p>
            {conversation.error && <p className="assistant-error assistant-retry-error">{conversation.error}</p>}
            <div className="assistant-options">
              <button type="button" className="assistant-confirm" disabled={sending} onClick={() => void confirm()}>
                {sending ? 'Sending…' : 'Confirm invitation'}
              </button>
              <button
                type="button"
                onClick={() => setConversation({ kind: 'message', text: 'Invitation cancelled. Nothing was changed.' })}
                disabled={sending}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
