/**
 * Host half of the model quick controls bundle.
 *
 * The visible feature is the browser-side replacement of the composer model
 * selector (`conversation.input.model`). This half does the one job the browser
 * cannot: keep each configured model's reasoning levels honest.
 *
 * DSH's model catalog advertises whatever `reasoningEfforts` the provider
 * config declares — and the Settings page initialises every newly added model
 * with the same `low / medium / high` guess. A gateway that publishes its real
 * levels (`GET /v1/models` → `reasoning_supported_efforts`, as free2api does)
 * would therefore get a slider offering levels the model does not take. The
 * browser half calls `POST /dsh-model-quick-controls/sync` when the menu opens
 * (and once when the page loads); this half asks each configured provider for
 * its own metadata and, when the configured levels disagree, writes the
 * advertised levels back through the normal config editor so the catalog — and
 * with it the slider — follows the model instead of a guess.
 *
 * Nothing else is touched: a provider that cannot be reached, a model the
 * endpoint does not list, a model explicitly declared non-reasoning
 * (`reasoningEfforts: false`), or an empty level list all keep their config.
 */

/** The level keys a `reasoningEfforts` dict may use (DSH's THINKING_LEVELS). */
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const LEVEL_SET = new Set(THINKING_LEVELS)

/** The entry id of the pi-ai provider config row in the desktop profile. */
const PROVIDERS_ENTRY_ID = 'llm-pi-ai'

/** Route the browser half calls to ask for a sync. */
const SYNC_PATH = '/dsh-model-quick-controls/sync'

/** Retry cadence while the config editor is busy with a Loader transaction. */
const RETRY_DELAY_MS = 500
const MAX_ATTEMPTS = 20

let inFlight = null

function delay(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

function declaredLevels(model) {
  const value = model.reasoningEfforts
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.keys(value)
}

function sameLevels(declared, live) {
  if (declared === undefined) return false
  return declared.slice().sort().join(',') === live.slice().sort().join(',')
}

function effortsDict(live) {
  const next = {}
  for (const level of live) next[level] = level
  return next
}

/**
 * Read one provider's advertised models and their supported reasoning levels.
 * @param profile - the provider's configured profile (`baseURL`, `apiKeyEnv`).
 * @param credentialFor - resolves a credential reference name to its secret, or undefined.
 * @returns model id → supported level ids, or null when the endpoint gave no usable listing.
 */
async function fetchProviderLevels(profile, credentialFor) {
  const base = typeof profile.baseURL === 'string' ? profile.baseURL.replace(/\/+$/, '') : ''
  if (base === '') return null
  const headers = { accept: 'application/json' }
  if (typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv !== '') {
    try {
      const secret = await credentialFor(profile.apiKeyEnv)
      if (typeof secret === 'string' && secret !== '') headers.authorization = `Bearer ${secret}`
    } catch {
      // An unresolvable credential still lets a keyless local gateway answer.
    }
  }
  const response = await fetch(`${base}/models`, {
    headers,
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) return null
  const body = await response.json()
  const list = Array.isArray(body?.data) ? body.data : (Array.isArray(body?.models) ? body.models : null)
  if (list === null) return null
  const levels = new Map()
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') continue
    const advertised = entry.reasoning_supported_efforts
    if (!Array.isArray(advertised)) continue
    const usable = []
    for (const level of advertised) {
      if (typeof level === 'string' && LEVEL_SET.has(level) && level !== 'off' && !usable.includes(level)) usable.push(level)
    }
    if (usable.length > 0) levels.set(entry.id, usable)
  }
  return levels
}

/**
 * Work out the provider config that would match each provider's own metadata.
 * @param ctx - the plugin context.
 * @returns the editor, the config row, and the corrected providers, or null when nothing differs.
 */
async function planSync(ctx) {
  const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : ctx.configEditor
  if (editor === undefined || editor === null) return null
  const row = editor.configuration().find(item => item.entry?.options?.id === PROVIDERS_ENTRY_ID)
  if (row === undefined) return null
  const providers = row.override?.providers ?? row.inherited?.providers
  if (providers === null || typeof providers !== 'object') return null

  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : ctx.credentials
  const credentialFor = async (name) => {
    if (credentials === undefined || credentials === null) return undefined
    const resolved = await credentials.resolve(name)
    return resolved?.value ?? resolved?.secret ?? resolved?.text ?? undefined
  }

  const next = structuredClone(providers)
  let changed = false
  for (const profile of Object.values(next)) {
    if (profile === null || typeof profile !== 'object' || !Array.isArray(profile.models)) continue
    if (profile.models.length === 0) continue
    let advertised = null
    try {
      advertised = await fetchProviderLevels(profile, credentialFor)
    } catch {
      advertised = null
    }
    if (advertised === null) continue
    for (const model of profile.models) {
      if (model === null || typeof model !== 'object' || typeof model.id !== 'string') continue
      if (model.reasoningEfforts === false) continue
      const live = advertised.get(model.id)
      if (live === undefined) continue
      if (sameLevels(declaredLevels(model), live)) continue
      model.reasoningEfforts = effortsDict(live)
      changed = true
    }
  }
  if (!changed) return null
  return { editor, entry: row.entry, providers: next }
}

function isBusy(error) {
  const message = String((error && error.message) || error)
  return /HMR transactions cannot be nested|Configuration entry changed during reload|Configuration changed during the edit/i.test(message)
}

/**
 * Align the profile's declared reasoning levels with what each provider
 * advertises. Writes through `configEditor.edit`, so the change is persisted to
 * the profile patch and applied by the Loader like any Settings-page edit.
 * @param ctx - the plugin context.
 * @returns `{ changed }` describing what was written.
 */
async function runSync(ctx) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const plan = await planSync(ctx)
    if (plan === null) return { changed: false }
    try {
      await plan.editor.edit(plan.entry, current => ({ ...current, providers: plan.providers }))
      return { changed: true }
    } catch (error) {
      if (!isBusy(error)) throw error
      await delay(RETRY_DELAY_MS)
    }
  }
  return { changed: false }
}

/** Serialize concurrent sync requests (page load and menu open can overlap). */
function requestSync(ctx) {
  if (inFlight === null) {
    inFlight = runSync(ctx).finally(() => { inFlight = null })
  }
  return inFlight
}

function isTrustedRequest(ctx, req) {
  const address = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '')
  if (address === '127.0.0.1' || address === '::1') return true
  try {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection
    if (connection !== undefined && connection !== null && typeof connection.isTrusted === 'function') {
      return connection.isTrusted(req) === true
    }
  } catch {
    // An unavailable trust fence is treated as untrusted.
  }
  return false
}

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * Bundle host entry.
 * @param ctx - the plugin context.
 */
export const inject = ['webServer']

export function apply(ctx) {
  const webServer = (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined) ?? ctx.webServer
  if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') return
  const dispose = webServer.register({
    kind: 'exact',
    path: SYNC_PATH,
    handler: async (req, res) => {
      if (!isTrustedRequest(ctx, req)) {
        sendJson(res, 403, { ok: false, error: 'untrusted' })
        return
      }
      if (req.method !== 'POST' && req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'method' })
        return
      }
      try {
        const result = await requestSync(ctx)
        sendJson(res, 200, { ok: true, changed: result.changed })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
      }
    },
  })
  if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
    ctx.effect(() => dispose)
  }
}
