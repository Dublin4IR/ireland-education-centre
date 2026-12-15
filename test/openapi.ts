import { Ajv2020 } from 'ajv/dist/2020.js'
import spec from '../openapi.json'

// Compares answers with openapi.json, so the file cannot fall behind the code (D-186). `api` and `Browser.send` pass
// every answer through here, so each test that calls a documented endpoint also checks its description.
type Schema = { required?: string[]; properties?: Record<string, { examples?: unknown[] }> }
type Answer = { $ref?: string; content?: Record<string, unknown> }
export type Operation = { operationId: string; requestBody?: { content: { 'application/json': { schema: Schema } } }; responses: Record<string, Answer> }
export const operations = Object.entries(spec.paths as unknown as Record<string, Record<string, Operation>>).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ method, path, operation })),
)

const ajv = new Ajv2020({
  allErrors: true,
  allowUnionTypes: true,
  strictRequired: false, // `oneOf: [{ required }]` names fields of the schema around it
  formats: { uuid: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, date: /^\d{4}-\d\d-\d\d$/, 'date-time': (text: string) => !isNaN(Date.parse(text)), email: /^\S+@\S+$/ },
})
ajv.addVocabulary(Object.keys(spec)) // the file's own top-level words, so that strict mode still refuses misspelt ones in schemas
ajv.addSchema(spec, 'spec')
const pointer = (...keys: string[]) => keys.map((k) => `/${encodeURIComponent(k.replaceAll('~', '~0').replaceAll('/', '~1'))}`).join('')
export const schemaErrors = (at: string[], value: unknown): string | null => {
  const validate = ajv.getSchema(`spec#${pointer(...at)}`)
  if (!validate) throw new Error(`openapi.json has nothing at ${at.join(' > ')}`)
  if (validate(value)) return null
  return validate.errors!.map((e) => `body${e.instancePath} ${e.message} ${e.params.additionalProperty ?? ''}`.trim()).join(', ')
}

const JSON_SCHEMA = ['content', 'application/json', 'schema']
const pattern = (path: string) => new RegExp(`^${path.replace(/\{\w+\}/g, '[^/]+')}$`)

export const checkAnswer = (method: string, url: string, status: number, body: unknown, type = 'application/json') => {
  const path = url.split('?')[0]
  const found = operations.filter((o) => o.method === method.toLowerCase() && pattern(o.path).test(path))
  const match = found.find((o) => o.path === path) ?? found[0]
  if (!match) return
  const label = `${method} ${match.path} answered ${status}`
  const answer = match.operation.responses[status]
  if (!answer) throw new Error(`${label}, which openapi.json does not list: ${JSON.stringify(body)}`)
  if (type !== 'application/json') {
    if (!answer.content?.[type]) throw new Error(`${label} with ${type}, which openapi.json does not list`)
    return
  }
  const at = answer.$ref ? answer.$ref.split('/').slice(1) : ['paths', match.path, method.toLowerCase(), 'responses', String(status)]
  const wrong = schemaErrors([...at, ...JSON_SCHEMA], body)
  if (wrong) throw new Error(`${label}, not as openapi.json says: ${wrong}`)
}
