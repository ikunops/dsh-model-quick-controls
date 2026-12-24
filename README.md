# Model quick controls

This plugin replaces the composer model selector with one whose root menu has the
two controls that normally live one click deeper:

- **Reasoning effort** is a slider directly in the menu root (one stop per
  adapter-advertised level, for example Off / Low / High / Max on DeepSeek
  routes). Drag and release, or move with the keyboard, to select.
- **Agent teamwork** is a switch directly in the menu root. It is shown only on
  root sessions while the session's `agentTeam` projection exists. Turning it
  off asks for confirmation when this session has already made a model request,
  matching the built-in pane's rule.
- **Model settings** is one row below the teamwork switch and opens
  Settings → Models directly, skipping the account menu and the section list.

Model switching is still the first row of the menu: it drills into the
searchable model list shown when the catalog has more than four models. The
built-in `推理等级 >` row, the `智能体团队协作 >` row, and their subpanes no
longer appear, because this bundle takes the model seat's place.

Picking a model is a step back to the root menu, not the end of it: after the
selection is accepted the menu stays open on the root pane, so the reasoning
slider and the teamwork switch are right there. A newly picked model starts one
level below its highest advertised reasoning level (for example `High` on a
`Low / High / Max` list) instead of the lowest one, so the usual next move is a
single nudge down rather than dragging up from the bottom.

Both controls write through the same per-session model directory the `/model`
command and the built-in selector used (`ctx.modelDirectories`):
the slider submits a complete provider / model / reasoning-effort selection and
the switch calls the session's `agentTeams.setEnabled`. Changes made from
`/model` appear here immediately.

## Install

This is a DeepSeek Harness Desktop plugin — it is not an npm package. Install
the folder by path in `~/.dsh/profiles/desktop` (Plugins → Add plugin, or a
profile dependency `link:`), enable it, and open any conversation. Requires DSH
`^0.3.0-rc.1`.

## Reasoning levels follow each model

The slider's stops are the levels the model catalog advertises, and the catalog
advertises whatever `reasoningEfforts` the provider config declares. The DSH
Settings → Models page initialises every newly added model with the same
`low / medium / high` guess, so a gateway whose models really differ (for
example `high` only, or `low / high / max`) ends up with a slider offering
levels those models do not take.

This plugin fixes that on its own: the host half reads each configured
provider's own metadata (`GET {baseURL}/models` → `reasoning_supported_efforts`)
and, when the configured levels disagree, writes the advertised levels back
through the normal config editor — the same path a Settings-page save takes, so
the profile patch is updated and the Loader applies it live. The browser half
asks for that sync when the page loads and whenever the menu opens, and reloads
the catalog when levels were corrected.

The same pass also repairs what the Settings page leaves at its defaults when a
model is added by hand (`+ 添加模型` writes a bare `{ id }` row):

- **Image input** is added when the provider advertises
  `supports_images` for that model. It is only ever added, never removed.
- **The display name** is replaced with the provider's own `name` while the
  configured name is still empty or still the route id
  (`global:deepseek-v4.1-flash-free`). A name you typed yourself is kept.
- **Reasoning levels** are filled in when the model has none yet, or only the
  Settings page's `low / medium / high` guess.

Nothing else is touched: a provider that cannot be reached, a model the endpoint
does not list, a model explicitly declared non-reasoning (`reasoningEfforts:
false`), and an empty level list all keep their configuration. The sync only
writes when the comparison found something to change, so opening Settings does
not reload the configuration for nothing.

## New-model defaults in Settings

Every pi-ai provider card on Settings → Models carries a **New model defaults**
block with three switches — image input, reasoning efforts, and name — plus an
**Apply to existing models** button. The switches are stored in the page's
localStorage (one set per provider, with a shared default), so they survive
restarts; the button runs the same repair pass immediately instead of waiting
for the next model the provider serves.

The switches are the configuration, not a filter on what the provider happens to
advertise: flipping one writes (or takes back) the field on every model of that
provider straight away, and the counts under the switches move with it —
`22 models: 22 take images · 22 carry reasoning levels · 22 named`.

- **Image input** on adds `image` to `input`; off removes it again (back to
  `[text]`). A provider that advertises `supports_images: false` for a model is
  the one veto — its models keep text only.
- **Reasoning efforts** on writes the levels the provider advertises, or
  `low/medium/high` when it advertises none; off removes that dictionary again.
  A model pinned to `reasoningEfforts: false` stays pinned, and levels you set by
  hand are never overwritten.
- **Name** on takes the name the provider serves (`DeepSeek-V4.1-Flash`) instead
  of the route id. When a provider repeats one name for several models, the
  shortest distinguishing end of the model id is appended —
  `DeepSeek-V4.1-Flash (free)` / `DeepSeek-V4.1-Flash (x0.11)`,
  `GLM-5.4 (cn)` / `GLM-5.4 (global)` — so twins stay apart. Off drops the
  suffix again. Models the provider does not list keep the name they have.

The pass runs on page load, when the menu opens, when the *Model settings* row is
used, when the Settings dialog opens, and on every switch click; the host writes
only when it finds a difference, so repeated passes cost nothing.

## Behavior and limits

- The slider appears only when the current model advertises reasoning metadata
  with more than one level. Models without it keep just the Model row.
- Levels are whatever the catalog advertises for that exact model; the slider
  cannot enter arbitrary strings. `off` is hidden on DeepSeek account/official
  providers unless it is the model's default or the current value.
- A level the model does not advertise is never offered, so a request cannot be
  refused for an unsupported reasoning effort.
- The team switch is hidden for subagent conversations (the built-in summary
  and pane behave the same way), and takes the built-in confirmation before
  disabling after the session has used a model.
- A selection fails with an in-menu message; the shared model directory also
  shows load failures with Retry in the model list.
- The menu keeps the composer's compact mode (the model icon replaces the text
  when the row cannot fit it).
- Disabling the plugin restores the built-in model selector, including its
  effort and teamwork subpanes.

## How it works

The browser half registers the `conversation.input.model` slot at priority -1
(the built-in model-selection seat registers at priority 0), shadows it, and
renders the whole seat. It reads the directory store and session projections
the client already exposes, and does not import any Harness Client package.

The host half registers one route, `POST /dsh-model-quick-controls/sync`,
restricted to loopback callers (or callers the connection service trusts). It
answers with `{ ok, changed, applied, stats }`; `changed: true` means the catalog
was written and the caller should reload it, `applied` lists what each model
gained (`name:Qwen4-Max`, `input:image`, `effort:low/high/xhigh`), and `stats`
carries the per-provider counts the card displays.

The browser half asks for a sync when the menu opens, when the *Model settings*
row is used, and once each time the Settings dialog opens — that last one is
what catches a model added while the page is open.


## License

Dual-licensed, pick one:

- **AGPL-3.0-only** — free, if you keep the source open, including when you serve
  a modified version over a network. Full text in [`LICENSE`](LICENSE).
- **Commercial license** — paid, if you want to keep your changes closed. See
  [`COMMERCIAL.md`](COMMERCIAL.md).

Commercial-license contact: **308492886@qq.com**, or open an issue titled
`commercial license` in this repository.

Copyright (c) 2026 ikunops.
