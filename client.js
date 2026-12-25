/* build: 2026-12-24 17:26 */
/**
 * dsh-model-quick-controls · browser half.
 *
 * Shadows the composer model seat (`conversation.input.model`, a single slot at
 * priority 0) with a lower-priority registration, so this menu takes its place:
 *   - the model list stays a root row that drills into a searchable list;
 *   - the reasoning-effort levels are a slider directly in the menu root;
 *   - Agent teamwork is a switch directly in the menu root (root sessions only,
 *     with the same confirmation-before-disable rule as the built-in pane).
 *
 * Both controls write through the shared per-session model directory
 * (`ctx.modelDirectories`) and the session's agent-team remote, so the /model
 * command and the rest of the session stay in sync.
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-quick-controls',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const {
      useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
    } = React

    const NS = 'model-quick-controls'
    const OFF_HIDDEN_PROVIDERS = new Set(['deepseek-account', 'deepseek-official'])

    /** The host route that aligns each model's metadata with its provider's own listing. */
    const SYNC_PATH = '/dsh-model-quick-controls/sync'
    /** Where the per-provider "new model" switches live (browser-local per profile origin). */
    const DEFAULT_FLAGS_KEY = 'dsh-model-quick-controls/defaults.v1'
    const FLAG_KEYS = ['images', 'effort', 'name']
    /** What a model gets while the switch store says nothing. */
    const BASE_FLAGS = { images: true, effort: true, name: true }
    /** The Settings dialog root and the section labels that name "Models". */
    const SETTINGS_MODAL_SELECTOR = '[data-shortcut-modal="settings"]'
    const MODEL_SECTION_LABELS = new Set(['模型', 'Models', 'Modelos', 'Modèles', 'Modelle', 'Модели'])

    // ------------------------------------------------------- default flags
    /** Keep only the three booleans this feature owns; anything else is "not told". */
    function pickFlags(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
      const flags = {}
      for (const key of FLAG_KEYS) {
        if (typeof value[key] === 'boolean') flags[key] = value[key]
      }
      return Object.keys(flags).length === 0 ? undefined : flags
    }

    /** Read the stored switches: a shared default plus per-provider overrides. */
    function readFlagStore() {
      const empty = { all: {}, providers: {} }
      let parsed
      try {
        const raw = window.localStorage.getItem(DEFAULT_FLAGS_KEY)
        if (raw === null) return empty
        parsed = JSON.parse(raw)
      } catch {
        return empty
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
      const providers = {}
      if (parsed.providers !== null && typeof parsed.providers === 'object' && !Array.isArray(parsed.providers)) {
        for (const [id, value] of Object.entries(parsed.providers)) {
          const clean = pickFlags(value)
          if (clean !== undefined) providers[id] = clean
        }
      }
      return { all: pickFlags(parsed.all) ?? {}, providers }
    }

    /** The three switches in force for one provider. */
    function flagsOf(store, providerId) {
      return { ...BASE_FLAGS, ...store.all, ...(store.providers[providerId] ?? {}) }
    }

    let flagVersion = 0
    const flagListeners = new Set()
    function subscribeFlags(listener) {
      flagListeners.add(listener)
      return () => { flagListeners.delete(listener) }
    }
    function writeFlagStore(next) {
      try {
        window.localStorage.setItem(DEFAULT_FLAGS_KEY, JSON.stringify(next))
      } catch {
        // A storage-less window still keeps the switches for this session.
      }
      flagVersion += 1
      for (const listener of Array.from(flagListeners)) listener()
    }

    /**
     * Ask the host half to align configured models with the switch state.
     * @returns the host's report (`{ ok, changed, applied }`) or null on failure.
     */
    function postSync() {
      const store = readFlagStore()
      return fetch(SYNC_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ all: store.all, providers: store.providers }),
      })
        .then(response => (response.ok ? response.json() : null))
        .catch(() => null)
    }

    // ------------------------------------------------ settings navigation
    /** The sidebar launcher that owns the Settings entry (account menu, or its fallback). */
    function accountMenuTrigger() {
      const direct = document.querySelector('[data-inset] button[aria-haspopup="menu"]')
      if (direct !== null) return direct
      const collapsed = document.querySelector('button[aria-haspopup="menu"][data-collapsed]')
      if (collapsed !== null) return collapsed
      const signedOut = document.querySelector('button[aria-haspopup="menu"][data-signed-out]')
      if (signedOut !== null) return signedOut
      /* Last resort: the leftmost menu trigger on screen is the sidebar one. */
      const visible = Array.from(document.querySelectorAll('button[aria-haspopup="menu"]'))
        .filter(button => button.getBoundingClientRect().width > 0)
      if (visible.length === 0) return null
      return visible.reduce((best, button) =>
        (button.getBoundingClientRect().left < best.getBoundingClientRect().left ? button : best))
    }

    /** The "Models" row in the open Settings dialog's nav rail. */
    function modelsNavButton(dialog) {
      for (const button of dialog.querySelectorAll('nav button')) {
        const label = (button.textContent ?? '').trim()
        if (MODEL_SECTION_LABELS.has(label)) return button
      }
      /* The nav rail is a `<nav>` today; match any button by label as a fallback. */
      for (const button of dialog.querySelectorAll('button')) {
        const label = (button.textContent ?? '').trim()
        if (MODEL_SECTION_LABELS.has(label)) return button
      }
      return null
    }

    /**
     * Open Settings on its Models section. The settings shell exposes
     * `openSettings(sectionId)` only to its own slot owners, so the entry walks
     * the same path a user does —the sidebar launcher's Settings item, then the
     * Models row —in one step.
     * @returns whether the sequence could start.
     */
    function openModelSettings() {
      const open = document.querySelector(SETTINGS_MODAL_SELECTOR)
      if (open !== null) {
        const nav = modelsNavButton(open)
        if (nav !== null) {
          nav.click()
          return true
        }
      }
      const trigger = accountMenuTrigger()
      if (trigger === null) return false
      trigger.click()
      let waited = 0
      let clickedEntry = false
      const deadline = 3000
      const again = () => {
        waited += 40
        if (waited < deadline) window.setTimeout(step, 40)
      }
      const step = () => {
        const dialog = document.querySelector(SETTINGS_MODAL_SELECTOR)
        if (dialog !== null) {
          const nav = modelsNavButton(dialog)
          if (nav !== null) {
            nav.click()
            return
          }
          again()
          return
        }
        if (!clickedEntry) {
          /* The launcher menu lists Settings first. */
          const entry = document.querySelector('button[role="menuitem"]')
          if (entry !== null) {
            clickedEntry = true
            entry.click()
          }
        }
        again()
      }
      window.setTimeout(step, 40)
      return true
    }
    const IMPORTANT = {
      0: 'deepseek-account',
      1: 'deepseek-official',
    }

    // ------------------------------------------------------------------ copy
    const zh = {
      'trigger.select': '选择模型',
      'trigger.loading': '加载中…',
      'menu.aria': '模型与推理设置',
      'row.model': '模型',
      'row.effort': '推理等级',
      'row.team': '智能体团队协作',
      'effort.default': '默认',
      'provider.account': 'DeepSeek 账号',
      'search.placeholder': '搜索模型',
      'search.clear': '清除搜索',
      'status.loading': '正在加载模型…',
      'empty.models': '没有可用模型',
      'empty.search': '没有匹配的模型',
      'back': '返回',
      'retry': '重试',
      'error.action': '选择失败：{message}',
      'error.load': '模型列表加载失败：{message}',
      'error.sessionInUse': '其他 DSH 窗口正在写入此会话，请关闭其他窗口后重试。',
      'warning.group': '{name} 的模型加载失败：{message}',
      'team.failed': '无法确认智能体团队协作设置已保存，请重试：{message}',
      'team.disable.title': '确认关闭智能体团队协作？',
      'team.disable.description': '对话过程中关闭智能体团队协作，将停止共享任务工具和团队协调指令。',
      'team.disable.warning': '关闭后可能影响缓存复用、增加后续 token 用量与开销，并影响当前任务的协作效果。',
      'team.disable.cancel': '取消',
      'team.disable.confirm': '确认关闭',
      'row.settings': '模型设置',
      'defaults.title': '默认值（对这些模型直接生效）',
      'defaults.images': '图片输入',
      'defaults.effort': '推理档位',
      'defaults.name': '名称',
      'defaults.apply': '重新应用一次',
      'defaults.applying': '写入中…',
      'defaults.applied': '已写入配置，列表稍后刷新',
      'defaults.appliedCount': '已写入配置：{count} 处',
      'defaults.unchanged': '已是最新，无需写入',
      'defaults.failed': '写入失败：{message}',
      'defaults.note': '开关即配置：打开就给这些模型加上，关掉就移除。你自己改过的档位与名称不会被覆盖。',
      'defaults.stats': '{models} 个模型：{images} 个接受图片 · {efforts} 个带推理档位 · {named} 个有名称',
      'error.unknown': '未知错误',
    }
    const en = {
      'trigger.select': 'Select model',
      'trigger.loading': 'Loading…',
      'menu.aria': 'Model and reasoning settings',
      'row.model': 'Model',
      'row.effort': 'Reasoning effort',
      'row.team': 'Agent teamwork',
      'effort.default': 'Default',
      'provider.account': 'DeepSeek account',
      'search.placeholder': 'Search models',
      'search.clear': 'Clear search',
      'status.loading': 'Loading models…',
      'empty.models': 'No models available',
      'empty.search': 'No matching models',
      'back': 'Back',
      'retry': 'Retry',
      'error.action': 'Selection failed: {message}',
      'error.load': 'Could not load the model list: {message}',
      'error.sessionInUse': 'Another DSH window is writing to this session. Close the other window and try again.',
      'warning.group': 'Could not load models for {name}: {message}',
      'team.failed': 'Could not confirm the agent teamwork setting was saved. Try again: {message}',
      'team.disable.title': 'Disable agent teamwork?',
      'team.disable.description': 'Disabling agent teamwork during a conversation stops the use of shared task tools and team coordination instructions.',
      'team.disable.warning': 'Disabling it may affect cache reuse, increase subsequent token usage and costs, and affect collaboration on the current task.',
      'team.disable.cancel': 'Cancel',
      'team.disable.confirm': 'Disable',
      'row.settings': 'Model settings',
      'defaults.title': 'Defaults (applied to these models)',
      'defaults.images': 'Image input',
      'defaults.effort': 'Reasoning efforts',
      'defaults.name': 'Name',
      'defaults.apply': 'Apply again',
      'defaults.applying': 'Writing…',
      'defaults.applied': 'Saved; the list refreshes shortly',
      'defaults.appliedCount': 'Saved: {count} changes',
      'defaults.unchanged': 'Already up to date',
      'defaults.failed': 'Could not write: {message}',
      'defaults.note': 'The switches are the config: on adds the field to these models, off takes it away. Effort levels and names you set by hand are kept.',
      'defaults.stats': '{models} models: {images} take images · {efforts} carry reasoning levels · {named} named',
      'error.unknown': 'unknown error',
    }

    // ----------------------------------------------------------------- icons
    function IconSliders({ className }) {
      return h('svg', { className, width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M2 4h4.2M10.2 4H14M8.2 2.4v3.2M2 8h1.2M6 8h8M4.6 6.4v3.2M2 12h5.2M11.2 12H14M9.6 10.4v3.2',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round',
        }))
    }
    function IconChevronDown({ className }) {
      return h('svg', { className, width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M4.2 6.2 8 10l3.8-3.8', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function IconChevronRight({ className }) {
      return h('svg', { className, width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M6 3.5 10.5 8 6 12.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function IconChevronLeft({ className }) {
      return h('svg', { className, width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M10 3.5 5.5 8 10 12.5', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function IconCheck({ className }) {
      return h('svg', { className, width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 8.4 6.4 11.7 13 4.9', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    function IconClose({ className }) {
      return h('svg', { className, width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }))
    }

    // ---------------------------------------------------------------- styles
    const CSS = [
      '.mqc-root{position:relative;min-width:0}',
      '.mqc-trigger{anchor-name:var(--mqc-anchor);display:flex;align-items:center;gap:4px;min-width:0;max-width:360px;height:28px;padding:0 4px 0 8px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:400;cursor:pointer}',
      '@media (hover:hover){.mqc-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.mqc-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}',
      '.mqc-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}',
      '.mqc-trigger-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:var(--dsh-composer-model-text-display,block)}',
      '.mqc-trigger-effort{flex-shrink:1000;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-caption);display:var(--dsh-composer-model-text-display,block)}',
      '.mqc-trigger-icon{display:var(--dsh-composer-model-icon-display,none);flex:0 0 auto}',
      '.mqc-chevron{flex:0 0 auto;color:var(--dsw-alias-label-caption);transition:transform 120ms ease}',
      '.mqc-chevron-open{transform:rotate(180deg)}',
      '.mqc-busy-dot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-primary,#4d6bfe);animation:mqc-pulse 1s ease-in-out infinite}',
      '@keyframes mqc-pulse{0%,100%{opacity:.35}50%{opacity:1}}',
      '.mqc-menu{box-sizing:border-box;position:fixed;position-anchor:var(--mqc-anchor);top:max(12px,var(--dsh-frame-overlay-top,12px));left:12px;right:anchor(right);bottom:calc(anchor(top) + 8px);align-self:safe end;justify-self:safe end;margin:0;z-index:1100;display:flex;flex-direction:column;width:fit-content;height:fit-content;min-width:min(240px,calc(100vw - 24px));max-width:min(420px,calc(100vw - 24px));max-height:min(360px,calc(100dvh - 96px));overflow:hidden;padding:4px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-overlay));backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
      '.mqc-menu:focus{outline:none}',
      '.mqc-menu-root{width:min(248px,calc(100vw - 24px))}',
      '.mqc-cell{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;height:34px;padding:0 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;cursor:pointer;text-align:left;outline:none}',
      '.mqc-cell:hover,.mqc-cell:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mqc-cell-label{flex:0 0 auto;white-space:nowrap}',
      '.mqc-cell-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--dsw-alias-label-tertiary)}',
      '.mqc-cell-chevron{flex:0 0 auto;width:12px;height:12px;color:var(--dsw-alias-label-tertiary)}',
      '.mqc-defaults{display:flex;flex-direction:column;gap:6px;margin:8px 0 2px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));font-size:12px;line-height:16px}',
      '.mqc-defaults-head{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary)}',
      '.mqc-defaults-flags{display:flex;flex-wrap:wrap;gap:6px}',
      '.mqc-flag{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:16px;cursor:pointer;outline:none}',
      '@media (hover:hover){.mqc-flag:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.mqc-flag[aria-checked="true"]{border-color:transparent;background:color-mix(in srgb,var(--mqc-on,#16a34a) 16%,transparent);color:var(--dsw-alias-label-primary)}',
      '.mqc-flag:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
      '.mqc-flag-dot{box-sizing:border-box;width:8px;height:8px;border-radius:50%;border:1.5px solid currentColor;background:transparent;opacity:.45}',
      '.mqc-flag[aria-checked="true"] .mqc-flag-dot{border-color:var(--mqc-on,#16a34a);background:var(--mqc-on,#16a34a);opacity:1}',
      '.mqc-flag[aria-checked="true"] .mqc-flag-label{font-weight:500}',
      '.mqc-defaults-apply{align-self:flex-start;height:24px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-brand-primary,#4d6bfe);font:inherit;font-size:12px;cursor:pointer}',
      '@media (hover:hover){.mqc-defaults-apply:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.mqc-defaults-apply:disabled{opacity:.55;cursor:default}',
      '.mqc-defaults-note{margin:0;color:var(--dsw-alias-label-caption)}',
      '.mqc-defaults-stats{margin:0;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
      '.mqc-defaults-error{margin:0;color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.mqc-effort{padding:6px 8px 8px;display:flex;flex-direction:column;gap:2px}',
      '.mqc-effort-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:13px;line-height:20px}',
      '.mqc-effort-value{color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.mqc-range{width:100%;margin:0;accent-color:var(--dsw-alias-brand-primary,#4d6bfe);cursor:pointer;height:20px}',
      '.mqc-range:disabled{cursor:default;opacity:.5}',
      '.mqc-ticks{display:flex;gap:2px;padding:0 2px}',
      '.mqc-tick{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center;font-size:10.5px;line-height:14px;color:var(--dsw-alias-label-caption)}',
      '.mqc-tick[data-on]{color:var(--dsw-alias-label-primary);font-weight:500}',
      '.mqc-team{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;padding:0 8px}',
      '.mqc-team-label{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);flex:1;min-width:0}',
      '.mqc-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.45));cursor:pointer}',
      '.mqc-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#4d6bfe)}',
      '.mqc-switch:disabled{cursor:default;opacity:.5}',
      '.mqc-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.mqc-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-primary-foreground,#fff);transition:transform 120ms ease}',
      '.mqc-switch[aria-checked="false"] .mqc-switch-thumb{background:var(--dsw-alias-switch-thumb,#fff)}',
      '.mqc-switch[aria-checked="true"] .mqc-switch-thumb{transform:translateX(16px)}',
      '.mqc-search-row{position:relative;flex-shrink:0;margin:2px 0 3px}',
      '.mqc-search{box-sizing:border-box;width:100%;height:28px;padding:4px 28px 4px 8px;border:1px solid transparent;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none}',
      '.mqc-search::placeholder{color:var(--dsw-alias-label-caption)}',
      '.mqc-search:focus-visible{border-color:var(--dsw-alias-border-l2)}',
      '.mqc-search-clear{position:absolute;top:50%;right:4px;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:none;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.mqc-search-clear:hover,.mqc-search-clear:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mqc-back{display:flex;align-items:center;gap:4px;height:28px;padding:0 6px;margin-bottom:2px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}',
      '.mqc-back:hover,.mqc-back:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mqc-scroll{min-height:0;overflow-x:hidden;overflow-y:auto}',
      '.mqc-head{padding:6px 8px 2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-weight:500}',
      '.mqc-option{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:auto;min-width:100%;min-height:34px;padding:5px 7px;border:none;border-radius:var(--dsw-radius-md);outline:none;background:transparent;color:inherit;text-align:left;cursor:pointer}',
      '.mqc-option:hover:not(:disabled),.mqc-option:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mqc-option:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}',
      '.mqc-option-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px}',
      '.mqc-check{display:grid;place-items:center;flex:0 0 14px;color:var(--dsw-alias-label-primary)}',
      '.mqc-note{padding:8px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.mqc-error{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin:3px 4px 1px;padding:6px 7px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(230,80,80,.12));color:var(--dsw-alias-state-error-primary,#e5484d);font-size:11px;line-height:16px}',
      '.mqc-warning{margin:2px 4px;padding:6px 7px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary));font-size:11px;line-height:16px}',
      '.mqc-retry{flex:0 0 auto;padding:0;border:none;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}',
      '.mqc-team-error{padding:0 8px 6px;color:var(--dsw-alias-state-error-primary,#e5484d);font-size:11px;line-height:16px}',
      '.mqc-mask{position:fixed;inset:0;z-index:1300;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.42)}',
      '.mqc-modal{box-sizing:border-box;width:min(420px,100%);max-height:calc(100dvh - 32px);overflow:auto;padding:16px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#1f1f1f));color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,.35));font-size:13px;line-height:20px}',
      '.mqc-modal h2{margin:0 0 8px;font-size:15px;line-height:22px;font-weight:600}',
      '.mqc-modal p{margin:0 0 8px;color:var(--dsw-alias-label-secondary)}',
      '.mqc-modal-error{margin:0 0 8px;color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.mqc-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}',
      '.mqc-btn{height:28px;padding:0 12px;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;cursor:pointer}',
      '.mqc-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mqc-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.mqc-btn-primary{background:var(--dsw-alias-brand-primary,#4d6bfe);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}',
      '.mqc-btn-primary:hover{background:var(--dsw-alias-brand-primary,#4d6bfe);opacity:.9}',
      '.mqc-btn:disabled{opacity:.55;cursor:default}',
    ].join('\n')

    const STYLE_ID = 'dsh-model-quick-controls/style'
    function ensureStyle() {
      if (document.getElementById(STYLE_ID) !== null) return () => {}
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    // ------------------------------------------------------------- helpers
    function groupRank(id) {
      if (id === IMPORTANT[0]) return 0
      if (id === IMPORTANT[1]) return 1
      return 2
    }
    function orderGroups(groups) {
      return groups.slice().sort((a, b) => groupRank(a.id) - groupRank(b.id))
    }
    function modelMatches(model, query) {
      const q = query.trim().toLowerCase()
      if (q === '') return true
      return model.name.toLowerCase().includes(q) || model.id.toLowerCase().includes(q)
    }

    // ----------------------------------------------------------- component
    function ModelSeat(props) {
      const {
        locked, directory, load, select, setTeamEnabled, syncLevels, t, sessionId,
        useDocumentPortal, useProjection, useSession, useSessions,
      } = props

      // ---- shared directory state (same store the built-in seat and /model use)
      const state = useSyncExternalStore(
        fn => directory.subscribe(fn),
        () => directory.getSnapshot(),
      )
      const Portal = useDocumentPortal()

      // ---- session projections / identities
      const teamMode = useProjection('agentTeam')
      const modelSelection = useProjection('modelSelection')
      const subagentMode = useSession(snapshot => snapshot.subagent === null || snapshot.subagent === undefined
        ? 'root'
        : (snapshot.subagent.address !== undefined && snapshot.subagent.address !== null ? snapshot.subagent.address.mode : 'addressed'))
      const listedChild = useSessions(state2 => state2.byId[sessionId] !== undefined && state2.byId[sessionId].origin === 'subagent')
      const canSelect = subagentMode === 'root' || subagentMode === 'continuable'
      const isChild = subagentMode !== 'root' || listedChild === true

      // ---- local UI state
      const [open, setOpen] = useState(false)
      const [pane, setPane] = useState('root')
      const [query, setQuery] = useState('')
      const [sliderDraft, setSliderDraft] = useState(null)
      const [actionError, setActionError] = useState(null)
      const [teamSaving, setTeamSaving] = useState(false)
      const [teamError, setTeamError] = useState(null)
      const [confirmOpen, setConfirmOpen] = useState(false)

      const id = useId()
      const rootRef = useRef(null)
      const triggerRef = useRef(null)
      const menuRef = useRef(null)
      const searchRef = useRef(null)
      const modelCellRef = useRef(null)
      const anchorStyle = useMemo(() => ({ '--mqc-anchor': '--mqc-' + id.replace(/[^\w-]/g, '') }), [id])
      const menuId = 'mqc-menu-' + id.replace(/[^\w-]/g, '')
      const teamLabelId = 'mqc-team-' + id.replace(/[^\w-]/g, '')
      const dialogTitleId = 'mqc-dialog-' + id.replace(/[^\w-]/g, '')

      // ---- derived catalog values
      const groups = useMemo(() => orderGroups(state.groups), [state.groups])
      const choices = useMemo(() => {
        const list = []
        for (const group of groups) {
          for (const model of group.models) list.push({ group, model })
        }
        return list
      }, [groups])
      const selectedIndex = state.current === null
        ? -1
        : choices.findIndex(choice => choice.group.id === state.current.provider && choice.model.id === state.current.model)
      const currentChoice = selectedIndex >= 0 ? choices[selectedIndex] : undefined
      const reasoning = currentChoice !== undefined ? currentChoice.model.reasoning : undefined
      const effectiveEffort = state.current !== null && state.current.reasoningEffort !== undefined
        ? state.current.reasoningEffort
        : (reasoning !== undefined ? reasoning.defaultEffort : undefined)
      const effortLabel = currentChoice === undefined
        ? undefined
        : reasoning === undefined
          ? state.retainedEffort
          : effectiveEffort === undefined
            ? t('effort.default')
            : (reasoning.efforts.find(level => level.id === effectiveEffort) || {}).name || effectiveEffort
      const hidesOff = currentChoice !== undefined && OFF_HIDDEN_PROVIDERS.has(currentChoice.group.id)
      const effortChoices = useMemo(() => {
        if (reasoning === undefined) return []
        const list = []
        if (reasoning.defaultEffort === undefined) {
          list.push({ key: 'provider-default', effort: undefined, label: t('effort.default') })
        }
        for (const level of reasoning.efforts) {
          if (level.id === 'off' && hidesOff && level.id !== reasoning.defaultEffort && level.id !== effectiveEffort) continue
          list.push({ key: 'effort:' + level.id, effort: level.id, label: level.name })
        }
        return list
      }, [reasoning, hidesOff, effectiveEffort, t])
      const showSlider = effortChoices.length > 1
      const effortIndexFound = effortChoices.findIndex(choice => choice.effort === effectiveEffort)
      const sliderIndex = sliderDraft !== null
        ? Math.max(0, Math.min(effortChoices.length - 1, sliderDraft))
        : (effortIndexFound >= 0 ? effortIndexFound : 0)

      const showSearch = choices.length > 4
      const filteredChoices = useMemo(() => {
        if (query.trim() === '') return choices
        return choices.filter(choice => modelMatches(choice.model, query))
      }, [choices, query])
      const filteredGroups = useMemo(() => {
        const out = []
        for (const group of groups) {
          const models = group.models.filter(model => filteredChoices.some(choice => choice.group.id === group.id && choice.model.id === model.id))
          if (models.length > 0) out.push({ group, models })
        }
        return out
      }, [groups, filteredChoices])

      const showTeam = isChild === false && teamMode !== undefined
      const teamEnabled = teamMode !== undefined && teamMode.enabled === true
      const busy = state.pending !== null && state.pending !== undefined
      const teamBusy = locked === true || teamSaving || modelSelection === undefined

      const waiting = currentChoice === undefined && state.status === 'loading'
      const modelLabel = waiting ? t('trigger.loading') : (currentChoice !== undefined ? currentChoice.model.name : t('trigger.select'))
      const triggerLabel = effortLabel === undefined ? modelLabel : modelLabel + ' · ' + effortLabel

      const errorTextOf = useCallback((error) => {
        if (error !== null && error !== undefined && error.code === 'session/writer-held') return t('error.sessionInUse')
        return t('error.action', { message: String((error && error.code) || 'error') + ': ' + String((error && error.message) || error) })
      }, [t])

      /* Initial effort after picking a model: one stop below the model's
       * highest advertised level (never the lowest), so the usual next step —
       * nudging the slider —starts near the top instead of the bottom. */
      const initialEffortOf = useCallback((group, model) => {
        const levels = model.reasoning !== undefined ? model.reasoning.efforts : []
        if (levels.length < 2) return model.reasoning !== undefined ? model.reasoning.defaultEffort : undefined
        const hides = OFF_HIDDEN_PROVIDERS.has(group.id)
        const usable = levels.filter(level => !(level.id === 'off' && hides))
        if (usable.length < 2) return model.reasoning !== undefined ? model.reasoning.defaultEffort : undefined
        return usable[usable.length - 2].id
      }, [])

      // ---- lifecycle helpers
      const close = useCallback((restoreFocus) => {
        setOpen(false)
        setPane('root')
        setQuery('')
        setSliderDraft(null)
        if (restoreFocus === true) {
          queueMicrotask(() => { if (triggerRef.current) triggerRef.current.focus() })
        }
      }, [])

      const openMenu = useCallback(() => {
        setQuery('')
        setSliderDraft(null)
        setActionError(null)
        setPane(currentChoice === undefined ? 'model' : 'root')
        setOpen(true)
        load()
        if (typeof syncLevels === 'function') {
          syncLevels().then(changed => { if (changed === true) load() })
        }
      }, [currentChoice, load, syncLevels])

      // Align the model catalog's reasoning levels with what each provider
      // advertises (the Settings page guesses low/medium/high for every new
      // model). The host half writes the correction; reload when it did.
      useEffect(() => {
        if (typeof syncLevels !== 'function') return undefined
        let alive = true
        syncLevels().then(changed => { if (alive && changed === true) load() })
        return () => { alive = false }
      }, [load, syncLevels])

      const backToRoot = useCallback(() => {
        setPane('root')
        setQuery('')
        requestAnimationFrame(() => { if (modelCellRef.current) modelCellRef.current.focus() })
      }, [])

      /* Resolves true when the selection was accepted. The menu stays open:
       * picking a model is a step back to the root pane (where the reasoning
       * slider and the teamwork switch live), not the end of the interaction. */
      const submitSelection = useCallback((selection) => {
        setActionError(null)
        // A pending selection disables the rows the keyboard is on; hand focus
        // back to the trigger (inside the root, so the menu stays open) first,
        // matching the built-in seat.
        if (triggerRef.current !== null) triggerRef.current.focus()
        return Promise.resolve(select(selection)).then((result) => {
          if (result === undefined) return false
          if (result.ok === true) return true
          setActionError(errorTextOf(result.error))
          return false
        }, (error) => {
          setActionError(errorTextOf(error))
          return false
        })
      }, [select, errorTextOf])

      const chooseModel = useCallback((group, model) => {
        if (locked === true || busy) return
        if (state.current !== null && state.current.provider === group.id && state.current.model === model.id) {
          backToRoot()
          return
        }
        const reasoningEffort = initialEffortOf(group, model)
        const selection = { provider: group.id, model: model.id }
        if (reasoningEffort !== undefined) selection.reasoningEffort = reasoningEffort
        void submitSelection(selection).then((ok) => { if (ok === true) backToRoot() })
      }, [locked, busy, state, backToRoot, submitSelection])

      const commitEffort = useCallback((index) => {
        if (state.current === null || locked === true || busy) { setSliderDraft(null); return }
        const choice = effortChoices[index]
        if (choice === undefined) { setSliderDraft(null); return }
        if (choice.effort === effectiveEffort) { setSliderDraft(null); return }
        const selection = { provider: state.current.provider, model: state.current.model }
        if (choice.effort !== undefined) selection.reasoningEffort = choice.effort
        void submitSelection(selection).then(() => { setSliderDraft(null) })
      }, [state, locked, busy, effortChoices, effectiveEffort, submitSelection])

      const applyTeam = useCallback((enabled) => {
        setTeamSaving(true)
        setTeamError(null)
        return Promise.resolve(setTeamEnabled(sessionId, enabled)).then((result) => {
          if (result !== undefined && result.ok) {
            setConfirmOpen(false)
          } else {
            const message = result !== undefined && result.error !== undefined
              ? String(result.error.message !== undefined ? result.error.message : result.error.code)
              : 'unknown error'
            setTeamError(t('team.failed', { message }))
          }
        }, (error) => {
          setTeamError(t('team.failed', { message: String(error !== null && error !== undefined && error.message !== undefined ? error.message : error) }))
        }).then(() => { setTeamSaving(false) })
      }, [setTeamEnabled, sessionId, t])

      const toggleTeam = useCallback(() => {
        if (teamBusy || teamMode === undefined) return
        const next = !teamEnabled
        if (!next && modelSelection !== undefined && modelSelection.lastUsed !== null) {
          setOpen(false)
          setPane('root')
          setQuery('')
          setTeamError(null)
          setConfirmOpen(true)
          return
        }
        void applyTeam(next)
      }, [teamBusy, teamMode, teamEnabled, modelSelection, applyTeam])

      const cancelConfirm = useCallback(() => {
        if (teamSaving) return
        setConfirmOpen(false)
        setTeamError(null)
        queueMicrotask(() => { if (triggerRef.current) triggerRef.current.focus() })
      }, [teamSaving])

      // ---- effects
      // Session switch resets every local bit.
      useEffect(() => {
        setOpen(false)
        setPane('root')
        setQuery('')
        setSliderDraft(null)
        setActionError(null)
        setTeamError(null)
        setConfirmOpen(false)
        setTeamSaving(false)
      }, [sessionId])

      // Outside click closes the menu (the portaled card is outside the root).
      useEffect(() => {
        if (!open) return undefined
        const closeOutside = (event) => {
          if (rootRef.current !== null && rootRef.current.contains(event.target)) return
          if (menuRef.current !== null && menuRef.current.contains(event.target)) return
          setOpen(false)
          setPane('root')
        }
        document.addEventListener('pointerdown', closeOutside)
        document.addEventListener('mousedown', closeOutside)
        return () => {
          document.removeEventListener('pointerdown', closeOutside)
          document.removeEventListener('mousedown', closeOutside)
        }
      }, [open])

      // Model pane: focus search (or first option) and reveal the selected row.
      useEffect(() => {
        if (!open || pane !== 'model') return
        if (showSearch && searchRef.current !== null) {
          searchRef.current.focus()
        } else {
          const first = menuRef.current !== null ? menuRef.current.querySelector('button.mqc-option:not(:disabled)') : null
          if (first !== null) first.focus()
          else if (menuRef.current !== null) menuRef.current.focus()
        }
        const frame = requestAnimationFrame(() => {
          if (menuRef.current === null) return
          const checked = menuRef.current.querySelector('button.mqc-option[aria-checked="true"]')
          if (checked !== null && checked.scrollIntoView !== undefined) checked.scrollIntoView({ block: 'nearest' })
        })
        return () => cancelAnimationFrame(frame)
      }, [open, pane, showSearch])

      // Confirm dialog: Escape cancels.
      useEffect(() => {
        if (!confirmOpen) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            cancelConfirm()
          }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [confirmOpen, cancelConfirm])

      if (canSelect === false) return null

      // ---- keyboard
      const focusableItems = () => {
        if (menuRef.current === null) return []
        return Array.from(menuRef.current.querySelectorAll('[data-mqc-focusable]'))
          .filter(item => item.disabled !== true)
      }
      const moveFocus = (offset) => {
        const items = focusableItems()
        if (items.length === 0) return
        const current = items.indexOf(document.activeElement)
        const next = current === -1
          ? (offset > 0 ? 0 : items.length - 1)
          : (current + offset + items.length) % items.length
        items[next].focus()
      }
      const onKeyDown = (event) => {
        if (event.nativeEvent && event.nativeEvent.isComposing === true) return
        if (event.key === 'Escape') {
          if (!open) return
          event.preventDefault()
          if (pane === 'model' && currentChoice !== undefined) backToRoot()
          else close(true)
          return
        }
        if (!open) return
        const target = event.target
        if (pane === 'model' && showSearch && target === searchRef.current && event.key === 'Enter') {
          event.preventDefault()
          const first = filteredChoices[0]
          if (first !== undefined && !busy && locked !== true) chooseModel(first.group, first.model)
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (target !== null && target.tagName === 'INPUT' && (target.type === 'range' || target === searchRef.current)) return
          event.preventDefault()
          moveFocus(event.key === 'ArrowDown' ? 1 : -1)
        }
      }

      const onBlur = (event) => {
        if (confirmOpen) return
        /* A re-render that replaces the focused row (pane switch, selection
         * settling) leaves focus on <body>: relatedTarget is null. That is not
         * the user leaving the menu, so keep it open —outside clicks are
         * handled by the pointerdown listener above. */
        var to = event.relatedTarget
        if (to === null || to === undefined) return
        if (rootRef.current !== null && rootRef.current.contains(to)) return
        if (menuRef.current !== null && menuRef.current.contains(to)) return
        setOpen(false)
        setPane('root')
      }

      const onMouseDown = (event) => {
        const target = event.target
        if (target === null || target.closest === undefined) return
        if (target.closest('button') !== null) return
        if (menuRef.current !== null && menuRef.current.contains(target)
          && target.closest('a[href], input, select, textarea, [role="button"], [contenteditable], [tabindex]') === null) {
          event.preventDefault()
        }
      }

      // ---- render: trigger
      const trigger = h('button', {
        ref: triggerRef,
        type: 'button',
        className: 'mqc-trigger',
        style: anchorStyle,
        'aria-label': triggerLabel,
        'aria-haspopup': 'menu',
        'aria-expanded': open === true,
        'aria-controls': open ? menuId : undefined,
        title: triggerLabel,
        'aria-busy': busy ? true : undefined,
        disabled: locked === true,
        onClick: () => { if (open) close(true); else openMenu() },
      },
      h(IconSliders, { className: 'mqc-trigger-icon' }),
      h('span', { className: 'mqc-trigger-label' }, modelLabel),
      effortLabel !== undefined ? h('span', { className: 'mqc-trigger-effort' }, effortLabel) : null,
      busy
        ? h('span', { className: 'mqc-busy-dot', 'aria-hidden': true })
        : h(IconChevronDown, { className: 'mqc-chevron' + (open ? ' mqc-chevron-open' : '') }))

      // ---- render: root pane content
      const rootContent = []
      rootContent.push(h('button', {
        key: 'model-cell',
        ref: modelCellRef,
        type: 'button',
        role: 'menuitem',
        className: 'mqc-cell',
        'data-mqc-focusable': '',
        onClick: () => { setQuery(''); setPane('model') },
      },
      h('span', { className: 'mqc-cell-label' }, t('row.model')),
      h('span', { className: 'mqc-cell-value' }, currentChoice !== undefined ? currentChoice.model.name : modelLabel),
      h(IconChevronRight, { className: 'mqc-cell-chevron' })))

      if (showSlider) {
        const currentStop = effortChoices[sliderIndex]
        rootContent.push(h('div', { key: 'effort', className: 'mqc-effort' },
          h('div', { className: 'mqc-effort-head' },
            h('span', null, t('row.effort')),
            h('span', { className: 'mqc-effort-value' }, currentStop !== undefined ? currentStop.label : '')),
          h('input', {
            type: 'range',
            className: 'mqc-range',
            min: 0,
            max: effortChoices.length - 1,
            step: 1,
            value: sliderIndex,
            'aria-label': t('row.effort'),
            'aria-valuetext': currentStop !== undefined ? currentStop.label : '',
            'data-mqc-focusable': '',
            disabled: locked === true || busy,
            onChange: (event) => { setSliderDraft(Number(event.currentTarget.value)) },
            onPointerUp: (event) => {
              const index = Number(event.currentTarget.value)
              setSliderDraft(index)
              commitEffort(index)
            },
            onKeyUp: (event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown'
                || event.key === 'Home' || event.key === 'End' || event.key === 'PageUp' || event.key === 'PageDown') {
                const index = Number(event.currentTarget.value)
                setSliderDraft(index)
                commitEffort(index)
              }
            },
          }),
          h('div', { className: 'mqc-ticks', 'aria-hidden': true },
            effortChoices.map((choice, i) => h('span', {
              key: choice.key,
              className: 'mqc-tick',
              'data-on': i === sliderIndex ? '' : undefined,
            }, choice.label)))))
      }

      if (showTeam) {
        rootContent.push(h('div', { key: 'team', className: 'mqc-team' },
          h('span', { className: 'mqc-team-label', id: teamLabelId }, t('row.team')),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': teamEnabled,
            'aria-labelledby': teamLabelId,
            className: 'mqc-switch',
            'data-mqc-focusable': '',
            disabled: teamBusy,
            onClick: toggleTeam,
          }, h('span', { className: 'mqc-switch-thumb' }))))
        if (teamError !== null) {
          rootContent.push(h('div', { key: 'team-error', className: 'mqc-team-error', role: 'alert' }, teamError))
        }
      }

      /* One step to Settings —Models, right below the teamwork switch. The
       * settings shell hands `openSettings` only to its own slot owners, so this
       * walks the real path: launcher menu —Settings —Models. */
      rootContent.push(h('button', {
        key: 'settings-cell',
        type: 'button',
        role: 'menuitem',
        className: 'mqc-cell',
        'data-mqc-focusable': '',
        onClick: () => {
          close(true)
          window.setTimeout(() => {
            if (!openModelSettings()) return
            if (typeof syncLevels === 'function') void syncLevels()
          }, 0)
        },
      },
      h('span', { className: 'mqc-cell-label' }, t('row.settings')),
      h(IconChevronRight, { className: 'mqc-cell-chevron' })))

      if (state.error !== null && state.error !== undefined && state.status === 'error' && actionError === null) {
        rootContent.push(h('div', { key: 'load-error', className: 'mqc-error', role: 'alert' },
          h('span', null, t('error.load', { message: state.error })),
          h('button', { type: 'button', className: 'mqc-retry', onClick: () => load() }, t('retry'))))
      }
      if (actionError !== null) {
        rootContent.push(h('div', { key: 'action-error', className: 'mqc-error', role: 'alert' }, actionError))
      }

      // ---- render: model pane content
      let modelPane = null
      if (pane === 'model') {
        const body = []
        body.push(h('button', {
          key: 'back',
          type: 'button',
          className: 'mqc-back',
          'data-mqc-focusable': '',
          onClick: () => backToRoot(),
        }, h(IconChevronLeft), t('back')))
        if (showSearch) {
          body.push(h('div', { key: 'search', className: 'mqc-search-row' },
            h('input', {
              ref: searchRef,
              type: 'text',
              role: 'searchbox',
              className: 'mqc-search',
              placeholder: t('search.placeholder'),
              'aria-label': t('search.placeholder'),
              value: query,
              onChange: (event) => { setQuery(event.target.value) },
            }),
            query !== ''
              ? h('button', {
                type: 'button',
                className: 'mqc-search-clear',
                'aria-label': t('search.clear'),
                onClick: () => { setQuery(''); if (searchRef.current !== null) searchRef.current.focus() },
              }, h(IconClose))
              : null))
        }
        if (state.status === 'loading') {
          body.push(h('div', { key: 'loading', className: 'mqc-note' }, t('status.loading')))
        }
        for (const failure of state.failures) {
          body.push(h('div', { key: 'failure-' + failure.id, className: 'mqc-warning' },
            t('warning.group', { name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name, message: failure.message })))
        }
        const groupNodes = filteredGroups.map(({ group, models }) => h('div', { key: group.id, role: 'group', 'aria-label': group.name },
          h('div', { className: 'mqc-head' }, group.id === 'deepseek-account' ? t('provider.account') : group.name),
          models.map((model) => {
            const selected = state.current !== null && state.current.provider === group.id && state.current.model === model.id
            const pendingHere = state.pending !== null && state.pending !== undefined
              && state.pending.provider === group.id && state.pending.model === model.id
            return h('button', {
              key: model.id,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': selected,
              className: 'mqc-option',
              'data-mqc-focusable': '',
              disabled: locked === true || busy,
              onClick: () => { chooseModel(group, model) },
            },
            h('span', { className: 'mqc-option-name' }, model.name),
            pendingHere
              ? h('span', { className: 'mqc-busy-dot', 'aria-hidden': true })
              : (selected ? h(IconCheck, { className: 'mqc-check' }) : null))
          })))
        body.push(h('div', { key: 'groups', className: 'mqc-scroll' }, groupNodes))
        if (state.status !== 'loading' && filteredGroups.length === 0) {
          body.push(h('div', { key: 'empty', className: 'mqc-note' }, t(choices.length === 0 ? 'empty.models' : 'empty.search')))
        }
        if (state.error !== null && state.error !== undefined && state.status === 'error' && actionError === null) {
          body.push(h('div', { key: 'load-error', className: 'mqc-error', role: 'alert' },
            h('span', null, t('error.load', { message: state.error })),
            h('button', { type: 'button', className: 'mqc-retry', onClick: () => load() }, t('retry'))))
        }
        if (actionError !== null) {
          body.push(h('div', { key: 'action-error', className: 'mqc-error', role: 'alert' }, actionError))
        }
        modelPane = body
      }

      // ---- render: menu
      const menu = open
        ? h(Portal, null, h('div', {
          ref: menuRef,
          id: menuId,
          className: 'mqc-menu' + (pane === 'root' ? ' mqc-menu-root' : ''),
          style: anchorStyle,
          tabIndex: -1,
          role: pane === 'model' ? 'group' : 'menu',
          'aria-label': pane === 'model' ? t('row.model') : t('menu.aria'),
          'aria-busy': state.status === 'loading' || busy ? true : undefined,
        }, pane === 'root' ? rootContent : modelPane))
        : null

      // ---- render: disable-teamwork confirmation
      const dialog = confirmOpen
        ? h(Portal, null, h('div', {
          className: 'mqc-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget) cancelConfirm() },
        }, h('div', {
          className: 'mqc-modal',
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': dialogTitleId,
        },
        h('h2', { id: dialogTitleId }, t('team.disable.title')),
        h('p', null, t('team.disable.description')),
        h('p', null, t('team.disable.warning')),
        teamError !== null ? h('p', { className: 'mqc-modal-error', role: 'alert' }, teamError) : null,
        h('div', { className: 'mqc-modal-actions' },
          h('button', { type: 'button', className: 'mqc-btn', autoFocus: true, disabled: teamSaving, onClick: cancelConfirm }, t('team.disable.cancel')),
          h('button', { type: 'button', className: 'mqc-btn mqc-btn-primary', disabled: teamSaving, onClick: () => { void applyTeam(false) } }, t('team.disable.confirm'))))))
        : null

      return h('div', {
        ref: rootRef,
        className: 'mqc-root',
        onKeyDown,
        onBlur,
        onMouseDown,
      }, trigger, menu, dialog)
    }

    // -------------------------------------------------------------- plugin
    /**
     * "New model defaults" seat inside a Settings —Models provider card.
     * Registered once on `settings.models.provider-card` with key `llm-pi-ai`,
     * which is the adapter namespace every custom pi-ai provider card carries,
     * so one registration serves free / xfia / scn alike. The switches are
     * per provider and browser-local; the host half applies them.
     */
    function DefaultsCard(props) {
      const { provider, t } = props
      const providerId = provider !== null && provider !== undefined && typeof provider.provider === 'string'
        ? provider.provider
        : ''
      useSyncExternalStore(subscribeFlags, () => flagVersion)
      const store = readFlagStore()
      const flags = flagsOf(store, providerId)
      const [writing, setWriting] = useState(false)
      const [note, setNote] = useState(null)
      const [failure, setFailure] = useState(null)
      const [stats, setStats] = useState(null)
      /* Hooks stay above this guard so a card whose provider id arrives late
       * still keeps the same hook order. */
      if (providerId === '') return null

      /* Show what the provider's models carry right now, so a switch click has
       * something to move besides the words above it. */
      useEffect(() => {
        let live = true
        postSync().then((report) => {
          if (!live || report === null) return
          setStats(report.stats?.[providerId] ?? null)
        })
        return () => { live = false }
      }, [providerId])

      /* One pass per click: the switch state is written first, so the host half
       * always reads the state the user just chose. */
      const runSync = () => {
        setWriting(true)
        setNote(null)
        setFailure(null)
        postSync().then((report) => {
          setWriting(false)
          if (report === null) {
            setFailure(t('defaults.failed', { message: t('error.unknown') }))
            return
          }
          const fresh = report.stats?.[providerId]
          if (fresh !== undefined && fresh !== null) setStats(fresh)
          if (report.changed !== true) {
            setNote(t('defaults.unchanged'))
            return
          }
          const count = Array.isArray(report.applied) ? report.applied.length : 0
          setNote(count > 0 ? t('defaults.appliedCount', { count }) : t('defaults.applied'))
        })
      }
      const toggle = (key) => {
        const own = { ...(store.providers[providerId] ?? {}), [key]: flags[key] !== true }
        writeFlagStore({ all: store.all, providers: { ...store.providers, [providerId]: own } })
        runSync()
      }
      const apply = () => { runSync() }

      const switches = FLAG_KEYS.map(key => h('button', {
        key,
        type: 'button',
        role: 'switch',
        'aria-checked': flags[key] === true,
        className: 'mqc-flag',
        onClick: () => { toggle(key) },
      },
      h('span', { className: 'mqc-flag-dot', 'aria-hidden': true }),
      h('span', { className: 'mqc-flag-label' }, t('defaults.' + key))))

      return h('div', { className: 'mqc-defaults', 'data-mqc-provider': providerId },
        h('div', { className: 'mqc-defaults-head' }, h('span', null, t('defaults.title'))),
        h('div', { className: 'mqc-defaults-flags' }, switches),
        stats !== null ? h('p', { className: 'mqc-defaults-stats', role: 'status' }, t('defaults.stats', stats)) : null,
        h('p', { className: 'mqc-defaults-note' }, t('defaults.note')),
        h('button', { type: 'button', className: 'mqc-defaults-apply', disabled: writing, onClick: apply },
          writing ? t('defaults.applying') : t('defaults.apply')),
        note !== null ? h('p', { className: 'mqc-defaults-note', role: 'status' }, note) : null,
        failure !== null ? h('p', { className: 'mqc-defaults-error', role: 'alert' }, failure) : null)
    }

    function apply(ctx) {
      ctx.effect(() => ensureStyle(), 'model-quick-controls: styles')
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'model-quick-controls: dictionaries')

      ctx.inject(['slots', 'modelDirectories', 'remote', 'remote.agentTeams'], (scope) => {
        scope.slots.inject('conversation.input.model', () => scope.slots.register({
          name: 'conversation.input.model',
          priority: -1,
          locale: NS,
          inject: (sessionId) => {
            const directory = scope.modelDirectories.directoryFor(sessionId)
            return {
              directory: directory.store,
              load: () => { directory.load().catch(() => { /* the shared store carries the error */ }) },
              select: (selection) => directory.select(selection),
              setTeamEnabled: (sid, enabled) => scope.remote.agentTeams.setEnabled(sid, enabled),
              // Ask the host half to align each model's configured reasoning
              // levels with what its provider advertises; true when it wrote a
              // correction, so the caller reloads the catalog.
              syncLevels: () => postSync().then(report => report !== null && report.changed === true),
            }
          },
        }, ModelSeat))

        /* Cards are keyed by adapter namespace, and every custom pi-ai provider
         * shares `llm-pi-ai` —one seat covers the whole provider list. */
        scope.slots.inject('settings.models.provider-card', () => scope.slots.register({
          name: 'settings.models.provider-card',
          key: 'llm-pi-ai',
          locale: NS,
        }, DefaultsCard))
      })

      /* Settings —Models creates bare `{ id }` model rows, so the correction has
       * to run again after a model is added or renamed. While that page is open,
       * re-sync on a slow beat and stay out of the way of someone typing. */
      ctx.effect(() => {
        let wasOpen = false
        const tick = () => {
          const dialog = document.querySelector(SETTINGS_MODAL_SELECTOR)
          if (dialog === null) {
            wasOpen = false
            return
          }
          /* One correction per visit: the dialog opening is the moment a new or
           * renamed model can appear, and re-writing while it stays open would
           * reload the configuration under the user's cursor. */
          if (wasOpen) return
          const focus = document.activeElement
          const typing = focus !== null && focus !== undefined && dialog.contains(focus)
            && (focus.tagName === 'INPUT' || focus.tagName === 'TEXTAREA' || focus.isContentEditable === true)
          if (typing) return
          wasOpen = true
          void postSync()
        }
        const timer = window.setInterval(tick, 4000)
        return () => { window.clearInterval(timer) }
      }, 'model-quick-controls: settings defaults')

      /* One pass per page load, so models added while the app was closed still
       * get the switches. The host only writes when it finds a difference, so
       * the next page load is a no-op. */
      ctx.effect(() => {
        let cancelled = false
        const timer = window.setTimeout(() => { if (!cancelled) void postSync() }, 1500)
        return () => { cancelled = true; window.clearTimeout(timer) }
      }, 'model-quick-controls: startup defaults')

    }

    return { inject: ['slots', 'locale'], apply }
  },
})
