import { createApp } from './http/app.ts'

const port = Number(process.env.PORT ?? 3000)
const host = process.env.HOST ?? '127.0.0.1'
const app = createApp({
  databasePath: process.env.DATABASE_PATH ?? 'data/staffing.sqlite',
  previewPassword: process.env.PREVIEW_PASSWORD,
  assistant: {
    apiKey: process.env.LLM_API_KEY,
    model: process.env.LLM_MODEL,
    apiUrl: process.env.LLM_API_URL,
  },
})
app.server.listen(port, host, () => {
  console.log(`Staffing dashboard listening on http://${host}:${port}`)
})
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close()
  })
