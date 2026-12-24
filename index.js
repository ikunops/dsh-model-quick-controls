/**
 * Host half of the model quick controls bundle.
 *
 * The visible feature is the browser-side replacement of the composer model
 * selector (`conversation.input.model`). This half does the job the browser
 * cannot: keep each configured model's metadata honest.
 *
 * Three things in a freshly added model come from a guess rather than from the
 * provider — the display name (DSH copies the route id), the input modalities
 * (text only until someone ticks 图片) and the reasoning levels (`low / medium /
 * high` for every model). A gateway that publishes its real metadata
 * (`GET /v1/models` → `name`, `supports_images`, `reasoning_supported_efforts`,
 * as free2api does) can therefore be matched exactly:
 *
 *   - `supports_images: true`  → `input` gains `image`;
 *   - `name`                   → the model's display name, when the configured
 *                                Name is still the upstream route id;
 *   - `reasoning_supported_efforts` → the model's `reasoningEfforts` dict.
 *
 * The browser half owns the switches that allow each rewrite
 * (`settings.models.provider-card`, one set per provider) and posts them here
 * on `POST /dsh-model-quick-controls/sync`. Rewrites go through the normal
 * config editor, so the catalog, the Settings page and every other consumer see
 * one configuration.
 *
 * Nothing else is touched: a provider that cannot be reached, a model the
 * endpoint does not list, a model explicitly declared non-reasoning
 * (`reasoningEfforts: false`), a model whose Name was already customized, and a
 * provider whose switches are off all keep their config untouched.
 */

/** The level keys a `reasoningEfforts` dict may use (DSH's THINKING_LEVELS). */
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const LEVEL_SET = new Set(THINKING_LEVELS)

/** The entry id of the pi-ai provider config row in the desktop profile. */
const PROVIDERS_ENTRY_ID = 'llm-pi-ai'

/** Route the browser half calls to ask for a sync. */
const SYNC_PATH = '/dsh-model-quick-controls/sync'

/** What a model added while no switch is stored should get. */
const DEFAULT_FLAGS = { images: true, effort: true, name: true }

/** Retry cadence while the config editor is busy with a Loader transaction. */
const RETRY_DELAY_MS = 500
const MAX_ATTEMPTS = 20
const MAX_BODY_BYTES = 64 * 1024

let inFlight = null
let queuedRequest = null

function delay(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms) })
}

/** The levels the Settings page guesses for a model it has just created. */
const GUESSED_LEVELS = 'high,low,medium'

/** Whether a levels dictionary is still the page's low/medium/high guess. */
function guessShaped(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.keys(value).sort().join(',') === GUESSED_LEVELS
}

/** Whether two level dictionaries carry the same wire spellings. */
function sameDict(a, b) {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => b[key] === a[key])
}

/**
 * Whether a model name is still a non-answer: missing, equal to the route id,
 * or the route id itself (`global:deepseek-v4.1-flash-free`).
 */
function routeShapedName(name, id) {
  if (typeof name !== 'string' || name === '') return true
  if (name === id) return true
  return /^[a-z0-9_.-]+:[a-z0-9_.:-]+$/i.test(name)
}

function effortsDict(live) {
  const next = {}
  for (const level of live) next[level] = level
  return next
}

/** Coerce one switch group; a missing or malformed value means "not told". */
function readFlags(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const flags = {}
  for (const key of ['images', 'effort', 'name']) {
    if (typeof value[key] === 'boolean') flags[key] = value[key]
  }
  return Object.keys(flags).length === 0 ? undefined : flags
}

/**
 * Merge one sync request into another: a later request wins per switch and per
 * provider, and anything the later request omits keeps the earlier value.
 * @param base - the request already queued, or null.
 * @param next - the newly arrived request.
 * @returns the merged request.
 */
function mergeRequest(base, next) {
  if (base === null) return next
  const merged = { ...base, ...next }
  if (base.providers !== undefined && next.providers !== undefined) {
    const providers = { ...base.providers }
    for (const [id, flags] of Object.entries(next.providers)) {
      providers[id] = { ...(providers[id] ?? {}), ...flags }
    }
    merged.providers = providers
  }
  return merged
}

/**
 * Resolve the switches that apply to one provider.
 * @param request - the merged sync request.
 * @param id - the provider id (`profile` key in the llm-pi-ai config).
 * @returns the three booleans in force.
 */
function flagsFor(request, id) {
  const own = request?.providers?.[id]
  return { ...DEFAULT_FLAGS, ...(request?.all ?? {}), ...(own ?? {}) }
}

/** First non-empty string among the given fields. */
function firstString(entry, keys) {
  for (const key of keys) {
    const value = entry[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

/** Advertised positive capability: `true` enables, everything else stays silent. */
function advertisedTrue(entry, keys) {
  for (const key of keys) {
    if (entry[key] === true) return true
  }
  return false
}

/** Advertised reasoning levels, ordered like DSH's THINKING_LEVELS. */
function advertisedLevels(entry) {
  const raw = entry.reasoning_supported_efforts ?? entry.reasoningSupportedEfforts
  if (!Array.isArray(raw)) return undefined
  const usable = []
  for (const level of THINKING_LEVELS) {
    if (level === 'off') continue
    if (raw.includes(level)) usable.push(level)
  }
  return usable.length === 0 ? undefined : usable
}

/**
 * Read one provider's advertised models and their metadata.
 * @param profile - the provider's configured profile (`baseURL`, `apiKeyEnv`).
 * @param credentialFor - resolves a credential reference name to its secret, or undefined.
 * @returns model id → `{ name?, images?, efforts? }`, or null when the endpoint gave no usable listing.
 */
async function fetchProviderListing(profile, credentialFor) {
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
  const listing = new Map()
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || typeof entry.id !== 'string') continue
    const name = firstString(entry, ['name', 'display_name', 'displayName'])
    const images = advertisedTrue(entry, ['supports_images', 'supportsImages', 'supports_image_input'])
    const efforts = advertisedLevels(entry)
    if (name === undefined && images !== true && efforts === undefined) continue
    listing.set(entry.id, {
      ...(name === undefined ? {} : { name }),
      ...(images === true ? { images: true } : {}),
      ...(efforts === undefined ? {} : { efforts }),
    })
  }
  return listing
}

/**
 * Work out the provider config that would match each provider's own metadata
 * and the switches in force.
 * @param ctx - the plugin context.
 * @param request - the merged sync request (switch state from the browser half).
 * @returns the editor, the config row, the corrected providers and a change log, or null when nothing differs.
 */
async function planSync(ctx, request) {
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

  /* Only read the listings here: the write happens in one edit pass against the
   * configuration as it is *then*, so an edit the user makes while a provider is
   * being fetched is never overwritten. */
  const live = new Map()
  for (const [id, profile] of Object.entries(providers)) {
    if (profile === null || typeof profile !== 'object' || !Array.isArray(profile.models)) continue
    if (profile.models.length === 0) continue
    const flags = flagsFor(request, id)
    if (flags.images !== true && flags.effort !== true && flags.name !== true) continue
    try {
      live.set(id, await fetchProviderListing(profile, credentialFor))
    } catch {
      // A provider that cannot list what it serves keeps its configuration.
    }
  }
  if (live.size === 0) return null

  /* Nothing to write means no edit call: a needless edit still counts as a
   * configuration change to the Loader and costs a reload. */
  const preview = structuredClone(providers)
  let expected = 0
  for (const [id, listing] of live) {
    const profile = preview[id]
    if (profile === null || typeof profile !== 'object' || !Array.isArray(profile.models)) continue
    expected += patchProvider(profile, listing, flagsFor(request, id)).length
  }
  if (expected === 0) return null

  return { editor, entry: row.entry, live }
}

/**
 * Fill in one provider's models from its own listing.
 * @returns the changes made, as `[{ model, changes }]`.
 */
function patchProvider(profile, listing, flags) {
  const applied = []
  for (const model of profile.models) {
    if (model === null || typeof model !== 'object' || typeof model.id !== 'string') continue
    const known = listing.get(model.id)
    if (known === undefined) continue
    const changes = []

    if (flags.name === true && known.name !== undefined && model.name !== known.name
      && routeShapedName(model.name, model.id)) {
      model.name = known.name
      changes.push(`name:${known.name}`)
    }

    if (flags.images === true && known.images === true) {
      const input = Array.isArray(model.input) ? model.input.slice() : ['text']
      if (!input.includes('image')) {
        input.push('image')
        model.input = input
        changes.push('input:image')
      }
    }

    /* Leave an effort choice the user made alone; only the page's guess and an
     * empty value are filled in (false stays off — that is a choice too). */
    if (flags.effort === true && known.efforts !== undefined && model.reasoningEfforts !== false) {
      const value = model.reasoningEfforts
      const untouched = value === undefined || value === null || guessShaped(value)
      if (untouched) {
        const current = value === null || typeof value !== 'object' ? {} : value
        const desired = effortsDict(known.efforts)
        if (!sameDict(current, desired)) {
          model.reasoningEfforts = desired
          changes.push(`effort:${known.efforts.join('/')}`)
        }
      }
    }

    if (changes.length > 0) applied.push({ model: model.id, changes })
  }
  return applied
}

function isBusy(error) {
  const message = String((error && error.message) || error)
  return /HMR transactions cannot be nested|Configuration entry changed during reload|Configuration changed during the edit/i.test(message)
}

/**
 * Align the profile's declared model metadata with what each provider
 * advertises. Writes through `configEditor.edit`, so the change is persisted to
 * the profile patch and applied by the Loader like any Settings-page edit.
 * @param ctx - the plugin context.
 * @param request - the merged sync request.
 * @returns `{ changed, applied }` describing what was written.
 */
async function runSync(ctx, request) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const plan = await planSync(ctx, request)
    if (plan === null) return { changed: false, applied: [] }
    try {
      const applied = []
      await plan.editor.edit(plan.entry, (current) => {
        const providers = structuredClone(current?.providers ?? {})
        applied.length = 0
        for (const [id, listing] of plan.live) {
          const profile = providers[id]
          if (profile === null || typeof profile !== 'object' || !Array.isArray(profile.models)) continue
          for (const entry of patchProvider(profile, listing, flagsFor(request, id))) {
            applied.push({ provider: id, ...entry })
          }
        }
        if (applied.length === 0) return current
        return { ...current, providers }
      })
      return { changed: applied.length > 0, applied }
    } catch (error) {
      if (!isBusy(error)) throw error
      await delay(RETRY_DELAY_MS)
    }
  }
  return { changed: false, applied: [] }
}

/**
 * Serialize concurrent sync requests (page load, menu open and the Settings
 * page can overlap) while keeping the newest switch state.
 * @param ctx - the plugin context.
 * @param request - the sync request that arrived.
 * @returns the merged outcome of every pass this call made.
 */
function requestSync(ctx, request) {
  queuedRequest = mergeRequest(queuedRequest, request)
  if (inFlight === null) {
    inFlight = (async () => {
      let result = { changed: false, applied: [] }
      while (queuedRequest !== null) {
        const current = queuedRequest
        queuedRequest = null
        const pass = await runSync(ctx, current)
        if (pass.changed) result = { changed: true, applied: [...result.applied, ...pass.applied] }
      }
      return result
    })().finally(() => { inFlight = null })
  }
  return inFlight
}

/** Read and parse a JSON request body; an empty or broken body is `{}`. */
function readBody(req) {
  return new Promise((resolve) => {
    let data = ''
    let done = false
    const finish = (value) => { if (!done) { done = true; resolve(value) } }
    req.on('data', (chunk) => {
      data += chunk
      if (data.length > MAX_BODY_BYTES) {
        finish({})
        req.destroy()
      }
    })
    req.on('end', () => {
      if (data === '') { finish({}); return }
      try {
        const value = JSON.parse(data)
        finish(value !== null && typeof value === 'object' ? value : {})
      } catch {
        finish({})
      }
    })
    req.on('error', () => { finish({}) })
  })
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
        const body = req.method === 'POST' ? await readBody(req) : {}
        const request = {
          ...(readFlags(body.all) === undefined ? {} : { all: readFlags(body.all) }),
          ...(() => {
            const providers = {}
            if (body.providers !== null && typeof body.providers === 'object') {
              for (const [id, flags] of Object.entries(body.providers)) {
                const clean = readFlags(flags)
                if (clean !== undefined) providers[id] = clean
              }
            }
            return Object.keys(providers).length === 0 ? {} : { providers }
          })(),
        }
        const result = await requestSync(ctx, request)
        sendJson(res, 200, { ok: true, changed: result.changed, applied: result.applied })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: String((error && error.message) || error) })
      }
    },
  })
  if (typeof dispose === 'function' && typeof ctx.effect === 'function') {
    ctx.effect(() => dispose)
  }
}
